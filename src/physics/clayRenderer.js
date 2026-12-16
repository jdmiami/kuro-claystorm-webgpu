/**
 * Blobby Metaball / Screen-Space Curvature-Flow Stop-Motion Clay Renderer (WebGPU)
 * Transforms GPU MLS-MPM clay particles into seamless, squishy, hand-sculpted stop-motion clay bodies:
 *   1. Shadow Pass: Clay particles cast real shadows onto the arena deck & ocean!
 *   2. Splat Pre-Pass: Instanced curved billboard spheres writing exact eye-depth + clay pigment + dent mask
 *   3. Separable Bilateral Curvature-Flow Smoothing (H + V): Fuses particles into blobby metaball limbs & puddles
 *   4. Sculpted Clay PBR Composite: Reconstructs smooth normals from depth gradients, adds triplanar thumbprint
 *      micro-relief, warm plasticine subsurface wrap lighting, and writes smoothed frag_depth into sceneDepth
 *      so TinyNeDO cloth depth-occludes pixel-perfectly around the blobby clay fighters!
 */

import { mat4 } from '../engine/math3d.js';

const CLAY_SPLAT_WGSL = /* wgsl */ `
struct ClayCamUniforms {
  view: mat4x4<f32>,
  proj: mat4x4<f32>,
  viewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  eyePos_radius: vec4<f32>, // xyz = eye, w = base particle radius
  screen_pad: vec4<f32>,    // xy = size, zw = invSize
};

struct ClayParticle {
  pos_mass: vec4<f32>,
  vel_state: vec4<f32>,
  rest_bone: vec4<f32>,
  color_dmg: vec4<f32>,
  c0_jp: vec4<f32>,
  c1_rad: vec4<f32>,
  c2_home: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cam: ClayCamUniforms;
@group(0) @binding(1) var<storage, read> particles: array<ClayParticle>;

struct ShadowVSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUV: vec2<f32>,
};

@vertex
fn vs_clay_shadow(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> ShadowVSOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let uv = corners[vid];
  let p = particles[iid];
  let r = cam.eyePos_radius.w * clamp(p.c1_rad.w, 0.72, 1.95) * 0.92;
  let right = vec3<f32>(1.0, 0.0, 0.0);
  let up = vec3<f32>(0.0, 0.0, 1.0);
  let wp = p.pos_mass.xyz + (right * uv.x + up * uv.y) * r;
  var out: ShadowVSOut;
  out.clipPos = cam.lightViewProj * vec4<f32>(wp, 1.0);
  out.quadUV = uv;
  return out;
}

@fragment
fn fs_clay_shadow(in: ShadowVSOut) {
  if (dot(in.quadUV, in.quadUV) > 1.0) { discard; }
}

struct SplatVSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) quadUV: vec2<f32>,
  @location(1) viewCenter: vec3<f32>,
  @location(2) color_dmg: vec4<f32>,
  @location(3) pInfo: vec4<f32>, // x = radius, y = state, z = owner, w = jp
};

@vertex
fn vs_clay_splat(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> SplatVSOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let uv = corners[vid];
  let p = particles[iid];
  let r = cam.eyePos_radius.w * clamp(p.c1_rad.w, 0.75, 1.95);
  let vc = (cam.view * vec4<f32>(p.pos_mass.xyz, 1.0)).xyz;
  let vPos = vc + vec3<f32>(uv * r, 0.0);

  var out: SplatVSOut;
  out.clipPos = cam.proj * vec4<f32>(vPos, 1.0);
  out.quadUV = uv;
  out.viewCenter = vc;
  out.color_dmg = p.color_dmg;
  out.pInfo = vec4<f32>(r, p.vel_state.w, p.c2_home.w, p.c0_jp.w);
  return out;
}

struct SplatFSOut {
  @location(0) depthInfo: vec4<f32>, // x = linearEyeDepth (-viewZ), y = clayMask (1), z = dent, w = state
  @location(1) colorInfo: vec4<f32>, // rgb = clay albedo, a = morphHighlight
  @builtin(frag_depth) fragDepth: f32,
};

@fragment
fn fs_clay_splat(in: SplatVSOut) -> SplatFSOut {
  let r2 = dot(in.quadUV, in.quadUV);
  if (r2 > 1.0) { discard; }
  let nz = sqrt(max(1.0 - r2, 0.0001)) * (1.0 - 0.24 * r2 * r2);
  let sphereViewPos = in.viewCenter + vec3<f32>(in.quadUV.x * in.pInfo.x, in.quadUV.y * in.pInfo.x, nz * in.pInfo.x);
  let clip = cam.proj * vec4<f32>(sphereViewPos, 1.0);
  let ndcZ = clamp(clip.z / clip.w, 0.0001, 0.9999);

  var out: SplatFSOut;
  let morphGlow = clamp((in.pInfo.x / max(cam.eyePos_radius.w, 0.01) - 1.15) * 1.4, 0.0, 1.0);
  out.depthInfo = vec4<f32>(-sphereViewPos.z, 1.0, in.color_dmg.w, in.pInfo.y);
  out.colorInfo = vec4<f32>(in.color_dmg.rgb, morphGlow);
  out.fragDepth = ndcZ;
  return out;
}
`;

