/**
 * KURO: CLAYSTORM — Cloud GPU Browser Client
 * Features:
 *   - WebCodecs H.264 low-latency decoder (14-byte header binary WS frames) + automatic JPEG fallback
 *   - Local Web Audio wet-clay foley via `createClaySoundEngine` driven by `{ type: 'sfx', kind, args }`
 *   - Personal 60Hz 6-Limb Input Capture (P1 keys for whichever slot P1/P2 you claim + Gamepad + Sculpted Pad)
 *   - Modern Web Guidance: native <dialog> + post-interaction form validation + background pause on
 *     `visibilitychange`, `contentvisibilityautostatechange`, and `IntersectionObserver` fallback.
 */

import { createClaySoundEngine } from '../audio/claySoundEngine.js';

const ATTACK_LIMBS = ['head', 'lArm', 'rArm', 'butt', 'lLeg', 'rLeg'];
const STAGE_LABELS = {
  shrine: 'Storm-Lit Basalt Shrine',
  courtyard: 'Moonlit Bamboo Courtyard',
  sanctum: 'Solar Forge Sanctum',
};

const KEY_TO_ACTION = {
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  KeyW: 'up',
  ArrowUp: 'up',
  KeyS: 'down',
  ArrowDown: 'down',
  KeyH: 'limb_head',
  KeyU: 'limb_lArm',
  KeyI: 'limb_rArm',
  KeyL: 'limb_butt',
  KeyJ: 'limb_lLeg',
  KeyK: 'limb_rLeg',
  Space: 'guard',
  ShiftLeft: 'dash',
  ShiftRight: 'dash',
  KeyO: 'burst',
  Enter: 'burst',
};

function makeEmptyInput() {
  return {
    moveX: 0,
    jump: false,
    crouch: false,
    aimUp: false,
    aimDown: false,
    guard: false,
    dash: false,
    burst: false,
    limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
  };
}

function inputsEqual(a, b) {
  if (!a || !b) return false;
  if (
    a.moveX !== b.moveX ||
    a.jump !== b.jump ||
    a.crouch !== b.crouch ||
    a.aimUp !== b.aimUp ||
    a.aimDown !== b.aimDown ||
    a.guard !== b.guard ||
    a.dash !== b.dash ||
    a.burst !== b.burst
  ) {
    return false;
  }
  for (const id of ATTACK_LIMBS) {
    if (Boolean(a.limbs[id]) !== Boolean(b.limbs[id])) return false;
  }
  return true;
}

function isNeutralInput(s) {
  if (!s) return true;
  if (s.moveX !== 0 || s.jump || s.crouch || s.aimUp || s.aimDown || s.guard || s.dash || s.burst) {
    return false;
  }
  return !ATTACK_LIMBS.some((id) => s.limbs[id]);
}

function normalizeHttpUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^(https?|wss?):\/\//i.test(trimmed)) return trimmed;
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(trimmed);
  const scheme = isLocal ? 'http' : 'https';
  return `${scheme}://${trimmed}`;
}

function toStreamWsUrl(serverUrl) {
  if (!serverUrl) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}/stream-ws`;
  }
  const normalized = normalizeHttpUrl(serverUrl);
  const u = new URL(normalized);
  if (u.protocol === 'http:') u.protocol = 'ws:';
  else if (u.protocol === 'https:') u.protocol = 'wss:';
  let pathname = u.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/stream-ws')) {
    if (pathname.endsWith('/cloud.html') || pathname.endsWith('/cloud') || pathname.endsWith('/index.html')) {
      pathname = pathname.replace(/\/[^/]+$/, '');
    }
    pathname = `${pathname}/stream-ws`;
  }
  return `${u.protocol}//${u.host}${pathname}`;
}

