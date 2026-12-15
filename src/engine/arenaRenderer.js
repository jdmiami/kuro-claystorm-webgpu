/**
 * Native WebGPU 3D Arena, Raymarched Coastal Ocean / Moat / Magma & Filmic Post-Process
 * Renders all 3 stop-motion sculpted PBR stages:
 *   - 'shrine': Storm-Lit Basalt Shrine over raymarched 3D finite-depth Gerstner ocean + Voronoi foam + golden sunset
 *   - 'courtyard': Moonlit Bamboo Courtyard with rain-rippled mirror moat & warm Toro lanterns
 *   - 'sanctum': Solar Forge Sanctum over glowing obsidian magma fissures & brushed bronze obelisks
 */

import { mat4, vec3 } from './math3d.js';
import FastNoiseLite, { NoiseType, FractalType } from '../../vendor/FastNoiseLite/FastNoiseLite.js';
import { optimizeGeometry } from '../../vendor/meshoptimizer/meshopt.js';

export const STAGE_CONFIGS = {
  shrine: {
    id: 0,
    name: 'Storm-Lit Basalt Shrine',
    shortName: 'Basalt Shrine',
    sunDir: [0.52, 0.38, -0.76],
    sunColor: [1.38, 0.86, 0.50],
    skyTop: [0.05, 0.10, 0.24],
    skyHorizon: [0.84, 0.35, 0.14],
    ambientColor: [0.18, 0.19, 0.24],
    deckColor: [0.22, 0.20, 0.19],
    inlayColor: [0.86, 0.62, 0.24],
    windBase: [2.4, 0.15, -0.9],
  },
  courtyard: {
    id: 1,
    name: 'Moonlit Bamboo Courtyard',
    shortName: 'Moon Courtyard',
    sunDir: [-0.38, 0.46, -0.80],
    sunColor: [0.68, 0.84, 1.24],
    skyTop: [0.012, 0.028, 0.078],
    skyHorizon: [0.06, 0.13, 0.23],
    ambientColor: [0.10, 0.15, 0.21],
    deckColor: [0.14, 0.17, 0.20],
    inlayColor: [0.26, 0.72, 0.64],
    windBase: [-1.8, 0.1, 0.7],
  },
  sanctum: {
    id: 2,
    name: 'Solar Forge Sanctum',
    shortName: 'Forge Sanctum',
    sunDir: [0.36, 0.38, -0.85],
    sunColor: [1.38, 0.62, 0.26],
    skyTop: [0.04, 0.014, 0.025],
    skyHorizon: [0.42, 0.11, 0.04],
    ambientColor: [0.17, 0.09, 0.07],
    deckColor: [0.16, 0.13, 0.12],
    inlayColor: [0.92, 0.46, 0.16],
    windBase: [1.5, 0.75, -0.4],
  },
};

