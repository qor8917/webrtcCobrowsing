import { spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

export async function startDisplay() {
  const proc = spawn('Xvfb', [':99', '-screen', '0', '2000x2000x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
  const end = Date.now() + 5000;
  while (!fs.existsSync('/tmp/.X11-unix/X99')) {
    if (Date.now() > end || proc.exitCode !== null) throw new Error('Xvfb did not start');
    await new Promise(r => setTimeout(r, 50));
  }
  return proc;
}

export function launchChrome({ dpr, ua }) {
  return puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: false,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    env: { ...process.env, DISPLAY: ':99' },
    args: [
      '--kiosk', '--window-position=0,0', '--window-size=2000,2000',
      // shortcut: no sandbox, the container is the isolation boundary; use a non-root user + seccomp before production
      '--no-sandbox',
      `--force-device-scale-factor=${dpr}`, `--user-agent=${ua}`,
      '--deny-permission-prompts', '--no-first-run', '--no-default-browser-check', '--password-store=basic',
      '--disable-dev-shm-usage', '--noerrdialogs', '--disable-session-crashed-bubble',
      '--lang=ko-KR', '--disable-features=Translate,MediaRouter',
      // no GPU here: WebGL (maps, 3D, charts) runs on SwiftShader; page compositing stays plain software.
      // shortcut: page shaders are JIT-compiled outside any sandbox; the container is the wall, as for --no-sandbox
      '--enable-unsafe-swiftshader',
    ],
  });
}
