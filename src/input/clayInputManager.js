/**
 * Unified 60Hz 6-Limb Input Manager for KURO: CLAYSTORM (WebGPU)
 * Supports:
 *   - P1 Keyboard: A/D Move, W Jump/High-Aim, S Crouch/Low-Aim, U=L-Arm, I=R-Arm, J=L-Leg, K=R-Leg,
 *                  H=Head, L=Butt, Space=Guard/Parry (S+Space = Vacuum Clay Re-Absorb!), Shift=Dash, O/Enter=Clay Burst
 *   - P2 Keyboard (Local 2P): Arrow Keys + Numpad4/T=L-Arm, Numpad5/Y=R-Arm, Numpad1/G=L-Leg, Numpad2/B=R-Leg,
 *                             Numpad7/V=Head, Numpad3/N=Butt, Numpad0/Slash=Guard, Numpad6/Quote=Dash, Numpad9=Burst
 *   - Clickable / Multi-Touch Sculpted 6-Limb Body-Map Pad (fed from clayHudController)
 *   - HTML5 Gamepad API
 */

import { ATTACK_LIMBS } from '../combat/clayMoveset.js';

const P1_SHARED = {
  KeyW: 'up',
  KeyS: 'down',
  KeyU: 'limb_lArm',
  KeyI: 'limb_rArm',
  KeyJ: 'limb_lLeg',
  KeyK: 'limb_rLeg',
  KeyH: 'limb_head',
  KeyL: 'limb_butt',
  Space: 'guard',
  ShiftLeft: 'dash',
  KeyO: 'burst',
  Enter: 'burst',
};

const P1_1P_ONLY = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ShiftRight: 'dash',
};

const P1_MOVE = { KeyA: 'left', KeyD: 'right' };

const P2_MAP = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Numpad4: 'limb_lArm',
  KeyT: 'limb_lArm',
  Numpad5: 'limb_rArm',
  KeyY: 'limb_rArm',
  Numpad1: 'limb_lLeg',
  KeyG: 'limb_lLeg',
  Numpad2: 'limb_rLeg',
  KeyB: 'limb_rLeg',
  Numpad7: 'limb_head',
  KeyV: 'limb_head',
  Numpad3: 'limb_butt',
  KeyN: 'limb_butt',
  Numpad0: 'guard',
  Slash: 'guard',
  Numpad6: 'dash',
  Period: 'dash',
  Numpad9: 'burst',
};

function makePrevTracker() {
  return {
    guard: false,
    dash: false,
    burst: false,
    up: false,
    limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
  };
}

const REMOTE_INPUT_TTL_MS = 500;

