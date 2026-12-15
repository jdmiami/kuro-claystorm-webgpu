# KURO: CLAYSTORM (Native WebGPU + NVIDIA TinyNeDO v3)

Stop-motion 3D clay martial fighting game built on **pure WebGPU** (zero WebGL2, zero external CDNs):

- **Pure GPU WGSL MLS-MPM Clay Fighters** — Every warrior is simulated as elastoplastic clay particles with screen-space bilateral curvature-flow metaball skinning.
- **Vendored NVIDIA NeDO / TinyNeDO v3 Neural Cloth** — Real 3-level V-cycle neural cloth garments (`wrong-nebula/tinyNeDO`, Apache-2.0) with bone-pinned haori tunics, billowing obi sashes, live Silk/Linen/Heavy Gi weaves, clay-splatter staining, and limp sleeve collapse on dismemberment.
- **Localized Dismemberment & 6-Limb Controls** — Dedicated sculpted buttons for **Head**, **L-Arm**, **R-Arm**, **Butt**, **L-Leg**, and **R-Leg**. Hold any limb to inflate a clay-morph attack (Mallet Fist, Bowling-Ball Headbutt, Sumo Pancake Butt Slam, Meteor Butt Drop). Lose 1 leg → Hop; lose 2 legs → Butt-Scoot; hold **Down + Guard (`S + Space`)** over fallen clay to vacuum enemy or friendly chunks into **multicolor patchwork regrown limbs**.
- **1-Click `⚡ Full Efficiency` Mode** — Click **⚡ Full Efficiency** in the top bar or title screen (or open with `?efficiency=1`) to instantly switch to the ultra-lean WebGPU fast path (1,400 MPM particles, 1-substep MPM + TinyNeDO v3, 0.72× DPR, analytical ocean plane, zero post bloom) for smooth 60 FPS on laptops and integrated GPUs.

## Quick Start (Option A — Local Browser WebGPU)

```bash
# Run locally with built-in zero-dependency HTTP + WebSocket friend lobby server
npm start
# Open http://localhost:8080 (or http://localhost:8080/?efficiency=1)

# Build zero-CDN standalone single-file HTML bundle
npm run build
```

## Option B — GPU.ai Cloud-Rendered Browser Streaming (`cloud.html` & `deploy/gpu-ai/`)

Play **KURO: CLAYSTORM** from any browser (including phones, laptops, or machines without local WebGPU hardware) by rendering on a live NVIDIA GPU container on [GPU.ai](https://gpu.ai) and streaming 60 FPS video directly into the Cloud Arena (`cloud.html`):

### How Cloud Streaming Works
- **Headless NVIDIA WebGPU Host (`deploy/gpu-ai/cloud-host.mjs`)**: Runs the native WebGPU engine in headless Chrome (`?cloudHost=1&cleanHud=1&quality=cloudUltra`) on `Xvfb :99`, captures at `1280x720` via FFmpeg (`h264_nvenc` ultra-low-latency hardware encoding on NVIDIA GPUs, with automatic `libx264` fallback), and provides an on-demand MJPEG fallback stream.
- **WebCodecs H.264 + Local Foley (`src/cloud/cloudClient.js`)**: Browser clients connect to `/stream-ws`, decode live H.264 Annex-B Access Units via hardware-accelerated WebCodecs `VideoDecoder` (falling back automatically to JPEG if unsupported), and play Web Audio wet-clay sound effects (`sfx`) locally with zero audio lag.
- **Friend Login & Shared Online Arena**: Open your GPU.ai instance's `app_url` (or `http://localhost:8080/cloud.html` when running locally with `npm run cloud:start`). Enter the instance's HTTP Basic Auth credentials (`app_user` / `app_password` printed at launch), then sign into the **Friend Login** dialog with your **Fighter Nickname** and choose your slot:
  - **Player 1** or **Player 2**: Each friend plays with their own full keyboard (`W/A/S/D`, `H/U/I/L/J/K`, `Space`, `Shift`, `O`), gamepad, or the personal **6-Limb Clay Pad** synced live with their fighter's limb integrity.
  - **Spectator**: Watch the live 60 FPS GPU duel and switch slots anytime via **Lobby / Switch Slot**.
- **Cloud Ultra (16K) vs ⚡ Full Efficiency (1.4K)**: Cloud hosts default to **Cloud Ultra** (`16,384` MLS-MPM clay particles + TinyNeDO v3 neural cloth + raymarched ocean/caustics). Anyone in P1/P2 can toggle **⚡ Full Efficiency (`1,400` particles)** ↔ **🔥 Cloud Ultra (`16K`)** live from the Cloud Arena HUD.

### Provisioning, Booting & Stopping on GPU.ai

```bash
# 1. Dry-run pricing check (inspects 1x container GPU pricing with us-pref region logic; does not bill)
GPUAI_API_KEY=... npm run gpuai:dry-run
# Or specify GPU / duration (1..24 hours) / mode (auto | bootstrap | image):
GPUAI_API_KEY=... node deploy/gpu-ai/launch-gpuai.mjs --gpu rtx_a4000 --hours 2 --region us-pref

# 2. Launch a live GPU.ai cloud streaming instance (prints app_url, app_user, app_password)
GPUAI_API_KEY=... npm run gpuai:launch
# Auto mode verifies whether ghcr.io/jdmiami/kuro-claystorm-gpu:latest is publicly pullable;
# if not yet published/public, it automatically boots GPU.ai's instant-boot CUDA 12.4 image
# with deploy/gpu-ai/bootstrap-and-run.sh and serves a live "Warming Up" status page until ready.

# 3. 1-Command Stop (terminates billing immediately)
GPUAI_API_KEY=... npm run gpuai:stop -- --all
# Or stop a specific instance ID:
GPUAI_API_KEY=... npm run gpuai:stop -- <instance-id>
```

### Testing Cloud Streaming Locally

```bash
# Start server with CLOUD_STREAM=1 (serves index.html at / and Cloud Arena at /cloud or /cloud.html)
npm run cloud:start
```

### Automated GHCR Container Builds

`.github/workflows/publish-gpuai-image.yml` builds and pushes `ghcr.io/jdmiami/kuro-claystorm-gpu:latest` (`linux/amd64`) from `deploy/gpu-ai/Dockerfile` on pushes to `main` (and `workflow_dispatch`). Once published, ensure the package visibility is set to **Public** in GitHub Packages so GPU.ai launches skip bootstrap and boot directly into `start.sh`.