const ENV_WGSL = /* wgsl */ `
struct EnvUniforms {
  invViewProj: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  eyePos_time: vec4<f32>,
  sunDir_stage: vec4<f32>,
  sunColor_quality: vec4<f32>,
  skyTop_pad: vec4<f32>,
  skyHorizon_pad: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: EnvUniforms;
@group(0) @binding(1) var shadowTex: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_env(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.9999, 1.0);
  out.uv = xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn noise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u2 = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u2.x), mix(c, d, u2.x), u2.y);
}

fn fbm(pIn: vec2<f32>) -> f32 {
  var p = pIn;
  var v = 0.0;
  var a = 0.5;
  for (var i = 0; i < 3; i = i + 1) {
    v += a * noise2(p);
    p = mat2x2<f32>(0.8, 0.6, -0.6, 0.8) * p * 2.03 + vec2<f32>(13.7, 7.3);
    a *= 0.5;
  }
  return v;
}

fn voronoiFoam(p: vec2<f32>) -> f32 {
  let n = floor(p);
  let f = fract(p);
  var md = 8.0;
  for (var j = -1; j <= 1; j = j + 1) {
    for (var i = -1; i <= 1; i = i + 1) {
      let g = vec2<f32>(f32(i), f32(j));
      let o = vec2<f32>(hash21(n + g), hash21(n + g + vec2<f32>(17.3, 31.1)));
      let r = g + o - f;
      let d = dot(r, r);
      md = min(md, d);
    }
  }
  return sqrt(md);
}

fn evalSeabed(xz: vec2<f32>) -> f32 {
  let r = length(xz);
  let deckMound = exp(-max(r - 7.8, 0.0) * 0.45) * 2.1;
  let reef = fbm(xz * 0.18) * 1.15;
  let ripplePhase = dot(xz, normalize(vec2<f32>(0.35, 0.94))) * 4.5 + fbm(xz * 0.6) * 2.2;
  let ripples = pow(max(0.5 + 0.5 * sin(ripplePhase + 0.38 * sin(ripplePhase)), 0.0), 1.35) * 0.14;
  return -3.2 + deckMound + reef + ripples;
}

fn evalOceanHeight(xz: vec2<f32>, t: f32) -> vec2<f32> {
  let bed = evalSeabed(xz);
  let depth = max(-1.35 - bed, 0.18);
  let shoal = clamp(1.4 / sqrt(depth + 0.35), 0.75, 1.85);
  var h = -1.35;
  var jac = 1.0;

  let dirs = array<vec2<f32>, 4>(
    vec2<f32>(0.28, 0.96),
    vec2<f32>(-0.55, 0.83),
    vec2<f32>(0.82, 0.57),
    vec2<f32>(-0.22, -0.97)
  );
  let ks = array<f32, 4>(0.42, 0.74, 1.25, 2.05);
  let amps = array<f32, 4>(0.24, 0.13, 0.065, 0.032);

  for (var i = 0; i < 4; i = i + 1) {
    let k = ks[i];
    let omega = sqrt(9.81 * k * tanh(k * depth));
    let phase = dot(xz, dirs[i]) * k - omega * t + f32(i) * 1.7;
    let env = 0.8 + 0.25 * sin(dot(xz, dirs[i]) * 0.11 - t * 0.45);
    let a = amps[i] * shoal * env;
    let s = sin(phase);
    let c = cos(phase);
    h += a * (s + 0.22 * (s * s - 0.5));
    jac -= a * k * 0.82 * c;
  }
  return vec2<f32>(h, clamp(jac, 0.05, 1.6));
}

fn sampleShadow(wp: vec3<f32>) -> f32 {
  let lp = u.lightViewProj * vec4<f32>(wp, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inBounds = f32(uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0);
  let s = textureSampleCompareLevel(shadowTex, shadowSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), clamp(ndc.z - 0.0025, 0.0, 1.0));
  return mix(1.0, s, inBounds);
}

fn evalSky(rd: vec3<f32>, sunDir: vec3<f32>, stage: i32, t: f32) -> vec3<f32> {
  let up = clamp(rd.y, 0.0, 1.0);
  var col = mix(u.skyHorizon_pad.rgb, u.skyTop_pad.rgb, pow(max(up, 0.0), 0.45));
  let sunDot = max(dot(rd, sunDir), 0.0);
  let sunGlow = pow(sunDot, 12.0) * 0.36 + pow(sunDot, 180.0) * 2.5;
  col += u.sunColor_quality.rgb * sunGlow;

  if (rd.y > 0.01) {
    let cloudUV = rd.xz / (rd.y + 0.22) * 0.75 + vec2<f32>(t * 0.018, -t * 0.011);
    let c = smoothstep(0.44, 0.80, fbm(cloudUV));
    let rim = pow(sunDot, 4.0) * 0.65;
    let cloudCol = mix(u.skyTop_pad.rgb * 0.75 + vec3<f32>(0.04), u.sunColor_quality.rgb * 0.85, 0.22 + rim);
    col = mix(col, cloudCol, c * smoothstep(0.01, 0.24, rd.y) * 0.56);
  }
  if (stage == 1) {
    let moonDisc = smoothstep(0.9965, 0.9985, sunDot) * 2.8;
    let moonHalo = pow(sunDot, 28.0) * 0.42;
    col += vec3<f32>(0.78, 0.90, 1.15) * (moonDisc + moonHalo);
  }
  return col;
}

struct FragOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs_env(in: VSOut) -> FragOut {
  var out: FragOut;
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let nearP = u.invViewProj * vec4<f32>(ndc, 0.0, 1.0);
  let farP = u.invViewProj * vec4<f32>(ndc, 1.0, 1.0);
  let ro = u.eyePos_time.xyz;
  let rd = normalize(farP.xyz / farP.w - nearP.xyz / nearP.w);
  let t = u.eyePos_time.w;
  let sunDir = normalize(u.sunDir_stage.xyz);
  let stage = i32(round(u.sunDir_stage.w));
  let quality = u.sunColor_quality.w;

  let skyCol = evalSky(rd, sunDir, stage, t);
  out.color = vec4<f32>(skyCol, 1.0);
  out.depth = 0.99995;

  if (rd.y < -0.008) {
    var hitPos = vec3<f32>(0.0);
    var hit = false;
    var jac = 1.0;

    if (stage == 0 && quality >= 0.0) {
      let tTop = (-0.82 - ro.y) / rd.y;
      let tBot = (-2.15 - ro.y) / rd.y;
      if (tTop > 0.0 && tTop < 110.0) {
        let steps = select(10, 15, quality > 0.5);
        var prevT = max(tTop, 0.1);
        let maxT = min(max(tBot, prevT + 2.0), 110.0);
        let stepSize = (maxT - prevT) / f32(steps);
        var curT = prevT;
        for (var s = 0; s < 16; s = s + 1) {
          if (s >= steps) { break; }
          let p = ro + rd * curT;
          let hj = evalOceanHeight(p.xz, t);
          if (p.y <= hj.x) {
            var lo = prevT;
            var hi = curT;
            for (var b = 0; b < 4; b = b + 1) {
              let mid = 0.5 * (lo + hi);
              let mp = ro + rd * mid;
              let mhj = evalOceanHeight(mp.xz, t);
              if (mp.y <= mhj.x) { hi = mid; jac = mhj.y; } else { lo = mid; }
            }
            hitPos = ro + rd * hi;
            hit = true;
            break;
          }
          prevT = curT;
          curT += stepSize;
        }
      }
    } else {
      let tPlane = (-1.35 - ro.y) / rd.y;
      if (tPlane > 0.0 && tPlane < 110.0) {
        hitPos = ro + rd * tPlane;
        hit = true;
      }
    }

    if (hit) {
      let clip = u.viewProj * vec4<f32>(hitPos, 1.0);
      out.depth = clamp(clip.z / clip.w, 0.0, 0.9999);
      let V = normalize(ro - hitPos);
      let shadow = sampleShadow(hitPos);
      let distFade = exp(-length(hitPos - ro) * 0.0085);
      var waterCol = skyCol;

      if (stage == 0) {
        let eps = 0.085;
        let hC = evalOceanHeight(hitPos.xz, t).x;
        let hX = evalOceanHeight(hitPos.xz + vec2<f32>(eps, 0.0), t).x;
        let hZ = evalOceanHeight(hitPos.xz + vec2<f32>(0.0, eps), t).x;
        let N = normalize(vec3<f32>(hC - hX, eps, hC - hZ));
        let R = reflect(-V, N);
        let fresnel = 0.03 + 0.65 * pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 4.2);
        let refl = evalSky(vec3<f32>(R.x, max(R.y, 0.02), R.z), sunDir, stage, t);

        let bedH = evalSeabed(hitPos.xz);
        let wDepth = max(hitPos.y - bedH, 0.05);
        let ext = exp(-vec3<f32>(0.52, 0.18, 0.12) * wDepth);
        let caust = pow(max(1.0 - voronoiFoam(hitPos.xz * 1.65 + vec2<f32>(t * 0.45, -t * 0.3)), 0.0), 3.0) * exp(-wDepth * 0.45);
        let bedCol = vec3<f32>(0.24, 0.20, 0.14) * (0.45 + 0.65 * shadow) + vec3<f32>(0.42, 0.38, 0.24) * caust * shadow;
        let scatter = vec3<f32>(0.02, 0.17, 0.26) * (1.0 - ext.g) * (0.45 + 0.65 * max(dot(N, sunDir), 0.0));
        var col = mix(bedCol * ext + scatter, refl * 0.85, clamp(fresnel, 0.05, 0.72));

        let H = normalize(sunDir + V);
        let spec = pow(max(dot(N, H), 0.0), 120.0) * 2.4 * shadow;
        col += u.sunColor_quality.rgb * spec;

        let rockCollar = smoothstep(10.8, 8.2, length(hitPos.xz)) * smoothstep(6.2, 8.3, length(hitPos.xz));
        let whitecap = smoothstep(0.68, 0.30, jac);
        let rawFoam = clamp(whitecap * 0.90 + rockCollar * 0.98, 0.0, 1.0);
        let web = smoothstep(0.18, 0.56, voronoiFoam(hitPos.xz * 2.4 + vec2<f32>(t * 0.3, -t * 0.22)));
        let foamMask = clamp(rawFoam * (0.48 + 0.75 * web), 0.0, 1.0);
        let foamCol = vec3<f32>(0.94, 0.90, 0.84) * (0.58 + 0.52 * shadow);
        waterCol = mix(col, foamCol, foamMask * 0.90);
      } else if (stage == 1) {
        // Moonlit rain-rippled mirror courtyard moat
        let r1 = sin(length(fract(hitPos.xz * 0.45) - 0.5) * 34.0 - t * 9.0) * 0.045;
        let r2 = sin(length(fract(hitPos.xz * 0.63 + vec2<f32>(0.37, 0.19)) - 0.5) * 30.0 - t * 11.5) * 0.035;
        let N = normalize(vec3<f32>(r1 + r2, 1.0, r1 - r2));
        let R = reflect(-V, N);
        let fresnel = 0.04 + 0.88 * pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.8);
        let refl = evalSky(vec3<f32>(R.x, max(R.y, 0.02), R.z), sunDir, stage, t);
        let deep = vec3<f32>(0.015, 0.04, 0.085);
        let lanternGlow = exp(-abs(length(hitPos.xz) - 8.4) * 0.32) * vec3<f32>(0.68, 0.38, 0.14) * 0.55;
        let H = normalize(sunDir + V);
        let spec = pow(max(dot(N, H), 0.0), 85.0) * 1.35 * shadow;
        waterCol = mix(deep, refl, fresnel * 0.80) + lanternGlow + u.sunColor_quality.rgb * spec;
      } else {
        // Solar Forge Sanctum crusted obsidian magma sea
        let warp = vec2<f32>(fbm(hitPos.xz * 0.25 + t * 0.08), fbm(hitPos.xz * 0.25 - t * 0.06));
        let crack = voronoiFoam(hitPos.xz * 0.62 + warp * 1.6);
        let lava = smoothstep(0.32, 0.06, crack);
        let pulse = 0.8 + 0.2 * sin(t * 2.4 + hitPos.x * 0.4);
        let crust = vec3<f32>(0.055, 0.042, 0.042) * (0.45 + 0.55 * shadow);
        let molten = vec3<f32>(2.5, 0.72, 0.14) * pulse;
        let collarGlow = smoothstep(10.8, 8.2, length(hitPos.xz)) * vec3<f32>(1.15, 0.34, 0.08);
        waterCol = mix(crust, molten, lava) + collarGlow * 0.60;
      }

      out.color = vec4<f32>(mix(skyCol, waterCol, distFade), 1.0);
    }
  }
  return out;
}
`;

const MESH_WGSL = /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  eyePos_time: vec4<f32>,
  sunDir_pad: vec4<f32>,
  sunColor_pad: vec4<f32>,
  ambientColor_pad: vec4<f32>,
  lightPos0: vec4<f32>,
  lightCol0: vec4<f32>,
  lightPos1: vec4<f32>,
  lightCol1: vec4<f32>,
};

struct DrawUniforms {
  model: mat4x4<f32>,
  baseColor_rough: vec4<f32>,
  emissive_metal: vec4<f32>,
  materialParams: vec4<f32>, // x=matType (0=basalt,1=cedar,2=bronze,3=bambooSSS), y=wetness, z=sss, w=unused
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var shadowTex: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;
@group(1) @binding(0) var<uniform> draw: DrawUniforms;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) nrm: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNrm: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

@vertex
fn vs_shadow(in: VSIn) -> @builtin(position) vec4<f32> {
  let wp = (draw.model * vec4<f32>(in.pos, 1.0)).xyz;
  return scene.lightViewProj * vec4<f32>(wp, 1.0);
}

