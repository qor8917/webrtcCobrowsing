import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenSize, createTouches, mouseToTouch, keyMessages, wheelMessage, createTyper } from '../input.js';
import { msg as scrcpyMsg, ACTION as A } from '../scrcpy.js';

// decode the fields of a scrcpy touch message the tests care about
const touch = b => ({ action: b[1], id: Number(b.readBigInt64BE(2)), x: b.readInt32BE(10), y: b.readInt32BE(14), pressure: b.readUInt16BE(22) });
const SIZE = { width: 584, height: 1264 };

test('screenSize: 1x a phone, density keeps dp = CSS px, capped to the 720x1600 panel', () => {
  assert.deepEqual(screenSize(390, 844), { width: 392, height: 848, density: 160 });
  const pc = screenSize(1600, 900);
  assert.deepEqual(pc, { width: 1280, height: 720, density: 128 });
  const tall = screenSize(400, 2000);
  assert.ok(tall.height <= 1600);
});

test('touches: new fingers go down, kept ones move, gone ones go up', () => {
  const sent = [];
  const apply = createTouches(b => sent.push(touch(b)));
  apply({ phase: 'start', from: 'customer', points: [{ x: 0.5, y: 0.5, id: 0 }] }, SIZE);
  apply({ phase: 'move', from: 'customer', points: [{ x: 0.5, y: 0.6, id: 0 }, { x: 0.1, y: 0.1, id: 1 }] }, SIZE);
  apply({ phase: 'end', from: 'customer', points: [] }, SIZE);
  assert.deepEqual(sent.map(t => [t.action, t.id]), [[0, 0], [2, 0], [0, 1], [1, 0], [1, 1]]);
  assert.deepEqual([sent[0].x, sent[0].y, sent[0].pressure], [292, 632, 0xffff]);
  assert.equal(sent[3].pressure, 0);
});

test('the agent\'s fingers never share ids with the customer\'s; one lifting leaves the other down', () => {
  const sent = [];
  const apply = createTouches(b => sent.push(touch(b)));
  apply({ phase: 'start', from: 'customer', points: [{ x: 0.2, y: 0.2, id: 0 }] }, SIZE);
  apply({ phase: 'start', from: 'agent', points: [{ x: 0.8, y: 0.8, id: 0 }] }, SIZE);
  apply({ phase: 'end', from: 'agent', points: [] }, SIZE);
  assert.deepEqual(sent.map(t => [t.action, t.id]), [[0, 0], [0, 10], [1, 10]]);
});

test('cancel lifts every finger of that sender; x=1 stays inside the screen', () => {
  const sent = [];
  const apply = createTouches(b => sent.push(touch(b)));
  apply({ phase: 'start', from: 'customer', points: [{ x: 1, y: 1, id: 2 }] }, SIZE);
  apply({ phase: 'cancel', from: 'customer', points: [{ x: 1, y: 1, id: 2 }] }, SIZE);
  assert.deepEqual(sent.map(t => [t.action, t.id]), [[0, 2], [1, 2]]);
  assert.deepEqual([sent[0].x, sent[0].y], [583, 1263]);
});

test('a PC mouse is one finger', () => {
  assert.deepEqual(mouseToTouch({ type: 'mouse', phase: 'down', x: 0.1, y: 0.2, from: 'agent' }),
    { type: 'touch', phase: 'start', points: [{ x: 0.1, y: 0.2, id: 0 }], from: 'agent' });
  assert.deepEqual(mouseToTouch({ type: 'mouse', phase: 'up', x: 0.1, y: 0.2, from: 'agent' }).points, []);
});

