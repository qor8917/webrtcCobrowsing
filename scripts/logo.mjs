// Draws the logo's pictures from web/logo.js: the still one for pages and the app icons. Run after changing the logo:
//   docker run --rm --init -u 0 --shm-size 1g -v "$PWD/web:/web" -v "$PWD/scripts/logo.mjs:/logo.mjs:ro" --entrypoint node cobrowse-browser-gpu /logo.mjs
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const puppeteer = (await import(pathToFileURL(createRequire('/app/package.json').resolve('puppeteer-core')))).default;
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
const module = 'data:text/javascript;base64,' + fs.readFileSync('/web/logo.js').toString('base64');
// mark: how much of the picture the logo fills; corner: of the plate, null for no plate. A maskable icon is cut to any shape by the phone.
for (const [file, size, mark, corner] of [['logo.png', 384, 1, null], ['icon-192.png', 192, .94, .23], ['icon-512.png', 512, .94, .23], ['icon-maskable.png', 512, .74, 0]]) {
  const url = await page.evaluate(async (module, size, mark, corner) => {
    const { painter, pose, TURN } = await import(module);
    const [logo, out] = [size * mark, size].map(n => Object.assign(document.createElement('canvas'), { width: Math.round(n), height: Math.round(n) }));
    painter(logo, { aa: 3, keep: true })(pose(TURN));
    const c = out.getContext('2d');
    if (corner !== null) {
      const g = c.createLinearGradient(0, 0, 0, size);
      g.addColorStop(0, '#FFFFFF'); g.addColorStop(1, '#D9E4F8');
      c.fillStyle = g; c.beginPath(); c.roundRect(0, 0, size, size, size * corner); c.fill();
    }
    c.drawImage(logo, (size - logo.width) / 2, (size - logo.height) / 2);
    return out.toDataURL('image/png');
  }, module, size, mark, corner);
  fs.writeFileSync('/web/' + file, Buffer.from(url.split(',')[1], 'base64'));
}
await browser.close();
