/**
 * Native WebGPU Context & Render Target Manager for KURO: CLAYSTORM
 * Supports hardware GPUs (with optional shader-f16/subgroups) and software fallback adapters,
 * manages offscreen HDR scene/clay buffers + depth + shadow map, and records validation errors.
 */

export async function createGpuContext(canvas) {
  if (!navigator.gpu) {
    throw new Error(
      'WebGPU is unavailable in this browser. Open KURO: CLAYSTORM in Chrome 113+, Edge 113+, or Safari 18+ on HTTPS or localhost.'
    );
  }

  let adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    adapter = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
  }
  if (!adapter) {
    throw new Error('No compatible WebGPU adapter found on this device.');
  }

  const hasF16 = adapter.features.has('shader-f16');
  const hasSubgroups = hasF16 && adapter.features.has('subgroups');
  const requiredFeatures = [];
  if (hasF16) requiredFeatures.push('shader-f16');
  if (hasSubgroups) requiredFeatures.push('subgroups');

  const maxStorage = Math.min(adapter.limits.maxStorageBuffersPerShaderStage || 8, 10);
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: {
      maxStorageBuffersPerShaderStage: maxStorage,
    },
  });

  const gpuErrors = [];
  device.addEventListener('uncapturederror', (ev) => {
    const msg = ev?.error?.message || String(ev);
    gpuErrors.push(msg);
    if (gpuErrors.length > 32) gpuErrors.shift();
    console.error('[WebGPU uncapturederror]', msg);
  });

  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new Error('Failed to acquire WebGPU canvas rendering context.');
  }

  const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format: presentationFormat,
    alphaMode: 'opaque',
  });

  const isFallback =
    Boolean(adapter.isFallbackAdapter) ||
    /swiftshader|llvmpipe|lavapipe|software/i.test(
      `${adapter.info?.vendor || ''} ${adapter.info?.architecture || ''} ${adapter.info?.description || ''}`
    );

  const state = {
    adapter,
    device,
    context,
    presentationFormat,
    hasF16,
    hasSubgroups,
    isFallback,
    adapterInfo: {
      vendor: adapter.info?.vendor || 'unknown',
      architecture: adapter.info?.architecture || 'unknown',
      description: adapter.info?.description || '',
    },
    width: 1,
    height: 1,
    dpr: 1,
    shadowSize: isFallback ? 512 : 1024,
    targets: null,
    gpuErrors,
  };

  function destroyTargets() {
    if (!state.targets) return;
    const t = state.targets;
    t.sceneColor?.destroy();
    t.sceneDepth?.destroy();
    t.clayDepthA?.destroy();
    t.clayDepthB?.destroy();
    t.clayColorA?.destroy();
    t.clayColorB?.destroy();
    t.clayZBuf?.destroy();
    t.shadowDepth?.destroy();
    t.postOutput?.destroy();
    state.targets = null;
  }

  function allocateTargets(w, h) {
    destroyTargets();
    const safeW = Math.max(1, Math.floor(w));
    const safeH = Math.max(1, Math.floor(h));
    state.width = safeW;
    state.height = safeH;

    const mkColor = (label, format = 'rgba16float') =>
      device.createTexture({
        label,
        size: [safeW, safeH],
        format,
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_SRC,
      });

    const sceneColor = mkColor('sceneColor', 'rgba16float');
    const sceneDepth = device.createTexture({
      label: 'sceneDepth',
      size: [safeW, safeH],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    // Clay blobby metaball pre-pass & ping-pong bilateral depth/color smoothing targets
    const clayDepthA = mkColor('clayDepthA', 'rgba16float');
    const clayDepthB = mkColor('clayDepthB', 'rgba16float');
    const clayColorA = mkColor('clayColorA', 'rgba16float');
    const clayColorB = mkColor('clayColorB', 'rgba16float');
    const clayZBuf = device.createTexture({
      label: 'clayZBuf',
      size: [safeW, safeH],
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    const shadowDepth = device.createTexture({
      label: 'shadowDepth',
      size: [state.shadowSize, state.shadowSize],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const postOutput = device.createTexture({
      label: 'postOutput',
      size: [safeW, safeH],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });

    state.targets = {
      sceneColor,
      sceneColorView: sceneColor.createView(),
      sceneDepth,
      sceneDepthView: sceneDepth.createView(),
      clayDepthA,
      clayDepthAView: clayDepthA.createView(),
      clayDepthB,
      clayDepthBView: clayDepthB.createView(),
      clayColorA,
      clayColorAView: clayColorA.createView(),
      clayColorB,
      clayColorBView: clayColorB.createView(),
      clayZBuf,
      clayZBufView: clayZBuf.createView(),
      shadowDepth,
      shadowDepthView: shadowDepth.createView(),
      postOutput,
      postOutputView: postOutput.createView(),
    };
  }

  const isMobileHandset =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0)) &&
    Math.min(window.innerWidth || 9999, window.innerHeight || 9999) <= 460;

  let efficiencyMode = false;
  let resolutionOverride = null;

  function configureSwapchain() {
    context.configure({
      device,
      format: presentationFormat,
      alphaMode: 'opaque',
    });
  }

  function resize(cssW, cssH, dpr = 1) {
    const isNarrowTouch =
      (isMobileHandset || (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches)) &&
      Math.min(cssW || 9999, cssH || 9999) <= 460;
    const capDpr = efficiencyMode
      ? Math.min(dpr, isNarrowTouch ? 0.75 : 0.72)
      : state.isFallback
        ? Math.min(dpr, 1.0)
        : Math.min(dpr, isNarrowTouch ? 1.5 : 1.75);
    const pxW = resolutionOverride ? resolutionOverride.w : Math.max(1, Math.floor(cssW * capDpr));
    const pxH = resolutionOverride ? resolutionOverride.h : Math.max(1, Math.floor(cssH * capDpr));
    if (canvas.width !== pxW || canvas.height !== pxH || !state.targets) {
      canvas.width = pxW;
      canvas.height = pxH;
      state.dpr = resolutionOverride ? 1 : capDpr;
      configureSwapchain();
      allocateTargets(pxW, pxH);
      return true;
    }
    return false;
  }

  function setResolutionOverride(w, h) {
    const nextW = Number(w);
    const nextH = Number(h);
    if (nextW > 0 && nextH > 0) {
      resolutionOverride = { w: Math.max(1, Math.floor(nextW)), h: Math.max(1, Math.floor(nextH)) };
      canvas.width = 0;
      return resize(resolutionOverride.w, resolutionOverride.h, 1);
    }
    resolutionOverride = null;
    if (typeof window !== 'undefined') {
      canvas.width = 0;
      return resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    }
    return false;
  }

  function setEfficiencyMode(enabled, cssW, cssH, dpr = 1) {
    const next = Boolean(enabled);
    if (efficiencyMode === next) return false;
    efficiencyMode = next;
    state.shadowSize = efficiencyMode || state.isFallback ? 512 : 1024;
    if ((cssW && cssH) || resolutionOverride) {
      // Force target reallocation at new DPR & shadow size
      canvas.width = 0;
      resize(cssW || resolutionOverride.w, cssH || resolutionOverride.h, dpr);
    }
    return true;
  }

  async function readPostPixels(sampleWidth = 320, sampleHeight = 180) {
    const w = state.width;
    const h = state.height;
    const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * h,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: state.targets.postOutput }, { buffer: readBuf, bytesPerRow }, [w, h]);
    device.queue.submit([enc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const mapped = new Uint8Array(readBuf.getMappedRange());
    const out = new Uint8Array(sampleWidth * sampleHeight * 4);
    for (let y = 0; y < sampleHeight; y++) {
      const sy = Math.min(h - 1, Math.floor((y * h) / sampleHeight));
      const rowOff = sy * bytesPerRow;
      for (let x = 0; x < sampleWidth; x++) {
        const sx = Math.min(w - 1, Math.floor((x * w) / sampleWidth));
        const si = rowOff + sx * 4;
        const di = (y * sampleWidth + x) * 4;
        out[di] = mapped[si];
        out[di + 1] = mapped[si + 1];
        out[di + 2] = mapped[si + 2];
        out[di + 3] = 255;
      }
    }
    readBuf.unmap();
    readBuf.destroy();
    return { width: sampleWidth, height: sampleHeight, rgba: Array.from(out) };
  }

  allocateTargets(Math.max(1, canvas.width || 1280), Math.max(1, canvas.height || 720));

  return {
    ...state,
    isMobileHandset,
    get width() { return state.width; },
    get height() { return state.height; },
    get shadowSize() { return state.shadowSize; },
    get targets() { return state.targets; },
    get efficiencyMode() { return efficiencyMode; },
    get gpuErrorCount() { return gpuErrors.length; },
    get gpuErrors() { return gpuErrors; },
    resize,
    setResolutionOverride,
    setEfficiencyMode,
    readPostPixels,
    getCurrentTextureView() {
      try {
        return context.getCurrentTexture().createView();
      } catch {
        configureSwapchain();
        return context.getCurrentTexture().createView();
      }
    },
    dispose() {
      destroyTargets();
      device.destroy();
    },
  };
}
