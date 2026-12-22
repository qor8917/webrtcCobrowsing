import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const JAR = '/data/local/tmp/scrcpy-server.jar';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BLOAT = ['apps.youtube.music', 'apps.photos', 'apps.messaging', 'gm', 'apps.wellbeing',
  'googlequicksearchbox', 'as', 'apps.maps', 'calendar', 'apps.docs'].map(p => `com.google.android.${p}`);

export const adb = (...args) => new Promise((resolve, reject) => {
  execFile('adb', args, { timeout: 5000 }, (e, out) => (e ? reject(e) : resolve(out.trim())));
});

// Boot the AVD baked into the image (Dockerfile) and set it up while it waits in the pool, so a claim only
// has to size the screen and start scrcpy.
export async function boot({ timeoutMs = 150000 } = {}) {
  // With the Windows GPU handed in (/dev/dxg, server/docker.js) the emulator draws through Mesa's d3d12 driver; its
  // renderer needs an X display even with -no-window. Without it, software rendering (SwiftShader) on the CPU.
  const gpu = fs.existsSync('/dev/dxg');
  if (gpu) {
    spawn('Xvfb', [':1', '-screen', '0', '1280x1024x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync('/tmp/.X11-unix/X1'); i++) await sleep(100);
  }
  const emu = spawn('emulator', ['-avd', 'a', '-no-window', '-no-boot-anim', '-no-snapshot', '-no-metrics',
    '-gpu', gpu ? 'host' : 'swiftshader_indirect', '-accel', 'on'], { stdio: 'ignore', env: { ...process.env, ...(gpu && { DISPLAY: ':1' }) } });
  console.log('emulator gpu', gpu ? 'host (d3d12)' : 'swiftshader');
  const end = Date.now() + timeoutMs;
  while ((await adb('shell', 'getprop', 'sys.boot_completed').catch(() => '')) !== '1') {
    if (Date.now() > end || emu.exitCode !== null) throw new Error('emulator did not boot');
    await sleep(1000);
  }
  for (const cmd of [
    // ◁ ○ □ buttons instead of edge gestures: an edge swipe on the customer's phone is their own browser's back
    'cmd overlay enable com.android.internal.systemui.navbar.threebutton',
    'svc power stayon true',
    'settings put system screen_off_timeout 2147483647',
    'settings put system accelerometer_rotation 0',
  ]) await adb('shell', ...cmd.split(' '));
  // these apps fill the 2GB guest and make it swap: measured 13 -> 22 fps while scrolling a share
  for (const app of BLOAT) await adb('shell', 'pm', 'disable-user', '--user', '0', app).catch(() => {}); // missing app: fine
  await adb('push', '/scrcpy-server.jar', JAR);
  return emu;
}

export async function applySize({ width, height, density }) {
  await adb('shell', 'wm', 'size', `${width}x${height}`);
  await adb('shell', 'wm', 'density', String(density));
}

// scrcpy-server connects back (adb reverse) in a fixed order: video, audio, control.
export async function startScrcpy(port, options) {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  await adb('reverse', 'localabstract:scrcpy', `tcp:${port}`);
  const sockets = [];
  const connected = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('scrcpy did not connect')), 15000);
    server.on('connection', s => {
      sockets.push(s);
      if (sockets.length === 3) { clearTimeout(t); server.close(); resolve(sockets); }
    });
  });
  const proc = spawn('adb', ['shell', `CLASSPATH=${JAR}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', '3.1', ...options],
    { stdio: ['ignore', 'inherit', 'inherit'] });
  const [video, audio, control] = await connected;
  return { proc, video, audio, control };
}
