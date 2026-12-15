/**
 * Real NVIDIA NeDO / TinyNeDO v3 WebGPU Neural Cloth Wardrobe for KURO: CLAYSTORM
 * Uses vendored `wrong-nebula/tinyNeDO` (Apache-2.0, 26.8 KB FP16 / 53.5 KB FP32 3-level V-cycle weights)
 * to simulate streamlined single-layer martial Tunic + flowing Waist Sash per clay fighter:
 *   - Bone-pinned collar/shoulders & waist knot (`setPinTargets`)
 *   - Up to 12 live character limb capsules (`setCapsules`) — severed limbs drop their capsules so sleeves hang limp!
 *   - Zero CPU-GPU readback: renders straight from `solver.posCurrBuf` + GPU `normals.wgsl`
 *   - Interactive clay-splatter staining when clay blasts off near the fighter
 *   - Selectable Silk / Linen / Denim anisotropic weaves
 */

import { buildClothFromIndexedMesh } from '../../vendor/tinyNeDO/mesh.js';
import { TinyNedoWebGPUSolver } from '../../vendor/tinyNeDO/engine.js';
import { EMBEDDED_SHADERS, decodeEmbeddedV3Weights } from '../../vendor/tinyNeDO/packages/three/src/embedded_assets.js';

export const FABRIC_WEAVES = {
  silk: {
    name: 'Silk',
    mu: 22.0,
    ka: 24.0,
    warpScale: 1.0,
    weftScale: 1.0,
    damping: 0.28,
    windLift: 0.44,
    windDrag: 0.14,
    sheen: 0.55,
    roughness: 0.34,
  },
  linen: {
    name: 'Linen',
    mu: 34.0,
    ka: 32.0,
    warpScale: 1.6,
    weftScale: 1.2,
    damping: 0.42,
    windLift: 0.28,
    windDrag: 0.10,
    sheen: 0.26,
    roughness: 0.68,
  },
  denim: {
    name: 'Heavy Gi',
    mu: 48.0,
    ka: 46.0,
    warpScale: 2.5,
    weftScale: 1.4,
    damping: 0.54,
    windLift: 0.16,
    windDrag: 0.08,
    sheen: 0.14,
    roughness: 0.84,
  },
};

export const WARDROBE_STYLES = {
  kaze: {
    tunicColor: [0.09, 0.22, 0.28],
    trimColor: [0.30, 0.80, 0.72],
    sashColor: [0.84, 0.20, 0.18],
    defaultWeave: 'silk',
    hemLen: 0.62,
    flare: 0.14,
  },
  kuro: {
    tunicColor: [0.15, 0.13, 0.12],
    trimColor: [0.92, 0.64, 0.22],
    sashColor: [0.82, 0.32, 0.14],
    defaultWeave: 'linen',
    hemLen: 0.58,
    flare: 0.12,
  },
  shin: {
    tunicColor: [0.60, 0.22, 0.15],
    trimColor: [0.96, 0.80, 0.36],
    sashColor: [0.18, 0.68, 0.60],
    defaultWeave: 'silk',
    hemLen: 0.65,
    flare: 0.16,
  },
  raijin: {
    tunicColor: [0.17, 0.15, 0.21],
    trimColor: [0.90, 0.26, 0.20],
    sashColor: [0.95, 0.70, 0.22],
    defaultWeave: 'denim',
    hemLen: 0.60,
    flare: 0.13,
  },
};

