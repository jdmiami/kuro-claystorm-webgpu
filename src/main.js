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
import { createClayCombatEngine } from './combat/clayCombatEngine.js';
import { CLAY_ARCHETYPES, LIMB_TO_ZONE_INDEX } from './combat/clayMoveset.js';
import { createClaySoundEngine } from './audio/claySoundEngine.js';
import { createClayInputManager } from './input/clayInputManager.js';
import { createClayHudController } from './ui/clayHudController.js';

async function boot() {
  const canvas = document.getElementById('game-canvas');
  const sound = createClaySoundEngine();

  const urlEff = new URLSearchParams(window.location.search).get('efficiency') === '1';
  let savedEff = false;
  try { savedEff = localStorage.getItem('kuro_claystorm_efficiency') === '1'; } catch {}

  const selection = {
    mode: 'arcade',
    p1Archetype: 'kaze',
    p2Archetype: 'kuro',
    aiDifficulty: 'adept',
    stageId: 'shrine',
    weave: 'silk',
    quality: 'balanced',
    efficiencyMode: urlEff || savedEff,
    prevQuality: 'high',
    reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false,
  };

  let screen = 'title';
  let paused = false;
  let hiddenPaused = false;
  let impactPulse = 0;
  let lastPulseAt = 0;
  let simTime = 0;
  let frameCount = 0;
  let fps = 60;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let lastRafMs = performance.now();

  let gpu = null;
  let arena = null;
  let mpm = null;
  let clayRender = null;
  let nedo = null;
  let combat = null;
  let input = null;
  let hud = null;
  const camera = createCameraRig();

  function applyEfficiencyMode(enabled) {
    const next = Boolean(enabled);
    if (next && !selection.efficiencyMode && selection.quality !== 'efficient') {
      selection.prevQuality = selection.quality;
    }
    selection.efficiencyMode = next;
    selection.quality = next ? 'efficient' : (selection.prevQuality || (gpu?.isFallback ? 'balanced' : 'high'));
    try { localStorage.setItem('kuro_claystorm_efficiency', next ? '1' : '0'); } catch {}
    if (gpu) {
      gpu.setEfficiencyMode(next, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    }
    if (mpm && combat) {
      const st = combat.getState();
      const bones = combat.getBones();
      const p1Col = CLAY_ARCHETYPES[st.fighters[0].archetypeId].clayRgb;
      const p2Col = CLAY_ARCHETYPES[st.fighters[1].archetypeId].clayRgb;
      mpm.setQuality(selection.quality, bones[0], bones[1]);
      mpm.resetParticles(p1Col, p2Col, bones[0], bones[1]);
    }
    hud?.syncSelection(selection);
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
    onUiEarcon(kind) { sound.playUiEarcon(kind); },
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
      hud.syncSelection(selection);
    },
    onWeaveChange(weaveId) {
      selection.weave = weaveId;
      nedo?.setWeave(weaveId);
      hud.syncSelection(selection);
    },
    onQualityChange(preset) {
      if (preset === 'efficient') {
        applyEfficiencyMode(true);
        return;
      }
      selection.prevQuality = preset;
      selection.quality = preset;
      if (selection.efficiencyMode) {
        selection.efficiencyMode = false;
        try { localStorage.setItem('kuro_claystorm_efficiency', '0'); } catch {}
        gpu?.setEfficiencyMode(false, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
      }
      hud.syncSelection(selection);
      if (mpm && combat) {
        const st = combat.getState();
        const bones = combat.getBones();
        const p1Col = CLAY_ARCHETYPES[st.fighters[0].archetypeId].clayRgb;
        const p2Col = CLAY_ARCHETYPES[st.fighters[1].archetypeId].clayRgb;
        mpm.setQuality(preset, bones[0], bones[1]);
        mpm.resetParticles(p1Col, p2Col, bones[0], bones[1]);
      }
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
    return;
  }

  selection.prevQuality = gpu.isFallback ? 'balanced' : 'high';
  selection.quality = selection.efficiencyMode ? 'efficient' : selection.prevQuality;
  if (selection.efficiencyMode) {
    gpu.setEfficiencyMode(true, window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  }
  camera.setReducedMotion(selection.reducedMotion);

  arena = createArenaRenderer(gpu);
  mpm = createClayMpmEngine(gpu, selection.quality);
  clayRender = createClayRenderer(gpu, mpm, arena);
  nedo = createNedoWardrobeSystem(gpu, arena);
  nedo.setWeave(selection.weave);

  input = createClayInputManager(() => hud.getTouchInputState());
  input.attach(window);

  combat = createClayCombatEngine({
    onRoundReset({ fighters, bones }) {
      const c0 = CLAY_ARCHETYPES[fighters[0].archetypeId].clayRgb;
      const c1 = CLAY_ARCHETYPES[fighters[1].archetypeId].clayRgb;
      mpm.resetParticles(c0, c1, bones[0], bones[1]);
      nedo.resetGarmentPose(0, fighters[0].archetypeId, fighters[0].pos, fighters[0].facing);
      nedo.resetGarmentPose(1, fighters[1].archetypeId, fighters[1].pos, fighters[1].facing);
    },
    onWhoosh({ weight }) {
      sound.playWhoosh(weight);
    },
    onHit(info) {
      // Blast real GPU MLS-MPM clay particles directly off the exact 3D impact spot + permanent denting!
      mpm.triggerImpact({
        pos: info.pos,
        radius: info.impactRadius,
        dir: info.dir,
        force: info.impactForce,
        targetFighter: info.defender,
        targetZone: info.targetZoneIndex,
        squash: info.squash,
      });
      // Stain opponent's TinyNeDO tunic/sash with clay splatter!
      nedo.addClaySplatterStain(info.defender, info.attackerColor, info.move.charged ? 0.85 : 0.45);
      sound.playClayHit(info.move.charged ? 1.0 : 0.55, info.isButtSlam);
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
    },
    onLimbRegrow() {
      sound.playLimbRegrow();
    },
    onGroundSlam(info) {
      sound.playClayHit(1.0, true);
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
    },
    onUltimate(info) {
      sound.playClayHit(1.0, true);
      camera.triggerCinematic('ult', info.pos, 0.65);
      triggerEdgePulse(1.0);
    },
    onParry(info) {
      sound.playParry();
      camera.triggerCinematic('parry', info.pos, 0.5);
      camera.triggerShake(0.42);
    },
    onBlock() {
      sound.playBlock();
      camera.triggerShake(0.18);
    },
    onGuardCrush(info) {
      sound.playLimbSever();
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
    },
    onKO(info) {
      sound.playKO();
      camera.triggerCinematic('ko', info.pos, 1.45);
      camera.triggerShake(1.0);
      triggerEdgePulse(1.0);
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
    selection.mode = m;
    paused = false;
    screen = m === 'training' ? 'training' : 'fight';
    input.setMode(m);
    input.clearBuffers();
    hud.setScreen(screen);
    hud.syncSelection(selection);
    combat.startMatch({
      mode: m,
      p1Archetype: selection.p1Archetype,
      p2Archetype: selection.p2Archetype,
      aiDifficulty: selection.aiDifficulty,
    });
  }

  // Escape toggles Pause dialog during active combat
  window.addEventListener('keydown', (ev) => {
    if (ev.code === 'Escape' && (screen === 'fight' || screen === 'training')) {
      if (!paused) hud.openPause();
    }
  });

  // Pause rendering when tab or canvas is offscreen (Modern Web Guidance efficient-background-processing)
  document.addEventListener('visibilitychange', () => {
    hiddenPaused = document.hidden;
    if (hiddenPaused) sound.suspend();
    else sound.resume();
  });
  canvas.addEventListener('contentvisibilityautostatechange', (ev) => {
    hiddenPaused = Boolean(ev.skipped);
  });

  const handleResize = () => {
    gpu.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  };
  window.addEventListener('resize', handleResize);
  handleResize();

  hud.setScreen('title');
  hud.syncSelection(selection);
  combat.setShowcase(selection.p1Archetype, selection.p2Archetype);

  // Expose deterministic QA & Telemetry handle
  window.__GAME_DEBUG__ = {
    getState() {
      const st = combat.getState();
      const nedoStats = nedo.getStats();
      return {
        webgpuReady: true,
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
            Object.entries(f.limbs).map(([k, v]) => [k, { mass: Math.round(v.mass), intact: v.intact, morphScale: Number(v.morphScale.toFixed(2)), patchworkCount: Math.round(v.patchworkCount) }])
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
      const enc = gpu.device.createCommandEncoder({ label: 'debug_capture' });
      arena.encodePostCapturePass(enc);
      gpu.device.queue.submit([enc.finish()]);
      return gpu.readPostPixels(w, h);
    },
  };

  function tick(nowMs) {
    requestAnimationFrame(tick);
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) / 1000));
    lastRafMs = nowMs;

    if (hiddenPaused) return;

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
      stepOut = combat.step(rawDt, p1In, p2In);
    }

    const st = combat.getState();
    const bones = stepOut ? stepOut.bones : combat.getBones();
    const camMode = screen === 'title' || screen === 'select' ? 'showcase' : 'fight';
    camera.update(rawDt, camMode, st.fighters[0].pos, st.fighters[1].pos, simTime);

    const eff = selection.efficiencyMode;
    const qNum = eff ? -1 : selection.quality === 'ultra' ? 2 : selection.quality === 'high' ? 1 : 0;
    const envInfo = arena.prepareFrame(camera, selection.stageId, simTime, qNum, impactPulse, selection.reducedMotion);

    // Sync bone transforms & clay vacuum absorption targets into GPU MLS-MPM engine
    if (bones[0] && bones[1]) {
      mpm.updateBones(bones[0], bones[1]);
    }
    if (stepOut?.absorbInfo) {
      for (let i = 0; i < 2; i++) {
        mpm.setAbsorbState(i, stepOut.absorbInfo[i]);
      }
    }

    clayRender.prepareFrame(camera, envInfo, simTime, eff);

    // Unified single-encoder WebGPU frame:
    //   Compute: MLS-MPM Clay + TinyNeDO v3 Cloth + Cloth Normals
    //   Render:  Shadow Map -> Clay Splat & Bilateral Smooth -> Main HDR Scene (Arena + Clay + TinyNeDO Cloth) -> Filmic Post
    const encoder = gpu.device.createCommandEncoder({ label: 'kuro_claystorm_frame' });

    if (!paused) {
      mpm.encodeStep(encoder, rawDt * st.timeScale, simTime, eff);
      nedo.stepAndPrepare(encoder, st.fighters, envInfo.wind, rawDt * st.timeScale, simTime, eff);
    }

    // Pass 1: Shadow Depth Map (Arena + Blobby Clay Fighters + TinyNeDO Garments)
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
    clayRender.encodeShadowPass(shadowPass);
    nedo.encodeShadowPass(shadowPass);
    shadowPass.end();

    // Pass 2: Clay Billboard Sphere Pre-Pass + Separable Bilateral Curvature-Flow Smoothing
    clayRender.encodeSplatAndSmooth(encoder, eff);

    // Pass 3: Main HDR Scene Pass (Arena Sky/Ocean/Deck -> Blobby Metaball Clay writing frag_depth -> TinyNeDO Cloth depth-tested against Clay!)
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
    clayRender.encodeShadeIntoScene(scenePass);
    nedo.encodeScenePass(scenePass);
    scenePass.end();

    // Pass 4: AgX Filmic Tone Mapping, Highlight Bloom & Studio Grain -> Swapchain
    arena.encodePostPass(encoder);

    gpu.device.queue.submit([encoder.finish()]);
    frameCount += 1;

    hud.updateHud(st, { fps });
  }

  requestAnimationFrame(tick);
}

boot();
