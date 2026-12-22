// scrcpy-server v3.1 wire format (server/src/main/java/com/genymobile/scrcpy: Streamer, ControlMessageReader).
// Pinned to v3.1 in the Dockerfile: the format changes between versions.

export const ACTION = { DOWN: 0, UP: 1, MOVE: 2 };
const PTS_MASK = (1n << 62n) - 1n;

// A video or audio socket: a codec header (12 bytes video: codec id, width, height; 4 bytes audio: codec id),
// then packets, each with a 12-byte header: u64 pts|flags (bit 63 config, bit 62 key frame) and u32 size.
export function createReader({ headerBytes, onHeader, onPacket }) {
  let buf = Buffer.alloc(0), gotHeader = false;
  return chunk => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!gotHeader) {
      if (buf.length < headerBytes) return;
      gotHeader = true;
      onHeader(buf.subarray(0, headerBytes));
      buf = buf.subarray(headerBytes);
    }
    while (buf.length >= 12) {
      const size = buf.readUInt32BE(8);
      if (buf.length < 12 + size) return;
      const flags = buf.readBigUInt64BE(0);
      onPacket({ pts: Number(flags & PTS_MASK), config: Boolean(flags >> 63n), key: Boolean((flags >> 62n) & 1n), data: buf.subarray(12, 12 + size) });
      buf = buf.subarray(12 + size);
    }
  };
}

// float in [-1, 1] -> signed 16-bit fixed point, as Binary.i16FixedPointToFloat reads it (0x7fff means exactly 1)
const i16fp = v => Math.max(-0x8000, Math.min(0x7fff, Math.round(v * 0x8000))); // 0.99999 rounds to 0x8000
const position = (b, at, { x, y, w, h }) => {
  b.writeInt32BE(x, at); b.writeInt32BE(y, at + 4); b.writeUInt16BE(w, at + 8); b.writeUInt16BE(h, at + 10);
};

// Control messages (big-endian). w/h must equal the current video size or the device drops the event.
export const msg = {
  key({ action, keycode, metastate = 0 }) {
    const b = Buffer.alloc(14);
    b[0] = 0; b[1] = action; b.writeInt32BE(keycode, 2); b.writeInt32BE(0, 6); b.writeInt32BE(metastate, 10);
    return b;
  },
  text(str) {
    const t = Buffer.from(str, 'utf8');
    const b = Buffer.alloc(5);
    b[0] = 1; b.writeUInt32BE(t.length, 1);
    return Buffer.concat([b, t]);
  },
  touch({ action, pointerId, x, y, w, h, pressure }) {
    const b = Buffer.alloc(32);
    b[0] = 2; b[1] = action; b.writeBigInt64BE(BigInt(pointerId), 2);
    position(b, 10, { x, y, w, h });
    b.writeUInt16BE(pressure >= 1 ? 0xffff : Math.round(pressure * 0x10000), 22); // actionButton, buttons stay 0
    return b;
  },
  scroll({ x, y, w, h, hscroll, vscroll }) {
    const b = Buffer.alloc(21);
    b[0] = 3;
    position(b, 1, { x, y, w, h });
    b.writeInt16BE(i16fp(hscroll), 13); b.writeInt16BE(i16fp(vscroll), 15);
    return b;
  },
  // sets the device clipboard and, with paste, presses PASTE: how text no key map can type (Korean) gets in.
  // sequence 0: no ack wanted
  setClipboard(str, paste) {
    const t = Buffer.from(str, 'utf8');
    const b = Buffer.alloc(14);
    b[0] = 9; b[9] = paste ? 1 : 0; b.writeUInt32BE(t.length, 10);
    return Buffer.concat([b, t]);
  },
  // restart the encoder: the next frame is a key frame, even on a screen that isn't changing
  resetVideo: () => Buffer.from([17]),
};
