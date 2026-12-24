import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

async function started(proc, file) {
  const end = Date.now() + 5000;
  while (!fs.existsSync(file)) {
    if (Date.now() > end || proc.exitCode !== null) throw new Error(`${proc.spawnfile} did not start`);
    await new Promise(r => setTimeout(r, 50));
  }
  return proc;
}

export function startDisplay() {
  return started(spawn('Xvfb', [':99', '-screen', '0', '2000x2000x24', '-nolisten', 'tcp'], { stdio: 'ignore' }), '/tmp/.X11-unix/X99');
}

// A virtual sound card: Chrome plays into the null sink `out`, ffmpeg records `out.monitor` (stream.js audioArgs).
// Only this container reaches the socket, so no auth; the socket path is PULSE_SERVER in the Dockerfile.
export function startAudio() {
  return started(spawn('pulseaudio', ['--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--disable-shm=yes', '--realtime=no', '--high-priority=no', '--log-level=error', '-n',
    '--load=module-native-protocol-unix socket=/tmp/pulse.sock auth-anonymous=1', '--load=module-null-sink sink_name=out'],
  { stdio: ['ignore', 'ignore', 'inherit'] }), '/tmp/pulse.sock');
}

// Launch-time UA: what a site's popup sees on its very first request, before Tabs puts the customer's UA on it.
const FALLBACK_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// wayland: the compositor socket to draw on, with the GPU (compositor.js); without it, Xvfb and the CPU.
export function launchChrome({ dpr = 1, ua = FALLBACK_UA, wayland } = {}) {
  const env = { ...process.env, DISPLAY: ':99' };
  if (wayland) { delete env.DISPLAY; env.WAYLAND_DISPLAY = wayland; }
  return puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: false,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    env,
    args: [
      '--kiosk', '--window-position=0,0', '--window-size=2000,2000',
      // shortcut: no sandbox, the container is the isolation boundary; use a non-root user + seccomp before production
      '--no-sandbox',
      `--force-device-scale-factor=${dpr}`, `--user-agent=${ua}`,
      '--deny-permission-prompts', '--no-first-run', '--no-default-browser-check', '--password-store=basic',
      '--disable-dev-shm-usage', '--noerrdialogs', '--disable-session-crashed-bubble',
      '--lang=ko-KR', '--disable-features=Translate,MediaRouter',
      ...(wayland ? ['--ozone-platform=wayland', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-zero-copy'] : [
      // no GPU here: WebGL (maps, 3D, charts) runs on SwiftShader; page compositing stays plain software.
      // shortcut: page shaders are JIT-compiled outside any sandbox; the container is the wall, as for --no-sandbox
      '--enable-unsafe-swiftshader']),
    ],
  });
}
