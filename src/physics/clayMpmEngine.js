/**
 * Pure GPU WebGPU WGSL MLS-MPM Elastoplastic Clay Particle Physics Engine
 * Distilled from SIGGRAPH MLS-MPM (yuanming-hu/taichi_mpm & holtsetio/flow)
 * adapted for articulated stop-motion clay fighters:
 *   - 3D Grid P2G -> Sticky Elastoplastic Grid Update -> G2P + Bone Guidance
 *   - Permanent localized impact denting & particle detachment right at the 3D hit point
 *   - Full severed-limb detachment cascade (remaining limb particles drop as cohesive clay)
 *   - Hold-to-Morph clay inflation/stretching (mallet fist, whip leg, jumbo head, sumo butt slam)
 *   - Floor clay vacuum re-absorption (Down + Guard) preserving original pigment for patchwork limbs!
 */

export const ZONE_CORE = 0;
export const ZONE_HEAD = 1;
export const ZONE_BUTT = 2;
export const ZONE_LARM = 3;
export const ZONE_RARM = 4;
export const ZONE_LLEG = 5;
export const ZONE_RLEG = 6;

export const BONES_PER_FIGHTER = 12;
export const TOTAL_BONES = BONES_PER_FIGHTER * 2;

// Bone slot -> anatomical zone mapping
export const BONE_TO_ZONE = [
  ZONE_CORE, // 0: torso core
  ZONE_HEAD, // 1: head
  ZONE_BUTT, // 2: butt / pelvis
  ZONE_LARM, // 3: left upper arm
  ZONE_LARM, // 4: left forearm/fist
  ZONE_RARM, // 5: right upper arm
  ZONE_RARM, // 6: right forearm/fist
  ZONE_LLEG, // 7: left thigh
  ZONE_LLEG, // 8: left shin/foot
  ZONE_RLEG, // 9: right thigh
  ZONE_RLEG, // 10: right shin/foot
  ZONE_CORE, // 11: burst anchor
];

const GRID_X = 48;
const GRID_Y = 24;
const GRID_Z = 24;
const GRID_CELLS = GRID_X * GRID_Y * GRID_Z;
const GRID_MIN_X = -8.4;
const GRID_MIN_Y = -0.35;
const GRID_MIN_Z = -3.8;
const GRID_DX = 0.35;

