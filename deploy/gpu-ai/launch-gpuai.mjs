#!/usr/bin/env node
/**
 * KURO: CLAYSTORM — GPU.ai Provisioning Helper
 * Uses GPU.ai's official REST API (https://api.gpu.ai/v1) with $GPUAI_API_KEY.
 *
 * Safe by default (dry-run): inspects live GPU pricing and prints the exact launch payload.
 * Pass `--launch --image <ghcr.io/you/kuro-claystorm:latest>` when ready to provision.
 *
 * Examples:
 *   node deploy/gpu-ai/launch-gpuai.mjs --gpu rtx_a4000 --hours 2
 *   node deploy/gpu-ai/launch-gpuai.mjs --launch --gpu rtx_a4000 --hours 2 --image ghcr.io/jdmiami/kuro-claystorm:latest
 */

const API_BASE = process.env.GPUAI_API_BASE || 'https://api.gpu.ai/v1';
const API_KEY = process.env.GPUAI_API_KEY;

function parseArgs(argv) {
  const out = { gpu: 'rtx_a4000', hours: 2, launch: false, image: '', name: 'kuro-claystorm-gpu' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--launch') out.launch = true;
    else if (a === '--gpu' && argv[i + 1]) out.gpu = argv[++i];
    else if (a === '--hours' && argv[i + 1]) out.hours = Math.max(1, Math.min(24, Number(argv[++i]) || 2));
    else if (a === '--image' && argv[i + 1]) out.image = argv[++i];
    else if (a === '--name' && argv[i + 1]) out.name = argv[++i];
  }
  return out;
}

async function apiFetch(path, opts = {}) {
  if (!API_KEY) {
    throw new Error('Missing GPUAI_API_KEY environment variable.');
  }
  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) {
    throw new Error(`GPU.ai API ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pricing = await apiFetch(`/pricing?gpu_type=${encodeURIComponent(args.gpu)}&gpu_count=1`);
  const offers = (pricing.data || []).filter((o) => o.available > 0).sort((a, b) => a.price_per_hour - b.price_per_hour);
  const best = offers[0];

  if (!best) {
    console.error(`No available 1x ${args.gpu} offerings found right now.`);
    process.exit(1);
  }

  const payload = {
    name: args.name,
    gpu_type: args.gpu,
    gpu_count: 1,
    region: best.region,
    tier: best.tier || 'on_demand',
    offering_id: best.offering_id,
    image: args.image || best.environment?.image || 'ghcr.io/gpuai-dev/base-cuda124:2026-11',
    ports: [{ port: 8080, protocol: 'http' }],
    auto_terminate_hours: args.hours,
    viewed_price_per_hour: best.price_per_hour,
    env: {
      PORT: '8080',
      NODE_ENV: 'production',
    },
  };

  console.log(`Cheapest live 1x ${args.gpu}: $${best.price_per_hour}/hr in ${best.region} (${offers.length} available)`);
  console.log(`Estimated max cost with auto_terminate_hours=${args.hours}: $${(best.price_per_hour * args.hours).toFixed(2)}`);

  if (!args.launch) {
    console.log('\n[DRY RUN] Ready launch payload (add --launch --image <your-image> to provision):');
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const created = await apiFetch('/instances', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  console.log('\n[LAUNCHED] GPU.ai instance provisioning started:');
  console.log(JSON.stringify(created, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
