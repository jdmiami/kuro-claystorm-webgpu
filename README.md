# KURO: CLAYSTORM (Native WebGPU + NVIDIA TinyNeDO v3)

Stop-motion 3D clay martial fighting game built on **pure WebGPU** (zero WebGL2, zero external CDNs):

- **Pure GPU WGSL MLS-MPM Clay Fighters** — Every warrior is simulated as elastoplastic clay particles with screen-space bilateral curvature-flow metaball skinning.
- **Vendored NVIDIA NeDO / TinyNeDO v3 Neural Cloth** — Real 3-level V-cycle neural cloth garments (`wrong-nebula/tinyNeDO`, Apache-2.0) with bone-pinned haori tunics, billowing obi sashes, live Silk/Linen/Heavy Gi weaves, clay-splatter staining, and limp sleeve collapse on dismemberment.
- **Localized Dismemberment & 6-Limb Controls** — Dedicated sculpted buttons for **Head**, **L-Arm**, **R-Arm**, **Butt**, **L-Leg**, and **R-Leg**. Hold any limb to inflate a clay-morph attack (Mallet Fist, Bowling-Ball Headbutt, Sumo Pancake Butt Slam, Meteor Butt Drop). Lose 1 leg → Hop; lose 2 legs → Butt-Scoot; hold **Down + Guard (`S + Space`)** over fallen clay to vacuum enemy or friendly chunks into **multicolor patchwork regrown limbs**.
- **1-Click `⚡ Full Efficiency` Mode** — Click **⚡ Full Efficiency** in the top bar or title screen (or open with `?efficiency=1`) to instantly switch to the ultra-lean WebGPU fast path (1,400 MPM particles, 1-substep MPM + TinyNeDO v3, 0.72× DPR, analytical ocean plane, zero post bloom) for smooth 60 FPS on laptops and integrated GPUs.

## Quick Start

```bash
# Run locally with built-in zero-dependency HTTP + WebSocket friend lobby server
npm start
# Open http://localhost:8080 (or http://localhost:8080/?efficiency=1)

# Build zero-CDN standalone single-file HTML bundle
npm run build
```

## GPU.ai Cloud Deployment Readiness (`deploy/gpu-ai/`)

The repository includes a ready-to-build GPU.ai container and safe dry-run provisioning script targeting `https://api.gpu.ai/v1/instances`:

- `deploy/gpu-ai/server.mjs` — Zero-dependency Node 22 HTTP + RFC 6455 WebSocket (`/ws`) friend room relay & `/health` endpoint.
- `deploy/gpu-ai/Dockerfile` — Built on GPU.ai's certified CUDA 12.4 image (`ghcr.io/gpuai-dev/base-cuda124:2026-11`).
- `deploy/gpu-ai/launch-gpuai.mjs` — Dry-run pricing inspector & safe instance launcher with `auto_terminate_hours`.

```bash
# Preview cheapest GPU.ai offering & launch payload (does not bill)
GPUAI_API_KEY=... node deploy/gpu-ai/launch-gpuai.mjs --gpu rtx_a4000 --hours 2

# Launch when ready with your pushed container image
GPUAI_API_KEY=... node deploy/gpu-ai/launch-gpuai.mjs --launch --gpu rtx_a4000 --hours 2 --image ghcr.io/<user>/kuro-claystorm:latest
```
