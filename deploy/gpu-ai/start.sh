#!/usr/bin/env bash
set -euo pipefail

rm -f /tmp/.X99-lock /tmp/.X11-unix/X99

if command -v nvidia-smi >/dev/null 2>&1; then
  echo "[KURO: CLAYSTORM] NVIDIA GPU summary:"
  nvidia-smi --query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu --format=csv,noheader || true
else
  echo "[KURO: CLAYSTORM] nvidia-smi not present; running with available GPU/software WebGPU."
fi

export CLOUD_STREAM=1
export CLOUD_DEFAULT=1
export PORT="${PORT:-8080}"
export HOST=0.0.0.0

if [[ -f "/app/deploy/gpu-ai/server.mjs" ]]; then
  exec node /app/deploy/gpu-ai/server.mjs
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  exec node "$SCRIPT_DIR/server.mjs"
fi
