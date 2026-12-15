// KURO: CLAYSTORM — JoltPhysics-inspired Rigid-Body Debris & Severed Limb Engine
// Instanced meshoptimizer + FastNoiseLite rubble & limb capsules with shadow casting & clay absorb physics.

import FastNoiseLite, { NoiseType, CellularDistanceFunction, CellularReturnType } from '../../vendor/FastNoiseLite/FastNoiseLite.js';
import { optimizeGeometry } from '../../vendor/meshoptimizer/meshopt.js';

const DEBRIS_WGSL = /* wgsl */ `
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

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) instPosScale: vec4<f32>, // xyz=worldPos, w=uniformScale
  @location(4) instRot: vec4<f32>,      // xyz=eulerRot, w=fade01
  @location(5) instCol: vec4<f32>,      // rgb=clayAlbedo, w=wetness
  @location(6) instStretch: vec4<f32>,  // xyz=nonUniformScale, w=debrisType
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) color_wet: vec4<f32>,
  @location(3) fade: f32,
};

fn rotateEuler(v: vec3<f32>, r: vec3<f32>) -> vec3<f32> {
  let cx = cos(r.x); let sx = sin(r.x);
  let cy = cos(r.y); let sy = sin(r.y);
  let cz = cos(r.z); let sz = sin(r.z);
  var p = vec3<f32>(v.x, v.y * cx - v.z * sx, v.y * sx + v.z * cx);
  p = vec3<f32>(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
  p = vec3<f32>(p.x * cz - p.y * sz, p.x * sz + p.y * cz, p.z);
  return p;
}

@vertex
fn vs_shadow(in: VSIn) -> @builtin(position) vec4<f32> {
  let localP = in.pos * in.instStretch.xyz * in.instPosScale.w * in.instRot.w;
  let worldP = rotateEuler(localP, in.instRot.xyz) + in.instPosScale.xyz;
  return scene.lightViewProj * vec4<f32>(worldP, 1.0);
}

@vertex
fn vs_debris(in: VSIn) -> VSOut {
  var out: VSOut;
  let localP = in.pos * in.instStretch.xyz * in.instPosScale.w * in.instRot.w;
  let worldP = rotateEuler(localP, in.instRot.xyz) + in.instPosScale.xyz;
  let worldN = normalize(rotateEuler(in.norm / max(in.instStretch.xyz, vec3<f32>(0.2)), in.instRot.xyz));
  out.clipPos = scene.viewProj * vec4<f32>(worldP, 1.0);
  out.worldPos = worldP;
  out.worldNorm = worldN;
  out.color_wet = in.instCol;
  out.fade = in.instRot.w;
  return out;
}

fn hash3(p: vec3<f32>) -> f32 {
  let q = fract(p * 0.3183099 + vec3<f32>(0.11, 0.17, 0.23));
  return fract(dot(q, vec3<f32>(17.3, 31.7, 43.1)));
}

fn sampleShadow(worldPos: vec3<f32>, N: vec3<f32>) -> f32 {
  let lp = scene.lightViewProj * vec4<f32>(worldPos + N * 0.03, 1.0);
  let ndc = lp.xyz / max(lp.w, 1e-4);
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let d = ndc.z;
  let inB = uv.x > 0.01 && uv.x < 0.99 && uv.y > 0.01 && uv.y < 0.99 && d > 0.0 && d < 1.0;
  let s = textureSampleCompareLevel(shadowMap, shadowSamp, clamp(uv, vec2<f32>(0.01), vec2<f32>(0.99)), clamp(d - 0.0022, 0.0, 1.0));
  return select(1.0, s, inB);
}

@fragment
fn fs_debris(in: VSOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNorm);
  let V = normalize(scene.eyePos_time.xyz - in.worldPos);
  let L = normalize(scene.sunDir_pad.xyz);
  let H = normalize(L + V);

  let speck = hash3(floor(in.worldPos * 28.0));
  let albedo = in.color_wet.rgb * (0.86 + speck * 0.26);
  let rough = clamp(0.62 - in.color_wet.w * 0.32, 0.18, 0.85);
  let shadow = sampleShadow(in.worldPos, N);

  let NdotL = max(dot(N, L), 0.0);
  let NdotH = max(dot(N, H), 0.0);
  let NdotV = max(dot(N, V), 0.001);
  let F = 0.045 + 0.955 * pow(1.0 - NdotV, 5.0);
  let a2 = rough * rough * rough * rough;
  let den = NdotH * NdotH * (a2 - 1.0) + 1.0;
  let spec = (a2 / (3.14159 * den * den + 1e-4)) * F * 0.22;
  let diff = albedo / 3.14159;

  var col = (diff + spec) * scene.sunColor_pad.rgb * NdotL * shadow;
  let hemi = mix(vec3<f32>(0.24, 0.14, 0.09), scene.ambientColor_pad.rgb * 1.15, N.y * 0.5 + 0.5);
  col += albedo * hemi;
  // Subtle kiln-glow rim on freshly severed wet clay chunks
  let rim = pow(clamp(1.0 - NdotV, 0.0, 1.0), 3.0);
  col += vec3<f32>(0.9, 0.32, 0.08) * rim * in.color_wet.w * 0.35;

  return vec4<f32>(col, 1.0);
}
`;

