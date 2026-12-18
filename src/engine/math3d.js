/**
 * 3D Math Utilities & Dynamic Martial Camera Rig for KURO: CLAYSTORM (WebGPU)
 * Uses WebGPU Zero-to-One (ZO) clip-space depth [0, 1] for perspective and ortho projections.
 * Pure JS (zero DOM/GPU dependencies so Node ESM tests import directly).
 */

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

export function stepSpring(value, velocity, target, stiffness, damping, dt) {
  const safeDt = clamp(dt, 0, 0.05);
  const force = (target - value) * stiffness;
  const accel = force - velocity * damping;
  const nextVel = velocity + accel * safeDt;
  const nextVal = value + nextVel * safeDt;
  return [nextVal, nextVel];
}

export const vec3 = {
  create(x = 0, y = 0, z = 0) {
    const v = new Float32Array(3);
    v[0] = x;
    v[1] = y;
    v[2] = z;
    return v;
  },
  set(out, x, y, z) {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return out;
  },
  copy(out, a) {
    out[0] = a[0];
    out[1] = a[1];
    out[2] = a[2];
    return out;
  },
  add(out, a, b) {
    out[0] = a[0] + b[0];
    out[1] = a[1] + b[1];
    out[2] = a[2] + b[2];
    return out;
  },
  sub(out, a, b) {
    out[0] = a[0] - b[0];
    out[1] = a[1] - b[1];
    out[2] = a[2] - b[2];
    return out;
  },
  scale(out, a, s) {
    out[0] = a[0] * s;
    out[1] = a[1] * s;
    out[2] = a[2] * s;
    return out;
  },
  dot(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  },
  cross(out, a, b) {
    const ax = a[0], ay = a[1], az = a[2];
    const bx = b[0], by = b[1], bz = b[2];
    out[0] = ay * bz - az * by;
    out[1] = az * bx - ax * bz;
    out[2] = ax * by - ay * bx;
    return out;
  },
  len(a) {
    return Math.hypot(a[0], a[1], a[2]);
  },
  dist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  },
  normalize(out, a) {
    const l = Math.hypot(a[0], a[1], a[2]);
    if (l > 1e-8) {
      const inv = 1 / l;
      out[0] = a[0] * inv;
      out[1] = a[1] * inv;
      out[2] = a[2] * inv;
    } else {
      out[0] = 0;
      out[1] = 1;
      out[2] = 0;
    }
    return out;
  },
  lerp(out, a, b, t) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
    return out;
  },
  /** Exact closest distance between 3D line segments (p1,q1) and (p2,q2) for capsule hitboxes. */
  distSegToSeg(p1, q1, p2, q2) {
    const d1x = q1[0] - p1[0], d1y = q1[1] - p1[1], d1z = q1[2] - p1[2];
    const d2x = q2[0] - p2[0], d2y = q2[1] - p2[1], d2z = q2[2] - p2[2];
    const rx = p1[0] - p2[0], ry = p1[1] - p2[1], rz = p1[2] - p2[2];
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;
    let s = 0, t = 0;
    if (a <= 1e-8 && e <= 1e-8) {
      return Math.hypot(rx, ry, rz);
    }
    if (a <= 1e-8) {
      t = clamp(f / e, 0, 1);
    } else {
      const c = d1x * rx + d1y * ry + d1z * rz;
      if (e <= 1e-8) {
        s = clamp(-c / a, 0, 1);
      } else {
        const b = d1x * d2x + d1y * d2y + d1z * d2z;
        const denom = a * e - b * b;
        s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
        t = (b * s + f) / e;
        if (t < 0) {
          t = 0;
          s = clamp(-c / a, 0, 1);
        } else if (t > 1) {
          t = 1;
          s = clamp((b - c) / a, 0, 1);
        }
      }
    }
    const cx = p1[0] + d1x * s - (p2[0] + d2x * t);
    const cy = p1[1] + d1y * s - (p2[1] + d2y * t);
    const cz = p1[2] + d1z * s - (p2[2] + d2z * t);
    return Math.hypot(cx, cy, cz);
  },
};

