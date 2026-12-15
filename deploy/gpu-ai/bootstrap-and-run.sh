#!/usr/bin/env bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export PORT="${PORT:-8080}"
BOOT_LOG="/tmp/kuro-boot.log"
READY_FLAG="/tmp/.kuro_deps_ready"
LOADER_PID=""

cleanup_loader() {
  if [[ -n "${LOADER_PID:-}" ]] && kill -0 "$LOADER_PID" 2>/dev/null; then
    kill "$LOADER_PID" 2>/dev/null || true
    wait "$LOADER_PID" 2>/dev/null || true
  fi
  LOADER_PID=""
}
trap cleanup_loader INT TERM ERR

if command -v python3 >/dev/null 2>&1; then
  python3 -u - <<'PY' &
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8080"))
BOOT_LOG = "/tmp/kuro-boot.log"

LOADING_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="refresh" content="5">
  <link rel="icon" href="data:,">
  <title>KURO: CLAYSTORM · Warming Up NVIDIA GPU Container...</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: ui-rounded, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: #2b211b;
      background: radial-gradient(circle at 20% 20%, #f8efe2 0%, #eadac6 55%, #dcc6ad 100%);
    }
    .clay-card {
      width: min(560px, 100%);
      padding: 32px 28px;
      border-radius: 30px;
      background: #f7efe3;
      box-shadow:
        16px 18px 34px rgba(84, 54, 34, 0.20),
        -10px -10px 24px rgba(255, 255, 255, 0.85),
        inset 3px 3px 6px rgba(255, 255, 255, 0.75),
        inset -4px -5px 10px rgba(154, 114, 84, 0.18);
      text-align: center;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 16px;
      border-radius: 999px;
      background: #e45735;
      color: #fff9f2;
      font-weight: 800;
      font-size: 0.85rem;
      letter-spacing: 0.06em;
      box-shadow: 0 6px 14px rgba(228, 87, 53, 0.35), inset 0 2px 4px rgba(255,255,255,0.35);
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #ffe08a;
      animation: pulse 1.1s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { transform: scale(0.85); opacity: 0.65; }
      50% { transform: scale(1.25); opacity: 1; }
    }
    h1 {
      margin: 18px 0 10px;
      font-size: clamp(1.45rem, 3.2vw, 1.95rem);
      line-height: 1.2;
    }
    p {
      margin: 0 auto 20px;
      max-width: 44ch;
      color: #5d4a3e;
      line-height: 1.5;
    }
    .bar {
      height: 14px;
      border-radius: 999px;
      background: #e4d4c1;
      overflow: hidden;
      box-shadow: inset 2px 3px 6px rgba(96, 65, 42, 0.22);
    }
    .bar > span {
      display: block;
      width: 42%;
      height: 100%;
      border-radius: 999px;
      background: linear-gradient(90deg, #e45735, #f2924b);
      animation: slide 1.6s ease-in-out infinite;
    }
    @keyframes slide {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(260%); }
    }
    pre {
      margin: 18px 0 0;
      padding: 12px 14px;
      border-radius: 16px;
      background: #ecdfce;
      color: #4f3e34;
      font-size: 0.78rem;
      text-align: left;
      max-height: 140px;
      overflow: auto;
      white-space: pre-wrap;
      box-shadow: inset 2px 2px 5px rgba(96, 65, 42, 0.16);
    }
  </style>
</head>
<body>
  <main class="clay-card">
    <div class="pill"><span class="dot"></span>GPU.AI CLOUD ARENA</div>
    <h1>Warming Up NVIDIA GPU Container...</h1>
    <p>Installing Vulkan/WebGPU runtime, headless Chromium, and hardware NVENC video streaming. This page refreshes automatically once ready.</p>
    <div class="bar" aria-hidden="true"><span></span></div>
    <pre id="boot-log">Bootstrapping container dependencies...</pre>
  </main>
  <script>
    async function poll() {
      try {
        const res = await fetch('/api/status', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data.bootStage === 'ready') {
            location.reload();
            return;
          }
          if (data.logTail) {
            document.getElementById('boot-log').textContent = data.logTail;
          }
        }
      } catch (_) {}
      setTimeout(poll, 2000);
    }
    setTimeout(poll, 1500);
  </script>
