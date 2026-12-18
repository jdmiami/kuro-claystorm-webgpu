/**
 * Liquid Slip VFX & Smear Arc Instanced Renderer for CLAY-2.5D WebGL2 Engine
 * Style #04: Jingdezhen Wet Kaolin Slip
 *
 * All impact smears, droplets, shockwaves, parry stars, and regrowth wisps render
 * in a SINGLE instanced WebGL2 draw call sampling `slipVfxAtlas` (4x2).
 */

import { mat4 } from '../engine/math3d.js';

const MAX_PARTICLES = 180;
const FLOATS_PER_INST = 13; // pos(3), size(1), rot(1), life01(1), cell(1), aspect(1), color(3), alpha(1), additive(1)

const VS_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iPos;
layout(location = 2) in vec4 iParams; // size, rot, life01, cell
layout(location = 3) in vec4 iColorA; // r, g, b, alpha
layout(location = 4) in vec2 iExtra;  // aspect, additive

uniform mat4 uViewProj;
uniform vec3 uCamRight;
uniform vec3 uCamUp;

out vec2 vUv;
out vec4 vColorA;
out float vAdditive;

void main() {
  float sz = iParams.x;
  float rot = iParams.y;
  float cell = iParams.w;
  float aspect = iExtra.x;

  float c = cos(rot);
  float s = sin(rot);
  vec2 local = vec2(aCorner.x * aspect, aCorner.y) * sz;
  vec2 rLocal = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec3 worldPos = iPos + uCamRight * rLocal.x + uCamUp * rLocal.y;

  float col = mod(floor(cell + 0.5), 4.0);
  float row = floor((cell + 0.5) / 4.0);
  vec2 uv0 = vec2(aCorner.x + 0.5, 0.5 - aCorner.y);
  vUv = vec2((col + uv0.x) * 0.25, (row + uv0.y) * 0.5);
  vColorA = iColorA;
  vAdditive = iExtra.y;

  gl_Position = uViewProj * vec4(worldPos, 1.0);
}
`;

const FS_SRC = `#version 300 es
precision mediump float;

in vec2 vUv;
in vec4 vColorA;
in float vAdditive;

uniform sampler2D uAtlas;

out vec4 outColor;