const ADVECT_CLOTH_WGSL = /* wgsl */ `
struct AdvectUniforms {
  delta_dt: vec4<f32>,  // xyz = root displacement delta, w = dt
  info: vec4<u32>,      // x = numVerts, y = snapPins, z = 0, w = 0
};

@group(0) @binding(0) var<uniform> adv: AdvectUniforms;
@group(0) @binding(1) var<storage, read_write> posCurr: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> velCurr: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> inertial: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> candidate: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> pinTargets: array<vec4<f32>>;

@compute @workgroup_size(64)
fn advect_cloth(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= adv.info.x) { return; }
  let p = posCurr[i];
  let v = velCurr[i];
  let d = adv.delta_dt.xyz;
  let isPinned = v.w > 0.5;

  if (isPinned && adv.info.y > 0u) {
    let pt = pinTargets[i];
    if (pt.w > 0.5) {
      // Snap pinned collar/shoulder/waist anchors directly onto moving fighter bones
      let moved = p.xyz + d;
      let snapped = mix(moved, pt.xyz, 0.94);
      let np = vec4<f32>(snapped.x, max(snapped.y, 0.04), snapped.z, p.w);
      posCurr[i] = np;
      inertial[i] = np;
      candidate[i] = vec4<f32>(np.xyz, v.w);
      velCurr[i] = vec4<f32>(0.0, 0.0, 0.0, v.w);
      return;
    }
  }

  // Exact rigid translation (isometry) keeps TinyNeDO's zero-intersection invariant intact during fast dashes/jumps
  let moved = p.xyz + d;
  let clamped = vec3<f32>(moved.x, max(moved.y, 0.035), moved.z);
  posCurr[i] = vec4<f32>(clamped, p.w);
  inertial[i] = vec4<f32>(clamped, inertial[i].w);
  candidate[i] = vec4<f32>(clamped, candidate[i].w);

  // Inject subtle physical trailing inertia so dashes and leaps billow the tunic hem & obi sash backward!
  let dt = max(adv.delta_dt.w, 0.008);
  let trail = clamp(-d / dt * 0.32, vec3<f32>(-4.0), vec3<f32>(4.0));
  let nextV = clamp(v.xyz + trail * 0.28, vec3<f32>(-5.5), vec3<f32>(5.5));
  velCurr[i] = vec4<f32>(nextV, v.w);
}
`;

const CLOTH_RENDER_WGSL = /* wgsl */ `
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

struct ClothStyleUniforms {
  tunicColor_rough: vec4<f32>,
  trimColor_sheen: vec4<f32>,
  sashColor_aniso: vec4<f32>,
  styleInfo: vec4<f32>, // x = time, y = weaveScale, z = stainFlash, w = unused
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var shadowTex: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;

@group(1) @binding(0) var<uniform> style: ClothStyleUniforms;
@group(1) @binding(1) var<storage, read> posCurr: array<vec4<f32>>;
@group(1) @binding(2) var<storage, read> normCurr: array<vec4<f32>>;
@group(1) @binding(3) var<storage, read> uvPanel: array<vec4<f32>>; // x=u, y=v, z=panel(0=tunic,1=sash), w=border
@group(1) @binding(4) var<storage, read> stainBuf: array<vec4<f32>>; // rgb=clay pigment, a=stain weight

struct ShadowVSOut {
  @builtin(position) clipPos: vec4<f32>,
};

@vertex
fn vs_cloth_shadow(@builtin(vertex_index) vid: u32) -> ShadowVSOut {
  let wp = posCurr[vid].xyz;
  var out: ShadowVSOut;
  out.clipPos = scene.lightViewProj * vec4<f32>(wp, 1.0);
  return out;
}

struct ClothVSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNrm: vec3<f32>,
  @location(2) uvMeta: vec4<f32>,
  @location(3) stain: vec4<f32>,
};

@vertex
fn vs_cloth(@builtin(vertex_index) vid: u32) -> ClothVSOut {
  let wp = posCurr[vid].xyz;
  let wn = normCurr[vid].xyz;
  var out: ClothVSOut;
  out.clipPos = scene.viewProj * vec4<f32>(wp, 1.0);
  out.worldPos = wp;
  out.worldNrm = select(vec3<f32>(0.0, 1.0, 0.0), normalize(wn), length(wn) > 1e-4);
  out.uvMeta = uvPanel[vid];
  out.stain = stainBuf[vid];
  return out;
}

fn sampleShadow(wp: vec3<f32>, N: vec3<f32>) -> f32 {
  let lp = scene.lightViewProj * vec4<f32>(wp + N * 0.025, 1.0);
  let ndc = lp.xyz / lp.w;
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let inB = f32(uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && ndc.z >= 0.0 && ndc.z <= 1.0);
  let s = textureSampleCompareLevel(shadowTex, shadowSamp, clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)), clamp(ndc.z - 0.002, 0.0, 1.0));
  return mix(1.0, s, inB);
}

@fragment
fn fs_cloth(in: ClothVSOut, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  var N = normalize(in.worldNrm);
  if (!frontFacing) { N = -N; }
  let V = normalize(scene.eyePos_time.xyz - in.worldPos);
  let L = normalize(scene.sunDir_pad.xyz);
  let H = normalize(L + V);
  let NdotV = clamp(dot(N, V), 0.001, 1.0);
  let shadow = sampleShadow(in.worldPos, N);

  let uv = in.uvMeta.xy;
  let isSash = in.uvMeta.z > 0.5;
  let border = in.uvMeta.w;

  // Procedural woven silk/linen/denim thread micro-pattern
  let ws = style.styleInfo.y;
  let warp = sin(uv.x * 95.0 * ws) * 0.5 + 0.5;
  let weft = sin(uv.y * 95.0 * ws) * 0.5 + 0.5;
  let weave = mix(warp, weft, 0.5) * 0.14 + 0.92;

  var baseCol = select(style.tunicColor_rough.rgb, style.sashColor_aniso.rgb, isSash);
  if (border > 0.5) {
    baseCol = mix(baseCol, style.trimColor_sheen.rgb, 0.85);
  }
  baseCol *= weave;

  // Blend sticky clay-splatter stains right onto the NeDO garment!
  let stainAmt = clamp(in.stain.a, 0.0, 0.88);
  baseCol = mix(baseCol, in.stain.rgb * 0.92, stainAmt);

  // Cloth grazing sheen (Charlie / velvet-silk lobe) + backlit subsurface glow
  let sheen = style.trimColor_sheen.w * (1.0 - stainAmt * 0.7);
  let grazing = pow(clamp(1.0 - NdotV, 0.0, 1.0), 3.0);
  let specPow = mix(14.0, 42.0, 1.0 - style.tunicColor_rough.w);
  let spec = pow(max(dot(N, H), 0.0), specPow) * sheen * 0.42 * shadow;
  let backSSS = pow(clamp(dot(V, normalize(-L + N * 0.35)), 0.0, 1.0), 2.5) * 0.24 * (1.0 - stainAmt * 0.6);

  let wrapDiff = clamp((dot(N, L) + 0.28) / 1.28, 0.0, 1.0);
  let hemi = mix(scene.ambientColor_pad.rgb * 0.55, scene.ambientColor_pad.rgb * 1.2 + vec3<f32>(0.10, 0.09, 0.08), N.y * 0.5 + 0.5);

  var col = baseCol * (scene.sunColor_pad.rgb * wrapDiff * (0.35 + 0.65 * shadow) + hemi);
  col += (baseCol * 0.65 + vec3<f32>(0.35)) * grazing * sheen * 0.42;
  col += baseCol * scene.sunColor_pad.rgb * backSSS;
  col += scene.sunColor_pad.rgb * spec;

  return vec4<f32>(col, 1.0);
}
`;

