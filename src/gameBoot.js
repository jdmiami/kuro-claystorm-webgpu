/**
 * KURO: CLAYSTORM — CLAY-2.5D WebGL2 Entrypoint & Frame Orchestrator
 * Style #04: Jingdezhen Wet Kaolin Slip
 *
 * Unifies:
 *   - Pure GLSL ES 3.00 WebGL2 CLAY-2.5D Engine (0 compute shaders, <= 12 draw calls/frame)
 *   - Live 3D analytic SDF -> 3x RGBA8 MRT fighter baking + 2D MatCap relighting + gl_FragDepth
 *   - 3-Layer Parallax Jingdezhen Kiln Courtyard with wet flagstones & skew-projected 2D shadows
 *   - Instanced wet-kaolin clay debris + severed limbs + patchwork regrowth swirl
 *   - Instanced liquid slip-whip smear arcs, splashes, droplets & shockwave VFX
 *   - 60Hz 6-Limb anatomical combat + anti-repetition MAP-Elites / UCB1 AI
 */

import { createCameraRig } from './engine/math3d.js';
import { createGl2Context } from './engine/gl2Context.js';
import { createClay25dRenderer } from './engine/clay25dRenderer.js';
import { createClayDebris25d } from './physics/clayDebris25d.js';
import { createSlipVfx25d } from './vfx/slipVfx25d.js';
import { STAGE_IDS } from './engine/clayConstants.js';
import { getOzzDebugStats } from './fighter/claySkeleton.js';
import { createClayCombatEngine } from './combat/clayCombatEngine.js';
import { CLAY_ARCHETYPES } from './combat/clayMoveset.js';
import { createClaySoundEngine } from './audio/claySoundEngine.js';
import { createClayInputManager } from './input/clayInputManager.js';
import { createClayHudController } from './ui/clayHudController.js';

const VALID_QUALITIES = new Set(['efficient', 'balanced', 'high']);
const VALID_MODES = new Set(['arcade', 'versus', 'training']);
const VALID_STAGES = new Set(STAGE_IDS);
const VALID_DIFFS = new Set(['novice', 'adept', 'master']);

