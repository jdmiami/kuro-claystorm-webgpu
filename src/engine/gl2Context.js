/**
 * Pure Zero-Dependency WebGL2 Context & RGBA8 MRT Manager for CLAY-2.5D Engine
 * Runs universally on ~98–99% of phones, tablets, Chromebooks & desktops
 * with zero compute shaders and zero float-render-target extension requirements.
 */

export function createGl2Context(canvas, opts = {}) {
  const attrs = {
    antialias: false,
    alpha: false,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: false,
  };

  let gl = canvas.getContext('webgl2', attrs);
  if (!gl) {
    throw new Error(
      'WebGL2 is unavailable in this browser. Please open KURO: CLAYSTORM in a modern browser (Safari, Chrome, Edge, or Firefox).'
    );
  }

  let vendor = 'unknown';
  let renderer = 'unknown';
  try {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      vendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || 'unknown');
      renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'unknown');
    } else {
      vendor = String(gl.getParameter(gl.VENDOR) || 'unknown');
      renderer = String(gl.getParameter(gl.RENDERER) || 'unknown');
    }
  } catch {}

  const isFallback = /swiftshader|llvmpipe|lavapipe|software/i.test(`${vendor} ${renderer}`);
  const isMobileHandset =
    typeof window !== 'undefined' &&
    Boolean(
      window.matchMedia?.('(pointer: coarse)').matches ||
      /iphone|ipad|ipod|android/i.test(navigator.userAgent || '')
    );

  let efficiencyMode = Boolean(opts.efficiencyMode);
  let width = 1280;
  let height = 720;
  let dpr = 1;
  let glErrorCount = 0;
  const glErrors = [];
  let drawCallsThisFrame = 0;

  function recordError(msg) {
    glErrorCount += 1;
    glErrors.push(msg);
    if (glErrors.length > 32) glErrors.shift();
    console.error('[CLAY-2.5D WebGL2]', msg);
  }

  function checkErrors(label = 'frame') {
    let err = gl.getError();
    while (err !== gl.NO_ERROR) {
      recordError(`${label}: GL error 0x${err.toString(16)}`);
      err = gl.getError();
    }
  }

  function compileShader(type, src, label) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh) || 'unknown shader error';
      gl.deleteShader(sh);
      recordError(`Shader compile failed (${label}): ${info}`);
      throw new Error(`Shader compile failed (${label}): ${info}`);
    }
    return sh;
  }

  function createProgram(vsSrc, fsSrc, label = 'program') {
    const vs = compileShader(gl.VERTEX_SHADER, vsSrc, `${label}.vs`);
    const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc, `${label}.fs`);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog) || 'unknown link error';
      gl.deleteProgram(prog);
      recordError(`Program link failed (${label}): ${info}`);
      throw new Error(`Program link failed (${label}): ${info}`);
    }
    return prog;
  }

  function createTexture2D(w, h, sourceOrData = null, options = {}) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const filterMin = options.filterMin ?? gl.LINEAR;
    const filterMag = options.filterMag ?? gl.LINEAR;
    const wrapS = options.wrapS ?? gl.CLAMP_TO_EDGE;
    const wrapT = options.wrapT ?? gl.CLAMP_TO_EDGE;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filterMin);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filterMag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);

    if (sourceOrData && (sourceOrData instanceof HTMLCanvasElement || sourceOrData instanceof ImageData || (typeof OffscreenCanvas !== 'undefined' && sourceOrData instanceof OffscreenCanvas))) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, options.flipY ? 1 : 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, sourceOrData);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceOrData || null);
    }

    if (options.mipmap) {
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  function createFighterFbo(fboW, fboH) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

    // RT0: albedo.rgb + wetness (a)
    const rt0 = createTexture2D(fboW, fboH, null, { filterMin: gl.LINEAR, filterMag: gl.LINEAR });
    // RT1: octNormal.rg + cavityAO (b) + coverageAlpha (a)
    const rt1 = createTexture2D(fboW, fboH, null, { filterMin: gl.LINEAR, filterMag: gl.LINEAR });
    // RT2: packedDepth16.rg + crack/morphGlow (b) + fighterZoneID (a) — NEAREST prevents ID bleed!
    const rt2 = createTexture2D(fboW, fboH, null, { filterMin: gl.NEAREST, filterMag: gl.NEAREST });

    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt0, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, rt1, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, rt2, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);

    const depthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, fboW, fboH);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      recordError(`Fighter MRT FBO incomplete: 0x${status.toString(16)}`);
      throw new Error(`Fighter MRT FBO incomplete: 0x${status.toString(16)}`);
    }

    return {
      fbo,
      rt0,
      rt1,
      rt2,
      depthRb,
      width: fboW,
      height: fboH,
      destroy() {
        gl.deleteTexture(rt0);
        gl.deleteTexture(rt1);
        gl.deleteTexture(rt2);
        gl.deleteRenderbuffer(depthRb);
        gl.deleteFramebuffer(fbo);
      },
    };
  }

  function resize(cssW, cssH, rawDpr = 1) {
    const safeCssW = Math.max(1, Math.floor(cssW || 1280));
    const safeCssH = Math.max(1, Math.floor(cssH || 720));
    const maxDpr = efficiencyMode ? 1.0 : (isMobileHandset ? 1.5 : (isFallback ? 1.0 : 1.75));
    const effScale = efficiencyMode ? 0.80 : 1.0;
    const targetDpr = Math.min(Math.max(rawDpr || 1, 1), maxDpr) * effScale;

    const nextW = Math.max(1, Math.min(2560, Math.round(safeCssW * targetDpr)));
    const nextH = Math.max(1, Math.min(1440, Math.round(safeCssH * targetDpr)));

    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW;
      canvas.height = nextH;
    }
    width = nextW;
    height = nextH;
    dpr = targetDpr;
    gl.viewport(0, 0, width, height);
    return true;
  }

  function getSpriteResolution() {
    if (efficiencyMode || isMobileHandset || isFallback) {
      return { w: 288, h: 352 };
    }
    return { w: 416, h: 480 };
  }

  function setEfficiencyMode(enabled, cssW, cssH, rawDpr = 1) {
    const next = Boolean(enabled);
    if (efficiencyMode === next) return false;
    efficiencyMode = next;
    resize(cssW || canvas.clientWidth || 1280, cssH || canvas.clientHeight || 720, rawDpr);
    return true;
  }

  function readCanvasPixels(sampleW = 640, sampleH = 360) {
    const w = width;
    const h = height;
    const buf = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);

    const sw = Math.max(1, Math.floor(sampleW));
    const sh = Math.max(1, Math.floor(sampleH));
    const out = new Uint8Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      // Flip Y from WebGL bottom-origin to standard image top-origin
      const sy = Math.min(h - 1, Math.floor(((sh - 1 - y) * h) / sh));
      const rowOff = sy * w * 4;
      for (let x = 0; x < sw; x++) {
        const sx = Math.min(w - 1, Math.floor((x * w) / sw));
        const si = rowOff + sx * 4;
        const di = (y * sw + x) * 4;
        out[di] = buf[si];
        out[di + 1] = buf[si + 1];
        out[di + 2] = buf[si + 2];
        out[di + 3] = 255;
      }
    }
    return { width: sw, height: sh, rgba: Array.from(out) };
  }

  function beginFrameStats() {
    drawCallsThisFrame = 0;
  }

  function trackDrawCall(count = 1) {
    drawCallsThisFrame += count;
  }

  return {
    gl,
    canvas,
    isFallback,
    isMobileHandset,
    adapterInfo: { vendor, renderer, description: renderer },
    get width() { return width; },
    get height() { return height; },
    get dpr() { return dpr; },
    get efficiencyMode() { return efficiencyMode; },
    get glErrorCount() { return glErrorCount; },
    get glErrors() { return [...glErrors]; },
    get drawCallsThisFrame() { return drawCallsThisFrame; },
    createProgram,
    createTexture2D,
    createFighterFbo,
    resize,
    getSpriteResolution,
    setEfficiencyMode,
    readCanvasPixels,
    checkErrors,
    beginFrameStats,
    trackDrawCall,
  };
}
