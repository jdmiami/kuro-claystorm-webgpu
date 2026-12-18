# KURO: CLAYSTORM — Jingdezhen Wet Kaolin Slip (`CLAY-2.5D` WebGL2)

Clothing-free wet-porcelain clay martial fighting game built on a custom zero-dependency **`CLAY-2.5D` WebGL2** engine (*design in 3D, display as a 2D layer* — zero compute shaders, zero NeDO/cloth, universal phone & desktop support, zero external CDNs):

- **Style #04: Jingdezhen Wet Kaolin Slip** — Luminous celadon porcelain (`#E4EFEA`) and jade-kaolin (`#7B9890`) sculpted fighters veined with Ming cobalt (`#1A4E94`), framed inside a sunlit kiln drying yard diorama (`#2A3D3B` damp slate floor).
- **Live 3D-to-2D Relit Sprite Engine (`src/engine/clay25dRenderer.js`)** — Evaluates an athletic 3D analytic SDF (smooth-min tapered torso/limbs, sculpted double-cheek butt, carved eye sockets with cobalt bead eyes, bone-local potter's-wheel throwing rings & veins, raised-rim crater dents, `dentSag` cracks, pinched wet-slip stumps, and *nerikomi* patchwork regrowth) into fixed `RGBA8` MRT 2D sprite layers (`256×320` mobile / `384×448` desktop) at alternating `30Hz` stop-motion cache with `0`-frame impact force-bakes, then dynamically relights them in ONE 2D composite pass with a `256×256` Wet Kaolin MatCap LUT, 2D Sobel depth/zone creases, and skew-projected 2D floor shadows (`≤12` draw calls/frame, `0` compute dispatches).
- **Localized Denting, Same-Spot Collapse & 6-Limb Controls** — Dedicated porcelain buttons for **Head**, **L-Arm**, **R-Arm**, **Butt**, **L-Leg**, and **R-Leg**. Light hits carve wet craters with pushed-up rims; repeated same-spot hits crack & slump limbs into a collapse knockdown; hard charged hits shear rigid-body clay wads (`src/physics/clayDebris25d.js`) onto the courtyard floor. Hold **Down + Guard (`S + Space`)** to vacuum fallen clay into cobalt-marbled *nerikomi* patchwork limbs.
- **Anti-Repetition Tactical AI (`src/combat/clayAi.js`)** — Stale-move/bigram decay ring buffers, outcome UCB1 bandit with failure cooldowns, 4 MAP-Elites playstyle islands (*Sculptor Sniper*, *Morph Bruiser*, *Scavenger Trickster*, *Tempo Disruptor*), and a 10-event player-spam counter-adaptation window.
- **Zero-Graphics Intro Launcher & Cloud GPU Option** — Opens cleanly with zero WebGL2 contexts or shaders compiled until you choose **Play on Browser Engine**, **Full Efficiency**, or **Turn On Cloud GPU & Play** via `/api/gpuai`.

## Quick Start

```bash
# Run locally with built-in zero-dependency HTTP + WebSocket friend lobby server
npm start

# Build zero-CDN standalone single-file HTML bundle
npm run build
```

## Cloud GPU Hosting (`cloud.html` & `deploy/gpu-ai/`)

- `api/gpuai.js` + `deploy/gpu-ai/gpuaiProvisioner.mjs`: Server-side `GPU.ai` provisioning proxy (`GET ?action=status`, `POST action: 'start' | 'stop'`).
- `deploy/gpu-ai/server.mjs`: Local Node host + WebSocket room/stream server.
