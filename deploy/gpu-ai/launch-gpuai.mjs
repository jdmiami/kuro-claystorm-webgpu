#!/usr/bin/env node
/**
 * KURO: CLAYSTORM — GPU.ai Provisioning Helper
 * Uses GPU.ai's official REST API (https://api.gpu.ai/v1) with $GPUAI_API_KEY.
 *
 * Safe by default (dry-run): inspects live GPU pricing, runs an anonymous GHCR
 * pull check when in `auto` mode, and prints the exact launch payload without billing.
 *
 * Examples:
 *   node deploy/gpu-ai/launch-gpuai.mjs
 *   node deploy/gpu-ai/launch-gpuai.mjs --gpu rtx_a4000 --hours 2 --region us-pref
 *   node deploy/gpu-ai/launch-gpuai.mjs --launch --gpu rtx_a4000 --hours 2 --max-price 0.20
 *   node deploy/gpu-ai/launch-gpuai.mjs --launch --mode bootstrap
 */

import fs from 'node:fs';

const API_BASE = (process.env.GPUAI_API_BASE || 'https://api.gpu.ai/v1').replace(/\/+$/, '');
const DEFAULT_CUSTOM_IMAGE = 'ghcr.io/jdmiami/kuro-claystorm-gpu:latest';
const DEFAULT_REPO_URL = 'https://github.com/jdmiami/kuro-claystorm-webgpu.git';
const BOOTSTRAP_CMD = `rm -rf /app && git clone --depth 1 ${DEFAULT_REPO_URL} /app && exec bash /app/deploy/gpu-ai/bootstrap-and-run.sh`;
const US_PREF_REGIONS = new Set(['us-east', 'us-central', 'us-west']);
const ACTIVE_META_PATH = '/tmp/gpuai-active-instance.json';

function printHelp() {
  console.log(`Usage: node deploy/gpu-ai/launch-gpuai.mjs [options]

Options:
  --gpu <type>        GPU type (default: rtx_a4000)
  --hours <1..24>     Auto-terminate hours (default: 2, clamped 1..24)
  --region <region>   Region selector or "us-pref" / "any" (default: us-pref)
  --image <ref>       Custom container image (default: ${DEFAULT_CUSTOM_IMAGE})
  --mode <mode>       auto | bootstrap | image (default: auto)
  --name <name>       Instance name (default: kuro-claystorm-gpu)
  --max-price <usd>   Max acceptable $/hr (enables bounded live price_changed retry)
  --launch            Actually provision the instance (default is dry-run)
  -h, --help          Show help`);
}

function parseArgs(argv) {
  const out = {
    gpu: 'rtx_a4000',
    hours: 2,
    region: 'us-pref',
    image: '',
    mode: 'auto',
    name: 'kuro-claystorm-gpu',
    maxPrice: null,
    launch: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else if (a === '--launch') {
      out.launch = true;
    } else if (a === '--gpu' && argv[i + 1]) {
      out.gpu = argv[++i];
    } else if (a === '--hours' && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      out.hours = Math.max(1, Math.min(24, Number.isFinite(parsed) ? Math.round(parsed) : 2));
    } else if (a === '--region' && argv[i + 1]) {
      out.region = argv[++i];
    } else if (a === '--image' && argv[i + 1]) {
      out.image = argv[++i];
    } else if (a === '--mode' && argv[i + 1]) {
      out.mode = argv[++i];
    } else if (a === '--name' && argv[i + 1]) {
      out.name = argv[++i];
    } else if (a === '--max-price' && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (!Number.isFinite(p) || p <= 0) {
        throw new Error(`Invalid --max-price value: ${argv[i]}`);
      }
      out.maxPrice = p;
    } else {
      throw new Error(`Unknown or incomplete argument: ${a}`);
    }
  }
  if (!['auto', 'bootstrap', 'image'].includes(out.mode)) {
    throw new Error(`Invalid --mode "${out.mode}". Expected auto | bootstrap | image.`);
  }
  return out;
}

function getApiKey() {
  const key = process.env.GPUAI_API_KEY;
  if (!key) {
    throw new Error('Missing GPUAI_API_KEY environment variable.');
  }
  return key;
}

