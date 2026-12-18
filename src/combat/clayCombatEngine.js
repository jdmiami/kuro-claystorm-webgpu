/**
 * 60Hz Anatomical Clay Combat Engine for KURO: CLAYSTORM (WebGPU)
 * Implements:
 *   - 7-zone localized clay degradation (`core`, `head`, `butt`, `lArm`, `rArm`, `lLeg`, `rLeg`)
 *   - Real limb detachment when a limb's clay mass reaches 0 (disables button, forces hopping on 1 leg,
 *     butt-scooting on 0 legs, and Head/Core shatter K.O.!)
 *   - 6 anatomical limb buttons (Tap = Quick, Hold = Charged Clay Morph, Air+Butt = Meteor Butt Drop)
 *   - Up / Neutral / Down directional limb targeting (High -> Head, Mid -> Arms/Core, Low -> Legs/Butt)
 *   - Floor clay re-absorption (`Down + Guard`): pulls fallen clay (yours or opponent's!) into missing/damaged limbs
 *     to regrow patchwork multicolor clay limbs!
 *   - Perfect Parry (`<= 9f` guard press) with `0.18x` time dilation & `+25 Ki`
 */

import { clamp, vec3 } from '../engine/math3d.js';
import {
  CLAY_ARCHETYPES,
  CLAY_MOVES,
  LIMB_IDS,
  ATTACK_LIMBS,
  LIMB_LABELS,
  LIMB_TO_ZONE_INDEX,
  getArchetype,
  resolveMoveForLimb,
} from './clayMoveset.js';
import { evaluateClaySkeleton, triggerOzzHitFlinch } from '../fighter/claySkeleton.js';
import { createClayAiController } from './clayAi.js';
import { createRecastArenaNav } from './recastArenaNav.js';

const FIXED_DT = 1 / 60;
const STAGE_HALF_WIDTH = 6.9;
const GRAVITY = -22.0;
const CHARGE_MORPH_MS = 0.18; // seconds held to enter clay morph charge
const CHARGE_MAX_SEC = 0.72;

function createLimbMap() {
  const m = {};
  for (const id of LIMB_IDS) {
    m[id] = {
      id,
      mass: 100,
      intact: true,
      dents: 0,
      dentSag: 0,
      sameSpotStreak: 0,
      morphScale: 1.0,
      squash: 0,
      patchworkCount: 0,
    };
  }
  return m;
}

function createFighterState(slot, archetypeId) {
  const arch = getArchetype(archetypeId);
  return {
    id: slot,
    archetypeId: arch.id,
    name: arch.name,
    clayRgb: [...arch.clayRgb],
    pos: [slot === 0 ? -2.3 : 2.3, 0, 0],
    vel: [0, 0, 0],
    facing: slot === 0 ? 1 : -1,
    limbs: createLimbMap(),
    lastDentedZone: null,
    // Core integrity mirrors overall structural clay health (0..1000 display scale for familiar HUD clarity)
    hp: 1000,
    maxHp: 1000,
    trailHp: 1000,
    posture: 0,
    ki: 35,
    comboCount: 0,
    animState: 'idle',
    animFrame: 0,
    animProgress: 0,
    moveId: null,
    moveHasHit: false,
    chargingLimb: null,
    chargeTime: 0,
    chargeRatio: 0,
    aimZone: 'mid',
    bodySquash: 0,
    hitstunFrames: 0,
    blockstunFrames: 0,
    hitstopFrames: 0,
    inHitstop: false,
    parryWindowFrames: 0,
    dashFrames: 0,
    isGrounded: true,
    isGuarding: false,
    isAbsorbing: false,
    absorbTargetLimb: null,
    locomotion: 'stride', // 'stride' | 'hop' | 'scoot'
    idleRegenTimer: 0,
    joints: {},
    hurtboxes: [],
    activeHitbox: null,
    koReason: null,
  };
}