@vertex
fn vs_mesh(in: VSIn) -> VSOut {
  var out: VSOut;
  let wp = draw.model * vec4<f32>(in.pos, 1.0);
  out.clipPos = scene.viewProj * wp;
  out.worldPos = wp.xyz;
  let nMat = mat3x3<f32>(draw.model[0].xyz, draw.model[1].xyz, draw.model[2].xyz);
  out.worldNrm = normalize(nMat * in.nrm);
  out.uv = in.uv;
  return out;
}

fn hash31(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn hash22m(p: vec2<f32>) -> vec2<f32> {
  var q = fract(vec3<f32>(p.xyx) * vec3<f32>(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}

fn voronoiEdge2D(p: vec2<f32>) -> vec2<f32> {
  let i = floor(p);
  let f = fract(p);
  var f1 = 8.0;
  var f2 = 8.0;
  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let g = vec2<f32>(f32(x), f32(y));
      let o = hash22m(i + g);
      let r = g + (0.16 + 0.68 * o) - f;
      let d = dot(r, r);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return vec2<f32>(sqrt(f1), sqrt(f2) - sqrt(f1));
}

fn triNoise(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i), hash31(i + vec3<f32>(1.0, 0.0, 0.0)), u.x),
        mix(hash31(i + vec3<f32>(0.0, 1.0, 0.0)), hash31(i + vec3<f32>(1.0, 1.0, 0.0)), u.x), u.y),
    mix(mix(hash31(i + vec3<f32>(0.0, 0.0, 1.0)), hash31(i + vec3<f32>(1.0, 0.0, 1.0)), u.x),
        mix(hash31(i + vec3<f32>(0.0, 1.0, 1.0)), hash31(i + vec3<f32>(1.0, 1.0, 1.0)), u.x), u.y),
    u.z
  );
}

fn fbmMesh(p: vec3<f32>) -> f32 {
  return triNoise(p) * 0.55 + triNoise(p * 2.13 + 7.1) * 0.30 + triNoise(p * 4.41 - 3.7) * 0.15;
}

fn sampleShadowPCF(wp: vec3<f32>, N: vec3<f32>) -> f32 {
  let biased = wp + N * 0.035;
  let lp = scene.lightViewProj * vec4<f32>(biased, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inBounds = f32(uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0);
  let texel = 1.0 / 1024.0;
  var acc = 0.0;
  let offs = array<vec2<f32>, 5>(
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.3, 0.7),
    vec2<f32>(-1.3, -0.7),
    vec2<f32>(-0.7, 1.3),
    vec2<f32>(0.7, -1.3)
  );
  for (var i = 0; i < 5; i = i + 1) {
    let suv = clamp(uv + offs[i] * texel, vec2<f32>(0.0), vec2<f32>(1.0));
    acc += textureSampleCompareLevel(shadowTex, shadowSamp, suv, clamp(ndc.z - 0.0018, 0.0, 1.0));
  }
  return mix(1.0, acc * 0.2, inBounds);
}

@fragment
fn fs_mesh(in: VSOut) -> @location(0) vec4<f32> {
  let V = normalize(scene.eyePos_time.xyz - in.worldPos);
  var N = normalize(in.worldNrm);
  let matType = i32(round(draw.materialParams.x));
  let grain = fbmMesh(in.worldPos * 2.2);
  let fine = triNoise(in.worldPos * 22.0);
  var albedo = draw.baseColor_rough.rgb;
  var rough = clamp(draw.baseColor_rough.w, 0.08, 0.96);
  var metal = clamp(draw.emissive_metal.w, 0.0, 1.0);

  if (matType == 0) {
    // Material Maker Procedural Basalt/Courtyard Slabs + Cellular Fracture Lines + Wet Micro-Puddles
    let ringDist = length(in.worldPos.xz);
    let ring = abs(ringDist - 4.4);
    let slabVor = voronoiEdge2D(in.worldPos.xz * 0.95 + vec2<f32>(grain * 0.35, fine * 0.18));
    let stoneSeam = smoothstep(0.055, 0.012, slabVor.y);
    let tile = smoothstep(0.05, 0.01, abs(fract(in.worldPos.x * 0.45) - 0.5))
             + smoothstep(0.05, 0.01, abs(fract(in.worldPos.z * 0.45) - 0.5));
    let jointMask = clamp(max(stoneSeam * 0.72, clamp(tile, 0.0, 1.0) * 0.85), 0.0, 1.0);
    albedo *= (0.86 + 0.28 * grain - jointMask * 0.24);
    if (in.worldPos.y > -0.02 && ring < 0.11) {
      let inlayInner = smoothstep(0.11, 0.04, ring);
      albedo = mix(albedo, vec3<f32>(0.88, 0.65, 0.26), inlayInner * 0.78);
      rough = mix(rough, 0.24, inlayInner);
      metal = mix(metal, 0.55, inlayInner);
    }
    let puddle = smoothstep(0.58, 0.75, grain) * draw.materialParams.y * smoothstep(0.02, 0.25, in.worldPos.y + 0.2);
    albedo = mix(albedo, albedo * 0.78, puddle * 0.45);
    rough = mix(rough, 0.09, puddle);
    N = normalize(N + vec3<f32>((fine - 0.5) * 0.14 - jointMask * 0.09, 0.0, (grain - 0.5) * 0.14));
  } else if (matType == 1) {
    // Weathered Shrine Cedar Woodgrain + Lacquer Base Wear & Bamboo Culm Nodes
    let woodWarp = in.worldPos.y * 16.0 + grain * 7.5 + sin(in.worldPos.x * 8.0 + in.worldPos.z * 8.0) * 1.4;
    let wood = sin(woodWarp) * 0.5 + 0.5;
    let baseWear = smoothstep(1.1, 0.05, in.worldPos.y);
    let nodeRing = smoothstep(0.06, 0.01, abs(fract(in.worldPos.y * 1.35) - 0.5)) * 0.28;
    albedo *= (0.76 + 0.34 * wood - nodeRing);
    albedo = mix(albedo, vec3<f32>(0.18, 0.15, 0.13), baseWear * 0.36);
    rough = mix(rough, 0.84, baseWear * 0.4);
  } else if (matType == 2) {
    // Anisotropic Brushed Bronze & Obsidian Forge Flutes
    let brush = sin(in.worldPos.y * 58.0 + fine * 5.0) * 0.08;
    let vor = voronoiEdge2D(vec2<f32>(in.worldPos.x + in.worldPos.z, in.worldPos.y * 1.2) * 1.9);
    let edgeSheen = smoothstep(0.08, 0.01, vor.y);
    albedo *= (0.93 + brush + edgeSheen * 0.12);
    rough = clamp(rough - edgeSheen * 0.10, 0.10, 0.90);
  }

  let L = normalize(scene.sunDir_pad.xyz);
  let H = normalize(L + V);
  let NdotL = max(dot(N, L), 0.0);
  let NdotV = max(dot(N, V), 0.001);
  let NdotH = max(dot(N, H), 0.0);
  let shadow = sampleShadowPCF(in.worldPos, N);

  let F0 = mix(vec3<f32>(0.035), albedo, metal);
  let F = F0 + (max(vec3<f32>(1.0 - rough), F0) - F0) * pow(clamp(1.0 - NdotV, 0.0, 1.0), 5.0);
  let a2 = rough * rough * rough * rough;
  let denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  let D = a2 / (3.14159 * denom * denom + 1e-5);
  let spec = D * F * 0.25;
  let diff = (1.0 - F) * (1.0 - metal) * albedo / 3.14159;

  var col = (diff + spec) * scene.sunColor_pad.rgb * NdotL * shadow;

  // Dynamic warm lantern / brazier point lights
  let l0v = scene.lightPos0.xyz - in.worldPos;
  let l0d = length(l0v);
  let l0a = clamp(1.0 - l0d / max(scene.lightPos0.w, 0.1), 0.0, 1.0);
  col += albedo * scene.lightCol0.rgb * max(dot(N, l0v / max(l0d, 0.01)), 0.0) * l0a * l0a * 0.65;

  let l1v = scene.lightPos1.xyz - in.worldPos;
  let l1d = length(l1v);
  let l1a = clamp(1.0 - l1d / max(scene.lightPos1.w, 0.1), 0.0, 1.0);
  col += albedo * scene.lightCol1.rgb * max(dot(N, l1v / max(l1d, 0.01)), 0.0) * l1a * l1a * 0.65;

  // Backlit subsurface scattering for bamboo foliage
  let sss = draw.materialParams.z;
  if (sss > 0.01) {
    let back = pow(clamp(dot(V, normalize(-L + N * 0.4)), 0.0, 1.0), 3.0);
    col += vec3<f32>(0.36, 0.56, 0.16) * back * sss * scene.sunColor_pad.rgb;
  }

  var extraEmissive = draw.emissive_metal.rgb;
  if (matType == 2 && draw.emissive_metal.r > 0.01) {
    // Crusted obsidian monolith cellular magma veins with blackbody heat falloff
    let baseHeat = smoothstep(3.2, -0.2, in.worldPos.y);
    let crustCrack = voronoiEdge2D(in.worldPos.xz * 1.45 + vec2<f32>(in.worldPos.y * 0.75, scene.eyePos_time.w * 0.06));
    let vein = smoothstep(0.14, 0.015, crustCrack.y);
    let hotCore = smoothstep(0.05, 0.0, crustCrack.y);
    let seam = smoothstep(0.08, 0.0, abs(fract(in.worldPos.y * 0.65) - 0.5)) * 0.55;
    let heatCol = mix(draw.emissive_metal.rgb, vec3<f32>(3.2, 1.65, 0.42), hotCore);
    extraEmissive = heatCol * (baseHeat * 1.35 + vein * 1.55 + seam * 0.8);
  }

  let hemi = mix(scene.ambientColor_pad.rgb * 0.45, scene.ambientColor_pad.rgb * 1.15, N.y * 0.5 + 0.5);
  col += albedo * hemi * (1.0 - metal * 0.6) + F * scene.ambientColor_pad.rgb * 0.35;
  col += extraEmissive;

  return vec4<f32>(col, 1.0);
}
`;

const POST_WGSL = /* wgsl */ `
struct PostUniforms {
  screenInfo: vec4<f32>, // xy=invSize, z=time, w=impactPulse
  flags: vec4<f32>,      // x=reducedMotion, y=exposure, z=stageId, w=efficiencyFlag
  sunScreen: vec4<f32>,  // xy=sunUv, z=sunVis, w=aoStrength
  sunTint: vec4<f32>,    // xyz=sunColor, w=bloomStrength
};

