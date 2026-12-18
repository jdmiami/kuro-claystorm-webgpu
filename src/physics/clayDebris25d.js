/**
 * Instanced Wet Kaolin Debris & Severed Limb Rigid-Body Pool for CLAY-2.5D Engine
 * Style #04: Jingdezhen Wet Kaolin Slip
 *
 * Renders up to 96 organic sculpted clay wads & tumbling severed limbs in a
 * SINGLE instanced WebGL2 draw call using the Wet Kaolin MatCap shader,
 * Z-tested cleanly against fighter sprites' gl_FragDepth!
 */

import { mat4 } from '../engine/math3d.js';

const MAX_WADS = 96;
const FLOATS_PER_INST = 13; // pos(3), scale(3), rot(3), color(3), wetOrLimb(1)

const VS_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 iPos;
layout(location = 3) in vec3 iScale;
layout(location = 4) in vec3 iRot;
layout(location = 5) in vec4 iColW; // rgb + wetFlag

uniform mat4 uViewProj;
uniform mat4 uView;

out vec3 vNormalW;
out vec3 vNormalV;
out vec3 vWorldPos;
out vec3 vColor;
out float vWet;

mat3 rotXYZ(vec3 r) {
  float cx = cos(r.x), sx = sin(r.x);
  float cy = cos(r.y), sy = sin(r.y);
  float cz = cos(r.z), sz = sin(r.z);
  mat3 mx = mat3(1.0,0.0,0.0, 0.0,cx,sx, 0.0,-sx,cx);
  mat3 my = mat3(cy,0.0,-sy, 0.0,1.0,0.0, sy,0.0,cy);
  mat3 mz = mat3(cz,sz,0.0, -sz,cz,0.0, 0.0,0.0,1.0);
  return my * mx * mz;
}

void main() {
  mat3 R = rotXYZ(iRot);
  vec3 lp = aPos * iScale;
  vec3 wp = iPos + R * lp;
  vec3 wn = normalize(R * (aNorm / max(iScale, vec3(0.02))));
  vWorldPos = wp;
  vNormalW = wn;
  vNormalV = normalize((uView * vec4(wn, 0.0)).xyz);
  vColor = iColW.rgb;
  vWet = iColW.w;
  gl_Position = uViewProj * vec4(wp, 1.0);
}
`;

const FS_SRC = `#version 300 es
precision mediump float;

in vec3 vNormalW;
in vec3 vNormalV;
in vec3 vWorldPos;
in vec3 vColor;
in float vWet;

uniform sampler2D uMatCap;
uniform vec3 uSunDir;
uniform vec3 uKeyColor;
uniform vec3 uAmbient;
uniform vec3 uCamPos;

out vec4 outColor;

