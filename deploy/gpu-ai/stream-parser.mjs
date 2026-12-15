/**
 * KURO: CLAYSTORM — Zero-Dependency H.264 Annex-B & MJPEG Stream Parsers
 * Pure Node 22 ESM built-ins (Buffer only).
 */

const START3 = Buffer.from([0x00, 0x00, 0x01]);
const START4 = Buffer.from([0x00, 0x00, 0x00, 0x01]);
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

/**
 * Parses FFmpeg `-f h264 pipe:1` Annex-B byte chunks into complete Access Units.
 * Splits cleanly on 3-byte (00 00 01) and 4-byte (00 00 00 01) start codes,
 * caches SPS (NAL 7 -> derives avc1.XXYYZZ) and PPS (NAL 8), prepends SPS+PPS
 * with 4-byte start codes to every IDR keyframe (NAL 5), and emits
 * `{ isKeyframe, data: Buffer }` on VCL frames (NAL 1 or 5).
 */
export function createAnnexBParser({ onAccessUnit, onCodecString } = {}) {
  let buf = Buffer.alloc(0);
  let synced = false;
  let scanPos = 0;

  let cachedSps = null;
  let cachedPps = null;
  let codecString = null;

  let pendingVcl = [];
  let pendingKeyframe = false;

  function flushVcl() {
    if (pendingVcl.length === 0) return;
    const isKeyframe = pendingKeyframe;
    const parts = [];
    if (isKeyframe) {
      if (cachedSps) parts.push(START4, cachedSps);
      if (cachedPps) parts.push(START4, cachedPps);
    }
    for (let i = 0; i < pendingVcl.length; i++) {
      parts.push(START4, pendingVcl[i]);
    }
    pendingVcl = [];
    pendingKeyframe = false;
    onAccessUnit?.({ isKeyframe, data: Buffer.concat(parts) });
  }

  function processNal(nal) {
    if (!nal || nal.length === 0) return;
    const nalType = nal[0] & 0x1f;

    if (nalType === 7) {
      flushVcl();
      cachedSps = Buffer.from(nal);
      if (nal.length >= 4) {
        const nextCodec =
          'avc1.' +
          nal[1].toString(16).padStart(2, '0') +
          nal[2].toString(16).padStart(2, '0') +
          nal[3].toString(16).padStart(2, '0');
        if (nextCodec !== codecString) {
          codecString = nextCodec;
          onCodecString?.(codecString);
        }
      }
      return;
    }

    if (nalType === 8) {
      flushVcl();
      cachedPps = Buffer.from(nal);
      return;
    }

    if (nalType === 1 || nalType === 5) {
      const isIdr = nalType === 5;
      const isFirstSlice = nal.length >= 2 ? (nal[1] & 0x80) !== 0 : true;
      if (pendingVcl.length > 0 && (isFirstSlice || isIdr !== pendingKeyframe)) {
        flushVcl();
      }
      pendingVcl.push(Buffer.from(nal));
      if (isIdr) pendingKeyframe = true;
      return;
    }

    // Non-VCL boundary NALs (AUD=9, SEI=6, etc.) terminate any preceding frame.
    flushVcl();
  }

  function maybeLookaheadFlush() {
    if (pendingVcl.length === 0 || buf.length < 2) return;
    const nextType = buf[0] & 0x1f;
    const isNonVcl = nextType !== 1 && nextType !== 5;
    const isNewFrameSlice = (buf[1] & 0x80) !== 0;
    if (isNonVcl || isNewFrameSlice) {
      flushVcl();
    }
  }

  function push(chunk) {
    if (!chunk || chunk.length === 0) return;
    const c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    buf = buf.length > 0 ? Buffer.concat([buf, c]) : Buffer.from(c);

    if (!synced) {
      const idx = buf.indexOf(START3, 0);
      if (idx === -1) {
        if (buf.length > 3) {
          buf = Buffer.from(buf.subarray(buf.length - 3));
        }
        return;
      }
      buf = buf.subarray(idx + 3);
      synced = true;
      scanPos = 0;
    }

    maybeLookaheadFlush();

    while (synced) {
      const idx = buf.indexOf(START3, scanPos);
      if (idx === -1) {
        scanPos = Math.max(0, buf.length - 3);
        break;
      }
      const scStart = idx > 0 && buf[idx - 1] === 0x00 ? idx - 1 : idx;
      const nal = buf.subarray(0, scStart);
      processNal(nal);
      buf = buf.subarray(idx + 3);
      scanPos = 0;
      maybeLookaheadFlush();
    }

    if (buf.length === 0) {
      buf = Buffer.alloc(0);
    } else if (buf.byteOffset > 0) {
      buf = Buffer.from(buf);
    }
  }

  function flush() {
    if (synced && buf.length > 0) {
      processNal(buf);
    }
    flushVcl();
    buf = Buffer.alloc(0);
    synced = false;
    scanPos = 0;
  }

  function reset() {
    buf = Buffer.alloc(0);
    synced = false;
    scanPos = 0;
    pendingVcl = [];
    pendingKeyframe = false;
  }

  return {
    push,
    write: push,
    flush,
    reset,
    getCodecString: () => codecString,
  };
}