export const mat4 = {
  create() {
    const m = new Float32Array(16);
    m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
    return m;
  },
  identity(out) {
    out.fill(0);
    out[0] = 1; out[5] = 1; out[10] = 1; out[15] = 1;
    return out;
  },
  copy(out, a) {
    out.set(a);
    return out;
  },
  /** Right-handed perspective projection mapping Z to WebGPU [0, 1]. */
  perspective(out, fovy, aspect, near, far) {
    const f = 1.0 / Math.tan(fovy * 0.5);
    const nf = 1.0 / (near - far);
    out.fill(0);
    out[0] = f / Math.max(aspect, 1e-4);
    out[5] = f;
    out[10] = far * nf;
    out[11] = -1;
    out[14] = far * near * nf;
    return out;
  },
  /** Right-handed perspective projection mapping Z to OpenGL/WebGL2 [-1, 1]. */
  perspectiveGL(out, fovy, aspect, near, far) {
    const f = 1.0 / Math.tan(fovy * 0.5);
    const nf = 1.0 / (near - far);
    out.fill(0);
    out[0] = f / Math.max(aspect, 1e-4);
    out[5] = f;
    out[10] = (far + near) * nf;
    out[11] = -1;
    out[14] = 2 * far * near * nf;
    return out;
  },
  /** Right-handed orthographic projection mapping Z to WebGPU [0, 1]. */
  ortho(out, left, right, bottom, top, near, far) {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = -2 * lr;
    out[5] = -2 * bt;
    out[10] = nf;
    out[12] = (left + right) * lr;
    out[13] = (top + bottom) * bt;
    out[14] = near * nf;
    out[15] = 1;
    return out;
  },
  lookAt(out, eye, center, up) {
    let zx = eye[0] - center[0];
    let zy = eye[1] - center[1];
    let zz = eye[2] - center[2];
    let len = Math.hypot(zx, zy, zz);
    if (len < 1e-8) { zz = 1; } else { zx /= len; zy /= len; zz /= len; }

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz);
    if (len < 1e-8) { xx = 1; xy = 0; xz = 0; } else { xx /= len; xy /= len; xz /= len; }

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    out[15] = 1;
    return out;
  },
  multiply(out, a, b) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4 + 0];
      const b1 = b[c * 4 + 1];
      const b2 = b[c * 4 + 2];
      const b3 = b[c * 4 + 3];
      out[c * 4 + 0] = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
      out[c * 4 + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
      out[c * 4 + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
      out[c * 4 + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
    }
    return out;
  },
  invert(out, a) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;

    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (Math.abs(det) < 1e-12) return mat4.identity(out);
    det = 1.0 / det;

    out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return out;
  },
  fromTRS(out, pos, rot = [0, 0, 0], scale = [1, 1, 1]) {
    const sx = scale[0], sy = scale[1], sz = scale[2];
    if (rot.length === 4) {
      const [x, y, z, w] = rot;
      const x2 = x + x, y2 = y + y, z2 = z + z;
      const xx = x * x2, xy = x * y2, xz = x * z2;
      const yy = y * y2, yz = y * z2, zz = z * z2;
      const wx = w * x2, wy = w * y2, wz = w * z2;
      out[0] = (1 - (yy + zz)) * sx;
      out[1] = (xy + wz) * sx;
      out[2] = (xz - wy) * sx;
      out[3] = 0;
      out[4] = (xy - wz) * sy;
      out[5] = (1 - (xx + zz)) * sy;
      out[6] = (yz + wx) * sy;
      out[7] = 0;
      out[8] = (xz + wy) * sz;
      out[9] = (yz - wx) * sz;
      out[10] = (1 - (xx + yy)) * sz;
      out[11] = 0;
    } else {
      const cx = Math.cos(rot[0]), sxr = Math.sin(rot[0]);
      const cy = Math.cos(rot[1]), syr = Math.sin(rot[1]);
      const cz = Math.cos(rot[2]), szr = Math.sin(rot[2]);
      out[0] = (cy * cz) * sx;
      out[1] = (cy * szr) * sx;
      out[2] = (-syr) * sx;
      out[3] = 0;
      out[4] = (sxr * syr * cz - cx * szr) * sy;
      out[5] = (sxr * syr * szr + cx * cz) * sy;
      out[6] = (sxr * cy) * sy;
      out[7] = 0;
      out[8] = (cx * syr * cz + sxr * szr) * sz;
      out[9] = (cx * syr * szr - sxr * cz) * sz;
      out[10] = (cx * cy) * sz;
      out[11] = 0;
    }
    out[12] = pos[0];
    out[13] = pos[1];
    out[14] = pos[2];
    out[15] = 1;
    return out;
  },
  transformPoint(out, m, v) {
    const x = v[0], y = v[1], z = v[2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
    out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
    out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
    out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
    return out;
  },
};

