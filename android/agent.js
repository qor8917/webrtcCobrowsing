import WebSocket from 'ws';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { boot, adb, applySize, startScrcpy } from './emulator.js';
import { createReader, msg } from './scrcpy.js';
import { createRtp } from './rtp.js';
import { screenSize, createTouches, mouseToTouch, keyMessages, wheelMessage, paceTouch, createTyper } from './input.js';

// A warm-pool container: boot the emulator, report in, answer health checks, and wait for a share to `claim` it
// with the customer's size and RTP ports. One claim per container; the server removes it afterwards.
const env = process.env;
const SCRCPY_PORT = 27183;
const SCRCPY_OPTIONS = [
  'log_level=info', 'tunnel_forward=false', 'cleanup=true', 'audio_codec=opus',
  // the chrome share's caps too (browser/stream.js maxrate); a still screen sends almost nothing
  'video_bit_rate=1500000', 'max_fps=15',
  // the video stays portrait even if an app rotates, so touch coordinates keep meaning the same thing
  'capture_orientation=@0',
  // Janus can't pass a viewer's keyframe request on: a keyframe every second while the screen changes
  'video_codec_options=i-frame-interval:int=1',
  'send_device_meta=false', 'send_dummy_byte=false', 'clipboard_autosync=false',
  // a smaller video than the screen we set would make the device drop every touch (sizes must match): fail instead
  'downsize_on_error=false',
];

const emu = await boot();
emu.on('exit', () => process.exit(1)); // a dead emulator would leave a frozen share; the server fails it on close
const ws = new WebSocket(env.AGENT_WS);
await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
const emit = m => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
ws.on('close', () => process.exit(0));

let size = null, control = null, capturing = false;
const sendControl = b => control?.write(b);
const touches = createTouches(sendControl);
let touchChain = Promise.resolve();
const typer = createTyper(sendControl);
// paced one after another so a paced event isn't overtaken by a later one
const touch = m => { touchChain = touchChain.then(() => paceTouch(m)).then(() => touches(m, size)).catch(e => console.error('touch', e.message)); };

// Every request is followed by a reset, at most one per 500ms (a reset restarts the encoder)
let lastReset = 0, resetTimer = null;
function keyframe() {
  // scrcpy 3.1 crashes on a reset before its capture has started; the first frame is a keyframe anyway
  if (resetTimer || !capturing) return;
  resetTimer = setTimeout(() => { resetTimer = null; lastReset = Date.now(); sendControl(msg.resetVideo()); },
    Math.max(0, lastReset + 500 - Date.now()));
}

const routes = {
  health: async () => { await adb('shell', 'echo', 'ok'); emit({ type: 'health-ok' }); },
  claim: async m => {
    delete routes.claim;
    // a share that can't start must fail now (the socket closes), not wait out the server's 2-minute timeout
    await startShare(m).catch(e => { console.error('claim', e.message); process.exit(1); });
  },
};
async function startShare(m) {
  size = screenSize(m.w, m.h);
  await applySize(size);
  const janus = (await dns.lookup(env.JANUS_HOST)).address;
  const udp = dgram.createSocket('udp4');
  const out = port => b => udp.send(b, port, janus);
  const video = createRtp({ pt: 96, clock: 90000, send: out(m.rtpPort) });
  const audio = createRtp({ pt: 111, clock: 48000, send: out(m.audioPort) });
  const s = await startScrcpy(SCRCPY_PORT, SCRCPY_OPTIONS);
  s.proc.on('exit', () => process.exit(1));
  s.video.on('data', createReader({ headerBytes: 12, onPacket: p => { capturing = true; video.h264(p); },
    onHeader: h => console.log('video', h.subarray(0, 4).toString(), `${h.readUInt32BE(4)}x${h.readUInt32BE(8)}`) }));
  // codec id 0: Android could not capture audio, video goes on alone
  s.audio.on('data', createReader({ headerBytes: 4, onPacket: p => audio.opus(p),
    onHeader: h => console.log('audio', h.readUInt32BE(0) > 1 ? h.toString() : 'off') }));
  control = s.control;
  control.setNoDelay(true);
  control.resume(); // device -> client messages (clipboard) are not used
  for (const sock of [s.video, control]) sock.on('close', () => process.exit(1));
  Object.assign(routes, shareRoutes);
  emit({ type: 'ready' });
}
const shareRoutes = {
  resize: async m => { size = screenSize(m.w, m.h); await applySize(size); }, // scrcpy restarts its capture on its own
  keyframe,
  resync: keyframe, // a client came back: it needs a picture to start from
  touch,
  mouse: m => touch(mouseToTouch(m)),
  wheel: m => sendControl(wheelMessage(m, size)),
  key: m => typer.key(keyMessages(m)),
  compose: m => typer.compose(m),
  // tab, nav, text, dialog/pick/file/geo replies are chrome-only: ignored
};

ws.on('message', async raw => {
  let m; try { m = JSON.parse(raw); } catch { return; }
  try { await routes[m.type]?.(m); } catch (e) { console.error(m.type, e.message); }
});
emit({ type: 'pool-ready', token: env.TOKEN });