async function apiFetch(path, opts = {}) {
  const key = getApiKey();
  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${key}`,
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
    const err = new Error(`GPU.ai API ${res.status} on ${opts.method || 'GET'} ${path}: ${JSON.stringify(json)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isUsPrefRegion(region) {
  return US_PREF_REGIONS.has(region) || String(region).startsWith('us-');
}

function selectOffering(rows, args) {
  let filtered = (rows || []).filter(
    (o) =>
      o.gpu_type === args.gpu &&
      o.gpu_count === 1 &&
      o.tier === 'on_demand' &&
      o.available > 0 &&
      o.deployment_type === 'container'
  );

  if (args.maxPrice !== null) {
    filtered = filtered.filter((o) => o.price_per_hour <= args.maxPrice + 1e-9);
  }

  if (filtered.length === 0) {
    return {
      best: null,
      filteredCount: 0,
      reason: `No available 1x ${args.gpu} on_demand container offerings found${args.maxPrice !== null ? ` under $${args.maxPrice}/hr` : ''}.`,
    };
  }

  const byPrice = [...filtered].sort((a, b) => {
    if (a.price_per_hour !== b.price_per_hour) return a.price_per_hour - b.price_per_hour;
    if (Boolean(a.instant_boot) !== Boolean(b.instant_boot)) return a.instant_boot ? -1 : 1;
    if (isUsPrefRegion(a.region) !== isUsPrefRegion(b.region)) return isUsPrefRegion(a.region) ? -1 : 1;
    return (b.available || 0) - (a.available || 0);
  });

  if (args.region === 'us-pref') {
    const cheapest = byPrice[0];
    const usBest = byPrice.find((o) => isUsPrefRegion(o.region));
    if (usBest && usBest.price_per_hour - cheapest.price_per_hour <= 0.02 + 1e-9) {
      return {
        best: usBest,
        filteredCount: filtered.length,
        selectionNote:
          usBest.offering_id === cheapest.offering_id
            ? `us-pref matched cheapest overall (${usBest.region} $${usBest.price_per_hour}/hr)`
            : `us-pref picked ${usBest.region} ($${usBest.price_per_hour}/hr, +$${(usBest.price_per_hour - cheapest.price_per_hour).toFixed(2)}/hr <= $0.02 vs ${cheapest.region} $${cheapest.price_per_hour}/hr)`,
      };
    }
    return {
      best: cheapest,
      filteredCount: filtered.length,
      selectionNote: `us-pref picked cheapest overall (${cheapest.region} $${cheapest.price_per_hour}/hr)`,
    };
  }

  if (args.region === 'any' || args.region === 'cheapest') {
    const cheapest = byPrice[0];
    return {
      best: cheapest,
      filteredCount: filtered.length,
      selectionNote: `cheapest overall (${cheapest.region} $${cheapest.price_per_hour}/hr)`,
    };
  }

  const regionMatches = byPrice.filter((o) => o.region === args.region);
  if (regionMatches.length === 0) {
    const availableRegions = [...new Set(byPrice.map((o) => o.region))].join(', ');
    return {
      best: null,
      filteredCount: filtered.length,
      reason: `No available 1x ${args.gpu} container offering in region "${args.region}". Available regions: ${availableRegions}`,
    };
  }
  return {
    best: regionMatches[0],
    filteredCount: filtered.length,
    selectionNote: `explicit region ${regionMatches[0].region} ($${regionMatches[0].price_per_hour}/hr)`,
  };
}

async function checkGhcrAnonymousPull(imageRef) {
  const m = imageRef.match(/^ghcr\.io\/([^:@]+)(?::([^@]+))?(?:@(.+))?$/);
  if (!m) {
    return { isGhcr: false, ok: true, status: null, reason: 'non-ghcr image' };
  }
  const repo = m[1];
  const ref = m[3] || m[2] || 'latest';
  try {
    const tokRes = await fetch(`https://ghcr.io/token?scope=repository:${encodeURIComponent(repo)}:pull`);
    if (!tokRes.ok) {
      return { isGhcr: true, ok: false, status: tokRes.status, reason: `GHCR token HTTP ${tokRes.status}` };
    }
    const tokJson = await tokRes.json();
    if (!tokJson?.token) {
      return { isGhcr: true, ok: false, status: tokRes.status, reason: 'GHCR token response missing token' };
    }
    const headRes = await fetch(`https://ghcr.io/v2/${repo}/manifests/${encodeURIComponent(ref)}`, {
      method: 'HEAD',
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
    return {
      isGhcr: true,
      ok: headRes.status === 200,
      status: headRes.status,
      digest: headRes.headers.get('docker-content-digest') || null,
      reason: headRes.status === 200 ? 'GHCR manifest publicly pullable (200 OK)' : `GHCR manifest HEAD HTTP ${headRes.status}`,
    };
  } catch (err) {
    return { isGhcr: true, ok: false, status: 0, reason: `GHCR pull check failed: ${err.message}` };
  }
}

async function resolveImageStrategy(args, best) {
  const customImage = args.image || DEFAULT_CUSTOM_IMAGE;
  const instantBootImage = best.environment?.image || 'ghcr.io/gpuai-dev/base-cuda124:2026-11';

  if (args.mode === 'bootstrap') {
    return {
      strategy: 'bootstrap',
      image: instantBootImage,
      entrypoint: ['/bin/bash', '-lc'],
      cmd: [BOOTSTRAP_CMD],
      note: 'Forced bootstrap mode on GPU.ai instant-boot base CUDA 12.4 image',
    };
  }

  const ghcrCheck = await checkGhcrAnonymousPull(customImage);

  if (args.mode === 'image') {
    if (ghcrCheck.isGhcr && !ghcrCheck.ok) {
      throw new Error(
        `Custom image "${customImage}" is not publicly pullable (${ghcrCheck.reason}). ` +
          `Publish/make the GHCR package public first or use --mode auto / --mode bootstrap.`
      );
    }
    return {
      strategy: 'image',
      image: customImage,
      ghcrCheck,
      note: `Forced custom image mode (${customImage})`,
    };
  }

  // auto mode: use custom image if publicly pullable; otherwise bootstrap on certified base image
  if (ghcrCheck.ok && (!ghcrCheck.isGhcr || ghcrCheck.status === 200)) {
    return {
      strategy: 'image',
      image: customImage,
      ghcrCheck,
      note: ghcrCheck.isGhcr
        ? `Auto mode verified public GHCR image (${customImage}, 200 OK)`
        : `Auto mode using custom non-GHCR image (${customImage})`,
    };
  }

  return {
    strategy: 'bootstrap',
    image: instantBootImage,
    entrypoint: ['/bin/bash', '-lc'],
    cmd: [BOOTSTRAP_CMD],
    ghcrCheck,
    note: `Auto mode fell back to instant-boot base image (${ghcrCheck.reason})`,
  };
}

function buildLaunchPayload(args, best, resolved, overrideViewedPrice = null) {
  const viewedPrice = overrideViewedPrice ?? best.price_per_hour;
  const payload = {
    name: args.name,
    gpu_type: args.gpu,
    gpu_count: 1,
    region: best.region,
    tier: 'on_demand',
    offering_id: best.offering_id,
    image: resolved.image,
    ...(resolved.entrypoint ? { entrypoint: resolved.entrypoint } : {}),
    ...(resolved.cmd ? { cmd: resolved.cmd } : {}),
    ports: [{ port: 8080, protocol: 'http', primary: true }],
    auto_terminate_hours: args.hours,
    viewed_price_per_hour: viewedPrice,
    env: {
      PORT: '8080',
      CLOUD_STREAM: '1',
      CLOUD_DEFAULT: '1',
      NVIDIA_DRIVER_CAPABILITIES: 'all',
    },
  };
  if (args.maxPrice !== null) {
    payload.max_price_per_hour = args.maxPrice;
  }
  return payload;
}

async function pollOperation(operationId, initialResourceId) {
  const startMs = Date.now();
  const maxWaitMs = 15 * 60 * 1000;
  let lastProgressKey = '';
  let op = null;
  let resourceId = initialResourceId || null;

  while (Date.now() - startMs < maxWaitMs) {
    op = await apiFetch(`/operations/${encodeURIComponent(operationId)}`);
    if (op.resource_id) resourceId = op.resource_id;

    let bootPhase = null;
    let instStatus = null;
    if (resourceId) {
      try {
        const inst = await apiFetch(`/instances/${encodeURIComponent(resourceId)}`);
        bootPhase = inst.boot_phase || null;
        instStatus = inst.status || null;
      } catch {
        // Non-fatal while instance record is initializing
      }
    }

    const elapsedSec = Math.round((Date.now() - startMs) / 1000);
    const progressKey = `${op.state}|${instStatus || ''}|${bootPhase || ''}`;
    if (progressKey !== lastProgressKey) {
      lastProgressKey = progressKey;
      console.log(
        `[${elapsedSec}s] operation=${op.state}` +
          (resourceId ? ` instance=${resourceId}` : '') +
          (instStatus ? ` status=${instStatus}` : '') +
          (bootPhase ? ` boot_phase=${bootPhase}` : '')
      );
    }

    if (op.state === 'succeeded') {
      return { op, resourceId };
    }
    if (op.state === 'failed' || op.state === 'cancelled') {
      const err = new Error(`GPU.ai launch ${op.state}: ${JSON.stringify(op.error || op)}`);
      err.operation = op;
      throw err;
    }

    await sleep(4000);
  }

  throw new Error(`Timed out waiting for operation ${operationId} (instance=${resourceId || 'unknown'}).`);
}

async function waitForRunningInstance(resourceId) {
  const startMs = Date.now();
  const maxWaitMs = 12 * 60 * 1000;
  let lastKey = '';

  while (Date.now() - startMs < maxWaitMs) {
    const inst = await apiFetch(`/instances/${encodeURIComponent(resourceId)}`);
    const elapsedSec = Math.round((Date.now() - startMs) / 1000);
    const key = `${inst.status}|${inst.boot_phase || ''}`;
    if (key !== lastKey) {
      lastKey = key;
      console.log(
        `[boot +${elapsedSec}s] instance=${resourceId} status=${inst.status}` +
          (inst.boot_phase ? ` boot_phase=${inst.boot_phase}` : '')
      );
    }

    if (inst.status === 'running') {
      const withCreds = await apiFetch(`/instances/${encodeURIComponent(resourceId)}?include=credentials`);
      if (withCreds.connection?.app_url && withCreds.connection?.app_password) {
        return withCreds;
      }
      // If connection credentials are still finalizing right at ready transition, wait briefly
      if (elapsedSec < 30 || withCreds.connection?.app_url) {
        await sleep(3000);
        const retryCreds = await apiFetch(`/instances/${encodeURIComponent(resourceId)}?include=credentials`);
        if (retryCreds.connection?.app_url) {
          return retryCreds;
        }
      }
      return withCreds;
    }

    if (inst.status === 'error' || inst.status === 'terminated' || inst.status === 'stopped') {
      throw new Error(
        `Instance ${resourceId} entered terminal state "${inst.status}"` +
          (inst.status_reason ? `: ${inst.status_reason}` : '')
      );
    }

    await sleep(5000);
  }

  throw new Error(`Timed out waiting for instance ${resourceId} to reach status=running.`);
}

async function submitAndAwaitLaunch(args, best, resolved) {
  let payload = buildLaunchPayload(args, best, resolved);
  let activeBest = best;

  for (let attempt = 0; attempt < 2; attempt++) {
    console.log(`\n[LAUNCHING] Submitting POST /v1/instances (attempt ${attempt + 1}, offering=${activeBest.offering_id} @ $${payload.viewed_price_per_hour}/hr)...`);
    const created = await apiFetch('/instances', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (created.warnings?.length) {
      console.log('Warnings:', created.warnings.join('; '));
    }

    const operationId = created.operation_id;
    if (!operationId) {
      throw new Error(`Unexpected POST /instances response (missing operation_id): ${JSON.stringify(created)}`);
    }

    try {
      const { op, resourceId } = await pollOperation(operationId, created.resource_id);
      if (!resourceId) {
        throw new Error(`Operation ${operationId} succeeded without resource_id: ${JSON.stringify(op)}`);
      }
      return { op, resourceId, best: activeBest };
    } catch (err) {
      const opErr = err.operation?.error;
      const maxAllowed = args.maxPrice !== null ? args.maxPrice : activeBest.price_per_hour + 0.05;
      if (attempt === 0 && opErr?.code === 'price_changed') {
        const newPrice = Number(opErr.current_price_per_hour);
        console.log(`Price changed during launch ($${payload.viewed_price_per_hour}/hr -> $${newPrice}/hr); re-checking live pricing (limit $${maxAllowed.toFixed(2)}/hr)...`);
        const refreshedPricing = await apiFetch(`/pricing?gpu_type=${encodeURIComponent(args.gpu)}`);
        const reselected = selectOffering(refreshedPricing.data, args);
        if (reselected.best && reselected.best.price_per_hour <= maxAllowed + 1e-9) {
          activeBest = reselected.best;
          payload = buildLaunchPayload(args, activeBest, resolved);
          continue;
        }
        if (Number.isFinite(newPrice) && newPrice <= maxAllowed + 1e-9) {
          payload = buildLaunchPayload(args, activeBest, resolved, newPrice);
          continue;
        }
      }
      throw err;
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pricing = await apiFetch(`/pricing?gpu_type=${encodeURIComponent(args.gpu)}`);
  const { best, filteredCount, selectionNote, reason } = selectOffering(pricing.data, args);

  if (!best) {
    console.error(reason);
    process.exit(1);
  }

  const resolved = await resolveImageStrategy(args, best);
  const payload = buildLaunchPayload(args, best, resolved);

  console.log(`Selected 1x ${args.gpu} (${filteredCount} matching container offerings): $${best.price_per_hour}/hr in ${best.region}`);
  console.log(`Region policy: ${selectionNote}`);
  console.log(`Image strategy [${resolved.strategy}]: ${resolved.note}`);
  console.log(`Max auto-terminate cost (${args.hours}h): $${(best.price_per_hour * args.hours).toFixed(2)}`);

  if (!args.launch) {
    console.log('\n[DRY RUN] Launch payload (pass --launch to provision; zero billing occurred):');
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const { op, resourceId, best: launchedBest } = await submitAndAwaitLaunch(args, best, resolved);
  const instance = await waitForRunningInstance(resourceId);

  const appUrl = instance.connection?.app_url || op.result?.app_url || '';
  const appUser = instance.connection?.app_user || op.result?.app_basic_auth_user || '';
  const appPassword = instance.connection?.app_password || '';
  const autoTerminateAt = instance.auto_terminate_at || null;

  const nonSecretMeta = {
    id: instance.id,
    app_url: appUrl,
    gpu_type: instance.gpu_type || args.gpu,
    region: instance.region || launchedBest.region,
    price_per_hour: instance.price_per_hour ?? launchedBest.price_per_hour,
    auto_terminate_at: autoTerminateAt,
  };
  fs.writeFileSync(ACTIVE_META_PATH, JSON.stringify(nonSecretMeta, null, 2) + '\n', { mode: 0o600 });

  console.log('\n=== KURO: CLAYSTORM GPU.ai Instance Ready ===');
  console.log(`Instance ID:       ${nonSecretMeta.id}`);
  console.log(`GPU / Region:      1x ${nonSecretMeta.gpu_type} (${nonSecretMeta.region}) @ $${nonSecretMeta.price_per_hour}/hr`);
  console.log(`Status:            ${instance.status}`);
  console.log(`Auto-Terminate At: ${autoTerminateAt || `in ${args.hours}h`}`);
  console.log(`App URL:           ${appUrl || '(pending)'}`);
  if (appUser) console.log(`Basic Auth User:   ${appUser}`);
  if (appPassword) console.log(`Basic Auth Pass:   ${appPassword}`);
  console.log(`Saved metadata:    ${ACTIVE_META_PATH} (non-secret fields only)`);
  console.log(`Stop command:      node deploy/gpu-ai/stop-gpuai.mjs ${nonSecretMeta.id}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