@group(0) @binding(0) var<uniform> post: PostUniforms;
@group(0) @binding(1) var sceneTex: texture_2d<f32>;
@group(0) @binding(2) var linearSamp: sampler;
@group(0) @binding(3) var sceneDepthTex: texture_depth_2d;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_post(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

fn linearizeDepth(d: f32) -> f32 {
  return (0.15 * 160.0) / max(160.0 - d * 159.85, 1e-4);
}

fn softKneeBloom(c: vec3<f32>, thresh: f32) -> vec3<f32> {
  let lum = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  let knee = thresh * 0.45;
  let rq = clamp(lum - thresh + knee, 0.0, knee * 2.0);
  let soft = (rq * rq) / max(4.0 * knee, 1e-4);
  let contrib = max(soft, lum - thresh) / max(lum, 1e-4);
  return c * max(contrib, 0.0);
}

fn agxToneMap(colIn: vec3<f32>) -> vec3<f32> {
  let x = max(colIn, vec3<f32>(0.0));
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_post(in: VSOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let px = post.screenInfo.xy;
  // Always read sceneDepthTex unconditionally so auto bind-group layout keeps binding 3 active
  let texDim = vec2<i32>(textureDimensions(sceneDepthTex));
  let centerCoord = clamp(vec2<i32>(uv * vec2<f32>(texDim)), vec2<i32>(0), texDim - vec2<i32>(1));
  let rawDepth = textureLoad(sceneDepthTex, centerCoord, 0);

  var base = textureSampleLevel(sceneTex, linearSamp, uv, 0.0).rgb;
  var bloom = vec3<f32>(0.0);
  var shafts = vec3<f32>(0.0);

  if (post.flags.w < 0.5) {
    // 1. WickedEngine-inspired Horizon Screen-Space Ambient Occlusion (GTAO/SSAO)
    if (rawDepth < 0.9992) {
      let linZ = linearizeDepth(rawDepth);
      let aoRadPx = clamp(24.0 / clamp(linZ * 0.18, 0.4, 2.5), 3.0, 11.0);
      let hashJitter = fract(sin(dot(uv * 521.7, vec2<f32>(12.9898, 78.233))) * 43758.5453) * 6.2831;
      var occ = 0.0;
      for (var k = 0; k < 6; k = k + 1) {
        let ang = hashJitter + f32(k) * 1.0471975;
        let ring = (0.45 + 0.55 * (f32(k % 2) + 0.35)) * aoRadPx;
        let off = vec2<i32>(i32(round(cos(ang) * ring)), i32(round(sin(ang) * ring)));
        let tapCoord = clamp(centerCoord + off, vec2<i32>(0), texDim - vec2<i32>(1));
        let tapZ = linearizeDepth(textureLoad(sceneDepthTex, tapCoord, 0));
        let dz = linZ - tapZ;
        let rangeW = smoothstep(0.95, 0.12, abs(dz));
        occ += smoothstep(0.03, 0.38, dz) * rangeW;
      }
      let ao = clamp(1.0 - (occ / 6.0) * post.sunScreen.w, 0.50, 1.0);
      base *= ao;
    }

    // 2. WickedEngine-inspired Volumetric Sun Light Shafts (God Rays)
    if (post.sunScreen.z > 0.01) {
      let stepDelta = (post.sunScreen.xy - uv) * 0.075;
      var rayUv = uv;
      var rayWeight = 1.0;
      var shaftAccum = 0.0;
      for (var s = 0; s < 8; s = s + 1) {
        rayUv += stepDelta;
        let sCoord = clamp(vec2<i32>(rayUv * vec2<f32>(texDim)), vec2<i32>(0), texDim - vec2<i32>(1));
        let skyMask = f32(textureLoad(sceneDepthTex, sCoord, 0) > 0.9985);
        shaftAccum += skyMask * rayWeight;
        rayWeight *= 0.82;
      }
      shafts = post.sunTint.rgb * (shaftAccum / 8.0) * post.sunScreen.z * 0.16;
    }

    // 3. Dual-Ring Golden-Angle Soft-Knee HDR Bloom
    let innerOffs = array<vec2<f32>, 4>(
      vec2<f32>(px.x * 1.8, px.y * 1.8),
      vec2<f32>(-px.x * 1.8, px.y * 1.8),
      vec2<f32>(px.x * 1.8, -px.y * 1.8),
      vec2<f32>(-px.x * 1.8, -px.y * 1.8)
    );
    let outerOffs = array<vec2<f32>, 4>(
      vec2<f32>(px.x * 4.2, 0.0),
      vec2<f32>(-px.x * 4.2, 0.0),
      vec2<f32>(0.0, px.y * 4.2),
      vec2<f32>(0.0, -px.y * 4.2)
    );
    for (var i = 0; i < 4; i = i + 1) {
      let s0 = textureSampleLevel(sceneTex, linearSamp, clamp(uv + innerOffs[i], vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
      let s1 = textureSampleLevel(sceneTex, linearSamp, clamp(uv + outerOffs[i], vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
      bloom += softKneeBloom(s0, 0.78) * 0.65 + softKneeBloom(s1, 0.78) * 0.35;
    }
    bloom *= (post.sunTint.w / 4.0);
  }

  var col = (base + bloom + shafts) * post.flags.y;

  // Subtle warm studio stop-motion vignette + WCAG-safe impact edge pulse
  let d = length((uv - 0.5) * vec2<f32>(1.25, 1.0));
  let vig = clamp(1.0 - d * d * 0.42, 0.55, 1.0);
  col *= vig;

  if (post.flags.x < 0.5 && post.screenInfo.w > 0.01) {
    let edge = smoothstep(0.32, 0.78, d);
    col += vec3<f32>(0.85, 0.36, 0.16) * edge * post.screenInfo.w * 0.22;
  }

  col = agxToneMap(col);
  // Subtle organic stop-motion grain to eliminate banding
  let g = fract(sin(dot(uv * 917.3 + post.screenInfo.z * 3.1, vec2<f32>(12.9898, 78.233))) * 43758.5453) - 0.5;
  col = clamp(col + vec3<f32>(g * 0.009), vec3<f32>(0.0), vec3<f32>(1.0));
  col = pow(col, vec3<f32>(1.0 / 2.2));
  return vec4<f32>(col, 1.0);
}
`;

function buildBoxGeometry(w, h, d) {
  const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
  const faces = [
    { n: [0, 0, 1], v: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]] },
    { n: [0, 0, -1], v: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]] },
    { n: [1, 0, 0], v: [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]] },
    { n: [-1, 0, 0], v: [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]] },
    { n: [0, 1, 0], v: [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]] },
    { n: [0, -1, 0], v: [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]] },
  ];
  const verts = [];
  const indices = [];
  const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
  let base = 0;
  for (const f of faces) {
    for (let i = 0; i < 4; i++) {
      verts.push(...f.v[i], ...f.n, ...uvs[i]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(indices) };
}

function buildCylinderGeometry(rTop, rBot, height, segs = 12, topY = 0) {
  const verts = [];
  const indices = [];
  const botY = topY - height;
  // Side ring
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    const slope = (rBot - rTop) / Math.max(height, 1e-4);
    const nl = Math.hypot(1, slope);
    const nx = ca / nl, ny = slope / nl, nz = sa / nl;
    verts.push(ca * rTop, topY, sa * rTop, nx, ny, nz, i / segs, 0);
    verts.push(ca * rBot, botY, sa * rBot, nx, ny, nz, i / segs, 1);
  }
  for (let i = 0; i < segs; i++) {
    const b = i * 2;
    indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
  }
  // Top cap
  const topCenter = verts.length / 8;
  verts.push(0, topY, 0, 0, 1, 0, 0.5, 0.5);
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    verts.push(ca * rTop, topY, sa * rTop, 0, 1, 0, ca * 0.5 + 0.5, sa * 0.5 + 0.5);
  }
  for (let i = 0; i < segs; i++) {
    indices.push(topCenter, topCenter + 1 + i + 1, topCenter + 1 + i);
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(indices) };
}

function buildCragRockGeometry(baseR = 2.4, height = 5.4, segs = 14) {
  const fnl = new FastNoiseLite(1337);
  fnl.SetNoiseType(NoiseType.OpenSimplex2S);
  fnl.SetFractalType(FractalType.Ridged);
  fnl.SetFractalOctaves(3);
  fnl.SetFrequency(0.85);

  const verts = [];
  const indices = [];
  const tierDefs = [
    { t: 0.0, y: -2.55, r: baseR * 1.18, j: 0.24 },
    { t: 0.17, y: -1.35, r: baseR * 1.04, j: 0.30 },
    { t: 0.34, y: -0.25, r: baseR * 0.88, j: 0.34 },
    { t: 0.52, y: 0.90, r: baseR * 0.68, j: 0.36 },
    { t: 0.70, y: 1.95, r: baseR * 0.44, j: 0.30 },
    { t: 0.86, y: 2.80, r: baseR * 0.22, j: 0.22 },
    { t: 1.0, y: 3.40, r: baseR * 0.09, j: 0.14 },
  ];
  const hScale = height / 5.4;
  const positions = [];
  const ringStarts = [];

  for (let ti = 0; ti < tierDefs.length; ti++) {
    const tier = tierDefs[ti];
    ringStarts.push(positions.length);
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ridgeSample = fnl.GetNoise(ca * 1.85 + baseR * 0.3, tier.t * 2.4, sa * 1.85);
      const detailSample = fnl.GetNoise(ca * 3.7, tier.t * 4.1 + 7.3, sa * 3.7);
      const radial = 1.0 + ridgeSample * tier.j + detailSample * (tier.j * 0.35);
      const lean = tier.t > 0.45 ? 0.38 * (tier.t - 0.45) : 0;
      const x = ca * tier.r * radial + lean;
      const z = sa * tier.r * radial * 0.88;
      const y = tier.y * hScale + detailSample * 0.22;
      positions.push([x, y, z]);
    }
  }

  const apexIdx = positions.length;
  positions.push([0.44, 3.85 * hScale, -0.14]);
  const bottomIdx = positions.length;
  positions.push([0, -2.55 * hScale, 0]);

  for (let ti = 0; ti < tierDefs.length - 1; ti++) {
    const r0 = ringStarts[ti];
    const r1 = ringStarts[ti + 1];
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      const a = r0 + i;
      const b = r0 + ni;
      const c = r1 + i;
      const d = r1 + ni;
      indices.push(a, c, b, b, c, d);
    }
  }
  const topRing = ringStarts[tierDefs.length - 1];
  const botRing = ringStarts[0];
  for (let i = 0; i < segs; i++) {
    const ni = (i + 1) % segs;
    indices.push(topRing + i, apexIdx, topRing + ni);
    indices.push(bottomIdx, botRing + i, botRing + ni);
  }

  const normals = Array.from({ length: positions.length }, () => [0, 0, 0]);
  for (let k = 0; k < indices.length; k += 3) {
    const i0 = indices[k], i1 = indices[k + 1], i2 = indices[k + 2];
    const p0 = positions[i0], p1 = positions[i1], p2 = positions[i2];
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    normals[i0][0] += nx; normals[i0][1] += ny; normals[i0][2] += nz;
    normals[i1][0] += nx; normals[i1][1] += ny; normals[i1][2] += nz;
    normals[i2][0] += nx; normals[i2][1] += ny; normals[i2][2] += nz;
  }

  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    const n = normals[i];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    verts.push(
      p[0], p[1], p[2],
      n[0] / nl, n[1] / nl, n[2] / nl,
      (Math.atan2(p[2], p[0]) / (Math.PI * 2)) + 0.5,
      Math.max(0, Math.min(1, (p[1] + 2.6) / 6.5))
    );
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(indices) };
}

function buildBambooFrondGeometry() {
  const verts = [];
  const indices = [];
  const pushDoubleTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    let base = verts.length / 8;
    verts.push(...a, nx, ny, nz, 0, 0, ...b, nx, ny, nz, 1, 0, ...c, nx, ny, nz, 0.5, 1);
    indices.push(base, base + 1, base + 2);
    base = verts.length / 8;
    verts.push(...a, -nx, -ny, -nz, 0, 0, ...c, -nx, -ny, -nz, 0.5, 1, ...b, -nx, -ny, -nz, 1, 0);
    indices.push(base, base + 1, base + 2);
  };
  // 7 graceful arched bamboo blades radiating diagonally from the stalk node
  const blades = [
    { yaw: 0.0, pitch: 0.34, len: 1.25, w: 0.16, droop: 0.36 },
    { yaw: 0.72, pitch: 0.22, len: 1.12, w: 0.14, droop: 0.42 },
    { yaw: -0.78, pitch: 0.26, len: 1.18, w: 0.15, droop: 0.40 },
    { yaw: 1.65, pitch: 0.18, len: 1.05, w: 0.13, droop: 0.44 },
    { yaw: -1.62, pitch: 0.20, len: 1.08, w: 0.14, droop: 0.42 },
    { yaw: 2.55, pitch: 0.30, len: 1.14, w: 0.14, droop: 0.38 },
    { yaw: -2.48, pitch: 0.12, len: 0.98, w: 0.13, droop: 0.46 },
  ];
  for (const bl of blades) {
    const cy = Math.cos(bl.yaw), sy = Math.sin(bl.yaw);
    const fx = cy, fz = sy;
    const rx = -sy, rz = cy;
    const p0 = [0, 0, 0];
    const pMidL = [fx * bl.len * 0.46 + rx * bl.w, bl.pitch * bl.len * 0.48, fz * bl.len * 0.46 + rz * bl.w];
    const pMidR = [fx * bl.len * 0.46 - rx * bl.w, bl.pitch * bl.len * 0.48, fz * bl.len * 0.46 - rz * bl.w];
    const pTip = [fx * bl.len, bl.pitch * bl.len - bl.droop, fz * bl.len];
    pushDoubleTri(p0, pMidL, pMidR);
    pushDoubleTri(pMidL, pTip, pMidR);
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(indices) };
}

function buildObeliskGeometry() {
  const verts = [];
  const indices = [];
  const pushQuad = (a, b, c, d) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const base = verts.length / 8;
    verts.push(...a, nx, ny, nz, 0, 0, ...b, nx, ny, nz, 1, 0, ...c, nx, ny, nz, 1, 1, ...d, nx, ny, nz, 0, 1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const pushTri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const base = verts.length / 8;
    verts.push(...a, nx, ny, nz, 0, 0, ...b, nx, ny, nz, 1, 0, ...c, nx, ny, nz, 0.5, 1);
    indices.push(base, base + 1, base + 2);
  };
  const tiers = [
    { y: -0.6, r: 0.78 },
    { y: 0.55, r: 0.62 },
    { y: 0.80, r: 0.46 },
    { y: 4.55, r: 0.25 },
  ];
  const rings = tiers.map((t) => [
    [-t.r, t.y, t.r],
    [t.r, t.y, t.r],
    [t.r, t.y, -t.r],
    [-t.r, t.y, -t.r],
  ]);
  for (let ti = 0; ti < rings.length - 1; ti++) {
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) % 4;
      pushQuad(rings[ti][i], rings[ti][ni], rings[ti + 1][ni], rings[ti + 1][i]);
    }
  }
  const top = rings[rings.length - 1];
  const tip = [0, 5.45, 0];
  for (let i = 0; i < 4; i++) {
    const ni = (i + 1) % 4;
    pushTri(top[i], top[ni], tip);
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(indices) };
}

export function createArenaRenderer(gpu) {
  const { device } = gpu;
  const maxDraws = 64;
  const drawStride = 256; // WebGPU minUniformBufferOffsetAlignment = 256

  const envUniformBuf = device.createBuffer({
    size: 272,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sceneUniformBuf = device.createBuffer({
    size: 256,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const drawUniformBuf = device.createBuffer({
    size: maxDraws * drawStride,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const postUniformBuf = device.createBuffer({
    size: 64,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const shadowSampler = device.createSampler({
    compare: 'less',
    magFilter: 'linear',
    minFilter: 'linear',
  });
  const linearSampler = device.createSampler({
    magFilter: 'linear',
    minFilter: 'linear',
  });

  const envMod = device.createShaderModule({ label: 'env_wgsl', code: ENV_WGSL });
  const meshMod = device.createShaderModule({ label: 'mesh_wgsl', code: MESH_WGSL });
  const postMod = device.createShaderModule({ label: 'post_wgsl', code: POST_WGSL });

  const envPipe = device.createRenderPipeline({
    label: 'env_pipe',
    layout: 'auto',
    vertex: { module: envMod, entryPoint: 'vs_env' },
    fragment: {
      module: envMod,
      entryPoint: 'fs_env',
      targets: [{ format: 'rgba16float' }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'always' },
    primitive: { topology: 'triangle-list' },
  });

  const shadowSceneBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    ],
  });
  const sceneBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
    ],
  });
  const drawBgl = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true },
      },
    ],
  });
  const shadowLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowSceneBgl, drawBgl] });
  const meshLayout = device.createPipelineLayout({ bindGroupLayouts: [sceneBgl, drawBgl] });
  const vLayout = {
    arrayStride: 32,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x2' },
    ],
  };

  const shadowPipe = device.createRenderPipeline({
    label: 'arena_shadow_pipe',
    layout: shadowLayout,
    vertex: { module: meshMod, entryPoint: 'vs_shadow', buffers: [vLayout] },
    depthStencil: {
      format: 'depth32float',
      depthWriteEnabled: true,
      depthCompare: 'less',
      depthBias: 2,
      depthBiasSlopeScale: 1.8,
    },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
  });

  const meshPipe = device.createRenderPipeline({
    label: 'arena_mesh_pipe',
    layout: meshLayout,
    vertex: { module: meshMod, entryPoint: 'vs_mesh', buffers: [vLayout] },
    fragment: {
      module: meshMod,
      entryPoint: 'fs_mesh',
      targets: [{ format: 'rgba16float' }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
  });

  const postPipe = device.createRenderPipeline({
    label: 'post_pipe',
    layout: 'auto',
    vertex: { module: postMod, entryPoint: 'vs_post' },
    fragment: {
      module: postMod,
      entryPoint: 'fs_post',
      targets: [{ format: gpu.presentationFormat }],
    },
    primitive: { topology: 'triangle-list' },
  });

  const postCapturePipe = device.createRenderPipeline({
    label: 'post_capture_pipe',
    layout: 'auto',
    vertex: { module: postMod, entryPoint: 'vs_post' },
    fragment: {
      module: postMod,
      entryPoint: 'fs_post',
      targets: [{ format: 'rgba8unorm' }],
    },
    primitive: { topology: 'triangle-list' },
  });

  const shadowSceneBg = device.createBindGroup({
    layout: shadowSceneBgl,
    entries: [{ binding: 0, resource: { buffer: sceneUniformBuf } }],
  });

  let meshOptMeshes = 0;
  let meshOptTris = 0;
  let sumAcmrBefore = 0;
  let sumAcmrAfter = 0;

  function uploadMesh(geo) {
    const opt = optimizeGeometry(geo, 8);
    meshOptMeshes += 1;
    meshOptTris += opt.triangleCount;
    sumAcmrBefore += opt.acmrBefore;
    sumAcmrAfter += opt.acmrAfter;

    const vbo = device.createBuffer({
      size: opt.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vbo, 0, opt.vertices);
    const paddedCount = opt.indices.length % 2 === 0 ? opt.indices.length : opt.indices.length + 1;
    const paddedIdx = new Uint16Array(paddedCount);
    paddedIdx.set(opt.indices);
    const ibo = device.createBuffer({
      size: paddedIdx.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(ibo, 0, paddedIdx);
    return { vbo, ibo, count: opt.indices.length };
  }

  const meshes = {
    deck: uploadMesh(buildCylinderGeometry(8.5, 9.4, 2.4, 16, 0.0)),
    trim: uploadMesh(buildCylinderGeometry(8.75, 8.85, 0.22, 16, -0.02)),
    pillar: uploadMesh(buildCylinderGeometry(0.24, 0.30, 5.2, 10, 5.2)),
    beam: uploadMesh(buildBoxGeometry(6.8, 0.38, 0.44)),
    subBeam: uploadMesh(buildBoxGeometry(5.6, 0.24, 0.32)),
    lanternBase: uploadMesh(buildCylinderGeometry(0.36, 0.46, 1.05, 8, 1.05)),
    lanternCap: uploadMesh(buildCylinderGeometry(0.10, 0.56, 0.38, 8, 1.72)),
    lanternCore: uploadMesh(buildBoxGeometry(0.34, 0.38, 0.34)),
    rock: uploadMesh(buildCragRockGeometry(2.3, 5.6, 9)),
    bamboo: uploadMesh(buildCylinderGeometry(0.075, 0.105, 6.4, 8, 6.4)),
    leafCluster: uploadMesh(buildBambooFrondGeometry()),
    obelisk: uploadMesh(buildObeliskGeometry()),
  };

  const drawBg = device.createBindGroup({
    layout: drawBgl,
    entries: [{ binding: 0, resource: { buffer: drawUniformBuf, offset: 0, size: 112 } }],
  });

  let cachedShadowView = null;
  let cachedSceneColorView = null;
  let cachedSceneDepthView = null;
  let envBg = null;
  let sceneBg = null;
  let postBg = null;

  function ensureBindGroups() {
    if (cachedShadowView !== gpu.targets.shadowDepthView) {
      cachedShadowView = gpu.targets.shadowDepthView;
      envBg = device.createBindGroup({
        layout: envPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: envUniformBuf } },
          { binding: 1, resource: cachedShadowView },
          { binding: 2, resource: shadowSampler },
        ],
      });
      sceneBg = device.createBindGroup({
        layout: sceneBgl,
        entries: [
          { binding: 0, resource: { buffer: sceneUniformBuf } },
          { binding: 1, resource: cachedShadowView },
          { binding: 2, resource: shadowSampler },
        ],
      });
    }
    if (
      cachedSceneColorView !== gpu.targets.sceneColorView ||
      cachedSceneDepthView !== gpu.targets.sceneDepthView
    ) {
      cachedSceneColorView = gpu.targets.sceneColorView;
      cachedSceneDepthView = gpu.targets.sceneDepthView;
      postBg = device.createBindGroup({
        layout: postPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: postUniformBuf } },
          { binding: 1, resource: cachedSceneColorView },
          { binding: 2, resource: linearSampler },
          { binding: 3, resource: cachedSceneDepthView },
        ],
      });
    }
  }

  const viewProj = mat4.create();
  const invViewProj = mat4.create();
  const lightView = mat4.create();
  const lightProj = mat4.create();
  const lightViewProj = mat4.create();
  const tmpMat = mat4.create();
  const envData = new Float32Array(68);
  const sceneData = new Float32Array(64);
  const drawBufferData = new Float32Array((maxDraws * drawStride) / 4);
  const postData = new Float32Array(16);

  const drawItems = [];

  function pushDraw(mesh, pos, rot, scale, baseColor, rough, emissive, metal, matType, wetness = 0.25, sss = 0) {
    if (drawItems.length >= maxDraws) return;
    const idx = drawItems.length;
    mat4.fromTRS(tmpMat, pos, rot, scale);
    const off = (idx * drawStride) / 4;
    drawBufferData.set(tmpMat, off);
    drawBufferData[off + 16] = baseColor[0];
    drawBufferData[off + 17] = baseColor[1];
    drawBufferData[off + 18] = baseColor[2];
    drawBufferData[off + 19] = rough;
    drawBufferData[off + 20] = emissive[0];
    drawBufferData[off + 21] = emissive[1];
    drawBufferData[off + 22] = emissive[2];
    drawBufferData[off + 23] = metal;
    drawBufferData[off + 24] = matType;
    drawBufferData[off + 25] = wetness;
    drawBufferData[off + 26] = sss;
    drawBufferData[off + 27] = 0;
    drawItems.push({ mesh, dynOffset: idx * drawStride });
  }

  function prepareFrame(camera, stageId, time, qualityLevel = 1, impactPulse = 0, reducedMotion = false) {
    ensureBindGroups();
    const cfg = STAGE_CONFIGS[stageId] || STAGE_CONFIGS.shrine;
    const aspect = gpu.width / Math.max(gpu.height, 1);
    const view = camera.getViewMatrix();
    const proj = camera.getProjMatrix(aspect);
    const eye = camera.getEyePos();

    mat4.multiply(viewProj, proj, view);
    mat4.invert(invViewProj, viewProj);

    const sunDir = vec3.normalize(vec3.create(), cfg.sunDir);
    const lightEye = vec3.scale(vec3.create(), sunDir, 18.0);
    mat4.lookAt(lightView, lightEye, [0, 0.8, 0], [0, 1, 0]);
    mat4.ortho(lightProj, -11.5, 11.5, -5.0, 9.5, 1.0, 42.0);
    mat4.multiply(lightViewProj, lightProj, lightView);

    // Env uniforms
    envData.set(invViewProj, 0);
    envData.set(viewProj, 16);
    envData.set(lightViewProj, 32);
    envData[48] = eye[0]; envData[49] = eye[1]; envData[50] = eye[2]; envData[51] = time;
    envData[52] = sunDir[0]; envData[53] = sunDir[1]; envData[54] = sunDir[2]; envData[55] = cfg.id;
    envData[56] = cfg.sunColor[0]; envData[57] = cfg.sunColor[1]; envData[58] = cfg.sunColor[2]; envData[59] = qualityLevel;
    envData[60] = cfg.skyTop[0]; envData[61] = cfg.skyTop[1]; envData[62] = cfg.skyTop[2]; envData[63] = 0;
    envData[64] = cfg.skyHorizon[0]; envData[65] = cfg.skyHorizon[1]; envData[66] = cfg.skyHorizon[2]; envData[67] = 0;
    device.queue.writeBuffer(envUniformBuf, 0, envData);

    const flicker = 0.88 + 0.12 * Math.sin(time * 9.3) * Math.cos(time * 6.1);
    sceneData.set(viewProj, 0);
    sceneData.set(lightViewProj, 16);
    sceneData[32] = eye[0]; sceneData[33] = eye[1]; sceneData[34] = eye[2]; sceneData[35] = time;
    sceneData[36] = sunDir[0]; sceneData[37] = sunDir[1]; sceneData[38] = sunDir[2]; sceneData[39] = 0;
    sceneData[40] = cfg.sunColor[0]; sceneData[41] = cfg.sunColor[1]; sceneData[42] = cfg.sunColor[2]; sceneData[43] = 0;
    sceneData[44] = cfg.ambientColor[0]; sceneData[45] = cfg.ambientColor[1]; sceneData[46] = cfg.ambientColor[2]; sceneData[47] = 0;
    sceneData[48] = -6.6; sceneData[49] = 1.65; sceneData[50] = -2.2; sceneData[51] = 10.5;
    sceneData[52] = 2.1 * flicker; sceneData[53] = 1.15 * flicker; sceneData[54] = 0.44 * flicker; sceneData[55] = 0;
    sceneData[56] = 6.6; sceneData[57] = 1.65; sceneData[58] = -2.2; sceneData[59] = 10.5;
    sceneData[60] = 2.1 * flicker; sceneData[61] = 1.15 * flicker; sceneData[62] = 0.44 * flicker; sceneData[63] = 0;
    device.queue.writeBuffer(sceneUniformBuf, 0, sceneData);

    // Populate stage geometry draws
    drawItems.length = 0;
    const wetness = stageId === 'courtyard' ? 0.88 : stageId === 'shrine' ? 0.44 : 0.08;
    pushDraw(meshes.deck, [0, 0, 0], [0, 0, 0], [1, 1, 1], cfg.deckColor, 0.72, [0, 0, 0], 0.05, 0, wetness);
    pushDraw(meshes.trim, [0, 0, 0], [0, 0, 0], [1, 1, 1], cfg.inlayColor, 0.34, [0, 0, 0], 0.68, 2, 0.1);

    // 4 Corner Stone Lanterns / Forge Braziers
    const lanternCoords = [[-6.6, -2.6], [6.6, -2.6], [-6.6, 2.7], [6.6, 2.7]];
    const fireEmissive = stageId === 'courtyard'
      ? [2.4 * flicker, 1.65 * flicker, 0.68 * flicker]
      : [2.8 * flicker, 1.15 * flicker, 0.25 * flicker];
    for (const [lx, lz] of lanternCoords) {
      pushDraw(meshes.lanternBase, [lx, 0, lz], [0, 0, 0], [1, 1, 1], [0.28, 0.26, 0.25], 0.82, [0, 0, 0], 0.08, 0, 0.2);
      pushDraw(meshes.lanternCore, [lx, 1.24, lz], [0, 0, 0], [1, 1, 1], [1.0, 0.8, 0.4], 0.3, fireEmissive, 0.0, 0, 0);
      pushDraw(meshes.lanternCap, [lx, 0, lz], [0, 0, 0], [1, 1, 1], [0.20, 0.19, 0.18], 0.78, [0, 0, 0], 0.12, 0, 0.2);
    }

    if (stageId === 'shrine') {
      // Grand Iconic Vermilion Torii Gate + Clustered Sculpted Coastal Sea Crags
      const toriiCol = [0.66, 0.16, 0.12];
      pushDraw(meshes.pillar, [-2.4, 0, -5.5], [0, 0, 0], [1, 1, 1], toriiCol, 0.62, [0, 0, 0], 0.05, 1, 0.15);
      pushDraw(meshes.pillar, [2.4, 0, -5.5], [0, 0, 0], [1, 1, 1], toriiCol, 0.62, [0, 0, 0], 0.05, 1, 0.15);
      pushDraw(meshes.beam, [0, 5.15, -5.5], [0, 0, 0], [1, 1, 1], [0.14, 0.13, 0.13], 0.55, [0, 0, 0], 0.1, 1, 0.15);
      pushDraw(meshes.subBeam, [0, 4.15, -5.5], [0, 0, 0], [1, 1, 1], toriiCol, 0.62, [0, 0, 0], 0.05, 1, 0.15);
      // Multi-crag jagged coastal rock clusters (no flat tops!)
      pushDraw(meshes.rock, [-10.5, -0.6, -12.6], [0, 0.4, 0.04], [1.15, 1.25, 1.05], [0.14, 0.15, 0.18], 0.86, [0, 0, 0], 0.04, 0, 0.5);
      pushDraw(meshes.rock, [-8.4, -1.2, -13.8], [0, 2.3, -0.05], [0.75, 0.85, 0.72], [0.16, 0.16, 0.19], 0.88, [0, 0, 0], 0.04, 0, 0.5);
      pushDraw(meshes.rock, [11.2, -0.5, -14.0], [0, 1.2, -0.04], [1.35, 1.48, 1.22], [0.13, 0.14, 0.17], 0.86, [0, 0, 0], 0.04, 0, 0.5);
      pushDraw(meshes.rock, [9.0, -1.2, -15.4], [0, 3.8, 0.05], [0.82, 0.92, 0.82], [0.15, 0.15, 0.18], 0.88, [0, 0, 0], 0.04, 0, 0.5);
      pushDraw(meshes.rock, [1.6, -1.1, -17.2], [0, 2.1, 0], [1.05, 0.95, 0.92], [0.15, 0.15, 0.18], 0.88, [0, 0, 0], 0.04, 0, 0.5);
    } else if (stageId === 'courtyard') {
      // Swaying Bamboo Grove + Multi-Tier Arched Backlit Frond Sprays
      const sway = reducedMotion ? 0 : Math.sin(time * 1.45) * 0.042;
      const stalks = [[-5.6, -5.0], [-4.8, -5.6], [-3.9, -5.2], [4.1, -5.2], [5.0, -5.7], [5.8, -4.9], [-1.3, -6.3], [1.4, -6.2]];
      for (let i = 0; i < stalks.length; i++) {
        const [bx, bz] = stalks[i];
        const s = sway * (i % 2 === 0 ? 1 : -0.8);
        const hScale = 0.88 + (i % 3) * 0.13;
        pushDraw(meshes.bamboo, [bx, -0.2, bz], [0, i * 0.7, s], [1, hScale, 1], [0.15, 0.34, 0.16], 0.48, [0, 0, 0], 0.02, 1, 0.65);
        pushDraw(meshes.leafCluster, [bx + s * 3.4, 3.3 + (i % 2) * 0.6, bz], [0.06, i * 1.15, s * 1.5], [1.25, 1.0, 1.25], [0.16, 0.42, 0.18], 0.58, [0, 0, 0], 0.0, 3, 0.4, 0.95);
        pushDraw(meshes.leafCluster, [bx + s * 4.6, 4.7 + (i % 3) * 0.45, bz], [-0.08, i * 1.9 + 1.2, s * 1.8], [1.45, 1.1, 1.45], [0.18, 0.48, 0.20], 0.56, [0, 0, 0], 0.0, 3, 0.4, 0.95);
      }
    } else {
      // Solar Forge Stepped Obsidian-Bronze Monoliths with Subtle Molten Base Veins
      const obs = [[-5.4, -5.8, 1.05], [5.4, -5.8, 1.05], [-2.2, -6.8, 1.28], [2.2, -6.8, 1.28]];
      for (const [ox, oz, sc] of obs) {
        pushDraw(
          meshes.obelisk,
          [ox, -0.25, oz],
          [0, 0.785, 0],
          [sc, sc, sc],
          [0.14, 0.11, 0.10],
          0.32,
          [0.42 * flicker, 0.12 * flicker, 0.02],
          0.84,
          2,
          0.05
        );
      }
    }

    device.queue.writeBuffer(drawUniformBuf, 0, drawBufferData, 0, (drawItems.length * drawStride) / 4);

    const swx = eye[0] + sunDir[0] * 80.0;
    const swy = eye[1] + sunDir[1] * 80.0;
    const swz = eye[2] + sunDir[2] * 80.0;
    const scx = viewProj[0] * swx + viewProj[4] * swy + viewProj[8] * swz + viewProj[12];
    const scy = viewProj[1] * swx + viewProj[5] * swy + viewProj[9] * swz + viewProj[13];
    const scw = viewProj[3] * swx + viewProj[7] * swy + viewProj[11] * swz + viewProj[15];
    let sunU = 0.5;
    let sunV = 0.18;
    let sunVis = 0.0;
    if (scw > 0.05) {
      sunU = (scx / scw) * 0.5 + 0.5;
      sunV = 0.5 - (scy / scw) * 0.5;
      const sunDist = Math.hypot(sunU - 0.5, sunV - 0.5);
      sunVis = Math.max(0, Math.min(1, 1.25 - sunDist * 0.85)) * (reducedMotion ? 0.35 : 0.95);
    }

    postData[0] = 1.0 / gpu.width;
    postData[1] = 1.0 / gpu.height;
    postData[2] = time;
    postData[3] = impactPulse;
    postData[4] = reducedMotion ? 1.0 : 0.0;
    postData[5] = 1.08;
    postData[6] = cfg.id;
    postData[7] = qualityLevel < 0 ? 1.0 : 0.0;
    postData[8] = sunU;
    postData[9] = sunV;
    postData[10] = sunVis;
    postData[11] = qualityLevel < 0 ? 0.0 : 0.65;
    postData[12] = cfg.sunColor[0];
    postData[13] = cfg.sunColor[1];
    postData[14] = cfg.sunColor[2];
    postData[15] = qualityLevel < 0 ? 0.0 : 0.40;
    device.queue.writeBuffer(postUniformBuf, 0, postData);

    const wind = [
      cfg.windBase[0] + Math.sin(time * 1.2) * 0.9,
      cfg.windBase[1] + Math.cos(time * 0.8) * 0.25,
      cfg.windBase[2] + Math.sin(time * 0.7 + 1.4) * 0.6,
    ];
    return { viewProj, invViewProj, lightViewProj, sunDir, sunColor: cfg.sunColor, ambientColor: cfg.ambientColor, wind };
  }

  function encodeShadowPass(pass) {
    pass.setPipeline(shadowPipe);
    pass.setBindGroup(0, shadowSceneBg);
    for (const item of drawItems) {
      pass.setBindGroup(1, drawBg, [item.dynOffset]);
      pass.setVertexBuffer(0, item.mesh.vbo);
      pass.setIndexBuffer(item.mesh.ibo, 'uint16');
      pass.drawIndexed(item.mesh.count);
    }
  }

  function encodeScenePass(pass) {
    // 1. Fullscreen sky + 3D ocean/moat/magma (writes depth)
    pass.setPipeline(envPipe);
    pass.setBindGroup(0, envBg);
    pass.draw(3);
    // 2. Opaque sculpted PBR stage architecture
    pass.setPipeline(meshPipe);
    pass.setBindGroup(0, sceneBg);
    for (const item of drawItems) {
      pass.setBindGroup(1, drawBg, [item.dynOffset]);
      pass.setVertexBuffer(0, item.mesh.vbo);
      pass.setIndexBuffer(item.mesh.ibo, 'uint16');
      pass.drawIndexed(item.mesh.count);
    }
  }

  function encodePostPass(encoder) {
    ensureBindGroups();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.getCurrentTextureView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.08, g: 0.07, b: 0.06, a: 1.0 },
        },
      ],
    });
    pass.setPipeline(postPipe);
    pass.setBindGroup(0, postBg);
    pass.draw(3);
    pass.end();
  }

  function encodePostCapturePass(encoder) {
    ensureBindGroups();
    const capBg = device.createBindGroup({
      layout: postCapturePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: postUniformBuf } },
        { binding: 1, resource: gpu.targets.sceneColorView },
        { binding: 2, resource: linearSampler },
        { binding: 3, resource: gpu.targets.sceneDepthView },
      ],
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.targets.postOutputView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.08, g: 0.07, b: 0.06, a: 1.0 },
        },
      ],
    });
    pass.setPipeline(postCapturePipe);
    pass.setBindGroup(0, capBg);
    pass.draw(3);
    pass.end();
  }

  return {
    prepareFrame,
    encodeShadowPass,
    encodeScenePass,
    encodePostPass,
    encodePostCapturePass,
    getSceneUniformBuffer() { return sceneUniformBuf; },
    getShadowSampler() { return shadowSampler; },
    getLinearSampler() { return linearSampler; },
    getDrawCount() { return drawItems.length + 1; },
    getMeshOptStats() {
      return {
        meshes: meshOptMeshes,
        triangles: meshOptTris,
        avgAcmrBefore: Number((sumAcmrBefore / Math.max(meshOptMeshes, 1)).toFixed(3)),
        avgAcmrAfter: Number((sumAcmrAfter / Math.max(meshOptMeshes, 1)).toFixed(3)),
      };
    },
    dispose() {
      envUniformBuf.destroy();
      sceneUniformBuf.destroy();
      drawUniformBuf.destroy();
      postUniformBuf.destroy();
      for (const m of Object.values(meshes)) {
        m.vbo.destroy();
        m.ibo.destroy();
      }
    },
  };
}