const CLAY_SMOOTH_WGSL = /* wgsl */ `
struct SmoothUniforms {
  dir_invSize: vec4<f32>, // xy = step dir * invSize, z = radiusPixels, w = depthSigma
};

@group(0) @binding(0) var<uniform> sm: SmoothUniforms;
@group(0) @binding(1) var depthIn: texture_2d<f32>;
@group(0) @binding(2) var colorIn: texture_2d<f32>;
@group(0) @binding(3) var linSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_full(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

struct SmoothOut {
  @location(0) depthOut: vec4<f32>,
  @location(1) colorOut: vec4<f32>,
};

@fragment
fn fs_smooth(in: VSOut) -> SmoothOut {
  var out: SmoothOut;
  let centerD = textureSampleLevel(depthIn, linSamp, in.uv, 0.0);
  let centerC = textureSampleLevel(colorIn, linSamp, in.uv, 0.0);
  if (centerD.y < 0.5) {
    out.depthOut = centerD;
    out.colorOut = centerC;
    return out;
  }

  let z0 = centerD.x;
  let rad = i32(round(sm.dir_invSize.z));
  let invRange = 1.0 / max(sm.dir_invSize.w, 0.02);
  let invSpatial = 1.0 / max(f32(rad) * 0.62, 1.0);

  var sumZ = z0;
  var sumDent = centerD.z;
  var sumCol = centerC;
  var sumW = 1.0;

  for (var s = -6; s <= 6; s = s + 1) {
    if (s == 0 || abs(s) > rad) { continue; }
    let suv = clamp(in.uv + sm.dir_invSize.xy * f32(s), vec2<f32>(0.001), vec2<f32>(0.999));
    let sd = textureSampleLevel(depthIn, linSamp, suv, 0.0);
    if (sd.y < 0.5) { continue; }
    let dz = (sd.x - z0) * invRange;
    let ds = f32(s) * invSpatial;
    let w = exp(-0.5 * (ds * ds + dz * dz));
    let sc = textureSampleLevel(colorIn, linSamp, suv, 0.0);
    sumZ += sd.x * w;
    sumDent += sd.z * w;
    sumCol += sc * w;
    sumW += w;
  }

  let invW = 1.0 / max(sumW, 1e-5);
  out.depthOut = vec4<f32>(sumZ * invW, 1.0, sumDent * invW, centerD.w);
  out.colorOut = sumCol * invW;
  return out;
}
`;