test('keys: characters are typed as text, special keys and Ctrl+letter as keycodes', () => {
  const k = m => keyMessages(m).map(b => [...b]);
  assert.deepEqual(k({ key: 'a' }), [[1, 0, 0, 0, 1, 0x61]]);
  assert.deepEqual(k({ key: 'a', phase: 'up' }), []);
  assert.deepEqual(k({ key: 'Enter' }).map(b => [b[0], b[1], b[5]]), [[0, 0, 66], [0, 1, 66]]);
  assert.deepEqual(k({ key: 'Backspace', phase: 'down' }).map(b => [b[1], b[5]]), [[0, 67]]);
  const ctrlC = keyMessages({ key: 'c', mods: 2 });
  assert.deepEqual(ctrlC.map(b => [b[1], b.readInt32BE(2), b.readInt32BE(10)]), [[0, 31, 0x3000], [1, 31, 0x3000]]);
  assert.deepEqual(k({ key: 'Control', mods: 2 }), []);
  assert.deepEqual(k({ key: 'Process' }), []);
});

test('every key that went down as a keycode comes up, whatever the modifiers are by then', () => {
  const k = m => keyMessages(m).map(b => [b[0], b[1], b[0] === 0 ? b.readInt32BE(2) : null]);
  // Ctrl let go before A: the A up arrives without Ctrl but must still lift KEYCODE_A
  assert.deepEqual(k({ key: 'a', code: 'KeyA', mods: 2, phase: 'down' }), [[0, 0, 29]]);
  assert.deepEqual(k({ key: 'a', code: 'KeyA', mods: 0, phase: 'up' }), [[0, 1, 29]]);
  // A typed as text, Ctrl pressed before A is let go: no stray keycode up
  assert.deepEqual(k({ key: 'b', code: 'KeyB', phase: 'down' }), [[1, 0, null]]);
  assert.deepEqual(k({ key: 'b', code: 'KeyB', mods: 2, phase: 'up' }), []);
});

test('wheel: down (dy>0) scrolls content up (negative vscroll), clamped to one step', () => {
  const b = wheelMessage({ x: 0.5, y: 0.5, dy: 300 }, SIZE);
  assert.deepEqual([b.readInt32BE(1), b.readInt32BE(5), b.readInt16BE(15)], [292, 632, -32768]);
  assert.equal(wheelMessage({ x: 0, y: 0, dy: -50 }, SIZE).readInt16BE(15), 16384);
  // fractional deltas (Windows display scaling) just under one notch must not overflow the 16-bit field
  assert.equal(wheelMessage({ x: 0, y: 0, dy: -99.99999237060547 }, SIZE).readInt16BE(15), 32767);
});

const paste = t => scrcpyMsg.setClipboard(t, true);

test('typer: only committed IME text is typed (composing text shows on the sender\'s page)', async () => {
  const sent = []; const t = createTyper(b => sent.push(b), 0);
  t.compose({ text: '하', end: false }); t.compose({ text: '한', end: false }); await t.idle();
  assert.deepEqual(sent, []);
  t.compose({ text: '한', end: true }); await t.idle();
  assert.deepEqual(sent, [paste('한')]);
});

test('typer: commits that arrive while waiting go out as one paste', async () => {
  const sent = []; const t = createTyper(b => sent.push(b), 30);
  t.compose({ text: '가', end: true }); await t.idle();
  t.compose({ text: '나', end: true }); t.compose({ text: '다', end: true }); await t.idle();
  assert.deepEqual(sent, [paste('가'), paste('나다')]);
});

test('typer: everything after a paste waits (the app may handle it out of order), and keeps its order', async () => {
  const sent = [], at = [], t0 = Date.now();
  const t = createTyper(b => { sent.push(b); at.push(Date.now() - t0); }, 60);
  t.key([Buffer.from('a')]); t.compose({ text: '가', end: true }); t.key([Buffer.from('k')]); t.compose({ text: '나', end: true });
  await t.idle();
  assert.deepEqual(sent, [Buffer.from('a'), paste('가'), Buffer.from('k'), paste('나')]);
  assert.ok(at[0] < 30, 'a key with no paste before it waits for nothing');
  assert.ok(at[2] - at[1] >= 55, `key ${at[2] - at[1]}ms after the paste`);
});
