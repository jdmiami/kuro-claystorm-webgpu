/**
 * 3D Sculpted Clay Fighter Skeleton & Expressive Stop-Motion Martial Pose Evaluator
 * Outputs:
 *   1. Exact world joint positions (`joints`) for combat hitboxes & analytic 3D SDF evaluation
 *   2. 12 oriented `BoneTransform` frames per fighter consumed directly by the CLAY-2.5D WebGL2 renderer
 * Supports full locomotion degradation:
 *   - 2 legs intact: martial stride
 *   - 1 leg intact: asymmetric hop
 *   - 0 legs intact: grounded butt-scooting / arm-crawling & butt-bounce!
 */

import { clamp, lerp } from '../engine/math3d.js';
import { BONES_PER_FIGHTER } from '../engine/clayConstants.js';

function makeBasisFromSegment(a, b, fallbackAxis = [0, 1, 0]) {
  let yx = b[0] - a[0], yy = b[1] - a[1], yz = b[2] - a[2];
  let len = Math.hypot(yx, yy, yz);
  if (len < 1e-4) {
    yx = fallbackAxis[0]; yy = fallbackAxis[1]; yz = fallbackAxis[2];
    len = Math.hypot(yx, yy, yz) || 1;
  }
  yx /= len; yy /= len; yz /= len;
  // Build orthogonal X and Z axes
  let refX = 0, refY = 0, refZ = 1;
  if (Math.abs(yz) > 0.92) { refX = 1; refY = 0; refZ = 0; }
  let xx = yy * refZ - yz * refY;
  let xy = yz * refX - yx * refZ;
  let xz = yx * refY - yy * refX;
  const xl = Math.hypot(xx, xy, xz) || 1;
  xx /= xl; xy /= xl; xz /= xl;
  const zx = xy * yz - xz * yy;
  const zy = xz * yx - xx * yz;
  const zz = xx * yy - xy * yx;
  return {
    origin: [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5],
    axisX: [xx, xy, xz],
    axisY: [yx, yy, yz],
    axisZ: [zx, zy, zz],
  };
}

function solveTwoBone(root, target, l1, l2, bendHint) {
  const dx = target[0] - root[0];
  const dy = target[1] - root[1];
  const dz = target[2] - root[2];
  const d = clamp(Math.hypot(dx, dy, dz), 0.05, l1 + l2 - 0.01);
  const ux = dx / d, uy = dy / d, uz = dz / d;
  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Orthogonalize bendHint against u
  const dotH = bendHint[0] * ux + bendHint[1] * uy + bendHint[2] * uz;
  let bx = bendHint[0] - dotH * ux;
  let by = bendHint[1] - dotH * uy;
  let bz = bendHint[2] - dotH * uz;
  const bl = Math.hypot(bx, by, bz) || 1;
  bx /= bl; by /= bl; bz /= bl;

  const mid = [
    root[0] + (ux * cosA + bx * sinA) * l1,
    root[1] + (uy * cosA + by * sinA) * l1,
    root[2] + (uz * cosA + bz * sinA) * l1,
  ];
  const end = [root[0] + ux * d, root[1] + uy * d, root[2] + uz * d];
  return [mid, end];
}

function ozzLerp(a, b, t) {
  return a + (b - a) * t;
}

function ozzLerp3(out, a, b, t) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

function clampAnkleReach(hip, foot, maxLen = 0.80) {
  const dx = foot[0] - hip[0];
  const dy = foot[1] - hip[1];
  const dz = foot[2] - hip[2];
  const d = Math.hypot(dx, dy, dz);
  if (d > maxLen && d > 1e-4) {
    const s = maxLen / d;
    foot[0] = hip[0] + dx * s;
    foot[1] = Math.max(0.038, hip[1] + dy * s);
    foot[2] = hip[2] + dz * s;
    return true;
  }
  return false;
}