const CLAY_SHADE_WGSL = /* wgsl */ `
struct ShadeUniforms {
  invView: mat4x4<f32>,
  proj: mat4x4<f32>,
  invProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  eyePos_time: vec4<f32>,
  sunDir_pad: vec4<f32>,
  sunColor_pad: vec4<f32>,
  ambient_invSize: vec4<f32>, // xyz = ambient, w = unused
  screenInv: vec4<f32>,       // xy = invSize, zw = size
};

@group(0) @binding(0) var<uniform> sh: ShadeUniforms;
@group(0) @binding(1) var clayDepthTex: texture_2d<f32>;
@group(0) @binding(2) var clayColorTex: texture_2d<f32>;
@group(0) @binding(3) var shadowTex: texture_depth_2d;
@group(0) @binding(4) var shadowSamp: sampler_comparison;
@group(0) @binding(5) var linSamp: sampler;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_shade(@builtin(vertex_index) vid: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)
  );
  var out: VSOut;
  let xy = p[vid];
  out.pos = vec4<f32>(xy, 0.0, 1.0);
  out.uv = xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
  return out;
}

fn viewPosFromLinearDepth(uv: vec2<f32>, linDepth: f32) -> vec3<f32> {
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let rayClip = vec4<f32>(ndc, 1.0, 1.0);
  let rayView4 = sh.invProj * rayClip;
  let rayView = rayView4.xyz / rayView4.w;
  return rayView * (linDepth / max(-rayView.z, 0.001));
}

fn hash3(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn hash33(p: vec3<f32>) -> vec3<f32> {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}

fn clayVoronoi3D(p: vec3<f32>) -> vec2<f32> {
  let i = floor(p);
  let f = fract(p);
  var f1 = 8.0;
  var f2 = 8.0;
  for (var z = -1; z <= 1; z = z + 1) {
    for (var y = -1; y <= 1; y = y + 1) {
      for (var x = -1; x <= 1; x = x + 1) {
        let g = vec3<f32>(f32(x), f32(y), f32(z));
        let o = hash33(i + g);
        let r = g + (0.18 + 0.64 * o) - f;
        let d = dot(r, r);
        if (d < f1) {
          f2 = f1;
          f1 = d;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
  }
  let d1 = sqrt(f1);
  let d2 = sqrt(f2);
  return vec2<f32>(d1, d2 - d1);
}

fn clayThumbprint(wp: vec3<f32>) -> vec3<f32> {
  // Smooth C1-continuous sculptor contour sweeps with subtle plasticine sheen (zero block artifacts)
  let warp = sin(wp.y * 9.5 + wp.z * 8.0) * 0.18;
  let swirls = sin((wp.x + warp) * 26.0 + sin(wp.y * 19.0 - wp.z * 16.0) * 1.4);
  let tool = sin(wp.y * 17.5 - wp.x * 13.0 + cos(wp.z * 14.0) * 0.9);
  return vec3<f32>(swirls * 0.018, tool * 0.015, (swirls - tool) * 0.012);
}

fn sampleShadow(wp: vec3<f32>, N: vec3<f32>) -> f32 {
  let lp = sh.lightViewProj * vec4<f32>(wp + N * 0.04, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inB = f32(uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0);
  let s = textureSampleCompareLevel(shadowTex, shadowSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), clamp(ndc.z - 0.002, 0.0, 1.0));
  return mix(1.0, s, inB);
}

struct ShadeOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs_shade(in: VSOut) -> ShadeOut {
  let dC = textureSampleLevel(clayDepthTex, linSamp, in.uv, 0.0);
  if (dC.y < 0.5) { discard; }

  let px = sh.screenInv.xy;
  let stepPx = px * 1.85;
  let zC = dC.x;
  let vC = viewPosFromLinearDepth(in.uv, zC);

  let dR = textureSampleLevel(clayDepthTex, linSamp, clamp(in.uv + vec2<f32>(stepPx.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);
  let dL = textureSampleLevel(clayDepthTex, linSamp, clamp(in.uv - vec2<f32>(stepPx.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);
  let dU = textureSampleLevel(clayDepthTex, linSamp, clamp(in.uv - vec2<f32>(0.0, stepPx.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);
  let dD = textureSampleLevel(clayDepthTex, linSamp, clamp(in.uv + vec2<f32>(0.0, stepPx.y), vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);

  // Pick continuous neighbor side to keep silky-smooth continuous blobby surfaces
  var dxV = vec3<f32>(0.02, 0.0, 0.0);
  if (dR.y > 0.5 && abs(dR.x - zC) < 0.38) {
    dxV = viewPosFromLinearDepth(in.uv + vec2<f32>(stepPx.x, 0.0), dR.x) - vC;
  } else if (dL.y > 0.5 && abs(dL.x - zC) < 0.38) {
    dxV = vC - viewPosFromLinearDepth(in.uv - vec2<f32>(stepPx.x, 0.0), dL.x);
  }

  var dyV = vec3<f32>(0.0, 0.02, 0.0);
  if (dU.y > 0.5 && abs(dU.x - zC) < 0.38) {
    dyV = viewPosFromLinearDepth(in.uv - vec2<f32>(0.0, stepPx.y), dU.x) - vC;
  } else if (dD.y > 0.5 && abs(dD.x - zC) < 0.38) {
    dyV = vC - viewPosFromLinearDepth(in.uv + vec2<f32>(0.0, stepPx.y), dD.x);
  }

  var nView = cross(dxV, dyV);
  if (length(nView) < 1e-6) { nView = vec3<f32>(0.0, 0.0, 1.0); }
  else { nView = normalize(nView); }
  if (nView.z < 0.0) { nView = -nView; }

  let worldPos = (sh.invView * vec4<f32>(vC, 1.0)).xyz;
  let rotInv = mat3x3<f32>(sh.invView[0].xyz, sh.invView[1].xyz, sh.invView[2].xyz);
  let dent = clamp(dC.z, 0.0, 1.0);
  let isLoose = dC.w > 0.5;
  let vor = clayVoronoi3D(worldPos * 8.5);
  let crackMask = smoothstep(0.085, 0.014, vor.y) * smoothstep(0.45, 0.85, dent);

  var N = normalize(rotInv * nView);
  N = normalize(N + clayThumbprint(worldPos) + vec3<f32>(0.0, -crackMask * 0.18, 0.0));

  let V = normalize(sh.eyePos_time.xyz - worldPos);
  let L = normalize(sh.sunDir_pad.xyz);
  let H = normalize(L + V);
  let NdotV = clamp(dot(N, V), 0.001, 1.0);
  let NdotL = dot(N, L);
  let shadow = sampleShadow(worldPos, N);

  let colSample = textureSampleLevel(clayColorTex, linSamp, in.uv, 0.0);
  var albedo = colSample.rgb;
  let morphGlow = colSample.a;

  // Dented areas compress into darker satin clay craters; heavy repeating hits open hairline fracture seams
  let dentPocket = smoothstep(0.08, 0.65, dent);
  albedo = mix(albedo, albedo * vec3<f32>(0.72, 0.62, 0.56), dentPocket * 0.55);
  albedo = mix(albedo, albedo * 0.35 + vec3<f32>(0.07, 0.025, 0.015), crackMask * 0.78);

  // Stop-motion warm wax/plasticine wrap diffuse + controlled subsurface scattering
  let wrapDiff = clamp((NdotL + 0.36) / 1.36, 0.0, 1.0);
  let sss = pow(clamp(1.0 - NdotV, 0.0, 1.0), 2.3) * (0.28 + 0.72 * clamp(dot(-V, L) * 0.5 + 0.5, 0.0, 1.0));
  let rough = mix(0.48, 0.22, clamp(dent * 0.68 + crackMask * 0.25 + select(0.0, 0.14, isLoose), 0.0, 1.0));
  let specPow = mix(22.0, 58.0, 1.0 - rough);
  let spec = pow(max(dot(N, H), 0.0), specPow) * mix(0.16, 0.45, 1.0 - rough) * shadow;

  // Sculpted cavity AO from local depth curvature + fracture seam occlusion
  let lap = abs((dR.x + dL.x + dU.x + dD.x) * 0.25 - zC);
  let cavityAO = clamp(1.0 - lap * 1.9 - dentPocket * 0.26 - crackMask * 0.34, 0.34, 1.0);

  let hemi = mix(sh.ambient_invSize.rgb * 0.45, sh.ambient_invSize.rgb * 1.12 + vec3<f32>(0.09, 0.08, 0.07), N.y * 0.5 + 0.5);
  var col = albedo * (sh.sunColor_pad.rgb * wrapDiff * (0.30 + 0.70 * shadow) + hemi) * cavityAO;
  col += (albedo * vec3<f32>(1.08, 0.84, 0.70) + vec3<f32>(0.09, 0.05, 0.03)) * sss * 0.26;
  col += sh.sunColor_pad.rgb * spec;
  // Subtle kiln ground-lantern warm bounce along lower normal hemispheres
  col += vec3<f32>(0.24, 0.11, 0.04) * clamp(-N.y * 0.5 + 0.5, 0.0, 1.0) * 0.18;

  // Warm kiln rim glow while holding a limb button to inflate/charge a clay morph attack!
  if (morphGlow > 0.05) {
    let rim = pow(clamp(1.0 - NdotV, 0.0, 1.0), 2.4);
    col += vec3<f32>(1.25, 0.62, 0.20) * rim * morphGlow * 0.95;
  }

  let clipPos = sh.proj * vec4<f32>(vC, 1.0);
  var out: ShadeOut;
  out.color = vec4<f32>(col, 1.0);
  out.depth = clamp(clipPos.z / clipPos.w, 0.0001, 0.9999);
  return out;
}
`;

