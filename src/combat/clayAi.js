/**
 * Anti-Repetition Tactical 6-Limb Clay AI Controller for KURO: CLAYSTORM
 *
 * Implements:
 *   1. Recent-move (8) & bigram (6) decay + hard 3x repeat veto
 *   2. Outcome-weighted UCB1 bandit + failure cooldown (5.5s on 1 parry / 2 blocks)
 *   3. 4 MAP-Elites playstyle islands with stagnation migration (4.5s neg delta / 3 dry exchanges)
 *   4. 10-event player-spam counter-adaptation scaled by difficulty
 */

import { ATTACK_LIMBS } from './clayMoveset.js';

const PROFILES = {
  novice: { aggression: 0.46, parryRate: 0.14, morphChance: 0.24, absorbThreshold: 1, reactionDelay: 0.26, adaptScale: 0.25 },
  adept: { aggression: 0.72, parryRate: 0.36, morphChance: 0.48, absorbThreshold: 1, reactionDelay: 0.14, adaptScale: 0.60 },
  master: { aggression: 0.90, parryRate: 0.62, morphChance: 0.64, absorbThreshold: 1, reactionDelay: 0.07, adaptScale: 0.90 },
  showcase: { aggression: 0.84, parryRate: 0.40, morphChance: 0.56, absorbThreshold: 1, reactionDelay: 0.11, adaptScale: 0.65 },
};

const ISLANDS = [
  {
    id: 'sculptor_sniper',
    limbs: { lLeg: 1.45, rLeg: 1.45, head: 1.25, lArm: 1.15, rArm: 1.15, butt: 0.85 },
    morphBias: -0.18,
    airButtChance: 0.07,
    aggroBias: 0.02,
    preferDamaged: 0.72,
  },
  {
    id: 'morph_bruiser',
    limbs: { rArm: 1.45, lArm: 1.35, butt: 1.55, head: 1.30, lLeg: 0.95, rLeg: 0.95 },
    morphBias: 0.24,
    airButtChance: 0.16,
    aggroBias: 0.10,
    preferDamaged: 0.40,
  },
  {
    id: 'scavenger_trickster',
    limbs: { butt: 1.60, lLeg: 1.35, rLeg: 1.25, head: 1.05, lArm: 1.05, rArm: 1.05 },
    morphBias: -0.05,
    airButtChance: 0.28,
    aggroBias: -0.08,
    preferDamaged: 0.55,
  },
  {
    id: 'tempo_disruptor',
    limbs: { head: 1.45, lArm: 1.30, rArm: 1.25, lLeg: 1.30, rLeg: 1.30, butt: 1.20 },
    morphBias: 0.06,
    airButtChance: 0.14,
    aggroBias: 0.08,
    preferDamaged: 0.50,
  },
];