void main() {
  vec3 N = normalize(vNormalW);
  vec3 NV = normalize(vNormalV);
  vec3 V = normalize(uCamPos - vWorldPos);

  vec2 mcUv = vec2(NV.x * 0.49 + 0.5, 0.5 - NV.y * 0.49);
  vec3 mc = texture(uMatCap, clamp(mcUv, 0.02, 0.98)).rgb;

  // Marbled cobalt vein accent on torn wet wads
  float vein = pow(max(0.0, sin(vWorldPos.x * 16.0 + vWorldPos.y * 11.0 + vWorldPos.z * 9.0)), 6.0) * 0.55;
  vec3 baseCol = mix(vColor, vec3(0.10, 0.31, 0.58), vein * (0.35 + vWet * 0.4));

  float ndl = max(dot(N, normalize(uSunDir)), 0.0);
  vec3 H = normalize(normalize(uSunDir) + V);
  float spec = pow(max(dot(N, H), 0.0), 48.0) * (0.55 + vWet * 0.45);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.34;

  vec3 lit = baseCol * (uAmbient + uKeyColor * ndl * 0.65) * (0.55 + mc * 0.62) + vec3(spec) * uKeyColor + vec3(0.76, 0.88, 0.86) * rim;
  outColor = vec4(lit, 1.0);
}
`;

// Build organic sculpted faceted clay wad (~48 triangles)
function buildWadGeometry() {
  // Low-poly subdivided octahedron warped subtly so lumps look torn & hand-pinched
  const t = (1 + Math.sqrt(5)) / 2;
  const baseV = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const faces = [
    [0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],
    [1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],
    [3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],
    [4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1],
  ];
  // 20*4 = 80 tris or keep icosahedron at 20 tris? 1-step refine -> 80 tris, wait 48 tris = lat/lon 6x4 = 48 tris!
  // Actually a 6-segment x 4-ring sculpted lathe gives exact 48 triangles and organic pinched asymmetry.
  const positions = [];
  const normals = [];
  const indices = [];
  const rings = 4;
  const segs = 6;
  const grid = [];

  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    const row = [];
    for (let s = 0; s <= segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      const organic = 1.0 + 0.14 * Math.sin(theta * 2.0 + phi * 2.0) + 0.09 * Math.cos(theta * 3.0 - phi);
      const x = Math.sin(phi) * Math.cos(theta) * organic;
      const y = Math.cos(phi) * organic;
      const z = Math.sin(phi) * Math.sin(theta) * organic;
      const idx = positions.length / 3;
      positions.push(x, y, z);
      const l = Math.hypot(x, y, z) || 1;
      normals.push(x / l, y / l, z / l);
      row.push(idx);
    }
    grid.push(row);
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = grid[r][s];
      const b = grid[r][s + 1];
      const c = grid[r + 1][s];
      const d = grid[r + 1][s + 1];
      indices.push(a, c, b, b, c, d);
    }
  }
  void baseV; void faces;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

export function createClayDebris25d(gl2, matCapTex, events = {}) {
  const gl = gl2.gl;
  const program = gl2.createProgram(VS_SRC, FS_SRC, 'clayDebris25d');
  const uViewProj = gl.getUniformLocation(program, 'uViewProj');
  const uView = gl.getUniformLocation(program, 'uView');
  const uMatCap = gl.getUniformLocation(program, 'uMatCap');
  const uSunDir = gl.getUniformLocation(program, 'uSunDir');
  const uKeyColor = gl.getUniformLocation(program, 'uKeyColor');
  const uAmbient = gl.getUniformLocation(program, 'uAmbient');
  const uCamPos = gl.getUniformLocation(program, 'uCamPos');

  const geom = buildWadGeometry();
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const posBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

  const normBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
  gl.bufferData(gl.ARRAY_BUFFER, geom.normals, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

  const idxBuf = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);

  const instData = new Float32Array(MAX_WADS * FLOATS_PER_INST);
  const instBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
  gl.bufferData(gl.ARRAY_BUFFER, instData.byteLength, gl.DYNAMIC_DRAW);

  const stride = FLOATS_PER_INST * 4;
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 0);
  gl.vertexAttribDivisor(2, 1);

  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 3, gl.FLOAT, false, stride, 12);
  gl.vertexAttribDivisor(3, 1);

  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 3, gl.FLOAT, false, stride, 24);
  gl.vertexAttribDivisor(4, 1);

  gl.enableVertexAttribArray(5);
  gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, 36);
  gl.vertexAttribDivisor(5, 1);

  gl.bindVertexArray(null);

  const wads = [];
  for (let i = 0; i < MAX_WADS; i++) {
    wads.push({
      active: false,
      x: 0, y: 0, z: 0,
      vx: 0, vy: 0, vz: 0,
      rx: 0, ry: 0, rz: 0,
      rvx: 0, rvy: 0, rvz: 0,
      sx: 0.08, sy: 0.08, sz: 0.08,
      baseSy: 0.08,
      squash: 1.0,
      r: 0.85, g: 0.91, b: 0.88,
      wet: 0.85,
      settled: false,
      isLimb: false,
      mass: 2.0,
      age: 0,
    });
  }
  let cursor = 0;
  let activeCount = 0;
  let lastSeverCount = 0;
  let obstacleCount = 0;
  const vpMat = mat4.create();

  function allocWad(opts) {
    const w = wads[cursor];
    cursor = (cursor + 1) % MAX_WADS;
    w.active = true;
    w.x = opts.pos[0]; w.y = Math.max(0.08, opts.pos[1]); w.z = opts.pos[2] ?? 0;
    w.vx = opts.vel[0]; w.vy = opts.vel[1]; w.vz = opts.vel[2] ?? 0;
    w.rx = Math.random() * 6.28; w.ry = Math.random() * 6.28; w.rz = Math.random() * 6.28;
    w.rvx = (Math.random() - 0.5) * 9.0;
    w.rvy = (Math.random() - 0.5) * 9.0;
    w.rvz = (Math.random() - 0.5) * 9.0;
    w.sx = opts.scale[0]; w.sy = opts.scale[1]; w.sz = opts.scale[2];
    w.baseSy = w.sy;
    w.squash = 1.0;
    const c = opts.color || [0.88, 0.93, 0.91];
    w.r = c[0]; w.g = c[1]; w.b = c[2];
    w.wet = opts.wet ?? 0.92;
    w.settled = false;
    w.isLimb = Boolean(opts.isLimb);
    w.mass = opts.mass ?? 2.2;
    w.age = 0;
    return w;
  }

  function spawnRubbleBurst(pos, dir = [1, 0.35, 0], count = 8, colorRgb = [0.88, 0.93, 0.91], speedScale = 1.0) {
    const n = Math.min(20, Math.max(1, count | 0));
    for (let i = 0; i < n; i++) {
      const spreadX = (Math.random() - 0.35) * 2.8 + (dir[0] || 1) * 2.6;
      const spreadY = 1.6 + Math.random() * 3.4 + Math.max(0, dir[1] || 0) * 1.4;
      const spreadZ = (Math.random() - 0.5) * 2.4;
      const rad = 0.055 + Math.random() * 0.068;
      // Slight tint variation: some pure celadon, some cobalt-streaked chunks
      const isCobalt = i % 4 === 0;
      const col = isCobalt ? [0.16, 0.42, 0.78] : colorRgb;
      allocWad({
        pos: [
          pos[0] + (Math.random() - 0.5) * 0.16,
          pos[1] + (Math.random() - 0.5) * 0.16,
          (pos[2] ?? 0) + (Math.random() - 0.5) * 0.16,
        ],
        vel: [spreadX * speedScale, spreadY * speedScale, spreadZ * speedScale],
        scale: [rad * (0.85 + Math.random() * 0.5), rad * (0.75 + Math.random() * 0.4), rad * (0.8 + Math.random() * 0.5)],
        color: col,
        wet: 0.95,
        mass: 2.4,
      });
    }
  }

  function spawnSeveredLimb(pos, dirX = 1, limb = 'lArm', victimColor = [0.88, 0.93, 0.91]) {
    lastSeverCount += 1;
    const scale = limb === 'head'
      ? [0.19, 0.21, 0.19]
      : limb === 'lLeg' || limb === 'rLeg'
        ? [0.11, 0.34, 0.11]
        : [0.09, 0.28, 0.09];
    allocWad({
      pos: [pos[0], Math.max(0.55, pos[1]), pos[2] ?? 0],
      vel: [dirX * (3.8 + Math.random() * 1.8), 4.6 + Math.random() * 1.5, (Math.random() - 0.5) * 1.4],
      scale,
      color: victimColor,
      wet: 1.0,
      isLimb: true,
      mass: 8.5,
    });
    spawnRubbleBurst(pos, [dirX, 0.5, 0], 10, victimColor, 1.15);
  }

  function spawnButtSlamDebris(pos, colorRgb = [0.88, 0.93, 0.91]) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rad = 0.06 + Math.random() * 0.065;
      allocWad({
        pos: [pos[0] + Math.cos(a) * 0.35, 0.12, Math.sin(a) * 0.25],
        vel: [Math.cos(a) * (3.4 + Math.random() * 1.5), 2.4 + Math.random() * 2.2, Math.sin(a) * 2.2],
        scale: [rad * 1.2, rad * 0.85, rad],
        color: i % 3 === 0 ? [0.18, 0.44, 0.80] : colorRgb,
        wet: 0.96,
        mass: 2.6,
      });
    }
  }

  function reset() {
    for (const w of wads) w.active = false;
    activeCount = 0;
    lastSeverCount = 0;
  }

  function step(dt, absorbInfos = []) {
    const g = -18.5;
    let count = 0;
    obstacleCount = 0;

    for (let i = 0; i < MAX_WADS; i++) {
      const w = wads[i];
      if (!w.active) continue;
      w.age += dt;

      // Check floor clay vacuum swirl toward absorbing fighter's hands!
      let absorbed = false;
      for (let s = 0; s < absorbInfos.length; s++) {
        const ab = absorbInfos[s];
        if (!ab || !ab.active) continue;
        const tx = ab.pos[0];
        const ty = ab.pos[1] + 0.68;
        const tz = ab.pos[2] ?? 0;
        const dx = tx - w.x;
        const dy = ty - w.y;
        const dz = tz - w.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 4.5) {
          w.settled = false;
          const pull = (12.0 / Math.max(0.45, dist));
          w.vx += (dx / Math.max(0.1, dist)) * pull * dt;
          w.vy += (dy / Math.max(0.1, dist)) * pull * dt + 2.4 * dt;
          w.vz += (dz / Math.max(0.1, dist)) * pull * dt;
          // Tangential swirl
          w.vx += -dz * 2.2 * dt;
          w.vz += dx * 2.2 * dt;
          if (dist < 0.48) {
            w.active = false;
            absorbed = true;
            events.onAbsorbWad?.(s, [w.r, w.g, w.b], [tx, ty, tz]);
            break;
          }
        }
      }
      if (absorbed) continue;

      if (!w.settled) {
        w.vy += g * dt;
        w.x += w.vx * dt;
        w.y += w.vy * dt;
        w.z += w.vz * dt;
        w.rx += w.rvx * dt;
        w.ry += w.rvy * dt;
        w.rz += w.rvz * dt;

        // Clamp within courtyard deck
        if (w.x < -7.2) { w.x = -7.2; w.vx = Math.abs(w.vx) * 0.45; }
        if (w.x > 7.2) { w.x = 7.2; w.vx = -Math.abs(w.vx) * 0.45; }
        if (w.z < -2.6) { w.z = -2.6; w.vz = Math.abs(w.vz) * 0.45; }
        if (w.z > 2.2) { w.z = 2.2; w.vz = -Math.abs(w.vz) * 0.45; }

        const floorY = w.baseSy * (w.isLimb ? 0.55 : 0.42);
        if (w.y <= floorY) {
          w.y = floorY;
          if (Math.abs(w.vy) > 1.35) {
            w.vy = -w.vy * 0.24;
            w.vx *= 0.62;
            w.vz *= 0.62;
            w.rvx *= 0.55;
            w.rvy *= 0.55;
            w.rvz *= 0.55;
            w.squash = Math.max(0.45, w.squash * 0.78);
          } else {
            w.vy = 0;
            w.vx *= 0.75;
            w.vz *= 0.75;
            if (Math.hypot(w.vx, w.vz) < 0.14) {
              w.settled = true;
              w.vx = w.vz = 0;
              w.rvx = w.rvy = w.rvz = 0;
            }
          }
        }
      } else {
        // Gently flatten settled clay wads into wet porcelain slip puddles on the flagstones
        const minSquash = w.isLimb ? 0.65 : 0.36;
        if (w.squash > minSquash) {
          w.squash = Math.max(minSquash, w.squash - dt * 0.25);
          w.y = w.baseSy * w.squash * 0.48;
        }
        if (w.isLimb) obstacleCount += 1;
      }

      const o = count * FLOATS_PER_INST;
      instData[o + 0] = w.x;
      instData[o + 1] = w.y;
      instData[o + 2] = w.z;
      const spread = 1.0 + (1.0 - w.squash) * 0.55;
      instData[o + 3] = w.sx * spread;
      instData[o + 4] = w.sy * w.squash;
      instData[o + 5] = w.sz * spread;
      instData[o + 6] = w.rx;
      instData[o + 7] = w.ry;
      instData[o + 8] = w.rz;
      instData[o + 9] = w.r;
      instData[o + 10] = w.g;
      instData[o + 11] = w.b;
      instData[o + 12] = w.wet;
      count += 1;
    }

    activeCount = count;
    if (activeCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, instData.subarray(0, activeCount * FLOATS_PER_INST));
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }
  }

  function encodeScenePass(viewMat, projMat, stageCfg, camPos) {
    if (activeCount === 0) return;
    mat4.multiply(vpMat, projMat, viewMat);

    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProj, false, vpMat);
    gl.uniformMatrix4fv(uView, false, viewMat);
    gl.uniform3fv(uSunDir, stageCfg.sunDir || [0.38, 0.84, 0.39]);
    gl.uniform3fv(uKeyColor, stageCfg.keyColor || [1.05, 1.03, 0.98]);
    gl.uniform3fv(uAmbient, stageCfg.ambient || [0.62, 0.70, 0.68]);
    gl.uniform3fv(uCamPos, camPos || [0, 2, 7]);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, matCapTex);
    gl.uniform1i(uMatCap, 0);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(vao);
    gl.drawElementsInstanced(gl.TRIANGLES, geom.indices.length, gl.UNSIGNED_SHORT, 0, activeCount);
    gl2.trackDrawCall(1);
    gl.bindVertexArray(null);
  }

  function getActiveClayClusters() {
    const clusters = [];
    for (let i = 0; i < MAX_WADS; i++) {
      const w = wads[i];
      if (!w.active) continue;
      let merged = false;
      for (const c of clusters) {
        if (Math.abs(c.x - w.x) < 1.1) {
          c.totalMass += w.mass;
          c.count += 1;
          merged = true;
          break;
        }
      }
      if (!merged) clusters.push({ x: w.x, totalMass: w.mass, count: 1 });
    }
    return clusters;
  }

  function getObstacleZones() {
    const obs = [];
    for (let i = 0; i < MAX_WADS; i++) {
      const w = wads[i];
      if (w.active && w.settled && w.isLimb) {
        obs.push({ x: w.x, radius: 0.42, cost: 2.2 });
      }
    }
    return obs;
  }

  return {
    spawnRubbleBurst,
    spawnSeveredLimb,
    spawnButtSlamDebris,
    reset,
    step,
    encodeScenePass,
    getActiveClayClusters,
    getObstacleZones,
    getStats() {
      return {
        activeBodies: activeCount,
        severedLimbs: lastSeverCount,
        settledObstacles: obstacleCount,
        maxBodies: MAX_WADS,
      };
    },
  };
}
