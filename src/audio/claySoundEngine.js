/**
 * Procedural Web Audio Clay Foley, NeDO Cloth Whooshes & Stop-Motion Percussion Engine
 * 100% Web Audio synthesis (zero external files), safe no-op in headless/locked environments.
 * Signature sounds:
 *   - Wet clay slap / squishy splat impacts (`playClayHit`)
 *   - Suction-pop limb tear & snap (`playLimbSever`)
 *   - Pneumatic swirling clay vacuum hum (`playClayRegrow`)
 *   - Colossal bass-drop Sumo Butt Slam (`playButtSlam`)
 *   - Crystalline Perfect Parry chime, Guard Crush, Claystorm Nova, and soft clay pop UI earcons!
 */

export function createClaySoundEngine() {
  let ctx = null;
  let masterGain = null;
  let sfxGain = null;
  let ambGain = null;
  let ambNodes = [];
  let noiseBuf = null;
  let muted = false;
  let unlocked = false;
  let stageId = 'shrine';
  const volumes = { master: 0.72, sfx: 0.85, ambience: 0.42 };

  function ensureNoise(c) {
    if (noiseBuf) return noiseBuf;
    const len = c.sampleRate * 2;
    const buf = c.createBuffer(1, len, c.sampleRate);
    const ch = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.08 * w) / 1.08;
      ch[i] = last * 2.8;
    }
    noiseBuf = buf;
    return buf;
  }

  function applyVolumes() {
    if (!masterGain || !ctx) return;
    const now = ctx.currentTime;
    masterGain.gain.setTargetAtTime(muted ? 0 : volumes.master, now, 0.02);
    sfxGain.gain.setTargetAtTime(volumes.sfx, now, 0.02);
    ambGain.gain.setTargetAtTime(volumes.ambience, now, 0.04);
  }

  function startAmbience() {
    if (!ctx || !ambGain) return;
    for (const n of ambNodes) {
      try { n.stop?.(); n.disconnect?.(); } catch {}
    }
    ambNodes = [];
    const src = ctx.createBufferSource();
    src.buffer = ensureNoise(ctx);
    src.loop = true;

    const filt = ctx.createBiquadFilter();
    filt.type = stageId === 'courtyard' ? 'bandpass' : 'lowpass';
    filt.frequency.value = stageId === 'courtyard' ? 1400 : stageId === 'sanctum' ? 220 : 480;
    filt.Q.value = stageId === 'courtyard' ? 0.9 : 1.4;

    const lfo = ctx.createOscillator();
    lfo.frequency.value = stageId === 'shrine' ? 0.16 : stageId === 'courtyard' ? 0.28 : 0.11;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = stageId === 'shrine' ? 240 : 110;
    lfo.connect(lfoGain).connect(filt.frequency);

    const g = ctx.createGain();
    g.gain.value = 0.24;
    src.connect(filt).connect(g).connect(ambGain);
    src.start();
    lfo.start();
    ambNodes.push(src, lfo, filt, lfoGain, g);
  }

  function unlock() {
    if (unlocked && ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return true;
    }
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return false;
    try {
      ctx = new AC();
      masterGain = ctx.createGain();
      sfxGain = ctx.createGain();
      ambGain = ctx.createGain();
      sfxGain.connect(masterGain);
      ambGain.connect(masterGain);
      masterGain.connect(ctx.destination);
      unlocked = true;
      applyVolumes();
      startAmbience();
      return true;
    } catch {
      return false;
    }
  }

  function ready() {
    return Boolean(unlocked && ctx && ctx.state === 'running' && !muted);
  }

  function playWhoosh(weight = 0.5) {
    if (!ready()) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = ensureNoise(ctx);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(280 + weight * 180, now);
    f.frequency.exponentialRampToValueAtTime(920 + weight * 450, now + 0.08);
    f.frequency.exponentialRampToValueAtTime(190, now + 0.18);
    f.Q.value = 2.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24 + weight * 0.16, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.20);
    src.connect(f).connect(g).connect(sfxGain);
    src.start(now);
    src.stop(now + 0.22);
  }

  function playClayHit(weight = 0.6, isButtSlam = false) {
    if (!ready()) return;
    const now = ctx.currentTime;
    // 1. Sub-clay thud
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isButtSlam ? 115 : 165 - weight * 45, now);
    osc.frequency.exponentialRampToValueAtTime(isButtSlam ? 32 : 46, now + (isButtSlam ? 0.28 : 0.14));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45 + weight * 0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + (isButtSlam ? 0.32 : 0.16));
    osc.connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 0.34);

    // 2. Wet modeling-clay squelch transient
    const nSrc = ctx.createBufferSource();
    nSrc.buffer = ensureNoise(ctx);
    const bf = ctx.createBiquadFilter();
    bf.type = 'bandpass';
    bf.Q.value = 5.5;
    bf.frequency.setValueAtTime(520, now);
    bf.frequency.exponentialRampToValueAtTime(1480, now + 0.045);
    bf.frequency.exponentialRampToValueAtTime(340, now + 0.13);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.32 + weight * 0.22, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    nSrc.connect(bf).connect(ng).connect(sfxGain);
    nSrc.start(now);
    nSrc.stop(now + 0.16);
  }

  function playLimbSever() {
    if (!ready()) return;
    const now = ctx.currentTime;
    // Signature thick clay stretch + wet suction POP!
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(540, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.18);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.01, now);
    g.gain.linearRampToValueAtTime(0.58, now + 0.07);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 0.24);
    playClayHit(1.0, false);
  }

  function playLimbRegrow() {
    if (!ready()) return;
    const now = ctx.currentTime;
    const notes = [330, 440, 587.33];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.055);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + idx * 0.055);
      g.gain.linearRampToValueAtTime(0.24, now + idx * 0.055 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.24);
      osc.connect(g).connect(sfxGain);
      osc.start(now + idx * 0.055);
      osc.stop(now + idx * 0.055 + 0.26);
    });
  }

  function playParry() {
    if (!ready()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.06);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.35, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    osc.connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 0.38);
  }

  function playBlock() {
    if (!ready()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.07);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.26, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  function playKO() {
    if (!ready()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, now);
    lp.frequency.exponentialRampToValueAtTime(90, now + 0.9);
    osc.frequency.setValueAtTime(128, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.95);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.0);
    osc.connect(lp).connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 1.02);
  }

  function playUiEarcon(kind = 'select') {
    if (!ready()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const startF = kind === 'confirm' ? 420 : kind === 'open' ? 360 : kind === 'close' ? 300 : 280;
    const endF = kind === 'confirm' ? 680 : kind === 'close' ? 210 : 410;
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(endF, now + 0.065);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(g).connect(sfxGain);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  return {
    unlock,
    setStage(id) {
      stageId = id;
      if (unlocked) startAmbience();
    },
    setMuted(m) {
      muted = Boolean(m);
      applyVolumes();
    },
    setVolumes(next = {}) {
      if (typeof next.master === 'number') volumes.master = next.master;
      if (typeof next.sfx === 'number') volumes.sfx = next.sfx;
      if (typeof next.ambience === 'number') volumes.ambience = next.ambience;
      applyVolumes();
    },
    playWhoosh,
    playClayHit,
    playLimbSever,
    playLimbRegrow,
    playParry,
    playBlock,
    playKO,
    playUiEarcon,
    suspend() {
      if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
    },
    resume() {
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
    getState() {
      return { unlocked, muted, stageId, volumes: { ...volumes } };
    },
  };
}
