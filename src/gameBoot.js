/**
 * KURO: CLAYSTORM — Native WebGPU Entrypoint & Frame Orchestrator
 * Unifies:
 *   - Native WebGPU 4-stage HDR Render Pipeline + Raymarched 3D Ocean/Moat/Magma
 *   - Pure GPU WGSL MLS-MPM Elastoplastic Clay Particle Fighters + Blobby Metaball Skinning
 *   - Real Vendored NVIDIA NeDO / TinyNeDO v3 WebGPU Neural Cloth Tunics & Sashes
 *   - 60Hz 6-Limb Anatomical Combat, Dismemberment, Hold-to-Morph & Patchwork Regrowth
 *   - Full Stop-Motion Claymorphism UI & Procedural Wet-Clay Web Audio Foley
 */

import { createCameraRig } from './engine/math3d.js';
import { createGpuContext } from './engine/gpuContext.js';
import { createArenaRenderer } from './engine/arenaRenderer.js';
import { createClayMpmEngine } from './physics/clayMpmEngine.js';
import { createClayRenderer } from './physics/clayRenderer.js';
import { createNedoWardrobeSystem } from './cloth/nedoWardrobe.js';
import { createEffekseerVfxRenderer } from './vfx/effekseerVfxRenderer.js';
import { createJoltDebrisEngine } from './physics/joltDebrisEngine.js';
import { getOzzDebugStats } from './fighter/claySkeleton.js';
import { createClayCombatEngine } from './combat/clayCombatEngine.js';
import { CLAY_ARCHETYPES, LIMB_TO_ZONE_INDEX } from './combat/clayMoveset.js';
import { createClaySoundEngine } from './audio/claySoundEngine.js';
import { createClayInputManager } from './input/clayInputManager.js';
import { createClayHudController } from './ui/clayHudController.js';