void main() {
  vec4 tex = texture(uAtlas, vUv);
  float a = tex.a * vColorA.a;
  if (a < 0.015) discard;
  vec3 col = tex.rgb * vColorA.rgb;
  // Premultiplied alpha blending handles both opaque porcelain slip & bright additive parry gleam in 1 pass!
  float srcAlpha = mix(a, a * 0.28, vAdditive);
  vec3 outRgb = mix(col * a, col * a * 1.45, vAdditive);
  outColor = vec4(outRgb, srcAlpha);
}
`;

// Sprite cell indices inside 4x2 slipVfxAtlas
const CELL_SMEAR = 0;
const CELL_SPLASH = 1;
const CELL_DROPS = 2;
const CELL_RING = 3;
const CELL_STAR = 4;
const CELL_SWIRL = 5;
const CELL_CRATER = 6;
const CELL_MIST = 7;

export function createSlipVfx25d(gl2, atlasCanvas) {
  const gl = gl2.gl;
  const program = gl2.createProgram(VS_SRC, FS_SRC, 'slipVfx25d');
  const uViewProj = gl.getUniformLocation(program, 'uViewProj');
  const uCamRight = gl.getUniformLocation(program, 'uCamRight');
  const uCamUp = gl.getUniformLocation(program, 'uCamUp');
  const uAtlas = gl.getUniformLocation(program, 'uAtlas');

  const atlasTex = gl2.createTexture2D(atlasCanvas.width, atlasCanvas.height, atlasCanvas, {
    filterMin: gl.LINEAR_MIPMAP_LINEAR,
    filterMag: gl.LINEAR,
    wrapS: gl.CLAMP_TO_EDGE,
    wrapT: gl.CLAMP_TO_EDGE,
    mipmap: true,
    flipY: false,
  });

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const quadVerts = new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]);
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const instData = new Float32Array(MAX_PARTICLES * FLOATS_PER_INST);
  const instBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
  gl.bufferData(gl.ARRAY_BUFFER, instData.byteLength, gl.DYNAMIC_DRAW);

  const stride = FLOATS_PER_INST * 4;
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 0);
  gl.vertexAttribDivisor(1, 1);

  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 12);
  gl.vertexAttribDivisor(2, 1);

  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 28);
  gl.vertexAttribDivisor(3, 1);

  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, 44);
  gl.vertexAttribDivisor(4, 1);

  gl.bindVertexArray(null);

  const pool = [];
  for (let i = 0; i < MAX_PARTICLES; i++) {
    pool.push({
      active: false,
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      grav: 0,
      drag: 0,
      size0: 0.4,
      size1: 0.8,
      rot: 0,
      rotVel: 0,
      age: 0,
      life: 0.35,
      cell: 0,
      aspect: 1.0,
      r: 0.9, g: 0.95, b: 0.93,
      alpha0: 0.95,
      additive: 0.0,
    });
  }
  let cursor = 0;
  let activeCount = 0;
  let totalEmitted = 0;

  // Dynamic light flashes fed back to 2D stage normal relighting!
  const flashLights = [];
  const vpMat = mat4.create();

  function alloc(cfg) {
    const p = pool[cursor];
    cursor = (cursor + 1) % MAX_PARTICLES;
    p.active = true;
    p.x = cfg.pos[0]; p.y = cfg.pos[1]; p.z = cfg.pos[2] ?? 0.12;
    p.vx = cfg.vel ? cfg.vel[0] : 0;
    p.vy = cfg.vel ? cfg.vel[1] : 0;
    p.vz = cfg.vel ? cfg.vel[2] : 0;
    p.grav = cfg.grav ?? 0;
    p.drag = cfg.drag ?? 2.2;
    p.size0 = cfg.size0 ?? 0.45;
    p.size1 = cfg.size1 ?? 0.95;
    p.rot = cfg.rot ?? 0;
    p.rotVel = cfg.rotVel ?? 0;
    p.age = 0;
    p.life = cfg.life ?? 0.28;
    p.cell = cfg.cell ?? CELL_SPLASH;
    p.aspect = cfg.aspect ?? 1.0;
    const col = cfg.color || [0.92, 0.96, 0.94];
    p.r = col[0]; p.g = col[1]; p.b = col[2];
    p.alpha0 = cfg.alpha ?? 0.95;
    p.additive = cfg.additive ?? 0.0;
    totalEmitted += 1;
  }

  function pushLight(pos, color, intensity, radius, life) {
    flashLights.push({
      x: pos[0], y: pos[1], z: pos[2] ?? 0.5,
      r: color[0], g: color[1], b: color[2],
      intensity,
      radius,
      age: 0,
      life,
    });
    if (flashLights.length > 4) flashLights.shift();
  }

  function emitSmearArc({ pos, dirX = 1, limb = 'lArm', charged = false, color = [0.92, 0.96, 0.94] } = {}) {
    if (!pos) return;
    const baseRot = dirX >= 0 ? (limb === 'lLeg' || limb === 'rLeg' ? 0.35 : -0.18) : (Math.PI - (limb === 'lLeg' || limb === 'rLeg' ? 0.35 : -0.18));
    // Primary curved liquid celadon slip-whip smear trailing the attacking limb!
    alloc({
      pos: [pos[0] - dirX * 0.14, pos[1] + 0.04, 0.18],
      vel: [dirX * 1.4, limb === 'butt' ? -0.4 : 0.25, 0],
      drag: 4.0,
      size0: charged ? 1.15 : 0.72,
      size1: charged ? 1.75 : 1.05,
      rot: baseRot,
      rotVel: dirX * (charged ? -1.4 : -2.1),
      life: charged ? 0.24 : 0.16,
      cell: CELL_SMEAR,
      aspect: 1.55,
      color,
      alpha: charged ? 0.98 : 0.88,
    });
    // Cobalt trailing droplets
    alloc({
      pos: [pos[0], pos[1] + 0.06, 0.22],
      vel: [dirX * 2.2, 0.9, 0.1],
      grav: -6.5,
      size0: charged ? 0.65 : 0.42,
      size1: charged ? 1.05 : 0.68,
      rot: Math.random() * 6.28,
      rotVel: dirX * 1.2,
      life: charged ? 0.32 : 0.22,
      cell: CELL_DROPS,
      color: [0.85, 0.94, 0.98],
      alpha: 0.92,
    });
    if (charged) {
      pushLight(pos, [0.22, 0.50, 0.92], 1.15, 3.2, 0.22);
    }
  }

  function emitDent({ pos, dir = [1, 0.2, 0], color = [0.88, 0.93, 0.91] } = {}) {
    if (!pos) return;
    const dx = dir[0] || 1;
    // Crisp crater puff + localized cobalt ring ripple (light punch stays cohesive!)
    alloc({
      pos: [pos[0], pos[1], 0.26],
      vel: [dx * 0.4, 0.15, 0],
      drag: 5.5,
      size0: 0.34,
      size1: 0.72,
      rot: Math.random() * 6.28,
      life: 0.28,
      cell: CELL_CRATER,
      color,
      alpha: 0.82,
    });
    alloc({
      pos: [pos[0], pos[1], 0.28],
      size0: 0.22,
      size1: 0.62,
      life: 0.18,
      cell: CELL_RING,
      color: [0.75, 0.88, 0.98],
      alpha: 0.72,
    });
    pushLight(pos, [0.78, 0.90, 0.96], 0.85, 2.5, 0.15);
  }

  function emitHit({ pos, dir = [1, 0.2, 0], charged = false, color = [0.88, 0.93, 0.91] } = {}) {
    if (!pos) return;
    const dx = dir[0] || 1;
    // Dynamic porcelain liquid splash burst matching Style #04 punch!
    alloc({
      pos: [pos[0], pos[1], 0.30],
      vel: [dx * 0.6, 0.25, 0],
      drag: 3.5,
      size0: charged ? 0.92 : 0.58,
      size1: charged ? 1.85 : 1.18,
      rot: (dx >= 0 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.6,
      rotVel: dx * 1.4,
      life: charged ? 0.34 : 0.24,
      cell: CELL_SPLASH,
      color,
      alpha: 0.98,
    });
    // Scattered flying cobalt + celadon beads
    const burst = charged ? 4 : 2;
    for (let i = 0; i < burst; i++) {
      alloc({
        pos: [pos[0], pos[1], 0.32],
        vel: [dx * (1.8 + Math.random() * 2.8), 1.4 + Math.random() * 2.4, (Math.random() - 0.5) * 0.8],
        grav: -9.0,
        drag: 1.2,
        size0: charged ? 0.55 : 0.38,
        size1: charged ? 1.15 : 0.78,
        rot: Math.random() * 6.28,
        rotVel: (Math.random() - 0.5) * 4.0,
        life: charged ? 0.45 : 0.32,
        cell: CELL_DROPS,
        color: i % 2 === 0 ? [0.95, 0.98, 0.97] : [0.22, 0.48, 0.86],
        alpha: 0.95,
      });
    }
    alloc({
      pos: [pos[0], pos[1], 0.34],
      size0: 0.32,
      size1: charged ? 1.45 : 0.88,
      life: 0.22,
      cell: CELL_RING,
      color: [0.82, 0.92, 0.96],
      alpha: 0.88,
    });
    pushLight(pos, charged ? [0.26, 0.56, 0.98] : [0.85, 0.94, 0.96], charged ? 2.1 : 1.2, charged ? 4.8 : 3.2, 0.22);
  }

  function emitParry({ pos } = {}) {
    if (!pos) return;
    alloc({
      pos: [pos[0], pos[1], 0.36],
      size0: 0.55,
      size1: 1.95,
      rot: 0.15,
      rotVel: 2.2,
      life: 0.26,
      cell: CELL_STAR,
      color: [0.95, 0.99, 1.0],
      alpha: 1.0,
      additive: 1.0,
    });
    alloc({
      pos: [pos[0], pos[1], 0.34],
      size0: 0.36,
      size1: 2.1,
      life: 0.32,
      cell: CELL_RING,
      color: [0.22, 0.56, 0.98],
      alpha: 0.96,
      additive: 0.6,
    });
    pushLight(pos, [0.38, 0.68, 1.0], 2.4, 5.2, 0.28);
  }

  function emitSever({ pos, color = [0.88, 0.93, 0.91] } = {}) {
    if (!pos) return;
    emitHit({ pos, dir: [Math.random() > 0.5 ? 1 : -1, 0.5, 0], charged: true, color });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      alloc({
        pos: [pos[0], pos[1], 0.32],
        vel: [Math.cos(a) * 2.4, 2.2 + Math.sin(a) * 1.4, 0.2],
        grav: -8.5,
        drag: 1.0,
        size0: 0.45,
        size1: 0.95,
        rot: Math.random() * 6.28,
        life: 0.52,
        cell: i % 2 === 0 ? CELL_SPLASH : CELL_DROPS,
        color: i % 3 === 0 ? [0.22, 0.48, 0.86] : color,
        alpha: 0.96,
      });
    }
    pushLight(pos, [0.18, 0.46, 0.92], 2.4, 5.5, 0.32);
  }

  function emitGroundSlam({ pos, color = [0.88, 0.93, 0.91] } = {}) {
    if (!pos) return;
    for (let i = 0; i < 5; i++) {
      const side = i - 2;
      alloc({
        pos: [pos[0] + side * 0.28, 0.14, 0.24],
        vel: [side * 2.0, 2.6 + Math.random() * 1.4, 0],
        grav: -9.5,
        size0: 0.42,
        size1: 1.15,
        rot: side * 0.4,
        life: 0.42,
        cell: i % 2 === 0 ? CELL_SPLASH : CELL_MIST,
        color,
        alpha: 0.88,
      });
    }
    alloc({
      pos: [pos[0], 0.18, 0.26],
      size0: 0.65,
      size1: 2.8,
      aspect: 2.2,
      life: 0.36,
      cell: CELL_RING,
      color: [0.86, 0.93, 0.92],
      alpha: 0.86,
    });
    pushLight(pos, [0.76, 0.88, 0.94], 1.8, 4.5, 0.26);
  }

  function emitAbsorbMotes({ pos, color = [0.82, 0.90, 0.88] } = {}) {
    if (!pos) return;
    alloc({
      pos: [pos[0] + (Math.random() - 0.5) * 0.5, pos[1] + 0.25, 0.28],
      vel: [(Math.random() - 0.5) * 0.5, 1.35, 0],
      drag: 1.5,
      size0: 0.35,
      size1: 0.72,
      rot: Math.random() * 6.28,
      rotVel: 5.5,
      life: 0.42,
      cell: CELL_SWIRL,
      color,
      alpha: 0.88,
    });
  }

  function emitUltimate({ pos, color = [0.90, 0.95, 0.93] } = {}) {
    if (!pos) return;
    alloc({
      pos: [pos[0], pos[1] + 1.0, 0.36],
      size0: 0.9,
      size1: 4.4,
      life: 0.52,
      cell: CELL_RING,
      color: [0.18, 0.48, 0.92],
      alpha: 0.95,
      additive: 0.5,
    });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      alloc({
        pos: [pos[0], pos[1] + 1.0, 0.34],
        vel: [Math.cos(a) * 4.4, Math.sin(a) * 3.8, 0],
        drag: 2.2,
        size0: 0.7,
        size1: 1.65,
        rot: a,
        life: 0.46,
        cell: i % 2 === 0 ? CELL_SMEAR : CELL_SPLASH,
        color: i % 3 === 0 ? [0.22, 0.52, 0.94] : color,
        alpha: 0.96,
      });
    }
    pushLight([pos[0], pos[1] + 1.0, 0.8], [0.24, 0.56, 1.0], 2.8, 7.0, 0.42);
  }

  function reset() {
    for (const p of pool) p.active = false;
    flashLights.length = 0;
    activeCount = 0;
  }

  function stepAndPrepare(dt) {
    let count = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = pool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      const t = p.age / p.life;
      p.vy += p.grav * dt;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy *= damp;
      p.vz *= damp;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rot += p.rotVel * dt;

      const easeOut = 1 - Math.pow(1 - t, 2.2);
      const size = p.size0 + (p.size1 - p.size0) * easeOut;
      const alpha = p.alpha0 * (t < 0.14 ? t / 0.14 : Math.max(0, 1 - (t - 0.14) / 0.86));

      const o = count * FLOATS_PER_INST;
      instData[o + 0] = p.x;
      instData[o + 1] = p.y;
      instData[o + 2] = p.z;
      instData[o + 3] = size;
      instData[o + 4] = p.rot;
      instData[o + 5] = t;
      instData[o + 6] = p.cell;
      instData[o + 7] = p.r;
      instData[o + 8] = p.g;
      instData[o + 9] = p.b;
      instData[o + 10] = alpha;
      instData[o + 11] = p.aspect;
      instData[o + 12] = p.additive;
      count += 1;
    }
    activeCount = count;

    for (let i = flashLights.length - 1; i >= 0; i--) {
      flashLights[i].age += dt;
      if (flashLights[i].age >= flashLights[i].life) flashLights.splice(i, 1);
    }

    if (activeCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, instData.subarray(0, activeCount * FLOATS_PER_INST));
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
  }

  function encodeScenePass(viewMat, projMat) {
    if (activeCount === 0) return;
    mat4.multiply(vpMat, projMat, viewMat);

    const right = [viewMat[0], viewMat[4], viewMat[8]];
    const up = [viewMat[1], viewMat[5], viewMat[9]];

    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProj, false, vpMat);
    gl.uniform3fv(uCamRight, right);
    gl.uniform3fv(uCamUp, up);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlasTex);
    gl.uniform1i(uAtlas, 0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);

    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, activeCount);
    gl2.trackDrawCall(1);
    gl.bindVertexArray(null);

    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  function getDynamicLights() {
    return flashLights.map((fl) => ({
      x: fl.x, y: fl.y, z: fl.z,
      r: fl.r, g: fl.g, b: fl.b,
      intensity: fl.intensity * Math.max(0, 1 - fl.age / fl.life),
      radius: fl.radius,
    }));
  }

  return {
    emitSmearArc,
    emitHit,
    emitDent,
    emitParry,
    emitSever,
    emitAbsorbMotes,
    emitUltimate,
    emitGroundSlam,
    reset,
    stepAndPrepare,
    encodeScenePass,
    getDynamicLights,
    getStats() {
      return {
        activeParticles: activeCount,
        totalEmitted,
        maxParticles: MAX_PARTICLES,
        flashLights: flashLights.length,
      };
    },
  };
}