function createCloudClient() {
  const $ = (id) => document.getElementById(id);

  const els = {
    body: document.body,
    streamStage: document.querySelector('.stream-stage'),
    canvas: $('stream-canvas'),
    streamOverlay: $('stream-overlay'),
    overlayTitle: $('stream-overlay-title'),
    overlaySub: $('stream-overlay-sub'),
    chipRole: $('chip-role'),
    chipDecoder: $('chip-decoder'),
    chipParticles: $('chip-particles'),
    gpuDot: $('gpu-dot'),
    gpuModel: $('gpu-model'),
    gpuEncoder: $('gpu-encoder'),
    gpuFps: $('gpu-fps'),
    gpuPing: $('gpu-ping'),
    rosterP1: $('roster-p1'),
    rosterP2: $('roster-p2'),
    rosterSpec: $('roster-spec'),
    btnEff: $('btn-cloud-efficiency'),
    btnStage: $('btn-cloud-stage'),
    btnMute: $('btn-cloud-mute'),
    btnFullscreen: $('btn-cloud-fullscreen'),
    btnLobbySwitch: $('btn-lobby-switch'),
    popoverStage: $('cloud-popover-stage'),
    teleP1Name: $('tele-p1-name'),
    teleP2Name: $('tele-p2-name'),
    teleP1Loco: $('tele-p1-loco'),
    teleP2Loco: $('tele-p2-loco'),
    teleP1Hp: $('tele-p1-hp'),
    teleP2Hp: $('tele-p2-hp'),
    teleP1HpFill: $('tele-p1-hp-fill'),
    teleP2HpFill: $('tele-p2-hp-fill'),
    teleP1Win1: $('tele-p1-win1'),
    teleP1Win2: $('tele-p1-win2'),
    teleP2Win1: $('tele-p2-win1'),
    teleP2Win2: $('tele-p2-win2'),
    teleRound: $('tele-round'),
    teleTimer: $('tele-timer'),
    teleFloor: $('tele-floor'),
    spectatorBanner: $('spectator-banner'),
    limbPad: $('cloud-limb-pad'),
    padOwner: $('cloud-pad-owner'),
    padFloor: $('cloud-pad-floor'),
    stick: $('cloud-stick'),
    stickKnob: $('cloud-stick-knob'),
    btnGuard: $('cloud-btn-guard'),
    btnDash: $('cloud-btn-dash'),
    btnAbsorb: $('cloud-btn-absorb'),
    btnBurst: $('cloud-btn-burst'),
    burstKi: $('cloud-burst-ki'),
    loginDialog: $('login-dialog'),
    loginForm: $('cloud-login-form'),
    playerNameInput: $('player-name'),
    serverUrlGroup: $('server-url-group'),
    serverUrlInput: $('server-url'),
    roleP1Meta: $('role-p1-meta'),
    roleP2Meta: $('role-p2-meta'),
    roleSpecMeta: $('role-spec-meta'),
    btnJoin: $('btn-join-cloud'),
    btnCloseLogin: $('btn-close-login'),
    loginStatus: $('login-status'),
    announcer: $('a11y-announcer'),
  };

  const ctx = els.canvas.getContext('2d', { alpha: false, desynchronized: true });
  const sound = createClaySoundEngine();

  const state = {
    connected: false,
    connecting: false,
    isSameOriginServer: false,
    serverUrl: '',
    wsUrl: '',
    ws: null,
    reconnectTimer: null,
    reconnectDelayMs: 650,
    pingTimer: null,
    pingSentAt: 0,
    pingMs: null,

    joined: false,
    mySlot: null, // null (not joined), 0 (P1), 1 (P2), -1 (Spectator)
    myName: '',
    roster: [],
    hostState: null,

    // Video decode telemetry
    decoder: null,
    decoderConfig: null,
    decoderMode: 'none', // 'webcodecs-h264' | 'jpeg' | 'none'
    waitingForKeyframe: true,
    jpegBusy: false,
    codec: 'avc1.42e01f',
    encoder: 'pending',
    gpuName: 'GPU.ai',
    width: 1280,
    height: 720,
    serverFps: 0,
    clientFps: 0,
    fpsWindowFrames: 0,
    fpsWindowStart: performance.now(),
    framesReceived: 0,
    framesDecoded: 0,
    framesDropped: 0,
    bytesReceived: 0,
    firstFrameRendered: false,
    h264Errors: 0,

    // Efficiency & background processing
    docHidden: typeof document !== 'undefined' ? document.hidden : false,
    stageSkipped: false,
    pausedByVisibility: false,
    efficiencyMode: false,
    muted: false,
    roleManuallyPicked: false,
  };

  // Input trackers
  const keysDown = new Set();
  let lastTapLeft = 0;
  let lastTapRight = 0;
  let doubleTapDash = false;

  const padState = {
    moveX: 0,
    leftBtn: false,
    rightBtn: false,
    jump: false,
    crouch: false,
    aimZone: 'mid',
    guard: false,
    dash: false,
    burst: false,
    limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
  };

  let lastSentInput = null;
  let lastSentInputAt = 0;
  let pendingJoinResolver = null;
  let pendingSlotResolver = null;
  let serverDetectPromise = Promise.resolve();

  // ============================================================================
  // Modern Web Guidance: Post-Interaction Form Validation + ARIA Sync
  // ============================================================================
  const dirtyMap = new WeakMap();
  const flaggedSet = new WeakSet();
  const announcedSet = new WeakSet();
  let announceTimer = null;
  let announcedEl = null;

  function linkError(el, show) {
    const errId = el.dataset?.error;
    if (!errId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errId);
    if (show) ids.push(errId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  }

  function spokenText(node) {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
      n.replaceWith(`${n.getAttribute('aria-label')}: `);
    });
    return copy.textContent.replace(/\s+/g, ' ').trim();
  }

  function announceFieldError(el) {
    const errEl = el.dataset?.error ? document.getElementById(el.dataset.error) : null;
    if (!errEl || !els.announcer) return;
    const labelText = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    els.announcer.textContent = '';
    announcedEl = el;
    announceTimer = setTimeout(() => {
      els.announcer.textContent = labelText + spokenText(errEl);
    }, 500);
  }

  function supportsUserInvalid() {
    try {
      return typeof CSS !== 'undefined' && CSS.supports('selector(:user-invalid)');
    } catch {
      return false;
    }
  }

  function syncInputAria(el, announce = false) {
    if (!el || !el.matches?.('input, select, textarea')) return;
    const useNative = supportsUserInvalid();
    let invalid = false;
    if (useNative) {
      invalid = el.matches(':user-invalid');
    } else {
      const st = dirtyMap.get(el);
      invalid = Boolean(st?.hasBlurred && !el.validity.valid);
      el.classList.toggle('user-invalid-fallback', invalid);
      el.classList.toggle('user-valid-fallback', Boolean(st?.hasBlurred && el.validity.valid));
    }

    if (invalid) {
      if (announce && !announcedSet.has(el)) {
        announceFieldError(el);
        announcedSet.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flaggedSet.add(el);
    } else if (flaggedSet.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flaggedSet.delete(el);
      announcedSet.delete(el);
      if (announcedEl === el) {
        clearTimeout(announceTimer);
        if (els.announcer) els.announcer.textContent = '';
      }
    }
  }

  function setupFormValidation() {
    const form = els.loginForm;
    if (!form) return;

    form.querySelectorAll('input').forEach((el) => {
      if (el.type === 'text' || el.type === 'url') {
        el.setAttribute('aria-invalid', 'false');
      }
    });

    form.addEventListener('input', (ev) => {
      const el = ev.target;
      if (el.setCustomValidity) el.setCustomValidity('');
      if (!supportsUserInvalid()) {
        const st = dirtyMap.get(el) || { hasInteracted: false, hasBlurred: false };
        st.hasInteracted = true;
        dirtyMap.set(el, st);
      }
      if (el.hasAttribute?.('aria-invalid')) syncInputAria(el, false);
    });

    form.addEventListener(
      'blur',
      (ev) => {
        const el = ev.target;
        if (el === els.serverUrlInput && !els.serverUrlGroup?.hidden && el.value.trim()) {
          el.value = normalizeHttpUrl(el.value);
        }
        if (!supportsUserInvalid()) {
          const st = dirtyMap.get(el) || { hasInteracted: false, hasBlurred: false };
          st.hasBlurred = true;
          dirtyMap.set(el, st);
        }
        syncInputAria(el, true);
      },
      true
    );

    form.addEventListener(
      'change',
      (ev) => {
        syncInputAria(ev.target, true);
      },
      true
    );

    form.addEventListener(
      'invalid',
      (ev) => {
        const el = ev.target;
        if (!supportsUserInvalid()) {
          dirtyMap.set(el, { hasInteracted: true, hasBlurred: true });
        }
        announcedSet.add(el);
        syncInputAria(el, false);
      },
      true
    );

    // IME-safe Enter guard for text/url inputs inside modal form
    form.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target?.tagName === 'INPUT') {
        if (ev.isComposing || ev.keyCode === 229) {
          ev.preventDefault();
        }
      }
    });
  }

  // ============================================================================
  // Audio Foley Dispatch
  // ============================================================================
  function dispatchSfx(kind, args = []) {
    const a = Array.isArray(args) ? args : [args];
    switch (kind) {
      case 'whoosh':
        sound.playWhoosh(a[0]);
        break;
      case 'clayHit':
        sound.playClayHit(a[0], a[1]);
        break;
      case 'limbSever':
        sound.playLimbSever();
        break;
      case 'limbRegrow':
        sound.playLimbRegrow();
        break;
      case 'parry':
        sound.playParry();
        break;
      case 'block':
        sound.playBlock();
        break;
      case 'ko':
        sound.playKO();
        break;
      case 'ui':
        sound.playUiEarcon(a[0]);
        break;
      case 'stage':
        sound.setStage(a[0]);
        break;
      default:
        break;
    }
  }

  // ============================================================================
  // WebCodecs H.264 + Automatic JPEG Fallback
  // ============================================================================
  function closeDecoder() {
    if (state.decoder) {
      try {
        if (state.decoder.state !== 'closed') state.decoder.close();
      } catch {}
      state.decoder = null;
    }
    state.decoderConfig = null;
    state.waitingForKeyframe = true;
  }

  function markFrameDrawn() {
    state.framesDecoded += 1;
    state.fpsWindowFrames += 1;
    const now = performance.now();
    const dt = now - state.fpsWindowStart;
    if (dt >= 500) {
      state.clientFps = Math.round((state.fpsWindowFrames * 1000) / dt);
      state.fpsWindowFrames = 0;
      state.fpsWindowStart = now;
      updateTelemetryDisplay();
    }
    if (!state.firstFrameRendered) {
      state.firstFrameRendered = true;
      if (els.streamOverlay) els.streamOverlay.hidden = true;
      if (els.gpuDot) els.gpuDot.setAttribute('data-state', 'live');
    }
  }

  function switchToJpegFallback(reason = 'fallback') {
    closeDecoder();
    state.decoderMode = 'jpeg';
    if (els.chipDecoder) els.chipDecoder.textContent = 'JPEG Fallback';
    sendJson({ type: 'prefer_format', format: 'jpeg', reason });
    updateTelemetryDisplay();
  }

  async function initVideoDecoder(meta) {
    const codecCandidates = [];
    if (meta?.codec) codecCandidates.push(meta.codec);
    if (!codecCandidates.includes('avc1.42e01f')) codecCandidates.push('avc1.42e01f');
    if (!codecCandidates.includes('avc1.42001f')) codecCandidates.push('avc1.42001f');

    if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function') {
      switchToJpegFallback('no-webcodecs');
      return;
    }

    let chosenConfig = null;
    for (const codec of codecCandidates) {
      for (const hw of ['prefer-hardware', 'no-preference']) {
        try {
          const cfg = {
            codec,
            optimizeForLatency: true,
            hardwareAcceleration: hw,
          };
          const res = await VideoDecoder.isConfigSupported(cfg);
          if (res?.supported) {
            chosenConfig = res.config || cfg;
            break;
          }
        } catch {}
      }
      if (chosenConfig) break;
    }

    if (!chosenConfig) {
      switchToJpegFallback('codec-unsupported');
      return;
    }

    closeDecoder();
    try {
      const dec = new VideoDecoder({
        output(frame) {
          try {
            const w = frame.displayWidth || frame.codedWidth || state.width;
            const h = frame.displayHeight || frame.codedHeight || state.height;
            if (w && h && (els.canvas.width !== w || els.canvas.height !== h)) {
              els.canvas.width = w;
              els.canvas.height = h;
            }
            ctx.drawImage(frame, 0, 0, els.canvas.width, els.canvas.height);
            markFrameDrawn();
          } finally {
            frame.close();
          }
        },
        error(err) {
          console.warn('[CloudClient] WebCodecs H.264 error:', err);
          state.h264Errors += 1;
          if (state.h264Errors >= 3 || dec.state === 'closed') {
            switchToJpegFallback('decoder-error');
          } else {
            state.waitingForKeyframe = true;
          }
        },
      });
      dec.configure(chosenConfig);
      state.decoder = dec;
      state.decoderConfig = chosenConfig;
      state.decoderMode = 'webcodecs-h264';
      state.waitingForKeyframe = true;
      state.h264Errors = 0;
      if (els.chipDecoder) els.chipDecoder.textContent = `H.264 (${chosenConfig.codec})`;
      sendJson({ type: 'prefer_format', format: 'h264' });
      updateTelemetryDisplay();
    } catch (err) {
      console.warn('[CloudClient] Failed to initialize VideoDecoder:', err);
      switchToJpegFallback('configure-threw');
    }
  }

  function handleBinaryFrame(buf) {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < 14) return;
    state.bytesReceived += buf.byteLength;
    state.framesReceived += 1;

    if (state.pausedByVisibility) {
      state.framesDropped += 1;
      state.waitingForKeyframe = true;
      return;
    }

    const view = new DataView(buf);
    const packetType = view.getUint8(0);
    const flags = view.getUint8(1);
    const _seq = view.getUint32(2, false);
    const tsMs = view.getFloat64(6, false);
    const payload = new Uint8Array(buf, 14);
    const isKey = (flags & 1) !== 0;

    if (packetType === 1) {
      const dec = state.decoder;
      if (!dec || dec.state !== 'configured') return;

      if (state.waitingForKeyframe) {
        if (!isKey) {
          state.framesDropped += 1;
          return;
        }
        state.waitingForKeyframe = false;
      }

      if (dec.decodeQueueSize > 3) {
        if (!isKey) {
          state.framesDropped += 1;
          return;
        }
        if (dec.decodeQueueSize > 6 && state.decoderConfig) {
          try {
            dec.reset();
            dec.configure(state.decoderConfig);
          } catch {
            switchToJpegFallback('queue-reset-failed');
            return;
          }
        }
      }

      try {
        const chunk = new EncodedVideoChunk({
          type: isKey ? 'key' : 'delta',
          timestamp: Math.max(0, Math.round(tsMs * 1000)),
          data: payload,
        });
        dec.decode(chunk);
      } catch (err) {
        console.warn('[CloudClient] decode chunk failed:', err);
        state.waitingForKeyframe = true;
        state.h264Errors += 1;
        if (state.h264Errors >= 3) {
          switchToJpegFallback('decode-threw');
        }
      }
      return;
    }

    if (packetType === 2) {
      if (state.jpegBusy) {
        state.framesDropped += 1;
        return;
      }
      state.jpegBusy = true;
      const blob = new Blob([payload], { type: 'image/jpeg' });
      createImageBitmap(blob)
        .then((bmp) => {
          try {
            if (bmp.width && bmp.height && (els.canvas.width !== bmp.width || els.canvas.height !== bmp.height)) {
              els.canvas.width = bmp.width;
              els.canvas.height = bmp.height;
            }
            ctx.drawImage(bmp, 0, 0, els.canvas.width, els.canvas.height);
            markFrameDrawn();
          } finally {
            bmp.close();
            state.jpegBusy = false;
          }
        })
        .catch(() => {
          state.jpegBusy = false;
        });
    }
  }

  // ============================================================================
  // UI & Telemetry Sync
  // ============================================================================
  function updateTelemetryDisplay() {
    if (els.gpuModel) els.gpuModel.textContent = state.gpuName || 'GPU.ai';
    if (els.gpuEncoder) {
      const decTag = state.decoderMode === 'jpeg' ? 'JPEG' : state.encoder || 'H.264';
      els.gpuEncoder.textContent = decTag;
    }
    if (els.gpuFps) {
      const fpsVal = state.clientFps || state.hostState?.fps || state.serverFps || 0;
      els.gpuFps.textContent = fpsVal ? `${Math.round(fpsVal)} FPS` : '-- FPS';
    }
    if (els.gpuPing) {
      els.gpuPing.textContent = state.pingMs != null ? `${Math.round(state.pingMs)} ms` : '-- ms';
    }
    if (els.gpuDot) {
      if (!state.connected) els.gpuDot.setAttribute('data-state', state.connecting ? 'connecting' : 'error');
      else if (state.firstFrameRendered) els.gpuDot.setAttribute('data-state', 'live');
      else els.gpuDot.setAttribute('data-state', 'connecting');
    }
  }

  function updateRosterUI(roster = []) {
    state.roster = Array.isArray(roster) ? roster : [];
    const p1 = state.roster.find((p) => p.slot === 0);
    const p2 = state.roster.find((p) => p.slot === 1);
    const specs = state.roster.filter((p) => p.slot === -1);

    if (els.rosterP1) {
      els.rosterP1.textContent = p1 ? `P1: ${p1.name}${state.mySlot === 0 ? ' (YOU)' : ''}` : 'P1: Open';
      els.rosterP1.setAttribute('data-occupied', String(Boolean(p1)));
      els.rosterP1.setAttribute('data-you', String(state.mySlot === 0));
    }
    if (els.rosterP2) {
      els.rosterP2.textContent = p2 ? `P2: ${p2.name}${state.mySlot === 1 ? ' (YOU)' : ''}` : 'P2: Open';
      els.rosterP2.setAttribute('data-occupied', String(Boolean(p2)));
      els.rosterP2.setAttribute('data-you', String(state.mySlot === 1));
    }
    if (els.rosterSpec) {
      els.rosterSpec.textContent = `Spec: ${specs.length}`;
      els.rosterSpec.setAttribute('data-you', String(state.mySlot === -1));
    }

    if (els.roleP1Meta) els.roleP1Meta.textContent = p1 ? `Occupied (${p1.name})` : 'Slot 1 · Open';
    if (els.roleP2Meta) els.roleP2Meta.textContent = p2 ? `Occupied (${p2.name})` : 'Slot 2 · Open';
    if (els.roleSpecMeta) els.roleSpecMeta.textContent = `${specs.length} watching live`;

    if (!state.roleManuallyPicked && els.loginDialog?.open && !state.joined) {
      if (!p1) document.getElementById('role-p1').checked = true;
      else if (!p2) document.getElementById('role-p2').checked = true;
      else document.getElementById('role-spec').checked = true;
    }
  }

  function updateRoleUI() {
    const isPlayer = state.mySlot === 0 || state.mySlot === 1;
    els.body.setAttribute('data-role', isPlayer ? `p${state.mySlot + 1}` : state.mySlot === -1 ? 'spectator' : 'pending');

    if (els.limbPad) els.limbPad.hidden = !isPlayer;
    if (els.spectatorBanner) els.spectatorBanner.hidden = isPlayer || !state.connected;
    if (els.btnCloseLogin) {
      els.btnCloseLogin.textContent = state.joined ? 'Back to Arena' : 'Spectate';
    }
    if (els.chipRole) {
      if (state.mySlot === 0) els.chipRole.textContent = `YOU: Player 1 (${state.myName || 'P1'})`;
      else if (state.mySlot === 1) els.chipRole.textContent = `YOU: Player 2 (${state.myName || 'P2'})`;
      else if (state.mySlot === -1) els.chipRole.textContent = `Spectating (${state.myName || 'Guest'})`;
      else els.chipRole.textContent = 'Spectator Preview';
    }
    updateRosterUI(state.roster);
    if (state.hostState) syncHostState(state.hostState);
  }

  function syncHostState(hs) {
    if (!hs) return;
    state.hostState = hs;
    state.efficiencyMode = Boolean(hs.efficiencyMode || hs.quality === 'efficient');

    if (els.btnEff) {
      els.btnEff.setAttribute('aria-pressed', String(state.efficiencyMode));
      const sp = els.btnEff.querySelector('span');
      if (sp) sp.textContent = state.efficiencyMode ? '⚡ Efficiency: ON' : '🔥 Cloud Ultra';
    }

    if (els.chipParticles) {
      const cnt = hs.mpmParticleCount;
      els.chipParticles.textContent = cnt ? `${(cnt / 1000).toFixed(1)}K MPM` : state.efficiencyMode ? '1.4K MPM' : '16.4K MPM';
    }

    document.querySelectorAll('[data-cloud-p1]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.cloudP1 === hs.p1Archetype));
    });
    document.querySelectorAll('[data-cloud-p2]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.cloudP2 === hs.p2Archetype));
    });
    document.querySelectorAll('[data-cloud-weave]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.cloudWeave === hs.weave));
    });
    document.querySelectorAll('[data-cloud-stage]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.cloudStage === hs.stageId));
    });
    document.querySelectorAll('[data-cloud-quality]').forEach((b) => {
      const q = b.dataset.cloudQuality;
      const active = state.efficiencyMode ? q === 'efficient' : q === 'cloudUltra';
      b.setAttribute('aria-pressed', String(active));
    });

    if (hs.stageId) {
      sound.setStage(hs.stageId);
    }

    if (els.teleRound) {
      els.teleRound.textContent = hs.mode === 'training' ? 'DOJO' : hs.screen === 'title' || hs.screen === 'select' ? 'SHOWCASE' : `R${hs.roundNumber || 1}`;
    }
    if (els.teleTimer) {
      els.teleTimer.textContent = hs.mode === 'training' ? '∞' : String(hs.roundTimer ?? 99).padStart(2, '0');
    }
    if (els.teleFloor) {
      els.teleFloor.textContent = `Floor Clay: ${hs.looseClayPool ?? 0}`;
    }
    if (els.padFloor) {
      els.padFloor.textContent = String(hs.looseClayPool ?? 0);
    }

    if (els.teleP1Win1) els.teleP1Win1.classList.toggle('won', (hs.p1Wins || 0) >= 1);
    if (els.teleP1Win2) els.teleP1Win2.classList.toggle('won', (hs.p1Wins || 0) >= 2);
    if (els.teleP2Win1) els.teleP2Win1.classList.toggle('won', (hs.p2Wins || 0) >= 1);
    if (els.teleP2Win2) els.teleP2Win2.classList.toggle('won', (hs.p2Wins || 0) >= 2);

    const fighters = hs.fighters;
    if (Array.isArray(fighters) && fighters.length >= 2) {
      const [p1, p2] = fighters;
      const locoMap = { stride: 'STRIDE', hop: 'HOPPING!', scoot: 'BUTT-SCOOT!' };

      if (els.teleP1Name) els.teleP1Name.textContent = p1.name || String(p1.archetypeId || 'KAZE').toUpperCase();
      if (els.teleP2Name) els.teleP2Name.textContent = p2.name || String(p2.archetypeId || 'KURO').toUpperCase();
      if (els.teleP1Hp) els.teleP1Hp.textContent = String(Math.round(p1.hp ?? 1000));
      if (els.teleP2Hp) els.teleP2Hp.textContent = String(Math.round(p2.hp ?? 1000));
      if (els.teleP1HpFill) els.teleP1HpFill.style.width = `${Math.max(0, Math.min(100, ((p1.hp ?? 1000) / (p1.maxHp || 1000)) * 100))}%`;
      if (els.teleP2HpFill) els.teleP2HpFill.style.width = `${Math.max(0, Math.min(100, ((p2.hp ?? 1000) / (p2.maxHp || 1000)) * 100))}%`;
      if (els.teleP1Loco) {
        els.teleP1Loco.textContent = locoMap[p1.locomotion] || 'STRIDE';
        els.teleP1Loco.setAttribute('data-loco', p1.locomotion || 'stride');
      }
      if (els.teleP2Loco) {
        els.teleP2Loco.textContent = locoMap[p2.locomotion] || 'STRIDE';
        els.teleP2Loco.setAttribute('data-loco', p2.locomotion || 'stride');
      }

      // Sync YOUR own assigned fighter's 6-limb status to the personal pad!
      const myIdx = state.mySlot === 1 ? 1 : 0;
      const mine = fighters[myIdx];
      if (mine) {
        if (els.padOwner) {
          const tag = state.mySlot === 1 ? 'P2' : 'P1';
          const fname = mine.name || String(mine.archetypeId || 'KAZE').toUpperCase();
          els.padOwner.textContent = `${tag} · ${fname} · ${locoMap[mine.locomotion] || 'STRIDE'}`;
        }
        if (mine.limbs) {
          for (const limbId of ATTACK_LIMBS) {
            const l = mine.limbs[limbId];
            const btn = document.getElementById(`cloud-btn-${limbId}`);
            const massEl = document.getElementById(`cloud-mass-${limbId}`);
            if (!btn || !l) continue;
            const st = !l.intact ? 'broken' : l.mass <= 32 ? 'critical' : l.mass <= 65 ? 'warn' : 'ok';
            btn.setAttribute('data-broken', String(!l.intact));
            btn.setAttribute('data-state', st);
            btn.setAttribute('data-charging', String(mine.chargingLimb === limbId));
            btn.setAttribute('data-patchwork', String((l.patchworkCount || 0) > 4));
            if (massEl) massEl.textContent = l.intact ? `${Math.round(l.mass)}%` : 'LOST';
          }
        }
        if (els.btnAbsorb) els.btnAbsorb.setAttribute('data-active', String(Boolean(mine.isAbsorbing)));
        if (els.btnBurst) {
          const ki = Math.round(mine.ki ?? 0);
          els.btnBurst.disabled = ki < 100;
          if (els.burstKi) els.burstKi.textContent = ki >= 100 ? 'READY!' : `${ki}% KI`;
        }
      }
    }

    updateTelemetryDisplay();
  }

  // ============================================================================
  // WebSocket Transport & Protocol
  // ============================================================================
  function sendJson(obj) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
    try {
      state.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function sendCommand(action, payload = {}) {
    const cmdObj = typeof action === 'object' ? { type: 'cmd', ...action } : { type: 'cmd', action, ...payload };
    return sendJson(cmdObj);
  }

  function startPingLoop() {
    clearInterval(state.pingTimer);
    state.pingTimer = setInterval(() => {
      if (state.ws?.readyState === WebSocket.OPEN && !state.pausedByVisibility) {
        state.pingSentAt = performance.now();
        sendJson({ type: 'ping', t: state.pingSentAt });
      }
    }, 2000);
  }

  function handleWsJson(msg) {
    switch (msg.type) {
      case 'stream_meta': {
        const prevCodec = state.codec;
        state.codec = msg.codec || state.codec;
        state.encoder = msg.encoder || state.encoder;
        state.gpuName = msg.gpuName || state.gpuName;
        state.width = msg.width || state.width;
        state.height = msg.height || state.height;
        state.serverFps = msg.fps || state.serverFps;
        if (msg.roster) updateRosterUI(msg.roster);
        if (msg.hostState) syncHostState(msg.hostState);
        if (msg.hasVideo === false && msg.mjpegSupported) {
          switchToJpegFallback('no-h264-video');
        } else if (
          state.decoderMode === 'none' ||
          (state.decoderMode === 'webcodecs-h264' && msg.codec && msg.codec !== prevCodec)
        ) {
          initVideoDecoder(msg);
        }
        updateTelemetryDisplay();
        break;
      }
      case 'joined': {
        state.joined = true;
        state.mySlot = msg.slot ?? -1;
        state.myName = msg.name || state.myName;
        if (msg.roster) updateRosterUI(msg.roster);
        if (msg.hostState) syncHostState(msg.hostState);
        updateRoleUI();
        if (els.btnJoin) els.btnJoin.disabled = false;
        if (els.loginStatus) els.loginStatus.textContent = '';
        if (els.loginDialog?.open) els.loginDialog.close('joined');
        if (state.mySlot === 0 || state.mySlot === 1) {
          els.canvas?.focus({ preventScroll: true });
        }
        if (pendingJoinResolver) {
          pendingJoinResolver.resolve({ slot: state.mySlot, name: state.myName });
          pendingJoinResolver = null;
        }
        if (pendingSlotResolver) {
          pendingSlotResolver.resolve({ ok: true, slot: state.mySlot, roster: state.roster });
          pendingSlotResolver = null;
        }
        break;
      }
      case 'slot_denied': {
        if (msg.roster) updateRosterUI(msg.roster);
        const text = msg.reason || 'Requested player slot is already occupied.';
        if (els.loginStatus) els.loginStatus.textContent = text;
        if (pendingSlotResolver) {
          pendingSlotResolver.resolve({ ok: false, slot: msg.slot ?? state.mySlot, reason: text, roster: state.roster });
          pendingSlotResolver = null;
        }
        break;
      }
      case 'slot_changed':
      case 'slot_assigned': {
        state.mySlot = msg.slot ?? state.mySlot;
        if (msg.roster) updateRosterUI(msg.roster);
        updateRoleUI();
        break;
      }
      case 'roster':
      case 'roster_update':
      case 'peer_joined':
      case 'peer_left': {
        if (msg.roster) updateRosterUI(msg.roster);
        break;
      }
      case 'host_ready': {
        if (msg.meta) {
          state.codec = msg.meta.codec || state.codec;
          state.encoder = msg.meta.encoder || state.encoder;
          state.gpuName = msg.meta.gpuName || state.gpuName;
          state.serverFps = msg.meta.fps || state.serverFps;
          if (state.decoderMode === 'none' && msg.meta.hasVideo !== false) {
            initVideoDecoder(msg.meta);
          }
        }
        syncHostState(msg.state);
        break;
      }
      case 'hud_state': {
        syncHostState(msg.state);
        break;
      }
      case 'sfx': {
        dispatchSfx(msg.kind, msg.args);
        break;
      }
      case 'pong': {
        const ref = typeof msg.t === 'number' ? msg.t : state.pingSentAt;
        if (ref) {
          const rtt = Math.max(1, performance.now() - ref);
          state.pingMs = state.pingMs == null ? rtt : state.pingMs * 0.65 + rtt * 0.35;
          updateTelemetryDisplay();
        }
        break;
      }
      case 'error': {
        const text = msg.message || 'Cloud arena error.';
        if (els.loginStatus) els.loginStatus.textContent = text;
        if (els.btnJoin) els.btnJoin.disabled = false;
        if (pendingJoinResolver) {
          pendingJoinResolver.reject(new Error(text));
          pendingJoinResolver = null;
        }
        if (pendingSlotResolver) {
          pendingSlotResolver.reject(new Error(text));
          pendingSlotResolver = null;
        }
        break;
      }
      default:
        break;
    }
  }

  function connectWebSocket(wsUrl) {
    clearTimeout(state.reconnectTimer);
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }

    state.wsUrl = wsUrl;
    state.connecting = true;
    state.connected = false;
    updateTelemetryDisplay();

    if (els.overlayTitle && !state.firstFrameRendered) {
      els.overlayTitle.textContent = 'Connecting to GPU.ai Cloud Stream…';
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      state.ws = ws;

      ws.addEventListener('open', () => {
        if (state.ws !== ws) return;
        state.connecting = false;
        state.connected = true;
        state.reconnectDelayMs = 650;
        startPingLoop();
        updateTelemetryDisplay();
        updateRoleUI();
        if (els.overlayTitle && !state.firstFrameRendered) {
          els.overlayTitle.textContent = 'Waiting for GPU.ai Keyframe…';
          els.overlaySub.textContent = 'Streaming 16K MLS-MPM clay + NVIDIA TinyNeDO cloth';
        }
        // Re-join automatically after transient reconnect if player already joined
        if (state.joined && state.myName) {
          sendJson({ type: 'join', name: state.myName, preferredSlot: state.mySlot ?? 'auto' });
        }
        if (!settled) {
          settled = true;
          resolve(ws);
        }
      });

      ws.addEventListener('message', (ev) => {
        if (state.ws !== ws) return;
        if (typeof ev.data === 'string') {
          try {
            handleWsJson(JSON.parse(ev.data));
          } catch {}
        } else if (ev.data instanceof ArrayBuffer) {
          handleBinaryFrame(ev.data);
        } else if (ev.data instanceof Blob) {
          ev.data.arrayBuffer().then(handleBinaryFrame).catch(() => {});
        }
      });

      ws.addEventListener('error', () => {
        if (state.ws !== ws) return;
        state.connecting = false;
        state.connected = false;
        updateTelemetryDisplay();
        if (!settled) {
          settled = true;
          reject(new Error('Could not connect to Cloud GPU WebSocket.'));
        }
      });

      ws.addEventListener('close', () => {
        if (state.ws !== ws) return;
        state.connecting = false;
        state.connected = false;
        clearInterval(state.pingTimer);
        updateTelemetryDisplay();
        if (els.btnJoin) els.btnJoin.disabled = false;
        if (!settled) {
          settled = true;
          reject(new Error('Cloud GPU WebSocket closed.'));
        }
        // Exponential backoff reconnect when visible
        const delay = state.reconnectDelayMs;
        state.reconnectDelayMs = Math.min(3500, Math.round(state.reconnectDelayMs * 1.5));
        state.reconnectTimer = setTimeout(() => {
          if (!state.pausedByVisibility && state.wsUrl) {
            connectWebSocket(state.wsUrl).catch(() => {});
          }
        }, delay);
      });
    });
  }

  // ============================================================================
  // 60Hz Input Capture & Background Efficiency
  // ============================================================================
  function buildCurrentInput() {
    const raw = {
      left: false,
      right: false,
      up: false,
      down: false,
      aimUp: false,
      aimDown: false,
      guard: false,
      dash: false,
      burst: false,
      limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
    };

    for (const code of keysDown) {
      const act = KEY_TO_ACTION[code];
      if (!act) continue;
      if (act.startsWith('limb_')) raw.limbs[act.slice(5)] = true;
      else raw[act] = true;
    }

    if (doubleTapDash) {
      raw.dash = true;
      doubleTapDash = false;
    }

    // Touch / Mouse 6-Limb Pad merge
    if (padState.moveX < -0.25 || padState.leftBtn) raw.left = true;
    if (padState.moveX > 0.25 || padState.rightBtn) raw.right = true;
    if (padState.jump) raw.up = true;
    if (padState.crouch) raw.down = true;
    if (padState.aimZone === 'high') raw.aimUp = true;
    if (padState.aimZone === 'low') raw.aimDown = true;
    if (padState.guard) raw.guard = true;
    if (padState.dash) raw.dash = true;
    if (padState.burst) raw.burst = true;
    for (const id of ATTACK_LIMBS) {
      if (padState.limbs[id]) raw.limbs[id] = true;
    }

    // HTML5 Gamepad API merge (first connected gamepad controls your assigned slot!)
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = [...pads].find((g) => g && g.connected);
    if (gp) {
      if (gp.axes[0] < -0.3) raw.left = true;
      if (gp.axes[0] > 0.3) raw.right = true;
      if (gp.axes[1] < -0.45) raw.up = true;
      if (gp.axes[1] > 0.45) raw.down = true;
      if (gp.buttons[2]?.pressed) raw.limbs.lArm = true;
      if (gp.buttons[3]?.pressed) raw.limbs.rArm = true;
      if (gp.buttons[0]?.pressed) raw.limbs.lLeg = true;
      if (gp.buttons[1]?.pressed) raw.limbs.rLeg = true;
      if (gp.buttons[4]?.pressed) raw.limbs.head = true;
      if (gp.buttons[5]?.pressed) raw.limbs.butt = true;
      if (gp.buttons[6]?.pressed) raw.guard = true;
      if (gp.buttons[7]?.pressed) raw.dash = true;
    }

    return {
      moveX: (raw.right ? 1 : 0) - (raw.left ? 1 : 0),
      jump: raw.up,
      crouch: raw.down,
      aimUp: raw.up || raw.aimUp,
      aimDown: raw.down || raw.aimDown,
      guard: raw.guard,
      dash: raw.dash,
      burst: raw.burst,
      limbs: raw.limbs,
    };
  }

  function stepInputSend() {
    if (state.pausedByVisibility || !state.connected) return;
    if (state.mySlot !== 0 && state.mySlot !== 1) return;
    if (els.loginDialog?.open) return;

    const cur = buildCurrentInput();
    const now = performance.now();
    const changed = !inputsEqual(cur, lastSentInput);
    const activeKeepalive = !isNeutralInput(cur) && now - lastSentInputAt >= 48;

    if (changed || activeKeepalive) {
      sendJson({ type: 'input', state: cur });
      lastSentInput = cur;
      lastSentInputAt = now;
    }
  }

  function updateVisibilityPause() {
    const nextPaused = state.docHidden || state.stageSkipped;
    if (nextPaused === state.pausedByVisibility) return;
    state.pausedByVisibility = nextPaused;

    if (nextPaused) {
      keysDown.clear();
      if (state.mySlot === 0 || state.mySlot === 1) {
        const zero = makeEmptyInput();
        sendJson({ type: 'input', state: zero });
        lastSentInput = zero;
        lastSentInputAt = performance.now();
      }
      state.waitingForKeyframe = true;
      sound.suspend();
    } else {
      if (!state.muted) sound.resume();
      if (!state.connected && !state.connecting && state.wsUrl) {
        connectWebSocket(state.wsUrl).catch(() => {});
      }
    }
  }

  function setupVisibilityAndBackgroundOptimization() {
    document.addEventListener('visibilitychange', () => {
      state.docHidden = document.hidden;
      updateVisibilityPause();
    });

    if (els.streamStage) {
      els.streamStage.addEventListener('contentvisibilityautostatechange', (ev) => {
        state.stageSkipped = Boolean(ev.skipped);
        updateVisibilityPause();
      });

      if (!('contentVisibility' in document.documentElement.style) && typeof IntersectionObserver === 'function') {
        const io = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              state.stageSkipped = !entry.isIntersecting;
              updateVisibilityPause();
            }
          },
          { rootMargin: '200px' }
        );
        io.observe(els.streamStage);
      }
    }
  }

  // ============================================================================
  // Controls & Event Wiring
  // ============================================================================
  function bindKeyboardControls() {
    const isCombatFocusContext = (ev) => {
      if (els.loginDialog?.open) return false;
      if (state.mySlot !== 0 && state.mySlot !== 1) return false;
      const t = ev.target;
      if (t && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return false;
      // Preserve native Enter/Space button activation on topbar/dock/popover controls
      const active = document.activeElement;
      if (
        (ev.code === 'Space' || ev.code === 'Enter') &&
        active &&
        (active.tagName === 'BUTTON' || active.tagName === 'A') &&
        !els.limbPad?.contains(active)
      ) {
        return false;
      }
      return true;
    };

    window.addEventListener(
      'keydown',
      (ev) => {
        if (!isCombatFocusContext(ev)) return;
        if (!KEY_TO_ACTION[ev.code]) return;
        if (ev.code === 'Space' || ev.code.startsWith('Arrow')) {
          ev.preventDefault();
        }
        if (!ev.repeat) {
          const now = performance.now();
          if (ev.code === 'KeyA' || ev.code === 'ArrowLeft') {
            if (now - lastTapLeft < 240) doubleTapDash = true;
            lastTapLeft = now;
          }
          if (ev.code === 'KeyD' || ev.code === 'ArrowRight') {
            if (now - lastTapRight < 240) doubleTapDash = true;
            lastTapRight = now;
          }
        }
        keysDown.add(ev.code);
        stepInputSend();
      },
      { passive: false }
    );

    window.addEventListener('keyup', (ev) => {
      if (keysDown.delete(ev.code)) {
        stepInputSend();
      }
    });

    window.addEventListener('blur', () => {
      keysDown.clear();
      stepInputSend();
    });

    els.canvas?.addEventListener('pointerdown', () => {
      sound.unlock();
      els.canvas.focus({ preventScroll: true });
    });
  }

  function bindTouchAndUiControls() {
    // Unlock audio on any first interaction
    const unlockOnce = () => {
      sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    // Popover anchor positioning fallback when CSS `position-area` is unsupported
    if (typeof CSS !== 'undefined' && !CSS.supports('position-area: bottom') && els.popoverStage) {
      els.popoverStage.addEventListener('beforetoggle', (ev) => {
        if (ev.newState !== 'open') return;
        const rect = els.btnStage?.getBoundingClientRect();
        if (!rect) return;
        els.popoverStage.style.position = 'fixed';
        els.popoverStage.style.top = `${Math.min(window.innerHeight - 240, rect.bottom + 8)}px`;
        els.popoverStage.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
      });
    }

    // Topbar buttons
    els.btnEff?.addEventListener('click', () => {
      sound.playUiEarcon('confirm');
      const nextEff = !state.efficiencyMode;
      const preset = nextEff ? 'efficient' : 'cloudUltra';
      sendCommand('setQuality', { quality: preset, preset });
    });

    els.btnMute?.addEventListener('click', () => {
      state.muted = !state.muted;
      sound.setMuted(state.muted);
      els.btnMute.setAttribute('aria-pressed', String(state.muted));
      const sp = els.btnMute.querySelector('span');
      if (sp) sp.textContent = state.muted ? 'Muted' : 'Sound On';
    });

    els.btnFullscreen?.addEventListener('click', async () => {
      sound.playUiEarcon('select');
      const setPressed = (on) => {
        els.btnFullscreen.setAttribute('aria-pressed', String(on));
        const sp = els.btnFullscreen.querySelector('span');
        if (sp) sp.textContent = on ? 'Exit Full' : 'Fullscreen';
      };
      if (document.body.classList.contains('is-immersive-stream')) {
        document.body.classList.remove('is-immersive-stream');
        setPressed(false);
        return;
      }
      const fsFn = els.streamStage?.requestFullscreen || els.streamStage?.webkitRequestFullscreen;
      if (typeof fsFn === 'function' && document.fullscreenEnabled !== false) {
        try {
          if (!document.fullscreenElement) {
            await fsFn.call(els.streamStage);
            setPressed(true);
          } else {
            await document.exitFullscreen();
            setPressed(false);
          }
          return;
        } catch {}
      }
      // iOS Safari fallback: edge-to-edge immersive stream layout with floating 6-limb pad
      const next = document.body.classList.toggle('is-immersive-stream');
      setPressed(next);
    });
    document.addEventListener('fullscreenchange', () => {
      const isFs = document.fullscreenElement === els.streamStage || document.body.classList.contains('is-immersive-stream');
      els.btnFullscreen?.setAttribute('aria-pressed', String(isFs));
    });
    window.addEventListener('keydown', (ev) => {
      if (ev.code === 'Escape' && document.body.classList.contains('is-immersive-stream')) {
        document.body.classList.remove('is-immersive-stream');
        els.btnFullscreen?.setAttribute('aria-pressed', 'false');
        const sp = els.btnFullscreen?.querySelector('span');
        if (sp) sp.textContent = 'Fullscreen';
      }
    });

    els.btnLobbySwitch?.addEventListener('click', () => {
      sound.playUiEarcon('open');
      if (state.myName && els.playerNameInput && !els.playerNameInput.value) {
        els.playerNameInput.value = state.myName;
      }
      if (state.mySlot !== null) {
        const curRadio = document.querySelector(`input[name="role"][value="${state.mySlot}"]`);
        if (curRadio) curRadio.checked = true;
      }
      if (els.loginDialog && !els.loginDialog.open) {
        els.loginDialog.showModal();
      }
    });

    els.btnCloseLogin?.addEventListener('click', () => {
      sound.playUiEarcon('close');
      if (!state.joined && state.connected) {
        sendJson({ type: 'join', name: els.playerNameInput?.value.trim() || 'Spectator', preferredSlot: -1 });
      } else {
        els.loginDialog?.close('dismiss');
      }
    });

    els.loginDialog?.addEventListener('close', () => {
      els.loginDialog.returnValue = '';
    });

    document.querySelectorAll('input[name="role"]').forEach((r) => {
      r.addEventListener('change', () => {
        state.roleManuallyPicked = true;
      });
    });

    // Quick Match Dock buttons
    document.querySelectorAll('[data-cloud-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('confirm');
        const mode = btn.dataset.cloudMode;
        const hs = state.hostState || {};
        sendCommand('startMatch', {
          mode,
          p1Archetype: hs.p1Archetype || 'kaze',
          p2Archetype: hs.p2Archetype || 'kuro',
          stageId: hs.stageId || 'shrine',
          weave: hs.weave || 'silk',
        });
        els.canvas?.focus({ preventScroll: true });
      });
    });

    document.querySelectorAll('[data-cloud-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('confirm');
        sendCommand(btn.dataset.cloudCmd);
        els.canvas?.focus({ preventScroll: true });
      });
    });

    document.querySelectorAll('[data-cloud-p1]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('select');
        const id = btn.dataset.cloudP1;
        sendCommand('selectP1', { archetypeId: id, archetype: id, p1Archetype: id });
      });
    });

    document.querySelectorAll('[data-cloud-p2]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('select');
        const id = btn.dataset.cloudP2;
        sendCommand('selectP2', { archetypeId: id, archetype: id, p2Archetype: id });
      });
    });

    document.querySelectorAll('[data-cloud-weave]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('select');
        const w = btn.dataset.cloudWeave;
        sendCommand('setWeave', { weave: w, weaveId: w });
      });
    });

    document.querySelectorAll('[data-cloud-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('select');
        const stageId = btn.dataset.cloudStage;
        sound.setStage(stageId);
        sendCommand('selectStage', { stageId, stage: stageId });
        els.popoverStage?.hidePopover?.();
      });
    });

    document.querySelectorAll('[data-cloud-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sound.playUiEarcon('confirm');
        const q = btn.dataset.cloudQuality;
        sendCommand('setQuality', { quality: q, preset: q });
      });
    });

    // Personal 6-Limb Pad: Aim buttons
    document.querySelectorAll('[data-cloud-aim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        padState.aimZone = btn.dataset.cloudAim;
        document.querySelectorAll('[data-cloud-aim]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.cloudAim === padState.aimZone));
        });
        sound.playUiEarcon('select');
        stepInputSend();
      });
    });

    // Personal 6-Limb Pad: Limb hold-to-morph buttons
    for (const limbId of ATTACK_LIMBS) {
      const btn = document.getElementById(`cloud-btn-${limbId}`);
      if (!btn) continue;
      const onDown = (ev) => {
        ev.preventDefault();
        sound.unlock();
        btn.setPointerCapture?.(ev.pointerId);
        padState.limbs[limbId] = true;
        stepInputSend();
      };
      const onUp = () => {
        if (!padState.limbs[limbId]) return;
        padState.limbs[limbId] = false;
        stepInputSend();
      };
      btn.addEventListener('pointerdown', onDown);
      btn.addEventListener('pointerup', onUp);
      btn.addEventListener('pointercancel', onUp);
      btn.addEventListener('lostpointercapture', onUp);
    }

    // Personal 6-Limb Pad: Move & Utility Hold buttons
    const bindHold = (el, onDown, onUp) => {
      if (!el) return;
      el.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        sound.unlock();
        el.setPointerCapture?.(ev.pointerId);
        el.setAttribute('data-active', 'true');
        onDown();
        stepInputSend();
      });
      const release = () => {
        el.removeAttribute('data-active');
        onUp();
        stepInputSend();
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
    };

    bindHold($('pad-left'), () => { padState.leftBtn = true; }, () => { padState.leftBtn = false; });
    bindHold($('pad-right'), () => { padState.rightBtn = true; }, () => { padState.rightBtn = false; });
    bindHold($('pad-jump'), () => { padState.jump = true; }, () => { padState.jump = false; });
    bindHold($('pad-crouch'), () => { padState.crouch = true; }, () => { padState.crouch = false; });

    bindHold(els.btnGuard, () => { padState.guard = true; }, () => { padState.guard = false; });
    bindHold(els.btnDash, () => { padState.dash = true; }, () => { padState.dash = false; });
    bindHold(
      els.btnAbsorb,
      () => {
        padState.crouch = true;
        padState.guard = true;
      },
      () => {
        padState.crouch = false;
        padState.guard = false;
      }
    );
    bindHold(els.btnBurst, () => { padState.burst = true; }, () => { padState.burst = false; });

    // Draggable Clay Joystick
    if (els.stick) {
      let stickPid = null;
      const updateStick = (clientX, clientY) => {
        const r = els.stick.getBoundingClientRect();
        const cx = r.left + r.width * 0.5;
        const cy = r.top + r.height * 0.5;
        const maxR = Math.max(1, r.width * 0.38);
        let dx = (clientX - cx) / maxR;
        let dy = (clientY - cy) / maxR;
        const mag = Math.hypot(dx, dy);
        if (mag > 1) {
          dx /= mag;
          dy /= mag;
        }
        padState.moveX = Math.abs(dx) > 0.2 ? dx : 0;
        padState.jump = dy < -0.52;
        padState.crouch = dy > 0.52;
        if (els.stickKnob) {
          const travel = Math.max(18, r.width * 0.25);
          els.stickKnob.style.transform = `translate(${dx * travel}px, ${dy * travel}px)`;
        }
        stepInputSend();
      };
      els.stick.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        sound.unlock();
        stickPid = ev.pointerId;
        els.stick.setPointerCapture?.(ev.pointerId);
        updateStick(ev.clientX, ev.clientY);
      });
      els.stick.addEventListener('pointermove', (ev) => {
        if (ev.pointerId === stickPid) updateStick(ev.clientX, ev.clientY);
      });
      const resetStick = (ev) => {
        if (ev.pointerId !== stickPid) return;
        stickPid = null;
        padState.moveX = 0;
        padState.jump = false;
        padState.crouch = false;
        if (els.stickKnob) els.stickKnob.style.transform = 'translate(0px, 0px)';
        stepInputSend();
      };
      els.stick.addEventListener('pointerup', resetStick);
      els.stick.addEventListener('pointercancel', resetStick);
    }

    const studioDetails = $('cloud-studio-details');
    if (studioDetails && (window.innerWidth <= 600 || window.innerHeight <= 520)) {
      studioDetails.open = false;
    }
  }

  // ============================================================================
  // Login & Server Discovery
  // ============================================================================
  async function performJoin({ name, role, serverUrl }) {
    sound.unlock();
    if (!serverUrl) {
      await serverDetectPromise;
    }
    const cleanName = String(name || '').trim().slice(0, 18);
    if (!cleanName) throw new Error('Fighter nickname is required.');

    const preferredSlot = role === 0 || role === 1 || role === -1 ? role : Number(role);
    const targetUrl = serverUrl ? normalizeHttpUrl(serverUrl) : state.serverUrl;
    const targetWsUrl = state.isSameOriginServer && !serverUrl ? toStreamWsUrl('') : toStreamWsUrl(targetUrl);

    try {
      localStorage.setItem('kuro_cloud_player_name', cleanName);
      if (targetUrl) localStorage.setItem('kuro_cloud_server_url', targetUrl);
    } catch {}

    state.myName = cleanName;
    if (els.btnJoin) els.btnJoin.disabled = true;
    if (els.loginStatus) els.loginStatus.textContent = 'Connecting to Cloud GPU arena…';

    if (!state.connected || state.wsUrl !== targetWsUrl) {
      await connectWebSocket(targetWsUrl);
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (pendingJoinResolver) {
          pendingJoinResolver = null;
          if (els.btnJoin) els.btnJoin.disabled = false;
          reject(new Error('Join timed out waiting for server confirmation.'));
        }
      }, 6000);

      pendingJoinResolver = {
        resolve: (val) => {
          clearTimeout(timeout);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        },
      };

      const ok = sendJson({
        type: 'join',
        name: cleanName,
        preferredSlot: Number.isFinite(preferredSlot) ? preferredSlot : 'auto',
      });
      if (!ok) {
        clearTimeout(timeout);
        pendingJoinResolver = null;
        if (els.btnJoin) els.btnJoin.disabled = false;
        reject(new Error('WebSocket is not open.'));
      }
    });
  }

  function bindLoginForm() {
    els.loginForm?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      sound.unlock();
      await serverDetectPromise;

      const nameVal = els.playerNameInput?.value.trim() || '';
      if (!nameVal) {
        els.playerNameInput?.setCustomValidity('Please enter a fighter nickname (1–18 characters).');
      } else {
        els.playerNameInput?.setCustomValidity('');
      }

      if (els.serverUrlGroup && !els.serverUrlGroup.hidden && els.serverUrlInput) {
        els.serverUrlInput.required = true;
        if (els.serverUrlInput.value.trim()) {
          els.serverUrlInput.value = normalizeHttpUrl(els.serverUrlInput.value);
        }
      } else if (els.serverUrlInput) {
        els.serverUrlInput.required = false;
      }

      if (!els.loginForm.checkValidity()) {
        const firstInvalid = els.loginForm.querySelector(':invalid');
        if (firstInvalid) {
          syncInputAria(firstInvalid, false);
          firstInvalid.focus();
        }
        if (els.loginStatus) els.loginStatus.textContent = 'Please fix the highlighted fields above.';
        return;
      }

      const checkedRole = els.loginForm.querySelector('input[name="role"]:checked');
      const roleVal = checkedRole ? Number(checkedRole.value) : 0;
      const serverVal = els.serverUrlGroup?.hidden ? '' : els.serverUrlInput?.value.trim() || '';

      try {
        await performJoin({ name: nameVal, role: roleVal, serverUrl: serverVal });
      } catch (err) {
        if (els.loginStatus) els.loginStatus.textContent = err?.message || 'Unable to connect to Cloud GPU server.';
        if (els.btnJoin) els.btnJoin.disabled = false;
      }
    });
  }

  async function detectStreamingServer() {
    const params = new URLSearchParams(window.location.search);
    const paramServer = params.get('server') || params.get('serverUrl') || '';

    try {
      const savedName = localStorage.getItem('kuro_cloud_player_name');
      if (savedName && els.playerNameInput && !els.playerNameInput.value) {
        els.playerNameInput.value = savedName;
      }
      const savedUrl = localStorage.getItem('kuro_cloud_server_url');
      if (savedUrl && els.serverUrlInput && !els.serverUrlInput.value) {
        els.serverUrlInput.value = savedUrl;
      }
    } catch {}

    if (paramServer) {
      const norm = normalizeHttpUrl(paramServer);
      state.serverUrl = norm;
      if (els.serverUrlInput) els.serverUrlInput.value = norm;
      if (els.serverUrlGroup) els.serverUrlGroup.hidden = true;
      if (els.serverUrlInput) els.serverUrlInput.required = false;
      connectWebSocket(toStreamWsUrl(norm)).catch(() => {});
      return;
    }

    if (window.location.protocol.startsWith('http')) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1800);
        const res = await fetch('/api/status', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) {
          const info = await res.json();
          if (info && ('encoder' in info || 'gpuName' in info || 'bootStage' in info || 'mode' in info || 'streamClients' in info)) {
            state.isSameOriginServer = true;
            if (info.gpuName) state.gpuName = info.gpuName;
            if (info.encoder) state.encoder = info.encoder;
            if (info.hostState) syncHostState(info.hostState);
            if (info.roster) updateRosterUI(info.roster);
            if (els.serverUrlGroup) els.serverUrlGroup.hidden = true;
            if (els.serverUrlInput) els.serverUrlInput.required = false;
            updateTelemetryDisplay();
            connectWebSocket(toStreamWsUrl('')).catch(() => {});
            return;
          }
        }
      } catch {}
    }

    // Remote / static-hosted fallback: prompt user for Cloud GPU Server URL
    state.isSameOriginServer = false;
    if (els.serverUrlGroup) els.serverUrlGroup.hidden = false;
    if (els.serverUrlInput) els.serverUrlInput.required = true;
    if (els.loginStatus) els.loginStatus.textContent = 'Enter your GPU.ai streaming server URL to connect.';
    if (els.overlayTitle) els.overlayTitle.textContent = 'Enter GPU.ai Server URL in Lobby';
  }

  // ============================================================================
  // Boot & Public QA API
  // ============================================================================
  setupFormValidation();
  bindKeyboardControls();
  bindTouchAndUiControls();
  bindLoginForm();
  setupVisibilityAndBackgroundOptimization();

  setInterval(stepInputSend, 16);

  // Open Friend Login modal on arrival
  if (els.loginDialog && !els.loginDialog.open) {
    els.loginDialog.showModal();
  }

  serverDetectPromise = detectStreamingServer();

  const api = {
    getStats() {
      return {
        connected: state.connected,
        connecting: state.connecting,
        isSameOriginServer: state.isSameOriginServer,
        wsUrl: state.wsUrl,
        slot: state.mySlot,
        name: state.myName,
        decoderMode: state.decoderMode,
        codec: state.codec,
        encoder: state.encoder,
        gpuName: state.gpuName,
        width: state.width,
        height: state.height,
        serverFps: state.serverFps,
        clientFps: state.clientFps,
        pingMs: state.pingMs != null ? Math.round(state.pingMs) : null,
        framesReceived: state.framesReceived,
        framesDecoded: state.framesDecoded,
        framesDropped: state.framesDropped,
        bytesReceived: state.bytesReceived,
        firstFrameRendered: state.firstFrameRendered,
        h264Errors: state.h264Errors,
        muted: state.muted,
        efficiencyMode: state.efficiencyMode,
        pausedByVisibility: state.pausedByVisibility,
        roster: [...state.roster],
        hostState: state.hostState,
        audioState: sound.getState(),
        stageLabels: STAGE_LABELS,
      };
    },
    async join({ name = 'ClayPlayer', role = 0, serverUrl = '' } = {}) {
      if (els.playerNameInput) els.playerNameInput.value = name;
      const roleRadio = document.querySelector(`input[name="role"][value="${role}"]`);
      if (roleRadio) roleRadio.checked = true;
      if (serverUrl && els.serverUrlInput) els.serverUrlInput.value = serverUrl;
      return performJoin({ name, role, serverUrl });
    },
    sendCommand(action, payload = {}) {
      return sendCommand(action, payload);
    },
    switchSlot(slot) {
      if (!state.connected) {
        return Promise.reject(new Error('WebSocket is not open.'));
      }
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          if (pendingSlotResolver) {
            pendingSlotResolver = null;
            reject(new Error('Slot switch timed out.'));
          }
        }, 5000);
        pendingSlotResolver = {
          resolve: (val) => {
            clearTimeout(timeout);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timeout);
            reject(err);
          },
        };
        if (!sendJson({ type: 'switch_slot', slot })) {
          clearTimeout(timeout);
          pendingSlotResolver = null;
          reject(new Error('Failed to send switch_slot.'));
        }
      });
    },
  };

  window.__CLOUD_CLIENT__ = api;
  return api;
}

createCloudClient();
