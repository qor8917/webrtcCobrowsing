import { randomInt } from 'node:crypto';

// RTP for the Janus mountpoint (server/janus.js mountpointBody): H.264 per RFC 6184, Opus per RFC 7587.
// scrcpy already encoded everything; this only cuts it into packets, with timestamps from scrcpy's own pts
// (frames come only when the screen changes, so a fixed frame rate would be wrong).
const MAX = 1200; // the same packet size the chrome container's ffmpeg uses (pkt_size=1200)

// Annex-B byte stream -> NAL units without their start codes
export function splitNals(buf) {
  const starts = [];
  for (let i = 0; i + 2 < buf.length; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) { starts.push(i + 3); i += 2; }
  }
  return starts.map((s, k) => {
    let e = k + 1 < starts.length ? starts[k + 1] - 3 : buf.length;
    while (e > s && buf[e - 1] === 0) e--; // the extra zero of a 4-byte start code (a NAL never ends in 0x00)
    return buf.subarray(s, e);
  }).filter(n => n.length);
}

export function createRtp({ pt, clock, ssrc = randomInt(2 ** 32), send }) {
  let seq = randomInt(2 ** 16);
  const base = randomInt(2 ** 32);
  let config = [];
  const ts = pts => (base + Math.round(pts * clock / 1e6)) >>> 0;

  function packet(payload, time, marker) {
    const h = Buffer.alloc(12);
    h[0] = 0x80; h[1] = (marker ? 0x80 : 0) | pt;
    h.writeUInt16BE(seq, 2); h.writeUInt32BE(time, 4); h.writeUInt32BE(ssrc, 8);
    seq = (seq + 1) & 0xffff;
    send(Buffer.concat([h, payload]));
  }

  function nalPackets(nal, time, last) {
    if (nal.length <= MAX - 12) return packet(nal, time, last);
    // FU-A: the NAL header's F/NRI with type 28, then S/E flags with the real type; the header byte itself is not sent
    const indicator = (nal[0] & 0xe0) | 28, type = nal[0] & 0x1f, body = nal.subarray(1), size = MAX - 14;
    for (let off = 0; off < body.length; off += size) {
      const end = off + size >= body.length;
      packet(Buffer.concat([Buffer.from([indicator, (off === 0 ? 0x80 : 0) | (end ? 0x40 : 0) | type]), body.subarray(off, off + size)]), time, last && end);
    }
  }

  return {
    h264({ pts, config: isConfig, key, data }) {
      if (isConfig) { config = splitNals(data); return; }
      // SPS/PPS before every key frame: a viewer who joins later can only start decoding there
      const nals = [...(key ? config : []), ...splitNals(data)];
      const time = ts(pts);
      nals.forEach((nal, i) => nalPackets(nal, time, i === nals.length - 1));
    },
    opus({ pts, config: isConfig, data }) {
      if (!isConfig) packet(data, ts(pts), false); // the config packet is the OpusHead, not audio
    },
  };
}