const CLAY_MPM_WGSL = /* wgsl */ `
struct MpmParams {
  gridOrigin_dx: vec4<f32>,      // xyz = grid min, w = dx
  gridDims_count: vec4<u32>,     // xyz = dims, w = particleCount
  sim_dt_grav_time: vec4<f32>,   // x = dt, y = gravity, z = time, w = stiffness
  // Impact event 0 (hits fighter 0 or 1)
  imp0_pos_rad: vec4<f32>,       // xyz = impact world pos, w = radius (<=0 inactive)
  imp0_dir_force: vec4<f32>,     // xyz = impulse dir, w = force
  imp0_meta: vec4<f32>,          // x = targetFighter (0/1), y = targetZone (-1 any), z = squashAmt, w = burstMode
  // Impact event 1 (allows simultaneous hits / clay splat burst)
  imp1_pos_rad: vec4<f32>,
  imp1_dir_force: vec4<f32>,
  imp1_meta: vec4<f32>,
  // Re-absorb vacuum event 0 (fighter 0) & 1 (fighter 1)
  abs0_pos_rad: vec4<f32>,       // xyz = fighter pos, w = activeRadius (<=0 off)
  abs0_targetBone: vec4<f32>,    // x = targetBoneSlot, y = targetZone, z = pullStrength, w = fighterSlot
  abs1_pos_rad: vec4<f32>,
  abs1_targetBone: vec4<f32>,
};

struct BoneTransform {
  origin_zone: vec4<f32>,   // xyz = world midpoint, w = zoneId
  axisX_morph: vec4<f32>,   // xyz = local X axis, w = morphScale (1..2.6)
  axisY_squash: vec4<f32>,  // xyz = local Y axis, w = squashAmt (0..0.75)
  axisZ_intact: vec4<f32>,  // xyz = local Z axis, w = intact (1.0 or 0.0)
};

struct ClayParticle {
  pos_mass: vec4<f32>,      // xyz = world pos, w = mass
  vel_state: vec4<f32>,     // xyz = vel, w = state (0=bound, 1=loose, 2=absorbing)
  rest_bone: vec4<f32>,     // xyz = local rest offset in bone space, w = boneIdx (0..23)
  color_dmg: vec4<f32>,     // rgb = pigment (kept on patchwork absorb!), w = dent/wetness 0..1
  c0_jp: vec4<f32>,         // xyz = APIC row 0, w = plastic Jp
  c1_rad: vec4<f32>,        // xyz = APIC row 1, w = visual radius scale
  c2_home: vec4<f32>,       // xyz = APIC row 2, w = original owner fighter (0 or 1)
};

@group(0) @binding(0) var<uniform> params: MpmParams;
@group(0) @binding(1) var<storage, read_write> particles: array<ClayParticle>;
@group(0) @binding(2) var<storage, read_write> gridAtomic: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read_write> gridVel: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> bones: array<BoneTransform>;

const FIXED_SCALE: f32 = 65536.0;
const INV_FIXED: f32 = 1.0 / 65536.0;

fn gridIndex(ix: i32, iy: i32, iz: i32) -> u32 {
  let gx = i32(params.gridDims_count.x);
  let gy = i32(params.gridDims_count.y);
  return u32((iz * gy + iy) * gx + ix);
}

fn hash11(p: f32) -> f32 {
  var x = fract(p * 0.1031);
  x *= x + 33.33;
  x *= x + x;
  return fract(x);
}

@compute @workgroup_size(64)
fn clear_grid(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = params.gridDims_count.x * params.gridDims_count.y * params.gridDims_count.z;
  if (idx >= total) { return; }
  let b = idx * 4u;
  atomicStore(&gridAtomic[b + 0u], 0);
  atomicStore(&gridAtomic[b + 1u], 0);
  atomicStore(&gridAtomic[b + 2u], 0);
  atomicStore(&gridAtomic[b + 3u], 0);
}

@compute @workgroup_size(64)
fn p2g(@builtin(global_invocation_id) gid: vec3<u32>) {
  let pi = gid.x;
  if (pi >= params.gridDims_count.w) { return; }
  let p = particles[pi];
  let dx = params.gridOrigin_dx.w;
  let invDx = 1.0 / dx;
  let rel = (p.pos_mass.xyz - params.gridOrigin_dx.xyz) * invDx;

  let gx = i32(params.gridDims_count.x);
  let gy = i32(params.gridDims_count.y);
  let gz = i32(params.gridDims_count.z);
  let base = vec3<i32>(floor(rel - vec3<f32>(0.5)));
  if (base.x < 1 || base.y < 1 || base.z < 1 || base.x >= gx - 3 || base.y >= gy - 3 || base.z >= gz - 3) {
    return;
  }

  let fx = rel - vec3<f32>(base);
  var w: array<vec3<f32>, 3>;
  w[0] = 0.5 * (vec3<f32>(1.5) - fx) * (vec3<f32>(1.5) - fx);
  w[1] = vec3<f32>(0.75) - (fx - vec3<f32>(1.0)) * (fx - vec3<f32>(1.0));
  w[2] = 0.5 * (fx - vec3<f32>(0.5)) * (fx - vec3<f32>(0.5));

  // Elastoplastic clay pressure + shear resistance (soft plasticine yield)
  let jp = clamp(p.c0_jp.w, 0.52, 1.65);
  let stiff = params.sim_dt_grav_time.w;
  let pressure = clamp(-stiff * (jp - 1.0), -28.0, 32.0);
  let dt = params.sim_dt_grav_time.x;
  let stressScale = -dt * 4.0 * invDx * invDx * 0.085;
  let diagStress = stressScale * pressure;

  let mass = p.pos_mass.w;
  let vel = p.vel_state.xyz;
  let c0 = p.c0_jp.xyz;
  let c1 = p.c1_rad.xyz;
  let c2 = p.c2_home.xyz;

  for (var i = 0; i < 3; i = i + 1) {
    for (var j = 0; j < 3; j = j + 1) {
      for (var k = 0; k < 3; k = k + 1) {
        let weight = w[i].x * w[j].y * w[k].z;
        let dpos = (vec3<f32>(f32(i), f32(j), f32(k)) - fx) * dx;
        let apicV = vec3<f32>(dot(c0, dpos), dot(c1, dpos), dot(c2, dpos));
        let mom = (vel + apicV) * mass + dpos * diagStress;
        let wm = weight * mass;
        let wp = weight * mom;
        let cell = gridIndex(base.x + i, base.y + j, base.z + k) * 4u;
        atomicAdd(&gridAtomic[cell + 0u], i32(clamp(wp.x * FIXED_SCALE, -2e8, 2e8)));
        atomicAdd(&gridAtomic[cell + 1u], i32(clamp(wp.y * FIXED_SCALE, -2e8, 2e8)));
        atomicAdd(&gridAtomic[cell + 2u], i32(clamp(wp.z * FIXED_SCALE, -2e8, 2e8)));
        atomicAdd(&gridAtomic[cell + 3u], i32(clamp(wm * FIXED_SCALE, 0.0, 2e8)));
      }
    }
  }
}

@compute @workgroup_size(64)
fn grid_update(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let gx = params.gridDims_count.x;
  let gy = params.gridDims_count.y;
  let gz = params.gridDims_count.z;
  let total = gx * gy * gz;
  if (idx >= total) { return; }

  let b = idx * 4u;
  let m = f32(atomicLoad(&gridAtomic[b + 3u])) * INV_FIXED;
  if (m <= 1e-5) {
    gridVel[idx] = vec4<f32>(0.0);
    return;
  }

  let invM = 1.0 / m;
  var v = vec3<f32>(
    f32(atomicLoad(&gridAtomic[b + 0u])) * INV_FIXED,
    f32(atomicLoad(&gridAtomic[b + 1u])) * INV_FIXED,
    f32(atomicLoad(&gridAtomic[b + 2u])) * INV_FIXED
  ) * invM;

  let dt = params.sim_dt_grav_time.x;
  v.y += params.sim_dt_grav_time.y * dt;

  // Cell coordinates
  let iz = idx / (gx * gy);
  let rem = idx - iz * (gx * gy);
  let iy = rem / gx;
  let ix = rem - iy * gx;

  let worldPos = params.gridOrigin_dx.xyz + vec3<f32>(f32(ix), f32(iy), f32(iz)) * params.gridOrigin_dx.w;

  // Sticky clay collision on arena deck (y = 0.04) + radial deck edge clamp
  if (worldPos.y <= 0.06 && v.y < 0.0) {
    v.y = 0.0;
    v.x *= 0.62; // sticky clay friction so splats stay put on the deck!
    v.z *= 0.62;
  }
  if (ix < 2 && v.x < 0.0) { v.x = 0.0; }
  if (ix >= gx - 2 && v.x > 0.0) { v.x = 0.0; }
  if (iz < 2 && v.z < 0.0) { v.z = 0.0; }
  if (iz >= gz - 2 && v.z > 0.0) { v.z = 0.0; }

  let spd = length(v);
  if (spd > 18.0) { v = v * (18.0 / spd); }
  gridVel[idx] = vec4<f32>(v, m);
}

fn applyImpactToParticle(
  pPos: vec3<f32>,
  pVel: vec3<f32>,
  pState: f32,
  pRest: vec3<f32>,
  pDmg: f32,
  pRad: f32,
  pFighter: f32,
  pZone: f32,
  impPosRad: vec4<f32>,
  impDirForce: vec4<f32>,
  impMeta: vec4<f32>,
  pi: u32
) -> array<vec4<f32>, 3> {
  var outVelState = vec4<f32>(pVel, pState);
  var outRestDmg = vec4<f32>(pRest, pDmg);
  var outRad = vec4<f32>(pRad, 0.0, 0.0, 0.0);

  if (impPosRad.w <= 0.001) {
    return array<vec4<f32>, 3>(outVelState, outRestDmg, outRad);
  }
  let targetFighter = impMeta.x;
  let targetZone = impMeta.y;
  let squashAmt = impMeta.z;
  let detachStrength = impMeta.w;

  // Allow impact to hit matching fighter (or loose clay if targetFighter < -0.5)
  let matchesOwner = abs(pFighter - targetFighter) < 0.25;
  if (pState < 0.5 && !matchesOwner) {
    return array<vec4<f32>, 3>(outVelState, outRestDmg, outRad);
  }

  let toP = pPos - impPosRad.xyz;
  let d = length(toP);
  let rad = impPosRad.w;
  let zoneMatch = (targetZone < -0.5) || (abs(pZone - targetZone) < 0.25);

  if (pState < 0.5 && d < rad * 1.65) {
    let dir = normalize(impDirForce.xyz + vec3<f32>(0.0, 0.0001, 0.0));
    let clumpHash = hash11(dot(floor(pPos * 9.0), vec3<f32>(1.7, 3.1, 5.3)) + floor(params.sim_dt_grav_time.z * 2.0));
    let jitter = vec3<f32>(
      hash11(f32(pi) * 1.17 + params.sim_dt_grav_time.z) - 0.5,
      hash11(f32(pi) * 2.31 + params.sim_dt_grav_time.z) * 0.65,
      hash11(f32(pi) * 3.73 + params.sim_dt_grav_time.z) - 0.5
    );

    if (detachStrength > 0.01 && d < rad * 0.80 && (zoneMatch || d < rad * 0.52) && clumpHash < detachStrength) {
      // Tear off cohesive clay clump on hard charged punches / fatigued dents
      let clumpVel = dir * (impDirForce.w * 0.55) + jitter * (impDirForce.w * 0.14) + vec3<f32>(0.0, 1.1, 0.0);
      outVelState = vec4<f32>(clumpVel, 1.0);
      outRestDmg.w = 1.0;
    } else {
      // Deep plasticine concave crater + raised displaced rim + downward sag on same-spot hits!
      let crater = smoothstep(rad * 1.15, 0.0, d);
      let rim = smoothstep(rad * 0.45, rad * 0.95, d) * smoothstep(rad * 1.60, rad * 1.0, d);
      let tangentDir = normalize(toP - dir * dot(toP, dir) + vec3<f32>(0.0001, 0.001, 0.0001));
      var newRest = pRest * (1.0 - 0.25 * crater);
      newRest += vec3<f32>(dir.x * 0.045 * crater, -0.048 * crater * (0.45 + pDmg * 1.2) - squashAmt * 0.065 * crater, dir.z * 0.032 * crater);
      newRest += tangentDir * (0.075 * rim);
      if (squashAmt > 0.20) {
        newRest.y *= (1.0 - squashAmt * 0.28 * crater);
        newRest.x *= (1.0 + squashAmt * 0.20 * (crater + rim * 0.5));
        newRest.z *= (1.0 + squashAmt * 0.20 * (crater + rim * 0.5));
      }
      let nextDmg = min(1.0, pDmg + (0.28 + 0.18 * pDmg) * crater + 0.10 * rim);
      outRestDmg = vec4<f32>(newRest, nextDmg);
      outVelState = vec4<f32>(pVel + dir * impDirForce.w * (0.26 * crater), 0.0);
    }
  } else if (pState >= 0.5 && d < rad * 2.2) {
    // Displace loose floor clay puddles coherently on heavy ground impacts
    let blastDir = normalize(toP + vec3<f32>(0.0, 0.45, 0.0));
    let fall = clamp(1.0 - d / (rad * 2.2), 0.0, 1.0);
    outVelState = vec4<f32>(pVel + blastDir * impDirForce.w * 0.42 * fall, pState);
  }
  return array<vec4<f32>, 3>(outVelState, outRestDmg, outRad);
}

@compute @workgroup_size(64)
fn g2p_and_bones(@builtin(global_invocation_id) gid: vec3<u32>) {
  let pi = gid.x;
  if (pi >= params.gridDims_count.w) { return; }
  var p = particles[pi];
  let dt = params.sim_dt_grav_time.x;
  let dx = params.gridOrigin_dx.w;
  let invDx = 1.0 / dx;

  let gx = i32(params.gridDims_count.x);
  let gy = i32(params.gridDims_count.y);
  let gz = i32(params.gridDims_count.z);
  let rel = (p.pos_mass.xyz - params.gridOrigin_dx.xyz) * invDx;
  let base = vec3<i32>(floor(rel - vec3<f32>(0.5)));

  var gridV = p.vel_state.xyz;
  var c0 = vec3<f32>(0.0);
  var c1 = vec3<f32>(0.0);
  var c2 = vec3<f32>(0.0);

  if (base.x >= 1 && base.y >= 1 && base.z >= 1 && base.x < gx - 3 && base.y < gy - 3 && base.z < gz - 3) {
    let fx = rel - vec3<f32>(base);
    var w: array<vec3<f32>, 3>;
    w[0] = 0.5 * (vec3<f32>(1.5) - fx) * (vec3<f32>(1.5) - fx);
    w[1] = vec3<f32>(0.75) - (fx - vec3<f32>(1.0)) * (fx - vec3<f32>(1.0));
    w[2] = 0.5 * (fx - vec3<f32>(0.5)) * (fx - vec3<f32>(0.5));

    gridV = vec3<f32>(0.0);
    let cScale = 4.0 * invDx * invDx;
    for (var i = 0; i < 3; i = i + 1) {
      for (var j = 0; j < 3; j = j + 1) {
        for (var k = 0; k < 3; k = k + 1) {
          let weight = w[i].x * w[j].y * w[k].z;
          let dpos = (vec3<f32>(f32(i), f32(j), f32(k)) - fx) * dx;
          let gv = gridVel[gridIndex(base.x + i, base.y + j, base.z + k)].xyz;
          gridV += weight * gv;
          let wg = weight * cScale;
          c0 += (wg * gv.x) * dpos;
          c1 += (wg * gv.y) * dpos;
          c2 += (wg * gv.z) * dpos;
        }
      }
    }
  }

  let boneIdx = clamp(u32(round(p.rest_bone.w)), 0u, 23u);
  let fighterSlot = select(0.0, 1.0, boneIdx >= 12u);
  let bone = bones[boneIdx];
  let zoneId = bone.origin_zone.w;

  var vel = mix(p.vel_state.xyz, gridV, select(0.94, 0.40, p.vel_state.w < 0.5));
  var state = p.vel_state.w;
  var rest = p.rest_bone.xyz;
  var dmg = p.color_dmg.w;
  var radScale = p.c1_rad.w;

  // Apply both combat impact events
  let r0 = applyImpactToParticle(p.pos_mass.xyz, vel, state, rest, dmg, radScale, fighterSlot, zoneId, params.imp0_pos_rad, params.imp0_dir_force, params.imp0_meta, pi);
  vel = r0[0].xyz; state = r0[0].w; rest = r0[1].xyz; dmg = r0[1].w;
  let r1 = applyImpactToParticle(p.pos_mass.xyz, vel, state, rest, dmg, radScale, fighterSlot, zoneId, params.imp1_pos_rad, params.imp1_dir_force, params.imp1_meta, pi);
  vel = r1[0].xyz; state = r1[0].w; rest = r1[1].xyz; dmg = r1[1].w;

  // Severed-limb cascade: if bone became severed while particle is bound, drop whole limb!
  if (state < 0.5 && bone.axisZ_intact.w < 0.5) {
    state = 1.0;
    let jx = (hash11(f32(pi) * 1.9 + params.sim_dt_grav_time.z) - 0.5) * 2.2;
    let jz = (hash11(f32(pi) * 4.3 + params.sim_dt_grav_time.z) - 0.5) * 1.8;
    vel += vec3<f32>(jx, 1.5, jz);
    dmg = max(dmg, 0.75);
  }

  var pos = p.pos_mass.xyz;

  if (state < 0.5) {
    // Bound clay particle: cohesive viscoelastic spring toward sculpted bone + Hold-to-Morph inflation + Butt-Slam squash!
    let morph = max(bone.axisX_morph.w, 0.55);
    let squash = clamp(bone.axisY_squash.w, 0.0, 0.72);
    let sx = morph * (1.0 + squash * 0.55);
    let sy = mix(morph, 1.0, 0.45) * (1.0 - squash * 0.52);
    let sz = morph * (1.0 + squash * 0.55);

    let localScaled = vec3<f32>(rest.x * sx, rest.y * sy, rest.z * sz);
    let targetPos = bone.origin_zone.xyz
      + bone.axisX_morph.xyz * localScaled.x
      + bone.axisY_squash.xyz * localScaled.y
      + bone.axisZ_intact.xyz * localScaled.z;

    let diff = targetPos - pos;
    let dist = length(diff);
    // Keep squishy lag on fast punches/kicks while preventing tunneling on huge teleports
    if (dist > 2.4) {
      pos = targetPos;
      vel = vec3<f32>(0.0);
    } else {
      let springK = 390.0;
      let dampC = 28.0;
      vel += (diff * springK - vel * dampC) * dt;
      pos += vel * dt;
    }
    radScale = clamp(0.95 + (morph - 1.0) * 0.48 + squash * 0.35, 0.78, 1.85);
  } else {
    // Loose or absorbing MLS-MPM clay particle on the arena floor / flying through air!
    // Check vacuum re-absorption from Fighter 0 or Fighter 1 (Down + Guard!)
    var absorbed = false;
    for (var fi = 0; fi < 2; fi = fi + 1) {
      let aPosRad = select(params.abs1_pos_rad, params.abs0_pos_rad, fi == 0);
      let aMeta = select(params.abs1_targetBone, params.abs0_targetBone, fi == 0);
      if (aPosRad.w > 0.1) {
        let toFighter = aPosRad.xyz - pos;
        let distF = length(toFighter);
        if (distF < aPosRad.w) {
          state = 2.0;
          let tgtBoneIdx = clamp(u32(round(aMeta.x)), 0u, 23u);
          let tgtBone = bones[tgtBoneIdx];
          // Pull smoothly in a swirling clay vortex right onto the missing/damaged bone!
          let toBone = tgtBone.origin_zone.xyz - pos;
          let dBone = length(toBone);
          let swirl = cross(normalize(toBone + vec3<f32>(0.001)), vec3<f32>(0.0, 1.0, 0.0)) * 2.4;
          vel = mix(vel, normalize(toBone + vec3<f32>(0.001)) * aMeta.z + swirl, clamp(dt * 9.0, 0.0, 1.0));
          pos += vel * dt;
          if (dBone < 0.24) {
            // Re-bind to the absorbing fighter's target bone WHILE KEEPING p.color_dmg.rgb -> PATCHWORK CLAY!!
            p.rest_bone = vec4<f32>(
              (hash11(f32(pi) * 7.1) - 0.5) * 0.16,
              (hash11(f32(pi) * 11.3) - 0.5) * 0.26,
              (hash11(f32(pi) * 13.7) - 0.5) * 0.16,
              f32(tgtBoneIdx)
            );
            state = 0.0;
            dmg = 0.15;
            vel = vec3<f32>(0.0);
          }
          absorbed = true;
          break;
        }
      }
    }

    if (!absorbed) {
      if (state > 1.5) { state = 1.0; }
      pos += vel * dt;
      // Floor splat & deck bounds
      if (pos.y < 0.055) {
        pos.y = 0.055;
        vel.y = max(vel.y, 0.0) * -0.05;
        vel.x *= 0.82;
        vel.z *= 0.82;
        radScale = mix(radScale, 1.45, 0.14); // squashed cohesive clay puddle on deck!
      }
      let rDeck = length(pos.xz);
      if (rDeck > 8.15) {
        let clampedXZ = normalize(pos.xz) * 8.15;
        pos.x = clampedXZ.x;
        pos.z = clampedXZ.y;
        vel.x *= -0.25;
        vel.z *= -0.25;
      }
    }
  }

  let traceC = c0.x + c1.y + c2.z;
  let nextJp = clamp(p.c0_jp.w * (1.0 + dt * traceC * 0.35), 0.55, 1.55);

  p.pos_mass = vec4<f32>(pos, p.pos_mass.w);
  p.vel_state = vec4<f32>(vel, state);
  p.rest_bone = vec4<f32>(rest, p.rest_bone.w);
  p.color_dmg = vec4<f32>(p.color_dmg.rgb, dmg);
  p.c0_jp = vec4<f32>(c0, nextJp);
  p.c1_rad = vec4<f32>(c1, radScale);
  p.c2_home = vec4<f32>(c2, p.c2_home.w);
  particles[pi] = p;
}
`;

