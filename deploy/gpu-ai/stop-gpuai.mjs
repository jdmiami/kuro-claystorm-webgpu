#!/usr/bin/env node
/**
 * KURO: CLAYSTORM — GPU.ai 1-Command Shutdown Helper
 * Terminates a specific instance ID or all non-terminated `kuro-claystorm*` instances.
 *
 * Examples:
 *   node deploy/gpu-ai/stop-gpuai.mjs <instance-id>
 *   node deploy/gpu-ai/stop-gpuai.mjs --all
 */

import fs from 'node:fs';

const API_BASE = (process.env.GPUAI_API_BASE || 'https://api.gpu.ai/v1').replace(/\/+$/, '');
const ACTIVE_META_PATH = '/tmp/gpuai-active-instance.json';

function printHelp() {
  console.log(`Usage:
  node deploy/gpu-ai/stop-gpuai.mjs <instance-id> [...]
  node deploy/gpu-ai/stop-gpuai.mjs --all

Options:
  --all       Stop all non-terminated instances named "kuro-claystorm*"
  -h, --help  Show help`);
}

function parseArgs(argv) {
  let all = false;
  const ids = [];
  for (const a of argv) {
    if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else if (a === '--all') {
      all = true;
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      ids.push(a);
    }
  }
  return { all, ids };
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

async function listActiveClaystormInstances() {
  const res = await apiFetch('/instances');
  return (res.data || []).filter(
    (inst) => inst.status !== 'terminated' && typeof inst.name === 'string' && inst.name.startsWith('kuro-claystorm')
  );
}

async function terminateInstance(id) {
  console.log(`Stopping GPU.ai instance ${id}...`);
  let op;
  try {
    op = await apiFetch(`/instances/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status === 404) {
      console.log(`Instance ${id} is already terminated or does not exist (404).`);
      return true;
    }
    throw err;
  }

  const opId = op?.operation_id;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (opId) {
      try {
        const curOp = await apiFetch(`/operations/${encodeURIComponent(opId)}`);
        if (curOp.state === 'succeeded') {
          console.log(`Confirmed shutdown for ${id} (operation succeeded).`);
          return true;
        }
        if (curOp.state === 'failed' || curOp.state === 'cancelled') {
          throw new Error(`Terminate operation ${opId} for ${id} ${curOp.state}: ${JSON.stringify(curOp.error || curOp)}`);
        }
      } catch (err) {
        if (err.status === 404) return true;
        throw err;
      }
    }

    try {
      const inst = await apiFetch(`/instances/${encodeURIComponent(id)}`);
      if (inst.status === 'terminated' || inst.status === 'stopped') {
        console.log(`Confirmed shutdown for ${id} (status=${inst.status}).`);
        return true;
      }
    } catch (err) {
      if (err.status === 404) {
        console.log(`Confirmed shutdown for ${id} (instance removed).`);
        return true;
      }
      throw err;
    }

    await sleep(3000);
  }

  console.warn(`Termination requested for ${id} (operation=${opId || 'none'}), still finalizing in background.`);
  return false;
}

function cleanupMetadataIfMatched(stoppedIds) {
  if (!fs.existsSync(ACTIVE_META_PATH)) return;
  try {
    const meta = JSON.parse(fs.readFileSync(ACTIVE_META_PATH, 'utf8'));
    if (meta?.id && stoppedIds.has(meta.id)) {
      fs.unlinkSync(ACTIVE_META_PATH);
      console.log(`Cleaned up ${ACTIVE_META_PATH}.`);
    }
  } catch {
    // Ignore unreadable temp metadata
  }
}

async function main() {
  const { all, ids } = parseArgs(process.argv.slice(2));

  if (!all && ids.length === 0) {
    printHelp();
    try {
      const active = await listActiveClaystormInstances();
      if (active.length > 0) {
        console.log('\nActive kuro-claystorm* instances:');
        for (const inst of active) {
          console.log(`  - ${inst.id} (${inst.name}, ${inst.gpu_type} ${inst.region}, status=${inst.status})`);
        }
      } else {
        console.log('\nNo active kuro-claystorm* instances currently running.');
      }
    } catch {
      // Skip listing if key absent when showing help
    }
    process.exit(1);
  }

  let targetIds = [...ids];
  if (all) {
    const active = await listActiveClaystormInstances();
    if (active.length === 0) {
      console.log('No active kuro-claystorm* instances found to stop.');
      cleanupMetadataIfMatched(new Set());
      return;
    }
    targetIds = [...new Set([...targetIds, ...active.map((i) => i.id)])];
  }

  const stoppedIds = new Set();
  for (const id of targetIds) {
    await terminateInstance(id);
    stoppedIds.add(id);
  }
  cleanupMetadataIfMatched(stoppedIds);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