</body>
</html>
"""

class ReuseHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

class BootHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _send_json(self, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send_json({"ok": True, "bootStage": "installing"})
            return
        if path == "/api/status":
            log_tail = ""
            try:
                with open(BOOT_LOG, "r", encoding="utf-8", errors="replace") as f:
                    lines = f.readlines()[-10:]
                    log_tail = "".join(lines).strip()
            except Exception:
                pass
            self._send_json({"ok": True, "bootStage": "installing", "logTail": log_tail})
            return
        body = LOADING_HTML.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

ReuseHTTPServer(("0.0.0.0", PORT), BootHandler).serve_forever()
PY
  LOADER_PID=$!
  echo "[KURO: CLAYSTORM] Temporary bootstrap status server listening on port $PORT (PID $LOADER_PID)"
fi

if [[ ! -f "$READY_FLAG" ]]; then
  echo "[KURO: CLAYSTORM] Installing GPU streaming dependencies (log: $BOOT_LOG)..."
  {
    SUDO=""
    if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1; then
      SUDO="sudo"
    fi

    echo "=== apt-get update ==="
    $SUDO apt-get update
    $SUDO apt-get install -y --no-install-recommends ca-certificates curl gnupg

    NEED_NODE=1
    if command -v node >/dev/null 2>&1; then
      NODE_MAJ="$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)"
      if [[ "$NODE_MAJ" =~ ^[0-9]+$ ]] && [[ "$NODE_MAJ" -ge 22 ]]; then
        NEED_NODE=0
      fi
    fi
    if [[ "$NEED_NODE" -eq 1 ]]; then
      echo "=== Installing Node 22 ==="
      if [[ -n "$SUDO" ]]; then
        curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
      else
        curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      fi
      $SUDO apt-get install -y --no-install-recommends nodejs
    fi

    if apt-cache policy libasound2t64 2>/dev/null | grep -q 'Candidate: [0-9]'; then
      ALSA_PKG="libasound2t64"
    else
      ALSA_PKG="libasound2"
    fi

    echo "=== Installing Xvfb, FFmpeg, Vulkan & Browser libs ==="
    $SUDO apt-get install -y --no-install-recommends \
      xvfb \
      ffmpeg \
      libvulkan1 \
      vulkan-tools \
      mesa-vulkan-drivers \
      libegl1 \
      libgl1 \
      libnss3 \
      libgbm1 \
      "$ALSA_PKG" \
      fonts-liberation

    if ! command -v google-chrome-stable >/dev/null 2>&1 && ! command -v google-chrome >/dev/null 2>&1; then
      echo "=== Installing Google Chrome Stable ==="
      if curl -fsSL -o /tmp/google-chrome-stable_current_amd64.deb \
        "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb"; then
        $SUDO apt-get install -y --no-install-recommends /tmp/google-chrome-stable_current_amd64.deb || {
          $SUDO dpkg -i /tmp/google-chrome-stable_current_amd64.deb || true
          $SUDO apt-get install -f -y --no-install-recommends || true
        }
        rm -f /tmp/google-chrome-stable_current_amd64.deb
      fi
    fi

    if ! command -v google-chrome-stable >/dev/null 2>&1 \
      && ! command -v google-chrome >/dev/null 2>&1 \
      && ! command -v chromium >/dev/null 2>&1 \
      && ! command -v chromium-browser >/dev/null 2>&1; then
      echo "=== Fallback: Installing Chromium ==="
      $SUDO apt-get install -y --no-install-recommends chromium || \
        $SUDO apt-get install -y --no-install-recommends chromium-browser
    fi

    $SUDO rm -rf /var/lib/apt/lists/*
    touch "$READY_FLAG"
    echo "=== Bootstrap dependency installation complete ==="
  } > "$BOOT_LOG" 2>&1
  echo "[KURO: CLAYSTORM] Dependencies installed successfully."
fi

cleanup_loader

if [[ -f "/app/deploy/gpu-ai/start.sh" ]]; then
  exec bash /app/deploy/gpu-ai/start.sh
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  exec bash "$SCRIPT_DIR/start.sh"
fi
