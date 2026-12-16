// KURO: CLAYSTORM — Server-Side GPU.ai Provisioner & Telemetry Proxy
// Powers 1-click Cloud GPU start/stop/status from Vercel (/api/gpuai) and local Node server.
// NEVER logs, echoes, or exposes GPUAI_API_KEY in responses.

const API_BASE = (process.env.GPUAI_API_BASE || 'https://api.gpu.ai/v1').replace(/\/+$/, '');
const DEFAULT_CUSTOM_IMAGE = 'ghcr.io/jdmiami/kuro-claystorm-gpu:latest';
const DEFAULT_REPO_URL = 'https://github.com/jdmiami/kuro-claystorm-webgpu.git';
const BOOTSTRAP_CMD = `rm -rf /app && git clone --depth 1 ${DEFAULT_REPO_URL} /app && exec bash /app/deploy/gpu-ai/bootstrap-and-run.sh`;
const US_PREF_REGIONS = new Set(['us-east', 'us-central', 'us-west']);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-GPUAI-Key',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) break;
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

async function apiFetch(apiKey, path, opts = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`GPU.ai API HTTP ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

function isUsPrefRegion(region) {
  return US_PREF_REGIONS.has(region) || String(region).startsWith('us-');
}

function selectOfferingFromRows(rows, gpuOrder, maxPrice) {
  for (const gpu of gpuOrder) {
    let filtered = (rows || []).filter(
      (o) =>
        o.gpu_type === gpu &&
        o.gpu_count === 1 &&
        o.tier === 'on_demand' &&
        o.available > 0 &&
        o.deployment_type === 'container'
    );
    if (maxPrice !== null) {
      filtered = filtered.filter((o) => o.price_per_hour <= maxPrice + 1e-9);
    }
    if (filtered.length === 0) continue;

    filtered.sort((a, b) => {
      if (a.price_per_hour !== b.price_per_hour) return a.price_per_hour - b.price_per_hour;
      if (Boolean(a.instant_boot) !== Boolean(b.instant_boot)) return a.instant_boot ? -1 : 1;
      if (isUsPrefRegion(a.region) !== isUsPrefRegion(b.region)) return isUsPrefRegion(a.region) ? -1 : 1;
      return (b.available || 0) - (a.available || 0);
    });
    const cheapest = filtered[0];
    const usBest = filtered.find((o) => isUsPrefRegion(o.region));
    if (usBest && usBest.price_per_hour - cheapest.price_per_hour <= 0.02 + 1e-9) {
      return usBest;
    }
    return cheapest;
  }
  return null;
}

async function checkGhcrPublic(imageRef) {
  const m = imageRef.match(/^ghcr\.io\/([^:@]+)(?::([^@]+))?(?:@(.+))?$/);
  if (!m) return { isGhcr: false, ok: true };
  const repo = m[1];
  const ref = m[3] || m[2] || 'latest';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    const tokRes = await fetch(`https://ghcr.io/token?scope=repository:${encodeURIComponent(repo)}:pull`, {
      signal: ctrl.signal,
    });
    if (!tokRes.ok) {
      clearTimeout(t);
      return { isGhcr: true, ok: false };
    }
    const tokJson = await tokRes.json();
    if (!tokJson?.token) {
      clearTimeout(t);
      return { isGhcr: true, ok: false };
    }
    const headRes = await fetch(`https://ghcr.io/v2/${repo}/manifests/${encodeURIComponent(ref)}`, {
      method: 'HEAD',
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${tokJson.token}`,
        Accept: [
          'application/vnd.oci.image.index.v1+json',
          'application/vnd.oci.image.manifest.v1+json',
          'application/vnd.docker.distribution.manifest.list.v2+json',
          'application/vnd.docker.distribution.manifest.v2+json',
        ].join(', '),
      },
    });
    clearTimeout(t);
    return { isGhcr: true, ok: headRes.status === 200 };
  } catch {
    return { isGhcr: true, ok: false };
  }
}

async function probeContainerStatus(appUrl, appUser, appPassword) {
  if (!appUrl) {
    return { requiresBasicAuth: false, containerReady: false, containerStage: 'pending', containerGpu: null, containerEncoder: null, logTail: '' };
  }
  const baseUrl = String(appUrl).replace(/\/+$/, '');
  const statusUrl = `${baseUrl}/api/status`;

  const tryFetch = async (headers = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2800);
    try {
      const res = await fetch(statusUrl, { headers, signal: ctrl.signal });
      const text = await res.text();
      clearTimeout(timer);
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json };
    } catch {
      clearTimeout(timer);
      return { status: 0, json: null };
    }
  };

  let probe = await tryFetch();
  let requiresBasicAuth = false;
  if ((probe.status === 401 || probe.status === 403) && appPassword) {
    requiresBasicAuth = true;
    const creds = Buffer.from(`${appUser || 'user'}:${appPassword}`).toString('base64');
    probe = await tryFetch({ Authorization: `Basic ${creds}` });
  }

  const d = probe.json;
  if (!d || probe.status !== 200) {
    return {
      requiresBasicAuth,
      containerReady: false,
      containerStage: probe.status === 0 ? 'booting-proxy' : `http-${probe.status}`,
      containerGpu: null,
      containerEncoder: null,
      logTail: '',
    };
  }

  const stage = d.bootStage || d.hostBootStage || (d.mode === 'cloud-stream' ? 'ready' : 'starting');
  const ready = Boolean(
    d.ok &&
      stage !== 'installing' &&
      (stage === 'ready' || d.hostConnected || d.hasVideo || d.mode === 'cloud-stream')
  );

  return {
    requiresBasicAuth,
    containerReady: ready,
    containerStage: stage,
    containerGpu: d.gpuName || null,
    containerEncoder: d.encoder || null,
    logTail: d.logTail || '',
  };
}

export async function handleGpuAiApiRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/api/gpuai', 'http://localhost');
  const headerKey = typeof req.headers?.['x-gpuai-key'] === 'string' ? req.headers['x-gpuai-key'].trim() : '';
  const serverKey = (process.env.GPUAI_API_KEY || '').trim();
  const apiKey = serverKey || headerKey;
  const hasServerKey = Boolean(serverKey);

  try {
    if (req.method === 'GET') {
      const opId = reqUrl.searchParams.get('operationId') || reqUrl.searchParams.get('op') || '';
      const targetId = reqUrl.searchParams.get('instanceId') || '';

      if (!apiKey) {
        sendJson(res, 200, {
          ok: true,
          configured: false,
          hasServerKey: false,
          activeInstance: null,
        });
        return;
      }

      const [instRes, opRes] = await Promise.allSettled([
        apiFetch(apiKey, '/instances'),
        opId ? apiFetch(apiKey, `/operations/${encodeURIComponent(opId)}`) : Promise.resolve(null),
      ]);

      const instances = instRes.status === 'fulfilled' ? instRes.value?.data || [] : [];
      const operation = opRes.status === 'fulfilled' ? opRes.value : null;

      let active = null;
      if (targetId) {
        active = instances.find((x) => x.id === targetId && x.status !== 'terminated') || null;
      }
      if (!active && operation?.resource_id) {
        active = instances.find((x) => x.id === operation.resource_id && x.status !== 'terminated') || null;
      }
      if (!active) {
        active = instances.find(
          (x) => x.status !== 'terminated' && typeof x.name === 'string' && x.name.startsWith('kuro-claystorm')
        ) || null;
      }

      if (!active) {
        sendJson(res, 200, {
          ok: true,
          configured: true,
          hasServerKey,
          operation: operation
            ? {
                id: operation.operation_id || opId,
                state: operation.state,
                resourceId: operation.resource_id || null,
                error: operation.error?.message || null,
              }
            : null,
          activeInstance: null,
        });
        return;
      }

      let credsInfo = active;
      if (active.status === 'running') {
        try {
          credsInfo = await apiFetch(apiKey, `/instances/${encodeURIComponent(active.id)}?include=credentials`);
        } catch {
          credsInfo = active;
        }
      }

      const appUrl = credsInfo.connection?.app_url || active.connection?.app_url || '';
      const appUser = credsInfo.connection?.app_user || '';
      const appPassword = credsInfo.connection?.app_password || '';
      const probe =
        active.status === 'running' && appUrl
          ? await probeContainerStatus(appUrl, appUser, appPassword)
          : {
              requiresBasicAuth: false,
              containerReady: false,
              containerStage: active.boot_phase || active.status || 'provisioning',
              containerGpu: null,
              containerEncoder: null,
              logTail: '',
            };

      sendJson(res, 200, {
        ok: true,
        configured: true,
        hasServerKey,
        operation: operation
          ? {
              id: operation.operation_id || opId,
              state: operation.state,
              resourceId: operation.resource_id || active.id,
              error: operation.error?.message || null,
            }
          : null,
        activeInstance: {
          id: active.id,
          name: active.name,
          status: active.status,
          bootPhase: active.boot_phase || null,
          statusReason: active.status_reason || null,
          gpuType: active.gpu_type,
          region: active.region,
          pricePerHour: active.price_per_hour,
          autoTerminateAt: active.auto_terminate_at || null,
          appUrl,
          requiresBasicAuth: probe.requiresBasicAuth,
          appUser: probe.requiresBasicAuth ? appUser : '',
          appPassword: probe.requiresBasicAuth ? appPassword : '',
          containerReady: probe.containerReady,
          containerStage: probe.containerStage,
          containerGpu: probe.containerGpu,
          containerEncoder: probe.containerEncoder,
          logTail: probe.logTail,
        },
      });
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const bodyKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      const effectiveKey = serverKey || headerKey || bodyKey;
      const action = body.action || 'status';

      if (!effectiveKey) {
        sendJson(res, 401, {
          ok: false,
          configured: false,
          hasServerKey: false,
          error: 'No GPU.ai API key configured on this server. Paste your GPU.ai key to power on a Cloud GPU.',
        });
        return;
      }

      if (action === 'start') {
        const requestedGpu = String(body.gpu || 'rtx_a4000');
        const hours = Math.max(1, Math.min(24, Number.isFinite(Number(body.hours)) ? Math.round(Number(body.hours)) : 2));
        const maxPrice = Number.isFinite(Number(body.maxPrice)) && Number(body.maxPrice) > 0 ? Number(body.maxPrice) : 0.65;

        const existingRes = await apiFetch(effectiveKey, '/instances');
        const existing = (existingRes.data || []).find(
          (x) => x.status !== 'terminated' && typeof x.name === 'string' && x.name.startsWith('kuro-claystorm')
        );
        if (existing) {
          sendJson(res, 200, {
            ok: true,
            reused: true,
            instanceId: existing.id,
            status: existing.status,
            gpuType: existing.gpu_type,
            region: existing.region,
            pricePerHour: existing.price_per_hour,
            hours,
          });
          return;
        }

        const pricingRes = await apiFetch(effectiveKey, '/pricing');
        const gpuOrder = [...new Set([requestedGpu, 'rtx_a4000', 'rtx_a5000', 'l4', 'rtx_3090', 'rtx_4090'])];
        const best = selectOfferingFromRows(pricingRes.data, gpuOrder, maxPrice);
        if (!best) {
          sendJson(res, 503, {
            ok: false,
            error: `No available 1x container GPU found under $${maxPrice.toFixed(2)}/hr right now.`,
          });
          return;
        }

        const ghcrOk = await checkGhcrPublic(DEFAULT_CUSTOM_IMAGE);
        const instantImage = best.environment?.image || 'ghcr.io/gpuai-dev/base-cuda124:2026-11';
        const useCustom = ghcrOk.ok;

        const launchPayload = {
          name: 'kuro-claystorm-gpu',
          gpu_type: best.gpu_type,
          gpu_count: 1,
          region: best.region,
          tier: 'on_demand',
          offering_id: best.offering_id,
          image: useCustom ? DEFAULT_CUSTOM_IMAGE : instantImage,
          ...(!useCustom ? { entrypoint: ['/bin/bash', '-lc'], cmd: [BOOTSTRAP_CMD] } : {}),
          ports: [{ port: 8080, protocol: 'http', primary: true }],
          auto_terminate_hours: hours,
          viewed_price_per_hour: best.price_per_hour,
          max_price_per_hour: maxPrice,
          env: {
            PORT: '8080',
            CLOUD_STREAM: '1',
            CLOUD_DEFAULT: '1',
            NVIDIA_DRIVER_CAPABILITIES: 'all',
          },
        };

        const created = await apiFetch(effectiveKey, '/instances', {
          method: 'POST',
          body: JSON.stringify(launchPayload),
        });

        sendJson(res, 200, {
          ok: true,
          reused: false,
          operationId: created.operation_id || null,
          instanceId: created.resource_id || null,
          gpuType: best.gpu_type,
          region: best.region,
          pricePerHour: best.price_per_hour,
          hours,
          strategy: useCustom ? 'image' : 'bootstrap',
        });
        return;
      }

      if (action === 'stop') {
        const targetId = typeof body.instanceId === 'string' ? body.instanceId.trim() : '';
        const stoppedIds = [];
        if (targetId) {
          await apiFetch(effectiveKey, `/instances/${encodeURIComponent(targetId)}`, { method: 'DELETE' });
          stoppedIds.push(targetId);
        } else {
          const instRes = await apiFetch(effectiveKey, '/instances');
          const targets = (instRes.data || []).filter(
            (x) => x.status !== 'terminated' && typeof x.name === 'string' && x.name.startsWith('kuro-claystorm')
          );
          for (const inst of targets) {
            await apiFetch(effectiveKey, `/instances/${encodeURIComponent(inst.id)}`, { method: 'DELETE' });
            stoppedIds.push(inst.id);
          }
        }
        sendJson(res, 200, { ok: true, stoppedIds });
        return;
      }

      sendJson(res, 400, { ok: false, error: `Unknown action: ${action}` });
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, err.status || 500, {
      ok: false,
      error: err.body?.error?.message || err.body?.message || err.message || 'GPU.ai request failed',
    });
  }
}
