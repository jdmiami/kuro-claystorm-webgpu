/**
 * KURO: CLAYSTORM — Zero-Graphics Intro & Cloud GPU / Browser GPU Launcher
 * Strictly avoids loading WebGPU modules, compiling WGSL shaders, or allocating
 * GPU buffers until the player chooses Browser GPU or passes an explicit launch flag.
 */

const VALID_MODES = new Set(['arcade', 'versus', 'training']);

let bootStarted = false;
let selectedHours = 2;
let currentOperationId = null;
let currentInstanceId = null;
let autoRedirectOnReady = false;
let autoRedirectTriggered = false;
let pollTimer = null;
let manualApiKey = '';

let cloudState = {
  configured: null,
  hasServerKey: true,
  status: 'checking',
  gpuType: null,
  region: null,
  pricePerHour: null,
  containerReady: false,
  appUrl: '',
  requiresBasicAuth: false,
  logTail: '',
};

function $(id) {
  return document.getElementById(id);
}

function getManualKey() {
  const input = $('input-gpuai-key');
  const val = input ? input.value.trim() : '';
  if (val) manualApiKey = val;
  return manualApiKey;
}

function getCloudClientTargetUrl(appUrl) {
  const clean = String(appUrl || '').replace(/\/+$/, '');
  return clean ? `${clean}/cloud.html` : '';
}

function setCloudUiState(patch) {
  cloudState = { ...cloudState, ...patch };
  const badge = $('intro-cloud-status-badge');
  const text = $('intro-cloud-status-text');
  const powerBtn = $('btn-intro-cloud-power');
  const enterLink = $('btn-intro-cloud-enter');
  const stopBtn = $('btn-intro-cloud-stop');
  const keyWrap = $('intro-gpuai-key-wrap');
  const logEl = $('intro-cloud-log');
  const credsEl = $('intro-cloud-creds');

  if (badge) {
    badge.dataset.state = cloudState.status;
    if (cloudState.containerReady) {
      badge.textContent = `ONLINE · ${(cloudState.gpuType || 'GPU').toUpperCase()} · \$${Number(cloudState.pricePerHour || 0).toFixed(2)}/hr`;
    } else if (cloudState.status === 'starting' || cloudState.status === 'booting') {
      badge.textContent = `STARTING · ${cloudState.stageLabel || 'Provisioning GPU'}`;
    } else if (cloudState.status === 'idle') {
      badge.textContent = 'IDLE · $0.00/hr';
    } else if (cloudState.status === 'unconfigured') {
      badge.textContent = 'KEY NEEDED · $0.00/hr';
    } else if (cloudState.status === 'offline') {
      badge.textContent = 'LOCAL MODE READY';
    } else if (cloudState.status === 'error') {
      badge.textContent = 'CLOUD GPU ERROR';
    } else {
      badge.textContent = 'Checking Cloud GPU…';
    }
  }

  if (text && typeof patch.message === 'string') {
    text.textContent = patch.message;
  }

  if (keyWrap) {
    keyWrap.hidden = cloudState.hasServerKey !== false;
  }

  const targetUrl = getCloudClientTargetUrl(cloudState.appUrl);
  if (enterLink) {
    if (cloudState.containerReady && targetUrl) {
      enterLink.href = targetUrl;
      enterLink.hidden = false;
    } else {
      enterLink.hidden = true;
    }
  }

  if (credsEl) {
    if (cloudState.containerReady && cloudState.requiresBasicAuth && (cloudState.appUser || cloudState.appPassword)) {
      credsEl.hidden = false;
      credsEl.textContent = `Container Auth — User: ${cloudState.appUser || 'gpu'} · Pass: ${cloudState.appPassword || ''}`;
    } else {
      credsEl.hidden = true;
    }
  }

  if (stopBtn) {
    stopBtn.hidden = !currentInstanceId;
  }

  if (logEl) {
    if (cloudState.logTail) {
      logEl.hidden = false;
      logEl.textContent = cloudState.logTail;
    } else {
      logEl.hidden = true;
    }
  }

  if (powerBtn) {
    if (cloudState.containerReady && targetUrl) {
      powerBtn.disabled = false;
      powerBtn.querySelector('.btn-kicker').textContent = 'CLOUD GPU LIVE · ZERO LOCAL LOAD';
      powerBtn.querySelector('.btn-main').textContent = '🚀 Open Cloud GPU Arena';
    } else if (cloudState.status === 'starting' || cloudState.status === 'booting') {
      powerBtn.disabled = true;
      powerBtn.querySelector('.btn-kicker').textContent = 'BOOTING REMOTE RTX INSTANCE';
      powerBtn.querySelector('.btn-main').textContent = '⏳ Starting Cloud GPU…';
    } else {
      powerBtn.disabled = false;
      powerBtn.querySelector('.btn-kicker').textContent = 'RTX A4000 / L4 · ULTRA CLAY + 60FPS STREAM';
      powerBtn.querySelector('.btn-main').textContent = '☁️ Turn On Cloud GPU & Play';
    }
  }
}

