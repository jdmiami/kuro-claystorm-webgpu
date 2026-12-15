/**
 * Zero-dependency JS geometry optimization pipeline inspired by zeux/meshoptimizer:
 *   1. optimizeVertexCache: Tom Forsyth linear-speed post-transform vertex-cache optimizer
 *   2. optimizeOverdraw: Cache-cluster spatial ordering to minimize fragment overdraw
 *   3. optimizeVertexFetch: Sequential vertex-buffer reordering by first index reference
 *   4. computeACMR: Average Cache Miss Ratio telemetry (misses / triangles)
 */

const CACHE_DECAY_POWER = 1.5;
const LAST_TRI_SCORE = 0.75;
const VALENCE_BOOST_SCALE = 2.0;
const VALENCE_BOOST_POWER = 0.5;

function findVertexScore(cachePos, activeTris, cacheSize) {
  if (activeTris <= 0) return -1.0;
  let score = 0.0;
  if (cachePos >= 0) {
    if (cachePos < 3) {
      score = LAST_TRI_SCORE;
    } else {
      const scaler = 1.0 / Math.max(cacheSize - 3, 1);
      const t = 1.0 - (cachePos - 3) * scaler;
      score = Math.pow(Math.max(t, 0.0), CACHE_DECAY_POWER);
    }
  }
  score += VALENCE_BOOST_SCALE * Math.pow(activeTris, -VALENCE_BOOST_POWER);
  return score;
}

export function computeACMR(indices, cacheSize = 16) {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 0) return 0;
  const fifo = new Int32Array(cacheSize).fill(-1);
  let cursor = 0;
  let misses = 0;
  for (let i = 0; i < triCount * 3; i++) {
    const idx = indices[i];
    let hit = false;
    for (let c = 0; c < cacheSize; c++) {
      if (fifo[c] === idx) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      fifo[cursor] = idx;
      cursor = (cursor + 1) % cacheSize;
      misses += 1;
    }
  }
  return misses / triCount;
}

export function optimizeVertexCache(indices, vertexCount, cacheSize = 16) {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= 1 || vertexCount <= 0) {
    return new Uint16Array(indices);
  }

  const cachePos = new Int32Array(vertexCount).fill(-1);
  const vScore = new Float32Array(vertexCount);
  const activeTris = new Int32Array(vertexCount);
  const triAdded = new Uint8Array(triCount);
  const triScore = new Float32Array(triCount);

  // Build compact CSR adjacency offsets per vertex
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];
    if (a < vertexCount) activeTris[a] += 1;
    if (b < vertexCount) activeTris[b] += 1;
    if (c < vertexCount) activeTris[c] += 1;
  }

  const adjOffsets = new Int32Array(vertexCount + 1);
  for (let v = 0; v < vertexCount; v++) {
    adjOffsets[v + 1] = adjOffsets[v] + activeTris[v];
  }
  const adjTris = new Int32Array(adjOffsets[vertexCount]);
  const writeCursor = new Int32Array(vertexCount);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      if (v < vertexCount) {
        adjTris[adjOffsets[v] + writeCursor[v]++] = t;
      }
    }
  }

  for (let v = 0; v < vertexCount; v++) {
    vScore[v] = findVertexScore(-1, activeTris[v], cacheSize);
  }
  for (let t = 0; t < triCount; t++) {
    triScore[t] =
      vScore[indices[t * 3]] +
      vScore[indices[t * 3 + 1]] +
      vScore[indices[t * 3 + 2]];
  }

  const lru = [];
  const out = new Uint16Array(triCount * 3);
  let outPos = 0;
  let scanCursor = 0;

  let bestTri = 0;
  let bestScore = -2.0;
  for (let t = 0; t < triCount; t++) {
    if (triScore[t] > bestScore) {
      bestScore = triScore[t];
      bestTri = t;
    }
  }

  const touchedVerts = [];
  for (let step = 0; step < triCount; step++) {
    if (bestTri < 0 || triAdded[bestTri]) {
      bestTri = -1;
      bestScore = -2.0;
      for (let t = scanCursor; t < triCount; t++) {
        if (!triAdded[t] && triScore[t] > bestScore) {
          bestScore = triScore[t];
          bestTri = t;
          scanCursor = t;
          break;
        }
      }
      if (bestTri < 0) {
        for (let t = 0; t < triCount; t++) {
          if (!triAdded[t]) {
            bestTri = t;
            break;
          }
        }
      }
      if (bestTri < 0) break;
    }

    triAdded[bestTri] = 1;
    const i0 = indices[bestTri * 3];
    const i1 = indices[bestTri * 3 + 1];
    const i2 = indices[bestTri * 3 + 2];
    out[outPos++] = i0;
    out[outPos++] = i1;
    out[outPos++] = i2;

    touchedVerts.length = 0;
    const triVerts = [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const v = triVerts[k];
      activeTris[v] -= 1;
      const existing = lru.indexOf(v);
      if (existing >= 0) lru.splice(existing, 1);
      lru.unshift(v);
      if (!touchedVerts.includes(v)) touchedVerts.push(v);
    }

    while (lru.length > cacheSize) {
      const evicted = lru.pop();
      cachePos[evicted] = -1;
      if (!touchedVerts.includes(evicted)) touchedVerts.push(evicted);
    }
    for (let c = 0; c < lru.length; c++) {
      const v = lru[c];
      cachePos[v] = c;
      if (!touchedVerts.includes(v)) touchedVerts.push(v);
    }

    for (let i = 0; i < touchedVerts.length; i++) {
      const v = touchedVerts[i];
      vScore[v] = findVertexScore(cachePos[v], activeTris[v], cacheSize);
    }

    let nextBest = -1;
    let nextBestScore = -2.0;
    for (let i = 0; i < touchedVerts.length; i++) {
      const v = touchedVerts[i];
      const start = adjOffsets[v];
      const end = adjOffsets[v + 1];
      for (let e = start; e < end; e++) {
        const t = adjTris[e];
        if (triAdded[t]) continue;
        const s =
          vScore[indices[t * 3]] +
          vScore[indices[t * 3 + 1]] +
          vScore[indices[t * 3 + 2]];
        triScore[t] = s;
        if (s > nextBestScore) {
          nextBestScore = s;
          nextBest = t;
        }
      }
    }
    bestTri = nextBest;
  }

  return out;
}

