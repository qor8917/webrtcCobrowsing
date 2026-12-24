import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

// A virtual sound card: Chrome plays into the null sink `out`, ffmpeg records `out.monitor` (audio.js).
// Only this container reaches the socket, so no auth; the socket path is PULSE_SERVER in the Dockerfile.
export async function startAudio() {
  const proc = spawn('pulseaudio', ['--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--disable-shm=yes', '--realtime=no', '--high-priority=no', '--log-level=error', '-n',
    '--load=module-native-protocol-unix socket=/tmp/pulse.sock auth-anonymous=1', '--load=module-null-sink sink_name=out'],
  { stdio: ['ignore', 'ignore', 'inherit'] });
  const end = Date.now() + 5000;
  while (!fs.existsSync('/tmp/pulse.sock')) {
    if (Date.now() > end || proc.exitCode !== null) throw new Error('pulseaudio did not start');
    await new Promise(r => setTimeout(r, 50));
  }
}

// Launch-time UA: what a site's popup sees on its very first request, before Tabs puts the customer's UA on it.
const FALLBACK_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// wayland: the compositor socket to draw on (compositor.js). An ordinary window with Chrome's own tabs and address bar;
// what people may do with those is limited by policy.json, not here. No --start-maximized: Chrome then asks before
// the compositor's first size arrives and keeps its default size.
export function launchChrome({ ua = FALLBACK_UA, wayland }) {
  const env = { ...process.env, WAYLAND_DISPLAY: wayland, LANGUAGE: 'ko' }; // LANGUAGE: Chrome's own menus and messages
  delete env.DISPLAY;
  return puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: false,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    env,
    args: [
      // shortcut: no sandbox, the container is the isolation boundary; use a non-root user + seccomp before production
      // (--test-type hides the warning bar about it)
      '--no-sandbox', '--test-type',
      '--force-device-scale-factor=1', `--user-agent=${ua}`,
      '--deny-permission-prompts', '--no-first-run', '--no-default-browser-check', '--password-store=basic',
      '--disable-dev-shm-usage', '--noerrdialogs', '--disable-session-crashed-bubble',
      '--lang=ko-KR', '--disable-features=Translate,MediaRouter',
      '--ozone-platform=wayland', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-zero-copy',
      'about:blank',
    ],
  });
}
