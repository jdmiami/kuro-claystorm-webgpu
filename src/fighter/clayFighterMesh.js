/**
 * Procedural Sculpted 3D Porcelain Fighter Mesh Builder for CLAY-2.5D Engine
 * Style #04: Jingdezhen Wet Kaolin Slip
 *
 * Pure zero-dependency generator returning ~1,700–2,000 triangles per fighter:
 *   - Bone 0 (zone 0): Athletic sculpted torso (broad pecs, sternum groove, tapered waist, iliac flare)
 *   - Bone 1 (zone 1): Sculpted classical head + jawline + brow/nose + almond cobalt eyes + crestType 0..3
 *   - Bone 2 (zone 2): Compact resting glutes (butt) that inflate cleanly during Butt Bash / Sumo Slam
 *   - Bones 3,5 (zone 3,4): Deltoid shoulder caps + sculpted bicep/tricep + porcelain elbow joint seam
 *   - Bones 4,6 (zone 3,4): Sculpted forearms + clenched martial fists (scale strongly with morphScale)
 *   - Bones 7,9 (zone 5,6): Hip caps + sculpted quads/hamstrings + knee seam rings
 *   - Bones 8,10 (zone 5,6): Gastrocnemius calf bulges + sculpted bare feet grounded along +X forward
 *
 * Attributes:
 *   aPos       (vec3): bone-local coords (y in [0,1] along segment for bones 0,3..10; metric offsets for head 1 & butt 2)
 *   aNorm      (vec3): smooth bone-local normal
 *   aLocalUv   (vec3): xy = marbling texture coords, z = flag (0 porcelain, 1 joint seam, 2 cobalt almond eye)
 *   aBoneZone  (vec2): x = boneIdx (0..10), y = combatZoneId (0..6)
 */