// Sculpted stop-motion anatomical shapes per bone slot (100% total share -> continuous limbs, fists, planted feet, eyes & clay butt!)
const BONE_CLAY_SHAPES = [
  { slot: 0, kind: 'torso', share: 0.16, rx: 0.125, ry: 0.23, rz: 0.12 },    // athletic sculpted clay torso
  { slot: 1, kind: 'head', share: 0.15, rx: 0.145, ry: 0.15, rz: 0.145 },    // round clay head + eyes + headband
  { slot: 2, kind: 'butt', share: 0.11, rx: 0.135, ry: 0.11, rz: 0.145 },    // expressive double-cheek clay butt
  { slot: 3, kind: 'capsule', share: 0.065, rx: 0.052, ry: 0.17, rz: 0.052 },// L upper arm
  { slot: 4, kind: 'forearm', share: 0.080, rx: 0.054, ry: 0.175, rz: 0.054 },// L forearm + sculpted fist
  { slot: 5, kind: 'capsule', share: 0.065, rx: 0.052, ry: 0.17, rz: 0.052 },// R upper arm
  { slot: 6, kind: 'forearm', share: 0.080, rx: 0.054, ry: 0.175, rz: 0.054 },// R forearm + sculpted fist
  { slot: 7, kind: 'capsule', share: 0.070, rx: 0.064, ry: 0.215, rz: 0.064 },// L thigh
  { slot: 8, kind: 'shin', share: 0.075, rx: 0.056, ry: 0.215, rz: 0.056 },  // L shin + planted foot
  { slot: 9, kind: 'capsule', share: 0.070, rx: 0.064, ry: 0.215, rz: 0.064 },// R thigh
  { slot: 10, kind: 'shin', share: 0.075, rx: 0.056, ry: 0.215, rz: 0.056 }, // R shin + planted foot
];