/** GPU smooth vertex normals pass from TinyNeDO's `normals.wgsl` (zero CPU readback). */
class GpuClothNormals {
  constructor(device, numVerts, numFaces, posBuf, facesBuf) {
    this.device = device;
    this.numVerts = numVerts;
    this.numFaces = numFaces;
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const U = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.uniformBuf = device.createBuffer({ size: 16, usage: U });
    device.queue.writeBuffer(this.uniformBuf, 0, new Uint32Array([numVerts, numFaces, 0, 0]));
    this.accBuf = device.createBuffer({ size: Math.max(16, numVerts * 16), usage: S });
    this.normalBuf = device.createBuffer({ size: Math.max(16, numVerts * 16), usage: S });

    const mod = device.createShaderModule({ label: 'tiny_nedo_normals', code: EMBEDDED_SHADERS.normals });
    const cp = (entryPoint) => device.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint } });
    this.pClear = cp('clear_normals');
    this.pAccum = cp('accum_normals');
    this.pFinal = cp('finalize_normals');

    const bg = (pipe, pairs) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: pairs.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
      });
    this.bgClear = bg(this.pClear, [[0, this.uniformBuf], [3, this.accBuf]]);
    this.bgAccum = bg(this.pAccum, [[0, this.uniformBuf], [1, posBuf], [2, facesBuf], [3, this.accBuf]]);
    this.bgFinal = bg(this.pFinal, [[0, this.uniformBuf], [3, this.accBuf], [4, this.normalBuf]]);
  }

  encode(encoder) {
    const pass = encoder.beginComputePass({ label: 'nedo_normals' });
    const wgV = Math.ceil(this.numVerts / 64);
    const wgF = Math.ceil(Math.max(this.numFaces, 1) / 64);
    pass.setPipeline(this.pClear); pass.setBindGroup(0, this.bgClear); pass.dispatchWorkgroups(wgV);
    pass.setPipeline(this.pAccum); pass.setBindGroup(0, this.bgAccum); pass.dispatchWorkgroups(wgF);
    pass.setPipeline(this.pFinal); pass.setBindGroup(0, this.bgFinal); pass.dispatchWorkgroups(wgV);
    pass.end();
  }

  dispose() {
    this.uniformBuf.destroy();
    this.accBuf.destroy();
    this.normalBuf.destroy();
  }
}

/**
 * Generates a sleek, tailored single-layer martial Haori Tunic + billowing Waist Sash (~138 verts)
 * centered at a fighter's world pose so TinyNeDO starts intersection-free and hugs the sculpted clay torso.
 */