export function optimizeOverdraw(indices, vertices, strideFloats = 8, clusterSize = 24) {
  const triCount = Math.floor(indices.length / 3);
  if (triCount <= clusterSize) return new Uint16Array(indices);

  // Partition vertex-cache-ordered stream into contiguous clusters and sort radially front-to-back
  const clusters = [];
  for (let start = 0; start < triCount; start += clusterSize) {
    const end = Math.min(triCount, start + clusterSize);
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let samples = 0;
    for (let t = start; t < end; t++) {
      for (let k = 0; k < 3; k++) {
        const vo = indices[t * 3 + k] * strideFloats;
        cx += vertices[vo];
        cy += vertices[vo + 1];
        cz += vertices[vo + 2];
        samples += 1;
      }
    }
    const inv = 1 / Math.max(samples, 1);
    cx *= inv;
    cy *= inv;
    cz *= inv;
    // Favor clusters closer to center/camera Z and upper exposed faces
    const sortKey = cx * cx + cz * cz - cz * 1.4 - cy * 0.4;
    clusters.push({ start, end, sortKey });
  }

  clusters.sort((a, b) => a.sortKey - b.sortKey);
  const out = new Uint16Array(triCount * 3);
  let pos = 0;
  for (let c = 0; c < clusters.length; c++) {
    const cl = clusters[c];
    for (let t = cl.start; t < cl.end; t++) {
      out[pos++] = indices[t * 3];
      out[pos++] = indices[t * 3 + 1];
      out[pos++] = indices[t * 3 + 2];
    }
  }
  return out;
}

export function optimizeVertexFetch(vertices, indices, strideFloats = 8) {
  const vertCount = Math.floor(vertices.length / strideFloats);
  const remap = new Int32Array(vertCount).fill(-1);
  const newIndices = new Uint16Array(indices.length);
  let nextIdx = 0;

  for (let i = 0; i < indices.length; i++) {
    const oldIdx = indices[i];
    let mapped = remap[oldIdx];
    if (mapped < 0) {
      mapped = nextIdx++;
      remap[oldIdx] = mapped;
    }
    newIndices[i] = mapped;
  }

  const newVertices = new Float32Array(nextIdx * strideFloats);
  for (let oldIdx = 0; oldIdx < vertCount; oldIdx++) {
    const dstIdx = remap[oldIdx];
    if (dstIdx < 0) continue;
    const srcOff = oldIdx * strideFloats;
    const dstOff = dstIdx * strideFloats;
    for (let f = 0; f < strideFloats; f++) {
      newVertices[dstOff + f] = vertices[srcOff + f];
    }
  }

  return { vertices: newVertices, indices: newIndices };
}

export function optimizeGeometry(geo, strideFloats = 8) {
  const vertexCount = Math.floor(geo.vertices.length / strideFloats);
  const triangleCount = Math.floor(geo.indices.length / 3);
  const acmrBefore = computeACMR(geo.indices, 16);
  const vcacheIdx = optimizeVertexCache(geo.indices, vertexCount, 16);
  const overdrawIdx = optimizeOverdraw(vcacheIdx, geo.vertices, strideFloats, 24);
  const fetched = optimizeVertexFetch(geo.vertices, overdrawIdx, strideFloats);
  const acmrAfter = computeACMR(fetched.indices, 16);
  return {
    vertices: fetched.vertices,
    indices: fetched.indices,
    acmrBefore,
    acmrAfter,
    triangleCount,
  };
}
