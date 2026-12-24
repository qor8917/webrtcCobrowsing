import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { skip as noGpu } from './gpu.js';

const ctx = await setup();
after(() => ctx.close());

test('WebGL pages render on the CPU (SwiftShader) while page compositing stays in software', { skip: !noGpu && 'the CPU image only' }, async () => {
  const renderer = await ctx.tabs.activePage().evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  assert.match(renderer ?? 'no webgl', /SwiftShader/);
  const { gpu } = await (await ctx.browser.target().createCDPSession()).send('SystemInfo.getInfo');
  assert.equal(gpu.featureStatus.gpu_compositing, 'disabled_software');
});