function createBuilder() {
  const positions = [];
  const normals = [];
  const localCoords = [];
  const boneZone = [];
  const indices = [];

  function pushVert(x, y, z, nx, ny, nz, u, v, flag, bi, zi) {
    const nl = Math.hypot(nx, ny, nz) || 1;
    const idx = positions.length / 3;
    positions.push(x, y, z);
    normals.push(nx / nl, ny / nl, nz / nl);
    localCoords.push(u, v, flag);
    boneZone.push(bi, zi);
    return idx;
  }

  function addTri(a, b, c) {
    indices.push(a, b, c);
  }

  /**
   * Adds a sculpted closed lathe profile along local +Y.
   * profileFn(t, theta) returns { y, x, z, flag } in bone-local space.
   */
  function addLathe({ rings, segs, bi, zi, uvScaleX = 1.1, uvScaleY = 1.0, uvOffX = 0, uvOffY = 0, profileFn }) {
    const grid = [];
    // Compute positions first for smooth central-difference normals
    const pts = [];
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const row = [];
      for (let s = 0; s <= segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        row.push(profileFn(t, theta));
      }
      pts.push(row);
    }

    for (let r = 0; r <= rings; r++) {
      const rowIdx = [];
      const t = r / rings;
      for (let s = 0; s <= segs; s++) {
        const p = pts[r][s];
        const pL = pts[r][(s - 1 + segs) % segs];
        const pR = pts[r][(s + 1) % segs];
        const pD = pts[Math.max(0, r - 1)][s];
        const pU = pts[Math.min(rings, r + 1)][s];

        // Tangent along theta and along profile +Y
        const tx = pR.x - pL.x, ty = pR.y - pL.y, tz = pR.z - pL.z;
        const bx = pU.x - pD.x, by = pU.y - pD.y, bz = pU.z - pD.z;
        let nx = by * tz - bz * ty;
        let ny = bz * tx - bx * tz;
        let nz = bx * ty - by * tx;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-5) {
          // Pole fallback pointing cleanly outward along Y
          nx = 0;
          ny = r === 0 ? -1 : 1;
          nz = 0;
        }
        const u = (s / segs) * uvScaleX + uvOffX;
        const v = t * uvScaleY + uvOffY;
        rowIdx.push(pushVert(p.x, p.y, p.z, nx, ny, nz, u, v, p.flag || 0, bi, zi));
      }
      grid.push(rowIdx);
    }

    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segs; s++) {
        const a = grid[r][s];
        const b = grid[r][s + 1];
        const c = grid[r + 1][s];
        const d = grid[r + 1][s + 1];
        addTri(a, c, b);
        addTri(b, c, d);
      }
    }
  }

  function addEllipsoid({ cx, cy, cz, rx, ry, rz, rings = 8, segs = 12, bi, zi, flag = 0, uvOffX = 0, uvOffY = 0, uvScale = 0.8, warpFn = null }) {
    addLathe({
      rings,
      segs,
      bi,
      zi,
      uvScaleX: uvScale,
      uvScaleY: uvScale,
      uvOffX,
      uvOffY,
      profileFn(t, theta) {
        const phi = (1 - t) * Math.PI; // t=0 bottom (-ry), t=1 top (+ry)
        const sinP = Math.sin(phi);
        const cosP = Math.cos(phi);
        let lx = cosP === 1 || cosP === -1 ? 0 : sinP * Math.cos(theta) * rx;
        let ly = cosP * ry;
        let lz = cosP === 1 || cosP === -1 ? 0 : sinP * Math.sin(theta) * rz;
        let f = flag;
        if (warpFn) {
          const w = warpFn(lx, ly, lz, t, theta);
          lx = w.x; ly = w.y; lz = w.z;
          if (w.flag !== undefined) f = w.flag;
        }
        return { x: cx + lx, y: cy + ly, z: cz + lz, flag: f };
      },
    });
  }

  /** Swept curved tube along a list of center points + radii (for sweeping crests!) */
  function addCurvedTube({ pts, segs = 10, bi, zi, flag = 0, uvOffX = 0, uvOffY = 0 }) {
    const rings = pts.length - 1;
    addLathe({
      rings,
      segs,
      bi,
      zi,
      uvScaleX: 0.7,
      uvScaleY: 0.6,
      uvOffX,
      uvOffY,
      profileFn(t, theta) {
        const f = t * rings;
        const i0 = Math.min(rings - 1, Math.floor(f));
        const u = f - i0;
        const p0 = pts[i0];
        const p1 = pts[i0 + 1];
        const cx = p0[0] + (p1[0] - p0[0]) * u;
        const cy = p0[1] + (p1[1] - p0[1]) * u;
        const cz = p0[2] + (p1[2] - p0[2]) * u;
        const rad = p0[3] + (p1[3] - p0[3]) * u;
        const rx = p1[0] - p0[0], ry = p1[1] - p0[1], rz = p1[2] - p0[2];
        const tl = Math.hypot(rx, ry, rz) || 1;
        const tx = rx / tl, ty = ry / tl, tz = rz / tl;
        // Build local normal/binormal perpendicular to tube tangent
        let refX = 0, refY = 0, refZ = 1;
        if (Math.abs(tz) > 0.9) { refX = 1; refY = 0; refZ = 0; }
        let nx = ty * refZ - tz * refY;
        let ny = tz * refX - tx * refZ;
        let nz = tx * refY - ty * refX;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const bx = ny * tz - nz * ty;
        const by = nz * tx - nx * tz;
        const bz = nx * ty - ny * tx;
        const c = Math.cos(theta) * rad;
        const s = Math.sin(theta) * rad;
        return { x: cx + nx * c + bx * s, y: cy + ny * c + by * s, z: cz + nz * c + bz * s, flag };
      },
    });
  }

  return {
    addLathe,
    addEllipsoid,
    addCurvedTube,
    finish() {
      return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        localCoords: new Float32Array(localCoords),
        boneZone: new Float32Array(boneZone),
        indices: new Uint16Array(indices),
        triangleCount: indices.length / 3,
      };
    },
  };
}

