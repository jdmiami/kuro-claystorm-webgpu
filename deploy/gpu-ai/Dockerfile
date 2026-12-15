# KURO: CLAYSTORM — Cloud-Rendered WebGPU + NVIDIA NVENC Streaming Container
# Built on GPU.ai's certified CUDA 12.4 base image (Ubuntu 22.04, x86_64) for instant-boot support.
# Runs headless Chrome WebGPU on Xvfb :99, captures via FFmpeg (h264_nvenc / libx264 fallback),
# and streams WebCodecs H.264 + 60Hz controls + WebSocket friend lobby on port 8080.

FROM ghcr.io/gpuai-dev/base-cuda124:2026-11

ENV DEBIAN_FRONTEND=noninteractive
ENV PORT=8080
ENV HOST=0.0.0.0
ENV CLOUD_STREAM=1
ENV CLOUD_DEFAULT=1
ENV NVIDIA_DRIVER_CAPABILITIES=all

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    xvfb \
    ffmpeg \
    libvulkan1 \
    vulkan-tools \
    mesa-vulkan-drivers \
    libegl1 \
    libgl1 \
    libnss3 \
    libgbm1 \
    libasound2 \
    fonts-liberation \
  && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o /tmp/google-chrome-stable_current_amd64.deb \
  && (dpkg -i /tmp/google-chrome-stable_current_amd64.deb || true) \
  && apt-get install -f -y --no-install-recommends \
  && rm -f /tmp/google-chrome-stable_current_amd64.deb \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY index.html cloud.html package.json vercel.json ./
COPY src ./src
COPY vendor ./vendor
COPY deploy/gpu-ai ./deploy/gpu-ai
RUN chmod +x /app/deploy/gpu-ai/*.sh 2>/dev/null || true

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/health || exit 1

CMD ["bash", "/app/deploy/gpu-ai/start.sh"]
