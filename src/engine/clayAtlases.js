/**
 * Procedural Zero-Network Texture & Diorama Atlas Baker for CLAY-2.5D Engine
 * Style #04: Jingdezhen Wet Kaolin Slip
 *
 * Generates once at boot onto offscreen <canvas> surfaces:
 *   1. Wet Kaolin MatCap sphere (256x256)
 *   2. Seamless toroidal Kaolin Detail Tile (512x512): throwing rings, cobalt veins, craze lines, wetness
 *   3. Jingdezhen 3-Layer Parallax Stage Atlases (far, mid, floor) each with albedo + Sobel normal canvas
 *   4. Liquid Slip VFX Sprite Sheet (512x256, 4x2 cells)
 */

import { STAGE_CONFIGS } from './clayConstants.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2Periodic(ix, iy, px, py, seed) {
  const x = ((ix % px) + px) % px;
  const y = ((iy % py) + py) % py;
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function tileValueNoise(u, v, freqX, freqY, seed) {
  const x = u * freqX;
  const y = v * freqY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2Periodic(ix, iy, freqX, freqY, seed);
  const n10 = hash2Periodic(ix + 1, iy, freqX, freqY, seed);
  const n01 = hash2Periodic(ix, iy + 1, freqX, freqY, seed);
  const n11 = hash2Periodic(ix + 1, iy + 1, freqX, freqY, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function tileFbm(u, v, baseFreq, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += tileValueNoise(u, v, f, f, seed + i * 97) * amp;
    norm += amp;
    f *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function deriveNormalCanvas(srcCanvas, strength = 2.4) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const src = srcCtx.getImageData(0, 0, w, h).data;
  const dstCanvas = makeCanvas(w, h);
  const dstCtx = dstCanvas.getContext('2d');
  const out = dstCtx.createImageData(w, h);
  const dst = out.data;

  const lum = (x, y) => {
    const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
    const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
    const i = (cy * w + cx) * 4;
    return (src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114) / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = lum(x - 1, y - 1);
      const t = lum(x, y - 1);
      const tr = lum(x + 1, y - 1);
      const l = lum(x - 1, y);
      const r = lum(x + 1, y);
      const bl = lum(x - 1, y + 1);
      const b = lum(x, y + 1);
      const br = lum(x + 1, y + 1);
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1.0;
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const di = (y * w + x) * 4;
      dst[di] = clampByte((nx * 0.5 + 0.5) * 255);
      dst[di + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      dst[di + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      dst[di + 3] = 255;
    }
  }
  dstCtx.putImageData(out, 0, 0);
  return dstCanvas;
}

/**
 * Wet Kaolin Porcelain MatCap (256x256)
 * Captures sunlit Jingdezhen courtyard sky reflection, dark timber horizon wrap,
 * terracotta bounce, and razor-sharp wet clearcoat specular lobes.
 */
export function buildWetKaolinMatCap(size = 256) {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = 1 - ((y + 0.5) / size) * 2;
      const r2 = nx * nx + ny * ny;
      const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, r2)));
      const rad = Math.min(1, Math.sqrt(r2));

      // Courtyard hemisphere base reflection
      const skyMask = Math.max(0, Math.min(1, (ny + 0.08) * 1.35));
      const smoothSky = skyMask * skyMask * (3 - 2 * skyMask);
      // Lower wet slate ground bounce
      let cr = 0.24 + smoothSky * 0.56;
      let cg = 0.30 + smoothSky * 0.54;
      let cb = 0.30 + smoothSky * 0.52;

      // Dark courtyard eave/timber reflection band near equator for realistic wet glaze depth
      const horizonBand = Math.exp(-Math.pow((ny + 0.06) / 0.22, 2)) * (0.45 + 0.35 * Math.abs(nx));
      cr *= 1.0 - horizonBand * 0.34;
      cg *= 1.0 - horizonBand * 0.30;
      cb *= 1.0 - horizonBand * 0.28;

      // Subtle warm kiln-brick bounce from the left side
      const warmBounce = Math.max(0, -nx * 0.7 - ny * 0.25) * (1 - smoothSky * 0.5);
      cr += warmBounce * 0.14;
      cg += warmBounce * 0.06;
      cb += warmBounce * 0.01;

      // Primary sharp wet sun-window clearcoat highlight (upper-left key)
      const lx1 = nx * 0.52 - 0.18;
      const ly1 = ny * 0.90 - 0.52;
      const specSoft = Math.exp(-(lx1 * lx1 + ly1 * ly1) * 11.0) * 0.32;
      const specSharp = Math.exp(-((nx + 0.28) * (nx + 0.28) * 32.0 + (ny - 0.56) * (ny - 0.56) * 44.0)) * 0.68;

      // Secondary crisp skylight edge streak (upper-right)
      const specRimR = Math.exp(-((nx - 0.54) * (nx - 0.54) * 38.0 + (ny - 0.36) * (ny - 0.36) * 14.0)) * 0.28;

      // Cool porcelain Fresnel rim glow
      const fresnel = Math.pow(Math.max(0, 1 - nz), 3.1) * 0.42;
      cr += specSoft * 0.98 + specSharp * 1.0 + specRimR * 0.86 + fresnel * 0.76;
      cg += specSoft * 0.99 + specSharp * 1.0 + specRimR * 0.95 + fresnel * 0.88;
      cb += specSoft * 0.96 + specSharp * 0.98 + specRimR * 0.98 + fresnel * 0.86;

      // Soft ambient contrast curve
      const idx = (y * size + x) * 4;
      const edgeDark = rad > 0.96 ? 1.0 - (rad - 0.96) * 4.0 : 1.0;
      d[idx] = clampByte(cr * 255 * Math.max(0.75, edgeDark));
      d[idx + 1] = clampByte(cg * 255 * Math.max(0.75, edgeDark));
      d[idx + 2] = clampByte(cb * 255 * Math.max(0.75, edgeDark));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Seamless Toroidal Kaolin Detail Tile (512x512)
 *   R: wheel-throwing concentric ribs + subtle organic clay ripple height
 *   G: marbled Ming-cobalt mineral vein ribbons (flowing organic marbling!)
 *   B: delicate porcelain glaze craze crackle lines
 *   A: local wetness sheen variation
 */
export function buildKaolinDetailTile(size = 512) {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Throwing wheel horizontal micro-rings modulated by periodic noise
      const nRing = tileFbm(u, v, 4, 101, 3);
      const wheelRing = 0.5 + 0.5 * Math.sin((v * 22.0 + nRing * 1.4) * Math.PI * 2);
      const chatter = tileFbm(u, v, 16, 211, 2);
      const heightR = Math.max(0, Math.min(1, 0.35 + wheelRing * 0.25 + chatter * 0.40));

      // Domain-warped flowing Ming-cobalt mineral marbling veins
      const warpX = tileFbm(u + 0.13, v + 0.29, 3, 307, 4) * 2 - 1;
      const warpY = tileFbm(u + 0.61, v + 0.07, 3, 409, 4) * 2 - 1;
      const nu = u + warpX * 0.14;
      const nv = v + warpY * 0.14;
      const waveA = Math.abs(Math.sin((nu * 2.0 + nv * 1.0 + tileFbm(nu, nv, 4, 503, 3) * 1.9) * Math.PI * 2));
      const waveB = Math.abs(Math.sin((nu * 1.0 - nv * 3.0 + tileFbm(nu + 0.4, nv, 4, 607, 3) * 1.6) * Math.PI * 2));
      const primaryVein = Math.pow(Math.max(0, 1.0 - waveA * 2.1), 1.65);
      const secondaryVein = Math.pow(Math.max(0, 1.0 - waveB * 3.5), 2.1) * 0.72;
      const veinG = Math.min(1, primaryVein + secondaryVein);

      // Porcelain craze hairlines
      const cA = Math.abs(tileFbm(u, v, 8, 709, 3) - 0.5);
      const cB = Math.abs(tileFbm(u + 0.5, v + 0.33, 12, 811, 2) - 0.5);
      const craze = Math.max(
        Math.pow(Math.max(0, 1 - cA * 26), 2.5),
        Math.pow(Math.max(0, 1 - cB * 30), 2.5) * 0.6
      );

      // Wetness gloss variation (slip streaks)
      const wetA = Math.max(0, Math.min(1, 0.72 + (tileFbm(u, v, 6, 919, 3) - 0.5) * 0.45 + veinG * 0.18));

      const idx = (y * size + x) * 4;
      d[idx] = clampByte(heightR * 255);
      d[idx + 1] = clampByte(veinG * 255);
      d[idx + 2] = clampByte(craze * 255);
      d[idx + 3] = clampByte(wetA * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function drawBrickWall(ctx, x, y, w, h, rng, baseRgb = [194, 168, 146], rows = 26, cols = 12) {
  ctx.fillStyle = `rgb(${baseRgb[0] - 28}, ${baseRgb[1] - 28}, ${baseRgb[2] - 26})`;
  ctx.fillRect(x, y, w, h);
  const rh = h / rows;
  const cw = w / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * cw * 0.5;
    for (let c = -1; c <= cols; c++) {
      const bx = x + c * cw + off;
      const by = y + r * rh;
      const sx = Math.max(x, bx);
      const ex = Math.min(x + w, bx + cw - 1.5);
      if (ex <= sx) continue;
      const shade = (rng() - 0.48) * 34;
      const soot = r > rows * 0.68 ? ((r - rows * 0.68) / (rows * 0.32)) * 22 : 0;
      const cr = clampByte(baseRgb[0] + shade - soot);
      const cg = clampByte(baseRgb[1] + shade * 0.9 - soot);
      const cb = clampByte(baseRgb[2] + shade * 0.85 - soot);
      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.fillRect(sx, by + 0.8, ex - sx, Math.max(1, rh - 1.6));
    }
  }
}

function drawClayTileRoof(ctx, x0, y0, x1, y1, ridgeLift, tileColor, darkColor, rows = 9) {
  // Draw trapezoidal tile roof polygon
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0, y1);
  ctx.lineTo(x0 + (x1 - x0) * 0.08, y0 - ridgeLift);
  ctx.lineTo(x1 - (x1 - x0) * 0.08, y0 - ridgeLift);
  ctx.lineTo(x1, y1);
  ctx.closePath();
  ctx.fillStyle = tileColor;
  ctx.fill();
  ctx.clip();

  // Horizontal tile courses
  const totalH = y1 - (y0 - ridgeLift);
  const cols = Math.max(14, Math.floor((x1 - x0) / 16));
  for (let c = 0; c <= cols; c++) {
    const t = c / cols;
    const bx = x0 + (x1 - x0) * t;
    const tx = x0 + (x1 - x0) * (0.08 + t * 0.84);
    ctx.strokeStyle = darkColor;
    ctx.lineWidth = Math.max(2, (x1 - x0) / 220);
    ctx.beginPath();
    ctx.moveTo(tx, y0 - ridgeLift);
    ctx.lineTo(bx, y1);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(224,234,228,0.16)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tx + 3, y0 - ridgeLift);
    ctx.lineTo(bx + 3, y1);
    ctx.stroke();
  }
  for (let r = 0; r < rows; r++) {
    const ry = y0 - ridgeLift + (totalH * r) / rows;
    ctx.strokeStyle = 'rgba(22,28,28,0.34)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0, ry);
    ctx.lineTo(x1, ry);
    ctx.stroke();
  }
  ctx.restore();

  // Eave fascia ridge shadow
  ctx.fillStyle = '#2A2521';
  ctx.fillRect(x0 - 4, y1 - 4, x1 - x0 + 8, 9);
  ctx.fillStyle = 'rgba(20,24,22,0.45)';
  ctx.fillRect(x0, y1 + 5, x1 - x0, 14);

  // Top ridge beam
  ctx.strokeStyle = '#383A36';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(x0 + (x1 - x0) * 0.06, y0 - ridgeLift);
  ctx.lineTo(x1 - (x1 - x0) * 0.06, y0 - ridgeLift);
  ctx.stroke();
}