export function createCameraRig() {
  let eyeX = 0, eyeY = 2.3, eyeZ = 7.4;
  let velX = 0, velY = 0, velZ = 0;
  let tgtX = 0, tgtY = 1.2, tgtZ = 0;
  let tVelX = 0, tVelY = 0, tVelZ = 0;
  let fov = 42 * (Math.PI / 180);
  let trauma = 0;
  let reducedMotion = false;
  let lastMode = 'showcase';

  let cineActive = false;
  let cineTime = 0;
  let cineDur = 0.6;
  let cineType = 'parry';
  const cineFocus = [0, 1.2, 0];

  const viewMat = mat4.create();
  const projMat = mat4.create();
  const eyeArr = vec3.create(0, 2.3, 7.4);
  const tgtArr = vec3.create(0, 1.2, 0);
  const upArr = vec3.create(0, 1, 0);

  return {
    setReducedMotion(flag) {
      reducedMotion = Boolean(flag);
    },
    triggerShake(amount) {
      if (reducedMotion) return;
      trauma = clamp(trauma + amount, 0, 1.0);
    },
    triggerCinematic(type, focusPos, duration = 0.65) {
      if (reducedMotion && type !== 'ko') return;
      cineActive = true;
      cineType = type || 'parry';
      cineTime = 0;
      cineDur = Math.max(0.25, duration);
      cineFocus[0] = focusPos[0] ?? 0;
      cineFocus[1] = focusPos[1] ?? 1.2;
      cineFocus[2] = focusPos[2] ?? 0;
    },
    update(dt, mode, p1Pos, p2Pos, time, aspect = 16 / 9) {
      const safeDt = clamp(dt, 0.001, 0.05);
      trauma = Math.max(0, trauma - safeDt * 1.9);

      const safeAspect = clamp(Number(aspect) || (16 / 9), 0.35, 3.5);
      const narrow = clamp((1.25 - safeAspect) / (1.25 - 0.45), 0, 1);

      let goalEyeX = 0, goalEyeY = 2.35, goalEyeZ = 7.4;
      let goalTgtX = 0, goalTgtY = 1.15, goalTgtZ = 0;
      let goalFov = 42 * (Math.PI / 180);

      if (cineActive) {
        cineTime += safeDt;
        const u = clamp(cineTime / cineDur, 0, 1);
        const arc = (cineType === 'ko' ? 0.55 : 0.38) * Math.sin(u * Math.PI);
        const dist = (cineType === 'buttSlam' ? 5.2 : cineType === 'sever' ? 4.4 : 4.7) * (1 + 0.50 * narrow);
        goalTgtX = cineFocus[0];
        goalTgtY = clamp(cineFocus[1], 0.65, 2.6) - 0.28 * narrow;
        goalTgtZ = cineFocus[2];
        goalEyeX = goalTgtX + Math.sin(arc * 2.1) * dist * 0.48;
        goalEyeY = goalTgtY + (cineType === 'buttSlam' ? 1.55 : 0.62) + 0.25 * narrow;
        goalEyeZ = goalTgtZ + Math.cos(arc) * dist;
        goalFov = (36 + 10 * narrow) * (Math.PI / 180);
        if (cineTime >= cineDur) cineActive = false;
      } else if (mode === 'showcase') {
        const orbit = reducedMotion ? 0.25 : time * 0.22;
        const midX = (p1Pos[0] + p2Pos[0]) * 0.5;
        const sep = Math.abs(p1Pos[0] - p2Pos[0]);
        goalFov = (40 + 12 * narrow) * (Math.PI / 180);
        const horizHalfTan = Math.max(0.18, safeAspect * Math.tan(goalFov * 0.5));
        const baseEyeZ = (6.2 + Math.cos(orbit) * 0.85) * (1 + 0.62 * narrow);
        const minHorizZ = (sep * 0.5 + 1.45) / horizHalfTan;
        goalTgtX = midX * 0.55;
        goalTgtY = 1.22 - 0.48 * narrow;
        goalTgtZ = 0.0;
        goalEyeX = goalTgtX + Math.sin(orbit) * (3.1 * (1 - 0.35 * narrow));
        goalEyeY = 2.15 + Math.sin(orbit * 1.4) * 0.22 + 0.24 * narrow;
        goalEyeZ = Math.max(baseEyeZ, minHorizZ);
      } else {
        const midX = (p1Pos[0] + p2Pos[0]) * 0.5;
        const midY = (p1Pos[1] + p2Pos[1]) * 0.5;
        const sep = Math.abs(p1Pos[0] - p2Pos[0]);
        const zoomZ = clamp(4.75 + sep * 0.72 + midY * 0.35, 5.1, 10.4);
        goalFov = (42 + 16 * narrow) * (Math.PI / 180);
        const horizHalfTan = Math.max(0.18, safeAspect * Math.tan(goalFov * 0.5));
        const minHorizZ = (sep * 0.5 + 1.65) / horizHalfTan;
        goalTgtX = clamp(midX, -5.2, 5.2);
        goalTgtZ = 0;
        goalEyeX = goalTgtX;
        goalEyeZ = Math.max(zoomZ * (1 + 0.55 * narrow), minHorizZ);
        goalTgtY = clamp(1.12 + midY * 0.55, 0.85, 2.95) - (0.62 + Math.max(0, goalEyeZ - 10.0) * 0.035) * narrow;
        goalEyeY = 1.98 + midY * 0.42 + (goalEyeZ - 5.1) * 0.11;
      }

      if (mode !== lastMode) {
        lastMode = mode;
        eyeX = goalEyeX;
        velX = 0;
        tgtX = goalTgtX;
        tVelX = 0;
      }

      const stiff = cineActive ? 42 : 24;
      const damp = cineActive ? 11.5 : 8.5;
      [eyeX, velX] = stepSpring(eyeX, velX, goalEyeX, stiff, damp, safeDt);
      [eyeY, velY] = stepSpring(eyeY, velY, goalEyeY, stiff, damp, safeDt);
      [eyeZ, velZ] = stepSpring(eyeZ, velZ, goalEyeZ, stiff, damp, safeDt);
      [tgtX, tVelX] = stepSpring(tgtX, tVelX, goalTgtX, stiff * 1.3, damp * 1.15, safeDt);
      [tgtY, tVelY] = stepSpring(tgtY, tVelY, goalTgtY, stiff * 1.3, damp * 1.15, safeDt);
      [tgtZ, tVelZ] = stepSpring(tgtZ, tVelZ, goalTgtZ, stiff * 1.3, damp * 1.15, safeDt);
      fov = lerp(fov, goalFov, clamp(safeDt * 8, 0, 1));

      const shake = trauma * trauma * 0.24;
      const sx = shake * Math.sin(time * 53.7);
      const sy = shake * Math.cos(time * 67.3);
      const roll = reducedMotion ? 0 : shake * 0.18 * Math.sin(time * 41.2);

      vec3.set(eyeArr, eyeX + sx, Math.max(0.4, eyeY + sy), eyeZ);
      vec3.set(tgtArr, tgtX + sx * 0.35, tgtY + sy * 0.35, tgtZ);
      vec3.set(upArr, Math.sin(roll), Math.cos(roll), 0);
      mat4.lookAt(viewMat, eyeArr, tgtArr, upArr);
    },
    getViewMatrix() {
      return viewMat;
    },
    getProjMatrix(aspect) {
      return mat4.perspectiveGL(projMat, fov, aspect, 0.15, 160.0);
    },
    getProjMatrixGL(aspect) {
      return mat4.perspectiveGL(projMat, fov, aspect, 0.15, 160.0);
    },
    getEyePos() {
      return eyeArr;
    },
    getTargetPos() {
      return tgtArr;
    },
    getFov() {
      return fov;
    },
  };
}