export function triggerOzzHitFlinch(fighter, zone = 'core', dirX = 1, strength = 1.0) {
  if (!fighter) return;
  if (!fighter._ozz) {
    fighter._ozz = {
      lastAnimState: fighter.animState || 'idle',
      lastPose: null,
      blendFromPose: null,
      blendWeight: 1.0,
      blendDuration: 0.14,
      lastTime: 0,
      smoothAimY: 0,
      flinchTimer: 0,
      flinchLean: 0,
      flinchTwist: 0,
      flinchHead: 0,
      transitionsCount: 0,
      footIkClamped: 0,
    };
  }
  const ozz = fighter._ozz;
  const relDir = (dirX >= 0 ? 1 : -1) * (fighter.facing >= 0 ? 1 : -1);
  ozz.flinchTimer = 0.24;
  const amp = clamp(strength, 0.25, 1.8);
  const limbMod = zone === 'lLeg' || zone === 'rLeg' ? 0.55 : 1.0;
  ozz.flinchLean = clamp(ozz.flinchLean - 0.36 * amp * limbMod, -0.75, 0.75);
  const twistSign = zone === 'lArm' ? -1 : zone === 'rArm' ? 1 : relDir;
  ozz.flinchTwist = clamp(ozz.flinchTwist + 0.48 * twistSign * amp, -0.85, 0.85);
  ozz.flinchHead = clamp(ozz.flinchHead + (zone === 'head' ? -0.68 : -0.25) * amp, -0.9, 0.9);
}

export function getOzzDebugStats(fighters = []) {
  let transitionsCount = 0;
  let footIkClamped = 0;
  let activeBlends = 0;
  let flinchingCount = 0;
  for (const f of fighters) {
    const ozz = f && f._ozz;
    if (!ozz) continue;
    transitionsCount += ozz.transitionsCount || 0;
    footIkClamped += ozz.footIkClamped || 0;
    if (ozz.blendWeight < 0.99) activeBlends += 1;
    if (ozz.flinchTimer > 0.01) flinchingCount += 1;
  }
  return { transitionsCount, footIkClamped, activeBlends, flinchingCount };
}