export function createClayCombatEngine(events = {}) {
  const ai0 = createClayAiController('showcase');
  const ai1 = createClayAiController('adept');
  const recastNav = createRecastArenaNav();

  let mode = 'showcase'; // 'showcase' | 'arcade' | 'versus' | 'training'
  let phase = 'showcase'; // 'showcase' | 'intro' | 'fight' | 'koSlowMo' | 'roundEnd' | 'matchEnd'
  let phaseTimer = 0;
  let roundNumber = 1;
  let roundTimer = 99;
  let timeScale = 1.0;
  let slowMoTimer = 0;
  let simTime = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  let aiDifficulty = 'adept';
  let trainingStance = 'cpu';
  let bannerText = 'LIVE CLAY SHOWCASE';
  let bannerSubtext = 'CLAY-2.5D · JINGDEZHEN WET KAOLIN SLIP';
  let looseClayPool = 0; // tracks total clay mass knocked onto the arena floor available for vacuum regrowth!

  const trainingStats = {
    lastMoveName: '—',
    lastTargetLimb: '—',
    frameAdvantage: 0,
    startupFrames: 0,
    activeFrames: 0,
    recoveryFrames: 0,
    lastDamage: 0,
    comboDamage: 0,
    looseClayFloor: 0,
  };

  let fighters = [createFighterState(0, 'kaze'), createFighterState(1, 'kuro')];
  let lastBones = [null, null];

  function computeLocomotion(f) {
    const legs = (f.limbs.lLeg.intact ? 1 : 0) + (f.limbs.rLeg.intact ? 1 : 0);
    f.locomotion = legs === 2 ? 'stride' : legs === 1 ? 'hop' : 'scoot';
  }

  function syncHpFromLimbs(f) {
    // Weighted structural clay integrity (Core 45%, Head 25%, Limbs+Butt 30%)
    const l = f.limbs;
    const avgLimbs = (l.lArm.mass + l.rArm.mass + l.lLeg.mass + l.rLeg.mass + l.butt.mass) / 5;
    const weighted = l.core.mass * 0.45 + l.head.mass * 0.25 + avgLimbs * 0.30;
    f.hp = Math.max(0, Math.round(weighted * 10));
    if (!l.head.intact || !l.core.intact) f.hp = 0;
  }

  function resetFighterForRound(f, slot, archId) {
    const fresh = createFighterState(slot, archId || f.archetypeId);
    if (mode === 'training') fresh.ki = 100;
    fighters[slot] = fresh;
    const sk = evaluateClaySkeleton(fresh, simTime);
    lastBones[slot] = sk.bones;
  }

  function resetRound(isNewMatch = false) {
    if (isNewMatch) {
      roundNumber = 1;
      p1Wins = 0;
      p2Wins = 0;
    }
    looseClayPool = 0;
    roundTimer = mode === 'training' ? 999 : 99;
    timeScale = 1.0;
    slowMoTimer = 0;
    resetFighterForRound(fighters[0], 0, fighters[0].archetypeId);
    resetFighterForRound(fighters[1], 1, fighters[1].archetypeId);
    ai0.reset();
    ai1.reset();
    recastNav.reset();
    events.onRoundReset?.({
      roundNumber,
      fighters,
      bones: lastBones,
    });
  }

  function startMatch({
    mode: nextMode = 'arcade',
    p1Archetype = 'kaze',
    p2Archetype = 'kuro',
    aiDifficulty: nextDiff = 'adept',
    trainingStance: nextStance = 'cpu',
  } = {}) {
    mode = nextMode;
    aiDifficulty = nextDiff;
    trainingStance = nextStance;
    ai1.setDifficulty(nextDiff);
    fighters[0].archetypeId = getArchetype(p1Archetype).id;
    fighters[1].archetypeId = getArchetype(p2Archetype).id;
    resetRound(true);

    if (mode === 'showcase') {
      phase = 'showcase';
      bannerText = 'LIVE CLAY SHOWCASE';
      bannerSubtext = 'CLAY-2.5D · WET KAOLIN SLIP';
    } else if (mode === 'training') {
      phase = 'fight';
      bannerText = '';
      bannerSubtext = '';
      events.onRoundTransition?.({ phase: 'fight', text: 'CLAY DOJO LAB', subtext: 'SNIPE LIMBS · HOLD TO MORPH · DOWN+GUARD TO REGROW' });
    } else {
      phase = 'intro';
      phaseTimer = 1.15;
      bannerText = `ROUND ${roundNumber}`;
      bannerSubtext = 'SCULPT OR SHATTER';
      events.onRoundTransition?.({ phase: 'intro', text: bannerText, subtext: bannerSubtext });
    }
  }

  function setShowcase(p1Archetype, p2Archetype) {
    startMatch({ mode: 'showcase', p1Archetype, p2Archetype, aiDifficulty });
  }

  function setTrainingStance(st) {
    trainingStance = st || 'cpu';
  }

  function buildHurtboxes(f) {
    const j = f.joints;
    if (!j.pelvis) return [];
    const boxes = [
      { zone: 'core', a: j.pelvis, b: j.chest, radius: 0.25 },
      { zone: 'butt', a: j.butt, b: j.pelvis, radius: 0.24 },
    ];
    if (f.limbs.head.intact) boxes.push({ zone: 'head', a: j.neck, b: j.head, radius: 0.23 });
    if (f.limbs.lArm.intact) boxes.push({ zone: 'lArm', a: j.shoulderL, b: j.handL, radius: 0.17 });
    if (f.limbs.rArm.intact) boxes.push({ zone: 'rArm', a: j.shoulderR, b: j.handR, radius: 0.17 });
    if (f.limbs.lLeg.intact) boxes.push({ zone: 'lLeg', a: j.hipL, b: j.footL, radius: 0.19 });
    if (f.limbs.rLeg.intact) boxes.push({ zone: 'rLeg', a: j.hipR, b: j.footR, radius: 0.19 });
    f.hurtboxes = boxes;
    return boxes;
  }

  function computeActiveHitbox(f, move) {
    const j = f.joints;
    if (!j.chest) return null;
    const reachBoost = (move.charged ? 0.28 : 0.08) * f.facing;
    const rad = move.charged ? 0.34 : 0.23;
    if (move.limb === 'lArm') return { a: j.elbowL, b: [j.handL[0] + reachBoost, j.handL[1], j.handL[2]], radius: rad };
    if (move.limb === 'rArm') return { a: j.elbowR, b: [j.handR[0] + reachBoost, j.handR[1], j.handR[2]], radius: rad };
    if (move.limb === 'lLeg') return { a: j.kneeL, b: [j.footL[0] + reachBoost, j.footL[1], j.footL[2]], radius: rad };
    if (move.limb === 'rLeg') return { a: j.kneeR, b: [j.footR[0] + reachBoost, j.footR[1], j.footR[2]], radius: rad };
    if (move.limb === 'head') return { a: j.neck, b: [j.head[0] + reachBoost * 1.1, j.head[1], j.head[2]], radius: rad * 1.15 };
    if (move.limb === 'butt') return { a: j.butt, b: [j.butt[0] + reachBoost * 1.15, j.butt[1] - 0.12, j.butt[2]], radius: rad * 1.35 };
    // Claystorm burst nova
    return { a: [f.pos[0] - 0.6, f.pos[1] + 0.9, 0], b: [f.pos[0] + f.facing * 2.1, f.pos[1] + 1.1, 0], radius: 0.85 };
  }

  function startMove(f, move) {
    if (move.kiCost && f.ki < move.kiCost) return false;
    if (move.limb !== 'core' && !f.limbs[move.limb]?.intact) {
      events.onCallout?.({ slot: f.id, text: `${LIMB_LABELS[move.limb].toUpperCase()} MISSING!`, subtext: 'DOWN+GUARD TO REGROW', kind: 'warn' });
      return false;
    }
    if (move.kiCost) f.ki = Math.max(0, f.ki - move.kiCost);
    f.moveId = move.id;
    f.animState = move.id;
    f.animFrame = 0;
    f.animProgress = 0;
    f.moveHasHit = false;
    f.chargingLimb = null;
    f.chargeTime = 0;
    f.chargeRatio = 0;
    f.isAbsorbing = false;
    if (move.lunge) f.vel[0] += f.facing * move.lunge;
    if (move.diveVelY) {
      f.vel[1] = move.diveVelY;
      f.vel[0] = f.facing * 4.4;
    }
    if (move.id === 'clay_burst') {
      events.onUltimate?.({ attacker: f.id, pos: [...f.pos], color: f.clayRgb });
      events.onCallout?.({ slot: f.id, text: 'CLAYSTORM NOVA', subtext: 'SPLAT BURST', kind: 'ult' });
    } else {
      events.onWhoosh?.({ weight: move.charged ? 1.0 : 0.45, limb: move.limb });
    }
    return true;
  }

  function selectHitZone(attacker, defender, move, hitPos) {
    // Respect explicit High/Mid/Low directional targeting while checking real intact zones!
    const aim = attacker.aimZone;
    const intact = (z) => defender.limbs[z]?.intact;
    if (aim === 'high' && intact('head')) return 'head';
    if (aim === 'low') {
      if (intact('lLeg') && (!intact('rLeg') || Math.random() < 0.5)) return 'lLeg';
      if (intact('rLeg')) return 'rLeg';
      return 'butt';
    }
    // Neutral/Mid: check closest hurtbox to impact point, preferring default limb or arms
    let bestZone = 'core';
    let bestDist = Infinity;
    for (const hb of defender.hurtboxes) {
      const mid = [(hb.a[0] + hb.b[0]) * 0.5, (hb.a[1] + hb.b[1]) * 0.5, (hb.a[2] + hb.b[2]) * 0.5];
      let d = vec3.dist(hitPos, mid);
      if (hb.zone === move.defaultTarget) d *= 0.72;
      if (hb.zone === 'core') d *= 1.15;
      if (d < bestDist) {
        bestDist = d;
        bestZone = hb.zone;
      }
    }
    return bestZone;
  }

  function applyHit(attacker, defender, move, hitPos, overrideZone = null) {
    const archA = getArchetype(attacker.archetypeId);
    const dmgScale = archA.powerMult;
    const targetZone = overrideZone && defender.limbs[overrideZone] ? overrideZone : selectHitZone(attacker, defender, move, hitPos);

    // 1. Perfect Parry Check!
    if (defender.parryWindowFrames > 0) {
      defender.parryWindowFrames = 0;
      defender.animState = 'parrySuccess';
      defender.animFrame = 0;
      defender.ki = clamp(defender.ki + 25, 0, 100);
      defender.posture = Math.max(0, defender.posture - 30);
      attacker.hitstunFrames = 26;
      attacker.moveId = null;
      attacker.activeHitbox = null;
      attacker.animState = 'hitstun';
      attacker.vel[0] = -attacker.facing * 5.2;
      timeScale = 0.18;
      slowMoTimer = 0.42;
      const atkAi = attacker.id === 0 ? ai0 : ai1;
      atkAi.recordOutcome?.('parry', { move, moveId: move.id });
      events.onParry?.({ defender: defender.id, attacker: attacker.id, pos: hitPos });
      events.onCallout?.({ slot: defender.id, text: 'PERFECT PARRY', subtext: '+25 KI · TIME SLOW', kind: 'parry' });
      return;
    }

    // 2. Guard / Block Check!
    if (defender.isGuarding && defender.hitstunFrames <= 0) {
      defender.posture = clamp(defender.posture + move.postureDamage * dmgScale, 0, 100);
      defender.blockstunFrames = move.blockstun;
      defender.vel[0] = attacker.facing * move.knockback[0] * 0.45;
      attacker.hitstopFrames = Math.max(2, Math.floor(move.hitstop * 0.6));
      defender.hitstopFrames = attacker.hitstopFrames;
      triggerOzzHitFlinch(defender, targetZone, attacker.facing, 0.55);

      const atkAi = attacker.id === 0 ? ai0 : ai1;
      if (defender.posture >= 100) {
        // GUARD CRUSH!
        defender.posture = 0;
        defender.isGuarding = false;
        defender.hitstunFrames = 34;
        defender.animState = 'guardCrush';
        defender.animFrame = 0;
        atkAi.recordOutcome?.('guardCrush', { move, moveId: move.id });
        events.onGuardCrush?.({ defender: defender.id, pos: hitPos, dir: [attacker.facing, 0.25, 0], targetZone });
        events.onCallout?.({ slot: attacker.id, text: 'CLAY CRUSH!', subtext: 'GUARD SHATTERED', kind: 'crush' });
      } else {
        atkAi.recordOutcome?.('block', { move, moveId: move.id });
        events.onBlock?.({ defender: defender.id, pos: hitPos, dir: [attacker.facing, 0.1, 0], targetZone });
      }
      return;
    }

    // 3. Direct Localized Clay Impact!!
    const limbObj = defender.limbs[targetZone];
    const prevIntact = limbObj.intact;
    const prevDents = limbObj.dents;
    const isSameSpot = defender.lastDentedZone === targetZone && prevDents >= 0.15;
    defender.lastDentedZone = targetZone;
    limbObj.sameSpotStreak = isSameSpot ? (limbObj.sameSpotStreak + 1) : 1;

    const dentFatigue = (move.charged ? 1.0 : 0.58) + prevDents * 0.90 + (isSameSpot ? 0.22 : 0);
    const limbLoss = Math.round(move.limbDamage * dmgScale * dentFatigue);
    const coreLoss = Math.round(move.coreDamage * dmgScale * (move.charged ? 1.0 : 0.65 + prevDents * 0.55));
    triggerOzzHitFlinch(defender, targetZone, attacker.facing, move.charged ? 1.35 : 0.85);

    // In showcase mode, allow dramatic limb loss & regrowth without killing fighters permanently!
    const minCore = mode === 'showcase' ? 28 : 0;
    const minHead = mode === 'showcase' ? 25 : 0;

    if (targetZone === 'head') {
      limbObj.mass = Math.max(minHead, limbObj.mass - limbLoss);
    } else if (targetZone === 'core') {
      limbObj.mass = Math.max(minCore, limbObj.mass - limbLoss);
    } else {
      limbObj.mass = Math.max(0, limbObj.mass - limbLoss);
    }
    defender.limbs.core.mass = Math.max(minCore, defender.limbs.core.mass - coreLoss);

    // Accumulate localized denting & downward clay slump; same-spot hits cave inward!
    const dentGain = (move.charged ? 0.42 : 0.24) + (isSameSpot ? 0.10 : 0);
    limbObj.dents = clamp(prevDents + dentGain, 0, 1);
    limbObj.dentSag = clamp((limbObj.dentSag || 0) + (isSameSpot ? 0.16 : 0.06) + (move.charged ? 0.14 : 0), 0, 0.65);
    limbObj.squash = clamp(limbObj.squash + Math.max(move.squash, 0.14 + prevDents * 0.16), 0, 0.75);

    const isHardPunch = Boolean(move.charged || move.impactForce >= 9.5);
    const dentCollapsed = !move.launches && ((isSameSpot && limbObj.dents >= 0.65 && limbObj.sameSpotStreak >= 2) || prevDents >= 0.72);

    if (dentCollapsed) {
      defender.bodySquash = clamp(defender.bodySquash + 0.38, 0, 0.75);
    } else if (move.squash > 0.25) {
      defender.bodySquash = clamp(defender.bodySquash + move.squash * 0.9, 0, 0.72);
    }

    // Check Localized Limb Detachment!
    let severedLimb = null;
    if (prevIntact && limbObj.mass <= 0 && targetZone !== 'butt') {
      limbObj.intact = false;
      severedLimb = targetZone;
      looseClayPool = Math.min(400, looseClayPool + 45);
      recastNav.recordClayDrop(hitPos[0], 6.5);
      computeLocomotion(defender);
      events.onLimbSever?.({
        victim: defender.id,
        attacker: attacker.id,
        limb: targetZone,
        pos: hitPos,
        dirX: attacker.facing,
        attackerColor: attacker.clayRgb,
        victimColor: defender.clayRgb,
      });
      if (targetZone === 'head') {
        defender.koReason = 'HEAD SHATTERED';
        events.onCallout?.({ slot: attacker.id, text: 'HEAD POPPED OFF!', subtext: 'CLAY K.O.', kind: 'sever' });
      } else if (targetZone === 'core') {
        defender.koReason = 'CORE COLLAPSED';
      } else {
        const sub =
          defender.locomotion === 'hop'
            ? 'FORCED TO HOP!'
            : defender.locomotion === 'scoot'
              ? 'BUTT-SCOOT MODE!'
              : `${LIMB_LABELS[targetZone].toUpperCase()} DISABLED!`;
        events.onCallout?.({
          slot: attacker.id,
          text: `${LIMB_LABELS[targetZone].toUpperCase()} LOST!`,
          subtext: sub,
          kind: 'sever',
        });
      }
    }

    // Only knock clay onto the floor on hard punches, heavily fatigued spots, or full limb detachment!
    const clayShearedOff = isHardPunch || dentCollapsed || prevDents >= 0.72 || severedLimb !== null;
    if (clayShearedOff) {
      const dropAmt = limbLoss * 0.75 + coreLoss * 0.45;
      looseClayPool = Math.min(400, looseClayPool + dropAmt);
      recastNav.recordClayDrop(hitPos[0], dropAmt * 0.12);
    }
    const detachStrength = severedLimb
      ? 0.60
      : isHardPunch
        ? clamp(0.24 + prevDents * 0.24, 0.24, 0.48)
        : clayShearedOff
          ? 0.22
          : 0.0;

    syncHpFromLimbs(defender);

    // Stun, Knockback, Launch, Combo & Ki
    defender.hitstunFrames = dentCollapsed ? Math.max(move.hitstun, 30) : move.hitstun;
    defender.moveId = null;
    defender.activeHitbox = null;
    defender.chargingLimb = null;
    defender.chargeRatio = 0;
    defender.isAbsorbing = false;
    defender.animFrame = 0;
    defender.animState = dentCollapsed ? 'knockdown' : move.launches ? 'launched' : 'hitstun';
    if (dentCollapsed) {
      events.onCallout?.({ slot: attacker.id, text: 'DENT CAVED IN!', subtext: 'SAME SPOT COLLAPSED', kind: 'crush' });
    }
    defender.vel[0] = attacker.facing * move.knockback[0];
    if (move.knockback[1] > 0) {
      defender.vel[1] = Math.max(defender.vel[1], move.knockback[1]);
      if (move.knockback[1] > 2.2) defender.isGrounded = false;
    }

    attacker.hitstopFrames = move.hitstop;
    defender.hitstopFrames = move.hitstop;
    attacker.ki = clamp(attacker.ki + (move.kiGain || 10), 0, 100);
    defender.ki = clamp(defender.ki + 7, 0, 100);
    attacker.comboCount += 1;
    defender.idleRegenTimer = 0;

    // Training Lab telemetry
    if (attacker.id === 0) {
      const adv = move.hitstun - Math.max(0, move.recovery - Math.max(0, attacker.animFrame - move.startup));
      trainingStats.lastMoveName = move.name;
      trainingStats.lastTargetLimb = LIMB_LABELS[targetZone] || targetZone;
      trainingStats.frameAdvantage = adv;
      trainingStats.startupFrames = move.startup;
      trainingStats.activeFrames = move.active;
      trainingStats.recoveryFrames = move.recovery;
      trainingStats.lastDamage = limbLoss + coreLoss;
      trainingStats.comboDamage = attacker.comboCount <= 1 ? trainingStats.lastDamage : trainingStats.comboDamage + trainingStats.lastDamage;
    }

    const atkAi = attacker.id === 0 ? ai0 : ai1;
    atkAi.recordOutcome?.(severedLimb ? 'sever' : 'hit', { move, moveId: move.id });

    events.onHit?.({
      attacker: attacker.id,
      defender: defender.id,
      move,
      targetZone,
      targetZoneIndex: LIMB_TO_ZONE_INDEX[targetZone],
      pos: hitPos,
      dir: [attacker.facing, move.launches ? 0.65 : 0.2, 0],
      impactRadius: move.impactRadius,
      impactForce: move.impactForce,
      squash: move.squash,
      severedLimb,
      clayShearedOff,
      detachStrength,
      dentCollapsed,
      dentDepth: limbObj.dents,
      dentSag: limbObj.dentSag,
      sameSpotStreak: limbObj.sameSpotStreak,
      attackerColor: attacker.clayRgb,
      defenderColor: defender.clayRgb,
      isButtSlam: move.limb === 'butt' && move.charged,
    });

    // Check K.O. (Head lost OR Core collapsed)
    if (mode !== 'showcase' && mode !== 'training' && (!defender.limbs.head.intact || !defender.limbs.core.intact || defender.hp <= 0)) {
      triggerKO(attacker.id, defender.id, defender.koReason || 'CLAY OBLITERATED');
    }
  }

  function triggerKO(winnerSlot, loserSlot, reason) {
    if (phase === 'koSlowMo' || phase === 'roundEnd' || phase === 'matchEnd') return;
    const loser = fighters[loserSlot];
    const winner = fighters[winnerSlot];
    loser.limbs.core.intact = false;
    loser.animState = 'defeat';
    winner.animState = 'victory';
    if (winnerSlot === 0) p1Wins += 1;
    else p2Wins += 1;
    phase = 'koSlowMo';
    phaseTimer = 1.65;
    timeScale = 0.22;
    bannerText = 'CLAY K.O.!';
    bannerSubtext = `${winner.name} — ${reason}`;
    events.onKO?.({ winner: winnerSlot, loser: loserSlot, reason, pos: [...loser.pos] });
    events.onRoundTransition?.({ phase: 'koSlowMo', text: bannerText, subtext: bannerSubtext });
  }

  function findBestRegrowLimb(f) {
    // Prioritize severed arms/legs first, then lowest-mass limb/head/core!
    const severPriority = ['lLeg', 'rLeg', 'lArm', 'rArm'];
    for (const k of severPriority) {
      if (!f.limbs[k].intact) return k;
    }
    let lowest = 'core';
    let lowMass = 100;
    for (const k of LIMB_IDS) {
      if (f.limbs[k].mass < lowMass) {
        lowMass = f.limbs[k].mass;
        lowest = k;
      }
    }
    return lowMass < 99 ? lowest : null;
  }

  function limbToMpmBoneSlot(limbId) {
    switch (limbId) {
      case 'head': return 1;
      case 'butt': return 2;
      case 'lArm': return 4;
      case 'rArm': return 6;
      case 'lLeg': return 8;
      case 'rLeg': return 10;
      default: return 0;
    }
  }

  function stepFighter(f, opp, input, dt) {
    const arch = getArchetype(f.archetypeId);
    f.facing = opp.pos[0] >= f.pos[0] ? 1 : -1;
    f.aimZone = input.aimUp ? 'high' : input.aimDown ? 'low' : 'mid';
    f.bodySquash = Math.max(0, f.bodySquash - dt * 1.15);
    f.trailHp += (f.hp - f.trailHp) * clamp(dt * 4.5, 0, 1);

    // Decay limb morphScale smoothly back to 1.0 when idle
    for (const id of LIMB_IDS) {
      const l = f.limbs[id];
      if (f.chargingLimb !== id && (!f.moveId || CLAY_MOVES[f.moveId]?.limb !== id)) {
        l.morphScale += (1.0 - l.morphScale) * clamp(dt * 10, 0, 1);
      }
      l.squash = Math.max(0, l.squash - dt * 0.9);
      l.dentSag = Math.max(0, (l.dentSag || 0) - dt * 0.035);
    }

    if (f.hitstopFrames > 0) {
      f.hitstopFrames -= 1;
      f.inHitstop = true;
      return;
    }
    f.inHitstop = false;

    if (f.parryWindowFrames > 0) f.parryWindowFrames -= 1;
    if (f.dashFrames > 0) f.dashFrames -= 1;

    // Stun states
    if (f.hitstunFrames > 0) {
      f.hitstunFrames -= 1;
      if (f.hitstunFrames === 0) {
        f.animState = 'idle';
        opp.comboCount = 0;
      }
    } else if (f.blockstunFrames > 0) {
      f.blockstunFrames -= 1;
      f.isGuarding = true;
      if (f.blockstunFrames === 0) f.animState = 'idle';
    } else if (phase === 'fight' || phase === 'showcase') {
      f.isGuarding = false;
      f.isAbsorbing = false;
      f.absorbTargetLimb = null;

      // Active attack execution
      if (f.moveId) {
        const move = CLAY_MOVES[f.moveId];
        f.animFrame += 1;
        const total = move.startup + move.active + move.recovery;
        f.animProgress = clamp(f.animFrame / Math.max(total, 1), 0, 1);

        // Inflate limb particles right through startup & active frames!
        if (f.limbs[move.limb]) {
          const curve = Math.sin(clamp(f.animFrame / Math.max(move.startup + move.active, 1), 0, 1) * Math.PI);
          f.limbs[move.limb].morphScale = 1.0 + (move.morphPeak - 1.0) * (0.35 + 0.65 * curve);
        }

        if (f.animFrame >= move.startup && f.animFrame < move.startup + move.active) {
          f.activeHitbox = computeActiveHitbox(f, move);
          if (f.animFrame === move.startup && f.activeHitbox) {
            events.onMoveActive?.({
              slot: f.id,
              move,
              pos: [...f.activeHitbox.b],
              dirX: f.facing,
              limb: move.limb,
              charged: Boolean(move.charged),
              color: f.clayRgb,
            });
          }
        } else {
          f.activeHitbox = null;
        }

        if (f.animFrame >= total) {
          f.moveId = null;
          f.activeHitbox = null;
          f.animState = 'idle';
          f.animFrame = 0;
          f.animProgress = 0;
        }
      } else {
        // Free neutral / charging / guard / clay re-absorption
        f.activeHitbox = null;

        // 1. Claystorm Splat Nova (100 Ki burst)
        if (input.burst && f.ki >= 100) {
          startMove(f, CLAY_MOVES.clay_burst);
        }
        // 2. Floor Clay Vacuum Re-Absorption (`Down + Guard` when floor clay exists!)
        else if (input.crouch && input.guard && f.isGrounded) {
          const regrowLimb = findBestRegrowLimb(f);
          if (regrowLimb && looseClayPool > 1) {
            f.isAbsorbing = true;
            f.absorbTargetLimb = regrowLimb;
            f.animState = 'absorb';
            f.vel[0] *= 0.7;
            const gain = 36 * dt;
            const pull = Math.min(looseClayPool, gain);
            looseClayPool -= pull;
            const tgt = f.limbs[regrowLimb];
            const wasBroken = !tgt.intact;
            tgt.mass = clamp(tgt.mass + pull * 1.15, 0, 100);
            tgt.dents = Math.max(0, tgt.dents - dt * 0.5);
            tgt.dentSag = Math.max(0, (tgt.dentSag || 0) - dt * 0.55);
            tgt.patchworkCount += pull * 0.1;
            if (wasBroken && tgt.mass >= 35) {
              tgt.intact = true;
              computeLocomotion(f);
              events.onLimbRegrow?.({ slot: f.id, limb: regrowLimb, pos: [...f.pos] });
              events.onCallout?.({
                slot: f.id,
                text: `${LIMB_LABELS[regrowLimb].toUpperCase()} REGROWN!`,
                subtext: 'PATCHWORK CLAY',
                kind: 'regrow',
              });
            }
            syncHpFromLimbs(f);
          } else {
            f.isGuarding = true;
            f.animState = 'guard';
          }
        }
        // 3. Guard & Perfect Parry
        else if (input.guard) {
          f.isGuarding = true;
          f.chargingLimb = null;
          f.chargeTime = 0;
          f.chargeRatio = 0;
          f.animState = 'guard';
          if (input.guardJustPressed) {
            f.parryWindowFrames = 9 + (arch.parryBonus || 0);
          }
        }
        // 4. 6 Anatomical Limb Buttons (Tap = Quick, Hold = Clay Morph Charge, Release = Strike!)
        else {
          let triggered = false;
          // If already charging a limb
          if (f.chargingLimb) {
            const cl = f.chargingLimb;
            if (!f.limbs[cl]?.intact) {
              f.chargingLimb = null;
              f.chargeTime = 0;
              f.chargeRatio = 0;
            } else if (input.limbs[cl] && f.chargeTime < CHARGE_MAX_SEC) {
              f.chargeTime += dt;
              f.chargeRatio = clamp(f.chargeTime / CHARGE_MAX_SEC, 0, 1);
              f.animState = 'charging';
              const targetMove = resolveMoveForLimb(cl, { charged: true, isGrounded: f.isGrounded });
              f.limbs[cl].morphScale = 1.0 + (targetMove.morphPeak - 1.0) * f.chargeRatio;
              f.vel[0] *= 0.84;
              triggered = true;
            } else {
              // Released OR reached max inflation -> fire Quick or Morphed Clay Attack!
              const isCharged = f.chargeTime >= CHARGE_MORPH_MS;
              const move = resolveMoveForLimb(cl, { charged: isCharged, isGrounded: f.isGrounded });
              startMove(f, move);
              triggered = true;
            }
          }

          // Check newly pressed limb buttons
          if (!triggered) {
            for (const limbId of ATTACK_LIMBS) {
              if (input.limbsJustPressed[limbId]) {
                if (!f.limbs[limbId].intact) {
                  events.onCallout?.({
                    slot: f.id,
                    text: `${LIMB_LABELS[limbId].toUpperCase()} BROKEN`,
                    subtext: 'HOLD DOWN+GUARD TO REGROW',
                    kind: 'warn',
                  });
                  break;
                }
                // Air + Butt fires Meteor Butt Drop immediately!
                if (limbId === 'butt' && !f.isGrounded) {
                  startMove(f, CLAY_MOVES.butt_air);
                  triggered = true;
                  break;
                }
                // If already released same frame (tap), fire quick immediately; otherwise begin hold-to-morph!
                if (input.limbsReleased[limbId] || !input.limbs[limbId]) {
                  startMove(f, resolveMoveForLimb(limbId, { charged: false, isGrounded: f.isGrounded }));
                } else {
                  f.chargingLimb = limbId;
                  f.chargeTime = 0;
                  f.chargeRatio = 0.08;
                  f.animState = 'charging';
                }
                triggered = true;
                break;
              }
            }
          }

          // 5. Movement, Dash & Locomotion Degradation (Stride / Hop / Butt-Scoot!)
          if (!triggered) {
            const locoSpeed = f.locomotion === 'stride' ? 1.0 : f.locomotion === 'hop' ? 0.68 : 0.42;
            const baseSpeed = 4.9 * arch.speedMult * locoSpeed;

            if (input.dash && f.dashFrames <= 0 && f.isGrounded) {
              const dDir = Math.abs(input.moveX) > 0.1 ? Math.sign(input.moveX) : f.facing;
              f.vel[0] = dDir * (f.locomotion === 'scoot' ? 5.6 : 9.4);
              f.dashFrames = 14;
              events.onDash?.({ slot: f.id, pos: [...f.pos], dirX: dDir, color: f.clayRgb });
            } else if (Math.abs(input.moveX) > 0.12 && !input.crouch) {
              f.vel[0] = input.moveX * baseSpeed;
              f.animState = input.moveX * f.facing > 0 ? 'walkFwd' : 'walkBack';
            } else if (input.crouch && f.isGrounded) {
              f.vel[0] *= 0.72;
              f.animState = 'crouch';
            } else {
              f.vel[0] *= 0.78;
              if (f.isGrounded) f.animState = 'idle';
            }

            if (input.jump && f.isGrounded) {
              // 0 legs = short scrappy Butt-Bounce hop! 1 leg = medium hop! 2 legs = full martial leap!
              const jumpVel = f.locomotion === 'stride' ? 9.8 : f.locomotion === 'hop' ? 7.6 : 5.4;
              f.vel[1] = jumpVel;
              f.isGrounded = false;
              f.animState = 'jump';
            }
          }
        }
      }
    }

    // Physics integration
    if (!f.isGrounded || f.vel[1] > 0) {
      f.vel[1] += GRAVITY * dt;
    }
    f.pos[0] += f.vel[0] * dt;
    f.pos[1] += f.vel[1] * dt;
    f.vel[0] *= f.isGrounded ? 0.88 : 0.97;

    if (f.pos[1] <= 0) {
      if (!f.isGrounded && f.moveId === 'butt_air') {
        // Meteor Butt Drop landing shockwave blasts floor clay everywhere!
        events.onGroundSlam?.({ slot: f.id, pos: [f.pos[0], 0.08, 0], color: f.clayRgb });
      }
      f.pos[1] = 0;
      if (f.vel[1] < -4.0 && f.animState === 'launched') {
        // Clay ground-bounce!
        f.vel[1] = -f.vel[1] * 0.34;
        f.bodySquash = clamp(f.bodySquash + 0.35, 0, 0.72);
      } else {
        f.vel[1] = 0;
        f.isGrounded = true;
        if (f.animState === 'jump' || f.animState === 'fall') f.animState = 'idle';
      }
    } else if (f.vel[1] < -1.0 && !f.moveId && f.hitstunFrames <= 0) {
      f.animState = 'fall';
    }

    f.pos[0] = clamp(f.pos[0], -STAGE_HALF_WIDTH, STAGE_HALF_WIDTH);
    f.posture = Math.max(0, f.posture - dt * 7.5);

    // Training auto-regen after 2.4s idle so players can lab dismemberment cleanly!
    if (mode === 'training') {
      f.ki = Math.min(100, f.ki + dt * 16);
      f.idleRegenTimer += dt;
      if (f.id === 1 && f.idleRegenTimer > 3.6 && f.hitstunFrames <= 0) {
        let changed = false;
        for (const id of LIMB_IDS) {
          if (f.limbs[id].mass < 100 || !f.limbs[id].intact) {
            f.limbs[id].mass = Math.min(100, f.limbs[id].mass + dt * 45);
            if (f.limbs[id].mass >= 50) f.limbs[id].intact = true;
            f.limbs[id].dents = Math.max(0, f.limbs[id].dents - dt * 0.5);
            changed = true;
          }
        }
        if (changed) {
          computeLocomotion(f);
          syncHpFromLimbs(f);
        }
      }
    }
  }

  function resolvePushbox() {
    const p1 = fighters[0], p2 = fighters[1];
    const dx = p2.pos[0] - p1.pos[0];
    const minSep = 0.88;
    if (Math.abs(dx) < minSep && Math.abs(p1.pos[1] - p2.pos[1]) < 1.2) {
      const push = (minSep - Math.abs(dx)) * 0.5;
      const sign = dx >= 0 ? 1 : -1;
      p1.pos[0] = clamp(p1.pos[0] - sign * push, -STAGE_HALF_WIDTH, STAGE_HALF_WIDTH);
      p2.pos[0] = clamp(p2.pos[0] + sign * push, -STAGE_HALF_WIDTH, STAGE_HALF_WIDTH);
    }
  }

  function checkHitCollisions() {
    for (let i = 0; i < 2; i++) {
      const atk = fighters[i];
      const def = fighters[1 - i];
      if (!atk.activeHitbox || atk.moveHasHit || !atk.moveId) continue;
      const move = CLAY_MOVES[atk.moveId];
      if (!move) continue;

      let hitPoint = null;
      for (const hb of def.hurtboxes) {
        const d = vec3.distSegToSeg(atk.activeHitbox.a, atk.activeHitbox.b, hb.a, hb.b);
        if (d <= atk.activeHitbox.radius + hb.radius) {
          hitPoint = [
            (atk.activeHitbox.b[0] + (hb.a[0] + hb.b[0]) * 0.5) * 0.5,
            (atk.activeHitbox.b[1] + (hb.a[1] + hb.b[1]) * 0.5) * 0.5,
            0,
          ];
          break;
        }
      }
      if (hitPoint) {
        atk.moveHasHit = true;
        applyHit(atk, def, move, hitPoint);
      }
    }
  }

  function step(rawDt, p1RawInput, p2RawInput, debrisEngine = null) {
    const dt = clamp(rawDt, 0.001, 0.05);
    if (slowMoTimer > 0) {
      slowMoTimer -= dt;
      if (slowMoTimer <= 0 && phase !== 'koSlowMo') timeScale = 1.0;
    }

    const scaledDt = dt * timeScale;
    simTime += scaledDt;

    // Phase state machine
    if (phase === 'intro') {
      phaseTimer -= dt;
      if (phaseTimer <= 0) {
        phase = 'fight';
        bannerText = 'FIGHT!';
        bannerSubtext = '';
        events.onRoundTransition?.({ phase: 'fight', text: 'FIGHT!', subtext: 'BREAK THEIR CLAY' });
      }
    } else if (phase === 'koSlowMo') {
      phaseTimer -= dt;
      if (phaseTimer <= 0) {
        timeScale = 1.0;
        if (p1Wins >= 2 || p2Wins >= 2) {
          phase = 'matchEnd';
          const winSlot = p1Wins >= 2 ? 0 : 1;
          bannerText = `${fighters[winSlot].name} WINS!`;
          bannerSubtext = `${p1Wins} — ${p2Wins}`;
          events.onMatchEnd?.({ winner: winSlot, winnerName: fighters[winSlot].name, p1Wins, p2Wins });
        } else {
          phase = 'roundEnd';
          phaseTimer = 1.3;
        }
      }
    } else if (phase === 'roundEnd') {
      phaseTimer -= dt;
      if (phaseTimer <= 0) {
        roundNumber += 1;
        resetRound(false);
        phase = 'intro';
        phaseTimer = 1.1;
        bannerText = `ROUND ${roundNumber}`;
        bannerSubtext = 'RESHAPED & READY';
        events.onRoundTransition?.({ phase: 'intro', text: bannerText, subtext: bannerSubtext });
      }
    }

    if (phase === 'fight' && mode !== 'training') {
      roundTimer = Math.max(0, roundTimer - scaledDt);
      if (roundTimer <= 0) {
        const winSlot = fighters[0].hp >= fighters[1].hp ? 0 : 1;
        triggerKO(winSlot, 1 - winSlot, 'TIME OVER — MORE CLAY INTACT');
      }
    }

    recastNav.update(scaledDt, fighters[1], fighters[0], debrisEngine);

    // Gather inputs (AI for Showcase / Arcade / Training P2)
    const p1In = mode === 'showcase'
      ? ai0.update(scaledDt, fighters[0], fighters[1], { isShowcase: true, looseClayPool, nav: recastNav })
      : p1RawInput;
    const p2In = mode === 'versus'
      ? p2RawInput
      : ai1.update(scaledDt, fighters[1], fighters[0], {
          isShowcase: mode === 'showcase',
          trainingStance: mode === 'training' ? trainingStance : null,
          looseClayPool,
          nav: recastNav,
        });

    stepFighter(fighters[0], fighters[1], p1In, scaledDt);
    stepFighter(fighters[1], fighters[0], p2In, scaledDt);
    resolvePushbox();

    // Update 3D skeleton poses & 12-bone MPM transforms
    const s0 = evaluateClaySkeleton(fighters[0], simTime);
    const s1 = evaluateClaySkeleton(fighters[1], simTime);
    lastBones[0] = s0.bones;
    lastBones[1] = s1.bones;
    buildHurtboxes(fighters[0]);
    buildHurtboxes(fighters[1]);

    if (phase === 'fight' || phase === 'showcase') {
      checkHitCollisions();
    }

    trainingStats.looseClayFloor = Math.round(looseClayPool);
    return {
      bones: lastBones,
      absorbInfo: fighters.map((f) => ({
        active: f.isAbsorbing,
        pos: [...f.pos],
        targetBone: limbToMpmBoneSlot(f.absorbTargetLimb),
        targetZone: LIMB_TO_ZONE_INDEX[f.absorbTargetLimb] ?? 0,
      })),
    };
  }

  /** Direct QA / accessibility helper to test any limb attack, severing, or regrowth cleanly. */
  function forceAction(slot, action, opts = {}) {
    const f = fighters[slot];
    const opp = fighters[1 - slot];
    if (!f || !opp) return false;
    if (action === 'hitSpot') {
      const zone = opts.zone || opts.limb || 'lArm';
      const move = resolveMoveForLimb(opts.attackerLimb || 'lArm', { charged: Boolean(opts.charged), isGrounded: true });
      const jointKey = zone === 'lArm' ? 'handL' : zone === 'rArm' ? 'handR' : zone === 'head' ? 'head' : zone === 'butt' ? 'butt' : 'chest';
      const jointPos = f.joints?.[jointKey];
      const hitPos = jointPos ? [...jointPos] : [f.pos[0], 1.05, 0];
      f.isGuarding = false;
      f.parryWindowFrames = 0;
      applyHit(opp, f, move, hitPos, zone);
      return true;
    }
    if (action === 'sever' && opts.limb && f.limbs[opts.limb]) {
      f.limbs[opts.limb].mass = 0;
      f.limbs[opts.limb].intact = false;
      looseClayPool = Math.min(400, looseClayPool + 65);
      recastNav.recordClayDrop(f.pos[0], 7.0);
      computeLocomotion(f);
      syncHpFromLimbs(f);
      events.onLimbSever?.({ victim: f.id, attacker: opp.id, limb: opts.limb, pos: [...f.pos], dirX: opp.facing, attackerColor: opp.clayRgb, victimColor: f.clayRgb });
      return true;
    }
    if (action === 'absorb') {
      looseClayPool = Math.max(looseClayPool, 120);
      f.isAbsorbing = true;
      return true;
    }
    if (action === 'burst') {
      f.ki = 100;
      return startMove(f, CLAY_MOVES.clay_burst);
    }
    if (ATTACK_LIMBS.includes(action)) {
      if (opts.aim) f.aimZone = opts.aim;
      return startMove(f, resolveMoveForLimb(action, { charged: Boolean(opts.charged), isGrounded: opts.air ? false : f.isGrounded }));
    }
    return false;
  }

  // Initialize showcase poses immediately
  resetRound(true);

  return {
    startMatch,
    setShowcase,
    setTrainingStance,
    step,
    forceAction,
    getBones() { return lastBones; },
    getNavStats() { return recastNav.getStats(); },
    getState() {
      return {
        mode,
        phase,
        bannerText,
        bannerSubtext,
        roundNumber,
        roundTimer: Math.ceil(roundTimer),
        timeScale,
        p1Wins,
        p2Wins,
        looseClayPool: Math.round(looseClayPool),
        trainingStats: { ...trainingStats },
        aiStats: {
          p1: ai0.getDebugStats(),
          p2: ai1.getDebugStats(),
        },
        fighters,
      };
    },
  };
}