/**
 * Packs a video Access Unit / JPEG frame with the 14-byte binary WebSocket header:
 *   byte 0     : uint8 packetType (1 = H.264 Annex-B AU, 2 = JPEG)
 *   byte 1     : uint8 flags (1 = keyframe, 0 = delta)
 *   bytes 2..5 : uint32BE seq
 *   bytes 6..13: doubleBE timestampMs
 *   bytes 14.. : payloadBuf
 */
export function packVideoFrame(packetType, isKeyframe, seq, timestampMs, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const packet = Buffer.allocUnsafe(14 + payload.length);
  packet.writeUInt8(packetType & 0xff, 0);
  packet.writeUInt8(isKeyframe ? 1 : 0, 1);
  packet.writeUInt32BE(seq >>> 0, 2);
  packet.writeDoubleBE(Number(timestampMs) || 0, 6);
  payload.copy(packet, 14);
  return packet;
}

/**
 * Scans 0xFF 0xD8 .. 0xFF 0xD9 JPEG frames from an FFmpeg `mjpeg` pipe.
 */
export function createMjpegParser({ onFrame } = {}) {
  let buf = Buffer.alloc(0);
  let hasSoi = false;
  let searchFrom = 2;

  function push(chunk) {
    if (!chunk || chunk.length === 0) return;
    const c = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const prevLen = buf.length;
    buf = prevLen > 0 ? Buffer.concat([buf, c]) : Buffer.from(c);

    while (buf.length >= 2) {
      if (!hasSoi) {
        const soi = buf.indexOf(JPEG_SOI, 0);
        if (soi === -1) {
          buf = buf[buf.length - 1] === 0xff ? Buffer.from([0xff]) : Buffer.alloc(0);
          return;
        }
        if (soi > 0) {
          buf = buf.subarray(soi);
        }
        hasSoi = true;
        searchFrom = 2;
      }

      const start = buf.byteOffset === 0 && prevLen > 0 && searchFrom > 2
        ? searchFrom
        : Math.max(2, searchFrom);
      const eoi = buf.indexOf(JPEG_EOI, start);
      if (eoi === -1) {
        searchFrom = Math.max(2, buf.length - 1);
        break;
      }

      const frame = Buffer.from(buf.subarray(0, eoi + 2));
      buf = buf.subarray(eoi + 2);
      hasSoi = false;
      searchFrom = 2;
      onFrame?.(frame);
    }

    if (buf.length === 0) {
      buf = Buffer.alloc(0);
    } else if (buf.byteOffset > 0) {
      buf = Buffer.from(buf);
    }
  }

  function reset() {
    buf = Buffer.alloc(0);
    hasSoi = false;
    searchFrom = 2;
  }

  return {
    push,
    write: push,
    reset,
  };
}