function drawPorcelainVessel(ctx, cx, baseY, w, h, shape, baseHex, shadeHex, rimHex) {
  ctx.save();
  ctx.translate(cx, baseY);

  // Subtle contact shadow on shelf/table
  ctx.fillStyle = 'rgba(30,36,32,0.32)';
  ctx.beginPath();
  ctx.ellipse(0, 1, w * 0.56, 3.5, 0, 0, Math.PI * 2);
  ctx.fill();

  const grad = ctx.createLinearGradient(-w * 0.55, 0, w * 0.55, 0);
  grad.addColorStop(0.0, shadeHex);
  grad.addColorStop(0.28, baseHex);
  grad.addColorStop(0.55, rimHex);
  grad.addColorStop(0.84, baseHex);
  grad.addColorStop(1.0, shadeHex);
  ctx.fillStyle = grad;

  ctx.beginPath();
  if (shape === 'vase') {
    ctx.moveTo(-w * 0.28, 0);
    ctx.bezierCurveTo(-w * 0.58, -h * 0.32, -w * 0.52, -h * 0.65, -w * 0.16, -h * 0.78);
    ctx.lineTo(-w * 0.19, -h);
    ctx.lineTo(w * 0.19, -h);
    ctx.lineTo(w * 0.16, -h * 0.78);
    ctx.bezierCurveTo(w * 0.52, -h * 0.65, w * 0.58, -h * 0.32, w * 0.28, 0);
  } else if (shape === 'jar') {
    ctx.moveTo(-w * 0.32, 0);
    ctx.bezierCurveTo(-w * 0.56, -h * 0.28, -w * 0.56, -h * 0.76, -w * 0.28, -h * 0.92);
    ctx.lineTo(-w * 0.30, -h);
    ctx.lineTo(w * 0.30, -h);
    ctx.lineTo(w * 0.28, -h * 0.92);
    ctx.bezierCurveTo(w * 0.56, -h * 0.76, w * 0.56, -h * 0.28, w * 0.32, 0);
  } else if (shape === 'bowl') {
    ctx.moveTo(-w * 0.28, 0);
    ctx.bezierCurveTo(-w * 0.46, -h * 0.24, -w * 0.56, -h * 0.68, -w * 0.54, -h);
    ctx.lineTo(w * 0.54, -h);
    ctx.bezierCurveTo(w * 0.56, -h * 0.68, w * 0.46, -h * 0.24, w * 0.28, 0);
  } else {
    // Slip bucket with hoops
    ctx.moveTo(-w * 0.38, 0);
    ctx.lineTo(-w * 0.48, -h);
    ctx.lineTo(w * 0.48, -h);
    ctx.lineTo(w * 0.38, 0);
  }
  ctx.closePath();
  ctx.fill();

  // Rim ellipse & specular highlight strip
  ctx.strokeStyle = 'rgba(255,255,255,0.48)';
  ctx.lineWidth = Math.max(1.2, w * 0.045);
  ctx.beginPath();
  const neckW = shape === 'vase' ? w * 0.19 : shape === 'jar' ? w * 0.29 : shape === 'bowl' ? w * 0.53 : w * 0.47;
  ctx.ellipse(0, -h, neckW, 3.0, 0, 0, Math.PI * 2);
  ctx.stroke();

  if (shape === 'bucket') {
    ctx.fillStyle = '#4B5B56';
    ctx.fillRect(-w * 0.43, -h * 0.28, w * 0.86, 4);
    ctx.fillRect(-w * 0.46, -h * 0.72, w * 0.92, 4);
  } else {
    // Subtle Ming cobalt painted band on select vases
    if (shape === 'jar') {
      ctx.strokeStyle = 'rgba(26,78,148,0.48)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-w * 0.46, -h * 0.56);
      ctx.quadraticCurveTo(0, -h * 0.48, w * 0.46, -h * 0.56);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.beginPath();
    ctx.ellipse(-w * 0.14, -h * 0.48, Math.max(2, w * 0.08), Math.max(4, h * 0.24), 0.12, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawTrestleTable(ctx, x, y, w, h, rng, vessels) {
  const lx1 = x + w * 0.12;
  const lx2 = x + w * 0.84;
  // Subtle contact shadows grounding table legs on flagstones
  ctx.fillStyle = 'rgba(24,34,32,0.34)';
  ctx.beginPath();
  ctx.ellipse(x + w * 0.5, y + h + 2, w * 0.46, 8, 0, 0, Math.PI * 2);
  ctx.fill();
  // Back legs
  ctx.fillStyle = '#4E4438';
  ctx.fillRect(lx1 + 10, y + 12, 12, h - 12);
  ctx.fillRect(lx2 - 12, y + 12, 12, h - 12);

  // Lower shelf
  ctx.fillStyle = '#6B5D4D';
  ctx.fillRect(x + w * 0.08, y + h * 0.52, w * 0.84, 11);
  ctx.fillStyle = '#473D32';
  ctx.fillRect(x + w * 0.08, y + h * 0.52 + 11, w * 0.84, 4);

  // Front A-frame legs
  ctx.strokeStyle = '#7A6B57';
  ctx.lineWidth = 11;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(lx1 + 18, y + 8); ctx.lineTo(lx1 - 8, y + h);
  ctx.moveTo(lx1 + 26, y + 8); ctx.lineTo(lx1 + 52, y + h);
  ctx.moveTo(lx2 - 18, y + 8); ctx.lineTo(lx2 - 48, y + h);
  ctx.moveTo(lx2 - 10, y + 8); ctx.lineTo(lx2 + 18, y + h);
  ctx.stroke();

  // Horizontal stretcher bar
  ctx.fillStyle = '#5F5243';
  ctx.fillRect(lx1 - 2, y + h * 0.54, lx2 - lx1 + 8, 8);

  // Main wooden tabletop plank
  const plankG = ctx.createLinearGradient(0, y - 6, 0, y + 18);
  plankG.addColorStop(0, '#9B8974');
  plankG.addColorStop(0.55, '#82715D');
  plankG.addColorStop(1, '#584B3D');
  ctx.fillStyle = plankG;
  ctx.fillRect(x, y, w, 15);
  ctx.strokeStyle = 'rgba(38,30,24,0.35)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const gy = y + 2 + i * 2.1;
    ctx.beginPath();
    ctx.moveTo(x, gy);
    ctx.lineTo(x + w, gy);
    ctx.stroke();
  }

  // Vessels on tabletop
  for (const v of vessels.top) {
    drawPorcelainVessel(
      ctx,
      x + v.tx * w,
      y + 1,
      v.w,
      v.h,
      v.shape,
      v.base || '#C8D8D1',
      v.shade || '#7D958E',
      v.rim || '#ECF4F0'
    );
  }
  // Vessels on lower shelf
  for (const v of vessels.low) {
    drawPorcelainVessel(
      ctx,
      x + v.tx * w,
      y + h * 0.52 + 1,
      v.w,
      v.h,
      v.shape,
      v.base || '#B8CCC4',
      v.shade || '#688078',
      v.rim || '#E2EEE9'
    );
  }
  // Slip buckets resting beneath the table
  if (vessels.buckets) {
    for (const bx of vessels.buckets) {
      drawPorcelainVessel(ctx, x + bx * w, y + h, 38 + rng() * 6, 40 + rng() * 6, 'bucket', '#B9C7C0', '#6B7D77', '#DAE6DF');
    }
  }
}

/**
 * Generates Far, Mid (alpha props), and Floor (perspective flagstone + puddle mask)
 * canvas pairs matching Style #04 Jingdezhen Wet Kaolin Slip.
 */
export function buildJingdezhenDioramaStage(stageId = 'shrine', isMobile = false) {
  const cfg = STAGE_CONFIGS[stageId] || STAGE_CONFIGS.shrine;
  const farW = isMobile ? 1024 : 1280;
  const farH = isMobile ? 512 : 640;
  const midW = farW;
  const midH = farH;
  const floorW = isMobile ? 1024 : 1280;
  const floorH = isMobile ? 512 : 640;

  const seed = stageId === 'courtyard' ? 4042 : stageId === 'sanctum' ? 4049 : 4041;
  const rng = mulberry32(seed);

  // ---------------- FAR LAYER (courtyard sky, kilns, brick chimneys, plaster walls, roofs) ----------------
  const farAlbedo = makeCanvas(farW, farH);
  const fctx = farAlbedo.getContext('2d');
  const S = farW / 1280;

  // Sky gradient
  const skyGrad = fctx.createLinearGradient(0, 0, 0, farH * 0.62);
  skyGrad.addColorStop(0, cfg.skyTop);
  skyGrad.addColorStop(1, cfg.skyHorizon);
  fctx.fillStyle = skyGrad;
  fctx.fillRect(0, 0, farW, farH);

  // Soft overcast clouds / twilight mist
  for (let i = 0; i < 18; i++) {
    const cx = rng() * farW;
    const cy = rng() * farH * 0.34;
    const rx = (90 + rng() * 190) * S;
    const ry = (18 + rng() * 34) * S;
    fctx.fillStyle = cfg.mood === 'twilight' ? 'rgba(92,126,132,0.12)' : 'rgba(255,255,255,0.28)';
    fctx.beginPath();
    fctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    fctx.fill();
  }

  // Distant courtyard trees / foliage behind back wall
  const treeColor = cfg.mood === 'twilight' ? '#1E3130' : cfg.mood === 'overcast' ? '#58746A' : '#7D9670';
  const treeHi = cfg.mood === 'twilight' ? '#2F4644' : cfg.mood === 'overcast' ? '#779488' : '#A4BC8A';
  for (let i = 0; i < 38; i++) {
    const tx = (0.14 + rng() * 0.72) * farW;
    const ty = (0.20 + rng() * 0.16) * farH;
    const tr = (14 + rng() * 24) * S;
    fctx.fillStyle = rng() > 0.45 ? treeColor : treeHi;
    fctx.beginPath();
    fctx.arc(tx, ty, tr, 0, Math.PI * 2);
    fctx.fill();
  }

  // Distant background brick kiln chimney (center-left)
  fctx.save();
  fctx.beginPath();
  fctx.moveTo(355 * S, 240 * S);
  fctx.lineTo(368 * S, 0);
  fctx.lineTo(426 * S, 0);
  fctx.lineTo(442 * S, 240 * S);
  fctx.closePath();
  fctx.clip();
  drawBrickWall(
    fctx,
    350 * S,
    0,
    98 * S,
    245 * S,
    rng,
    cfg.mood === 'twilight' ? [96, 84, 78] : [188, 158, 134],
    22,
    6
  );
  fctx.restore();

  // Back courtyard low plaster wall & gallery roof
  const wallBase = cfg.mood === 'twilight' ? '#465454' : cfg.mood === 'overcast' ? '#BCC8CA' : '#D5D4C9';
  const wallDark = cfg.mood === 'twilight' ? '#2D3939' : cfg.mood === 'overcast' ? '#8A9AA0' : '#9E9A8C';
  fctx.fillStyle = wallBase;
  fctx.fillRect(0, 260 * S, farW, 380 * S);

  // Damp plaster weathering blotches
  for (let i = 0; i < 65; i++) {
    const wx = rng() * farW;
    const wy = (260 + rng() * 290) * S;
    const wr = (20 + rng() * 70) * S;
    const wh = (25 + rng() * 90) * S;
    fctx.fillStyle = rng() > 0.5
      ? (cfg.mood === 'twilight' ? 'rgba(20,28,28,0.22)' : 'rgba(120,115,100,0.09)')
      : (cfg.mood === 'twilight' ? 'rgba(90,110,112,0.10)' : 'rgba(235,238,232,0.16)');
    fctx.beginPath();
    fctx.ellipse(wx, wy, wr, wh, 0, 0, Math.PI * 2);
    fctx.fill();
  }

  // Far back center horizontal clay tile roof
  drawClayTileRoof(
    fctx,
    270 * S,
    185 * S,
    785 * S,
    265 * S,
    18 * S,
    cfg.mood === 'twilight' ? '#273030' : '#5E5F58',
    cfg.mood === 'twilight' ? '#161C1C' : '#323430',
    7
  );

  // Recessed shadowed alcove behind center-left
  fctx.fillStyle = cfg.mood === 'twilight' ? '#182222' : '#404642';
  fctx.fillRect(428 * S, 270 * S, 215 * S, 240 * S);
  // Subtle wooden lattice shelving inside alcove
  fctx.fillStyle = '#6B5E4E';
  for (let r = 0; r < 5; r++) {
    const sy = (305 + r * 36) * S;
    fctx.fillRect(435 * S, sy, 198 * S, 6 * S);
    for (let b = 0; b < 5; b++) {
      drawPorcelainVessel(fctx, (456 + b * 36) * S, sy, 22 * S, 17 * S, 'bowl', '#C2D2CB', '#6E827B', '#DFEBE5');
    }
  }

  // ICONIC Left Kiln Tower & Tapered Brick Chimney (signature Style #04 landmark!)
  fctx.save();
  fctx.beginPath();
  fctx.moveTo(150 * S, 250 * S);
  fctx.lineTo(192 * S, 0);
  fctx.lineTo(318 * S, 0);
  fctx.lineTo(342 * S, 250 * S);
  fctx.closePath();
  fctx.clip();
  drawBrickWall(
    fctx,
    146 * S,
    0,
    200 * S,
    255 * S,
    rng,
    cfg.mood === 'twilight' ? [102, 82, 72] : cfg.mood === 'overcast' ? [154, 146, 140] : [192, 162, 138],
    24,
    8
  );
  // Brick shadow edge on left side of chimney
  const chSh = fctx.createLinearGradient(150 * S, 0, 342 * S, 0);
  chSh.addColorStop(0, 'rgba(30,22,18,0.42)');
  chSh.addColorStop(0.55, 'rgba(0,0,0,0)');
  chSh.addColorStop(1, 'rgba(255,248,236,0.16)');
  fctx.fillStyle = chSh;
  fctx.fillRect(146 * S, 0, 200 * S, 255 * S);
  fctx.restore();

  // Wide lower brick kiln oven body grounded solidly to farH
  drawBrickWall(
    fctx,
    132 * S,
    248 * S,
    218 * S,
    farH - 248 * S,
    rng,
    cfg.mood === 'twilight' ? [90, 72, 62] : cfg.mood === 'overcast' ? [142, 136, 132] : [178, 149, 126],
    26,
    9
  );
  // Arched firing kiln firebox mouth grounded down to plinth
  fctx.save();
  fctx.beginPath();
  fctx.arc(240 * S, 468 * S, 54 * S, Math.PI, 0, false);
  fctx.lineTo(294 * S, farH - 6 * S);
  fctx.lineTo(186 * S, farH - 6 * S);
  fctx.closePath();
  if (cfg.mood === 'sanctum' || cfg.mood === 'twilight') {
    const fg = fctx.createRadialGradient(240 * S, 560 * S, 12 * S, 240 * S, 520 * S, 108 * S);
    fg.addColorStop(0, '#FFD48C');
    fg.addColorStop(0.45, '#E27A34');
    fg.addColorStop(1, '#26140C');
    fctx.fillStyle = fg;
  } else {
    const fg = fctx.createRadialGradient(240 * S, 558 * S, 10 * S, 240 * S, 524 * S, 96 * S);
    fg.addColorStop(0, '#3C3028');
    fg.addColorStop(1, '#171311');
    fctx.fillStyle = fg;
  }
  fctx.fill();
  // Firebox brick voussoir arch ring
  fctx.strokeStyle = cfg.mood === 'twilight' ? '#58443A' : '#8A6F58';
  fctx.lineWidth = 12 * S;
  fctx.beginPath();
  fctx.arc(240 * S, 468 * S, 56 * S, Math.PI, 0, false);
  fctx.stroke();
  fctx.strokeStyle = cfg.mood === 'twilight' ? '#2A1F1B' : '#524034';
  fctx.lineWidth = 3 * S;
  fctx.beginPath();
  fctx.arc(240 * S, 468 * S, 62 * S, Math.PI, 0, false);
  fctx.stroke();
  // Vertical soot-stained jambs down to floor
  fctx.fillStyle = cfg.mood === 'twilight' ? '#4C3A32' : '#7C624D';
  fctx.fillRect(178 * S, 468 * S, 12 * S, farH - 468 * S);
  fctx.fillRect(290 * S, 468 * S, 12 * S, farH - 468 * S);
  fctx.restore();

  // Right Gabled Workshop Wing (sunlit plaster wall grounded to farH + shadowed eaves + curved barrel tiles)
  const rightPlaster = cfg.mood === 'twilight' ? '#364544' : cfg.mood === 'overcast' ? '#B2C0C4' : '#D0CFC0';
  fctx.fillStyle = rightPlaster;
  fctx.beginPath();
  fctx.moveTo(672 * S, 198 * S);
  fctx.lineTo(848 * S, 86 * S);
  fctx.lineTo(1280 * S, 212 * S);
  fctx.lineTo(1280 * S, farH);
  fctx.lineTo(672 * S, farH);
  fctx.closePath();
  fctx.fill();

  // Warm shadowed plaster band directly beneath the right roof overhang
  fctx.save();
  fctx.fillStyle = cfg.mood === 'twilight' ? 'rgba(14,22,22,0.52)' : 'rgba(66,58,48,0.28)';
  fctx.beginPath();
  fctx.moveTo(672 * S, 198 * S);
  fctx.lineTo(848 * S, 86 * S);
  fctx.lineTo(1280 * S, 212 * S);
  fctx.lineTo(1280 * S, 256 * S);
  fctx.lineTo(848 * S, 128 * S);
  fctx.lineTo(672 * S, 238 * S);
  fctx.closePath();
  fctx.fill();
  fctx.restore();

  // Subtle exposed brick patches on right plaster wall
  drawBrickWall(
    fctx,
    785 * S,
    272 * S,
    185 * S,
    82 * S,
    rng,
    cfg.mood === 'twilight' ? [82, 74, 68] : [178, 152, 134],
    6,
    8
  );

  // Curved barrel clay roof tiles & dark weathered timber eaves on right wing (replaces flat grey beam)
  fctx.save();
  fctx.beginPath();
  fctx.moveTo(646 * S, 196 * S);
  fctx.lineTo(848 * S, 58 * S);
  fctx.lineTo(1280 * S, 198 * S);
  fctx.lineTo(1280 * S, 0);
  fctx.lineTo(646 * S, 0);
  fctx.closePath();
  fctx.clip();
  drawClayTileRoof(
    fctx,
    644 * S,
    0,
    1288 * S,
    202 * S,
    22 * S,
    cfg.mood === 'twilight' ? '#242D2E' : '#57584F',
    cfg.mood === 'twilight' ? '#121819' : '#2C2F2B',
    9
  );
  fctx.restore();

  // Dark weathered timber eave soffit, fascia & exposed rafter tails
  const eaveWood = cfg.mood === 'twilight' ? '#221E1B' : '#4A3D31';
  const eaveHi = cfg.mood === 'twilight' ? '#36302B' : '#6D5B49';
  fctx.strokeStyle = eaveWood;
  fctx.lineWidth = 14 * S;
  fctx.lineCap = 'square';
  fctx.beginPath();
  fctx.moveTo(646 * S, 198 * S);
  fctx.lineTo(848 * S, 68 * S);
  fctx.lineTo(1280 * S, 206 * S);
  fctx.stroke();
  fctx.strokeStyle = eaveHi;
  fctx.lineWidth = 3.5 * S;
  fctx.beginPath();
  fctx.moveTo(648 * S, 193 * S);
  fctx.lineTo(848 * S, 63 * S);
  fctx.lineTo(1280 * S, 201 * S);
  fctx.stroke();
  // Repeating rafter tail blocks under eave overhang
  fctx.fillStyle = cfg.mood === 'twilight' ? '#181513' : '#382E24';
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const rx = (848 + (1280 - 848) * t) * S;
    const ry = (76 + (214 - 76) * t) * S;
    fctx.fillRect(rx - 5 * S, ry, 10 * S, 14 * S);
  }
  for (let i = 0; i <= 5; i++) {
    const t = i / 5;
    const rx = (656 + (842 - 656) * t) * S;
    const ry = (196 + (78 - 196) * t) * S;
    fctx.fillRect(rx - 5 * S, ry, 9 * S, 13 * S);
  }

  // Right recessed dark porch doorway grounded to farH
  fctx.fillStyle = cfg.mood === 'twilight' ? '#151E1E' : '#2E322F';
  fctx.fillRect(1025 * S, 238 * S, 255 * S, farH - 238 * S);
  // Heavy wooden porch posts & crossbeam grounded to farH
  fctx.fillStyle = '#5F5141';
  fctx.fillRect(1015 * S, 218 * S, 26 * S, farH - 218 * S);
  fctx.fillRect(1148 * S, 218 * S, 24 * S, farH - 218 * S);
  fctx.fillRect(1004 * S, 214 * S, 276 * S, 24 * S);
  // Diagonal timber brace
  fctx.strokeStyle = '#6A5B49';
  fctx.lineWidth = 14 * S;
  fctx.beginPath();
  fctx.moveTo(1041 * S, 266 * S); fctx.lineTo(1095 * S, 234 * S);
  fctx.stroke();

  // Left workshop roof & open shelving alcove wing grounded to farH
  drawClayTileRoof(
    fctx,
    -20 * S,
    0,
    195 * S,
    200 * S,
    30 * S,
    cfg.mood === 'twilight' ? '#222B2B' : '#4E5049',
    cfg.mood === 'twilight' ? '#121818' : '#2C2E2B',
    8
  );
  fctx.fillStyle = cfg.mood === 'twilight' ? '#1A2424' : '#363A36';
  fctx.fillRect(0, 198 * S, 138 * S, farH - 198 * S);
  // Left wood pillar grounded to farH
  fctx.fillStyle = '#625444';
  fctx.fillRect(122 * S, 188 * S, 22 * S, farH - 188 * S);
  // Left bowls shelf
  for (let r = 0; r < 6; r++) {
    const sy = (242 + r * 56) * S;
    fctx.fillStyle = '#71614E';
    fctx.fillRect(0, sy, 122 * S, 7 * S);
    for (let b = 0; b < 3; b++) {
      drawPorcelainVessel(fctx, (26 + b * 36) * S, sy, 28 * S, 22 * S, 'bowl', '#C8D8D1', '#70847D', '#EAF3EE');
    }
  }

  // Stage-specific signature landmarks
  if (stageId === 'courtyard') {
    // Draped Ming-cobalt porcelain dyeing banners hanging from upper beam
    for (const bx of [510, 580, 915]) {
      fctx.fillStyle = '#1A4E94';
      fctx.fillRect(bx * S, 225 * S, 44 * S, 118 * S);
      fctx.strokeStyle = '#DAE8F2';
      fctx.lineWidth = 2.5 * S;
      fctx.strokeRect((bx + 6) * S, 232 * S, 32 * S, 102 * S);
      fctx.beginPath();
      fctx.arc((bx + 22) * S, 282 * S, 10 * S, 0, Math.PI * 2);
      fctx.stroke();
    }
  }

  // Damp stone plinth trim along courtyard wall base (farH - 24*S to farH)
  fctx.fillStyle = cfg.mood === 'twilight' ? '#253130' : '#616A67';
  fctx.fillRect(0, farH - 24 * S, farW, 24 * S);
  fctx.fillStyle = cfg.mood === 'twilight' ? '#192221' : '#3C4643';
  fctx.fillRect(0, farH - 24 * S, farW, 3 * S);
  // Subtle masonry joints along plinth
  fctx.strokeStyle = 'rgba(20,28,28,0.38)';
  fctx.lineWidth = 1.5 * S;
  for (let px = 0; px < farW; px += 92 * S) {
    fctx.beginPath();
    fctx.moveTo(px, farH - 24 * S);
    fctx.lineTo(px, farH);
    fctx.stroke();
  }

  // Ground horizon strip shading so Far meets Floor seamlessly
  const horizSh = fctx.createLinearGradient(0, farH - 110 * S, 0, farH);
  horizSh.addColorStop(0, 'rgba(32,46,44,0)');
  horizSh.addColorStop(0.68, 'rgba(30,44,42,0.38)');
  horizSh.addColorStop(1, 'rgba(28,40,38,0.64)');
  fctx.fillStyle = horizSh;
  fctx.fillRect(0, farH - 110 * S, farW, 110 * S);

  // Subtle sunlit atmospheric wash over far wall for figure-ground separation
  fctx.fillStyle = cfg.mood === 'twilight' ? 'rgba(26,42,46,0.16)' : 'rgba(228,239,234,0.12)';
  fctx.fillRect(0, 0, farW, farH * 0.72);

  const farNormal = deriveNormalCanvas(farAlbedo, 1.8);

  // ---------------- MID LAYER (Alpha-cutout drying tables, celadon pottery, crates, buckets grounded to midH - 8*S) ----------------
  const midAlbedo = makeCanvas(midW, midH);
  const mctx = midAlbedo.getContext('2d');
  mctx.clearRect(0, 0, midW, midH);
  const groundY = midH - 8 * S;

  // Center-back wooden crate stack & stoneware urn resting solidly at groundY
  for (let i = 0; i < 4; i++) {
    const cy = groundY - (i + 1) * 22 * S;
    mctx.fillStyle = '#6E5D4A';
    mctx.fillRect(632 * S, cy, 78 * S, 14 * S);
    mctx.fillStyle = '#4B3F33';
    mctx.fillRect(632 * S, cy + 14 * S, 78 * S, 8 * S);
  }
  drawPorcelainVessel(mctx, 738 * S, groundY, 46 * S, 58 * S, 'jar', '#B49A7E', '#6B5540', '#D9C4AB');

  // Left Trestle Drying Table grounded at midH - 8*S (tucked cleanly to left wing)
  const tblH = 152 * S;
  const tblY = groundY - tblH;
  drawTrestleTable(mctx, 18 * S, tblY, 365 * S, tblH, rng, {
    top: [
      { tx: 0.14, w: 46 * S, h: 86 * S, shape: 'vase', base: '#D4E2DB', shade: '#7E968E', rim: '#F2F8F4' },
      { tx: 0.28, w: 40 * S, h: 58 * S, shape: 'jar', base: '#C7D8D1', shade: '#718A83', rim: '#E8F2ED' },
      { tx: 0.44, w: 52 * S, h: 82 * S, shape: 'vase', base: '#DCE8E2', shade: '#819A92', rim: '#F6FAF8' },
      { tx: 0.62, w: 48 * S, h: 46 * S, shape: 'bowl', base: '#CFE0D9', shade: '#778F87', rim: '#EFF6F2' },
      { tx: 0.80, w: 42 * S, h: 66 * S, shape: 'jar', base: '#C1D4CD', shade: '#6E8880', rim: '#E5F0EC' },
    ],
    low: [
      { tx: 0.22, w: 40 * S, h: 32 * S, shape: 'bowl' },
      { tx: 0.44, w: 42 * S, h: 34 * S, shape: 'jar' },
      { tx: 0.66, w: 44 * S, h: 30 * S, shape: 'bowl' },
      { tx: 0.84, w: 36 * S, h: 28 * S, shape: 'jar' },
    ],
    buckets: [0.36, 0.72],
  });

  // Right Trestle Drying Table grounded at midH - 8*S framing open central courtyard
  drawTrestleTable(mctx, 895 * S, tblY, 368 * S, tblH, rng, {
    top: [
      { tx: 0.16, w: 46 * S, h: 78 * S, shape: 'vase', base: '#D8E5DF', shade: '#7C948D', rim: '#F4F9F6' },
      { tx: 0.34, w: 44 * S, h: 58 * S, shape: 'jar', base: '#C6D9D2', shade: '#6F8982', rim: '#E8F2EE' },
      { tx: 0.52, w: 50 * S, h: 46 * S, shape: 'bowl', base: '#D6E4DE', shade: '#7E968F', rim: '#F1F7F4' },
      { tx: 0.70, w: 48 * S, h: 86 * S, shape: 'vase', base: '#DFEBE5', shade: '#819A92', rim: '#F7FBF9' },
      { tx: 0.86, w: 42 * S, h: 66 * S, shape: 'jar', base: '#BED2CB', shade: '#69837C', rim: '#E1ECE7' },
    ],
    low: [
      { tx: 0.20, w: 42 * S, h: 32 * S, shape: 'bowl' },
      { tx: 0.44, w: 40 * S, h: 34 * S, shape: 'jar' },
      { tx: 0.68, w: 44 * S, h: 30 * S, shape: 'bowl' },
      { tx: 0.86, w: 38 * S, h: 34 * S, shape: 'jar' },
    ],
    buckets: [0.32, 0.74],
  });

  // Extra large floor stoneware urn right edge resting at groundY
  drawPorcelainVessel(mctx, 1236 * S, groundY, 54 * S, 70 * S, 'jar', '#A9B8B1', '#5D6E68', '#D1DFD8');

  const midNormal = deriveNormalCanvas(midAlbedo, 2.2);

  // ---------------- FLOOR LAYER (Top-down wet kiln-slate flagstones + celadon/cobalt puddle mask in A) ----------------
  const floorAlbedo = makeCanvas(floorW, floorH);
  const flctx = floorAlbedo.getContext('2d');
  const flImg = flctx.createImageData(floorW, floorH);
  const fld = flImg.data;

  // Base kiln-slate flagstone tiles with chipped mortar joints & damp patches
  const tileCols = 14;
  const tileRows = 7;
  const baseR = cfg.mood === 'twilight' ? 38 : cfg.mood === 'overcast' ? 68 : 82;
  const baseG = cfg.mood === 'twilight' ? 50 : cfg.mood === 'overcast' ? 84 : 96;
  const baseB = cfg.mood === 'twilight' ? 52 : cfg.mood === 'overcast' ? 88 : 96;

  // Precompute tile shade jitter
  const tileTone = [];
  for (let r = 0; r < tileRows + 2; r++) {
    for (let c = 0; c < tileCols + 2; c++) {
      tileTone.push((rng() - 0.5) * 28);
    }
  }

  for (let y = 0; y < floorH; y++) {
    const v = y / floorH;
    for (let x = 0; x < floorW; x++) {
      const u = x / floorW;

      const row = Math.floor(v * tileRows);
      const stagger = (row % 2) * 0.5;
      const gx = u * tileCols + stagger;
      const gy = v * tileRows;
      const col = Math.floor(gx);
      const fx = gx - col;
      const fy = gy - row;

      // Subtle irregular edge wobble on mortar lines
      const wobble = (tileValueNoise(u, v, 32, 16, seed + 5) - 0.5) * 0.04;
      const edgeDist = Math.min(fx, 1 - fx, fy, 1 - fy) + wobble;
      const mortar = edgeDist < 0.028 ? 1.0 : edgeDist < 0.055 ? (0.055 - edgeDist) / 0.027 : 0.0;

      const nMacro = tileFbm(u, v, 6, seed + 19, 3);
      const nFine = tileFbm(u, v, 24, seed + 41, 2);
      const tone = tileTone[(row % (tileRows + 2)) * (tileCols + 2) + (col % (tileCols + 2))];

      let r = baseR + tone + (nMacro - 0.5) * 26 + (nFine - 0.5) * 14;
      let g = baseG + tone + (nMacro - 0.5) * 28 + (nFine - 0.5) * 14;
      let b = baseB + tone * 0.9 + (nMacro - 0.5) * 24 + (nFine - 0.5) * 14;

      // Dark wet mortar joints
      if (mortar > 0) {
        r = r * (1 - mortar * 0.58) + 28 * mortar;
        g = g * (1 - mortar * 0.58) + 34 * mortar;
        b = b * (1 - mortar * 0.58) + 34 * mortar;
      }

      // Base dampness mask stored in alpha (0.24 damp stone -> 0.68 wet glossy slate)
      const wet = 0.24 + (nMacro > 0.48 ? (nMacro - 0.48) * 0.85 : 0);

      const idx = (y * floorW + x) * 4;
      fld[idx] = clampByte(r);
      fld[idx + 1] = clampByte(g);
      fld[idx + 2] = clampByte(b);
      fld[idx + 3] = clampByte(Math.min(1, wet) * 255);
    }
  }
  flctx.putImageData(flImg, 0, 0);
  const floorNormal = deriveNormalCanvas(floorAlbedo, 2.8);

  return {
    stageId: cfg.id,
    far: { albedo: farAlbedo, normal: farNormal },
    mid: { albedo: midAlbedo, normal: midNormal },
    floor: { albedo: floorAlbedo, normal: floorNormal },
    skyTop: cfg.skyTop,
    skyHorizon: cfg.skyHorizon,
    sunDir: cfg.sunDir,
    ambient: cfg.ambient,
    keyColor: cfg.keyColor,
    mood: cfg.mood,
  };
}

/**
 * 4x2 Liquid Slip VFX Sprite Atlas (512x256, each cell 128x128)
 *   (0,0): sweeping celadon + cobalt smear whip arc
 *   (1,0): radiating porcelain splash burst
 *   (2,0): flying cobalt & celadon droplets
 *   (3,0): crisp concentric shockwave ring
 *   (0,1): 4-point glazed parry flash star
 *   (1,1): swirling patchwork clay slip ribbon
 *   (2,1): cracked crater/splat decal puff
 *   (3,1): soft kiln mist puff
 */
export function buildSlipVfxAtlas(width = 512, height = 256) {
  const c = makeCanvas(width, height);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const cw = width / 4;
  const ch = height / 2;
  const rng = mulberry32(40477);

  // (0,0) Curved liquid slip-whip smear arc
  {
    ctx.save();
    ctx.translate(cw * 0.5, ch * 0.52);
    // Main milky celadon sweeping arc
    for (let layer = 0; layer < 2; layer++) {
      ctx.beginPath();
      ctx.moveTo(-cw * 0.44, ch * 0.14);
      ctx.bezierCurveTo(-cw * 0.22, -ch * 0.36, cw * 0.22, -ch * 0.38, cw * 0.46, -ch * 0.02);
      ctx.bezierCurveTo(cw * 0.20, -ch * 0.12, -cw * 0.16, -ch * 0.06, -cw * 0.44, ch * 0.14);
      ctx.closePath();
      ctx.fillStyle = layer === 0 ? 'rgba(232,244,238,0.92)' : 'rgba(26,78,148,0.42)';
      if (layer === 1) ctx.scale(0.86, 0.72);
      ctx.fill();
    }
    // Trailing whip droplets
    for (let i = 0; i < 12; i++) {
      const a = -2.3 + (i / 11) * 1.9;
      const rad = cw * (0.28 + rng() * 0.17);
      const dx = Math.cos(a) * rad;
      const dy = Math.sin(a) * rad * 0.72 - ch * 0.02;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(26,78,148,0.88)' : 'rgba(234,245,240,0.90)';
      ctx.beginPath();
      ctx.ellipse(dx, dy, 4 + rng() * 5, 2 + rng() * 3, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // (1,0) Radiating slip splash burst
  {
    ctx.save();
    ctx.translate(cw * 1.5, ch * 0.5);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + (rng() - 0.5) * 0.24;
      const len = cw * (0.24 + rng() * 0.22);
      const wid = cw * (0.04 + rng() * 0.045);
      ctx.save();
      ctx.rotate(a);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(26,78,148,0.92)' : 'rgba(230,242,237,0.95)';
      ctx.beginPath();
      ctx.moveTo(0, -wid);
      ctx.quadraticCurveTo(len * 0.65, -wid * 0.45, len, 0);
      ctx.quadraticCurveTo(len * 0.65, wid * 0.45, 0, wid);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    const coreG = ctx.createRadialGradient(0, 0, 2, 0, 0, cw * 0.22);
    coreG.addColorStop(0, 'rgba(255,255,255,0.96)');
    coreG.addColorStop(0.6, 'rgba(220,236,230,0.85)');
    coreG.addColorStop(1, 'rgba(220,236,230,0)');
    ctx.fillStyle = coreG;
    ctx.beginPath();
    ctx.arc(0, 0, cw * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // (2,0) Flying liquid droplets cluster
  {
    ctx.save();
    ctx.translate(cw * 2.5, ch * 0.5);
    for (let i = 0; i < 16; i++) {
      const a = rng() * Math.PI * 2;
      const dist = cw * (0.06 + rng() * 0.36);
      const dx = Math.cos(a) * dist;
      const dy = Math.sin(a) * dist;
      const rx = 3 + rng() * 6.5;
      const ry = 2 + rng() * 4;
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(a);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(26,78,148,0.95)' : 'rgba(232,243,238,0.92)';
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.arc(-rx * 0.25, -ry * 0.2, Math.max(1, ry * 0.32), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // (3,0) Crisp shockwave ring (slams / parries)
  {
    ctx.save();
    ctx.translate(cw * 3.5, ch * 0.5);
    const rg = ctx.createRadialGradient(0, 0, cw * 0.22, 0, 0, cw * 0.45);
    rg.addColorStop(0, 'rgba(230,242,238,0)');
    rg.addColorStop(0.55, 'rgba(236,246,242,0.90)');
    rg.addColorStop(0.75, 'rgba(26,78,148,0.75)');
    rg.addColorStop(1, 'rgba(26,78,148,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(0, 0, cw * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // (0,1) 4-point glazed parry gleam star
  {
    ctx.save();
    ctx.translate(cw * 0.5, ch * 1.5);
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    for (let k = 0; k < 2; k++) {
      ctx.save();
      ctx.rotate(k * Math.PI * 0.5);
      ctx.beginPath();
      ctx.moveTo(0, -ch * 0.44);
      ctx.quadraticCurveTo(cw * 0.055, -ch * 0.055, cw * 0.44, 0);
      ctx.quadraticCurveTo(cw * 0.055, ch * 0.055, 0, ch * 0.44);
      ctx.quadraticCurveTo(-cw * 0.055, ch * 0.055, -cw * 0.44, 0);
      ctx.quadraticCurveTo(-cw * 0.055, -ch * 0.055, 0, -ch * 0.44);
      ctx.fill();
      ctx.restore();
    }
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, cw * 0.25);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.5, 'rgba(130,185,235,0.7)');
    g.addColorStop(1, 'rgba(26,78,148,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, cw * 0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // (1,1) Swirling patchwork clay slip ribbon
  {
    ctx.save();
    ctx.translate(cw * 1.5, ch * 1.5);
    ctx.strokeStyle = 'rgba(228,240,234,0.90)';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let t = 0; t <= 1; t += 0.04) {
      const a = t * Math.PI * 2.8;
      const rad = (0.06 + t * 0.36) * cw;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (t === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(26,78,148,0.75)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }

  // (2,1) Cracked splat puff decal
  {
    ctx.save();
    ctx.translate(cw * 2.5, ch * 1.5);
    const g = ctx.createRadialGradient(0, 0, cw * 0.06, 0, 0, cw * 0.42);
    g.addColorStop(0, 'rgba(218,230,225,0.88)');
    g.addColorStop(0.55, 'rgba(123,152,144,0.52)');
    g.addColorStop(1, 'rgba(42,61,59,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, cw * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(42,61,59,0.68)';
    ctx.lineWidth = 2.2;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + rng() * 0.4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * cw * 0.24, Math.sin(a) * ch * 0.22);
      ctx.lineTo(Math.cos(a + 0.16) * cw * 0.36, Math.sin(a + 0.16) * ch * 0.34);
      ctx.stroke();
    }
    ctx.restore();
  }

  // (3,1) Soft kiln steam / wet dust puff
  {
    ctx.save();
    ctx.translate(cw * 3.5, ch * 1.5);
    const g = ctx.createRadialGradient(0, 0, 4, 0, 0, cw * 0.42);
    g.addColorStop(0, 'rgba(232,241,237,0.68)');
    g.addColorStop(0.55, 'rgba(182,202,196,0.34)');
    g.addColorStop(1, 'rgba(182,202,196,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, cw * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  return c;
}