export function createClayRenderer(gpu, mpmEngine, arenaRenderer) {
  const { device } = gpu;
  const linearSamp = arenaRenderer.getLinearSampler();
  const shadowSamp = arenaRenderer.getShadowSampler();

  const camUniformBuf = device.createBuffer({ size: 288, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const smoothHBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const smoothVBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const smoothH2Buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const smoothV2Buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const shadeUniformBuf = device.createBuffer({ size: 336, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  const splatMod = device.createShaderModule({ label: 'clay_splat_wgsl', code: CLAY_SPLAT_WGSL });
  const smoothMod = device.createShaderModule({ label: 'clay_smooth_wgsl', code: CLAY_SMOOTH_WGSL });
  const shadeMod = device.createShaderModule({ label: 'clay_shade_wgsl', code: CLAY_SHADE_WGSL });

  const splatBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const splatLayout = device.createPipelineLayout({ bindGroupLayouts: [splatBgl] });

  const shadowPipe = device.createRenderPipeline({
    label: 'clay_shadow_pipe',
    layout: splatLayout,
    vertex: { module: splatMod, entryPoint: 'vs_clay_shadow' },
    fragment: { module: splatMod, entryPoint: 'fs_clay_shadow', targets: [] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    primitive: { topology: 'triangle-list' },
  });

  const splatPipe = device.createRenderPipeline({
    label: 'clay_splat_pipe',
    layout: splatLayout,
    vertex: { module: splatMod, entryPoint: 'vs_clay_splat' },
    fragment: {
      module: splatMod,
      entryPoint: 'fs_clay_splat',
      targets: [{ format: 'rgba16float' }, { format: 'rgba16float' }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    primitive: { topology: 'triangle-list' },
  });

  const smoothPipe = device.createRenderPipeline({
    label: 'clay_smooth_pipe',
    layout: 'auto',
    vertex: { module: smoothMod, entryPoint: 'vs_full' },
    fragment: {
      module: smoothMod,
      entryPoint: 'fs_smooth',
      targets: [{ format: 'rgba16float' }, { format: 'rgba16float' }],
    },
    primitive: { topology: 'triangle-list' },
  });

  const shadePipe = device.createRenderPipeline({
    label: 'clay_shade_pipe',
    layout: 'auto',
    vertex: { module: shadeMod, entryPoint: 'vs_shade' },
    fragment: {
      module: shadeMod,
      entryPoint: 'fs_shade',
      targets: [{ format: 'rgba16float' }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    primitive: { topology: 'triangle-list' },
  });

  let cachedParticleBuf = null;
  let cachedTargets = null;
  let splatBg = null;
  let smoothBgH = null;
  let smoothBgV = null;
  let smoothBgH2 = null;
  let smoothBgV2 = null;
  let shadeBg = null;

  function ensureBindGroups() {
    const pBuf = mpmEngine.getParticleBuffer();
    if (cachedParticleBuf !== pBuf) {
      cachedParticleBuf = pBuf;
      splatBg = device.createBindGroup({
        layout: splatBgl,
        entries: [
          { binding: 0, resource: { buffer: camUniformBuf } },
          { binding: 1, resource: { buffer: pBuf } },
        ],
      });
    }
    const t = gpu.targets;
    if (cachedTargets !== t) {
      cachedTargets = t;
      smoothBgH = device.createBindGroup({
        layout: smoothPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: smoothHBuf } },
          { binding: 1, resource: t.clayDepthAView },
          { binding: 2, resource: t.clayColorAView },
          { binding: 3, resource: linearSamp },
        ],
      });
      smoothBgV = device.createBindGroup({
        layout: smoothPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: smoothVBuf } },
          { binding: 1, resource: t.clayDepthBView },
          { binding: 2, resource: t.clayColorBView },
          { binding: 3, resource: linearSamp },
        ],
      });
      smoothBgH2 = device.createBindGroup({
        layout: smoothPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: smoothH2Buf } },
          { binding: 1, resource: t.clayDepthAView },
          { binding: 2, resource: t.clayColorAView },
          { binding: 3, resource: linearSamp },
        ],
      });
      smoothBgV2 = device.createBindGroup({
        layout: smoothPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: smoothV2Buf } },
          { binding: 1, resource: t.clayDepthBView },
          { binding: 2, resource: t.clayColorBView },
          { binding: 3, resource: linearSamp },
        ],
      });
      shadeBg = device.createBindGroup({
        layout: shadePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: shadeUniformBuf } },
          { binding: 1, resource: t.clayDepthAView },
          { binding: 2, resource: t.clayColorAView },
          { binding: 3, resource: t.shadowDepthView },
          { binding: 4, resource: shadowSamp },
          { binding: 5, resource: linearSamp },
        ],
      });
    }
  }

  const invView = mat4.create();
  const invProj = mat4.create();
  const camData = new Float32Array(72);
  const shadeData = new Float32Array(84);
  const smoothHData = new Float32Array(4);
  const smoothVData = new Float32Array(4);
  const smoothH2Data = new Float32Array(4);
  const smoothV2Data = new Float32Array(4);

  function prepareFrame(camera, envInfo, time, efficiencyMode = false) {
    ensureBindGroups();
    const aspect = gpu.width / Math.max(gpu.height, 1);
    const view = camera.getViewMatrix();
    const proj = camera.getProjMatrix(aspect);
    const eye = camera.getEyePos();
    mat4.invert(invView, view);
    mat4.invert(invProj, proj);

    // Generous metaball splat overlap so adjacent particles fuse into continuous cohesive clay!
    const count = mpmEngine.getParticleCount();
    const baseRadius = count <= 1600 ? 0.118 : count <= 2600 ? 0.102 : count <= 4200 ? 0.090 : count <= 8500 ? 0.076 : 0.058;

    camData.set(view, 0);
    camData.set(proj, 16);
    camData.set(envInfo.viewProj, 32);
    camData.set(envInfo.lightViewProj, 48);
    camData[64] = eye[0]; camData[65] = eye[1]; camData[66] = eye[2]; camData[67] = baseRadius;
    camData[68] = gpu.width; camData[69] = gpu.height; camData[70] = 1 / gpu.width; camData[71] = 1 / gpu.height;
    device.queue.writeBuffer(camUniformBuf, 0, camData);

    // Pass 1: Wide macro sphere fusion (covers +/-12..14px)
    const smoothRadius = 6.0;
    const stepScale = efficiencyMode ? 2.1 : 2.35;
    smoothHData[0] = stepScale / gpu.width; smoothHData[1] = 0; smoothHData[2] = smoothRadius; smoothHData[3] = 0.28;
    smoothVData[0] = 0; smoothVData[1] = stepScale / gpu.height; smoothVData[2] = smoothRadius; smoothVData[3] = 0.28;
    device.queue.writeBuffer(smoothHBuf, 0, smoothHData);
    device.queue.writeBuffer(smoothVBuf, 0, smoothVData);

    // Pass 2: Silky sculptor micro-polish
    smoothH2Data[0] = 1.05 / gpu.width; smoothH2Data[1] = 0; smoothH2Data[2] = 4.0; smoothH2Data[3] = 0.18;
    smoothV2Data[0] = 0; smoothV2Data[1] = 1.05 / gpu.height; smoothV2Data[2] = 4.0; smoothV2Data[3] = 0.18;
    device.queue.writeBuffer(smoothH2Buf, 0, smoothH2Data);
    device.queue.writeBuffer(smoothV2Buf, 0, smoothV2Data);

    shadeData.set(invView, 0);
    shadeData.set(proj, 16);
    shadeData.set(invProj, 32);
    shadeData.set(envInfo.lightViewProj, 48);
    shadeData[64] = eye[0]; shadeData[65] = eye[1]; shadeData[66] = eye[2]; shadeData[67] = time;
    shadeData[68] = envInfo.sunDir[0]; shadeData[69] = envInfo.sunDir[1]; shadeData[70] = envInfo.sunDir[2]; shadeData[71] = 0;
    shadeData[72] = envInfo.sunColor[0]; shadeData[73] = envInfo.sunColor[1]; shadeData[74] = envInfo.sunColor[2]; shadeData[75] = 0;
    shadeData[76] = envInfo.ambientColor[0]; shadeData[77] = envInfo.ambientColor[1]; shadeData[78] = envInfo.ambientColor[2]; shadeData[79] = 0;
    shadeData[80] = 1 / gpu.width; shadeData[81] = 1 / gpu.height; shadeData[82] = gpu.width; shadeData[83] = gpu.height;
    device.queue.writeBuffer(shadeUniformBuf, 0, shadeData);
  }

  function encodeShadowPass(pass) {
    ensureBindGroups();
    pass.setPipeline(shadowPipe);
    pass.setBindGroup(0, splatBg);
    pass.draw(6, mpmEngine.getParticleCount());
  }

  function encodeSplatAndSmooth(encoder, efficiencyMode = false) {
    ensureBindGroups();
    const t = gpu.targets;
    // Pass A: Splat all clay particles as depth-buffered spheres
    const splatPass = encoder.beginRenderPass({
      label: 'clay_splat_pass',
      colorAttachments: [
        { view: t.clayDepthAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 100, g: 0, b: 0, a: 0 } },
        { view: t.clayColorAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      ],
      depthStencilAttachment: {
        view: t.clayZBufView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1.0,
      },
    });
    splatPass.setPipeline(splatPipe);
    splatPass.setBindGroup(0, splatBg);
    splatPass.draw(6, mpmEngine.getParticleCount());
    splatPass.end();

    // Pass B1: Wide Macro Sphere Fusion (H -> V)
    const hPass1 = encoder.beginRenderPass({
      label: 'clay_smooth_h1',
      colorAttachments: [
        { view: t.clayDepthBView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 100, g: 0, b: 0, a: 0 } },
        { view: t.clayColorBView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      ],
    });
    hPass1.setPipeline(smoothPipe);
    hPass1.setBindGroup(0, smoothBgH);
    hPass1.draw(3);
    hPass1.end();

    const vPass1 = encoder.beginRenderPass({
      label: 'clay_smooth_v1',
      colorAttachments: [
        { view: t.clayDepthAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 100, g: 0, b: 0, a: 0 } },
        { view: t.clayColorAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      ],
    });
    vPass1.setPipeline(smoothPipe);
    vPass1.setBindGroup(0, smoothBgV);
    vPass1.draw(3);
    vPass1.end();

    // Pass B2: Fine Silky Polish (H -> V on hardware GPUs when not in Efficiency Mode)
    if (!efficiencyMode && !gpu.isFallback) {
      const hPass2 = encoder.beginRenderPass({
        label: 'clay_smooth_h2',
        colorAttachments: [
          { view: t.clayDepthBView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 100, g: 0, b: 0, a: 0 } },
          { view: t.clayColorBView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
      hPass2.setPipeline(smoothPipe);
      hPass2.setBindGroup(0, smoothBgH2);
      hPass2.draw(3);
      hPass2.end();

      const vPass2 = encoder.beginRenderPass({
        label: 'clay_smooth_v2',
        colorAttachments: [
          { view: t.clayDepthAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 100, g: 0, b: 0, a: 0 } },
          { view: t.clayColorAView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
      vPass2.setPipeline(smoothPipe);
      vPass2.setBindGroup(0, smoothBgV2);
      vPass2.draw(3);
      vPass2.end();
    }
  }

  function encodeShadeIntoScene(scenePass) {
    ensureBindGroups();
    scenePass.setPipeline(shadePipe);
    scenePass.setBindGroup(0, shadeBg);
    scenePass.draw(3);
  }

  return {
    prepareFrame,
    encodeShadowPass,
    encodeSplatAndSmooth,
    encodeShadeIntoScene,
    dispose() {
      camUniformBuf.destroy();
      smoothHBuf.destroy();
      smoothVBuf.destroy();
      smoothH2Buf.destroy();
      smoothV2Buf.destroy();
      shadeUniformBuf.destroy();
    },
  };
}
