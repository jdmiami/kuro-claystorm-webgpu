/**
 * Stop-Motion Claymorphism HUD, Anatomical Limb Doll & 6-Limb Pad Controller
 * Features:
 *   - Updates live sculpted clay dolls (`#p1-doll`, `#p2-doll`) & 6 crumbling limb buttons (`#limb-btn-*`)
 *   - Clickable & multi-touch body-map pad (supports hold-to-morph charging!)
 *   - Native `<dialog>` modals with pointer-bounds light-dismiss fallback when `closedBy` is unsupported
 *   - Native `[popover]` panels with `beforetoggle` anchor fallback when `position-area` is unsupported
 */

import { ATTACK_LIMBS, CLAY_ARCHETYPES, LIMB_IDS } from '../combat/clayMoveset.js';
import { STAGE_CONFIGS } from '../engine/arenaRenderer.js';

export function createClayHudController(callbacks = {}) {
  const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  const els = {
    body: typeof document !== 'undefined' ? document.body : null,
    brandPill: $('hud-brand-pill'),
    combatHud: $('combat-hud'),
    titleOverlay: $('title-overlay'),
    titleHero: $('title-hero'),
    selectPanel: $('select-panel'),
    trainingPill: $('training-pill'),
    limbPad: $('limb-pad'),
    btnPause: $('btn-pause'),
    btnTogglePad: $('btn-toggle-pad'),
    showcaseStage: $('showcase-stage-label'),
    showcaseSim: $('showcase-sim-label'),
    selectModeLabel: $('select-mode-label'),
    centerBanner: $('center-banner'),
    bannerMain: $('banner-main'),
    bannerSub: $('banner-sub'),
    calloutP1: $('callout-p1'),
    calloutP2: $('callout-p2'),
    hudRound: $('hud-round-label'),
    hudTimer: $('hud-timer'),
    hudFps: $('hud-fps'),
    floorClayVal: $('floor-clay-val'),
    p1Name: $('p1-name'),
    p2Name: $('p2-name'),
    p1Loco: $('p1-loco'),
    p2Loco: $('p2-loco'),
    p1HpVal: $('p1-hp-val'),
    p2HpVal: $('p2-hp-val'),
    p1HpFill: $('p1-hp-fill'),
    p2HpFill: $('p2-hp-fill'),
    p1HpTrail: $('p1-hp-trail'),
    p2HpTrail: $('p2-hp-trail'),
    p1Posture: $('p1-posture'),
    p2Posture: $('p2-posture'),
    p1Ki: $('p1-ki'),
    p2Ki: $('p2-ki'),
    p1Wins: [$('p1-win-1'), $('p1-win-2')],
    p2Wins: [$('p2-win-1'), $('p2-win-2')],
    p1Doll: $('p1-doll'),
    p2Doll: $('p2-doll'),
    trMove: $('tr-move'),
    trTarget: $('tr-target'),
    trAdv: $('tr-adv'),
    trFrames: $('tr-frames'),
    trDmg: $('tr-dmg'),
    trFloor: $('tr-floor'),
    selectAiStance: $('select-ai-stance'),
    pauseDialog: $('pause-dialog'),
    codexDialog: $('codex-dialog'),
    victoryDialog: $('victory-dialog'),
    victoryTitle: $('victory-title'),
    victorySummary: $('victory-summary'),
    burstBtn: $('limb-btn-burst'),
    burstKiLabel: $('burst-ki-label'),
    absorbBtn: $('limb-btn-absorb'),
    touchStick: $('touch-stick'),
    touchKnob: $('touch-stick-knob'),
    webgpuErr: $('webgpu-error'),
    webgpuErrMsg: $('webgpu-error-msg'),
  };

  let padVisible = true;
  let screen = 'title';
  let bannerTimeout = null;
  const calloutTimers = [null, null];

  // Live mouse/multi-touch state for the 6-limb pad
  const padInput = {
    moveX: 0,
    jump: false,
    crouch: false,
    aimZone: 'mid',
    guard: false,
    dash: false,
    burst: false,
    limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
  };

  function earcon(kind) {
    callbacks.onUiEarcon?.(kind);
  }

  function setupDialogFallbacks() {
    if (typeof document === 'undefined') return;
    // Light-dismiss fallback when HTMLDialogElement.prototype.closedBy is unsupported
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
        let downOut = false;
        dlg.addEventListener('pointerdown', (e) => { downOut = outside(e, dlg); });
        dlg.addEventListener('pointerup', (e) => { if (downOut && outside(e, dlg)) dlg.close(); });
      }
    }

    // Popover anchor fallback when CSS `position-area` is unsupported (clamped for narrow mobile viewports)
    if (typeof CSS !== 'undefined' && !CSS.supports('position-area: bottom')) {
      for (const pop of document.querySelectorAll('[popover]')) {
        pop.addEventListener('beforetoggle', (ev) => {
          if (ev.newState !== 'open') return;
          const trigger = document.querySelector(`[popovertarget="${pop.id}"]`);
          if (!trigger) return;
          const rect = trigger.getBoundingClientRect();
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const popW = Math.min(280, vw - 24);
          const left = Math.max(12, Math.min(rect.right - popW, vw - popW - 12));
          const top = Math.max(12, Math.min(vh - 280, rect.bottom + 8));
          pop.style.position = 'fixed';
          pop.style.top = `${top}px`;
          pop.style.left = `${left}px`;
          pop.style.right = 'auto';
        });
      }
    }
  }

  function bindEvents() {
    if (typeof document === 'undefined') return;
    setupDialogFallbacks();

    // Title mode buttons
    for (const id of ['btn-play-arcade', 'btn-play-versus', 'btn-play-training']) {
      $(id)?.addEventListener('click', (e) => {
        earcon('confirm');
        callbacks.onModeSelect?.(e.currentTarget.dataset.mode);
      });
    }
    $('btn-open-codex')?.addEventListener('click', () => {
      earcon('open');
      els.codexDialog?.showModal();
    });
    $('btn-back-title')?.addEventListener('click', () => {
      earcon('close');
      callbacks.onReturnTitle?.();
    });
    $('btn-start-match')?.addEventListener('click', () => {
      earcon('confirm');
      callbacks.onStartMatch?.();
    });

    // Warrior select cards (P1)
    for (const btn of document.querySelectorAll('[data-archetype]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onSelectP1?.(btn.dataset.archetype);
      });
    }
    // P2 select buttons
    for (const btn of document.querySelectorAll('[data-p2]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onSelectP2?.(btn.dataset.p2);
      });
    }
    // AI difficulty
    for (const btn of document.querySelectorAll('[data-diff]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onSelectDifficulty?.(btn.dataset.diff);
      });
    }
    // TinyNeDO weave toggles (select panel + settings popover)
    for (const btn of document.querySelectorAll('[data-weave]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onWeaveChange?.(btn.dataset.weave);
      });
    }
    // Stage buttons
    for (const btn of document.querySelectorAll('[data-stage]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onSelectStage?.(btn.dataset.stage);
        $('popover-stage')?.hidePopover?.();
      });
    }
    // MPM clay particle density presets
    for (const btn of document.querySelectorAll('[data-quality]')) {
      btn.addEventListener('click', () => {
        earcon('select');
        callbacks.onQualityChange?.(btn.dataset.quality);
      });
    }

    // Audio & Reduced Motion settings
    $('slider-master')?.addEventListener('input', (e) => {
      callbacks.onAudioChange?.({ master: Number(e.target.value) / 100 });
    });
    $('btn-mute-audio')?.addEventListener('click', (e) => {
      const next = e.currentTarget.getAttribute('aria-pressed') !== 'true';
      e.currentTarget.setAttribute('aria-pressed', String(next));
      e.currentTarget.textContent = next ? 'Muted' : 'Sound On';
      callbacks.onAudioChange?.({ muted: next });
    });
    $('btn-reduced-motion')?.addEventListener('click', (e) => {
      const next = e.currentTarget.getAttribute('aria-pressed') !== 'true';
      e.currentTarget.setAttribute('aria-pressed', String(next));
      e.currentTarget.textContent = next ? 'On' : 'Off';
      els.body?.setAttribute('data-reduced-motion', String(next));
      callbacks.onReducedMotionChange?.(next);
    });

    // 1-Click Full Efficiency Mode toggles (topbar + title hero)
    const toggleEff = () => {
      earcon('confirm');
      callbacks.onEfficiencyToggle?.();
    };
    $('btn-efficiency')?.addEventListener('click', toggleEff);
    $('btn-hero-efficiency')?.addEventListener('click', toggleEff);

    // Limb Pad toggle & Pause
    els.btnTogglePad?.addEventListener('click', () => {
      padVisible = !padVisible;
      els.btnTogglePad.setAttribute('aria-pressed', String(padVisible));
      updatePadVisibility();
      earcon('select');
    });
    els.btnPause?.addEventListener('click', () => {
      earcon('open');
      openPause();
    });
    $('btn-pause-codex')?.addEventListener('click', () => {
      earcon('open');
      els.pauseDialog?.close('codex');
      els.codexDialog?.showModal();
    });

    // Native <dialog> close hooks (reset returnValue per Modern Web Guidance!)
    els.pauseDialog?.addEventListener('close', () => {
      const rv = els.pauseDialog.returnValue;
      els.pauseDialog.returnValue = '';
      if (rv === 'restart') {
        callbacks.onPauseChange?.(false);
        callbacks.onRematch?.();
      } else if (rv === 'select') {
        callbacks.onPauseChange?.(false);
        callbacks.onReturnSelect?.();
      } else if (rv !== 'codex') {
        callbacks.onPauseChange?.(false);
      }
    });
    els.codexDialog?.addEventListener('close', () => {
      els.codexDialog.returnValue = '';
      if (screen === 'fight' || screen === 'training') {
        callbacks.onPauseChange?.(false);
      }
    });
    els.victoryDialog?.addEventListener('close', () => {
      const rv = els.victoryDialog.returnValue;
      els.victoryDialog.returnValue = '';
      if (rv === 'rematch') callbacks.onRematch?.();
      else if (rv === 'select') callbacks.onReturnSelect?.();
    });

    // Dojo AI stance
    els.selectAiStance?.addEventListener('change', (e) => {
      callbacks.onTrainingStanceChange?.(e.target.value);
    });

    // Directional Aim buttons on 6-Limb Pad
    for (const btn of document.querySelectorAll('[data-aim]')) {
      btn.addEventListener('click', () => {
        padInput.aimZone = btn.dataset.aim;
        for (const b of document.querySelectorAll('[data-aim]')) {
          b.setAttribute('aria-pressed', String(b.dataset.aim === padInput.aimZone));
        }
        earcon('select');
      });
    }

    // 6 Sculpted Anatomical Limb Buttons (support tap AND hold-to-morph via pointerdown/pointerup!)
    for (const limbId of ATTACK_LIMBS) {
      const btn = $(`limb-btn-${limbId}`);
      if (!btn) continue;
      const press = (ev) => {
        ev.preventDefault();
        btn.setPointerCapture?.(ev.pointerId);
        padInput.limbs[limbId] = true;
      };
      const release = () => {
        padInput.limbs[limbId] = false;
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    }

    // Guard, Dash, Absorb Clay, and Claystorm Burst buttons
    const bindHold = (id, onDown, onUp) => {
      const btn = $(id);
      if (!btn) return;
      btn.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        btn.setPointerCapture?.(ev.pointerId);
        onDown();
      });
      btn.addEventListener('pointerup', onUp);
      btn.addEventListener('pointercancel', onUp);
      btn.addEventListener('lostpointercapture', onUp);
    };
    bindHold('limb-btn-guard', () => { padInput.guard = true; }, () => { padInput.guard = false; });
    bindHold('limb-btn-dash', () => { padInput.dash = true; }, () => { padInput.dash = false; });
    bindHold('limb-btn-absorb', () => { padInput.crouch = true; padInput.guard = true; }, () => { padInput.crouch = false; padInput.guard = false; });
    bindHold('limb-btn-burst', () => { padInput.burst = true; }, () => { padInput.burst = false; });

    // Multi-touch virtual movement joystick
    if (els.touchStick) {
      let stickPid = null;
      const updateStick = (clientX, clientY) => {
        const r = els.touchStick.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const maxR = r.width * 0.38;
        let dx = (clientX - cx) / maxR;
        let dy = (clientY - cy) / maxR;
        const mag = Math.hypot(dx, dy);
        if (mag > 1) { dx /= mag; dy /= mag; }
        padInput.moveX = Math.abs(dx) > 0.2 ? dx : 0;
        padInput.jump = dy < -0.52;
        padInput.crouch = dy > 0.52;
        if (els.touchKnob) {
          const travel = Math.max(18, r.width * 0.25);
          els.touchKnob.style.transform = `translate(${dx * travel}px, ${dy * travel}px)`;
        }
      };
      els.touchStick.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        stickPid = ev.pointerId;
        els.touchStick.setPointerCapture?.(ev.pointerId);
        updateStick(ev.clientX, ev.clientY);
      });
      els.touchStick.addEventListener('pointermove', (ev) => {
        if (ev.pointerId === stickPid) updateStick(ev.clientX, ev.clientY);
      });
      const resetStick = (ev) => {
        if (ev.pointerId !== stickPid) return;
        stickPid = null;
        padInput.moveX = 0;
        padInput.jump = false;
        padInput.crouch = false;
        if (els.touchKnob) els.touchKnob.style.transform = 'translate(0px, 0px)';
      };
      els.touchStick.addEventListener('pointerup', resetStick);
      els.touchStick.addEventListener('pointercancel', resetStick);
    }
  }

  function updatePadVisibility() {
    const inBattle = screen === 'fight' || screen === 'training';
    if (els.limbPad) els.limbPad.hidden = !(inBattle && padVisible);
  }

  function setScreen(next) {
    screen = next;
    els.body?.setAttribute('data-screen', next);
    const inBattle = next === 'fight' || next === 'training';
    if (els.brandPill) els.brandPill.hidden = inBattle;
    if (els.combatHud) els.combatHud.hidden = !inBattle;
    if (els.btnPause) els.btnPause.hidden = !inBattle;
    if (els.titleOverlay) els.titleOverlay.hidden = inBattle;
    if (els.titleHero) els.titleHero.hidden = next !== 'title';
    if (els.selectPanel) els.selectPanel.hidden = next !== 'select';
    if (els.trainingPill) els.trainingPill.hidden = next !== 'training';
    updatePadVisibility();
  }

  function syncSelection({ mode, p1Archetype, p2Archetype, aiDifficulty, stageId, weave, quality, efficiencyMode }) {
    if (typeof document === 'undefined') return;
    if (els.selectModeLabel) {
      els.selectModeLabel.textContent = mode === 'versus' ? 'LOCAL 2P VERSUS' : mode === 'training' ? 'CLAY SCULPT LAB' : '1P ARCADE DUEL';
    }
    const stageCfg = STAGE_CONFIGS[stageId] || STAGE_CONFIGS.shrine;
    if (els.showcaseStage) els.showcaseStage.textContent = `Live WebGPU Showcase · ${stageCfg.name}`;

    const effOn = Boolean(efficiencyMode);
    const btnEff = $('btn-efficiency');
    if (btnEff) {
      btnEff.setAttribute('aria-pressed', String(effOn));
      const span = btnEff.querySelector('span');
      if (span) span.textContent = effOn ? '⚡ Efficiency: ON' : '⚡ Full Efficiency';
    }
    const heroEff = $('btn-hero-efficiency');
    if (heroEff) heroEff.setAttribute('aria-pressed', String(effOn));
    const heroEffLabel = $('hero-eff-label');
    if (heroEffLabel) heroEffLabel.textContent = effOn ? '⚡ Efficiency: ON' : '⚡ Efficiency: Off';
    const techBadge = $('tech-badge');
    if (techBadge) techBadge.textContent = effOn ? 'WebGPU · ⚡ Eco' : 'WebGPU · NeDO v3';
    if (els.showcaseSim) {
      els.showcaseSim.textContent = effOn
        ? '⚡ Full Efficiency WebGPU (1,400 MPM + Fast NeDO v3)'
        : 'MLS-MPM Clay + TinyNeDO v3 Cloth';
    }

    for (const b of document.querySelectorAll('[data-archetype]')) {
      b.setAttribute('aria-pressed', String(b.dataset.archetype === p1Archetype));
    }
    for (const b of document.querySelectorAll('[data-p2]')) {
      b.setAttribute('aria-pressed', String(b.dataset.p2 === p2Archetype));
    }
    for (const b of document.querySelectorAll('[data-diff]')) {
      b.setAttribute('aria-pressed', String(b.dataset.diff === aiDifficulty));
    }
    for (const b of document.querySelectorAll('[data-stage]')) {
      b.setAttribute('aria-pressed', String(b.dataset.stage === stageId));
    }
    for (const b of document.querySelectorAll('[data-weave]')) {
      b.setAttribute('aria-pressed', String(b.dataset.weave === weave));
    }
    for (const b of document.querySelectorAll('[data-quality]')) {
      b.setAttribute('aria-pressed', String(b.dataset.quality === quality));
    }
  }

  function updateDoll(dollSvg, fighter) {
    if (!dollSvg) return;
    const arch = CLAY_ARCHETYPES[fighter.archetypeId] || CLAY_ARCHETYPES.kaze;
    dollSvg.style.setProperty('--doll-color', arch.clayHex);
    for (const limbId of LIMB_IDS) {
      const node = dollSvg.querySelector(`[data-limb="${limbId}"]`);
      if (!node) continue;
      const l = fighter.limbs[limbId];
      const st = !l.intact ? 'broken' : l.mass <= 32 ? 'critical' : l.mass <= 65 ? 'warn' : 'ok';
      node.setAttribute('data-state', st);
      node.setAttribute('data-patchwork', String(l.patchworkCount > 4));
    }
  }

  function updateHud(state, perf = {}) {
    if (!state || !state.fighters) return;
    const [p1, p2] = state.fighters;

    if (els.hudRound) els.hudRound.textContent = state.mode === 'training' ? 'DOJO' : `R${state.roundNumber}`;
    if (els.hudTimer) els.hudTimer.textContent = state.mode === 'training' ? '∞' : String(state.roundTimer).padStart(2, '0');
    if (els.hudFps) els.hudFps.textContent = `${Math.round(perf.fps || 60)} FPS`;
    if (els.floorClayVal) els.floorClayVal.textContent = String(state.looseClayPool || 0);

    // P1 & P2 meters
    if (els.p1Name) els.p1Name.textContent = p1.name;
    if (els.p2Name) els.p2Name.textContent = p2.name;
    if (els.p1HpVal) els.p1HpVal.textContent = String(p1.hp);
    if (els.p2HpVal) els.p2HpVal.textContent = String(p2.hp);
    if (els.p1HpFill) els.p1HpFill.style.width = `${(p1.hp / p1.maxHp) * 100}%`;
    if (els.p2HpFill) els.p2HpFill.style.width = `${(p2.hp / p2.maxHp) * 100}%`;
    if (els.p1HpTrail) els.p1HpTrail.style.width = `${(p1.trailHp / p1.maxHp) * 100}%`;
    if (els.p2HpTrail) els.p2HpTrail.style.width = `${(p2.trailHp / p2.maxHp) * 100}%`;
    if (els.p1Posture) els.p1Posture.style.width = `${p1.posture}%`;
    if (els.p2Posture) els.p2Posture.style.width = `${p2.posture}%`;
    if (els.p1Ki) els.p1Ki.style.width = `${p1.ki}%`;
    if (els.p2Ki) els.p2Ki.style.width = `${p2.ki}%`;

    const locoMap = { stride: 'STRIDE', hop: 'HOPPING!', scoot: 'BUTT-SCOOT!' };
    if (els.p1Loco) {
      els.p1Loco.textContent = locoMap[p1.locomotion] || 'STRIDE';
      els.p1Loco.setAttribute('data-loco', p1.locomotion);
    }
    if (els.p2Loco) {
      els.p2Loco.textContent = locoMap[p2.locomotion] || 'STRIDE';
      els.p2Loco.setAttribute('data-loco', p2.locomotion);
    }

    els.p1Wins[0]?.classList.toggle('won', state.p1Wins >= 1);
    els.p1Wins[1]?.classList.toggle('won', state.p1Wins >= 2);
    els.p2Wins[0]?.classList.toggle('won', state.p2Wins >= 1);
    els.p2Wins[1]?.classList.toggle('won', state.p2Wins >= 2);

    updateDoll(els.p1Doll, p1);
    updateDoll(els.p2Doll, p2);

    // Update live 6-Limb Crumbling Clay Buttons for P1!
    for (const limbId of ATTACK_LIMBS) {
      const btn = $(`limb-btn-${limbId}`);
      const massEl = $(`mass-${limbId}`);
      if (!btn) continue;
      const l = p1.limbs[limbId];
      const st = !l.intact ? 'broken' : l.mass <= 32 ? 'critical' : l.mass <= 65 ? 'warn' : 'ok';
      btn.setAttribute('data-broken', String(!l.intact));
      btn.setAttribute('data-state', st);
      btn.setAttribute('data-charging', String(p1.chargingLimb === limbId));
      btn.setAttribute('data-patchwork', String(l.patchworkCount > 4));
      if (massEl) massEl.textContent = l.intact ? `${Math.round(l.mass)}%` : 'LOST';
    }
    if (els.absorbBtn) els.absorbBtn.setAttribute('data-active', String(Boolean(p1.isAbsorbing)));
    if (els.burstBtn) {
      els.burstBtn.disabled = p1.ki < 100;
      if (els.burstKiLabel) els.burstKiLabel.textContent = p1.ki >= 100 ? 'READY!' : `${Math.round(p1.ki)}% KI`;
    }

    // Training Lab Telemetry
    if (state.mode === 'training' && state.trainingStats) {
      const ts = state.trainingStats;
      if (els.trMove) els.trMove.textContent = ts.lastMoveName;
      if (els.trTarget) els.trTarget.textContent = ts.lastTargetLimb;
      if (els.trAdv) els.trAdv.textContent = `${ts.frameAdvantage >= 0 ? '+' : ''}${ts.frameAdvantage}F`;
      if (els.trFrames) els.trFrames.textContent = `${ts.startupFrames} / ${ts.activeFrames} / ${ts.recoveryFrames}`;
      if (els.trDmg) els.trDmg.textContent = `${ts.lastDamage} / ${ts.comboDamage}`;
      if (els.trFloor) els.trFloor.textContent = String(ts.looseClayFloor);
    }
  }

  function showCallout({ slot = 0, text = '', subtext = '', kind = 'parry' }) {
    const box = slot === 0 ? els.calloutP1 : els.calloutP2;
    if (!box) return;
    box.setAttribute('data-kind', kind);
    const t = box.querySelector('.callout-title');
    const s = box.querySelector('.callout-sub');
    if (t) t.textContent = text;
    if (s) s.textContent = subtext;
    box.hidden = false;
    clearTimeout(calloutTimers[slot]);
    calloutTimers[slot] = setTimeout(() => { box.hidden = true; }, 1600);
  }

  function showBanner(main, sub = '', durationMs = 1350) {
    if (!els.centerBanner) return;
    if (els.bannerMain) els.bannerMain.textContent = main;
    if (els.bannerSub) els.bannerSub.textContent = sub;
    els.centerBanner.hidden = false;
    clearTimeout(bannerTimeout);
    if (durationMs > 0) {
      bannerTimeout = setTimeout(() => { els.centerBanner.hidden = true; }, durationMs);
    }
  }

  function openPause() {
    if (!els.pauseDialog || els.pauseDialog.open) return;
    callbacks.onPauseChange?.(true);
    els.pauseDialog.showModal();
  }

  function closePause() {
    if (els.pauseDialog?.open) els.pauseDialog.close('resume');
  }

  function openVictory({ winnerName, p1Wins, p2Wins }) {
    if (!els.victoryDialog) return;
    if (els.victoryTitle) els.victoryTitle.textContent = `${winnerName} WINS!`;
    if (els.victorySummary) els.victorySummary.textContent = `${p1Wins} — ${p2Wins} · Sculpted Clay Champion`;
    if (!els.victoryDialog.open) els.victoryDialog.showModal();
  }

  function showFatalWebGpuError(msg) {
    if (els.webgpuErr) els.webgpuErr.hidden = false;
    if (els.webgpuErrMsg) els.webgpuErrMsg.textContent = msg;
  }

  bindEvents();

  return {
    setScreen,
    syncSelection,
    updateHud,
    showCallout,
    showBanner,
    openPause,
    closePause,
    openVictory,
    showFatalWebGpuError,
    getTouchInputState() {
      return padInput;
    },
  };
}
