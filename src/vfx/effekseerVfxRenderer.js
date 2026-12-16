// KURO: CLAYSTORM — Effekseer-inspired HDR GPU VFX System (Particles, Strike Ribbons, 3D Shockwaves)
// Pure zero-dependency WebGPU WGSL pipeline rendering into rgba16float HDR targets.

const VFX_WGSL = /* wgsl */ `
struct VfxUniforms {
  viewProj: mat4x4<f32>,
  eyeTime: vec4<f32>, // xyz=eye, w=time
};

@group(0) @binding(0) var<uniform> u: VfxUniforms;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) uv: vec2<f32>,
  @location(2) params: vec3<f32>, // x=shapeMode (0 spark, 1 ribbon, 2 ring, 3 mote), y=age01, z=additive
  @location(3) color: vec4<f32>,  // rgb=HDR color, a=opacity
};

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) params: vec3<f32>,
  @location(2) color: vec4<f32>,
};

@vertex
fn vs_vfx(in: VSIn) -> VSOut {
  var out: VSOut;
  out.pos = u.viewProj * vec4<f32>(in.pos, 1.0);
  out.uv = in.uv;
  out.params = in.params;
  out.color = in.color;
  return out;
}

@fragment
fn fs_vfx(in: VSOut) -> @location(0) vec4<f32> {
  let mode = i32(in.params.x + 0.5);
  let age = clamp(in.params.y, 0.0, 1.0);
  let additive = clamp(in.params.z, 0.0, 1.0);
  let t = u.eyeTime.w;

  var intensity = 0.0;
  var col = in.color.rgb;

  if (mode == 0) {
    // Velocity-stretched glowing spark / ember streak
    let p = in.uv * 2.0 - 1.0;
    let d2 = p.x * p.x * 1.45 + p.y * p.y * 1.05;
    let core = exp(-d2 * 6.5);
    let halo = exp(-d2 * 1.65) * 0.65;
    intensity = (core + halo) * in.color.a * smoothstep(1.0, 0.35, length(p));
    col = mix(col, col * 1.55 + vec3<f32>(0.55, 0.42, 0.25), core * 0.8);
  } else if (mode == 1) {
    // Effekseer tapered blade / limb swing energy ribbon
    let uCoord = clamp(in.uv.x, 0.0, 1.0); // 0=newest tip, 1=oldest tail
    let vCoord = in.uv.y * 2.0 - 1.0;      // -1..1 across ribbon width
    let distEdge = abs(vCoord);
    let spine = exp(-distEdge * distEdge * 7.5);
    let sheath = smoothstep(1.0, 0.12, distEdge) * 0.55;
    let flowWave = 0.82 + 0.18 * sin(uCoord * 22.0 - t * 18.0 + abs(vCoord) * 6.0);
    let lengthFade = smoothstep(1.0, 0.12, uCoord) * smoothstep(0.0, 0.08, uCoord);
    intensity = (spine * 1.25 + sheath) * flowWave * lengthFade * in.color.a;
    col = mix(col, col * 1.45 + vec3<f32>(0.35), spine * 0.65);
  } else if (mode == 2) {
    // 3D oriented Shockwave / Parry / Nova ring
    let p = in.uv * 2.0 - 1.0;
    let r = length(p);
    let ang = atan2(p.y, p.x);
    let mainBand = exp(-pow((r - (0.58 + age * 0.26)) / 0.095, 2.0));
    let subBand = exp(-pow((r - (0.34 + age * 0.22)) / 0.06, 2.0)) * 0.55;
    let flare = 0.85 + 0.15 * sin(ang * 8.0 + t * 10.0);
    let mask = smoothstep(1.0, 0.80, r);
    intensity = (mainBand + subBand) * flare * mask * in.color.a;
    col = mix(col, col + vec3<f32>(0.45, 0.35, 0.25), mainBand * 0.5);
  } else {
    // Mote / Clay absorb spirit orb
    let p = in.uv * 2.0 - 1.0;
    let r = length(p);
    let orb = exp(-r * r * 4.4);
    let pulse = 0.85 + 0.15 * sin(t * 14.0 + age * 9.0);
    intensity = orb * pulse * smoothstep(1.0, 0.4, r) * in.color.a;
    col = mix(col, col * 1.4, orb * 0.7);
  }

  if (intensity < 0.004) {
    discard;
  }

  // Premultiplied HDR output: additive keeps alpha low so glow adds cleanly without darkening
  let rgb = col * intensity;
  let alpha = clamp(intensity * (1.0 - additive * 0.88), 0.0, 1.0);
  return vec4<f32>(rgb, alpha);
}
`;