export function createClayInputManager(getTouchPadState = () => null) {
  let mode = 'arcade';
  const keysDown = new Set();
  const prev = [makePrevTracker(), makePrevTracker()];
  const remoteInputs = [null, null];
  const remoteTap = [
    { prevLeft: false, prevRight: false, lastLeft: 0, lastRight: 0, dashPending: false },
    { prevLeft: false, prevRight: false, lastLeft: 0, lastRight: 0, dashPending: false },
  ];
  let lastTapLeft = 0;
  let lastTapRight = 0;
  let doubleTapDashP1 = false;
  let attachedWin = null;

  function onKeyDown(ev) {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.code === 'Space' || ev.code.startsWith('Arrow')) {
      ev.preventDefault();
    }
    if (!ev.repeat) {
      const now = performance.now();
      if (ev.code === 'KeyA' || (mode !== 'versus' && ev.code === 'ArrowLeft')) {
        if (now - lastTapLeft < 240) doubleTapDashP1 = true;
        lastTapLeft = now;
      }
      if (ev.code === 'KeyD' || (mode !== 'versus' && ev.code === 'ArrowRight')) {
        if (now - lastTapRight < 240) doubleTapDashP1 = true;
        lastTapRight = now;
      }
    }
    keysDown.add(ev.code);
  }

  function onKeyUp(ev) {
    keysDown.delete(ev.code);
  }

  function onBlur() {
    keysDown.clear();
  }

  function clearRemoteInput(slot) {
    if (slot !== 0 && slot !== 1) return;
    remoteInputs[slot] = null;
    remoteTap[slot].prevLeft = false;
    remoteTap[slot].prevRight = false;
    remoteTap[slot].dashPending = false;
  }

  function setRemoteInput(slot, state) {
    if (slot !== 0 && slot !== 1) return;
    if (!state || typeof state !== 'object') {
      clearRemoteInput(slot);
      return;
    }
    const now = performance.now();
    const moveX = Number(state.moveX) || 0;
    const left = Boolean(state.left || moveX < -0.25);
    const right = Boolean(state.right || moveX > 0.25);
    const tracker = remoteTap[slot];
    if (left && !tracker.prevLeft) {
      if (now - tracker.lastLeft < 240) tracker.dashPending = true;
      tracker.lastLeft = now;
    }
    if (right && !tracker.prevRight) {
      if (now - tracker.lastRight < 240) tracker.dashPending = true;
      tracker.lastRight = now;
    }
    tracker.prevLeft = left;
    tracker.prevRight = right;
    remoteInputs[slot] = { state, ts: now };
  }

  function readSlotRaw(slot) {
    const raw = {
      left: false,
      right: false,
      up: false,
      down: false,
      guard: false,
      dash: false,
      burst: false,
      aimUp: false,
      aimDown: false,
      limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
    };

    const applyAction = (act) => {
      if (!act) return;
      if (act.startsWith('limb_')) raw.limbs[act.slice(5)] = true;
      else raw[act] = true;
    };

    if (slot === 0) {
      for (const code of keysDown) {
        applyAction(P1_MOVE[code]);
        applyAction(P1_SHARED[code]);
        if (mode !== 'versus') applyAction(P1_1P_ONLY[code]);
      }
      if (doubleTapDashP1) {
        raw.dash = true;
        doubleTapDashP1 = false;
      }
      const tp = getTouchPadState?.();
      if (tp) {
        if (tp.moveX < -0.25) raw.left = true;
        if (tp.moveX > 0.25) raw.right = true;
        if (tp.jump) raw.up = true;
        if (tp.crouch) raw.down = true;
        if (tp.aimZone === 'high') raw.aimUp = true;
        if (tp.aimZone === 'low') raw.aimDown = true;
        if (tp.guard) raw.guard = true;
        if (tp.dash) raw.dash = true;
        if (tp.burst) raw.burst = true;
        for (const id of ATTACK_LIMBS) {
          if (tp.limbs?.[id]) raw.limbs[id] = true;
        }
      }
    } else if (mode === 'versus') {
      for (const code of keysDown) {
        applyAction(P2_MAP[code]);
      }
    }

    // Optional Gamepad API mapping
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads[slot];
    if (gp && gp.connected) {
      if (gp.axes[0] < -0.3) raw.left = true;
      if (gp.axes[0] > 0.3) raw.right = true;
      if (gp.axes[1] < -0.45) raw.up = true;
      if (gp.axes[1] > 0.45) raw.down = true;
      if (gp.buttons[2]?.pressed) raw.limbs.lArm = true; // X/Square
      if (gp.buttons[3]?.pressed) raw.limbs.rArm = true; // Y/Triangle
      if (gp.buttons[0]?.pressed) raw.limbs.lLeg = true; // A/Cross
      if (gp.buttons[1]?.pressed) raw.limbs.rLeg = true; // B/Circle
      if (gp.buttons[4]?.pressed) raw.limbs.head = true; // LB
      if (gp.buttons[5]?.pressed) raw.limbs.butt = true; // RB
      if (gp.buttons[6]?.pressed) raw.guard = true;      // LT
      if (gp.buttons[7]?.pressed) raw.dash = true;       // RT
    }

    // Remote cloud player input (applies to BOTH slot 0 and slot 1 regardless of mode, before edge detection)
    const remote = remoteInputs[slot];
    if (remote) {
      if (performance.now() - remote.ts <= REMOTE_INPUT_TTL_MS) {
        const s = remote.state;
        const moveX = Number(s.moveX) || 0;
        if (s.left || moveX < -0.25) raw.left = true;
        if (s.right || moveX > 0.25) raw.right = true;
        if (s.jump || s.up) raw.up = true;
        if (s.crouch || s.down) raw.down = true;
        if (s.aimUp || s.aimZone === 'high') raw.aimUp = true;
        if (s.aimDown || s.aimZone === 'low') raw.aimDown = true;
        if (s.guard) raw.guard = true;
        if (s.dash || remoteTap[slot].dashPending) raw.dash = true;
        if (s.burst) raw.burst = true;
        if (s.limbs) {
          for (const id of ATTACK_LIMBS) {
            if (s.limbs[id]) raw.limbs[id] = true;
          }
        }
        remoteTap[slot].dashPending = false;
      } else {
        clearRemoteInput(slot);
      }
    }

    const p = prev[slot];
    const limbsJustPressed = {};
    const limbsReleased = {};
    for (const id of ATTACK_LIMBS) {
      const cur = raw.limbs[id];
      limbsJustPressed[id] = cur && !p.limbs[id];
      limbsReleased[id] = !cur && p.limbs[id];
      p.limbs[id] = cur;
    }

    const out = {
      moveX: (raw.right ? 1 : 0) - (raw.left ? 1 : 0),
      jump: raw.up && !p.up && !ATTACK_LIMBS.some((id) => raw.limbs[id]),
      crouch: raw.down,
      aimUp: raw.up || raw.aimUp,
      aimDown: raw.down || raw.aimDown,
      guard: raw.guard,
      guardJustPressed: raw.guard && !p.guard,
      dash: raw.dash && !p.dash,
      burst: raw.burst && !p.burst,
      limbs: { ...raw.limbs },
      limbsJustPressed,
      limbsReleased,
    };

    p.guard = raw.guard;
    p.dash = raw.dash;
    p.burst = raw.burst;
    p.up = raw.up;
    return out;
  }

  return {
    attach(win) {
      attachedWin = win;
      win.addEventListener('keydown', onKeyDown, { passive: false });
      win.addEventListener('keyup', onKeyUp);
      win.addEventListener('blur', onBlur);
    },
    detach() {
      if (!attachedWin) return;
      attachedWin.removeEventListener('keydown', onKeyDown);
      attachedWin.removeEventListener('keyup', onKeyUp);
      attachedWin.removeEventListener('blur', onBlur);
      attachedWin = null;
    },
    setMode(m) {
      mode = m;
    },
    setRemoteInput,
    clearRemoteInput,
    clearBuffers() {
      keysDown.clear();
      doubleTapDashP1 = false;
      clearRemoteInput(0);
      clearRemoteInput(1);
    },
    sampleInputs() {
      return [readSlotRaw(0), readSlotRaw(1)];
    },
  };
}