function schedulePoll(ms = 2600) {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(() => {
    pollTimer = null;
    refreshCloudStatus();
  }, ms);
}

async function refreshCloudStatus() {
  if (bootStarted || window.location.protocol === 'file:' || window.__KURO_BUNDLE_REQUIRE__) {
    if (window.location.protocol === 'file:' || window.__KURO_BUNDLE_REQUIRE__) {
      setCloudUiState({
        status: 'offline',
        configured: false,
        hasServerKey: true,
        message: 'Standalone offline bundle loaded with zero graphics active. Pick a Browser GPU engine below to launch immediately.',
      });
    }
    return;
  }

  try {
    const query = new URLSearchParams({ action: 'status' });
    if (currentOperationId) query.set('operationId', currentOperationId);
    if (currentInstanceId) query.set('instanceId', currentInstanceId);
    const key = getManualKey();
    const res = await fetch(`/api/gpuai?${query.toString()}`, {
      headers: key ? { 'X-GPUAI-Key': key } : {},
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      setCloudUiState({
        status: 'offline',
        configured: false,
        hasServerKey: true,
        message: 'Static preview detected — choose a Browser GPU mode below, or deploy on Vercel / Node host for 1-click Cloud GPU.',
      });
      return;
    }

    const data = await res.json();
    if (!res.ok || !data.ok) {
      setCloudUiState({
        status: res.status === 401 ? 'unconfigured' : 'error',
        hasServerKey: data.hasServerKey !== false,
        message: data.error || 'Could not query Cloud GPU status.',
      });
      return;
    }

    if (!data.configured) {
      currentInstanceId = null;
      setCloudUiState({
        status: 'unconfigured',
        configured: false,
        hasServerKey: false,
        containerReady: false,
        appUrl: '',
        logTail: '',
        message: 'Enter your GPU.ai key below to enable 1-click Cloud GPU hosting, or launch directly on your Browser GPU.',
      });
      return;
    }

    const active = data.activeInstance;
    const op = data.operation;
    if (!active) {
      currentInstanceId = null;
      if (op && (op.state === 'pending' || op.state === 'running')) {
        setCloudUiState({
          status: 'starting',
          configured: true,
          hasServerKey: data.hasServerKey !== false,
          stageLabel: 'Provisioning VM',
          containerReady: false,
          appUrl: '',
          message: 'Provisioning your Cloud GPU container on GPU.ai… checking again shortly.',
        });
        schedulePoll(2400);
        return;
      }

      if (op?.state === 'failed') {
        currentOperationId = null;
        setCloudUiState({
          status: 'error',
          configured: true,
          hasServerKey: data.hasServerKey !== false,
          containerReady: false,
          appUrl: '',
          message: op.error || 'Cloud GPU launch failed. Click Turn On Cloud GPU to retry.',
        });
        return;
      }

      setCloudUiState({
        status: 'idle',
        configured: true,
        hasServerKey: data.hasServerKey !== false,
        containerReady: false,
        appUrl: '',
        logTail: '',
        message: 'No Cloud GPU is running right now ($0/hr). Click Turn On Cloud GPU to boot an RTX host, or run locally below.',
      });
      return;
    }

    currentInstanceId = active.id;
    const stageText = active.containerStage || active.bootPhase || active.status || 'booting';
    if (active.containerReady && active.appUrl) {
      currentOperationId = null;
      setCloudUiState({
        status: 'ready',
        configured: true,
        hasServerKey: data.hasServerKey !== false,
        gpuType: active.gpuType,
        region: active.region,
        pricePerHour: active.pricePerHour,
        containerReady: true,
        appUrl: active.appUrl,
        requiresBasicAuth: Boolean(active.requiresBasicAuth),
        appUser: active.appUser || '',
        appPassword: active.appPassword || '',
        logTail: active.logTail || '',
        message: `Cloud GPU ${(active.gpuType || '').toUpperCase()} (${active.region || 'cloud'}) is live and streaming Ready!`,
      });
      if (autoRedirectOnReady && !autoRedirectTriggered) {
        autoRedirectTriggered = true;
        const target = getCloudClientTargetUrl(active.appUrl);
        if (target && !active.requiresBasicAuth) {
          window.location.assign(target);
        }
      }
      return;
    }

    setCloudUiState({
      status: 'booting',
      configured: true,
      hasServerKey: data.hasServerKey !== false,
      gpuType: active.gpuType,
      region: active.region,
      pricePerHour: active.pricePerHour,
      stageLabel: stageText,
      containerReady: false,
      appUrl: active.appUrl || '',
      logTail: active.logTail || '',
      message: `Cloud GPU ${(active.gpuType || '').toUpperCase()} is ${stageText} — loading WebGPU host stream…`,
    });
    schedulePoll(2600);
  } catch {
    setCloudUiState({
      status: 'offline',
      message: 'Cloud GPU control API unavailable here. You can still launch immediately with your Browser GPU.',
    });
  }
}

async function handleTurnOnCloudGpu() {
  if (cloudState.containerReady && cloudState.appUrl) {
    const target = getCloudClientTargetUrl(cloudState.appUrl);
    if (target) window.location.assign(target);
    return;
  }

  autoRedirectOnReady = true;
  autoRedirectTriggered = false;
  setCloudUiState({
    status: 'starting',
    stageLabel: 'Requesting GPU',
    message: `Provisioning a 1x RTX GPU container (${selectedHours}h auto-stop, max $0.65/hr)…`,
  });

  try {
    const key = getManualKey();
    const res = await fetch('/api/gpuai', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { 'X-GPUAI-Key': key } : {}),
      },
      body: JSON.stringify({
        action: 'start',
        gpu: 'rtx_a4000',
        hours: selectedHours,
        maxPrice: 0.65,
        ...(key ? { apiKey: key } : {}),
      }),
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      autoRedirectOnReady = false;
      setCloudUiState({
        status: 'offline',
        message: 'Cloud GPU API is not attached on this static server. Deploy on Vercel or start deploy/gpu-ai/server.mjs.',
      });
      return;
    }

    const data = await res.json();
    if (!res.ok || !data.ok) {
      autoRedirectOnReady = false;
      setCloudUiState({
        status: res.status === 401 ? 'unconfigured' : 'error',
        hasServerKey: data.hasServerKey !== false,
        message: data.error || 'Could not power on Cloud GPU.',
      });
      if (res.status === 401) {
        $('input-gpuai-key')?.focus();
      }
      return;
    }

    if (data.operationId) currentOperationId = data.operationId;
    if (data.instanceId) currentInstanceId = data.instanceId;
    setCloudUiState({
      status: 'booting',
      gpuType: data.gpuType,
      region: data.region,
      pricePerHour: data.pricePerHour,
      stageLabel: data.reused ? 'Reconnecting' : 'Container Booting',
      message: `${data.reused ? 'Reconnected to' : 'Launching'} ${(data.gpuType || 'GPU').toUpperCase()} (\$${Number(data.pricePerHour || 0).toFixed(2)}/hr). Starting Claystorm host…`,
    });
    refreshCloudStatus();
  } catch {
    autoRedirectOnReady = false;
    setCloudUiState({
      status: 'error',
      message: 'Network error contacting /api/gpuai while turning on Cloud GPU.',
    });
  }
}