const FLOATS_PER_VERT = 12;
const MAX_VERTS = 4096;

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-5) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

function cross3(ax, ay, az, bx, by, bz) {
  return [
    ay * bz - az * by,
    az * bx - ax * bz,
    ax * by - ay * bx,
  ];
}

function makeBasis(nx, ny, nz) {
  const n = normalize3(nx, ny, nz);
  const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t = normalize3(...cross3(ref[0], ref[1], ref[2], n[0], n[1], n[2]));
  const b = cross3(n[0], n[1], n[2], t[0], t[1], t[2]);
  return { t, b };
}

export function createEffekseerVfxRenderer(gpu) {
  const { device } = gpu;
  const shader = device.createShaderModule({
    label: 'effekseer-vfx-wgsl',
    code: VFX_WGSL,
  });

  const uniformBuf = device.createBuffer({
    size: 80, // mat4x4 (64) + vec4 eyeTime (16)
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const vertexBuf = device.createBuffer({
    size: MAX_VERTS * FLOATS_PER_VERT * 4,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: shader,
      entryPoint: 'vs_vfx',
      buffers: [
        {
          arrayStride: FLOATS_PER_VERT * 4,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' },
            { shaderLocation: 2, offset: 20, format: 'float32x3' },
            { shaderLocation: 3, offset: 32, format: 'float32x4' },
          ],
        },
      ],
    },
    fragment: {
      module: shader,
      entryPoint: 'fs_vfx',
      targets: [
        {
          format: 'rgba16float',
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: {
      format: 'depth24plus',
      depthWriteEnabled: false,
      depthCompare: 'less-equal',
    },
  });

  const uniformBg = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
  });

  const uniformData = new Float32Array(20);
  const vertData = new Float32Array(MAX_VERTS * FLOATS_PER_VERT);

  const particles = [];
  const rings = [];
  const ribbons = new Map();

  let activeEfficiency = false;
  let totalEmitted = 0;
  let lastVertCount = 0;
  let elapsed = 0;

  function capParticles() {
    return activeEfficiency ? 180 : 420;
  }

  function capRings() {
    return activeEfficiency ? 14 : 36;
  }

  function capRibbonNodes() {
    return activeEfficiency ? 7 : 15;
  }

  function pushParticle(p) {
    const cap = capParticles();
    if (particles.length >= cap) particles.shift();
    particles.push({
      x: p.x,
      y: p.y,
      z: p.z,
      vx: p.vx || 0,
      vy: p.vy || 0,
      vz: p.vz || 0,
      life: 0,
      maxLife: p.maxLife || 0.45,
      size: p.size || 0.08,
      stretch: p.stretch ?? 1.8,
      r: p.r ?? 1.8,
      g: p.g ?? 1.1,
      b: p.b ?? 0.45,
      a: p.a ?? 1.0,
      mode: p.mode ?? 0, // 0 spark, 3 mote
      additive: p.additive ?? 0.94,
      gravity: p.gravity ?? -11.5,
      drag: p.drag ?? 0.96,
      bounce: p.bounce ?? 0.45,
      target: p.target || null,
      swirl: p.swirl || 0,
    });
    totalEmitted += 1;
  }

  function pushRing(r) {
    const cap = capRings();
    if (rings.length >= cap) rings.shift();
    rings.push({
      x: r.x,
      y: r.y,
      z: r.z,
      nx: r.nx ?? 0,
      ny: r.ny ?? 0,
      nz: r.nz ?? 1,
      startR: r.startR ?? 0.22,
      endR: r.endR ?? 1.6,
      life: 0,
      maxLife: r.maxLife ?? 0.34,
      r: r.r ?? 2.2,
      g: r.g ?? 1.35,
      b: r.b ?? 0.55,
      a: r.a ?? 0.95,
      additive: r.additive ?? 0.95,
    });
    totalEmitted += 1;
  }

  function sampleRibbon(key, pos, width, color) {
    let slot = ribbons.get(key);
    if (!slot) {
      slot = { nodes: [], color: color || [2.2, 1.3, 0.5] };
      ribbons.set(key, slot);
    }
    if (color) slot.color = color;
    const nodes = slot.nodes;
    if (nodes.length > 0) {
      const top = nodes[0];
      const dist = Math.hypot(pos[0] - top.x, pos[1] - top.y, pos[2] - top.z);
      if (dist < 0.025) return;
    }
    nodes.unshift({
      x: pos[0],
      y: pos[1],
      z: pos[2],
      w: width,
      age: 0,
      maxAge: activeEfficiency ? 0.14 : 0.20,
    });
    const maxN = capRibbonNodes();
    if (nodes.length > maxN) nodes.length = maxN;
    totalEmitted += 1;
  }

  function emitDent({ pos = [0, 1.1, 0], dir = [1, 0, 0], dentDepth = 0.3, collapsed = false, color = [1.4, 1.15, 0.9] } = {}) {
    const dx = dir[0] || 0.35;
    pushRing({
      x: pos[0],
      y: Math.max(0.18, pos[1]),
      z: pos[2] + 0.08,
      nx: dx * 0.28,
      ny: collapsed ? 0.65 : 0.14,
      nz: 1.0,
      startR: 0.12,
      endR: collapsed ? 1.35 : 0.68 + dentDepth * 0.28,
      maxLife: collapsed ? 0.30 : 0.18,
      r: collapsed ? 2.4 : color[0],
      g: collapsed ? 1.35 : color[1],
      b: collapsed ? 0.55 : color[2],
      a: collapsed ? 0.92 : 0.58,
      additive: collapsed ? 0.85 : 0.45,
    });
    if (collapsed) {
      const count = activeEfficiency ? 2 : 4;
      for (let i = 0; i < count; i++) {
        pushParticle({
          x: pos[0] + (Math.random() - 0.5) * 0.12,
          y: Math.max(0.12, pos[1]),
          z: pos[2] + 0.06,
          vx: (Math.random() - 0.5) * 2.2,
          vy: 0.8 + Math.random() * 1.8,
          vz: (Math.random() - 0.5) * 2.2,
          maxLife: 0.24,
          size: 0.072,
          stretch: 1.2,
          r: color[0],
          g: color[1],
          b: color[2],
          a: 0.85,
          mode: 3,
          additive: 0.25,
        });
      }
    }
  }

  function emitHit({ pos = [0, 1.1, 0], dir = [1, 0, 0], heavy = false, color = [2.6, 1.45, 0.48] } = {}) {
    const count = activeEfficiency ? (heavy ? 10 : 5) : (heavy ? 24 : 12);
    const speedBase = heavy ? 7.8 : 5.4;
    const dx = dir[0] || 1;
    const dy = dir[1] || 0.15;
    const dz = dir[2] || 0;
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 1.9;
      const up = (Math.random() - 0.1) * 4.4;
      const spd = speedBase * (0.45 + Math.random() * 0.85);
      pushParticle({
        x: pos[0] + (Math.random() - 0.5) * 0.14,
        y: Math.max(0.08, pos[1] + (Math.random() - 0.5) * 0.14),
        z: pos[2] + (Math.random() - 0.5) * 0.16,
        vx: dx * spd * 0.85 + spread * 2.4,
        vy: dy * spd * 0.4 + up,
        vz: dz * spd + (Math.random() - 0.5) * 4.2,
        maxLife: 0.24 + Math.random() * 0.24,
        size: heavy ? 0.095 : 0.068,
        stretch: 2.3,
        r: color[0] * (0.9 + Math.random() * 0.4),
        g: color[1] * (0.85 + Math.random() * 0.4),
        b: color[2] * (0.8 + Math.random() * 0.45),
        a: 1.0,
        mode: 0,
        additive: 0.96,
      });
    }
    pushRing({
      x: pos[0],
      y: Math.max(0.18, pos[1]),
      z: pos[2] + 0.08,
      nx: dx * 0.32,
      ny: 0.12,
      nz: 1.0,
      startR: 0.16,
      endR: heavy ? 1.75 : 1.05,
      maxLife: heavy ? 0.34 : 0.22,
      r: color[0] * 1.15,
      g: color[1] * 1.15,
      b: color[2] * 1.15,
      a: heavy ? 1.0 : 0.85,
    });
  }

  function emitParry({ pos = [0, 1.1, 0] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] + 0.12,
      nx: 0,
      ny: 0.1,
      nz: 1,
      startR: 0.20,
      endR: 2.15,
      maxLife: 0.32,
      r: 3.4,
      g: 2.75,
      b: 1.05,
      a: 1.0,
    });
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] + 0.12,
      nx: 0,
      ny: 1,
      nz: 0.2,
      startR: 0.18,
      endR: 1.85,
      maxLife: 0.28,
      r: 1.2,
      g: 2.4,
      b: 3.2,
      a: 0.9,
    });
    const count = activeEfficiency ? 9 : 18;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.3;
      const spd = 4.6 + Math.random() * 4.8;
      pushParticle({
        x: pos[0],
        y: pos[1],
        z: pos[2] + 0.08,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd * 0.75 + 1.5,
        vz: (Math.random() - 0.5) * 3.8,
        maxLife: 0.32 + Math.random() * 0.18,
        size: 0.085,
        stretch: 2.5,
        r: 3.2,
        g: 2.5,
        b: 0.95,
        a: 1.0,
        mode: 0,
      });
    }
  }

  function emitBlock({ pos = [0, 1.1, 0], dir = [1, 0, 0] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] + 0.08,
      nx: dir[0] || 0.3,
      ny: 0.08,
      nz: 0.9,
      startR: 0.14,
      endR: 0.95,
      maxLife: 0.20,
      r: 1.35,
      g: 2.05,
      b: 2.85,
      a: 0.88,
    });
    const count = activeEfficiency ? 5 : 10;
    for (let i = 0; i < count; i++) {
      pushParticle({
        x: pos[0],
        y: pos[1],
        z: pos[2],
        vx: (dir[0] || 1) * (2.5 + Math.random() * 3.5),
        vy: 1.0 + Math.random() * 3.2,
        vz: (Math.random() - 0.5) * 3.4,
        maxLife: 0.22 + Math.random() * 0.14,
        size: 0.065,
        stretch: 1.9,
        r: 1.4,
        g: 2.1,
        b: 2.8,
        a: 0.95,
        mode: 0,
      });
    }
  }

  function emitGuardCrush({ pos = [0, 1.1, 0] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] + 0.1,
      nx: 0,
      ny: 0.12,
      nz: 1,
      startR: 0.2,
      endR: 2.35,
      maxLife: 0.38,
      r: 3.6,
      g: 0.72,
      b: 0.42,
      a: 1.0,
    });
    const count = activeEfficiency ? 12 : 24;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 4.5 + Math.random() * 5.2;
      pushParticle({
        x: pos[0],
        y: pos[1],
        z: pos[2],
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd * 0.6 + 2.1,
        vz: (Math.random() - 0.5) * 4.5,
        maxLife: 0.36 + Math.random() * 0.25,
        size: 0.10,
        stretch: 2.2,
        r: 3.2,
        g: 0.85,
        b: 0.35,
        a: 1.0,
        mode: 0,
      });
    }
  }

  function emitLimbSever({ pos = [0, 1.1, 0], color = [2.8, 1.0, 0.38] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] + 0.08,
      nx: 0.1,
      ny: 0.2,
      nz: 1,
      startR: 0.18,
      endR: 1.95,
      maxLife: 0.36,
      r: color[0],
      g: color[1],
      b: color[2],
      a: 1.0,
    });
    const count = activeEfficiency ? 10 : 22;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 3.2 + Math.random() * 5.0;
      pushParticle({
        x: pos[0],
        y: pos[1],
        z: pos[2],
        vx: Math.cos(a) * spd,
        vy: 1.8 + Math.random() * 4.8,
        vz: Math.sin(a) * spd * 0.8,
        maxLife: 0.34 + Math.random() * 0.28,
        size: 0.095,
        stretch: 1.65,
        r: color[0],
        g: color[1] * 0.85,
        b: color[2] * 0.75,
        a: 1.0,
        mode: i % 3 === 0 ? 3 : 0,
      });
    }
  }

  function emitGroundSlam({ pos = [0, 0.08, 0], radius = 2.8 } = {}) {
    pushRing({
      x: pos[0],
      y: 0.08,
      z: pos[2] || 0,
      nx: 0,
      ny: 1,
      nz: 0,
      startR: 0.32,
      endR: radius * 1.15,
      maxLife: 0.42,
      r: 2.9,
      g: 1.45,
      b: 0.45,
      a: 1.0,
    });
    pushRing({
      x: pos[0],
      y: 0.16,
      z: pos[2] || 0,
      nx: 0,
      ny: 1,
      nz: 0,
      startR: 0.22,
      endR: radius * 0.78,
      maxLife: 0.30,
      r: 3.4,
      g: 2.35,
      b: 1.1,
      a: 0.95,
    });
    const count = activeEfficiency ? 10 : 22;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const spd = 3.2 + Math.random() * 3.8;
      pushParticle({
        x: pos[0] + Math.cos(a) * 0.35,
        y: 0.12,
        z: (pos[2] || 0) + Math.sin(a) * 0.35,
        vx: Math.cos(a) * spd,
        vy: 3.4 + Math.random() * 4.5,
        vz: Math.sin(a) * spd,
        maxLife: 0.38 + Math.random() * 0.24,
        size: 0.095,
        stretch: 2.0,
        r: 2.8,
        g: 1.35,
        b: 0.42,
        a: 1.0,
        mode: 0,
      });
    }
  }

  function emitUltimate({ pos = [0, 1.0, 0], color = [2.8, 1.65, 3.4] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] || 0,
      nx: 0,
      ny: 0.15,
      nz: 1,
      startR: 0.25,
      endR: 3.2,
      maxLife: 0.48,
      r: color[0],
      g: color[1],
      b: color[2],
      a: 1.0,
    });
    pushRing({
      x: pos[0],
      y: 0.10,
      z: pos[2] || 0,
      nx: 0,
      ny: 1,
      nz: 0,
      startR: 0.30,
      endR: 3.6,
      maxLife: 0.52,
      r: 3.4,
      g: 2.2,
      b: 0.75,
      a: 0.95,
    });
    const count = activeEfficiency ? 14 : 34;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 4.2 + Math.random() * 6.5;
      pushParticle({
        x: pos[0],
        y: pos[1],
        z: pos[2] || 0,
        vx: Math.cos(a) * spd,
        vy: 1.5 + Math.random() * 6.0,
        vz: Math.sin(a) * spd,
        maxLife: 0.42 + Math.random() * 0.30,
        size: 0.11,
        stretch: 2.3,
        r: i % 2 === 0 ? color[0] : 3.2,
        g: i % 2 === 0 ? color[1] : 2.1,
        b: i % 2 === 0 ? color[2] : 0.7,
        a: 1.0,
        mode: 0,
      });
    }
  }

  function emitLimbRegrow({ pos = [0, 0.9, 0], color = [1.2, 2.8, 1.4] } = {}) {
    pushRing({
      x: pos[0],
      y: pos[1],
      z: pos[2] || 0,
      nx: 0,
      ny: 1,
      nz: 0,
      startR: 1.35,
      endR: 0.20,
      maxLife: 0.36,
      r: color[0],
      g: color[1],
      b: color[2],
      a: 1.0,
    });
    const count = activeEfficiency ? 7 : 16;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      pushParticle({
        x: pos[0] + Math.cos(a) * 0.75,
        y: pos[1] - 0.35 + Math.random() * 0.7,
        z: (pos[2] || 0) + Math.sin(a) * 0.75,
        vx: -Math.cos(a) * 2.2,
        vy: 1.8 + Math.random() * 2.4,
        vz: -Math.sin(a) * 2.2,
        maxLife: 0.34,
        size: 0.095,
        stretch: 1.3,
        r: color[0],
        g: color[1],
        b: color[2],
        a: 1.0,
        mode: 3,
        gravity: 0.0,
      });
    }
  }

  function emitAbsorbMotes({ fromPos = [0, 0.12, 0], toPos = [0, 0.95, 0], color = [1.8, 2.4, 1.1] } = {}) {
    const count = activeEfficiency ? 2 : 5;
    for (let i = 0; i < count; i++) {
      pushParticle({
        x: fromPos[0] + (Math.random() - 0.5) * 0.55,
        y: Math.max(0.06, fromPos[1] + Math.random() * 0.25),
        z: (fromPos[2] || 0) + (Math.random() - 0.5) * 0.55,
        vx: (Math.random() - 0.5) * 1.4,
        vy: 0.8 + Math.random() * 1.4,
        vz: (Math.random() - 0.5) * 1.4,
        maxLife: 0.38,
        size: 0.088,
        stretch: 1.1,
        r: color[0],
        g: color[1],
        b: color[2],
        a: 0.96,
        mode: 3,
        gravity: 0.0,
        drag: 0.92,
        target: [toPos[0], toPos[1], toPos[2] || 0],
        swirl: 4.5,
      });
    }
  }

  function emitDash({ pos = [0, 0.7, 0], dirX = 1, color = [1.6, 2.2, 2.9] } = {}) {
    pushRing({
      x: pos[0],
      y: Math.max(0.35, pos[1]),
      z: pos[2] || 0,
      nx: dirX,
      ny: 0.05,
      nz: 0.25,
      startR: 0.22,
      endR: 1.05,
      maxLife: 0.22,
      r: color[0],
      g: color[1],
      b: color[2],
      a: 0.82,
    });
    const count = activeEfficiency ? 4 : 9;
    for (let i = 0; i < count; i++) {
      pushParticle({
        x: pos[0],
        y: Math.max(0.15, pos[1] + (Math.random() - 0.5) * 0.65),
        z: (pos[2] || 0) + (Math.random() - 0.5) * 0.35,
        vx: -dirX * (2.6 + Math.random() * 2.8),
        vy: 0.3 + Math.random() * 1.4,
        vz: (Math.random() - 0.5) * 1.2,
        maxLife: 0.20 + Math.random() * 0.14,
        size: 0.065,
        stretch: 2.2,
        r: color[0],
        g: color[1],
        b: color[2],
        a: 0.92,
        mode: 0,
        gravity: -2.0,
      });
    }
  }

  function reset() {
    particles.length = 0;
    rings.length = 0;
    ribbons.clear();
    lastVertCount = 0;
  }

  function writeQuad(vIdx, p0, p1, p2, p3, uv0, uv1, uv2, uv3, mode, age01, additive, r, g, b, a) {
    if (vIdx + 6 > MAX_VERTS) return vIdx;
    const writeVert = (offset, p, u, v) => {
      vertData[offset] = p[0];
      vertData[offset + 1] = p[1];
      vertData[offset + 2] = p[2];
      vertData[offset + 3] = u;
      vertData[offset + 4] = v;
      vertData[offset + 5] = mode;
      vertData[offset + 6] = age01;
      vertData[offset + 7] = additive;
      vertData[offset + 8] = r;
      vertData[offset + 9] = g;
      vertData[offset + 10] = b;
      vertData[offset + 11] = a;
    };
    let o = vIdx * FLOATS_PER_VERT;
    writeVert(o, p0, uv0[0], uv0[1]); o += FLOATS_PER_VERT;
    writeVert(o, p1, uv1[0], uv1[1]); o += FLOATS_PER_VERT;
    writeVert(o, p2, uv2[0], uv2[1]); o += FLOATS_PER_VERT;
    writeVert(o, p0, uv0[0], uv0[1]); o += FLOATS_PER_VERT;
    writeVert(o, p2, uv2[0], uv2[1]); o += FLOATS_PER_VERT;
    writeVert(o, p3, uv3[0], uv3[1]);
    return vIdx + 6;
  }

  function stepAndPrepare(dt, frameInfo, camera, fighters = [], opts = {}) {
    activeEfficiency = Boolean(opts.efficiencyMode);
    const stepDt = Math.min(dt, 0.05);
    elapsed += stepDt;

    // 1. Sample strike limb ribbons on attacking fighters
    for (let fi = 0; fi < fighters.length; fi++) {
      const f = fighters[fi];
      if (!f) continue;
      const isAtk = f.animState && (
        f.animState.startsWith('punch') ||
        f.animState.startsWith('kick') ||
        f.animState === 'headbutt' ||
        f.animState === 'buttSlam' ||
        f.animState === 'ultimate' ||
        f.animState === 'dash'
      );
      if (!isAtk) continue;
      const col = fi === 0 ? [2.8, 1.35, 0.45] : [0.85, 2.15, 3.15];
      let targetJoint = 'handR';
      if (f.animState === 'punchL') targetJoint = 'handL';
      else if (f.animState === 'kickR') targetJoint = 'footR';
      else if (f.animState === 'kickL') targetJoint = 'footL';
      else if (f.animState === 'headbutt') targetJoint = 'head';
      else if (f.animState === 'buttSlam') targetJoint = 'butt';
      else if (f.animState === 'ultimate') targetJoint = 'handR';

      const jointPos = f.joints && f.joints[targetJoint];
      if (jointPos) {
        sampleRibbon(`f${fi}_${targetJoint}`, jointPos, f.animState === 'ultimate' ? 0.22 : 0.14, col);
      } else if (f.pos) {
        sampleRibbon(
          `f${fi}_fallback`,
          [f.pos[0] + (f.facing || 1) * 0.55, (f.pos[1] || 0) + 1.1, f.pos[2] || 0],
          0.14,
          col
        );
      }
    }

    // 2. Integrate ballistic sparks & inward absorb vortex motes
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += stepDt;
      if (p.life >= p.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      if (p.target) {
        const dx = p.target[0] - p.x;
        const dy = p.target[1] - p.y;
        const dz = p.target[2] - p.z;
        const dist = Math.hypot(dx, dy, dz) || 1;
        const pull = 18.0;
        p.vx += (dx / dist * pull - dz * p.swirl) * stepDt;
        p.vy += (dy / dist * pull) * stepDt;
        p.vz += (dz / dist * pull + dx * p.swirl) * stepDt;
      } else {
        p.vy += p.gravity * stepDt;
      }
      const damp = Math.pow(p.drag, stepDt * 60);
      p.vx *= damp;
      p.vy *= damp;
      p.vz *= damp;
      p.x += p.vx * stepDt;
      p.y += p.vy * stepDt;
      p.z += p.vz * stepDt;

      if (!p.target && p.y <= 0.035 && Math.abs(p.x) <= 7.4) {
        p.y = 0.035;
        p.vy = Math.abs(p.vy) * p.bounce;
        p.vx *= 0.80;
        p.vz *= 0.80;
      }
    }

    // 3. Advance rings
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.life += stepDt;
      if (r.life >= r.maxLife) rings.splice(i, 1);
    }

    // 4. Age ribbon nodes
    for (const [key, slot] of ribbons.entries()) {
      for (let i = slot.nodes.length - 1; i >= 0; i--) {
        slot.nodes[i].age += stepDt;
        if (slot.nodes[i].age >= slot.nodes[i].maxAge) {
          slot.nodes.splice(i, 1);
        }
      }
      if (slot.nodes.length === 0) ribbons.delete(key);
    }

    // 5. Build GPU vertex buffer
    const view = camera.getViewMatrix();
    const eye = camera.getEyePos();
    const camRight = [view[0], view[4], view[8]];
    const camUp = [view[1], view[5], view[9]];

    let vCount = 0;

    // 5a. Rings (drawn first inside VFX)
    for (const ring of rings) {
      const t01 = ring.life / ring.maxLife;
      const rad = ring.startR + (ring.endR - ring.startR) * (1.0 - (1.0 - t01) * (1.0 - t01));
      const fade = (1.0 - t01) * (1.0 - t01);
      const { t, b } = makeBasis(ring.nx, ring.ny, ring.nz);
      const p0 = [ring.x - t[0] * rad - b[0] * rad, ring.y - t[1] * rad - b[1] * rad, ring.z - t[2] * rad - b[2] * rad];
      const p1 = [ring.x + t[0] * rad - b[0] * rad, ring.y + t[1] * rad - b[1] * rad, ring.z + t[2] * rad - b[2] * rad];
      const p2 = [ring.x + t[0] * rad + b[0] * rad, ring.y + t[1] * rad + b[1] * rad, ring.z + t[2] * rad + b[2] * rad];
      const p3 = [ring.x - t[0] * rad + b[0] * rad, ring.y - t[1] * rad + b[1] * rad, ring.z - t[2] * rad + b[2] * rad];
      vCount = writeQuad(
        vCount,
        p0, p1, p2, p3,
        [0, 0], [1, 0], [1, 1], [0, 1],
        2, t01, ring.additive,
        ring.r, ring.g, ring.b, ring.a * fade
      );
    }

    // 5b. Ribbons (camera-facing spline strips)
    for (const slot of ribbons.values()) {
      const nodes = slot.nodes;
      if (nodes.length < 2) continue;
      const nCount = nodes.length;
      const sideVecs = [];
      for (let i = 0; i < nCount; i++) {
        const prev = nodes[Math.max(0, i - 1)];
        const next = nodes[Math.min(nCount - 1, i + 1)];
        const tx = prev.x - next.x;
        const ty = prev.y - next.y;
        const tz = prev.z - next.z;
        const toEye = normalize3(eye[0] - nodes[i].x, eye[1] - nodes[i].y, eye[2] - nodes[i].z);
        let side = cross3(tx, ty, tz, toEye[0], toEye[1], toEye[2]);
        const sLen = Math.hypot(side[0], side[1], side[2]);
        side = sLen > 1e-5 ? [side[0] / sLen, side[1] / sLen, side[2] / sLen] : camUp;
        sideVecs.push(side);
      }
      for (let i = 0; i < nCount - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const u0 = i / (nCount - 1);
        const u1 = (i + 1) / (nCount - 1);
        const w0 = a.w * (1.0 - u0 * 0.85) * Math.max(0, 1.0 - a.age / a.maxAge);
        const w1 = b.w * (1.0 - u1 * 0.85) * Math.max(0, 1.0 - b.age / b.maxAge);
        const sa = sideVecs[i];
        const sb = sideVecs[i + 1];
        const p0 = [a.x - sa[0] * w0, a.y - sa[1] * w0, a.z - sa[2] * w0];
        const p1 = [b.x - sb[0] * w1, b.y - sb[1] * w1, b.z - sb[2] * w1];
        const p2 = [b.x + sb[0] * w1, b.y + sb[1] * w1, b.z + sb[2] * w1];
        const p3 = [a.x + sa[0] * w0, a.y + sa[1] * w0, a.z + sa[2] * w0];
        const fade = Math.max(0, 1.0 - a.age / a.maxAge);
        vCount = writeQuad(
          vCount,
          p0, p1, p2, p3,
          [u0, 0], [u1, 0], [u1, 1], [u0, 1],
          1, 1.0 - fade, 0.94,
          slot.color[0], slot.color[1], slot.color[2], fade * 0.95
        );
      }
    }

    // 5c. Sparks & absorb motes (velocity-stretched billboards)
    for (const p of particles) {
      const t01 = p.life / p.maxLife;
      const fade = Math.pow(1.0 - t01, 1.35);
      const speed = Math.hypot(p.vx, p.vy, p.vz);
      let axisU;
      let axisV;
      if (p.mode === 0 && speed > 0.4) {
        const vDir = [p.vx / speed, p.vy / speed, p.vz / speed];
        const toEye = normalize3(eye[0] - p.x, eye[1] - p.y, eye[2] - p.z);
        let perp = cross3(vDir[0], vDir[1], vDir[2], toEye[0], toEye[1], toEye[2]);
        const pLen = Math.hypot(perp[0], perp[1], perp[2]);
        perp = pLen > 1e-4 ? [perp[0] / pLen, perp[1] / pLen, perp[2] / pLen] : camUp;
        const lenScale = p.size * (1.0 + Math.min(speed * 0.25, 2.2) * p.stretch);
        const widScale = p.size * 0.75;
        axisU = [vDir[0] * lenScale, vDir[1] * lenScale, vDir[2] * lenScale];
        axisV = [perp[0] * widScale, perp[1] * widScale, perp[2] * widScale];
      } else {
        const sz = p.size * (1.0 - t01 * 0.35);
        axisU = [camRight[0] * sz, camRight[1] * sz, camRight[2] * sz];
        axisV = [camUp[0] * sz, camUp[1] * sz, camUp[2] * sz];
      }

      const p0 = [p.x - axisU[0] - axisV[0], p.y - axisU[1] - axisV[1], p.z - axisU[2] - axisV[2]];
      const p1 = [p.x + axisU[0] - axisV[0], p.y + axisU[1] - axisV[1], p.z + axisU[2] - axisV[2]];
      const p2 = [p.x + axisU[0] + axisV[0], p.y + axisU[1] + axisV[1], p.z + axisU[2] + axisV[2]];
      const p3 = [p.x - axisU[0] + axisV[0], p.y - axisU[1] + axisV[1], p.z - axisU[2] + axisV[2]];
      vCount = writeQuad(
        vCount,
        p0, p1, p2, p3,
        [0, 0], [1, 0], [1, 1], [0, 1],
        p.mode, t01, p.additive,
        p.r, p.g, p.b, p.a * fade
      );
    }

    lastVertCount = vCount;

    uniformData.set(frameInfo.viewProj, 0);
    uniformData[16] = eye[0];
    uniformData[17] = eye[1];
    uniformData[18] = eye[2];
    uniformData[19] = elapsed;
    device.queue.writeBuffer(uniformBuf, 0, uniformData);
    if (vCount > 0) {
      device.queue.writeBuffer(vertexBuf, 0, vertData, 0, vCount * FLOATS_PER_VERT);
    }
  }

  function encodeScenePass(pass) {
    if (lastVertCount <= 0) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, uniformBg);
    pass.setVertexBuffer(0, vertexBuf);
    pass.draw(lastVertCount);
  }

  function getStats() {
    return {
      activeParticles: particles.length,
      activeRibbons: ribbons.size,
      activeRings: rings.length,
      verticesRendered: lastVertCount,
      totalEmitted,
      drawCalls: lastVertCount > 0 ? 1 : 0,
    };
  }

  function dispose() {
    uniformBuf.destroy();
    vertexBuf.destroy();
  }

  return {
    emitDent,
    emitHit,
    emitParry,
    emitBlock,
    emitGuardCrush,
    emitLimbSever,
    emitGroundSlam,
    emitUltimate,
    emitLimbRegrow,
    emitAbsorbMotes,
    emitDash,
    sampleRibbon,
    reset,
    stepAndPrepare,
    encodeScenePass,
    getStats,
    dispose,
  };
}
