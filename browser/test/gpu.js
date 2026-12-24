import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

// Receives the pipeline's RTP as Janus would; picture() is one decoded frame, raw RGB.
export async function viewer() {
  const udp = dgram.createSocket('udp4').bind(0, '127.0.0.1');
  await once(udp, 'listening');
  let relay = null;
  const v = {
    port: udp.address().port, packets: 0,
    async picture(size) {
      const port = 40000 + Math.floor(Math.random() * 1000) * 2, sdp = `/tmp/viewer-${port}.sdp`;
      fs.writeFileSync(sdp, `v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=video ${port} RTP/AVP 96\na=rtpmap:96 H264/90000\n`);
      const ff = spawn('ffmpeg', ['-v', 'fatal', '-protocol_whitelist', 'file,udp,rtp', '-i', sdp, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
      const chunks = []; ff.stdout.on('data', c => chunks.push(c));
      relay = port;
      await once(ff, 'close');
      relay = null;
      const px = Buffer.concat(chunks), [w, h] = size.split('x').map(Number);
      assert.equal(px.length, w * h * 3, `a ${size} picture`);
      return px;
    },
    close() { udp.close(); },
  };
  udp.on('message', m => { v.packets++; if (relay) udp.send(m, relay, '127.0.0.1'); });
  return v;
}
