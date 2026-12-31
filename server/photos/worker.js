// Gives the stored photos to the model one at a time, and only while nobody is in a call: the model and the shared
// screen use the same graphics card. Nothing is logged but numbers, times and error codes.
import { readFileSync } from 'node:fs';

const SLOW = 10; // times everyMs after a failure that would only repeat at once
const ALONE_TRIES = 5; // 5xx in a row for the only photo waiting, before it is taken for the photo's own fault
// ai.describe's errors that say the model cannot be asked: off, not downloaded (404), not ready (503)
const AWAY = /^ollama (unreachable\b|404$|503$)/;
const SERVER = /^ollama 5\d\d$/; // may be the photo, may be graphics memory running out

export function createWorker({ store, ai, busy, everyMs = 3000 }) {
  let running = false, timer = null, step = null, poked = false;
  let working = false, aiDown = false, stuck = false, waiting = 0;
  let timedOut = null, analysed = 0, unwritten = null;
  const held = new Map(); // photos that got a 5xx, the longest ago first: { tries, analysed: the count then }

  function wait(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { step = run(); }, ms);
  }

  async function run() {
    timer = null;
    poked = false;
    let slow;
    try {
      slow = await one();
      if (slow !== null) stuck = false;
    } catch (e) {
      slow = true;
      if (!stuck) console.log(`photo analysis stuck ${e.code ?? 'error'}`); // the message may quote a memo or a path
      stuck = true;
    }
    step = null;
    if (running) wait(poked ? 0 : slow ? everyMs * SLOW : everyMs);
  }

  // A result that cannot be written (disk full) is kept, so that the model is not asked for it again
  function write(id, action) {
    unwritten = { id, action };
    action();
    unwritten = null;
  }

  // One photo, if there is one to do now. True: wait longer before the next; null: the store was not looked at
  async function one() {
    if (unwritten) {
      write(unwritten.id, unwritten.action);
      return false;
    }
    if (busy()) return null;
    const id = store.cats().length ? store.next([...held.keys()]) : null;
    if (id === null) {
      if (!store.waiting()) aiDown = false; // nothing to ask it for
      return false;
    }
    working = true;
    try {
      return await analyse(id);
    } finally {
      working = false;
      // next() gives nothing until this one is ended (does nothing if it is). Unwritten: it stays out, with its cats
      if (unwritten?.id !== id) store.putBack(id);
    }
  }

  const fail = id => write(id, () => store.fail(id));

  async function analyse(id) {
    const timedOutBefore = timedOut === id, before = held.get(id);
    timedOut = null;
    held.delete(id);
    const path = store.file(id, 'large');
    let jpeg;
    try { jpeg = readFileSync(path); } catch {
      fail(id); // or it would stand in front of all the others for good
      return false;
    }
    const started = Date.now();
    let memo;
    try { memo = await ai.describe(jpeg, store.handedCats(id)); } catch (e) {
      if (AWAY.test(e.message)) return aiDown = true;
      if (e.message === 'ollama timeout') {
        if (timedOutBefore) fail(id);
        else timedOut = id;
        return false;
      }
      aiDown = false;
      if (!SERVER.test(e.message)) {
        fail(id); // a bad answer, or a 4xx: this photo cannot be asked about
        return false;
      }
      const tries = (before?.tries ?? 0) + 1;
      // others got through since its last one; or there are no others to tell by
      if (before && analysed > before.analysed || tries >= ALONE_TRIES && store.waiting() === 1) fail(id);
      else held.set(id, { tries, analysed });
      return true;
    }
    aiDown = false;
    analysed++;
    const ms = Date.now() - started;
    write(id, () => {
      try {
        if (store.setMemo(id, memo)) console.log(`photo analysed ${id} ${ms}ms`);
      } catch (e) {
        if (e.message !== 'bad memo') throw e;
        store.fail(id);
      }
    });
    return false;
  }

  return {
    start() {
      if (running) return;
      running = true;
      if (!step) wait(0); // else the photo in progress arranges the next
    },
    // after an upload or an edit: do not wait for the next turn
    poke() {
      if (!running) return;
      if (step) poked = true;
      else wait(0);
    },
    // the photo in progress is finished; resolves when it is
    stop() {
      running = false;
      clearTimeout(timer);
      return step ?? Promise.resolve();
    },
    // resolves when the photo in progress is done: only then is the model free for a question
    idle: () => step ?? Promise.resolve(),
    state() {
      try { waiting = store.waiting(); } catch { /* the last known; stuck says the rest */ }
      return { waiting, working, aiDown: aiDown && waiting > 0, stuck };
    },
  };
}