const VALID_QUALITIES = new Set(['efficient', 'balanced', 'high', 'ultra', 'cloudUltra']);
const VALID_MODES = new Set(['arcade', 'versus', 'training']);
const VALID_STAGES = new Set(['shrine', 'courtyard', 'sanctum']);
const VALID_WEAVES = new Set(['silk', 'linen', 'denim']);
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

  if (cloudHost) {
    document.body.dataset.cloudHost = '1';
  }
  if (cleanHud) {
    document.body.dataset.cleanHud = '1';
  }

  const selection = {
    mode: 'arcade',
    p1Archetype: 'kaze',
    p2Archetype: 'kuro',
    aiDifficulty: 'adept',
    stageId: 'shrine',
    weave: 'silk',
    quality: urlQuality || (cloudHost ? 'cloudUltra' : 'balanced'),
    efficiencyMode: urlEff || savedEff,
    prevQuality: urlQuality && urlQuality !== 'efficient' ? urlQuality : (cloudHost ? 'cloudUltra' : 'high'),
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false,
  };

  if (typeof launchOpts.efficiencyMode === 'boolean') {
    selection.efficiencyMode = launchOpts.efficiencyMode;
    selection.quality = launchOpts.efficiencyMode
      ? 'efficient'
      : (urlQuality && urlQuality !== 'efficient' ? urlQuality : (cloudHost ? 'cloudUltra' : 'balanced'));
    if (!cloudHost) {
      try { localStorage.setItem('kuro_claystorm_efficiency', launchOpts.efficiencyMode ? '1' : '0'); } catch {}
    }
  }

  let screen = 'title';
  let paused = false;
  let hiddenPaused = false;
  let capturingFrame = false;
  let impactPulse = 0;
  let lastPulseAt = 0;
  let simTime = 0;
  let frameCount = 0;
  let fps = 60;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let lastRafMs = performance.now();
  let lastHudEmitMs = 0;

  let gpu = null;
  let arena = null;
  let mpm = null;
  let clayRender = null;
  let nedo = null;
  let vfx = null;
  let debris = null;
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
    selection.quality = next
      ? 'efficient'
      : (selection.prevQuality || (cloudHost ? 'cloudUltra' : (gpu?.isFallback ? 'balanced' : 'high')));
    if (!cloudHost) {
      try { localStorage.setItem('kuro_claystorm_efficiency', next ? '1' : '0'); } catch {}
    }
    if (gpu) {
      gpu.setEfficiencyMode(next, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    }
    if (mpm && combat) {
      const st = combat.getState();
      const bones = combat.getBones();
      const p1Col = CLAY_ARCHETYPES[st.fighters[0].archetypeId].clayRgb;
      const p2Col = CLAY_ARCHETYPES[st.fighters[1].archetypeId].clayRgb;
      if (mpm.setQuality(selection.quality, bones[0], bones[1])) {
        mpm.resetParticles(p1Col, p2Col, bones[0], bones[1]);
      }
    }
    hud?.syncSelection(selection);
  }

  function applyQualityPreset(preset) {
    if (!VALID_QUALITIES.has(preset)) return false;
    if (preset === 'efficient') {
      applyEfficiencyMode(true);
      return true;
    }
    selection.prevQuality = preset;
    selection.quality = preset;
    if (selection.efficiencyMode) {
      selection.efficiencyMode = false;
      if (!cloudHost) {
        try { localStorage.setItem('kuro_claystorm_efficiency', '0'); } catch {}
      }
      gpu?.setEfficiencyMode(false, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    }
    hud?.syncSelection(selection);
    if (mpm && combat) {
      const st = combat.getState();
      const bones = combat.getBones();
      const p1Col = CLAY_ARCHETYPES[st.fighters[0].archetypeId].clayRgb;
      const p2Col = CLAY_ARCHETYPES[st.fighters[1].archetypeId].clayRgb;
      if (mpm.setQuality(preset, bones[0], bones[1])) {
        mpm.resetParticles(p1Col, p2Col, bones[0], bones[1]);
      }
    }
    return true;
  }

  const unlockAudioOnce = () => {
    sound.unlock();
    window.removeEventListener('pointerdown', unlockAudioOnce);
    window.removeEventListener('keydown', unlockAudioOnce);
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  window.addEventListener('keydown', unlockAudioOnce, { passive: true });

  // Safe WCAG 2.3.1 edge pulse (strictly <= 2 pulses/sec, off when reducedMotion)
  function triggerEdgePulse(amount) {
    if (selection.reducedMotion) return;
    const now = performance.now();
    if (now - lastPulseAt < 520) return;
    lastPulseAt = now;
    impactPulse = Math.min(1.0, Math.max(impactPulse, amount));
  }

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
      sound.setStage(stageId);
      emitSfx('stage', [stageId]);
      hud.syncSelection(selection);
    },
    onWeaveChange(weaveId) {
      selection.weave = weaveId;
      nedo?.setWeave(weaveId);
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

  // Boot native WebGPU context
  try {
    gpu = await createGpuContext(canvas);
  } catch (err) {
    console.error('[KURO: CLAYSTORM WebGPU Init Failed]', err);
    hud.showFatalWebGpuError(err?.message || String(err));
    window.__GAME_DEBUG__ = { getState: () => ({ webgpuReady: false, error: String(err) }) };
    window.__CLOUD_BRIDGE__ = {
      setRemoteInput: () => {},
      handleCommand: () => null,
      getStatus: () => ({ webgpuReady: false, cloudHost, error: String(err) }),
    };
    return;
  }

  if (cloudHost) {
    selection.prevQuality = urlQuality && urlQuality !== 'efficient' ? urlQuality : 'cloudUltra';
    selection.quality = urlQuality || (selection.efficiencyMode ? 'efficient' : 'cloudUltra');
  } else {
    selection.prevQuality = urlQuality && urlQuality !== 'efficient'
      ? urlQuality
      : (gpu.isFallback || gpu.isMobileHandset ? 'balanced' : 'high');
    selection.quality = urlQuality || (selection.efficiencyMode ? 'efficient' : selection.prevQuality);
  }
  if (selection.quality === 'efficient') {
    selection.efficiencyMode = true;
  }
  if (selection.efficiencyMode) {
    gpu.setEfficiencyMode(true, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  }
  camera.setReducedMotion(selection.reducedMotion);

  arena = createArenaRenderer(gpu);
  mpm = createClayMpmEngine(gpu, selection.quality);
  clayRender = createClayRenderer(gpu, mpm, arena);
  nedo = createNedoWardrobeSystem(gpu, arena);
  nedo.setWeave(selection.weave);
  vfx = createEffekseerVfxRenderer(gpu);
  debris = createJoltDebrisEngine(gpu, arena);

  input = createClayInputManager(() => hud.getTouchInputState());
  input.attach(window);

  combat = createClayCombatEngine({
    onRoundReset({ fighters, bones }) {
      const c0 = CLAY_ARCHETYPES[fighters[0].archetypeId].clayRgb;
      const c1 = CLAY_ARCHETYPES[fighters[1].archetypeId].clayRgb;
      mpm.resetParticles(c0, c1, bones[0], bones[1]);
      nedo.resetGarmentPose(0, fighters[0].archetypeId, fighters[0].pos, fighters[0].facing);
      nedo.resetGarmentPose(1, fighters[1].archetypeId, fighters[1].pos, fighters[1].facing);
      vfx.reset();
      debris.reset();
    },
    onWhoosh({ weight }) {
      sound.playWhoosh(weight);
      emitSfx('whoosh', [weight]);
    },
    onHit(info) {
      // Sculpt real GPU MLS-MPM clay dents inward on impact; only hard strikes shear clay chunks off
      mpm.triggerImpact({
        pos: info.pos,
        radius: info.impactRadius,
        dir: info.dir,
        force: info.impactForce,
        targetFighter: info.defender,
        targetZone: info.targetZoneIndex,
        squash: info.squash,
        detachStrength: info.detachStrength || 0,
      });
      // Stain opponent's TinyNeDO tunic/sash with clay splatter!
      nedo.addClaySplatterStain(info.defender, info.attackerColor, info.move.charged ? 0.85 : 0.45);
      if (info.clayShearedOff) {
        vfx.emitHit({
          pos: info.pos,
          dir: info.dir,
          heavy: Boolean(info.move?.charged || info.isButtSlam),
          color: info.attacker === 0 ? [2.8, 1.35, 0.45] : [0.85, 2.2, 3.2],
        });
        debris.spawnRubbleBurst({
          pos: info.pos,
          count: info.move?.charged ? 5 : 3,
          color: info.defenderColor,
          spread: info.move?.charged ? 1.15 : 0.85,
          ownerSlot: info.defender,
        });
      } else {
        vfx.emitDent({
          pos: info.pos,
          dir: info.dir,
          dentDepth: info.dentDepth || 0.3,
          collapsed: Boolean(info.dentCollapsed),
          color: [info.defenderColor[0] * 1.4, info.defenderColor[1] * 1.4, info.defenderColor[2] * 1.4],
        });
      }
      const hitWeight = info.move.charged ? 1.0 : 0.55;
      sound.playClayHit(hitWeight, info.isButtSlam);
      emitSfx('clayHit', [hitWeight, Boolean(info.isButtSlam)]);
      camera.triggerShake(info.move.charged ? 0.72 : 0.34);
      if (info.isButtSlam) {
        camera.triggerCinematic('buttSlam', info.pos, 0.55);
        triggerEdgePulse(0.8);
      } else if (info.move.charged) {
        triggerEdgePulse(0.5);
      }
    },
    onLimbSever(info) {
      sound.playLimbSever();
      emitSfx('limbSever', []);
      camera.triggerShake(0.88);
      camera.triggerCinematic('sever', info.pos, 0.55);
      triggerEdgePulse(0.9);
      // Extra clay burst right where the limb tore free!
      mpm.triggerImpact({
        pos: info.pos,
        radius: 0.78,
        dir: [0, 0.75, 0.2],
        force: 8.8,
        targetFighter: info.victim,
        targetZone: LIMB_TO_ZONE_INDEX[info.limb] ?? -1,
        squash: 0.25,
      });
      nedo.addClaySplatterStain(info.victim, info.victimColor, 0.85);
      vfx.emitLimbSever({
        pos: info.pos,
        color: [info.victimColor[0] * 3.1, info.victimColor[1] * 2.6, info.victimColor[2] * 2.2],
      });
      debris.spawnSeveredLimb({
        pos: info.pos,
        dirX: info.dirX || (info.victim === 0 ? -1 : 1),
        color: info.victimColor,
        limb: info.limb,
        ownerSlot: info.victim,
      });
    },
    onLimbRegrow(info) {
      sound.playLimbRegrow();
      emitSfx('limbRegrow', []);
      vfx.emitLimbRegrow({ pos: info?.pos || [0, 0.9, 0] });
    },
    onGroundSlam(info) {
      sound.playClayHit(1.0, true);
      emitSfx('clayHit', [1.0, true]);
      camera.triggerShake(0.75);
      // Seismic wave blasts loose floor clay chunks radially!
      mpm.triggerImpact({
        pos: info.pos,
        radius: 1.5,
        dir: [0, 1.0, 0],
        force: 9.2,
        targetFighter: -1,
        targetZone: -1,
        squash: 0.5,
      });
      vfx.emitGroundSlam({ pos: info.pos, radius: 2.8 });
      debris.spawnRubbleBurst({
        pos: info.pos,
        count: 7,
        color: [0.64, 0.56, 0.48],
        spread: 1.45,
      });
    },
    onUltimate(info) {
      sound.playClayHit(1.0, true);
      emitSfx('clayHit', [1.0, true]);
      camera.triggerCinematic('ult', info.pos, 0.65);
      triggerEdgePulse(1.0);
      vfx.emitUltimate({ pos: info.pos });
    },
    onParry(info) {
      sound.playParry();
      emitSfx('parry', []);
      camera.triggerCinematic('parry', info.pos, 0.5);
      camera.triggerShake(0.42);
      vfx.emitParry({ pos: info.pos });
    },
    onBlock(info) {
      sound.playBlock();
      emitSfx('block', []);
      camera.triggerShake(0.18);
      vfx.emitBlock({ pos: info?.pos || [0, 1.1, 0], dir: info?.dir || [1, 0, 0] });
    },
    onGuardCrush(info) {
      sound.playLimbSever();
      emitSfx('limbSever', []);
      camera.triggerShake(0.68);
      mpm.triggerImpact({
        pos: info.pos,
        radius: 0.62,
        dir: [0, 0.4, 0],
        force: 7.5,
        targetFighter: info.defender,
        targetZone: -1,
        squash: 0.35,
      });
      vfx.emitGuardCrush({ pos: info.pos });
      debris.spawnRubbleBurst({
        pos: info.pos,
        count: 6,
        color: [0.78, 0.34, 0.24],
        spread: 1.35,
      });
    },
    onDash(info) {
      vfx.emitDash({
        pos: info.pos,
        dirX: info.dirX || 1,
        color: info.slot === 0 ? [2.6, 1.45, 0.55] : [0.95, 2.15, 3.1],
      });
    },
    onKO(info) {
      sound.playKO();
      emitSfx('ko', []);
      camera.triggerCinematic('ko', info.pos, 1.45);
      camera.triggerShake(1.0);
      triggerEdgePulse(1.0);
      vfx.emitUltimate({ pos: info.pos, color: [3.4, 1.25, 0.42] });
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
      webgpuReady: true,
      cloudHost,
      paused,
      screen,
      mode: st.mode,
      phase: st.phase,
      stageId: selection.stageId,
      weave: selection.weave,
      quality: selection.quality,
      efficiencyMode: selection.efficiencyMode,
      fps: Math.round(fps),
      frameCount,
      mpmParticleCount: mpm.getParticleCount(),
      isFallbackAdapter: gpu.isFallback,
      adapterInfo: gpu.adapterInfo,
      gpuErrorCount: gpu.gpuErrorCount,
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
        if (cmd.p1Archetype && CLAY_ARCHETYPES[cmd.p1Archetype]) {
          selection.p1Archetype = cmd.p1Archetype;
        }
        if (cmd.p2Archetype && CLAY_ARCHETYPES[cmd.p2Archetype]) {
          selection.p2Archetype = cmd.p2Archetype;
        }
        if (cmd.stageId && VALID_STAGES.has(cmd.stageId) && cmd.stageId !== selection.stageId) {
          selection.stageId = cmd.stageId;
          sound.setStage(cmd.stageId);
          emitSfx('stage', [cmd.stageId]);
        }
        if (cmd.weave && VALID_WEAVES.has(cmd.weave)) {
          selection.weave = cmd.weave;
          nedo.setWeave(cmd.weave);
        }
        if (cmd.aiDifficulty && VALID_DIFFS.has(cmd.aiDifficulty)) {
          selection.aiDifficulty = cmd.aiDifficulty;
        }
        if (cmd.trainingStance) {
          combat.setTrainingStance(cmd.trainingStance);
        }
        const nextMode = VALID_MODES.has(cmd.mode)
          ? cmd.mode
          : (VALID_MODES.has(selection.mode) ? selection.mode : 'arcade');
        startActiveMode(nextMode);
        break;
      }
      case 'rematch': {
        closeOpenDialogs();
        const nextMode = VALID_MODES.has(selection.mode) ? selection.mode : 'arcade';
        startActiveMode(nextMode);
        break;
      }
      case 'returnTitle': {
        closeOpenDialogs();
        screen = 'title';
        paused = false;
        input.setMode('showcase');
        input.clearBuffers();
        hud.setScreen('title');
        hud.syncSelection(selection);
        combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
        break;
      }
      case 'returnSelect': {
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
      }
      case 'selectStage': {
        const stageId = cmd.stageId ?? cmd.stage ?? cmd.value;
        if (stageId && VALID_STAGES.has(stageId)) {
          selection.stageId = stageId;
          sound.setStage(stageId);
          emitSfx('stage', [stageId]);
          hud.syncSelection(selection);
        }
        break;
      }
      case 'selectP1': {
        const archId = cmd.archetypeId ?? cmd.p1Archetype ?? cmd.archetype ?? cmd.value;
        if (archId && CLAY_ARCHETYPES[archId]) {
          selection.p1Archetype = archId;
          hud.syncSelection(selection);
          if (screen === 'title' || screen === 'select') {
            combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
          }
        }
        break;
      }
      case 'selectP2': {
        const archId = cmd.archetypeId ?? cmd.p2Archetype ?? cmd.archetype ?? cmd.value;
        if (archId && CLAY_ARCHETYPES[archId]) {
          selection.p2Archetype = archId;
          hud.syncSelection(selection);
          if (screen === 'title' || screen === 'select') {
            combat.setShowcase(selection.p1Archetype, selection.p2Archetype);
          }
        }
        break;
      }
      case 'setWeave': {
        const w = cmd.weave ?? cmd.value;
        if (w && VALID_WEAVES.has(w)) {
          selection.weave = w;
          nedo.setWeave(w);
          hud.syncSelection(selection);
        }
        break;
      }
      case 'setQuality': {
        const preset = cmd.quality ?? cmd.preset ?? cmd.value;
        applyQualityPreset(preset);
        break;
      }
      case 'setEfficiency': {
        const next = typeof cmd.enabled === 'boolean'
          ? cmd.enabled
          : typeof cmd.efficiencyMode === 'boolean'
            ? cmd.efficiencyMode
            : typeof cmd.value === 'boolean'
              ? cmd.value
              : !selection.efficiencyMode;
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
      case 'pause': {
        if (screen === 'fight' || screen === 'training') {
          paused = true;
          input.clearBuffers();
          hud.openPause();
        }
        break;
      }
      case 'resume': {
        paused = false;
        input.clearBuffers();
        closeOpenDialogs();
        break;
      }
      default:
        break;
    }
    const status = getCloudStatus();
    if (cloudHost) {
      sendHostMsg({ type: 'hud_state', state: status });
    }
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
    const hostWsUrl = `${wsProto}//${window.location.host}/host-ws`;

    let ws;
    try {
      ws = new WebSocket(hostWsUrl);
    } catch {
      scheduleHostReconnect();
      return;
    }
    hostWs = ws;

    ws.addEventListener('open', () => {
      if (hostWs !== ws) return;
      hostWsBackoff = 500;
      sendHostMsg({ type: 'host_ready', state: getCloudStatus() });
    });

    ws.addEventListener('message', (ev) => {
      let msg = null;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'input') {
        input.setRemoteInput(msg.slot, msg.state);
      } else if (msg.type === 'cmd') {
        handleCommand(msg);
      } else if (msg.type === 'ping') {
        sendHostMsg({ type: 'pong', ts: msg.ts });
      }
    });

    const onDisconnect = () => {
      if (hostWs === ws) hostWs = null;
      scheduleHostReconnect();
    };
    ws.addEventListener('close', onDisconnect);
    ws.addEventListener('error', onDisconnect);
  }

  // Escape toggles Pause dialog during active combat
  window.addEventListener('keydown', (ev) => {
    if (ev.code === 'Escape' && (screen === 'fight' || screen === 'training')) {
      if (!paused) hud.openPause();
    }
  });

  // Pause rendering when tab or canvas is offscreen (Modern Web Guidance efficient-background-processing)
  // Never pause when cloudHost is active so headless GPU streaming keeps rendering continuously.
  document.addEventListener('visibilitychange', () => {
    if (cloudHost) return;
    hiddenPaused = document.hidden;
    if (hiddenPaused) sound.suspend();
    else sound.resume();
  });
  canvas.addEventListener('contentvisibilityautostatechange', (ev) => {
    if (cloudHost) return;
    hiddenPaused = Boolean(ev.skipped);
  });

  const handleResize = () => {
    const vw = window.visualViewport?.width || window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    gpu.resize(vw, vh, window.devicePixelRatio || 1);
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

  // Expose Cloud GPU host bridge
  window.__CLOUD_BRIDGE__ = {
    setRemoteInput: (slot, state) => input.setRemoteInput(slot, state),
    handleCommand,
    getStatus: getCloudStatus,
  };

  if (cloudHost) {
    connectHostWs();
  }

  // Expose deterministic QA & Telemetry handle
  window.__GAME_DEBUG__ = {
    getState() {
      const st = combat.getState();
      const nedoStats = nedo.getStats();
      return {
        webgpuReady: true,
        cloudHost,
        adapterInfo: gpu.adapterInfo,
        isFallbackAdapter: gpu.isFallback,
        gpuErrorCount: gpu.gpuErrorCount,
        gpuErrors: [...gpu.gpuErrors],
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
        mpmParticleCount: mpm.getParticleCount(),
        nedo: nedoStats,
        vfx: vfx.getStats(),
        debris: debris.getStats(),
        ozz: getOzzDebugStats(st.fighters),
        nav: combat.getNavStats(),
        meshopt: arena.getMeshOptStats(),
        lighting: {
          ssaoActive: !selection.efficiencyMode,
          volumetricRaysActive: !selection.efficiencyMode,
          hdrBloomActive: !selection.efficiencyMode,
        },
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
      selection.stageId = id;
      sound.setStage(id);
      emitSfx('stage', [id]);
      hud.syncSelection(selection);
    },
    setWeave(w) {
      selection.weave = w;
      nedo.setWeave(w);
      hud.syncSelection(selection);
    },
    setEfficiencyMode(on) {
      applyEfficiencyMode(on);
    },
    startMatch(m = 'arcade') {
      startActiveMode(m);
    },
    async captureGpuFrame(w = 640, h = 360) {
      capturingFrame = true;
      try {
        const enc = gpu.device.createCommandEncoder({ label: 'debug_capture' });
        arena.encodePostCapturePass(enc);
        gpu.device.queue.submit([enc.finish()]);
        return await gpu.readPostPixels(w, h);
      } finally {
        capturingFrame = false;
      }
    },
  };

  function tick(nowMs) {
    requestAnimationFrame(tick);
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) / 1000));
    lastRafMs = nowMs;

    if (hiddenPaused || capturingFrame) return;

    fpsAccum += rawDt;
    fpsFrames += 1;
    if (fpsAccum >= 0.4) {
      fps = fpsFrames / fpsAccum;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    impactPulse = Math.max(0, impactPulse - rawDt * 2.4);

    let stepOut = null;
    if (!paused) {
      simTime += rawDt;
      const [p1In, p2In] = input.sampleInputs();
      stepOut = combat.step(rawDt, p1In, p2In, debris);
    }

    const st = combat.getState();
    const bones = stepOut ? stepOut.bones : combat.getBones();
    const camMode = screen === 'title' || screen === 'select' ? 'showcase' : 'fight';
    const aspect = gpu.width / Math.max(gpu.height, 1);
    camera.update(rawDt, camMode, st.fighters[0].pos, st.fighters[1].pos, simTime, aspect);

    const eff = selection.efficiencyMode;
    const qNum = eff ? -1 : (selection.quality === 'ultra' || selection.quality === 'cloudUltra') ? 2 : selection.quality === 'high' ? 1 : 0;
    const envInfo = arena.prepareFrame(camera, selection.stageId, simTime, qNum, impactPulse, selection.reducedMotion);

    // Sync bone transforms & clay vacuum absorption targets into GPU MLS-MPM engine
    if (bones[0] && bones[1]) {
      mpm.updateBones(bones[0], bones[1]);
    }
    if (stepOut?.absorbInfo) {
      for (let i = 0; i < 2; i++) {
        mpm.setAbsorbState(i, stepOut.absorbInfo[i]);
        if (!paused && stepOut.absorbInfo[i]?.active && frameCount % 3 === 0) {
          const fp = stepOut.absorbInfo[i].pos;
          vfx.emitAbsorbMotes({
            fromPos: [fp[0] + (Math.random() - 0.5) * 1.4, 0.14, fp[2] || 0],
            toPos: [fp[0], fp[1] + 0.9, fp[2] || 0],
            color: i === 0 ? [2.6, 1.4, 0.5] : [0.85, 2.2, 3.1],
          });
        }
      }
    }

    if (!paused) {
      debris.step(rawDt * st.timeScale, st.fighters, { efficiencyMode: eff });
    }
    vfx.stepAndPrepare(paused ? 0 : rawDt * st.timeScale, envInfo, camera, st.fighters, { efficiencyMode: eff });

    clayRender.prepareFrame(camera, envInfo, simTime, eff);

    // Unified single-encoder WebGPU frame:
    //   Compute: MLS-MPM Clay + TinyNeDO v3 Cloth + Cloth Normals
    //   Render:  Shadow Map -> Clay Splat & Bilateral Smooth -> Main HDR Scene (Arena + Debris + Clay + TinyNeDO Cloth + Effekseer VFX) -> WickedEngine Post
    const encoder = gpu.device.createCommandEncoder({ label: 'kuro_claystorm_frame' });

    if (!paused) {
      mpm.encodeStep(encoder, rawDt * st.timeScale, simTime, eff);
      nedo.stepAndPrepare(encoder, st.fighters, envInfo.wind, rawDt * st.timeScale, simTime, eff);
    }

    // Pass 1: Shadow Depth Map (Arena + Jolt Debris + Blobby Clay Fighters + TinyNeDO Garments)
    const shadowPass = encoder.beginRenderPass({
      label: 'shadow_pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: gpu.targets.shadowDepthView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1.0,
      },
    });
    arena.encodeShadowPass(shadowPass);
    debris.encodeShadowPass(shadowPass);
    clayRender.encodeShadowPass(shadowPass);
    nedo.encodeShadowPass(shadowPass);
    shadowPass.end();

    // Pass 2: Clay Billboard Sphere Pre-Pass + Separable Bilateral Curvature-Flow Smoothing
    clayRender.encodeSplatAndSmooth(encoder, eff);

    // Pass 3: Main HDR Scene Pass (Arena Sky/Ocean/Deck -> Jolt Debris -> Blobby Metaball Clay -> TinyNeDO Cloth -> Effekseer HDR VFX)
    const scenePass = encoder.beginRenderPass({
      label: 'main_scene_pass',
      colorAttachments: [
        {
          view: gpu.targets.sceneColorView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.08, g: 0.07, b: 0.06, a: 1.0 },
        },
      ],
      depthStencilAttachment: {
        view: gpu.targets.sceneDepthView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1.0,
      },
    });
    arena.encodeScenePass(scenePass);
    debris.encodeScenePass(scenePass);
    clayRender.encodeShadeIntoScene(scenePass);
    nedo.encodeScenePass(scenePass);
    vfx.encodeScenePass(scenePass);
    scenePass.end();

    // Pass 4: AgX Filmic Tone Mapping, Highlight Bloom & Studio Grain -> Swapchain
    arena.encodePostPass(encoder);

    gpu.device.queue.submit([encoder.finish()]);
    frameCount += 1;

    hud.updateHud(st, { fps });

    if (cloudHost && nowMs - lastHudEmitMs >= 100) {
      lastHudEmitMs = nowMs;
      sendHostMsg({ type: 'hud_state', state: getCloudStatus() });
    }
  }

  requestAnimationFrame(tick);
}