function smooth(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function buildPorcelainFighterMesh(crestType = 0) {
  const m = createBuilder();

  // ================= BONE 0: Athletic Sculpted Torso (y in [-0.10, 1.12] along pelvis->chest) =================
  m.addLathe({
    rings: 12,
    segs: 18,
    bi: 0,
    zi: 0,
    uvScaleX: 1.5,
    uvScaleY: 1.35,
    uvOffX: 0.11,
    uvOffY: 0.08,
    profileFn(t, theta) {
      const y = -0.08 + t * 1.18;
      // Close bottom & top smoothly
      let cap = 1.0;
      if (t < 0.08) cap = smooth(t / 0.08);
      else if (t > 0.90) cap = smooth((1.0 - t) / 0.10);

      // Athletic V-taper: hips (0.16) -> waist (0.132) -> lats/chest (0.215) -> trap slope
      const waistDip = Math.exp(-Math.pow((t - 0.36) / 0.18, 2));
      const chestBroad = Math.exp(-Math.pow((t - 0.76) / 0.22, 2));
      const rz = (0.167 - waistDip * 0.030 + chestBroad * 0.089) * (0.2 + 0.8 * cap);
      const rx = (0.135 - waistDip * 0.015 + chestBroad * 0.039) * (0.2 + 0.8 * cap);

      const cosT = Math.cos(theta); // +X = front chest
      const sinT = Math.sin(theta); // ±Z = width
      let x = cosT * rx;
      let z = sinT * rz;

      // Sculpted pectoral mounds & sternum indentation on front chest
      if (cosT > 0.15 && t > 0.56 && t < 0.90) {
        const pecY = Math.sin(((t - 0.56) / 0.34) * Math.PI);
        const sideLobe = Math.sin(Math.min(Math.PI, Math.abs(sinT) * 2.2));
        const sternumGroove = Math.exp(-(sinT * sinT) * 28.0);
        x += (0.026 * sideLobe - 0.014 * sternumGroove) * pecY * cosT;
      }
      // Subtle ab/oblique contour
      if (cosT > 0.3 && t > 0.20 && t < 0.56) {
        const absBand = Math.sin(((t - 0.20) / 0.36) * Math.PI);
        const lineaAlba = Math.exp(-(sinT * sinT) * 32.0);
        x += (0.012 - 0.008 * lineaAlba) * absBand * cosT;
      }
      // Scapula / spine furrow on back
      if (cosT < -0.25 && t > 0.25 && t < 0.85) {
        x += 0.010 * Math.exp(-(sinT * sinT) * 24.0) * Math.sin(((t - 0.25) / 0.60) * Math.PI);
      }

      const flag = t < 0.10 ? 1 : 0; // subtle porcelain waist/pelvis articulation seam
      return { x, y, z, flag };
    },
  });

  // Collar / trapezius neck bridge cap overlapping neck & shoulders seamlessly
  m.addEllipsoid({
    cx: 0.0, cy: 1.00, cz: 0.0,
    rx: 0.122, ry: 0.24, rz: 0.195,
    rings: 6, segs: 14, bi: 0, zi: 0, uvOffX: 0.3, uvOffY: 0.6,
  });

  // ================= BONE 1: Sculpted Ming Porcelain Head + Crest + Cobalt Eyes (metric local) =================
  // Neck column extending deeply into trapezius & torso collar
  m.addLathe({
    rings: 5, segs: 12, bi: 1, zi: 1, uvScaleX: 0.7, uvScaleY: 0.5, uvOffX: 0.4, uvOffY: 0.1,
    profileFn(t, theta) {
      const y = -0.30 + t * 0.24;
      const rad = 0.088 - t * 0.014;
      return { x: Math.cos(theta) * rad - 0.008, y, z: Math.sin(theta) * rad, flag: t < 0.08 ? 1 : 0 };
    },
  });

  // Classical oval cranium with tapered chin, jawline, cheekbones & brow ridge
  m.addEllipsoid({
    cx: 0.0, cy: 0.01, cz: 0.0,
    rx: 0.118, ry: 0.152, rz: 0.102,
    rings: 10, segs: 18, bi: 1, zi: 1, uvOffX: 0.15, uvOffY: 0.45, uvScale: 0.9,
    warpFn(lx, ly, lz, t) {
      let x = lx, y = ly, z = lz;
      // Taper jaw & chin cleanly below eye line
      if (t < 0.46) {
        const j = (0.46 - t) / 0.46;
        z *= 1.0 - j * 0.34;
        if (x > 0) x += 0.022 * (1.0 - j * 0.35) * smooth(t / 0.46);
      }
      // Subtle brow overhang & slight mouth recess on front face
      if (x > 0.04) {
        const absZ = Math.abs(z);
        if (y > 0.032 && y < 0.072 && absZ < 0.068) {
          x += 0.014 * Math.exp(-Math.pow((y - 0.052) / 0.016, 2));
        }
        // Subtle cheekbone sculpt
        if (y > -0.025 && y < 0.025 && absZ > 0.042 && absZ < 0.082) {
          x += 0.008;
        }
      }
      return { x, y, z, flag: 0 };
    },
  });

  // Sculpted classical nose bridge
  m.addCurvedTube({
    pts: [
      [0.098, 0.045, 0.0, 0.012],
      [0.126, -0.005, 0.0, 0.015],
      [0.120, -0.024, 0.0, 0.013],
      [0.095, -0.032, 0.0, 0.008],
    ],
    segs: 8, bi: 1, zi: 1, uvOffX: 0.6, uvOffY: 0.2,
  });

  // Expressive narrow sculpted Ming-cobalt almond eyes (flag = 2)
  for (const side of [-1, 1]) {
    m.addEllipsoid({
      cx: 0.104, cy: 0.026, cz: side * 0.038,
      rx: 0.020, ry: 0.011, rz: 0.026,
      rings: 5, segs: 8, bi: 1, zi: 1, flag: 2,
    });
  }

  // Signature porcelain crest per archetype (matching style_04.png!)
  if (crestType === 0) {
    // KAZE: sculpted collar ring + glossy topknot bun
    m.addEllipsoid({
      cx: -0.018, cy: 0.166, cz: 0.0,
      rx: 0.052, ry: 0.020, rz: 0.052,
      rings: 5, segs: 12, bi: 1, zi: 1, flag: 1, uvOffX: 0.3, uvOffY: 0.7,
    });
    m.addEllipsoid({
      cx: -0.022, cy: 0.214, cz: 0.0,
      rx: 0.058, ry: 0.050, rz: 0.056,
      rings: 7, segs: 12, bi: 1, zi: 1, uvOffX: 0.42, uvOffY: 0.22,
    });
  } else if (crestType === 1) {
    // KURO: swept curving dorsal porcelain fin crest (matches right fighter in style_04.png!)
    m.addCurvedTube({
      pts: [
        [0.042, 0.132, 0.0, 0.034],
        [0.008, 0.195, 0.0, 0.036],
        [-0.048, 0.246, 0.0, 0.028],
        [-0.125, 0.258, 0.0, 0.020],
        [-0.185, 0.236, 0.0, 0.008],
      ],
      segs: 10, bi: 1, zi: 1, uvOffX: 0.2, uvOffY: 0.55,
    });
  } else if (crestType === 2) {
    // SHIN: twin symmetrical lotus ridge fins
    for (const s of [-1, 1]) {
      m.addCurvedTube({
        pts: [
          [0.024, 0.136, s * 0.034, 0.022],
          [-0.028, 0.214, s * 0.052, 0.020],
          [-0.095, 0.256, s * 0.068, 0.009],
        ],
        segs: 8, bi: 1, zi: 1, uvOffX: 0.35, uvOffY: 0.35,
      });
    }
  } else {
    // RAIJIN: craggy twin-peak kiln crest
    m.addCurvedTube({
      pts: [
        [0.055, 0.130, 0.0, 0.028],
        [0.015, 0.228, 0.0, 0.026],
        [-0.018, 0.278, 0.0, 0.010],
      ],
      segs: 8, bi: 1, zi: 1, uvOffX: 0.5, uvOffY: 0.6,
    });
    m.addCurvedTube({
      pts: [
        [-0.022, 0.125, 0.0, 0.030],
        [-0.088, 0.205, 0.0, 0.026],
        [-0.158, 0.230, 0.0, 0.010],
      ],
      segs: 8, bi: 1, zi: 1, uvOffX: 0.1, uvOffY: 0.8,
    });
  }

  // ================= BONE 2: Compact Sculpted Glutes / Butt (metric local, morphs huge on slam!) =================
  for (const side of [-1, 1]) {
    m.addEllipsoid({
      cx: -0.024, cy: -0.008, cz: side * 0.068,
      rx: 0.094, ry: 0.096, rz: 0.088,
      rings: 7, segs: 12, bi: 2, zi: 2, uvOffX: side > 0 ? 0.2 : 0.65, uvOffY: 0.3, uvScale: 0.9,
    });
  }

  // Helper for muscular tapered limbs along y in [0, 1] with wide overlapping joint ends
  function addLimbSegment(bi, zi, rStart, rEnd, bulgePos, bulgeAmp, seamAtEnd = true, uvOffX = 0, uvOffY = 0) {
    m.addLathe({
      rings: 8,
      segs: 14,
      bi,
      zi,
      uvScaleX: 1.0,
      uvScaleY: 1.15,
      uvOffX,
      uvOffY,
      profileFn(t, theta) {
        const y = -0.04 + t * 1.08;
        const db = (t - bulgePos) * 3.1;
        const b = Math.max(0, 1 - db * db);
        const bulge = b * b * bulgeAmp;
        let cap = 1.0;
        if (t < 0.08) cap = 0.84 + 0.16 * smooth(t / 0.08);
        else if (t > 0.92) cap = 0.86 + 0.14 * smooth((1 - t) / 0.08);
        const rad = (rStart + (rEnd - rStart) * t + bulge) * cap;
        const flag = (t < 0.05 || (seamAtEnd && t > 0.95)) ? 1 : 0;
        return { x: Math.cos(theta) * rad * 1.04, y, z: Math.sin(theta) * rad * 0.98, flag };
      },
    });
  }

  // ================= BONES 3 & 5: Upper Arms L/R (Deltoid Cap + Bicep/Tricep + Elbow Seam) =================
  for (const [bi, zi, uo] of [[3, 3, 0.05], [5, 4, 0.55]]) {
    // Broad deltoid shoulder dome overlapping torso clavicles seamlessly
    m.addEllipsoid({
      cx: 0.0, cy: 0.04, cz: 0.0,
      rx: 0.125, ry: 0.35, rz: 0.120,
      rings: 7, segs: 12, bi, zi, uvOffX: uo, uvOffY: 0.1,
    });
    addLimbSegment(bi, zi, 0.095, 0.074, 0.44, 0.021, true, uo, 0.25);
  }

  // ================= BONES 4 & 6: Forearms + Clenched Martial Fists L/R =================
  for (const [bi, zi, uo] of [[4, 3, 0.28], [6, 4, 0.74]]) {
    addLimbSegment(bi, zi, 0.076, 0.060, 0.32, 0.019, false, uo, 0.42);
    // Clenched sculpted martial fist (knuckle block + thumb ridge!)
    m.addEllipsoid({
      cx: 0.014, cy: 1.08, cz: 0.0,
      rx: 0.084, ry: 0.25, rz: 0.078,
      rings: 7, segs: 12, bi, zi, uvOffX: uo + 0.12, uvOffY: 0.72,
    });
  }

  // ================= BONES 7 & 9: Thighs L/R (Hip Cap + Quads + Knee Seam) =================
  for (const [bi, zi, uo] of [[7, 5, 0.18], [9, 6, 0.62]]) {
    m.addEllipsoid({
      cx: 0.0, cy: 0.03, cz: 0.0,
      rx: 0.140, ry: 0.27, rz: 0.134,
      rings: 6, segs: 12, bi, zi, uvOffX: uo, uvOffY: 0.12,
    });
    addLimbSegment(bi, zi, 0.134, 0.093, 0.40, 0.032, true, uo, 0.36);
  }

  // ================= BONES 8 & 10: Shins/Calves + Grounded Bare Feet L/R =================
  for (const [bi, zi, uo] of [[8, 5, 0.40], [10, 6, 0.84]]) {
    addLimbSegment(bi, zi, 0.095, 0.065, 0.34, 0.032, false, uo, 0.55);
    // Knee patella cap
    m.addEllipsoid({
      cx: 0.022, cy: 0.02, cz: 0.0,
      rx: 0.072, ry: 0.12, rz: 0.072,
      rings: 5, segs: 10, bi, zi, flag: 1, uvOffX: uo, uvOffY: 0.48,
    });
    // Sculpted bare foot planted flat forward along +X at ankle y=1.0
    m.addEllipsoid({
      cx: 0.078, cy: 1.04, cz: 0.0,
      rx: 0.140, ry: 0.115, rz: 0.066,
      rings: 6, segs: 12, bi, zi, uvOffX: uo + 0.08, uvOffY: 0.82,
    });
  }

  return m.finish();
}