export function createClayAiController(difficulty = 'adept') {
  let diff = difficulty;
  let thinkTimer = 0;
  let activePlan = null; // { kind: 'charge'|'absorb'|'airButt', limb, aim, timer }
  let clock = 0;

  // Anti-repetition memory
  const recentMoves = [];      // ring buffer len 8
  const recentBigrams = [];    // ring buffer len 6
  const oppHistory = [];       // last 10 observed opponent attack traits
  let lastOppMoveId = null;
  const moveStats = {};        // moveKey -> { attempts, rewardSum, blockStreak, cooldownUntil }

  // MAP-Elites island state
  let islandIdx = Math.floor(Math.random() * ISLANDS.length);
  let islandSwitches = 0;
  let lastSelfHp = 1000;
  let lastOppHp = 1000;
  let negDeltaTimer = 0;
  let dryExchanges = 0;
  let totalDecisions = 0;
  let repeatVetoCount = 0;
  let lastCounterBias = 'neutral';

  function emptyInput() {
    return {
      moveX: 0,
      jump: false,
      crouch: false,
      aimUp: false,
      aimDown: false,
      guard: false,
      guardJustPressed: false,
      dash: false,
      burst: false,
      limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
      limbsJustPressed: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
      limbsReleased: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
    };
  }

  function ensureMoveStat(key) {
    if (!moveStats[key]) {
      moveStats[key] = { attempts: 0, rewardSum: 0, blockStreak: 0, cooldownUntil: 0 };
    }
    return moveStats[key];
  }

  function switchIsland(reason = 'stagnation') {
    const next = (islandIdx + 1 + Math.floor(Math.random() * (ISLANDS.length - 1))) % ISLANDS.length;
    islandIdx = next;
    islandSwitches += 1;
    negDeltaTimer = 0;
    dryExchanges = 0;
    void reason;
  }

  function recordOutcome(outcome, meta = {}) {
    const limb = meta.limb || meta.move?.limb || null;
    const charged = Boolean(meta.charged ?? meta.move?.charged);
    const key = meta.moveId || (limb ? `${limb}_${charged ? 'morph' : 'quick'}` : null);
    if (key) {
      const st = ensureMoveStat(key);
      st.attempts += 1;
      if (outcome === 'hit') {
        st.rewardSum += charged ? 1.35 : 0.95;
        st.blockStreak = 0;
        dryExchanges = 0;
      } else if (outcome === 'guardCrush') {
        st.rewardSum += 1.65;
        st.blockStreak = 0;
        dryExchanges = 0;
      } else if (outcome === 'sever' || outcome === 'ko') {
        st.rewardSum += 2.2;
        st.blockStreak = 0;
        dryExchanges = 0;
      } else if (outcome === 'parry') {
        st.rewardSum -= 1.4;
        st.blockStreak += 2;
        st.cooldownUntil = clock + 5.5;
        dryExchanges += 1;
      } else if (outcome === 'block') {
        st.rewardSum -= 0.35;
        st.blockStreak += 1;
        dryExchanges += 1;
        if (st.blockStreak >= 2) {
          st.cooldownUntil = clock + 5.5;
        }
      } else {
        st.rewardSum -= 0.15;
        dryExchanges += 1;
      }
      if (dryExchanges >= 3) switchIsland('dryExchanges');
    }
  }

  function observeOpponent(opponent) {
    if (opponent.moveId && opponent.moveId !== lastOppMoveId) {
      lastOppMoveId = opponent.moveId;
      oppHistory.push({
        moveId: opponent.moveId,
        aim: opponent.aimZone || 'mid',
        charged: opponent.moveId.endsWith('morph') || opponent.moveId === 'butt_air',
        isButtOrHead: opponent.moveId.startsWith('butt') || opponent.moveId.startsWith('head'),
      });
      if (oppHistory.length > 10) oppHistory.shift();
    } else if (!opponent.moveId) {
      lastOppMoveId = null;
    }
  }

  function analyzeOppSpam(prof) {
    if (oppHistory.length < 3) {
      lastCounterBias = 'neutral';
      return { highCount: 0, lowCount: 0, chargedCount: 0, rushCount: 0, scale: prof.adaptScale };
    }
    let highCount = 0;
    let lowCount = 0;
    let chargedCount = 0;
    let rushCount = 0;
    for (const h of oppHistory) {
      if (h.aim === 'high') highCount += 1;
      if (h.aim === 'low') lowCount += 1;
      if (h.charged) chargedCount += 1;
      if (h.isButtOrHead) rushCount += 1;
    }
    if (highCount >= 4) lastCounterBias = 'anti-high';
    else if (lowCount >= 4) lastCounterBias = 'anti-low';
    else if (chargedCount >= 4) lastCounterBias = 'interrupt-morph';
    else if (rushCount >= 4) lastCounterBias = 'sidestep-check';
    else lastCounterBias = 'balanced';
    return { highCount, lowCount, chargedCount, rushCount, scale: prof.adaptScale };
  }

  function pickCandidateMove(self, opponent, dist, prof, spamInfo) {
    const island = ISLANDS[islandIdx];
    const avail = ATTACK_LIMBS.filter((id) => self.limbs[id]?.intact);
    if (avail.length === 0) return { limb: 'butt', charged: false };

    const candidates = [];
    const oppWeak = opponent.hp < 220 || (opponent.limbs.head.intact && opponent.limbs.head.mass < 35);
    const totalAttempts = Math.max(1, totalDecisions);
    const lastMove = recentMoves.length > 0 ? recentMoves[recentMoves.length - 1] : null;
    const prevMove = recentMoves.length > 1 ? recentMoves[recentMoves.length - 2] : null;

    for (const limb of avail) {
      for (const charged of [false, true]) {
        const key = `${limb}_${charged ? 'morph' : 'quick'}`;
        const st = ensureMoveStat(key);

        // Hard repeat veto: prevent 3x identical loop unless KO/sever finisher or <=1 intact limb
        if (!oppWeak && avail.length > 1 && lastMove === key && prevMove === key) {
          repeatVetoCount += 1;
          continue;
        }
        // Cooldown penalty after parry or double-block
        const onCooldown = clock < st.cooldownUntil;
        let score = 1.0 * (island.limbs[limb] || 1.0);

        // Range appropriateness
        if (dist > 1.55) {
          if (limb === 'lLeg' || limb === 'rLeg') score *= 1.55;
          if (limb === 'head' && !charged) score *= 0.65;
        } else {
          if (limb === 'lArm' || limb === 'rArm' || limb === 'head' || limb === 'butt') score *= 1.35;
        }

        // Morph probability shaped by island + anti-spam interrupt
        const targetMorphP = Math.max(0.12, Math.min(0.85, prof.morphChance + island.morphBias));
        score *= charged ? (0.45 + targetMorphP) : (1.18 - targetMorphP * 0.45);
        if (spamInfo.chargedCount >= 4 && !charged && (limb === 'lArm' || limb === 'rArm')) {
          score *= 1.0 + spamInfo.scale * 0.85;
        }

        // Recent move & bigram decay (anti-repetition!)
        let recentHits = 0;
        for (let i = 0; i < recentMoves.length; i++) {
          if (recentMoves[i] === key) recentHits += (i + 1) / recentMoves.length;
        }
        score *= Math.max(0.14, 1.0 - recentHits * 0.55);

        if (lastMove) {
          const bg = `${lastMove}>${key}`;
          for (const prevBg of recentBigrams) {
            if (prevBg === bg) score *= 0.42;
          }
        }

        // UCB1 outcome bandit term
        const avgR = st.attempts > 0 ? st.rewardSum / st.attempts : 0.45;
        const ucb = Math.sqrt(Math.log(totalAttempts + 1) / (st.attempts + 1));
        score += (avgR * 0.45 + ucb * 0.55);

        // Soft cooldown suppression (never completely lock out if it's the only option)
        if (onCooldown) score *= 0.10;
        // Finishers shine when opponent is cracking
        if (oppWeak && charged) score *= 1.35;

        // Slight exploratory jitter so bouts stay dynamic and surprising
        score = Math.max(0.02, score * (0.82 + Math.random() * 0.42));
        candidates.push({ limb, charged, key, score });
      }
    }

    if (candidates.length === 0) {
      const pick = avail[Math.floor(Math.random() * avail.length)];
      return { limb: pick, charged: false, key: `${pick}_quick` };
    }

    // Weighted roulette selection favoring top-scoring non-repeated candidates
    let totalW = 0;
    for (const c of candidates) totalW += c.score;
    let r = Math.random() * totalW;
    for (const c of candidates) {
      r -= c.score;
      if (r <= 0) return c;
    }
    return candidates[0];
  }

  function pushRecent(key) {
    if (recentMoves.length > 0) {
      const bg = `${recentMoves[recentMoves.length - 1]}>${key}`;
      recentBigrams.push(bg);
      if (recentBigrams.length > 6) recentBigrams.shift();
    }
    recentMoves.push(key);
    if (recentMoves.length > 8) recentMoves.shift();
    totalDecisions += 1;
  }

  function pickTargetAim(opponent, island, spamInfo) {
    const r = Math.random();
    if (spamInfo.highCount >= 4 && r < spamInfo.scale * 0.65) return 'low';
    if (spamInfo.lowCount >= 4 && r < spamInfo.scale * 0.65) return 'high';
    if (r < island.preferDamaged) {
      if (opponent.limbs.head.intact && opponent.limbs.head.mass < 65) return 'high';
      if ((opponent.limbs.lLeg.intact && opponent.limbs.lLeg.mass < 65) || (opponent.limbs.rLeg.intact && opponent.limbs.rLeg.mass < 65)) return 'low';
    }
    return r < 0.32 ? 'high' : r < 0.66 ? 'mid' : 'low';
  }

  return {
    setDifficulty(d) {
      diff = d;
    },
    reset() {
      thinkTimer = 0;
      activePlan = null;
      clock = 0;
      recentMoves.length = 0;
      recentBigrams.length = 0;
      oppHistory.length = 0;
      lastOppMoveId = null;
      for (const k of Object.keys(moveStats)) delete moveStats[k];
      negDeltaTimer = 0;
      dryExchanges = 0;
      lastSelfHp = 1000;
      lastOppHp = 1000;
      totalDecisions = 0;
      repeatVetoCount = 0;
      lastCounterBias = 'neutral';
    },
    recordOutcome,
    getDebugStats() {
      let cooldownCount = 0;
      let topKey = '—';
      let topScore = -Infinity;
      for (const [k, st] of Object.entries(moveStats)) {
        if (clock < st.cooldownUntil) cooldownCount += 1;
        const avg = st.attempts > 0 ? st.rewardSum / st.attempts : -99;
        if (avg > topScore) { topScore = avg; topKey = k; }
      }
      return {
        currentIsland: ISLANDS[islandIdx].id,
        islandSwitches,
        recentMoves: [...recentMoves],
        blockedMovesCooldown: cooldownCount,
        banditTopMove: topKey,
        totalDecisions,
        repeatVetoCount,
        counterBias: lastCounterBias,
      };
    },
    update(dt, self, opponent, modeInfo = {}) {
      const inp = emptyInput();
      if (modeInfo.trainingStance === 'stand') return inp;
      if (modeInfo.trainingStance === 'guard') {
        inp.guard = true;
        return inp;
      }

      clock += dt;
      const prof = PROFILES[modeInfo.isShowcase ? 'showcase' : diff] || PROFILES.adept;
      const island = ISLANDS[islandIdx];
      observeOpponent(opponent);
      const spamInfo = analyzeOppSpam(prof);

      // Stagnation check for MAP-Elites island migration (4.5s negative HP delta)
      const selfDelta = self.hp - lastSelfHp;
      const oppDelta = opponent.hp - lastOppHp;
      if (selfDelta < oppDelta) {
        negDeltaTimer += dt;
      } else {
        negDeltaTimer = Math.max(0, negDeltaTimer - dt * 0.5);
      }
      lastSelfHp = self.hp;
      lastOppHp = opponent.hp;
      if (negDeltaTimer >= 4.5) switchIsland('negativeHpDelta');

      const dx = opponent.pos[0] - self.pos[0];
      const dist = Math.abs(dx);
      const dir = dx >= 0 ? 1 : -1;
      thinkTimer -= dt;

      // Active plan continuation
      if (activePlan) {
        activePlan.timer -= dt;
        if (activePlan.kind === 'charge') {
          if (activePlan.aim === 'high') inp.aimUp = true;
          if (activePlan.aim === 'low') inp.aimDown = true;
          if (activePlan.timer > 0) {
            inp.limbs[activePlan.limb] = true;
            return inp;
          }
          inp.limbsReleased[activePlan.limb] = true;
          activePlan = null;
          thinkTimer = prof.reactionDelay;
          return inp;
        } else if (activePlan.kind === 'absorb') {
          if (activePlan.timer > 0 && dist > 1.8 && (modeInfo.looseClayPool || 0) > 8) {
            inp.crouch = true;
            inp.guard = true;
            return inp;
          }
          activePlan = null;
        } else if (activePlan.kind === 'airButt') {
          if (!self.isGrounded && activePlan.timer > 0) {
            inp.limbs.butt = true;
            inp.limbsJustPressed.butt = true;
            pushRecent('butt_air');
            activePlan = null;
            return inp;
          }
          if (activePlan.timer <= 0) activePlan = null;
        }
      }

      const nav = modeInfo.nav;
      const navSteer = nav ? nav.computeNavSteering(self, opponent, opponent.pos[0] - dir * 1.35) : null;

      // Defensive reaction (heightened against player-spam!)
      const adaptParryBoost = spamInfo.chargedCount >= 4 ? spamInfo.scale * 0.22 : 0;
      if (opponent.activeHitbox && dist < 2.35 && thinkTimer <= 0.06) {
        if (Math.random() < Math.min(0.82, prof.parryRate + adaptParryBoost)) {
          inp.guard = true;
          inp.guardJustPressed = true;
          if (spamInfo.highCount >= 4) inp.crouch = true;
          thinkTimer = 0.20;
          return inp;
        }
      }

      // Corner escape
      if (navSteer && navSteer.cornerEscape && dist < 2.6 && Math.random() < 0.65) {
        inp.moveX = navSteer.moveX;
        if (navSteer.shouldDash && self.isGrounded) inp.dash = true;
        if (navSteer.shouldJumpObstacle && self.isGrounded) inp.jump = true;
        thinkTimer = 0.16;
        return inp;
      }

      // Scavenge floor clay when injured
      const lostLimbs = ['lArm', 'rArm', 'lLeg', 'rLeg'].filter((k) => !self.limbs[k].intact).length;
      if (lostLimbs >= prof.absorbThreshold && (modeInfo.looseClayPool || 0) >= 18 && dist > 2.2) {
        const cluster = nav ? nav.findNearestClayCluster(self.pos[0]) : null;
        if (cluster && Math.abs(cluster.x - self.pos[0]) > 0.85 && dist > 2.75 && Math.random() < 0.45) {
          inp.moveX = Math.sign(cluster.x - self.pos[0]);
          if (navSteer && navSteer.shouldJumpObstacle && self.isGrounded) inp.jump = true;
          return inp;
        }
        if (Math.random() < (island.id === 'scavenger_trickster' ? 0.12 : 0.06)) {
          activePlan = { kind: 'absorb', timer: 1.05 };
          inp.crouch = true;
          inp.guard = true;
          return inp;
        }
      }

      // Approach / spacing
      if (dist > 1.75) {
        inp.moveX = navSteer && navSteer.moveX !== 0 ? navSteer.moveX : dir;
        if (navSteer && navSteer.shouldJumpObstacle && self.isGrounded && Math.random() < 0.35) {
          inp.jump = true;
        }
        if (dist > 3.1 && thinkTimer <= 0 && Math.random() < 0.32) {
          inp.dash = true;
          thinkTimer = 0.24;
        }
        return inp;
      }

      if (thinkTimer > 0) {
        inp.moveX = dist > 1.25 ? dir * 0.48 : -dir * 0.26;
        return inp;
      }

      // Full Ki Claystorm Nova
      if (self.ki >= 100 && dist < 2.55 && Math.random() < 0.40) {
        inp.burst = true;
        pushRecent('clay_burst');
        thinkTimer = 0.42;
        return inp;
      }

      const aggro = Math.min(0.95, Math.max(0.30, prof.aggression + island.aggroBias));
      if (Math.random() < aggro) {
        const lastKey = recentMoves[recentMoves.length - 1];
        if (self.isGrounded && dist < 2.0 && lastKey !== 'butt_air' && Math.random() < island.airButtChance) {
          inp.jump = true;
          inp.moveX = dir;
          activePlan = { kind: 'airButt', timer: 0.34 };
          thinkTimer = 0.24;
          return inp;
        }

        const cand = pickCandidateMove(self, opponent, dist, prof, spamInfo);
        const aim = pickTargetAim(opponent, island, spamInfo);
        if (aim === 'high') inp.aimUp = true;
        if (aim === 'low') inp.aimDown = true;

        pushRecent(cand.key);
        if (cand.charged) {
          inp.limbs[cand.limb] = true;
          inp.limbsJustPressed[cand.limb] = true;
          activePlan = { kind: 'charge', limb: cand.limb, aim, timer: 0.26 + Math.random() * 0.22 };
        } else {
          inp.limbsJustPressed[cand.limb] = true;
          inp.limbsReleased[cand.limb] = true;
          thinkTimer = prof.reactionDelay + Math.random() * 0.14;
        }
      } else {
        inp.moveX = -dir * 0.6;
        thinkTimer = 0.18;
      }

      return inp;
    },
  };
}
