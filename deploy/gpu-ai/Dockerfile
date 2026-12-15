# KURO: CLAYSTORM — Lean GPU.ai Ready Container
# Uses GPU.ai's certified CUDA 12.4 base image so it launches with instant-boot support
# and can host the WebGPU game + WebSocket friend lobby (and optional headless Vulkan/WebRTC streaming).

FROM ghcr.io/gpuai-dev/base-cuda124:2026-11

ENV DEBIAN_FRONTEND=noninteractive
ENV PORT=8080
ENV HOST=0.0.0.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
  && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY index.html package.json vercel.json ./
COPY src ./src
COPY vendor ./vendor
COPY deploy/gpu-ai/server.mjs ./deploy/gpu-ai/server.mjs

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1

CMD ["node", "deploy/gpu-ai/server.mjs"]
