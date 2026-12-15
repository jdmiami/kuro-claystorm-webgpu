/**
 * KURO: CLAYSTORM — Headless GPU Cloud Host Manager
 * Manages Xvfb (:99), Chrome WebGPU rendering ladder, NVIDIA NVENC / x264 H.264 pipe,
 * and lazy on-demand MJPEG stream when CLOUD_STREAM === '1'.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createAnnexBParser, createMjpegParser, packVideoFrame } from './stream-parser.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const CHROME_PROFILE_DIR = '/tmp/kuro-chrome-profile';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function commandExists(bin) {
  if (!bin) return null;
  if (bin.includes('/')) {
    try {
      await fs.promises.access(bin, fs.constants.X_OK);
      return bin;
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync('which', [bin], { timeout: 2000 });
    const p = stdout.trim().split('\n')[0];
    return p || null;
  } catch {
    return null;
  }
}

function findPlaywrightChrome(baseDir, maxDepth = 4) {
  if (!baseDir || maxDepth < 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return null;
  }
  // Prefer newest revision directories first
  entries.sort((a, b) => b.name.localeCompare(a.name));
  for (const entry of entries) {
    const full = path.join(baseDir, entry.name);
    if (entry.isFile() && entry.name === 'chrome') {
      try {
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {
        // ignore non-executable
      }
    } else if (entry.isDirectory() && maxDepth > 0) {
      const found = findPlaywrightChrome(full, maxDepth - 1);
      if (found) return found;
    }
  }
  return null;
}

async function discoverChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    'google-chrome-stable',
    'google-chrome',
    'chromium',
    'chromium-browser',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ].filter(Boolean);

  for (const cand of candidates) {
    const found = await commandExists(cand);
    if (found) return found;
  }

  const pwDirs = [
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    '/root/.cache/ms-playwright',
    '/ms-playwright',
  ];
  for (const dir of pwDirs) {
    const found = findPlaywrightChrome(dir, 4);
    if (found) return found;
  }
  return null;
}

export async function queryNvidiaSmi() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,utilization.gpu', '--format=csv,noheader'],
      { timeout: 2500 }
    );
    const line = stdout.trim().split('\n')[0];
    if (!line) return null;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 4) {
      return { name: parts[0] || 'NVIDIA GPU', memoryTotal: '', memoryUsed: '', utilizationGpu: '' };
    }
    return {
      name: parts[0],
      memoryTotal: parts[1],
      memoryUsed: parts[2],
      utilizationGpu: parts[3],
      memoryTotalMb: parseFloat(parts[1]) || 0,
      memoryUsedMb: parseFloat(parts[2]) || 0,
      utilizationPct: parseFloat(parts[3]) || 0,
    };
  } catch {
    return null;
  }
}

async function probeNvenc(ffmpegBin) {
  const presets = [
    { label: 'nvenc-p1-ull', args: ['-preset', 'p1', '-tune', 'ull', '-zerolatency', '1'] },
    { label: 'nvenc-llhp', args: ['-preset', 'llhp', '-zerolatency', '1'] },
  ];
  for (const p of presets) {
    try {
      await execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel', 'error',
          '-f', 'lavfi',
          '-i', 'nullsrc=s=256x256:d=0.1',
          '-c:v', 'h264_nvenc',
          ...p.args,
          '-f', 'null',
          '-',
        ],
        { timeout: 5000 }
      );
      return p;
    } catch {
      // try next preset
    }
  }
  return null;
}

function killChild(proc, name = 'child') {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }, 1000);
  timer.unref?.();
  proc.once('exit', () => clearTimeout(timer));
}

export function createCloudHost({ port = 8080, onVideoPacket, onCodecChange } = {}) {
  const enabled = process.env.CLOUD_STREAM === '1';
  const width = Number(process.env.STREAM_WIDTH) || DEFAULT_WIDTH;
  const height = Number(process.env.STREAM_HEIGHT) || DEFAULT_HEIGHT;
  const display = process.env.CLOUD_DISPLAY || ':99';
  const dispNum = display.replace(/^:/, '').split('.')[0] || '99';

  let running = false;
  let stopping = false;
  let xvfbProc = null;
  let chromeProc = null;
  let h264Proc = null;
  let mjpegProc = null;
  let ffmpegBin = null;
  let chromeBin = null;

  let gpuDetected = false;
  let gpuName = enabled ? 'Probing GPU...' : 'Disabled';
  let cachedGpuStats = null;
  let lastGpuQueryAt = 0;

  let fps = Number(process.env.STREAM_FPS) || 60;
  let encoder = 'none';
  let codec = 'avc1.42e01f';
  let frameSeq = 0;
  let jpegSeq = 0;
  let measuredFps = 0;
  let fpsCount = 0;
  let fpsWindowStart = Date.now();

  let hasVideo = false;
  let mjpegSupported = false;
  let jpegClientCount = 0;
  let lastKeyframePacket = null;
  let chromeAttempt = 'none';
  let hostBootStage = enabled ? 'starting' : 'disabled';

  let hostConnectWaiters = [];
  let hostWsConnected = false;

  const h264Parser = createAnnexBParser({
    onCodecString(nextCodec) {
      codec = nextCodec;
      onCodecChange?.(codec);
    },
    onAccessUnit({ isKeyframe, data }) {
      frameSeq = (frameSeq + 1) >>> 0;
      hasVideo = true;
      const now = Date.now();
      fpsCount += 1;
      const elapsed = now - fpsWindowStart;
      if (elapsed >= 1000) {
        measuredFps = Math.round((fpsCount * 1000) / elapsed);
        fpsCount = 0;
        fpsWindowStart = now;
      }
      const packet = packVideoFrame(1, isKeyframe, frameSeq, now, data);
      if (isKeyframe) {
        lastKeyframePacket = packet;
      }
      onVideoPacket?.({ packet, packetType: 1, isKeyframe, seq: frameSeq });
    },
  });

  const mjpegParser = createMjpegParser({
    onFrame(jpegBuf) {
      jpegSeq = (jpegSeq + 1) >>> 0;
      const packet = packVideoFrame(2, true, jpegSeq, Date.now(), jpegBuf);
      onVideoPacket?.({ packet, packetType: 2, isKeyframe: true, seq: jpegSeq });
    },
  });

  function notifyHostConnected(connected = true) {
    hostWsConnected = Boolean(connected);
    if (connected) {
      hostBootStage = 'ready';
      const waiters = hostConnectWaiters.splice(0);
      for (const w of waiters) w(true);
    }
  }

  function waitForHostOrExit(proc, timeoutMs = 12000) {
    if (hostWsConnected) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        proc.off('exit', onExit);
        hostConnectWaiters = hostConnectWaiters.filter((fn) => fn !== onConnect);
        resolve(ok);
      };
      const onConnect = () => finish(true);
      const onExit = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      hostConnectWaiters.push(onConnect);
      proc.once('exit', onExit);
    });
  }

  async function startXvfb() {
    const xvfbBin = await commandExists('Xvfb');
    if (!xvfbBin) {
      throw new Error('Xvfb binary not found in PATH.');
    }
    const lockFile = `/tmp/.X${dispNum}-lock`;
    const sockFile = `/tmp/.X11-unix/X${dispNum}`;
    fs.rmSync(lockFile, { force: true });
    fs.rmSync(sockFile, { force: true });

    xvfbProc = spawn(
      xvfbBin,
      [display, '-screen', '0', `${width}x${height}x24`, '-ac', '+extension', 'GLX', '+render', '-noreset'],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    xvfbProc.stderr?.on('data', (d) => {
      const msg = d.toString().trim();
      if (msg) console.error(`[Xvfb] ${msg}`);
    });
    xvfbProc.once('exit', (code, sig) => {
      if (!stopping) {
        console.error(`[cloud-host] Xvfb exited unexpectedly (code=${code}, sig=${sig})`);
      }
    });

    // Wait up to 3s for X11 Unix socket to appear
    for (let i = 0; i < 30; i++) {
      if (fs.existsSync(sockFile) || xvfbProc.exitCode !== null) break;
      await sleep(100);
    }
    if (xvfbProc.exitCode !== null) {
      throw new Error(`Xvfb exited prematurely with code ${xvfbProc.exitCode}`);
    }
    console.log(`[cloud-host] Xvfb ready on DISPLAY=${display} (${width}x${height})`);
  }

  async function startH264Capture() {
    if (!ffmpegBin) {
      console.warn('[cloud-host] ffmpeg not found; video stream disabled.');
      encoder = 'none';
      return;
    }

    const nvenc = await probeNvenc(ffmpegBin);
    let args;
    if (nvenc) {
      encoder = `h264_nvenc (${nvenc.label})`;
      args = [
        '-loglevel', 'error',
        '-f', 'x11grab',
        '-framerate', String(fps),
        '-video_size', `${width}x${height}`,
        '-draw_mouse', '0',
        '-i', display,
        '-c:v', 'h264_nvenc',
        ...nvenc.args,
        '-rc', 'cbr',
        '-b:v', '4500k',
        '-maxrate', '5500k',
        '-bufsize', '1500k',
        '-g', '30',
        '-forced-idr', '1',
        '-bf', '0',
        '-pix_fmt', 'yuv420p',
        '-profile:v', 'baseline',
        '-f', 'h264',
        'pipe:1',
      ];
    } else {
      encoder = 'libx264';
      args = [
        '-loglevel', 'error',
        '-f', 'x11grab',
        '-framerate', String(fps),
        '-video_size', `${width}x${height}`,
        '-draw_mouse', '0',
        '-i', display,
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-tune', 'zerolatency',
        '-b:v', '3000k',
        '-g', '30',
        '-bf', '0',
        '-x264-params', 'repeat-headers=1:keyint=30:min-keyint=30:scenecut=0',
        '-pix_fmt', 'yuv420p',
        '-profile:v', 'baseline',
        '-f', 'h264',
        'pipe:1',
      ];
    }

    h264Parser.reset();
    h264Proc = spawn(ffmpegBin, args, {
      env: { ...process.env, DISPLAY: display },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    h264Proc.stdout.on('data', (chunk) => {
      h264Parser.push(chunk);
    });
    h264Proc.stderr.on('data', (d) => {
      const msg = d.toString().trim();
      if (msg) console.error(`[ffmpeg-h264] ${msg}`);
    });
    h264Proc.once('exit', (code, sig) => {
      h264Parser.flush();
      if (!stopping && running) {
        console.warn(`[cloud-host] H.264 ffmpeg exited (code=${code}, sig=${sig}); restarting in 1s`);
        setTimeout(() => {
          if (!stopping && running) startH264Capture().catch(() => {});
        }, 1000).unref?.();
      }
    });
    console.log(`[cloud-host] H.264 capture active via ${encoder} @ ${width}x${height} ${fps}fps`);
  }

  function startMjpegCapture() {
    if (!enabled || !running || stopping || !ffmpegBin || mjpegProc) return;
    mjpegParser.reset();
    const args = [
      '-loglevel', 'error',
      '-f', 'x11grab',
      '-framerate', '24',
      '-video_size', `${width}x${height}`,
      '-draw_mouse', '0',
      '-i', display,
      '-vf', 'scale=960:540',
      '-c:v', 'mjpeg',
      '-q:v', '7',
      '-f', 'mjpeg',
      'pipe:1',
    ];
    mjpegProc = spawn(ffmpegBin, args, {
      env: { ...process.env, DISPLAY: display },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    mjpegProc.stdout.on('data', (chunk) => {
      mjpegParser.push(chunk);
    });
    mjpegProc.stderr.on('data', (d) => {
      const msg = d.toString().trim();
      if (msg) console.error(`[ffmpeg-mjpeg] ${msg}`);
    });
    mjpegProc.once('exit', () => {
      mjpegProc = null;
      if (!stopping && running && jpegClientCount > 0) {
        setTimeout(() => {
          if (!stopping && running && jpegClientCount > 0) startMjpegCapture();
        }, 1000).unref?.();
      }
    });
    console.log('[cloud-host] On-demand MJPEG capture started (960x540 @ 24fps)');
  }

  function stopMjpegCapture() {
    if (!mjpegProc) return;
    const proc = mjpegProc;
    mjpegProc = null;
    killChild(proc, 'ffmpeg-mjpeg');
    mjpegParser.reset();
    console.log('[cloud-host] On-demand MJPEG capture stopped (0 jpeg clients)');
  }

  function setJpegClientCount(count) {
    jpegClientCount = Math.max(0, Number(count) || 0);
    if (!enabled || !running || stopping) return;
    if (jpegClientCount > 0 && !mjpegProc && mjpegSupported) {
      startMjpegCapture();
    } else if (jpegClientCount === 0 && mjpegProc) {
      stopMjpegCapture();
    }
  }

  async function launchChromeLadder() {
    chromeBin = await discoverChrome();
    if (!chromeBin) {
      console.error('[cloud-host] Chrome/Chromium binary not found; headless game host cannot launch.');
      hostBootStage = 'no-chrome';
      return;
    }

    const targetUrl = `http://127.0.0.1:${port}/index.html?cloudHost=1&cleanHud=1&quality=cloudUltra`;
    const baseCommon = [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      '--hide-scrollbars',
      '--mute-audio',
      `--user-data-dir=${CHROME_PROFILE_DIR}`,
    ];

    const attempts = [];
    if (gpuDetected) {
      attempts.push({
        name: 'vulkan-nvidia',
        flags: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--kiosk',
          `--window-size=${width},${height}`,
          '--window-position=0,0',
          '--enable-unsafe-webgpu',
          '--enable-features=Vulkan',
          '--use-vulkan=vulkan',
          '--use-gl=angle',
          '--use-angle=vulkan',
          '--ignore-gpu-blocklist',
          '--autoplay-policy=no-user-gesture-required',
          '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding',
          '--disable-gpu-vsync',
          ...baseCommon,
        ],
      });
    }
    attempts.push({
      name: 'angle-gl',
      flags: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--kiosk',
        `--window-size=${width},${height}`,
        '--window-position=0,0',
        '--enable-unsafe-webgpu',
        '--use-gl=angle',
        '--use-angle=gl',
        '--ignore-gpu-blocklist',
        '--autoplay-policy=no-user-gesture-required',
        ...baseCommon,
      ],
    });
    attempts.push({
      name: 'swiftshader-cpu',
      flags: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--kiosk',
        `--window-size=${width},${height}`,
        '--window-position=0,0',
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--ignore-gpu-blocklist',
        ...baseCommon,
      ],
    });

    for (const attempt of attempts) {
      if (stopping) return;
      chromeAttempt = attempt.name;
      hostWsConnected = false;
      fs.rmSync(CHROME_PROFILE_DIR, { recursive: true, force: true });

      console.log(`[cloud-host] Launching Chrome (${attempt.name}) -> ${targetUrl}`);
      chromeProc = spawn(chromeBin, [...attempt.flags, targetUrl], {
        env: { ...process.env, DISPLAY: display },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      chromeProc.stderr?.on('data', (d) => {
        const line = d.toString().trim();
        if (line && /error|fatal|webgpu|vulkan/i.test(line)) {
          console.error(`[chrome:${attempt.name}] ${line.slice(0, 300)}`);
        }
      });

      const ok = await waitForHostOrExit(chromeProc, 12000);
      if (ok) {
        console.log(`[cloud-host] Headless WebGPU host connected via ${attempt.name}`);
        chromeProc.once('exit', (code, sig) => {
          if (!stopping && running) {
            console.warn(`[cloud-host] Chrome exited unexpectedly (code=${code}, sig=${sig})`);
          }
        });
        return;
      }

      console.warn(`[cloud-host] Attempt ${attempt.name} did not connect /host-ws within 12s; advancing fallback ladder.`);
      const failedProc = chromeProc;
      chromeProc = null;
      killChild(failedProc, 'chrome');
      await sleep(300);
    }

    hostBootStage = 'failed';
    console.error('[cloud-host] All Chrome WebGPU ladder attempts failed to connect /host-ws.');
  }

  async function start() {
    if (!enabled || running) return;
    running = true;
    stopping = false;
    hostBootStage = 'probing';

    cachedGpuStats = await queryNvidiaSmi();
    lastGpuQueryAt = Date.now();
    gpuDetected = Boolean(cachedGpuStats?.name);
    gpuName = cachedGpuStats?.name || 'CPU / SwiftShader';
    fps = Number(process.env.STREAM_FPS) || (gpuDetected ? 60 : 30);

    ffmpegBin = await commandExists('ffmpeg');
    mjpegSupported = Boolean(ffmpegBin);

    await startXvfb();
    await startH264Capture();

    hostBootStage = 'launching-browser';
    // Run Chrome ladder asynchronously so HTTP server remains immediately responsive
    launchChromeLadder().catch((err) => {
      console.error('[cloud-host] Chrome ladder error:', err);
    });

    if (jpegClientCount > 0 && mjpegSupported) {
      startMjpegCapture();
    }
  }

  function getTelemetry() {
    return {
      enabled,
      gpuDetected,
      gpuName,
      gpuStats: cachedGpuStats,
      encoder,
      codec,
      width,
      height,
      fps,
      measuredFps,
      frameSeq,
      hasVideo,
      mjpegSupported,
      chromeAttempt,
      hostBootStage,
    };
  }

  async function getFullTelemetry() {
    if (Date.now() - lastGpuQueryAt > 1500) {
      const fresh = await queryNvidiaSmi();
      if (fresh) {
        cachedGpuStats = fresh;
        if (enabled) gpuName = fresh.name;
      }
      lastGpuQueryAt = Date.now();
    }
    return getTelemetry();
  }

  function stop() {
    if (stopping) return;
    stopping = true;
    running = false;
    stopMjpegCapture();
    if (h264Proc) {
      killChild(h264Proc, 'ffmpeg-h264');
      h264Proc = null;
    }
    if (chromeProc) {
      killChild(chromeProc, 'chrome');
      chromeProc = null;
    }
    if (xvfbProc) {
      killChild(xvfbProc, 'xvfb');
      xvfbProc = null;
    }
    fs.rmSync(`/tmp/.X${dispNum}-lock`, { force: true });
    fs.rmSync(CHROME_PROFILE_DIR, { recursive: true, force: true });
  }

  return {
    enabled,
    start,
    stop,
    notifyHostConnected,
    setJpegClientCount,
    getLastKeyframePacket: () => lastKeyframePacket,
    getTelemetry,
    getFullTelemetry,
  };
}
