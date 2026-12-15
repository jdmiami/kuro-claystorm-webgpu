#!/usr/bin/env node
/**
 * KURO: CLAYSTORM — Zero-Dependency GPU.ai / Cloud Friend-Room Server
 * Serves the native WebGPU game over HTTP + provides a built-in RFC 6455 WebSocket
 * lobby (`/ws`) so you and friends can log in with a nickname + room code and duel online.
 *
 * Run locally or inside a GPU.ai container:
 *   PORT=8080 node deploy/gpu-ai/server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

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

// Lightweight in-memory friend room registry (RoomCode -> { players: Map<socket, {name, slot}> })
const rooms = new Map();

function wsEncodeText(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendJson(socket, obj) {
  if (!socket.destroyed && socket.writable) {
    socket.write(wsEncodeText(JSON.stringify(obj)));
  }
}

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

function handleWsMessage(socket, rawText) {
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
    const slot = !usedSlots.has(0) ? 0 : !usedSlots.has(1) ? 1 : -1; // -1 = spectator
    room.players.set(socket, { name, slot });
    const roster = [...room.players.values()];
    sendJson(socket, { type: 'joined', room: code, slot, roster });
    broadcastRoom(code, { type: 'peer_joined', name, slot, roster }, socket);
    return;
  }
  // Relay 60Hz combat inputs, state snapshots, or chat within the room
  for (const [code, room] of rooms.entries()) {
    if (room.players.has(socket)) {
      const sender = room.players.get(socket);
      broadcastRoom(code, { ...msg, fromSlot: sender.slot, fromName: sender.name }, socket);
      break;
    }
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'kuro-claystorm-webgpu', rooms: rooms.size, uptimeSec: Math.round(process.uptime()) }));
    return;
  }

  if (urlPath === '/api/rooms') {
    const list = [...rooms.entries()].map(([code, r]) => ({
      code,
      players: [...r.players.values()],
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ rooms: list }));
    return;
  }

  const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const fullPath = path.resolve(ROOT_DIR, relPath);
  if (!fullPath.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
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
});

// Minimal RFC 6455 WebSocket upgrade for friend lobbies (`/ws`)
server.on('upgrade', (req, socket) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath !== '/ws') {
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

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let payloadLen = buf[1] & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (buf.length < 4) return;
        payloadLen = buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buf.length < 10) return;
        payloadLen = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const frameLen = offset + (masked ? 4 : 0) + payloadLen;
      if (buf.length < frameLen) return;

      const payload = Buffer.alloc(payloadLen);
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

      if (opcode === 0x8) {
        removeFromRoom(socket);
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        socket.write(Buffer.from([0x8a, 0x00])); // Pong
      } else if (opcode === 0x1) {
        handleWsMessage(socket, payload.toString('utf8'));
      }
    }
  });

  socket.on('close', () => removeFromRoom(socket));
  socket.on('error', () => removeFromRoom(socket));
});

server.listen(PORT, HOST, () => {
  console.log(`[KURO: CLAYSTORM] Server listening on http://${HOST}:${PORT} (WebSocket /ws ready)`);
});