function buildCapsuleMesh(radius = 0.075, halfLen = 0.20, segs = 12) {
  const rings = [-1.0, -0.78, -0.45, 0.0, 0.45, 0.78, 1.0];
  const positions = [];
  const normals = [];
  const indices = [];

  for (let ri = 0; ri < rings.length; ri++) {
    const t = rings[ri];
    let r;
    let y;
    if (Math.abs(t) <= 0.45) {
      r = radius;
      y = (t / 0.45) * halfLen;
    } else {
      const capT = (Math.abs(t) - 0.45) / 0.55;
      const ang = capT * (Math.PI * 0.5);
      r = Math.max(0.004, Math.cos(ang) * radius);
      y = Math.sign(t) * (halfLen + Math.sin(ang) * radius);
    }
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      positions.push([nx * r, y, nz * r]);
      const ny = Math.abs(t) <= 0.45 ? 0 : Math.sign(t) * Math.sin(((Math.abs(t) - 0.45) / 0.55) * Math.PI * 0.5);
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals.push([nx / nl, ny / nl, nz / nl]);
    }
  }

  const topPole = positions.length;
  positions.push([0, halfLen + radius, 0]);
  normals.push([0, 1, 0]);
  const botPole = positions.length;
  positions.push([0, -(halfLen + radius), 0]);
  normals.push([0, -1, 0]);

  for (let ri = 0; ri < rings.length - 1; ri++) {
    const b0 = ri * segs;
    const b1 = (ri + 1) * segs;
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      indices.push(b0 + i, b1 + i, b0 + ni, b0 + ni, b1 + i, b1 + ni);
    }
  }
  const lastRing = (rings.length - 1) * segs;
  for (let i = 0; i < segs; i++) {
    const ni = (i + 1) % segs;
    indices.push(lastRing + i, topPole, lastRing + ni);
    indices.push(botPole, i, ni);
  }

  const verts = new Float32Array(positions.length * 8);
  for (let i = 0; i < positions.length; i++) {
    verts[i * 8 + 0] = positions[i][0];
    verts[i * 8 + 1] = positions[i][1];
    verts[i * 8 + 2] = positions[i][2];
    verts[i * 8 + 3] = normals[i][0];
    verts[i * 8 + 4] = normals[i][1];
    verts[i * 8 + 5] = normals[i][2];
    verts[i * 8 + 6] = 0;
    verts[i * 8 + 7] = 0;
  }
  return optimizeGeometry({ vertices: verts, indices: new Uint16Array(indices) }, 8);
}

