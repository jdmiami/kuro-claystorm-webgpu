/**
 * Tactical 6-Limb Clay AI Controller for KURO: CLAYSTORM
 * Adapts dynamically to remaining intact limbs:
 *   - Uses Headbutts & Butt Slams creatively (especially when arms or legs are lost!)
 *   - Targets opponent's damaged limbs via High/Mid/Low aim
 *   - Holds limb buttons for charged clay-morph smashes & Meteor Air Butt Drops
 *   - Vacuums fallen clay off the floor (`crouch + guard`) to regrow severed limbs when safe!
 */

import { ATTACK_LIMBS } from './clayMoveset.js';

const PROFILES = {
  novice: { aggression: 0.42, parryRate: 0.14, morphChance: 0.25, absorbThreshold: 1, reactionDelay: 0.28 },
  adept: { aggression: 0.68, parryRate: 0.36, morphChance: 0.48, absorbThreshold: 1, reactionDelay: 0.15 },
  master: { aggression: 0.88, parryRate: 0.62, morphChance: 0.66, absorbThreshold: 1, reactionDelay: 0.07 },
  showcase: { aggression: 0.80, parryRate: 0.42, morphChance: 0.62, absorbThreshold: 1, reactionDelay: 0.10 },
};

export function createClayAiController(difficulty = 'adept') {
  let diff = difficulty;
  let thinkTimer = 0;
  let activePlan = null; // { kind: 'attack'|'charge'|'absorb'|'approach'|'retreat', limb, aim, timer }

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

  function pickAvailableLimb(self, dist) {
    const avail = ATTACK_LIMBS.filter((id) => self.limbs[id]?.intact);
    if (avail.length === 0) return 'butt';
    // Prefer legs at mid range, arms/head/butt up close, dramatic butt slam occasionally!
    const weighted = [];
    for (const id of avail) {
      let w = 1;
      if (dist > 1.55 && (id === 'lLeg' || id === 'rLeg')) w = 3;
      if (dist <= 1.55 && (id === 'butt' || id === 'head')) w = 2.4;
      if (dist <= 1.6 && (id === 'lArm' || id === 'rArm')) w = 2.2;
      for (let i = 0; i < Math.ceil(w * 2); i++) weighted.push(id);
    }
    return weighted[Math.floor(Math.random() * weighted.length)];
  }

  function pickTargetAim(opponent) {
    // Deliberately aim toward opponent's weakest intact limb!
    const r = Math.random();
    if (opponent.limbs.head.mass < 60 && r < 0.55) return 'high';
    if ((opponent.limbs.lLeg.intact || opponent.limbs.rLeg.intact) && r < 0.35) return 'low';
    return r < 0.30 ? 'high' : r < 0.65 ? 'mid' : 'low';
  }

  return {
    setDifficulty(d) {
      diff = d;
    },
    reset() {
      thinkTimer = 0;
      activePlan = null;
    },
    update(dt, self, opponent, modeInfo = {}) {
      const inp = emptyInput();
      if (modeInfo.trainingStance === 'stand') return inp;
      if (modeInfo.trainingStance === 'guard') {
        inp.guard = true;
        return inp;
      }

      const prof = PROFILES[modeInfo.isShowcase ? 'showcase' : diff] || PROFILES.adept;
      const dx = opponent.pos[0] - self.pos[0];
      const dist = Math.abs(dx);
      const dir = dx >= 0 ? 1 : -1;

      thinkTimer -= dt;

      // Active plan continuation (charging a clay morph attack or vacuuming fallen clay!)
      if (activePlan) {
        activePlan.timer -= dt;
        if (activePlan.kind === 'charge') {
          if (activePlan.aim === 'high') inp.aimUp = true;
          if (activePlan.aim === 'low') inp.aimDown = true;
          if (activePlan.timer > 0) {
            inp.limbs[activePlan.limb] = true;
            return inp;
          }
          // Release giant morphed clay strike!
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
            activePlan = null;
            return inp;
          }
          if (activePlan.timer <= 0) activePlan = null;
        }
      }

      const nav = modeInfo.nav;
      const navSteer = nav ? nav.computeNavSteering(self, opponent, opponent.pos[0] - dir * 1.35) : null;

      // Defensive reaction to incoming opponent strike
      if (opponent.activeHitbox && dist < 2.35 && thinkTimer <= 0.05) {
        if (Math.random() < prof.parryRate) {
          inp.guard = true;
          inp.guardJustPressed = true;
          thinkTimer = 0.22;
          return inp;
        }
      }

      // Emergency Recast corner escape when pinned against cliff ledge
      if (navSteer && navSteer.cornerEscape && dist < 2.6 && Math.random() < 0.65) {
        inp.moveX = navSteer.moveX;
        if (navSteer.shouldDash && self.isGrounded) inp.dash = true;
        if (navSteer.shouldJumpObstacle && self.isGrounded) inp.jump = true;
        thinkTimer = 0.16;
        return inp;
      }

      // Check if AI lost a limb and floor clay is available to vacuum & regrow patchwork limbs!
      const lostLimbs = ['lArm', 'rArm', 'lLeg', 'rLeg'].filter((k) => !self.limbs[k].intact).length;
      if (
        lostLimbs >= prof.absorbThreshold &&
        (modeInfo.looseClayPool || 0) >= 18 &&
        dist > 2.2
      ) {
        const cluster = nav ? nav.findNearestClayCluster(self.pos[0]) : null;
        if (cluster && Math.abs(cluster.x - self.pos[0]) > 0.85 && dist > 2.75 && Math.random() < 0.45) {
          inp.moveX = Math.sign(cluster.x - self.pos[0]);
          if (navSteer && navSteer.shouldJumpObstacle && self.isGrounded) inp.jump = true;
          return inp;
        }
        if (Math.random() < 0.06) {
          activePlan = { kind: 'absorb', timer: 1.1 };
          inp.crouch = true;
          inp.guard = true;
          return inp;
        }
      }

      // Approach or space via Recast grid steering
      if (dist > 1.75) {
        inp.moveX = navSteer && navSteer.moveX !== 0 ? navSteer.moveX : dir;
        if (navSteer && navSteer.shouldJumpObstacle && self.isGrounded && Math.random() < 0.35) {
          inp.jump = true;
        }
        if (dist > 3.2 && thinkTimer <= 0 && Math.random() < 0.28) {
          inp.dash = true;
          thinkTimer = 0.26;
        }
        return inp;
      }

      if (thinkTimer > 0) {
        inp.moveX = dist > 1.25 ? dir * 0.45 : -dir * 0.25;
        return inp;
      }

      // Full Ki Claystorm Burst!
      if (self.ki >= 100 && dist < 2.5 && Math.random() < 0.35) {
        inp.burst = true;
        thinkTimer = 0.45;
        return inp;
      }

      // Choose an attack
      if (Math.random() < prof.aggression) {
        // Occasional jumping Meteor Butt Drop!
        if (self.isGrounded && dist < 2.0 && Math.random() < 0.14) {
          inp.jump = true;
          inp.moveX = dir;
          activePlan = { kind: 'airButt', timer: 0.32 };
          thinkTimer = 0.25;
          return inp;
        }

        const limb = pickAvailableLimb(self, dist);
        const aim = pickTargetAim(opponent);
        if (aim === 'high') inp.aimUp = true;
        if (aim === 'low') inp.aimDown = true;

        if (Math.random() < prof.morphChance) {
          inp.limbs[limb] = true;
          inp.limbsJustPressed[limb] = true;
          activePlan = { kind: 'charge', limb, aim, timer: 0.28 + Math.random() * 0.26 };
        } else {
          inp.limbsJustPressed[limb] = true;
          inp.limbsReleased[limb] = true;
          thinkTimer = prof.reactionDelay + Math.random() * 0.18;
        }
      } else {
        inp.moveX = -dir * 0.6;
        thinkTimer = 0.20;
      }

      return inp;
    },
  };
}
