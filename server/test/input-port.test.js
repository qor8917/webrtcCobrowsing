import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { openInputPort } from '../input-port.js';

const sendTo = async (port, text) => {
  const s = dgram.createSocket('udp4');
  await new Promise(r => s.send(text, port, '127.0.0.1', r));
  s.close();
  await new Promise(r => setTimeout(r, 50));
};

test('each input port hands on what Janus sends to it, as text', async () => {
  const got = [];
  const p = await openInputPort(s => got.push(s), { janusHost: '127.0.0.1' });
  await sendTo(p.port, '{"t":"한글"}');
  p.close();
  assert.deepEqual(got, ['{"t":"한글"}']);
  assert.equal(p.host, '127.0.0.1', 'our address on the network Janus is on: the server is on two');
});

test('packets from anyone but Janus are ignored (browser containers share the network)', async () => {
  const got = [];
  const p = await openInputPort(s => got.push(s), { janusHost: '127.0.0.2' });
  await sendTo(p.port, 'x');
  p.close();
  assert.deepEqual(got, []);
});