async function handleTurnOffCloudGpu() {
  const targetId = currentInstanceId;
  autoRedirectOnReady = false;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  const stopBtn = $('btn-intro-cloud-stop');
  if (stopBtn) stopBtn.disabled = true;
  setCloudUiState({ message: 'Shutting down Cloud GPU instance to stop billing…' });

  try {
    const key = getManualKey();
    const res = await fetch('/api/gpuai', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { 'X-GPUAI-Key': key } : {}),
      },
      body: JSON.stringify({
        action: 'stop',
        ...(targetId ? { instanceId: targetId } : {}),
        ...(key ? { apiKey: key } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      currentInstanceId = null;
      currentOperationId = null;
      setCloudUiState({
        status: 'idle',
        gpuType: null,
        region: null,
        pricePerHour: null,
        containerReady: false,
        appUrl: '',
        logTail: '',
        message: 'Cloud GPU terminated cleanly ($0.00/hr active spend).',
      });
    } else {
      setCloudUiState({
        status: 'error',
        message: data.error || 'Could not stop Cloud GPU automatically.',
      });
    }
  } catch {
    setCloudUiState({
      status: 'error',
      message: 'Failed to reach /api/gpuai when turning off Cloud GPU.',
    });
  } finally {
    if (stopBtn) stopBtn.disabled = false;
  }
}

async function loadAndBootWebGpu(launchOpts = {}) {
  if (bootStarted) return;
  bootStarted = true;

  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  const gate = $('intro-gate');
  if (gate) gate.hidden = true;
  document.body.dataset.screen = 'title';

  try {
    const mod = window.__KURO_BUNDLE_REQUIRE__
      ? window.__KURO_BUNDLE_REQUIRE__('src/gameBoot.js')
      : await import('./gameBoot.js');
    await mod.bootWebGpuGame(launchOpts);
  } catch (err) {
    bootStarted = false;
    if (gate) gate.hidden = false;
    document.body.dataset.screen = 'intro';
    setCloudUiState({
      status: 'error',
      message: `Failed to start WebGPU engine: ${err?.message || String(err)}`,
    });
  }
}

function bindIntroEvents() {
  const hoursBtns = document.querySelectorAll('.intro-hours-pill[data-hours]');
  hoursBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedHours = Number(btn.dataset.hours) === 1 ? 1 : 2;
      hoursBtns.forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
    });
  });

  $('btn-intro-cloud-power')?.addEventListener('click', () => {
    handleTurnOnCloudGpu();
  });

  $('btn-intro-cloud-stop')?.addEventListener('click', () => {
    handleTurnOffCloudGpu();
  });

  $('btn-intro-efficiency')?.addEventListener('click', () => {
    loadAndBootWebGpu({ efficiencyMode: true });
  });

  $('btn-intro-local')?.addEventListener('click', () => {
    loadAndBootWebGpu({ efficiencyMode: false });
  });
}