function buildVoronoiRubbleMesh(radius = 0.085) {
  const fnl = new FastNoiseLite(4099);
  fnl.SetNoiseType(NoiseType.Cellular);
  fnl.SetCellularDistanceFunction(CellularDistanceFunction.EuclideanSq);
  fnl.SetCellularReturnType(CellularReturnType.Distance2Sub);
  fnl.SetFrequency(2.4);

  // Sculpted subdivided octahedron displaced by FastNoiseLite Voronoi fractures
  const basePts = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  const baseTris = [
    [0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0],
    [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5],
  ];

  const posMap = new Map();
  const positions = [];
  const getMid = (a, b) => {
    const k = a < b ? `${a}_${b}` : `${b}_${a}`;
    if (posMap.has(k)) return posMap.get(k);
    const pa = positions[a];
    const pb = positions[b];
    const mx = pa[0] + pb[0];
    const my = pa[1] + pb[1];
    const mz = pa[2] + pb[2];
    const l = Math.hypot(mx, my, mz) || 1;
    const idx = positions.length;
    positions.push([mx / l, my / l, mz / l]);
    posMap.set(k, idx);
    return idx;
  };

  for (const p of basePts) positions.push([...p]);
  let tris = baseTris;
  for (let sub = 0; sub < 2; sub++) {
    const next = [];
    for (const [a, b, c] of tris) {
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    tris = next;
  }

  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    const cell = fnl.GetNoise(p[0] * 1.6, p[1] * 1.6, p[2] * 1.6);
    const scale = radius * (0.76 + 0.42 * (cell + 0.5));
    positions[i] = [p[0] * scale, p[1] * scale * 0.86, p[2] * scale];
  }

  const indices = new Uint16Array(tris.length * 3);
  const norms = Array.from({ length: positions.length }, () => [0, 0, 0]);
  for (let t = 0; t < tris.length; t++) {
    const [i0, i1, i2] = tris[t];
    indices[t * 3] = i0;
    indices[t * 3 + 1] = i1;
    indices[t * 3 + 2] = i2;
    const a = positions[i0], b = positions[i1], c = positions[i2];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    norms[i0][0] += nx; norms[i0][1] += ny; norms[i0][2] += nz;
    norms[i1][0] += nx; norms[i1][1] += ny; norms[i1][2] += nz;
    norms[i2][0] += nx; norms[i2][1] += ny; norms[i2][2] += nz;
  }

  const verts = new Float32Array(positions.length * 8);
  for (let i = 0; i < positions.length; i++) {
    const nl = Math.hypot(norms[i][0], norms[i][1], norms[i][2]) || 1;
    verts[i * 8 + 0] = positions[i][0];
    verts[i * 8 + 1] = positions[i][1];
    verts[i * 8 + 2] = positions[i][2];
    verts[i * 8 + 3] = norms[i][0] / nl;
    verts[i * 8 + 4] = norms[i][1] / nl;
    verts[i * 8 + 5] = norms[i][2] / nl;
    verts[i * 8 + 6] = 0;
    verts[i * 8 + 7] = 0;
  }
  return optimizeGeometry({ vertices: verts, indices }, 8);
}

const MAX_BODIES = 48;
const INST_FLOATS = 16; // 4 vec4s per instance (64 bytes)