export async function bootWebGpuGame(launchOpts = {}) {
  const canvas = document.getElementById('game-canvas');
  const sound = createClaySoundEngine();

  const urlParams = new URLSearchParams(window.location.search);
  const cloudHost = urlParams.get('cloudHost') === '1';
  const cleanHud = urlParams.get('cleanHud') === '1';
  const rawUrlQuality = urlParams.get('quality');
  const urlQuality = VALID_QUALITIES.has(rawUrlQuality) ? rawUrlQuality : null;
  const urlEff = urlParams.get('efficiency') === '1' || urlQuality === 'efficient';

  let savedEff = false;
  if (!cloudHost && !urlQuality) {
    try { savedEff = localStorage.getItem('kuro_claystorm_efficiency') === '1'; } catch {}
  }

  if (cloudHost) document.body.dataset.cloudHost = '1';
  if (cleanHud) document.body.dataset.cleanHud = '1';

  const selection = {
    mode: 'arcade',
    p1Archetype: 'kaze',
    p2Archetype: 'kuro',
    aiDifficulty: 'adept',
    stageId: 'shrine',
    quality: urlQuality || (cloudHost ? 'high' : 'balanced'),
    efficiencyMode: urlEff || savedEff,
    prevQuality: urlQuality && urlQuality !== 'efficient' ? urlQuality : 'high',
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false,
  };

  if (typeof launchOpts.efficiencyMode === 'boolean') {
    selection.efficiencyMode = launchOpts.efficiencyMode;
    selection.quality = launchOpts.efficiencyMode ? 'efficient' : (urlQuality && urlQuality !== 'efficient' ? urlQuality : 'high');
    if (!cloudHost) {
      try { localStorage.setItem('kuro_claystorm_efficiency', launchOpts.efficiencyMode ? '1' : '0'); } catch {}
    }
  }

  let screen = 'title';
  let paused = false;
  let hiddenPaused = false;
  let renderPaused = false;
  let capturingFrame = false;
  let simTime = 0;
  let frameCount = 0;
  let fps = 60;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let lastRafMs = performance.now();
  let lastHudEmitMs = 0;

  let gl2 = null;
  let clay25d = null;
  let debris = null;
  let vfx = null;
  let combat = null;
  let input = null;
  let hud = null;
  const camera = createCameraRig();

  let hostWs = null;
  let hostWsTimer = null;
  let hostWsBackoff = 500;

  function sendHostMsg(payload) {
    if (!cloudHost || !hostWs || hostWs.readyState !== WebSocket.OPEN) return false;
    try {
      hostWs.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function emitSfx(kind, args = []) {
    if (!cloudHost) return;
    sendHostMsg({ type: 'sfx', kind, args });
  }

  function closeOpenDialogs() {
    for (const dlg of document.querySelectorAll('dialog[open]')) {
      try { dlg.close(''); } catch {}
    }
  }

  function applyEfficiencyMode(enabled) {
    const next = Boolean(enabled);
    if (next && !selection.efficiencyMode && selection.quality !== 'efficient') {
      selection.prevQuality = selection.quality;
    }
    selection.efficiencyMode = next;
    selection.quality = next ? 'efficient' : (selection.prevQuality || 'high');
    if (!cloudHost) {
      try { localStorage.setItem('kuro_claystorm_efficiency', next ? '1' : '0'); } catch {}
    }
    if (gl2) {
      gl2.setEfficiencyMode(next, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    }
    clay25d?.setEfficiencyMode(next);
    hud?.syncSelection(selection);
  }

  function applyQualityPreset(preset) {
    const mapped = VALID_QUALITIES.has(preset) ? preset : (preset === 'ultra' || preset === 'cloudUltra' ? 'high' : 'balanced');
    if (mapped === 'efficient') {
      applyEfficiencyMode(true);
      return true;
    }
    selection.prevQuality = mapped;
    selection.quality = mapped;
    if (selection.efficiencyMode) {
      applyEfficiencyMode(false);
    }
    hud?.syncSelection(selection);
    return true;
  }

  const unlockAudioOnce = () => {
    sound.unlock();
    window.removeEventListener('pointerdown', unlockAudioOnce);
    window.removeEventListener('keydown', unlockAudioOnce);
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  window.addEventListener('keydown', unlockAudioOnce, { passive: true });

  hud = createClayHudController({
    onUiEarcon(kind) {
      sound.playUiEarcon(kind);
      emitSfx('ui', [kind]);
    },
    onEfficiencyToggle() {
      applyEfficiencyMode(!selection.efficiencyMode);
    },
    onModeSelect(m) {
      selection.mode = m;
      screen = 'select';
      hud.setScreen('select');
      hud.syncSelection(selection);
    },
    onReturnTitle() {
      screen = 'title';
      paused = false;
      hud.setScreen('title');
      combat?.setShowcase(selection.p1Archetype, selection.p2Archetype);
    },
    onReturnSelect() {
      screen = 'select';
      paused = false;
      hud.setScreen('select');
      combat?.setShowcase(selection.p1Archetype, selection.p2Archetype);
    },
    onSelectP1(archId) {
      selection.p1Archetype = archId;
      hud.syncSelection(selection);
      if (screen === 'title' || screen === 'select') {
        combat?.setShowcase(selection.p1Archetype, selection.p2Archetype);
      }
    },
    onSelectP2(archId) {
      selection.p2Archetype = archId;
      hud.syncSelection(selection);
      if (screen === 'title' || screen === 'select') {
        combat?.setShowcase(selection.p1Archetype, selection.p2Archetype);
      }
    },
    onSelectDifficulty(d) {
      selection.aiDifficulty = d;
      hud.syncSelection(selection);
    },
    onSelectStage(stageId) {
      selection.stageId = stageId;
      clay25d?.setStage(stageId);
      sound.setStage(stageId);
      emitSfx('stage', [stageId]);
      hud.syncSelection(selection);
    },
    onQualityChange(preset) {
      applyQualityPreset(preset);
    },
    onAudioChange({ master, muted }) {
      if (typeof master === 'number') sound.setVolumes({ master });
      if (typeof muted === 'boolean') sound.setMuted(muted);
    },
    onReducedMotionChange(rm) {
      selection.reducedMotion = rm;
      camera.setReducedMotion(rm);
    },
    onTrainingStanceChange(stance) {
      combat?.setTrainingStance(stance);
    },
    onPauseChange(isPaused) {
      paused = isPaused;
      input?.clearBuffers();
    },
    onStartMatch() {
      startActiveMode(selection.mode);
    },
    onRematch() {
      startActiveMode(selection.mode);
    },
  });

  // Boot pure zero-dependency WebGL2 context
  try {
    gl2 = createGl2Context(canvas, { efficiencyMode: selection.efficiencyMode });
  } catch (err) {
    console.error('[CLAY-2.5D WebGL2 Init Failed]', err);
    hud.showFatalError(err?.message || String(err));
    window.__GAME_DEBUG__ = { getState: () => ({ engine: 'CLAY-2.5D-WebGL2', ready: false, error: String(err) }) };
    window.__CLOUD_BRIDGE__ = {
      setRemoteInput: () => {},
      handleCommand: () => null,
      getStatus: () => ({ ready: false, cloudHost, error: String(err) }),
    };
    return;
  }

  camera.setReducedMotion(selection.reducedMotion);
  clay25d = createClay25dRenderer(gl2, { stageId: selection.stageId });
  debris = createClayDebris25d(gl2, clay25d.matCapTex, {
    onAbsorbWad(slot, colorRgb, worldPos) {
      const bones = combat ? combat.getBones() : null;
      const st = combat ? combat.getState() : null;
      const targetLimb = st?.fighters[slot]?.absorbTargetLimb || 'core';
      clay25d.recordPatchwork(slot, targetLimb, colorRgb, worldPos, bones ? bones[slot] : null);
    },
  });
  vfx = createSlipVfx25d(gl2, clay25d.vfxAtlasCanvas);

  input = createClayInputManager(() => hud.getTouchInputState());
  input.attach(window);

  combat = createClayCombatEngine({
    onRoundReset() {
      clay25d.resetDamage();
      debris.reset();
      vfx.reset();
    },
    onWhoosh({ weight }) {
      sound.playWhoosh(weight);
      emitSfx('whoosh', [weight]);
    },
    onMoveActive(info) {
      // Sweeping celadon + Ming-cobalt liquid slip-whip smear arc trailing every active strike!
      vfx.emitSmearArc({
        pos: info.pos,
        dirX: info.dirX,
        limb: info.limb,
        charged: info.charged,
        color: info.color,
      });
    },
    onHit(info) {
      const bones = combat.getBones();
      const defBones = bones ? bones[info.defender] : null;
      clay25d.recordDent(
        info.defender,
        info.pos,
        info.dir,
        info.move?.charged ? 0.17 : 0.125,
        Math.min(1.0, (info.dentDepth || 0.35) + (info.move?.charged ? 0.28 : 0.08)),
        info.targetZone,
        defBones
      );
      if (info.clayShearedOff) {
        vfx.emitHit({
          pos: info.pos,
          dir: info.dir,
          charged: Boolean(info.move?.charged || info.isButtSlam),
          color: info.defenderColor,
        });
        debris.spawnRubbleBurst(
          info.pos,
          info.dir,
          info.move?.charged ? 9 : 5,
          info.defenderColor,
          info.move?.charged ? 1.15 : 0.9
        );
      } else {
        vfx.emitDent({
          pos: info.pos,
          dir: info.dir,
          color: info.defenderColor,
        });
      }
      const hitWeight = info.move?.charged ? 1.0 : 0.55;
      sound.playClayHit(hitWeight, info.isButtSlam);
      emitSfx('clayHit', [hitWeight, Boolean(info.isButtSlam)]);
      camera.triggerShake(info.move?.charged ? 0.68 : 0.30);
      if (info.isButtSlam) {
        camera.triggerCinematic('buttSlam', info.pos, 0.55);
      }
    },
    onLimbSever(info) {
      sound.playLimbSever();
      emitSfx('limbSever', []);
      camera.triggerShake(0.85);
      camera.triggerCinematic('sever', info.pos, 0.55);
      vfx.emitSever({ pos: info.pos, color: info.victimColor });
      debris.spawnSeveredLimb(info.pos, info.dirX || (info.victim === 0 ? -1 : 1), info.limb, info.victimColor);
    },
    onLimbRegrow(info) {
      sound.playLimbRegrow();
      emitSfx('limbRegrow', []);
      vfx.emitAbsorbMotes({ pos: info?.pos || [0, 0.9, 0] });
    },
    onGroundSlam(info) {
      sound.playClayHit(1.0, true);
      emitSfx('clayHit', [1.0, true]);
      camera.triggerShake(0.72);
      vfx.emitGroundSlam({ pos: info.pos, color: info.color });
      debris.spawnButtSlamDebris(info.pos, info.color);
    },
    onUltimate(info) {
      sound.playClayHit(1.0, true);
      emitSfx('clayHit', [1.0, true]);
      camera.triggerCinematic('ult', info.pos, 0.65);
      vfx.emitUltimate({ pos: info.pos, color: info.color });
    },
    onParry(info) {
      sound.playParry();
      emitSfx('parry', []);
      camera.triggerCinematic('parry', info.pos, 0.5);
      camera.triggerShake(0.40);
      vfx.emitParry({ pos: info.pos });
    },
    onBlock(info) {
      sound.playBlock();
      emitSfx('block', []);
      camera.triggerShake(0.16);
      vfx.emitDent({ pos: info?.pos || [0, 1.1, 0], dir: info?.dir || [1, 0, 0], color: [0.82, 0.90, 0.94] });
    },
    onGuardCrush(info) {
      sound.playLimbSever();
      emitSfx('limbSever', []);
      camera.triggerShake(0.65);
      vfx.emitHit({ pos: info.pos, dir: info.dir, charged: true, color: [0.16, 0.42, 0.78] });
      debris.spawnRubbleBurst(info.pos, info.dir || [1, 0.3, 0], 6, [0.48, 0.60, 0.56], 1.1);
    },
    onDash() {},
    onKO(info) {
      sound.playKO();
      emitSfx('ko', []);
      camera.triggerCinematic('ko', info.pos, 1.45);
      camera.triggerShake(0.95);
      vfx.emitUltimate({ pos: info.pos, color: [0.88, 0.93, 0.91] });
    },
    onRoundTransition({ text, subtext }) {
      if (screen === 'fight' || screen === 'training') {
        hud.showBanner(text, subtext, 1250);
      }
    },
    onMatchEnd(summary) {
      if (screen === 'fight') {
        setTimeout(() => hud.openVictory(summary), 650);
      }
    },
    onCallout(c) {
      if (screen === 'fight' || screen === 'training') {
        hud.showCallout(c);
      }
    },
  });

  function startActiveMode(m) {
    const nextMode = VALID_MODES.has(m) ? m : 'arcade';
    selection.mode = nextMode;
    paused = false;
    screen = nextMode === 'training' ? 'training' : 'fight';
    input.setMode(nextMode);
    input.clearBuffers();
    hud.setScreen(screen);
    hud.syncSelection(selection);
    combat.startMatch({
      mode: nextMode,
      p1Archetype: selection.p1Archetype,
      p2Archetype: selection.p2Archetype,
      aiDifficulty: selection.aiDifficulty,
    });
  }

  function getCloudStatus() {
    const st = combat.getState();
    return {
      engine: 'CLAY-2.5D-WebGL2',
      webgpuReady: true,
      ready: true,
      cloudHost,
      paused,
      screen,
      mode: st.mode,
      phase: st.phase,
      stageId: selection.stageId,
      quality: selection.quality,
      efficiencyMode: selection.efficiencyMode,
      fps: Math.round(fps),
      frameCount,
      drawCallsPerFrame: gl2.drawCallsThisFrame,
      computeDispatches: 0,
      isFallbackAdapter: gl2.isFallback,
      adapterInfo: gl2.adapterInfo,
      glErrorCount: gl2.glErrorCount,
      roundNumber: st.roundNumber,
      roundTimer: st.roundTimer,
      looseClayPool: st.looseClayPool,
      p1Wins: st.p1Wins,
      p2Wins: st.p2Wins,
      p1Archetype: selection.p1Archetype,
      p2Archetype: selection.p2Archetype,
      aiDifficulty: selection.aiDifficulty,
      fighters: st.fighters.map((f) => ({
        id: f.id,
        archetypeId: f.archetypeId,
        name: f.name,
        hp: f.hp,
        maxHp: f.maxHp,
        ki: Math.round(f.ki),
        posture: Math.round(f.posture),
        locomotion: f.locomotion,
        animState: f.animState,
        isAbsorbing: Boolean(f.isAbsorbing),
        chargingLimb: f.chargingLimb || null,
        pos: [Number(f.pos[0].toFixed(2)), Number(f.pos[1].toFixed(2)), Number(f.pos[2].toFixed(2))],
        limbs: Object.fromEntries(
          Object.entries(f.limbs).map(([k, v]) => [
            k,
            {
              mass: Math.round(v.mass),
              intact: Boolean(v.intact),
              morphScale: Number(v.morphScale.toFixed(2)),
              patchworkCount: Math.round(v.patchworkCount),
            },
          ])
        ),
      })),
    };
  }

  function handleCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return null;
    switch (cmd.action) {
      case 'startMatch': {
        closeOpenDialogs();
        if (cmd.p1Archetype && CLAY_ARCHETYPES[cmd.p1Archetype]) selection.p1Archetype = cmd.p1Archetype;
        if (cmd.p2Archetype && CLAY_ARCHETYPES[cmd.p2Archetype]) selection.p2Archetype = cmd.p2Archetype;
        if (cmd.stageId && VALID_STAGES.has(cmd.stageId) && cmd.stageId !== selection.stageId) {
          selection.stageId = cmd.stageId;
          clay25d.setStage(cmd.stageId);
          sound.setStage(cmd.stageId);
          emitSfx('stage', [cmd.stageId]);
        }
        if (cmd.aiDifficulty && VALID_DIFFS.has(cmd.aiDifficulty)) selection.aiDifficulty = cmd.aiDifficulty;
        if (cmd.trainingStance) combat.setTrainingStance(cmd.trainingStance);
        startActiveMode(VALID_MODES.has(cmd.mode) ? cmd.mode : selection.mode);
        break;
      }
      case 'rematch':
        closeOpenDialogs();
        startActiveMode(selection.mode);
        break;
      case 'returnTitle':
        closeOpenDialogs();
        screen = 'title';
        paused = false;
        input.setMode('showcase');
        input.clearBuffers();
        hud.setScreen('title');
        hud.syncSelection(selection);
        combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
        break;
      case 'returnSelect':
        closeOpenDialogs();
        if (cmd.mode && VALID_MODES.has(cmd.mode)) selection.mode = cmd.mode;
        screen = 'select';
        paused = false;
        input.setMode('showcase');
        input.clearBuffers();
        hud.setScreen('select');
        hud.syncSelection(selection);
        combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
        break;
      case 'selectStage': {
        const sid = cmd.stageId ?? cmd.stage ?? cmd.value;
        if (sid && VALID_STAGES.has(sid)) {
          selection.stageId = sid;
          clay25d.setStage(sid);
          sound.setStage(sid);
          emitSfx('stage', [sid]);
          hud.syncSelection(selection);
        }
        break;
      }
      case 'selectP1': {
        const a = cmd.archetypeId ?? cmd.p1Archetype ?? cmd.archetype ?? cmd.value;
        if (a && CLAY_ARCHETYPES[a]) {
          selection.p1Archetype = a;
          hud.syncSelection(selection);
          if (screen === 'title' || screen === 'select') combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
        }
        break;
      }
      case 'selectP2': {
        const a = cmd.archetypeId ?? cmd.p2Archetype ?? cmd.archetype ?? cmd.value;
        if (a && CLAY_ARCHETYPES[a]) {
          selection.p2Archetype = a;
          hud.syncSelection(selection);
          if (screen === 'title' || screen === 'select') combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
        }
        break;
      }
      case 'setQuality':
        applyQualityPreset(cmd.quality ?? cmd.preset ?? cmd.value);
        break;
      case 'setEfficiency': {
        const next = typeof cmd.enabled === 'boolean' ? cmd.enabled : typeof cmd.efficiencyMode === 'boolean' ? cmd.efficiencyMode : !selection.efficiencyMode;
        applyEfficiencyMode(next);
        break;
      }
      case 'setDifficulty': {
        const diff = cmd.aiDifficulty ?? cmd.difficulty ?? cmd.value;
        if (diff && VALID_DIFFS.has(diff)) {
          selection.aiDifficulty = diff;
          hud.syncSelection(selection);
        }
        break;
      }
      case 'pause':
        if (screen === 'fight' || screen === 'training') {
          paused = true;
          input.clearBuffers();
          hud.openPause();
        }
        break;
      case 'resume':
        paused = false;
        input.clearBuffers();
        closeOpenDialogs();
        break;
      default:
        break;
    }
    const status = getCloudStatus();
    if (cloudHost) sendHostMsg({ type: 'hud_state', state: status });
    return status;
  }

  function scheduleHostReconnect() {
    if (!cloudHost || hostWsTimer) return;
    const delay = hostWsBackoff;
    hostWsBackoff = Math.min(3000, Math.round(hostWsBackoff * 1.6));
    hostWsTimer = setTimeout(() => {
      hostWsTimer = null;
      connectHostWs();
    }, delay);
  }

  function connectHostWs() {
    if (!cloudHost || typeof WebSocket === 'undefined') return;
    if (hostWs && (hostWs.readyState === WebSocket.OPEN || hostWs.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(hostWsTimer);
    hostWsTimer = null;
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(`${wsProto}//${window.location.host}/host-ws`); } catch { scheduleHostReconnect(); return; }
    hostWs = ws;
    ws.addEventListener('open', () => {
      if (hostWs !== ws) return;
      hostWsBackoff = 500;
      sendHostMsg({ type: 'host_ready', state: getCloudStatus() });
    });
    ws.addEventListener('message', (ev) => {
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'input') input.setRemoteInput(msg.slot, msg.state);
      else if (msg.type === 'cmd') handleCommand(msg);
      else if (msg.type === 'ping') sendHostMsg({ type: 'pong', ts: msg.ts });
    });
    const onDisconnect = () => { if (hostWs === ws) hostWs = null; scheduleHostReconnect(); };
    ws.addEventListener('close', onDisconnect);
    ws.addEventListener('error', onDisconnect);
  }

  window.addEventListener('keydown', (ev) => {
    if (ev.code === 'Escape' && (screen === 'fight' || screen === 'training')) {
      if (!paused) hud.openPause();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (cloudHost) return;
    hiddenPaused = document.hidden;
    if (hiddenPaused) sound.suspend();
    else sound.resume();
  });

  const handleResize = () => {
    const vw = window.visualViewport?.width || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    gl2.resize(vw, vh, window.devicePixelRatio || 1);
  };
  window.addEventListener('resize', handleResize);
  window.visualViewport?.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', () => setTimeout(handleResize, 60));
  handleResize();

  if (launchOpts.mode && VALID_MODES.has(launchOpts.mode)) {
    startActiveMode(launchOpts.mode);
  } else {
    hud.setScreen('title');
    hud.syncSelection(selection);
    combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
  }

  window.__CLOUD_BRIDGE__ = {
    setRemoteInput: (slot, state) => input.setRemoteInput(slot, state),
    handleCommand,
    getStatus: getCloudStatus,
  };
  if (cloudHost) connectHostWs();

  window.__GAME_DEBUG__ = {
    getState() {
      const st = combat.getState();
      return {
        engine: 'CLAY-2.5D-WebGL2',
        webgpuReady: true,
        ready: true,
        cloudHost,
        adapterInfo: gl2.adapterInfo,
        isFallbackAdapter: gl2.isFallback,
        glErrorCount: gl2.glErrorCount,
        gpuErrorCount: gl2.glErrorCount,
        glErrors: gl2.glErrors,
        drawCallsPerFrame: gl2.drawCallsThisFrame,
        computeDispatches: 0,
        screen,
        stageId: selection.stageId,
        efficiencyMode: selection.efficiencyMode,
        quality: selection.quality,
        mode: st.mode,
        phase: st.phase,
        roundNumber: st.roundNumber,
        roundTimer: st.roundTimer,
        looseClayPool: st.looseClayPool,
        fps: Math.round(fps),
        frameCount,
        clay25d: clay25d.getStats(),
        debris: debris.getStats(),
        vfx: vfx.getStats(),
        ozz: getOzzDebugStats(st.fighters),
        nav: combat.getNavStats(),
        aiStats: st.aiStats,
        trainingStats: st.trainingStats,
        fighters: st.fighters.map((f) => ({
          id: f.id,
          archetypeId: f.archetypeId,
          hp: f.hp,
          ki: Math.round(f.ki),
          locomotion: f.locomotion,
          animState: f.animState,
          pos: [Number(f.pos[0].toFixed(2)), Number(f.pos[1].toFixed(2)), Number(f.pos[2].toFixed(2))],
          limbs: Object.fromEntries(
            Object.entries(f.limbs).map(([k, v]) => [
              k,
              {
                mass: Math.round(v.mass),
                intact: v.intact,
                morphScale: Number(v.morphScale.toFixed(2)),
                patchworkCount: Math.round(v.patchworkCount),
                dents: Number((v.dents || 0).toFixed(2)),
                dentSag: Number((v.dentSag || 0).toFixed(2)),
                sameSpotStreak: v.sameSpotStreak || 0,
              },
            ])
          ),
        })),
      };
    },
    forceAction(slot, action, opts) {
      return combat.forceAction(slot, action, opts);
    },
    selectStage(id) {
      if (VALID_STAGES.has(id)) {
        selection.stageId = id;
        clay25d.setStage(id);
        sound.setStage(id);
        emitSfx('stage', [id]);
        hud.syncSelection(selection);
      }
    },
    setEfficiencyMode(on) {
      applyEfficiencyMode(on);
    },
    startMatch(m = 'arcade') {
      startActiveMode(m);
    },
    setRenderPaused(flag) {
      renderPaused = Boolean(flag);
      return renderPaused;
    },
    async captureGpuFrame(w = 640, h = 360) {
      capturingFrame = true;
      try {
        return gl2.readCanvasPixels(w, h);
      } finally {
        capturingFrame = false;
      }
    },
  };

  function tick(nowMs) {
    requestAnimationFrame(tick);
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) / 1000));
    lastRafMs = nowMs;

    if (hiddenPaused || renderPaused || capturingFrame) return;

    fpsAccum += rawDt;
    fpsFrames += 1;
    if (fpsAccum >= 0.4) {
      fps = fpsFrames / fpsAccum;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    let stepOut = null;
    if (!paused) {
      simTime += rawDt;
      const [p1In, p2In] = input.sampleInputs();
      stepOut = combat.step(rawDt, p1In, p2In, debris);
    }

    const st = combat.getState();
    const bones = stepOut ? stepOut.bones : combat.getBones();
    const camMode = screen === 'title' || screen === 'select' ? 'showcase' : 'fight';
    const aspect = gl2.width / Math.max(gl2.height, 1);
    camera.update(rawDt, camMode, st.fighters[0].pos, st.fighters[1].pos, simTime, aspect);

    const absorbInfos = stepOut?.absorbInfo || [];
    for (let i = 0; i < 2; i++) {
      if (!paused && absorbInfos[i]?.active && frameCount % 4 === 0) {
        vfx.emitAbsorbMotes({ pos: absorbInfos[i].pos });
      }
    }

    const dtScaled = paused ? 0 : rawDt * st.timeScale;
    if (!paused) {
      debris.step(dtScaled, absorbInfos);
    }
    vfx.stepAndPrepare(dtScaled);

    clay25d.renderFrame({
      viewMat: camera.getViewMatrix(),
      projMat: camera.getProjMatrixGL(aspect),
      camPos: camera.getEyePos(),
      fighters: st.fighters,
      bones,
      simTime,
      debris,
      vfx,
    });
    frameCount += 1;

    hud.updateHud(st);

    if (cloudHost && nowMs - lastHudEmitMs >= 100) {
      lastHudEmitMs = nowMs;
      sendHostMsg({ type: 'hud_state', state: getCloudStatus() });
    }
  }

  requestAnimationFrame(tick);
}