export function evaluateClaySkeleton(fighter, time) {
  const f = fighter.facing >= 0 ? 1 : -1;
  const px = fighter.pos[0];
  const py = fighter.pos[1];
  const pz = fighter.pos[2];
  const limbs = fighter.limbs;
  const anim = fighter.animState || 'idle';
  const prog = clamp(fighter.animProgress || 0, 0, 1);
  const aim = fighter.aimZone || 'mid'; // 'high' | 'mid' | 'low'
  const legsIntact = (limbs.lLeg.intact ? 1 : 0) + (limbs.rLeg.intact ? 1 : 0);

  if (!fighter._ozz) {
    fighter._ozz = {
      lastAnimState: anim,
      lastPose: null,
      blendFromPose: null,
      blendWeight: 1.0,
      blendDuration: 0.14,
      lastTime: time,
      smoothAimY: 0,
      flinchTimer: 0,
      flinchLean: 0,
      flinchTwist: 0,
      flinchHead: 0,
      transitionsCount: 0,
      footIkClamped: 0,
    };
  }
  const ozz = fighter._ozz;
  let ozzDt = time - ozz.lastTime;
  if (ozzDt < 0 || ozzDt > 0.25) ozzDt = 0.016;
  ozz.lastTime = time;

  const targetAimY = aim === 'high' ? 0.34 : aim === 'low' ? -0.44 : 0.0;
  ozz.smoothAimY = ozzLerp(ozz.smoothAimY, targetAimY, Math.min(1.0, ozzDt * 15.0));

  if (ozz.flinchTimer > 0) {
    ozz.flinchTimer = Math.max(0, ozz.flinchTimer - ozzDt);
    const decay = Math.exp(-ozzDt * 12.0);
    ozz.flinchLean *= decay;
    ozz.flinchTwist *= decay;
    ozz.flinchHead *= decay;
  } else {
    ozz.flinchLean = 0;
    ozz.flinchTwist = 0;
    ozz.flinchHead = 0;
  }

  // Stop-motion crisp 24fps-flavored micro bounce on idle/stride!
  const breath = Math.sin(time * 3.8 + fighter.id * 1.7) * 0.035;
  const walkCycle = time * 10.5 + fighter.id * 2.1;

  // Base pelvis height degrades naturally as legs break off!
  let pelvisY = 0.85 + breath;
  let pelvisX = 0;
  let torsoLean = 0.08;
  let torsoTwist = 0.18;
  let headTilt = 0;
  let buttPush = 0;

  if (legsIntact === 0) {
    // Grounded butt-scooting / arm-crawling!
    pelvisY = 0.22 + Math.abs(Math.sin(walkCycle * 0.9)) * (anim.startsWith('walk') ? 0.10 : 0.02);
    torsoLean = 0.22;
  } else if (legsIntact === 1) {
    // Asymmetric hopping on 1 leg!
    const hop = anim.startsWith('walk') ? Math.abs(Math.sin(walkCycle * 1.15)) * 0.22 : 0;
    pelvisY = 0.82 + hop + breath;
    torsoLean = 0.16;
  }

  if (anim === 'crouch' || anim === 'absorb') {
    pelvisY = Math.min(pelvisY, 0.54);
    torsoLean = 0.32;
  } else if (anim === 'knockdown' || anim === 'defeat') {
    pelvisY = 0.19;
    torsoLean = -1.25;
  } else if (anim === 'guard' || anim === 'parrySuccess') {
    pelvisY -= 0.07;
    torsoLean = -0.05;
  } else if (anim === 'hitstun' || anim === 'guardCrush') {
    torsoLean = -0.35 * Math.sin(prog * Math.PI);
  } else if (anim === 'launched') {
    torsoLean = -0.55;
  }

  // Smoothed ozz aim vertical offset for deliberate High/Mid/Low limb sniping
  const aimY = ozz.smoothAimY;

  // Expressive martial guard silhouette (+X = forward, +Y = up, +Z = right side)
  let handL = [0.24, pelvisY + 0.44, -0.34];
  let handR = [0.58, pelvisY + 0.36, 0.28];
  let footL = [-0.25, 0.03, -0.18];
  let footR = [0.27, 0.03, 0.18];
  let headOff = [0.05, 0.68, 0];

  if (anim === 'walkFwd' || anim === 'walkBack') {
    const dir = anim === 'walkFwd' ? 1 : -1;
    const s = Math.sin(walkCycle * dir);
    const c = Math.cos(walkCycle * dir);
    if (legsIntact === 2) {
      footL = [s * 0.36, Math.max(0.04, c * 0.20), -0.18];
      footR = [-s * 0.36, Math.max(0.04, -c * 0.20), 0.18];
      handL = [0.34 - s * 0.18, pelvisY + 0.40, -0.30];
      handR = [0.46 + s * 0.18, pelvisY + 0.36, 0.30];
    } else if (legsIntact === 1) {
      const lift = Math.max(0, Math.sin(walkCycle * 1.15)) * 0.16;
      footL = [0.06, 0.04 + lift, -0.12];
      footR = [0.06, 0.04 + lift, 0.12];
      handL = [0.42, pelvisY + 0.48, -0.42];
      handR = [0.42, pelvisY + 0.48, 0.42];
    } else {
      // Crawling / scooting hands reach forward on the floor!
      handL = [0.44 + s * 0.24, 0.08, -0.34];
      handR = [0.44 - s * 0.24, 0.08, 0.34];
    }
  } else if (anim === 'jump' || anim === 'fall' || anim === 'launched') {
    footL = [-0.22, pelvisY - 0.56, -0.20];
    footR = [0.26, pelvisY - 0.42, 0.20];
    handL = [0.25, pelvisY + 0.62, -0.38];
    handR = [0.42, pelvisY + 0.56, 0.38];
  } else if (anim === 'guard' || anim === 'parrySuccess') {
    handL = [0.48, pelvisY + 0.54, -0.16];
    handR = [0.54, pelvisY + 0.48, 0.16];
  } else if (anim === 'absorb') {
    // Vacuum sculpting stance: both hands swirling downward over fallen floor clay!
    const sw = Math.sin(time * 12);
    handL = [0.42 + sw * 0.12, 0.26, -0.34];
    handR = [0.42 - sw * 0.12, 0.26, 0.34];
  } else if (anim === 'charging') {
    // Hold-to-Morph windup anticipation!
    const ch = clamp(fighter.chargeRatio || 0, 0, 1);
    const cl = fighter.chargingLimb;
    const tremble = Math.sin(time * 42) * 0.03 * ch;
    if (cl === 'lArm') {
      torsoTwist = -0.55;
      handL = [-0.42 + tremble, pelvisY + 0.55 + aimY * 0.4, -0.46];
    } else if (cl === 'rArm') {
      torsoTwist = 0.55;
      handR = [-0.42 + tremble, pelvisY + 0.55 + aimY * 0.4, 0.46];
    } else if (cl === 'lLeg') {
      footL = [-0.48 + tremble, pelvisY - 0.18, -0.26];
    } else if (cl === 'rLeg') {
      footR = [-0.48 + tremble, pelvisY - 0.18, 0.26];
    } else if (cl === 'head') {
      torsoLean = -0.32 * ch;
      headOff = [-0.24 + tremble, 0.62, 0];
    } else if (cl === 'butt') {
      torsoLean = 0.48 * ch;
      buttPush = -0.30 * ch;
      pelvisY += 0.14 * ch;
    }
  } else if (anim.startsWith('lArm') || anim.startsWith('rArm')) {
    const isLeft = anim.startsWith('lArm');
    const isMorph = anim.endsWith('morph');
    // Snappy martial windup -> explosive extension -> recovery
    const punch = prog < 0.28 ? -prog / 0.28 * 0.45 : prog < 0.62 ? Math.sin(((prog - 0.28) / 0.34) * Math.PI * 0.5) : 1.0 - (prog - 0.62) / 0.38;
    const ext = (isMorph ? 1.18 : 0.92) * punch;
    torsoTwist = (isLeft ? 0.58 : -0.58) * punch;
    torsoLean = 0.22 * punch;
    if (isLeft) {
      handL = [0.22 + ext, pelvisY + 0.42 + aimY, -0.18 + punch * 0.12];
      handR = [0.22, pelvisY + 0.34, 0.32];
    } else {
      handR = [0.22 + ext, pelvisY + 0.42 + aimY, 0.18 - punch * 0.12];
      handL = [0.22, pelvisY + 0.34, -0.32];
    }
  } else if (anim.startsWith('lLeg') || anim.startsWith('rLeg')) {
    const isLeft = anim.startsWith('lLeg');
    const isMorph = anim.endsWith('morph');
    const kick = prog < 0.26 ? -prog / 0.26 * 0.35 : prog < 0.62 ? Math.sin(((prog - 0.26) / 0.36) * Math.PI * 0.5) : 1.0 - (prog - 0.62) / 0.38;
    const ext = (isMorph ? 1.38 : 1.05) * kick;
    torsoLean = -0.32 * kick;
    const kickY = pelvisY + 0.14 + aimY + (isMorph ? 0.28 : 0.08) * kick;
    if (isLeft) {
      footL = [0.18 + ext, Math.max(0.14, kickY), -0.14 + kick * 0.12];
      footR = [-0.14, 0.04, 0.14];
    } else {
      footR = [0.18 + ext, Math.max(0.14, kickY), 0.14 - kick * 0.12];
      footL = [-0.14, 0.04, -0.14];
    }
  } else if (anim.startsWith('head')) {
    const isMorph = anim.endsWith('morph');
    const ram = prog < 0.25 ? -prog / 0.25 * 0.5 : prog < 0.65 ? Math.sin(((prog - 0.25) / 0.40) * Math.PI * 0.5) : 1.0 - (prog - 0.65) / 0.35;
    torsoLean = 0.68 * ram;
    headOff = [0.42 * ram * (isMorph ? 1.35 : 1.0), 0.52 - 0.12 * ram + aimY * 0.35, 0];
    handL = [-0.28 * ram, pelvisY + 0.36, -0.44];
    handR = [-0.28 * ram, pelvisY + 0.36, 0.44];
  } else if (anim.startsWith('butt')) {
    // Iconic turning Hip-Check / Sumo Pancake Butt Slam!!
    const isAir = anim === 'butt_air';
    const isMorph = anim === 'butt_morph' || isAir;
    const slam = prog < 0.28 ? -prog / 0.28 * 0.4 : prog < 0.68 ? Math.sin(((prog - 0.28) / 0.40) * Math.PI * 0.5) : 1.0 - (prog - 0.68) / 0.32;
    buttPush = (isMorph ? 0.62 : 0.44) * slam;
    pelvisX = buttPush * 0.65;
    torsoLean = -0.46 * slam;
    torsoTwist = 1.15 * slam;
    if (isAir) {
      // Legs tucked wide, colossal clay butt dropping straight down!
      footL = [0.22, pelvisY + 0.05, -0.42];
      footR = [0.22, pelvisY + 0.05, 0.42];
      handL = [-0.15, pelvisY + 0.68, -0.46];
      handR = [-0.15, pelvisY + 0.68, 0.46];
    } else {
      handL = [-0.25, pelvisY + 0.50, -0.36];
      handR = [-0.25, pelvisY + 0.50, 0.36];
    }
  } else if (anim === 'clay_burst') {
    const burst = Math.sin(prog * Math.PI);
    pelvisY += 0.22 * burst;
    handL = [-0.35 + burst * 0.85, pelvisY + 0.55, -0.55];
    handR = [-0.35 + burst * 0.85, pelvisY + 0.55, 0.55];
  } else if (anim === 'victory') {
    const cheer = Math.sin(time * 5.2) * 0.14;
    handL = [0.15, pelvisY + 0.92 + cheer, -0.34];
    handR = [0.15, pelvisY + 0.92 - cheer, 0.34];
  }

  // ozz-animation inertial cross-fading across animState changes + additive flinch response
  if (anim !== ozz.lastAnimState) {
    ozz.transitionsCount += 1;
    if (ozz.lastPose) {
      ozz.blendFromPose = {
        pelvisY: ozz.lastPose.pelvisY,
        pelvisX: ozz.lastPose.pelvisX,
        torsoLean: ozz.lastPose.torsoLean,
        torsoTwist: ozz.lastPose.torsoTwist,
        headTilt: ozz.lastPose.headTilt,
        buttPush: ozz.lastPose.buttPush,
        handL: [...ozz.lastPose.handL],
        handR: [...ozz.lastPose.handR],
        footL: [...ozz.lastPose.footL],
        footR: [...ozz.lastPose.footR],
        headOff: [...ozz.lastPose.headOff],
      };
      ozz.blendWeight = 0.0;
      ozz.blendDuration = (anim === 'hitstun' || anim === 'parrySuccess' || anim === 'guardCrush') ? 0.06 : 0.14;
    }
    ozz.lastAnimState = anim;
  }

  ozz.blendWeight = Math.min(1.0, ozz.blendWeight + ozzDt / Math.max(ozz.blendDuration, 0.02));
  if (ozz.blendWeight < 0.999 && ozz.blendFromPose) {
    const w = ozz.blendWeight * ozz.blendWeight * (3.0 - 2.0 * ozz.blendWeight);
    const bp = ozz.blendFromPose;
    pelvisY = ozzLerp(bp.pelvisY, pelvisY, w);
    pelvisX = ozzLerp(bp.pelvisX, pelvisX, w);
    torsoLean = ozzLerp(bp.torsoLean, torsoLean, w);
    torsoTwist = ozzLerp(bp.torsoTwist, torsoTwist, w);
    headTilt = ozzLerp(bp.headTilt, headTilt, w);
    buttPush = ozzLerp(bp.buttPush, buttPush, w);
    handL = ozzLerp3([...handL], bp.handL, handL, w);
    handR = ozzLerp3([...handR], bp.handR, handR, w);
    footL = ozzLerp3([...footL], bp.footL, footL, w);
    footR = ozzLerp3([...footR], bp.footR, footR, w);
    headOff = ozzLerp3([...headOff], bp.headOff, headOff, w);
  }

  ozz.lastPose = {
    pelvisY,
    pelvisX,
    torsoLean,
    torsoTwist,
    headTilt,
    buttPush,
    handL: [...handL],
    handR: [...handR],
    footL: [...footL],
    footR: [...footR],
    headOff: [...headOff],
  };

  // Apply damped additive flinch impulses after pose snapshot
  torsoLean += ozz.flinchLean;
  torsoTwist += ozz.flinchTwist;
  headTilt += ozz.flinchHead;

  // Hitstop micro-shudder
  const jitter = fighter.inHitstop ? (Math.sin(time * 95) * 0.045) : 0;

  // Build world-space joints
  const toW = (lx, ly, lz) => [px + lx * f + jitter, Math.max(0.03, py + ly), pz + lz];
  const pelvis = toW(pelvisX, pelvisY, 0);
  const buttCenter = toW(pelvisX + buttPush * 0.40 - 0.055, pelvisY - 0.03, 0);
  const chest = toW(pelvisX + Math.sin(torsoLean) * 0.46, pelvisY + Math.cos(torsoLean) * 0.46, 0);
  const neck = toW(pelvisX + Math.sin(torsoLean) * 0.52, pelvisY + Math.cos(torsoLean) * 0.52, 0);
  const head = toW(
    pelvisX + Math.sin(torsoLean) * 0.56 + headOff[0],
    pelvisY + Math.cos(torsoLean) * 0.52 + headOff[1] - 0.47,
    headOff[2]
  );

  const shZ = 0.20;
  const shTwistX = Math.sin(torsoTwist) * 0.14;
  const shoulderL = [chest[0] + shTwistX * f, chest[1] - 0.01, chest[2] - shZ];
  const shoulderR = [chest[0] - shTwistX * f, chest[1] - 0.01, chest[2] + shZ];

  const handLW = toW(handL[0], handL[1], handL[2]);
  const handRW = toW(handR[0], handR[1], handR[2]);
  const [elbowL, wristL] = solveTwoBone(shoulderL, handLW, 0.34, 0.34, [-0.5 * f, -0.4, -0.7]);
  const [elbowR, wristR] = solveTwoBone(shoulderR, handRW, 0.34, 0.34, [-0.5 * f, -0.4, 0.7]);

  const hipL = [pelvis[0], pelvis[1] - 0.05, pelvis[2] - 0.13];
  const hipR = [pelvis[0], pelvis[1] - 0.05, pelvis[2] + 0.13];
  const footLW = toW(footL[0], footL[1], footL[2]);
  const footRW = toW(footR[0], footR[1], footR[2]);

  // Grounded two-bone foot-IK pinning & leg hyper-extension clamping
  const groundedIk = legsIntact > 0 && anim !== 'knockdown' && anim !== 'defeat' && anim !== 'launched' && py <= 0.06 && Math.abs(px) <= 7.15;
  if (groundedIk) {
    if (limbs.lLeg.intact && footLW[1] < 0.038) {
      footLW[1] = 0.038;
      ozz.footIkClamped += 1;
    }
    if (limbs.rLeg.intact && footRW[1] < 0.038) {
      footRW[1] = 0.038;
      ozz.footIkClamped += 1;
    }
    if (clampAnkleReach(hipL, footLW, 0.80)) ozz.footIkClamped += 1;
    if (clampAnkleReach(hipR, footRW, 0.80)) ozz.footIkClamped += 1;
  }

  const [kneeL, ankleL] = solveTwoBone(hipL, footLW, 0.42, 0.42, [0.75 * f, 0.25, -0.2]);
  const [kneeR, ankleR] = solveTwoBone(hipR, footRW, 0.42, 0.42, [0.75 * f, 0.25, 0.2]);

  const joints = {
    pelvis,
    butt: buttCenter,
    chest,
    neck,
    head,
    shoulderL,
    elbowL,
    handL: wristL,
    shoulderR,
    elbowR,
    handR: wristR,
    hipL,
    kneeL,
    footL: ankleL,
    hipR,
    kneeR,
    footR: ankleR,
  };
  fighter.joints = joints;

  // Build 12 BoneTransform descriptors with exact world endpoints for CLAY-2.5D analytic SDF
  const sqBody = fighter.bodySquash || 0;
  const mkBone = (a, b, limbKey, extraMorph = 1.0, extraSquash = 0.0) => {
    const l = limbs[limbKey];
    const sag = (l?.dentSag ?? 0) * 0.13;
    const sa = sag > 0.001 ? [a[0], Math.max(0.04, a[1] - sag), a[2]] : a;
    const sb = sag > 0.001 ? [b[0], Math.max(0.04, b[1] - sag), b[2]] : b;
    const basis = makeBasisFromSegment(sa, sb);
    return {
      ...basis,
      a: [sa[0], sa[1], sa[2]],
      b: [sb[0], sb[1], sb[2]],
      limbKey,
      morphScale: (l?.morphScale ?? 1.0) * extraMorph,
      squash: clamp((l?.squash ?? 0) + (l?.dents ?? 0) * 0.16 + sqBody + extraSquash, 0, 0.75),
      intact: l ? Boolean(l.intact) : true,
    };
  };

  const bones = new Array(BONES_PER_FIGHTER);
  bones[0] = mkBone(pelvis, chest, 'core');
  bones[1] = mkBone(neck, head, 'head', 1.0, headTilt * 0.1);
  bones[2] = mkBone([buttCenter[0], buttCenter[1] - 0.06, buttCenter[2]], [buttCenter[0], buttCenter[1] + 0.06, buttCenter[2]], 'butt');
  bones[3] = mkBone(shoulderL, elbowL, 'lArm');
  bones[4] = mkBone(elbowL, wristL, 'lArm', limbs.lArm.morphScale > 1.2 ? 1.18 : 1.0);
  bones[5] = mkBone(shoulderR, elbowR, 'rArm');
  bones[6] = mkBone(elbowR, wristR, 'rArm', limbs.rArm.morphScale > 1.2 ? 1.18 : 1.0);
  bones[7] = mkBone(hipL, kneeL, 'lLeg');
  bones[8] = mkBone(kneeL, ankleL, 'lLeg', limbs.lLeg.morphScale > 1.2 ? 1.15 : 1.0);
  bones[9] = mkBone(hipR, kneeR, 'rLeg');
  bones[10] = mkBone(kneeR, ankleR, 'rLeg', limbs.rLeg.morphScale > 1.2 ? 1.15 : 1.0);
  bones[11] = mkBone(chest, [chest[0] + f * 0.2, chest[1], chest[2]], 'core');

  return { joints, bones };
}