export function createJoltDebrisEngine(gpu, arenaRenderer) {
  const { device } = gpu;
  const shader = device.createShaderModule({
    label: 'jolt-debris-wgsl',
    code: DEBRIS_WGSL,
  });

  const capsuleGeo = buildCapsuleMesh(0.072, 0.18, 12);
  const rubbleGeo = buildVoronoiRubbleMesh(0.088);

  const upload = (geo) => {
    const vbo = device.createBuffer({
      size: geo.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vbo, 0, geo.vertices);
    const padLen = geo.indices.length % 2 === 0 ? geo.indices.length : geo.indices.length + 1;
    const padIdx = new Uint16Array(padLen);
    padIdx.set(geo.indices);
    const ibo = device.createBuffer({
      size: padIdx.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(ibo, 0, padIdx);
    return { vbo, ibo, count: geo.indices.length, tris: geo.triangleCount };
  };

  const capsuleMesh = upload(capsuleGeo);
  const rubbleMesh = upload(rubbleGeo);

  const vertexBuffersLayout = [
    {
      arrayStride: 32,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ],
    },
    {
      arrayStride: INST_FLOATS * 4,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 3, offset: 0, format: 'float32x4' },
        { shaderLocation: 4, offset: 16, format: 'float32x4' },
        { shaderLocation: 5, offset: 32, format: 'float32x4' },
        { shaderLocation: 6, offset: 48, format: 'float32x4' },
      ],
    },
  ];

  const sceneBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
    ],
  });

  const shadowBgl = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    ],
  });

  const shadowPipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [shadowBgl] }),
    vertex: { module: shader, entryPoint: 'vs_shadow', buffers: vertexBuffersLayout },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const scenePipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [sceneBgl] }),
    vertex: { module: shader, entryPoint: 'vs_debris', buffers: vertexBuffersLayout },
    fragment: { module: shader, entryPoint: 'fs_debris', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list', cullMode: 'back' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
  });

  const shadowBg = device.createBindGroup({
    layout: shadowBgl,
    entries: [{ binding: 0, resource: { buffer: arenaRenderer.getSceneUniformBuffer() } }],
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

  const capsuleInstBuf = device.createBuffer({
    size: MAX_BODIES * INST_FLOATS * 4,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const rubbleInstBuf = device.createBuffer({
    size: MAX_BODIES * INST_FLOATS * 4,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  const capsuleInstData = new Float32Array(MAX_BODIES * INST_FLOATS);
  const rubbleInstData = new Float32Array(MAX_BODIES * INST_FLOATS);

  const bodies = [];
  let activeEfficiency = false;
  let capsuleCount = 0;
  let rubbleCount = 0;
  let impactsCount = 0;

  function maxCap() {
    return activeEfficiency ? 16 : MAX_BODIES;
  }

  function addBody(body) {
    const cap = maxCap();
    if (bodies.length >= cap) {
      // Prefer evicting oldest small rubble before intact severed limbs
      const rubbleIdx = bodies.findIndex((b) => b.kind === 'rubble');
      bodies.splice(rubbleIdx >= 0 ? rubbleIdx : 0, 1);
    }
    bodies.push(body);
  }

  function spawnSeveredLimb({
    pos = [0, 1.0, 0],
    dirX = 1,
    color = [0.76, 0.28, 0.19],
    limb = 'arm',
    ownerSlot = 0,
  } = {}) {
    const isHead = limb === 'head';
    const isLeg = limb === 'legL' || limb === 'legR';
    addBody({
      kind: 'limb',
      pos: [pos[0], Math.max(0.35, pos[1]), pos[2] || 0],
      vel: [
        dirX * (2.6 + Math.random() * 2.4),
        3.6 + Math.random() * 2.2,
        (Math.random() - 0.5) * 2.4,
      ],
      rot: [Math.random() * 3.1, Math.random() * 3.1, Math.random() * 3.1],
      angVel: [
        (Math.random() - 0.5) * 14.0,
        (Math.random() - 0.5) * 10.0,
        -dirX * (8.0 + Math.random() * 7.0),
      ],
      scale: isHead ? 1.15 : isLeg ? 1.12 : 0.96,
      stretch: isHead ? [1.25, 0.72, 1.25] : [1.0, 1.15, 1.0],
      radius: 0.14,
      color: [...color],
      wetness: 0.95,
      age: 0,
      maxAge: 9.5,
      clayMass: isHead ? 6.0 : 4.5,
      ownerSlot,
      grounded: false,
    });
    spawnRubbleBurst({ pos, count: activeEfficiency ? 2 : 5, color, spread: 1.3, ownerSlot });
  }

  function spawnRubbleBurst({
    pos = [0, 0.9, 0],
    count = 6,
    color = [0.74, 0.29, 0.20],
    spread = 1.0,
    ownerSlot = 0,
  } = {}) {
    const actualCount = activeEfficiency ? Math.max(1, Math.ceil(count * 0.4)) : count;
    for (let i = 0; i < actualCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (1.6 + Math.random() * 3.4) * spread;
      const sz = 0.72 + Math.random() * 0.65;
      addBody({
        kind: 'rubble',
        pos: [
          pos[0] + (Math.random() - 0.5) * 0.22,
          Math.max(0.18, pos[1] + (Math.random() - 0.5) * 0.25),
          (pos[2] || 0) + (Math.random() - 0.5) * 0.28,
        ],
        vel: [Math.cos(a) * spd, 2.2 + Math.random() * 3.4, Math.sin(a) * spd],
        rot: [Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28],
        angVel: [(Math.random() - 0.5) * 16, (Math.random() - 0.5) * 16, (Math.random() - 0.5) * 16],
        scale: sz,
        stretch: [0.85 + Math.random() * 0.45, 0.75 + Math.random() * 0.45, 0.85 + Math.random() * 0.45],
        radius: 0.08 * sz,
        color: [...color],
        wetness: 0.82,
        age: 0,
        maxAge: 6.5,
        clayMass: 1.4,
        ownerSlot,
        grounded: false,
      });
    }
  }

  function reset() {
    bodies.length = 0;
    capsuleCount = 0;
    rubbleCount = 0;
  }

  function step(dt, fighters = [], opts = {}) {
    activeEfficiency = Boolean(opts.efficiencyMode);
    const h = Math.min(dt, 0.033);
    const GRAV = -18.5;

    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i];
      b.age += h;
      b.wetness = Math.max(0.2, b.wetness - h * 0.16);
      if (b.age >= b.maxAge || b.pos[1] < -4.5) {
        bodies.splice(i, 1);
        continue;
      }

      // Check fighter clay absorption pull
      for (let fi = 0; fi < fighters.length; fi++) {
        const f = fighters[fi];
        if (!f || !f.isAbsorbing || !f.pos) continue;
        const dx = f.pos[0] - b.pos[0];
        const dy = (f.pos[1] + 0.85) - b.pos[1];
        const dz = (f.pos[2] || 0) - b.pos[2];
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 4.5 && dist > 0.01) {
          const pull = 24.0 * (1.0 - dist / 5.0);
          b.vel[0] += (dx / dist) * pull * h;
          b.vel[1] += ((dy / dist) * pull + 14.0) * h;
          b.vel[2] += (dz / dist) * pull * h;
          if (dist < 0.48) {
            bodies.splice(i, 1);
            break;
          }
        }
      }
      if (!bodies[i]) continue;

      // Gravity & aerodynamic drag
      b.vel[1] += GRAV * h;
      b.vel[0] *= Math.pow(0.985, h * 60);
      b.vel[2] *= Math.pow(0.985, h * 60);

      b.pos[0] += b.vel[0] * h;
      b.pos[1] += b.vel[1] * h;
      b.pos[2] += b.vel[2] * h;

      b.rot[0] += b.angVel[0] * h;
      b.rot[1] += b.angVel[1] * h;
      b.rot[2] += b.angVel[2] * h;

      // Arena stone platform collision (|x| <= 7.25, |z| <= 4.1)
      const onDeck = Math.abs(b.pos[0]) <= 7.25 && Math.abs(b.pos[2]) <= 4.1;
      const floorY = b.radius * 0.68;
      if (onDeck && b.pos[1] <= floorY) {
        const impactVy = Math.abs(b.vel[1]);
        b.pos[1] = floorY;
        if (impactVy > 1.35) {
          b.vel[1] = impactVy * 0.42;
          impactsCount += 1;
        } else {
          b.vel[1] = 0;
        }
        b.vel[0] *= 0.78;
        b.vel[2] *= 0.78;
        b.angVel[0] *= 0.74;
        b.angVel[1] *= 0.74;
        b.angVel[2] *= 0.74;
        // Roll from tangential velocity
        b.angVel[2] -= b.vel[0] * 1.4;
        b.angVel[0] += b.vel[2] * 1.4;
        b.grounded = true;
      } else {
        b.grounded = false;
      }

      // Soft stone boundary lantern post bump around |x| ~ 6.6
      if (b.grounded && Math.abs(Math.abs(b.pos[0]) - 6.6) < 0.35 && Math.abs(Math.abs(b.pos[2]) - 2.6) < 0.35) {
        b.vel[0] = -b.vel[0] * 0.65;
        b.vel[2] = -b.vel[2] * 0.65;
      }

      // Fighter running / kicking interaction with grounded debris
      if (b.pos[1] < 0.55) {
        for (let fi = 0; fi < fighters.length; fi++) {
          const f = fighters[fi];
          if (!f || !f.pos) continue;
          const dx = b.pos[0] - f.pos[0];
          const dz = b.pos[2] - (f.pos[2] || 0);
          const dist = Math.hypot(dx, dz);
          const speed = Math.hypot(f.vel ? f.vel[0] : 0, f.vel ? f.vel[2] || 0 : 0);
          if (dist < 0.52 && dist > 0.01 && (speed > 1.2 || (f.animState && f.animState !== 'idle'))) {
            const kick = 2.8 + speed * 0.65;
            b.vel[0] += (dx / dist) * kick;
            b.vel[1] += 2.1 + Math.random() * 1.4;
            b.vel[2] += (dz / dist) * kick + (Math.random() - 0.5) * 1.6;
            b.angVel[2] += (Math.random() - 0.5) * 12;
          }
        }
      }
    }

    // Broadphase pair separation
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        const dx = b.pos[0] - a.pos[0];
        const dy = b.pos[1] - a.pos[1];
        const dz = b.pos[2] - a.pos[2];
        const minD = (a.radius + b.radius) * 1.1;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 1e-6 && d2 < minD * minD) {
          const d = Math.sqrt(d2);
          const nx = dx / d, ny = dy / d, nz = dz / d;
          const push = (minD - d) * 0.5;
          a.pos[0] -= nx * push; a.pos[1] -= ny * push; a.pos[2] -= nz * push;
          b.pos[0] += nx * push; b.pos[1] += ny * push; b.pos[2] += nz * push;
          const rv = (b.vel[0] - a.vel[0]) * nx + (b.vel[1] - a.vel[1]) * ny + (b.vel[2] - a.vel[2]) * nz;
          if (rv < 0) {
            const imp = -rv * 0.45;
            a.vel[0] -= nx * imp; a.vel[1] -= ny * imp; a.vel[2] -= nz * imp;
            b.vel[0] += nx * imp; b.vel[1] += ny * imp; b.vel[2] += nz * imp;
          }
        }
      }
    }

    // Pack GPU instance buffers
    capsuleCount = 0;
    rubbleCount = 0;
    for (const b of bodies) {
      const lifeLeft = Math.max(0, b.maxAge - b.age);
      const fade = lifeLeft < 0.85 ? Math.max(0.05, lifeLeft / 0.85) : 1.0;
      const arr = b.kind === 'limb' ? capsuleInstData : rubbleInstData;
      const idx = b.kind === 'limb' ? capsuleCount : rubbleCount;
      if (idx >= MAX_BODIES) continue;
      const o = idx * INST_FLOATS;
      arr[o + 0] = b.pos[0];
      arr[o + 1] = b.pos[1];
      arr[o + 2] = b.pos[2];
      arr[o + 3] = b.scale;
      arr[o + 4] = b.rot[0];
      arr[o + 5] = b.rot[1];
      arr[o + 6] = b.rot[2];
      arr[o + 7] = fade;
      arr[o + 8] = b.color[0];
      arr[o + 9] = b.color[1];
      arr[o + 10] = b.color[2];
      arr[o + 11] = b.wetness;
      arr[o + 12] = b.stretch[0];
      arr[o + 13] = b.stretch[1];
      arr[o + 14] = b.stretch[2];
      arr[o + 15] = b.kind === 'limb' ? 1.0 : 0.0;
      if (b.kind === 'limb') capsuleCount += 1;
      else rubbleCount += 1;
    }

    if (capsuleCount > 0) {
      device.queue.writeBuffer(capsuleInstBuf, 0, capsuleInstData, 0, capsuleCount * INST_FLOATS);
    }
    if (rubbleCount > 0) {
      device.queue.writeBuffer(rubbleInstBuf, 0, rubbleInstData, 0, rubbleCount * INST_FLOATS);
    }
  }

  function encodeShadowPass(pass) {
    if (activeEfficiency || (capsuleCount === 0 && rubbleCount === 0)) return;
    pass.setPipeline(shadowPipe);
    pass.setBindGroup(0, shadowBg);
    if (capsuleCount > 0) {
      pass.setVertexBuffer(0, capsuleMesh.vbo);
      pass.setVertexBuffer(1, capsuleInstBuf);
      pass.setIndexBuffer(capsuleMesh.ibo, 'uint16');
      pass.drawIndexed(capsuleMesh.count, capsuleCount);
    }
    if (rubbleCount > 0) {
      pass.setVertexBuffer(0, rubbleMesh.vbo);
      pass.setVertexBuffer(1, rubbleInstBuf);
      pass.setIndexBuffer(rubbleMesh.ibo, 'uint16');
      pass.drawIndexed(rubbleMesh.count, rubbleCount);
    }
  }

  function encodeScenePass(pass) {
    if (capsuleCount === 0 && rubbleCount === 0) return;
    ensureSceneBg();
    pass.setPipeline(scenePipe);
    pass.setBindGroup(0, sceneBg);
    if (capsuleCount > 0) {
      pass.setVertexBuffer(0, capsuleMesh.vbo);
      pass.setVertexBuffer(1, capsuleInstBuf);
      pass.setIndexBuffer(capsuleMesh.ibo, 'uint16');
      pass.drawIndexed(capsuleMesh.count, capsuleCount);
    }
    if (rubbleCount > 0) {
      pass.setVertexBuffer(0, rubbleMesh.vbo);
      pass.setVertexBuffer(1, rubbleInstBuf);
      pass.setIndexBuffer(rubbleMesh.ibo, 'uint16');
      pass.drawIndexed(rubbleMesh.count, rubbleCount);
    }
  }

  function getActiveClayClusters() {
    const buckets = new Map();
    for (const b of bodies) {
      if (Math.abs(b.pos[0]) > 7.2) continue;
      const cellX = Math.round(b.pos[0] * 0.85) / 0.85;
      const k = `${cellX.toFixed(1)}`;
      let cluster = buckets.get(k);
      if (!cluster) {
        cluster = { x: 0, z: 0, totalMass: 0, count: 0 };
        buckets.set(k, cluster);
      }
      cluster.x = (cluster.x * cluster.count + b.pos[0]) / (cluster.count + 1);
      cluster.z = (cluster.z * cluster.count + b.pos[2]) / (cluster.count + 1);
      cluster.totalMass += b.clayMass;
      cluster.count += 1;
    }
    return Array.from(buckets.values()).sort((a, b) => b.totalMass - a.totalMass);
  }

  function getObstacleZones() {
    const zones = [];
    for (const b of bodies) {
      if (b.kind === 'limb' && b.grounded) {
        zones.push({ x: b.pos[0], z: b.pos[2], radius: 0.42, cost: 2.2 });
      }
    }
    return zones;
  }

  function getStats() {
    let absorbableMass = 0;
    for (const b of bodies) absorbableMass += b.clayMass;
    return {
      activeBodies: bodies.length,
      limbCount: capsuleCount,
      rubbleCount,
      absorbableMass: Number(absorbableMass.toFixed(1)),
      impactsCount,
      capsuleTris: capsuleMesh.tris,
      rubbleTris: rubbleMesh.tris,
      drawCalls: (capsuleCount > 0 ? 1 : 0) + (rubbleCount > 0 ? 1 : 0),
    };
  }

  function dispose() {
    capsuleMesh.vbo.destroy();
    capsuleMesh.ibo.destroy();
    rubbleMesh.vbo.destroy();
    rubbleMesh.ibo.destroy();
    capsuleInstBuf.destroy();
    rubbleInstBuf.destroy();
  }

  return {
    spawnSeveredLimb,
    spawnRubbleBurst,
    reset,
    step,
    encodeShadowPass,
    encodeScenePass,
    getActiveClayClusters,
    getObstacleZones,
    getStats,
    dispose,
  };
}