function seededRand(seedObj) {
  seedObj.s = (seedObj.s * 1664525 + 1013904223) >>> 0;
  return seedObj.s / 4294967296;
}

export function createClayMpmEngine(gpu, qualityPreset = 'balanced') {
  const { device } = gpu;
  const presetCounts = {
    efficient: 1400,
    balanced: gpu.isFallback ? 2400 : 3600,
    high: gpu.isFallback ? 3200 : 5400,
    ultra: gpu.isFallback ? 4000 : 7600,
    cloudUltra: gpu.isFallback ? 4096 : 16384,
  };
  let numParticles = presetCounts[qualityPreset] || presetCounts.balanced;

  const PARTICLE_FLOATS = 28; // 7 * vec4<f32> = 112 bytes
  const PARTICLE_BYTES = PARTICLE_FLOATS * 4;
  const BONE_FLOATS = 16; // 4 * vec4<f32> = 64 bytes
  const PARAMS_BYTES = 208; // 13 * vec4 = 208 bytes

  const paramsBuf = device.createBuffer({
    label: 'mpm_params',
    size: PARAMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const gridAtomicBuf = device.createBuffer({
    label: 'mpm_grid_atomic',
    size: GRID_CELLS * 16,
    usage: GPUBufferUsage.STORAGE,
  });
  const gridVelBuf = device.createBuffer({
    label: 'mpm_grid_vel',
    size: GRID_CELLS * 16,
    usage: GPUBufferUsage.STORAGE,
  });
  const bonesBuf = device.createBuffer({
    label: 'mpm_bones',
    size: TOTAL_BONES * BONE_FLOATS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });

  let particleBuf = null;
  let bindGroup = null;

  const mod = device.createShaderModule({ label: 'clay_mpm_wgsl', code: CLAY_MPM_WGSL });
  const bgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
    ],
  });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  const pClear = device.createComputePipeline({ layout: pipeLayout, compute: { module: mod, entryPoint: 'clear_grid' } });
  const pP2G = device.createComputePipeline({ layout: pipeLayout, compute: { module: mod, entryPoint: 'p2g' } });
  const pGrid = device.createComputePipeline({ layout: pipeLayout, compute: { module: mod, entryPoint: 'grid_update' } });
  const pG2P = device.createComputePipeline({ layout: pipeLayout, compute: { module: mod, entryPoint: 'g2p_and_bones' } });

  const boneCpuData = new Float32Array(TOTAL_BONES * BONE_FLOATS);
  const paramsU32 = new Uint32Array(PARAMS_BYTES / 4);
  const paramsF32 = new Float32Array(paramsU32.buffer);

  // Pending combat impulse queue (flushed per frame)
  const pendingImpacts = [];
  const absorbStates = [
    { active: false, pos: [0, 0, 0], radius: 0, targetBone: 3, targetZone: 3, strength: 10 },
    { active: false, pos: [0, 0, 0], radius: 0, targetBone: 15, targetZone: 3, strength: 10 },
  ];

  let lastP1Color = [0.25, 0.66, 0.58];
  let lastP2Color = [0.90, 0.62, 0.22];

  function allocateParticles(count) {
    numParticles = count;
    particleBuf?.destroy();
    particleBuf = device.createBuffer({
      label: 'mpm_particles',
      size: numParticles * PARTICLE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    bindGroup = device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: paramsBuf } },
        { binding: 1, resource: { buffer: particleBuf } },
        { binding: 2, resource: { buffer: gridAtomicBuf } },
        { binding: 3, resource: { buffer: gridVelBuf } },
        { binding: 4, resource: { buffer: bonesBuf } },
      ],
    });
  }

  const GOLDEN_ANGLE = 2.399963229728653;

  function sampleFibonacciVolume(idx, total) {
    const t = (idx + 0.5) / Math.max(total, 1);
    const y = 1.0 - 2.0 * t;
    const sinTheta = Math.sqrt(Math.max(0, 1.0 - y * y));
    const phi = idx * GOLDEN_ANGLE;
    // Alternate outer skin shell (0.84..0.98) and cohesive core (0.42..0.72)
    const shell = (idx % 3 === 0) ? (0.42 + 0.30 * ((idx % 5) / 4)) : (0.84 + 0.14 * ((idx % 4) / 3));
    return [
      Math.cos(phi) * sinTheta * shell,
      y * shell,
      Math.sin(phi) * sinTheta * shell,
    ];
  }

  function resetParticles(p1Color, p2Color, p1Bones, p2Bones) {
    lastP1Color = p1Color;
    lastP2Color = p2Color;
    if (!particleBuf) allocateParticles(numParticles);

    const data = new Float32Array(numParticles * PARTICLE_FLOATS);
    const half = Math.floor(numParticles / 2);
    const rng = { s: 42191 };

    const colors = [p1Color, p2Color];
    const bandColors = [
      [0.86, 0.22, 0.18], // crimson martial headband for P1
      [0.16, 0.14, 0.16], // obsidian martial headband for P2
    ];
    const boneSets = [p1Bones, p2Bones];

    for (let f = 0; f < 2; f++) {
      const start = f === 0 ? 0 : half;
      const count = f === 0 ? half : numParticles - half;
      const baseCol = colors[f];
      const bandCol = bandColors[f];
      const bonesF = boneSets[f];
      const facing = f === 0 ? 1 : -1;

      let cursor = 0;
      for (let sIdx = 0; sIdx < BONE_CLAY_SHAPES.length; sIdx++) {
        const shape = BONE_CLAY_SHAPES[sIdx];
        const segCount =
          sIdx === BONE_CLAY_SHAPES.length - 1
            ? count - cursor
            : Math.max(1, Math.round(count * shape.share));
        const bone = bonesF?.[shape.slot];
        const bOrig = bone ? bone.origin : [f === 0 ? -2.0 : 2.0, 1.1, 0];
        const ax = bone ? bone.axisX : [1, 0, 0];
        const ay = bone ? bone.axisY : [0, 1, 0];
        const az = bone ? bone.axisZ : [0, 0, 1];

        for (let k = 0; k < segCount && cursor < count; k++, cursor++) {
          const pi = start + cursor;
          const off = pi * PARTICLE_FLOATS;
          let lx = 0, ly = 0, lz = 0;
          let cr = baseCol[0] * (0.97 + seededRand(rng) * 0.06);
          let cg = baseCol[1] * (0.97 + seededRand(rng) * 0.06);
          let cb = baseCol[2] * (0.97 + seededRand(rng) * 0.06);

          if (shape.kind === 'capsule' || shape.kind === 'forearm' || shape.kind === 'shin') {
            // Stratified Golden-Angle cylindrical + rounded hemispherical joint caps
            const t = ((k + 0.5) / segCount) * 2.0 - 1.0; // -1..+1
            const ang = k * GOLDEN_ANGLE;
            const radialLayer = (k % 3 === 0) ? 0.42 : (k % 3 === 1) ? 0.74 : 0.96;
            const capFactor = Math.max(0, (Math.abs(t) - 0.68) / 0.32);
            const capEnv = Math.sqrt(Math.max(0.18, 1.0 - capFactor * capFactor));
            let rad = shape.rx * capEnv;
            if (shape.kind === 'forearm' && t > 0.60) {
              rad = shape.rx * 1.44 * Math.max(0.45, capEnv);
            } else if (shape.kind === 'shin' && t > 0.66) {
              rad = shape.rx * 1.38 * Math.max(0.48, capEnv);
            }
            lx = Math.cos(ang) * rad * radialLayer;
            lz = Math.sin(ang) * rad * radialLayer;
            ly = t * shape.ry;
          } else if (shape.kind === 'butt') {
            // Sculpted stop-motion double-cheek clay butt via Golden-Angle packing
            const halfCheek = Math.max(1, Math.ceil(segCount / 2));
            const [ux, uy, uz] = sampleFibonacciVolume(Math.floor(k / 2), halfCheek);
            const cheekSign = (k % 2 === 0) ? 1 : -1;
            lx = ux * shape.rx * 0.85 - 0.03 * facing;
            ly = uy * shape.ry;
            lz = uz * (shape.rz * 0.58) + cheekSign * 0.055;
            cr = Math.min(1, cr * 1.04);
            cg = Math.min(1, cg * 1.02);
          } else if (shape.kind === 'head') {
            const [ux, uy, uz] = sampleFibonacciVolume(k, segCount);
            lx = ux * shape.rx;
            ly = uy * shape.ry + 0.04;
            lz = uz * shape.rz;

            // Expressive dark obsidian clay eyes on front face + sculpted headband!
            const frontFace = f === 0 ? lx > 0.065 : lx < -0.065;
            if (frontFace && ly > 0.02 && ly < 0.095 && Math.abs(lz) > 0.025 && Math.abs(lz) < 0.095) {
              cr = 0.05; cg = 0.05; cb = 0.06;
            } else if (ly > 0.105 && ly < 0.148) {
              cr = bandCol[0]; cg = bandCol[1]; cb = bandCol[2];
            }
          } else {
            // Torso core: continuous tapered athletic clay chest/waist
            const [ux, uy, uz] = sampleFibonacciVolume(k, segCount);
            const taper = 0.85 + (uy + 1.0) * 0.14;
            lx = ux * shape.rx * taper;
            ly = uy * shape.ry;
            lz = uz * shape.rz * taper;
          }

          const wx = bOrig[0] + ax[0] * lx + ay[0] * ly + az[0] * lz;
          const wy = Math.max(0.055, bOrig[1] + ax[1] * lx + ay[1] * ly + az[1] * lz);
          const wz = bOrig[2] + ax[2] * lx + ay[2] * ly + az[2] * lz;

          data[off + 0] = wx;
          data[off + 1] = wy;
          data[off + 2] = wz;
          data[off + 3] = 1.0; // mass

          data[off + 4] = 0;
          data[off + 5] = 0;
          data[off + 6] = 0;
          data[off + 7] = 0; // state = bound

          data[off + 8] = lx;
          data[off + 9] = ly;
          data[off + 10] = lz;
          data[off + 11] = f * BONES_PER_FIGHTER + shape.slot;

          data[off + 12] = cr;
          data[off + 13] = cg;
          data[off + 14] = cb;
          data[off + 15] = 0.0; // dent/wetness

          data[off + 16] = 0; data[off + 17] = 0; data[off + 18] = 0; data[off + 19] = 1.0; // Jp = 1
          data[off + 20] = 0; data[off + 21] = 0; data[off + 22] = 0; data[off + 23] = 1.0; // radScale = 1
          data[off + 24] = 0; data[off + 25] = 0; data[off + 26] = 0; data[off + 27] = f;   // owner
        }
      }
    }

    device.queue.writeBuffer(particleBuf, 0, data);
    pendingImpacts.length = 0;
  }

  function updateBones(p1Bones, p2Bones) {
    const sets = [p1Bones, p2Bones];
    for (let f = 0; f < 2; f++) {
      const bs = sets[f];
      for (let i = 0; i < BONES_PER_FIGHTER; i++) {
        const b = bs[i];
        const off = (f * BONES_PER_FIGHTER + i) * BONE_FLOATS;
        if (!b) continue;
        boneCpuData[off + 0] = b.origin[0];
        boneCpuData[off + 1] = b.origin[1];
        boneCpuData[off + 2] = b.origin[2];
        boneCpuData[off + 3] = BONE_TO_ZONE[i];

        boneCpuData[off + 4] = b.axisX[0];
        boneCpuData[off + 5] = b.axisX[1];
        boneCpuData[off + 6] = b.axisX[2];
        boneCpuData[off + 7] = b.morphScale ?? 1.0;

        boneCpuData[off + 8] = b.axisY[0];
        boneCpuData[off + 9] = b.axisY[1];
        boneCpuData[off + 10] = b.axisY[2];
        boneCpuData[off + 11] = b.squash ?? 0.0;

        boneCpuData[off + 12] = b.axisZ[0];
        boneCpuData[off + 13] = b.axisZ[1];
        boneCpuData[off + 14] = b.axisZ[2];
        boneCpuData[off + 15] = b.intact ? 1.0 : 0.0;
      }
    }
    device.queue.writeBuffer(bonesBuf, 0, boneCpuData);
  }

  function triggerImpact({ pos, radius = 0.48, dir = [1, 0.3, 0], force = 6.5, targetFighter = 1, targetZone = -1, squash = 0.0, detachStrength = 0.0 }) {
    if (pendingImpacts.length >= 2) pendingImpacts.shift();
    pendingImpacts.push({ pos, radius, dir, force, targetFighter, targetZone, squash, detachStrength });
  }

  function setAbsorbState(fighterSlot, { active, pos, radius = 2.8, targetBone = 3, targetZone = 3, strength = 11.5 }) {
    const a = absorbStates[fighterSlot];
    if (!a) return;
    a.active = Boolean(active);
    if (pos) {
      a.pos[0] = pos[0];
      a.pos[1] = pos[1];
      a.pos[2] = pos[2];
    }
    a.radius = active ? radius : 0;
    a.targetBone = fighterSlot * BONES_PER_FIGHTER + targetBone;
    a.targetZone = targetZone;
    a.strength = strength;
  }

  function encodeStep(encoder, dt, time, efficiencyMode = false) {
    const safeDt = Math.min(Math.max(dt, 0.002), 0.022);
    const substeps = efficiencyMode || gpu.isFallback ? 1 : 2;
    const subDt = safeDt / substeps;

    const imp0 = pendingImpacts[0] || null;
    const imp1 = pendingImpacts[1] || null;

    paramsF32[0] = GRID_MIN_X;
    paramsF32[1] = GRID_MIN_Y;
    paramsF32[2] = GRID_MIN_Z;
    paramsF32[3] = GRID_DX;

    paramsU32[4] = GRID_X;
    paramsU32[5] = GRID_Y;
    paramsU32[6] = GRID_Z;
    paramsU32[7] = numParticles;

    paramsF32[8] = subDt;
    paramsF32[9] = -14.8; // gravity
    paramsF32[10] = time;
    paramsF32[11] = 24.0; // clay elastoplastic stiffness

    // Impact 0
    if (imp0) {
      paramsF32[12] = imp0.pos[0]; paramsF32[13] = imp0.pos[1]; paramsF32[14] = imp0.pos[2]; paramsF32[15] = imp0.radius;
      paramsF32[16] = imp0.dir[0]; paramsF32[17] = imp0.dir[1]; paramsF32[18] = imp0.dir[2]; paramsF32[19] = imp0.force;
      paramsF32[20] = imp0.targetFighter; paramsF32[21] = imp0.targetZone; paramsF32[22] = imp0.squash; paramsF32[23] = imp0.detachStrength || 0;
    } else {
      paramsF32.fill(0, 12, 24);
    }

    // Impact 1
    if (imp1) {
      paramsF32[24] = imp1.pos[0]; paramsF32[25] = imp1.pos[1]; paramsF32[26] = imp1.pos[2]; paramsF32[27] = imp1.radius;
      paramsF32[28] = imp1.dir[0]; paramsF32[29] = imp1.dir[1]; paramsF32[30] = imp1.dir[2]; paramsF32[31] = imp1.force;
      paramsF32[32] = imp1.targetFighter; paramsF32[33] = imp1.targetZone; paramsF32[34] = imp1.squash; paramsF32[35] = imp1.detachStrength || 0;
    } else {
      paramsF32.fill(0, 24, 36);
    }

    // Absorb 0 & 1
    const a0 = absorbStates[0];
    paramsF32[36] = a0.pos[0]; paramsF32[37] = a0.pos[1]; paramsF32[38] = a0.pos[2]; paramsF32[39] = a0.active ? a0.radius : 0;
    paramsF32[40] = a0.targetBone; paramsF32[41] = a0.targetZone; paramsF32[42] = a0.strength; paramsF32[43] = 0;

    const a1 = absorbStates[1];
    paramsF32[44] = a1.pos[0]; paramsF32[45] = a1.pos[1]; paramsF32[46] = a1.pos[2]; paramsF32[47] = a1.active ? a1.radius : 0;
    paramsF32[48] = a1.targetBone; paramsF32[49] = a1.targetZone; paramsF32[50] = a1.strength; paramsF32[51] = 1;

    device.queue.writeBuffer(paramsBuf, 0, paramsU32);
    pendingImpacts.length = 0;

    const wgGrid = Math.ceil(GRID_CELLS / 64);
    const wgPart = Math.ceil(numParticles / 64);

    for (let s = 0; s < substeps; s++) {
      const pass = encoder.beginComputePass({ label: 'clay_mpm_step' });
      pass.setBindGroup(0, bindGroup);
      pass.setPipeline(pClear);
      pass.dispatchWorkgroups(wgGrid);
      pass.setPipeline(pP2G);
      pass.dispatchWorkgroups(wgPart);
      pass.setPipeline(pGrid);
      pass.dispatchWorkgroups(wgGrid);
      pass.setPipeline(pG2P);
      pass.dispatchWorkgroups(wgPart);
      pass.end();
    }
  }

  function setQuality(preset, p1Bones, p2Bones) {
    const target = presetCounts[preset] || presetCounts.balanced;
    if (target !== numParticles) {
      allocateParticles(target);
      if (p1Bones && p2Bones) resetParticles(lastP1Color, lastP2Color, p1Bones, p2Bones);
      return true;
    }
    return false;
  }

  allocateParticles(numParticles);

  return {
    resetParticles,
    updateBones,
    triggerImpact,
    setAbsorbState,
    encodeStep,
    setQuality,
    getParticleBuffer() { return particleBuf; },
    getParticleCount() { return numParticles; },
    dispose() {
      paramsBuf.destroy();
      gridAtomicBuf.destroy();
      gridVelBuf.destroy();
      bonesBuf.destroy();
      particleBuf?.destroy();
    },
  };
}
