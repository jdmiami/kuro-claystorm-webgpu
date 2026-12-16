#!/usr/bin/env node
/**
 * KURO: CLAYSTORM — Zero-Dependency Cloud GPU Streaming & Friend-Room Server
 * - Legacy `/ws`: RFC 6455 room relay for peer-to-peer / local room play
 * - `/host-ws`: Localhost-only bridge to the headless GPU WebGPU browser (`?cloudHost=1`)
 * - `/stream-ws`: Low-latency H.264 Annex-B / MJPEG binary video + 60Hz remote player input & SFX
 * - HTTP: `/health`, `/api/status`, `/api/rooms`, `/cloud`, `/`, and static game assets
 *
 * Run locally or inside a GPU.ai container:
 *   PORT=8080 node deploy/gpu-ai/server.mjs
 *   CLOUD_STREAM=1 CLOUD_DEFAULT=1 PORT=8080 node deploy/gpu-ai/server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCloudHost } from './cloud-host.mjs';
import { handleGpuAiApiRequest } from './gpuaiProvisioner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-GPUAI-Key',
};

const ALLOWED_CMD_ACTIONS = new Set([
  'startMatch',
  'rematch',
  'returnTitle',
  'returnSelect',
  'selectStage',
  'selectP1',
  'selectP2',
  'setWeave',
  'setQuality',
  'setEfficiency',
  'setDifficulty',
  'pause',
  'resume',
]);

const MAX_WS_PAYLOAD = 4 * 1024 * 1024;
const STREAM_BACKPRESSURE_LIMIT = 512 * 1024;

// --- RFC 6455 WebSocket Frame Codec & Parser ---

export function wsEncodeFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function wsEncodeText(text) {
  return wsEncodeFrame(0x1, Buffer.from(text, 'utf8'));
}

export function wsEncodeBinary(buf) {
  return wsEncodeFrame(0x2, buf);
}

function sendJson(socket, obj) {
  if (socket && !socket.destroyed && socket.writable) {
    socket.write(wsEncodeText(JSON.stringify(obj)));
  }
}

function attachWsReader(socket, { onText, onBinary, onClose }) {
  let buf = Buffer.alloc(0);
  let fragOpcode = 0;
  let fragChunks = [];
  let fragBytes = 0;
  let closed = false;

  function finish() {
    if (closed) return;
    closed = true;
    fragChunks = [];
    onClose?.();
  }

  socket.on('data', (chunk) => {
    buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);

    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let payloadLen = buf[1] & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buf.length < 4) break;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) break;
        const bigLen = buf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD)) {
          socket.destroy();
          finish();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD) {
        socket.destroy();
        finish();
        return;
      }

      const frameLen = offset + (masked ? 4 : 0) + payloadLen;
      if (buf.length < frameLen) break;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const dataStart = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = buf[dataStart + i] ^ mask[i & 3];
        }
      } else {
        buf.copy(payload, 0, offset, offset + payloadLen);
      }

      buf = buf.subarray(frameLen);

      // Handle control frames immediately (RFC 6455 §5.4 allows them mid-fragment)
      if (opcode === 0x8) {
        if (!socket.destroyed && socket.writable) {
          socket.end(Buffer.from([0x88, 0x00]));
        }
        finish();
        return;
      }
      if (opcode === 0x9) {
        if (!socket.destroyed && socket.writable) {
          const pongPayload = payload.length <= 125 ? payload : payload.subarray(0, 125);
          socket.write(wsEncodeFrame(0xA, pongPayload));
        }
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      // Data frames (text / binary / continuation)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          fragOpcode = 0;
          fragChunks = [];
          fragBytes = 0;
          if (opcode === 0x1) onText?.(payload.toString('utf8'));
          else onBinary?.(payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        if (!fragOpcode) {
          socket.destroy();
          finish();
          return;
        }
        fragBytes += payload.length;
        if (fragBytes > MAX_WS_PAYLOAD) {
          socket.destroy();
          finish();
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks, fragBytes);
          const op = fragOpcode;
          fragOpcode = 0;
          fragChunks = [];
          fragBytes = 0;
          if (op === 0x1) onText?.(full.toString('utf8'));
          else onBinary?.(full);
        }
      }
    }

    if (buf.length === 0) {
      buf = Buffer.alloc(0);
    } else if (buf.byteOffset > 0) {
      buf = Buffer.from(buf);
    }
  });

  socket.on('close', finish);
  socket.on('error', finish);
}

// --- Legacy Friend Room Relay (`/ws`) ---

const rooms = new Map();

function broadcastRoom(roomCode, obj, excludeSocket = null) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const frame = wsEncodeText(JSON.stringify(obj));
  for (const sock of room.players.keys()) {
    if (sock !== excludeSocket && !sock.destroyed && sock.writable) {
      sock.write(frame);
    }
  }
}

function removeFromRoom(socket) {
  for (const [code, room] of rooms.entries()) {
    if (room.players.has(socket)) {
      const info = room.players.get(socket);
      room.players.delete(socket);
      if (room.players.size === 0) {
        rooms.delete(code);
      } else {
        broadcastRoom(code, { type: 'peer_left', slot: info.slot, name: info.name });
      }
      break;
    }
  }
}

function handleLegacyWsMessage(socket, rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }
  if (msg.type === 'join') {
    removeFromRoom(socket);
    const code = String(msg.room || 'CLAY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'CLAY';
    const name = String(msg.name || 'ClayFighter').replace(/[<>]/g, '').slice(0, 18) || 'ClayFighter';
    let room = rooms.get(code);
    if (!room) {
      room = { players: new Map(), createdAt: Date.now() };
      rooms.set(code, room);
    }
    const usedSlots = new Set([...room.players.values()].map((p) => p.slot));
    const slot = !usedSlots.has(0) ? 0 : !usedSlots.has(1) ? 1 : -1;
    room.players.set(socket, { name, slot });
    const roster = [...room.players.values()];
    sendJson(socket, { type: 'joined', room: code, slot, roster });
    broadcastRoom(code, { type: 'peer_joined', name, slot, roster }, socket);
    return;
  }
  for (const [code, room] of rooms.entries()) {
    if (room.players.has(socket)) {
      const sender = room.players.get(socket);
      broadcastRoom(code, { ...msg, fromSlot: sender.slot, fromName: sender.name }, socket);
      break;
    }
  }
}

// --- Cloud Stream State (`/host-ws` & `/stream-ws`) ---

const streamClients = new Map(); // socket -> { id, name, slot, joined, format }
let nextClientId = 1;
let hostSocket = null;
let hostConnected = false;
let hostState = null;

function neutralInputState() {
  return {
    moveX: 0,
    jump: false,
    crouch: false,
    aimUp: false,
    aimDown: false,
    guard: false,
    dash: false,
    burst: false,
    limbs: { head: false, lArm: false, rArm: false, butt: false, lLeg: false, rLeg: false },
  };
}

function getStreamRoster() {
  const list = [];
  for (const client of streamClients.values()) {
    if (client.joined) {
      list.push({ id: client.id, name: client.name, slot: client.slot, format: client.format });
    }
  }
  list.sort((a, b) => {
    const sa = a.slot < 0 ? 99 : a.slot;
    const sb = b.slot < 0 ? 99 : b.slot;
    return sa - sb || a.id - b.id;
  });
  return list;
}

function countJpegClients() {
  let count = 0;
  for (const client of streamClients.values()) {
    if (client.format === 'jpeg') count += 1;
  }
  return count;
}

function broadcastStreamJson(obj, excludeSocket = null) {
  if (streamClients.size === 0) return;
  const frame = wsEncodeText(JSON.stringify(obj));
  for (const sock of streamClients.keys()) {
    if (sock !== excludeSocket && !sock.destroyed && sock.writable) {
      sock.write(frame);
    }
  }
}

function broadcastVideoPacket({ packet, packetType, isKeyframe }) {
  if (streamClients.size === 0) return;
  const wantFormat = packetType === 2 ? 'jpeg' : 'h264';
  const frame = wsEncodeBinary(packet);
  for (const [sock, client] of streamClients.entries()) {
    if (client.format !== wantFormat) continue;
    if (sock.destroyed || !sock.writable) continue;
    // Backpressure guard: drop delta frames when socket write queue > 512 KB
    if (!isKeyframe && sock.writableLength > STREAM_BACKPRESSURE_LIMIT) continue;
    if (sock.writableLength > 4 * 1024 * 1024) continue;
    sock.write(frame);
  }
}

const cloudHost = createCloudHost({
  port: PORT,
  onVideoPacket: broadcastVideoPacket,
  onCodecChange() {
    broadcastStreamJson(buildStreamMeta());
  },
});

function buildStreamMeta() {
  const t = cloudHost.getTelemetry();
  return {
    type: 'stream_meta',
    codec: t.codec,
    width: t.width,
    height: t.height,
    fps: t.fps,
    encoder: t.encoder,
    gpuName: t.gpuName,
    hasVideo: t.hasVideo,
    mjpegSupported: t.mjpegSupported,
    hostConnected,
    roster: getStreamRoster(),
    hostState,
  };
}

function isLocalhostAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function sendToHost(obj) {
  if (hostSocket && !hostSocket.destroyed && hostSocket.writable) {
    hostSocket.write(wsEncodeText(JSON.stringify(obj)));
    return true;
  }
  return false;
}

function clearSlotInputOnHost(slot) {
  if (slot === 0 || slot === 1) {
    sendToHost({ type: 'input', slot, state: neutralInputState() });
  }
}

function handleHostMessage(rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }
  if (msg.type === 'host_ready') {
    hostConnected = true;
    hostState = msg.state || hostState;
    cloudHost.notifyHostConnected(true);
    broadcastStreamJson({ type: 'host_ready', state: hostState, meta: buildStreamMeta() });
    return;
  }
  if (msg.type === 'hud_state') {
    hostState = msg.state || null;
    broadcastStreamJson({ type: 'hud_state', state: hostState });
    return;
  }
  if (msg.type === 'sfx') {
    broadcastStreamJson({ type: 'sfx', kind: msg.kind, args: msg.args || [] });
  }
}

function resolveAvailableSlot(preferredSlot, excludeSocket = null, strictRequested = false) {
  const taken = new Set();
  for (const [sock, c] of streamClients.entries()) {
    if (sock !== excludeSocket && c.joined && (c.slot === 0 || c.slot === 1)) {
      taken.add(c.slot);
    }
  }
  const pref =
    preferredSlot === undefined || preferredSlot === null || preferredSlot === 'auto'
      ? 'auto'
      : Number(preferredSlot);

  if (pref === -1) return { ok: true, slot: -1 };
  if (pref === 0 || pref === 1) {
    if (!taken.has(pref)) return { ok: true, slot: pref };
    if (strictRequested) return { ok: false, slot: -1 };
  }
  if (!taken.has(0)) return { ok: true, slot: 0 };
  if (!taken.has(1)) return { ok: true, slot: 1 };
  return { ok: true, slot: -1 };
}

function handleStreamClientMessage(socket, rawText) {
  const client = streamClients.get(socket);
  if (!client) return;

  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }

  if (msg.type === 'ping') {
    sendJson(socket, { type: 'pong', t: msg.t ?? Date.now(), serverTime: Date.now() });
    return;
  }

  if (msg.type === 'prefer_format') {
    const nextFmt = msg.format === 'jpeg' ? 'jpeg' : 'h264';
    const prevFmt = client.format;
    client.format = nextFmt;
    cloudHost.setJpegClientCount(countJpegClients());
    sendJson(socket, { type: 'format_ack', format: nextFmt });
    if (nextFmt === 'h264' && prevFmt !== 'h264') {
      const kf = cloudHost.getLastKeyframePacket();
      if (kf && !socket.destroyed && socket.writable) {
        socket.write(wsEncodeBinary(kf));
      }
    }
    return;
  }

  if (msg.type === 'join') {
    const cleanName = String(msg.name || 'ClayFighter').replace(/[<>]/g, '').trim().slice(0, 18) || 'ClayFighter';
    const prevSlot = client.slot;
    const { slot } = resolveAvailableSlot(msg.preferredSlot, socket, false);
    if (prevSlot !== slot && (prevSlot === 0 || prevSlot === 1)) {
      clearSlotInputOnHost(prevSlot);
    }
    client.name = cleanName;
    client.slot = slot;
    client.joined = true;

    const roster = getStreamRoster();
    sendJson(socket, { type: 'joined', slot, name: cleanName, roster, hostState });
    broadcastStreamJson({ type: 'roster', roster, event: 'peer_joined', name: cleanName, slot }, socket);
    return;
  }

  if (msg.type === 'switch_slot') {
    const requested = msg.preferredSlot !== undefined ? msg.preferredSlot : msg.slot;
    const prevSlot = client.slot;
    const strict = requested === 0 || requested === 1 || requested === '0' || requested === '1';
    const res = resolveAvailableSlot(requested, socket, strict);
    if (!res.ok) {
      sendJson(socket, {
        type: 'slot_denied',
        requestedSlot: Number(requested),
        slot: client.slot,
        reason: 'Slot already occupied',
        roster: getStreamRoster(),
      });
      return;
    }
    if (prevSlot !== res.slot && (prevSlot === 0 || prevSlot === 1)) {
      clearSlotInputOnHost(prevSlot);
    }
    client.slot = res.slot;
    client.joined = true;
    const roster = getStreamRoster();
    sendJson(socket, { type: 'joined', slot: client.slot, name: client.name, roster, hostState, switched: true });
    broadcastStreamJson({ type: 'roster', roster, event: 'slot_changed', name: client.name, slot: client.slot }, socket);
    return;
  }

  if (msg.type === 'input') {
    if (!client.joined || (client.slot !== 0 && client.slot !== 1)) return;
    if (!msg.state || typeof msg.state !== 'object') return;
    sendToHost({ type: 'input', slot: client.slot, state: msg.state });
    return;
  }

  if (msg.type === 'cmd') {
    if (!client.joined || (client.slot !== 0 && client.slot !== 1)) return;
    if (typeof msg.action !== 'string' || !ALLOWED_CMD_ACTIONS.has(msg.action)) return;
    sendToHost({ ...msg, type: 'cmd', fromSlot: client.slot });
  }
}

function removeStreamClient(socket) {
  const client = streamClients.get(socket);
  if (!client) return;
  streamClients.delete(socket);
  if (client.slot === 0 || client.slot === 1) {
    clearSlotInputOnHost(client.slot);
  }
  cloudHost.setJpegClientCount(countJpegClients());
  if (client.joined) {
    broadcastStreamJson({
      type: 'roster',
      roster: getStreamRoster(),
      event: 'peer_left',
      name: client.name,
      slot: client.slot,
    });
  }
}

// --- HTTP Request Handler ---

function sendJsonResponse(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  });
  res.end(JSON.stringify(data));
}

function serveFile(res, relPath) {
  const fullPath = path.resolve(ROOT_DIR, relPath);
  if (fullPath !== ROOT_DIR && !fullPath.startsWith(ROOT_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      if (relPath === 'favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const urlPath = reqUrl.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (urlPath === '/health') {
    const t = cloudHost.getTelemetry();
    sendJsonResponse(res, 200, {
      ok: true,
      service: 'kuro-claystorm-webgpu',
      mode: cloudHost.enabled ? 'cloud-stream' : 'lobby',
      gpuName: t.gpuName,
      encoder: t.encoder,
      streamClients: streamClients.size,
      hostConnected,
      frameSeq: t.frameSeq,
      rooms: rooms.size,
      uptimeSec: Math.round(process.uptime()),
      bootStage: 'ready',
    });
    return;
  }

  if (urlPath === '/api/status') {
    const t = await cloudHost.getFullTelemetry();
    sendJsonResponse(res, 200, {
      ok: true,
      mode: cloudHost.enabled ? 'cloud-stream' : 'lobby',
      gpuDetected: t.gpuDetected,
      gpuName: t.gpuName,
      gpuStats: t.gpuStats,
      encoder: t.encoder,
      codec: t.codec,
      resolution: { width: t.width, height: t.height },
      width: t.width,
      height: t.height,
      fps: t.fps,
      measuredFps: t.measuredFps,
      frameSeq: t.frameSeq,
      hasVideo: t.hasVideo,
      mjpegSupported: t.mjpegSupported,
      chromeAttempt: t.chromeAttempt,
      hostBootStage: t.hostBootStage,
      hostConnected,
      hostState,
      roster: getStreamRoster(),
      streamClients: streamClients.size,
      rooms: rooms.size,
      uptimeSec: Math.round(process.uptime()),
    });
    return;
  }

  if (urlPath === '/api/rooms') {
    const list = [...rooms.entries()].map(([code, r]) => ({
      code,
      players: [...r.players.values()],
    }));
    sendJsonResponse(res, 200, { rooms: list });
    return;
  }

  if (urlPath === '/api/gpuai') {
    await handleGpuAiApiRequest(req, res);
    return;
  }

  if (urlPath === '/cloud' || urlPath === '/cloud.html') {
    serveFile(res, 'cloud.html');
    return;
  }

  if (urlPath === '/') {
    const useCloudDefault = process.env.CLOUD_DEFAULT === '1' && reqUrl.searchParams.get('local') !== '1';
    serveFile(res, useCloudDefault ? 'cloud.html' : 'index.html');
    return;
  }

  const relPath = urlPath.replace(/^\/+/, '');
  serveFile(res, relPath);
});

// --- WebSocket Upgrade Router (`/ws`, `/host-ws`, `/stream-ws`) ---

server.on('upgrade', (req, socket) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const urlPath = reqUrl.pathname;

  if (urlPath !== '/ws' && urlPath !== '/host-ws' && urlPath !== '/stream-ws') {
    socket.destroy();
    return;
  }

  if (urlPath === '/host-ws' && !isLocalhostAddress(req.socket.remoteAddress || '')) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.setNoDelay?.(true);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  if (urlPath === '/ws') {
    attachWsReader(socket, {
      onText: (text) => handleLegacyWsMessage(socket, text),
      onClose: () => removeFromRoom(socket),
    });
    return;
  }

  if (urlPath === '/host-ws') {
    if (hostSocket && hostSocket !== socket && !hostSocket.destroyed) {
      hostSocket.destroy();
    }
    hostSocket = socket;
    hostConnected = true;
    cloudHost.notifyHostConnected(true);
    attachWsReader(socket, {
      onText: (text) => handleHostMessage(text),
      onClose: () => {
        if (hostSocket === socket) {
          hostSocket = null;
          hostConnected = false;
        }
      },
    });
    return;
  }

  if (urlPath === '/stream-ws') {
    streamClients.set(socket, {
      id: nextClientId++,
      name: 'Visitor',
      slot: -1,
      joined: false,
      format: 'h264',
    });

    sendJson(socket, buildStreamMeta());
    const lastKf = cloudHost.getLastKeyframePacket();
    if (lastKf && !socket.destroyed && socket.writable) {
      socket.write(wsEncodeBinary(lastKf));
    }

    attachWsReader(socket, {
      onText: (text) => handleStreamClientMessage(socket, text),
      onClose: () => removeStreamClient(socket),
    });
  }
});

// Periodic RFC 6455 keepalive pings every 20s to prevent proxy idle drops
const pingInterval = setInterval(() => {
  const pingFrame = Buffer.from([0x89, 0x00]);
  if (hostSocket && !hostSocket.destroyed && hostSocket.writable) {
    hostSocket.write(pingFrame);
  }
  for (const sock of streamClients.keys()) {
    if (!sock.destroyed && sock.writable) sock.write(pingFrame);
  }
  for (const room of rooms.values()) {
    for (const sock of room.players.keys()) {
      if (!sock.destroyed && sock.writable) sock.write(pingFrame);
    }
  }
}, 20000);
pingInterval.unref?.();

function shutdown(signal) {
  console.log(`[KURO: CLAYSTORM] Received ${signal}; shutting down...`);
  clearInterval(pingInterval);
  cloudHost.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref?.();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

server.listen(PORT, HOST, () => {
  console.log(
    `[KURO: CLAYSTORM] Server listening on http://${HOST}:${PORT} ` +
    `(WS: /ws, /host-ws, /stream-ws | CLOUD_STREAM=${cloudHost.enabled ? '1' : '0'})`
  );
  if (cloudHost.enabled) {
    cloudHost.start().catch((err) => {
      console.error('[cloud-host] Startup error:', err);
    });
  }
});
