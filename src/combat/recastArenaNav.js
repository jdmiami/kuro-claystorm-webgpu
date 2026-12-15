// KURO: CLAYSTORM — RecastNavigation-inspired Spatial Arena NavMesh / Utility Grid
// Dynamic 29-cell navigation walkability/hazard/clay-cluster grid across [-7.0, +7.0] arena deck.

const CELL_COUNT = 29;
const MIN_X = -7.0;
const MAX_X = 7.0;
const CELL_STEP = (MAX_X - MIN_X) / (CELL_COUNT - 1); // 0.5m resolution

function clampIdx(i) {
  return Math.max(0, Math.min(CELL_COUNT - 1, i));
}

export function xToCell(x) {
  return clampIdx(Math.round((x - MIN_X) / CELL_STEP));
}

export function cellToX(idx) {
  return MIN_X + clampIdx(idx) * CELL_STEP;
}

export function createRecastArenaNav() {
  // Base navmesh cell properties
  const walkCosts = new Float32Array(CELL_COUNT);
  const dangerScores = new Float32Array(CELL_COUNT);
  const clayScores = new Float32Array(CELL_COUNT);
  const recordedDrops = [];

  let updateTicks = 0;
  let lastMoveDecision = 'hold';
  let activeObstacles = 0;
  let activeClayClusters = 0;

  function recordClayDrop(x, mass = 3.0) {
    recordedDrops.push({ x, mass, ttl: 8.0 });
    if (recordedDrops.length > 24) recordedDrops.shift();
  }

  function reset() {
    recordedDrops.length = 0;
    walkCosts.fill(1.0);
    dangerScores.fill(0.0);
    clayScores.fill(0.0);
  }

  function update(dt, fighterSelf, fighterOpp, debrisEngine) {
    updateTicks += 1;

    for (let i = recordedDrops.length - 1; i >= 0; i--) {
      recordedDrops[i].ttl -= dt;
      if (recordedDrops[i].ttl <= 0) recordedDrops.splice(i, 1);
    }

    const clusters = debrisEngine ? debrisEngine.getActiveClayClusters() : [];
    const obstacles = debrisEngine ? debrisEngine.getObstacleZones() : [];
    activeObstacles = obstacles.length;
    activeClayClusters = Math.max(clusters.length, recordedDrops.length);

    for (let i = 0; i < CELL_COUNT; i++) {
      const cx = cellToX(i);
      const edgeDist = 6.9 - Math.abs(cx);
      // Edge cliff penalty near arena chasm dropoffs
      let cost = edgeDist < 0.8 ? 8.5 : edgeDist < 1.6 ? 2.8 : 1.0;
      let danger = edgeDist < 0.9 ? 1.8 : 0.0;

      // Penalize lantern pillar / debris obstacles
      for (const obs of obstacles) {
        const d = Math.abs(cx - obs.x);
        if (d < obs.radius + 0.35) {
          cost += obs.cost;
        }
      }

      // Opponent attack threat zone hazard
      if (fighterOpp && fighterOpp.pos) {
        const dOpp = Math.abs(cx - fighterOpp.pos[0]);
        if (dOpp < 1.85 && fighterOpp.animState && fighterOpp.animState !== 'idle' && fighterOpp.animState !== 'walk') {
          danger += (1.85 - dOpp) * 2.2;
        }
      }

      // Clay cluster reward field
      let clayVal = 0;
      for (const cl of clusters) {
        const d = Math.abs(cx - cl.x);
        if (d < 1.6) {
          clayVal += cl.totalMass * (1.0 - d / 1.6);
        }
      }
      for (const drop of recordedDrops) {
        const d = Math.abs(cx - drop.x);
        if (d < 1.4) {
          clayVal += drop.mass * (1.0 - d / 1.4);
        }
      }

      walkCosts[i] = cost;
      dangerScores[i] = danger;
      clayScores[i] = clayVal;
    }
  }

  function findNearestClayCluster(fromX) {
    let bestScore = 0.25;
    let bestX = fromX;
    for (let i = 0; i < CELL_COUNT; i++) {
      const cx = cellToX(i);
      const distPenalty = 1.0 + Math.abs(cx - fromX) * 0.32;
      const u = clayScores[i] / distPenalty;
      if (u > bestScore) {
        bestScore = u;
        bestX = cx;
      }
    }
    return bestScore > 0.25 ? { x: bestX, score: bestScore } : null;
  }

  function computeNavSteering(self, opp, desiredTargetX) {
    const sx = self.pos[0];
    const selfCell = xToCell(sx);
    const dirToOpp = Math.sign((opp?.pos?.[0] || 0) - sx) || 1;
    const nearEdge = 6.9 - Math.abs(sx) < 1.35;
    const pinnedAgainstEdge = nearEdge && Math.sign(sx) !== dirToOpp;

    // Sample left, hold, right candidate cells inside Recast utility grid
    const leftCell = clampIdx(selfCell - 2);
    const rightCell = clampIdx(selfCell + 2);

    const missingLimb = Boolean(
      self.limbs && (
        (self.limbs.lArm && !self.limbs.lArm.intact) ||
        (self.limbs.rArm && !self.limbs.rArm.intact) ||
        (self.limbs.lLeg && !self.limbs.lLeg.intact) ||
        (self.limbs.rLeg && !self.limbs.rLeg.intact)
      )
    );

    const scoreCell = (idx) => {
      const cx = cellToX(idx);
      const distToTarget = Math.abs(cx - desiredTargetX);
      const clayBonus = missingLimb ? clayScores[idx] * 0.45 : clayScores[idx] * 0.1;
      const centerPref = -Math.abs(cx) * 0.08;
      return -distToTarget * 1.4 - walkCosts[idx] * 0.45 - dangerScores[idx] * 0.65 + clayBonus + centerPref;
    };

    const sLeft = scoreCell(leftCell);
    const sHold = scoreCell(selfCell);
    const sRight = scoreCell(rightCell);

    let moveX = 0;
    let cornerEscape = false;
    let shouldDash = false;
    let shouldJumpObstacle = false;

    if (pinnedAgainstEdge) {
      cornerEscape = true;
      moveX = -Math.sign(sx);
      shouldDash = Math.abs(sx - (opp?.pos?.[0] || 0)) < 2.2;
      lastMoveDecision = 'cornerEscape';
    } else if (sRight > sLeft && sRight > sHold + 0.05) {
      moveX = 1;
      lastMoveDecision = 'stepRight';
    } else if (sLeft > sRight && sLeft > sHold + 0.05) {
      moveX = -1;
      lastMoveDecision = 'stepLeft';
    } else {
      moveX = Math.sign(desiredTargetX - sx);
      if (Math.abs(desiredTargetX - sx) < 0.28) moveX = 0;
      lastMoveDecision = moveX === 0 ? 'hold' : 'approach';
    }

    // Suggest jump or dash over dense limb obstacle clutter when moving through it
    const aheadCell = clampIdx(selfCell + Math.sign(moveX) * 1);
    if (moveX !== 0 && walkCosts[aheadCell] > 2.6 && 6.9 - Math.abs(cellToX(aheadCell)) > 1.2) {
      shouldJumpObstacle = true;
    }

    return {
      moveX,
      cornerEscape,
      shouldDash,
      shouldJumpObstacle,
      nearestClay: findNearestClayCluster(sx),
      decision: lastMoveDecision,
    };
  }

  function getStats() {
    return {
      cells: CELL_COUNT,
      updateTicks,
      activeObstacles,
      activeClayClusters,
      recordedDrops: recordedDrops.length,
      lastMoveDecision,
    };
  }

  return {
    recordClayDrop,
    reset,
    update,
    findNearestClayCluster,
    computeNavSteering,
    getStats,
  };
}
