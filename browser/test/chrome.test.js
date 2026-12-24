import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startCompositor } from '../compositor.js';
import { launchChrome } from '../chrome.js';

test('on the compositor, WebGL and page compositing run on the NVIDIA GPU', { timeout: 30000 }, async () => {
  const comp = await startCompositor({ width: 500, height: 860 });
  let browser;
  try {
    browser = await launchChrome({ wayland: comp.display });
    const [page] = await browser.pages();
    const [renderer, size] = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl');
      return [gl?.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL), [outerWidth, outerHeight]];
    });
    assert.match(renderer ?? 'no webgl', /NVIDIA/);
    assert.deepEqual(size, [500, 860], 'the window fills the compositor output');
    const { gpu } = await (await browser.target().createCDPSession()).send('SystemInfo.getInfo');
    assert.equal(gpu.featureStatus.gpu_compositing, 'enabled');
    assert.match(gpu.featureStatus.rasterization, /^enabled/);
  } finally { await browser?.close().catch(() => {}); comp.stop(); }
});