function initIntroGate() {
  const urlParams = new URLSearchParams(window.location.search);
  const cloudHost = urlParams.get('cloudHost') === '1';
  const directLocal = urlParams.get('local') === '1';
  const autostart = urlParams.get('autostart') === '1';
  const rawMode = urlParams.get('mode');
  const mode = VALID_MODES.has(rawMode) ? rawMode : undefined;

  window.__INTRO_GATE__ = {
    getState: () => ({
      screen: document.body.dataset.screen,
      bootStarted,
      selectedHours,
      currentInstanceId,
      cloudState: { ...cloudState },
    }),
    startLocal: (eff = false, m) =>
      loadAndBootWebGpu({
        efficiencyMode: Boolean(eff),
        ...(VALID_MODES.has(m) ? { mode: m } : {}),
      }),
    refreshCloudStatus,
  };

  if (cloudHost || directLocal || autostart) {
    const effOverride = urlParams.has('efficiency')
      ? urlParams.get('efficiency') === '1'
      : undefined;
    loadAndBootWebGpu({
      ...(typeof effOverride === 'boolean' ? { efficiencyMode: effOverride } : {}),
      ...(mode ? { mode } : {}),
    });
    return;
  }

  document.body.dataset.screen = 'intro';
  const gate = $('intro-gate');
  if (gate) gate.hidden = false;

  bindIntroEvents();
  refreshCloudStatus();
}

initIntroGate();