function buildSingleLayerTunicAndSashMesh(centerPos, facing, style) {
  const positions = [];
  const indices = [];
  const uvPanel = [];
  const pinMeta = []; // { vi, kind: 'collar'|'sleeveL'|'sleeveR'|'waist', localOff: [x,y,z] }

  const cx = centerPos[0], cy = centerPos[1], cz = centerPos[2];
  const f = facing >= 0 ? 1 : -1;

  // --- PANEL 0: Tailored open-front Martial Haori Tunic (9 cols x 10 rows = 90 verts) ---
  const tCols = 9;
  const tRows = 10;
  const topY = cy + 1.38;
  const hemLen = style.hemLen || 0.62;
  const flare = style.flare || 0.14;
  const tunicStart = 0;

  for (let r = 0; r < tRows; r++) {
    const v = r / (tRows - 1);
    const y = topY - v * hemLen;
    const radX = 0.20 + v * flare * 0.85;
    const radZ = 0.21 + v * flare;
    for (let c = 0; c < tCols; c++) {
      const u = c / (tCols - 1);
      // Open front chest slit (~60 deg .. 300 deg) leaving punches & chest unobstructed
      const ang = (0.34 + u * 1.32) * Math.PI;
      const lx = Math.cos(ang) * radX * f;
      const lz = Math.sin(ang) * radZ;
      const vi = positions.length / 3;
      positions.push(cx + lx, y, cz + lz);

      const isEdge = r === tRows - 1 || c === 0 || c === tCols - 1 || r === 0;
      uvPanel.push(u, v, 0.0, isEdge ? 1.0 : 0.0);

      if (r === 0) {
        const isLeftShoulder = lz < -0.13;
        const isRightShoulder = lz > 0.13;
        pinMeta.push({
          vi,
          kind: isLeftShoulder ? 'sleeveL' : isRightShoulder ? 'sleeveR' : 'collar',
          localOff: [lx * f, 0.07, lz],
        });
      }
    }
  }
  for (let r = 0; r < tRows - 1; r++) {
    for (let c = 0; c < tCols - 1; c++) {
      const a = tunicStart + r * tCols + c;
      const b = a + 1;
      const d = a + tCols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  // --- PANEL 1: Dramatic Billowing Martial Waist Sash / Obi Tail (4 cols x 12 rows = 48 verts) ---
  const sCols = 4;
  const sRows = 12;
  const sashStart = positions.length / 3;
  const waistY = cy + 0.92;

  for (let r = 0; r < sRows; r++) {
    const v = r / (sRows - 1);
    const halfW = 0.085 + v * 0.045;
    for (let c = 0; c < sCols; c++) {
      const u = c / (sCols - 1);
      const across = (u - 0.5) * 2.0; // -1..+1 across ribbon breadth
      // Ribbon faces the side camera (broad vertical Y-tilt + gentle Z twist) so every wave & silk sheen pops!
      const lx = (-0.24 - v * 0.68) * f;
      const ly = waistY - v * 0.28 + across * halfW * 0.88;
      const lz = 0.08 + across * halfW * 0.45 + Math.sin(v * Math.PI) * 0.06;
      const vi = positions.length / 3;
      positions.push(cx + lx, ly, cz + lz);
      uvPanel.push(u, v, 1.0, (r === sRows - 1 || c === 0 || c === sCols - 1) ? 1.0 : 0.0);

      if (r === 0) {
        pinMeta.push({
          vi,
          kind: 'waist',
          localOff: [-0.22, 0.04 + across * halfW * 0.85, 0.06 + across * halfW * 0.42],
        });
      }
    }
  }
  for (let r = 0; r < sRows - 1; r++) {
    for (let c = 0; c < sCols - 1; c++) {
      const a = sashStart + r * sCols + c;
      const b = a + 1;
      const d = a + sCols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const numVerts = positions.length / 3;
  const pinMask = new Uint8Array(numVerts);
  for (const pm of pinMeta) pinMask[pm.vi] = 1;

  const meshData = buildClothFromIndexedMesh(new Float32Array(positions), new Uint32Array(indices), {
    density: 0.25,
    kb: 1.5e-4,
    layerId: 0,
    pinMask,
    clusterSize: 12,
  });

  return {
    meshData,
    rawPositions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    uvPanel: new Float32Array(uvPanel),
    pinMeta,
    numVerts,
    numFaces: indices.length / 3,
  };
}

export function createNedoWardrobeSystem(gpu, arenaRenderer) {
  const { device, hasF16, hasSubgroups } = gpu;
  const weightBytes = decodeEmbeddedV3Weights(!hasF16);
  const nedoShader = hasSubgroups
    ? EMBEDDED_SHADERS.nedoF16Subgroups
    : hasF16
      ? EMBEDDED_SHADERS.nedoF16
      : EMBEDDED_SHADERS.nedoF32;

  const shaderPack = {
    physics: EMBEDDED_SHADERS.physics,
    tet: EMBEDDED_SHADERS.tet,
    nedo: nedoShader,
    superV3: EMBEDDED_SHADERS.superV3,
    dat: EMBEDDED_SHADERS.dat,
  };

  const advectMod = device.createShaderModule({ label: 'nedo_advect_wgsl', code: ADVECT_CLOTH_WGSL });
  const advectPipe = device.createComputePipeline({
    label: 'nedo_advect_pipe',
    layout: 'auto',
    compute: { module: advectMod, entryPoint: 'advect_cloth' },
  });

  const renderMod = device.createShaderModule({ label: 'nedo_cloth_render', code: CLOTH_RENDER_WGSL });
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
  const clothBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const shadowPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowSceneBgl, clothBgl] });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [sceneBgl, clothBgl] });

  const shadowSceneBg = device.createBindGroup({
    layout: shadowSceneBgl,
    entries: [{ binding: 0, resource: { buffer: arenaRenderer.getSceneUniformBuffer() } }],
  });

  const shadowPipe = device.createRenderPipeline({
    label: 'nedo_cloth_shadow_pipe',
    layout: shadowPipeLayout,
    vertex: { module: renderMod, entryPoint: 'vs_cloth_shadow' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.5 },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });

  const renderPipe = device.createRenderPipeline({
    label: 'nedo_cloth_render_pipe',
    layout: pipeLayout,
    vertex: { module: renderMod, entryPoint: 'vs_cloth' },
    fragment: {
      module: renderMod,
      entryPoint: 'fs_cloth',
      targets: [{ format: 'rgba16float' }],
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });

  let cachedShadowView = null;
  let sceneBg = null;
  function ensureSceneBg() {
    if (cachedShadowView !== gpu.targets.shadowDepthView) {
      cachedShadowView = gpu.targets.shadowDepthView;
      sceneBg = device.createBindGroup({
        layout: sceneBgl,
        entries: [
          { binding: 0, resource: { buffer: arenaRenderer.getSceneUniformBuffer() } },
          { binding: 1, resource: cachedShadowView },
          { binding: 2, resource: arenaRenderer.getShadowSampler() },
        ],
      });
    }
  }

  let globalWeave = 'silk';
  const garments = [null, null];

  function createGarmentForSlot(slot, archetypeId, startPos, facing) {
    garments[slot]?.dispose?.();
    const style = WARDROBE_STYLES[archetypeId] || WARDROBE_STYLES.kaze;
    const built = buildSingleLayerTunicAndSashMesh(startPos, facing, style);

    const solver = new TinyNedoWebGPUSolver(device, built.meshData, weightBytes, shaderPack, {
      hasF16,
      hasSubgroups,
      pairsPerElement: 8,
    });
    const normals = new GpuClothNormals(device, built.numVerts, built.numFaces, solver.posCurrBuf, solver.facesBuf);

    const indexBuf = device.createBuffer({
      size: built.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(indexBuf, 0, built.indices);

    const uvBuf = device.createBuffer({
      size: built.uvPanel.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uvBuf, 0, built.uvPanel);

    const stainCpu = new Float32Array(built.numVerts * 4);
    const stainBuf = device.createBuffer({
      size: stainCpu.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(stainBuf, 0, stainCpu);

    const styleBuf = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const advectUniformBuf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const advectBg = device.createBindGroup({
      layout: advectPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: advectUniformBuf } },
        { binding: 1, resource: { buffer: solver.posCurrBuf } },
        { binding: 2, resource: { buffer: solver.velCurrBuf } },
        { binding: 3, resource: { buffer: solver.inertialBuf } },
        { binding: 4, resource: { buffer: solver.candidateBuf } },
        { binding: 5, resource: { buffer: solver.pinTargetsBuf } },
      ],
    });

    const clothBg = device.createBindGroup({
      layout: clothBgl,
      entries: [
        { binding: 0, resource: { buffer: styleBuf } },
        { binding: 1, resource: { buffer: solver.posCurrBuf } },
        { binding: 2, resource: { buffer: normals.normalBuf } },
        { binding: 3, resource: { buffer: uvBuf } },
        { binding: 4, resource: { buffer: stainBuf } },
      ],
    });

    const pinTargets = new Float32Array(built.numVerts * 4);
    const resetPosBuf = new Float32Array(built.meshData.positions);
    const resetVelBuf = new Float32Array(built.numVerts * 4);
    for (let i = 0; i < built.numVerts; i++) {
      resetVelBuf[i * 4 + 3] = built.meshData.pinned[i];
    }

    const entry = {
      slot,
      archetypeId,
      style,
      built,
      solver,
      normals,
      indexBuf,
      uvBuf,
      stainCpu,
      stainBuf,
      styleBuf,
      advectUniformBuf,
      advectBg,
      clothBg,
      pinTargets,
      resetPosBuf,
      resetVelBuf,
      prevCapsules: null,
      lastRootPos: [startPos[0], startPos[1] + 0.86, startPos[2]],
      lastFacing: facing >= 0 ? 1 : -1,
      stainDirty: false,
      dispose() {
        normals.dispose();
        indexBuf.destroy();
        uvBuf.destroy();
        stainBuf.destroy();
        styleBuf.destroy();
        advectUniformBuf.destroy();
      },
    };
    garments[slot] = entry;
    return entry;
  }

  function resetGarmentPose(slot, archetypeId, startPos, facing) {
    const cur = garments[slot];
    const dir = facing >= 0 ? 1 : -1;
    if (!cur || cur.archetypeId !== archetypeId || cur.lastFacing !== dir) {
      createGarmentForSlot(slot, archetypeId, startPos, dir);
      return;
    }
    const rebuilt = buildSingleLayerTunicAndSashMesh(startPos, dir, cur.style);
    device.queue.writeBuffer(cur.solver.posCurrBuf, 0, rebuilt.meshData.positions);
    device.queue.writeBuffer(cur.solver.inertialBuf, 0, rebuilt.meshData.positions);
    device.queue.writeBuffer(cur.solver.candidateBuf, 0, rebuilt.meshData.positions);
    device.queue.writeBuffer(cur.solver.velCurrBuf, 0, cur.resetVelBuf);
    cur.stainCpu.fill(0);
    device.queue.writeBuffer(cur.stainBuf, 0, cur.stainCpu);
    cur.prevCapsules = null;
    cur.lastRootPos = [startPos[0], startPos[1] + 0.86, startPos[2]];
    cur.lastFacing = dir;
  }

  function addClaySplatterStain(slot, clayRgb, strength = 0.65) {
    const g = garments[slot];
    if (!g) return;
    const N = g.built.numVerts;
    const centerIdx = Math.floor(Math.random() * N);
    for (let i = 0; i < N; i++) {
      const dist = Math.abs(i - centerIdx);
      if (dist < 14 || Math.random() < 0.14) {
        const w = Math.max(0.15, 1.0 - dist / 15.0) * strength;
        const off = i * 4;
        const prev = g.stainCpu[off + 3];
        const next = Math.min(0.88, prev + w * 0.55);
        g.stainCpu[off + 0] = clayRgb[0];
        g.stainCpu[off + 1] = clayRgb[1];
        g.stainCpu[off + 2] = clayRgb[2];
        g.stainCpu[off + 3] = next;
      }
    }
    g.stainDirty = true;
  }

  function setWeave(weaveId) {
    if (FABRIC_WEAVES[weaveId]) globalWeave = weaveId;
  }

  function buildCapsulesFromFighter(fighterState, prevCaps) {
    const j = fighterState.joints;
    const limbs = fighterState.limbs;
    if (!j || !j.chest) return [];

    // Always include intact core/head/butt; OMIT severed arms/legs so TinyNeDO lets empty sleeves & hems collapse limp!
    const raw = [];
    raw.push({ a: j.pelvis, b: j.chest, radius: 0.17 });
    if (limbs.head.intact) raw.push({ a: j.neck, b: j.head, radius: 0.14 });
    raw.push({
      a: [j.pelvis[0] - fighterState.facing * 0.08, j.pelvis[1] - 0.04, j.pelvis[2]],
      b: j.pelvis,
      radius: 0.16 * (limbs.butt.morphScale || 1) * 0.72,
    });

    if (limbs.lArm.intact) {
      raw.push({ a: j.shoulderL, b: j.elbowL, radius: 0.085 });
      raw.push({ a: j.elbowL, b: j.handL, radius: 0.085 });
    }
    if (limbs.rArm.intact) {
      raw.push({ a: j.shoulderR, b: j.elbowR, radius: 0.085 });
      raw.push({ a: j.elbowR, b: j.handR, radius: 0.085 });
    }
    if (limbs.lLeg.intact) {
      raw.push({ a: j.hipL, b: j.kneeL, radius: 0.095 });
      raw.push({ a: j.kneeL, b: j.footL, radius: 0.085 });
    }
    if (limbs.rLeg.intact) {
      raw.push({ a: j.hipR, b: j.kneeR, radius: 0.095 });
      raw.push({ a: j.kneeR, b: j.footR, radius: 0.085 });
    }

    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      let vx = 0, vy = 0, vz = 0;
      if (prevCaps && prevCaps[i]) {
        const pmx = (prevCaps[i].a[0] + prevCaps[i].b[0]) * 0.5;
        const pmy = (prevCaps[i].a[1] + prevCaps[i].b[1]) * 0.5;
        const pmz = (prevCaps[i].a[2] + prevCaps[i].b[2]) * 0.5;
        const cmx = (c.a[0] + c.b[0]) * 0.5;
        const cmy = (c.a[1] + c.b[1]) * 0.5;
        const cmz = (c.a[2] + c.b[2]) * 0.5;
        vx = Math.max(-7, Math.min(7, (cmx - pmx) * 60));
        vy = Math.max(-7, Math.min(7, (cmy - pmy) * 60));
        vz = Math.max(-7, Math.min(7, (cmz - pmz) * 60));
      }
      out.push({
        a: [c.a[0], c.a[1], c.a[2]],
        b: [c.b[0], c.b[1], c.b[2]],
        radius: c.radius,
        vel: [vx, vy, vz],
      });
    }
    return out;
  }

  const advectBufData = new ArrayBuffer(32);
  const advectF32 = new Float32Array(advectBufData);
  const advectU32 = new Uint32Array(advectBufData);
  const styleData = new Float32Array(16);

  function stepAndPrepare(encoder, fighters, windVec, dt, time, efficiencyMode = false) {
    ensureSceneBg();
    const weave = FABRIC_WEAVES[globalWeave] || FABRIC_WEAVES.silk;
    const safeDt = Math.min(Math.max(dt, 0.004), 0.022);
    const iters = efficiencyMode ? 3 : gpu.isFallback ? 4 : 6;
    const substeps = efficiencyMode || gpu.isFallback ? 1 : 2;
    const enableEE = !efficiencyMode && !gpu.isFallback;

    for (let slot = 0; slot < 2; slot++) {
      const f = fighters[slot];
      if (!f || !f.joints?.chest) continue;
      const fac = f.facing >= 0 ? 1 : -1;
      let g = garments[slot];
      if (!g || g.archetypeId !== f.archetypeId || g.lastFacing !== fac) {
        g = createGarmentForSlot(slot, f.archetypeId, f.pos, fac);
      }

      const chest = f.joints.chest;
      const pelvis = f.joints.pelvis;
      const shL = f.joints.shoulderL;
      const shR = f.joints.shoulderR;

      // Exact frame-to-frame root displacement for zero-lag rigid-frame advection
      const dx = pelvis[0] - g.lastRootPos[0];
      const dy = pelvis[1] - g.lastRootPos[1];
      const dz = pelvis[2] - g.lastRootPos[2];
      g.lastRootPos[0] = pelvis[0];
      g.lastRootPos[1] = pelvis[1];
      g.lastRootPos[2] = pelvis[2];

      // Update kinematic moving bone pins (`setPinTargets`)
      const pins = g.pinTargets;
      pins.fill(0);

      for (const pm of g.built.pinMeta) {
        const off = pm.vi * 4;
        if (pm.kind === 'collar') {
          pins[off + 0] = chest[0] + pm.localOff[0] * fac;
          pins[off + 1] = chest[1] + pm.localOff[1];
          pins[off + 2] = chest[2] + pm.localOff[2];
          pins[off + 3] = 1.0;
        } else if (pm.kind === 'sleeveL') {
          // Severed Left Arm -> shoulder pin droops down & inward over the clay stump!
          const droop = f.limbs.lArm.intact ? 0.02 : -0.14;
          const tuck = f.limbs.lArm.intact ? -0.02 : 0.06;
          pins[off + 0] = shL[0] + pm.localOff[0] * fac * 0.45;
          pins[off + 1] = shL[1] + droop;
          pins[off + 2] = shL[2] + tuck;
          pins[off + 3] = 1.0;
        } else if (pm.kind === 'sleeveR') {
          const droop = f.limbs.rArm.intact ? 0.02 : -0.14;
          const tuck = f.limbs.rArm.intact ? 0.02 : -0.06;
          pins[off + 0] = shR[0] + pm.localOff[0] * fac * 0.45;
          pins[off + 1] = shR[1] + droop;
          pins[off + 2] = shR[2] + tuck;
          pins[off + 3] = 1.0;
        } else if (pm.kind === 'waist') {
          pins[off + 0] = pelvis[0] + pm.localOff[0] * fac;
          pins[off + 1] = pelvis[1] + pm.localOff[1];
          pins[off + 2] = pelvis[2] + pm.localOff[2];
          pins[off + 3] = 1.0;
        }
      }
      g.solver.setPinTargets(pins);

      // Run rigid-frame advection + pin snap so cloth tracks fast dashes/teleports without Planar-DAT clamping lag
      advectF32[0] = dx;
      advectF32[1] = dy;
      advectF32[2] = dz;
      advectF32[3] = safeDt;
      advectU32[4] = g.built.numVerts;
      advectU32[5] = 1;
      advectU32[6] = 0;
      advectU32[7] = 0;
      device.queue.writeBuffer(g.advectUniformBuf, 0, advectBufData);

      const advPass = encoder.beginComputePass({ label: 'nedo_advect' });
      advPass.setPipeline(advectPipe);
      advPass.setBindGroup(0, g.advectBg);
      advPass.dispatchWorkgroups(Math.ceil(g.built.numVerts / 64));
      advPass.end();

      const capsules = buildCapsulesFromFighter(f, g.prevCapsules);
      g.prevCapsules = capsules;

      if (g.stainDirty) {
        device.queue.writeBuffer(g.stainBuf, 0, g.stainCpu);
        g.stainDirty = false;
      }

      const st = g.style;
      styleData[0] = st.tunicColor[0]; styleData[1] = st.tunicColor[1]; styleData[2] = st.tunicColor[2]; styleData[3] = weave.roughness;
      styleData[4] = st.trimColor[0]; styleData[5] = st.trimColor[1]; styleData[6] = st.trimColor[2]; styleData[7] = weave.sheen;
      styleData[8] = st.sashColor[0]; styleData[9] = st.sashColor[1]; styleData[10] = st.sashColor[2]; styleData[11] = weave.warpScale;
      styleData[12] = time; styleData[13] = weave.warpScale * 0.9; styleData[14] = 0; styleData[15] = 0;
      device.queue.writeBuffer(g.styleBuf, 0, styleData);

      // Run REAL TinyNeDO v3 3-level V-cycle neural cloth solver + GPU smooth normals!
      g.solver.encodeStep(encoder, {
        substeps,
        iterations: iters,
        dt: safeDt,
        gravity: 9.81,
        damping: weave.damping,
        mu: weave.mu,
        ka: weave.ka,
        warpScale: weave.warpScale,
        weftScale: weave.weftScale,
        wind: windVec || [1.8, 0.2, -0.5],
        windDrag: weave.windDrag,
        windLift: weave.windLift,
        floorY: 0.03,
        contactRadius: 0.015,
        queryRadius: 0.14,
        enableEE,
        usePinTargets: true,
        capsules,
      });
      g.normals.encode(encoder);
    }
  }

  function encodeShadowPass(pass) {
    pass.setPipeline(shadowPipe);
    pass.setBindGroup(0, shadowSceneBg);
    for (const g of garments) {
      if (!g) continue;
      pass.setBindGroup(1, g.clothBg);
      pass.setIndexBuffer(g.indexBuf, 'uint32');
      pass.drawIndexed(g.built.indices.length);
    }
  }

  function encodeScenePass(pass) {
    ensureSceneBg();
    pass.setPipeline(renderPipe);
    pass.setBindGroup(0, sceneBg);
    for (const g of garments) {
      if (!g) continue;
      pass.setBindGroup(1, g.clothBg);
      pass.setIndexBuffer(g.indexBuf, 'uint32');
      pass.drawIndexed(g.built.indices.length);
    }
  }

  return {
    resetGarmentPose,
    addClaySplatterStain,
    setWeave,
    getWeave() { return globalWeave; },
    stepAndPrepare,
    encodeShadowPass,
    encodeScenePass,
    getStats() {
      let verts = 0, faces = 0, isV3 = false;
      for (const g of garments) {
        if (g) {
          verts += g.built.numVerts;
          faces += g.built.numFaces;
          isV3 = isV3 || g.solver.isV3;
        }
      }
      return { active: garments.some(Boolean), isV3, totalClothVerts: verts, totalClothFaces: faces, weave: globalWeave };
    },
    dispose() {
      for (const g of garments) g?.dispose?.();
    },
  };
}
