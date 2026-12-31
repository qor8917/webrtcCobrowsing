// Gives the stored photos to the model one at a time, and only while nobody is in a call: the model and the shared
// screen use the same graphics card. Nothing is logged but the number and the time.
import { readFileSync } from 'node:fs';

const SLOW = 10; // times everyMs while the model cannot be asked: every few seconds gets nowhere
// ai.describe's errors that say nothing about the photo: off, not downloaded (404), out of memory (500)
const AWAY = /^ollama (unreachable\b|\d+$)/;

export function createWorker({ store, ai, busy, everyMs = 3000 }) {
  let running = false, timer = null, step = null, poked = false, working = false, aiDown = false, timedOut = null;

  function wait(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { step = run(); }, ms);
  }

  async function run() {
    timer = null;
    poked = false;
    let slow;
    try { slow = await one(); } catch { slow = true; } // the store failed: at once it would only fail again
    step = null;
    if (running) wait(slow ? everyMs * SLOW : poked ? 0 : everyMs);
  }

  // one photo, if there is one to do now; true: wait longer before the next
  async function one() {
    if (busy() || !store.cats().length) return false;
    const id = store.next();
    if (id === null) return false;
    working = true;
    try {
      return await analyse(id);
    } finally {
      working = false;
      store.putBack(id); // next() gives nothing until this one is ended; does nothing if it already is
    }
  }

  async function analyse(id) {
    const again = timedOut === id;
    timedOut = null;
    let jpeg;
    try { jpeg = readFileSync(store.file(id, 'large')); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      store.fail(id); // or it would stand in front of all the others for good
      return false;
    }
    const started = Date.now();
    let memo;
    try { memo = await ai.describe(jpeg, store.handedCats(id)); } catch (e) {
      if (AWAY.test(e.message)) return aiDown = true;
      if (e.message === 'ollama timeout' && !again) timedOut = id;
      else {
        if (e.message !== 'ollama timeout') aiDown = false;
        store.fail(id);
      }
      return false;
    }
    aiDown = false;
    try { store.setMemo(id, memo); } catch (e) {
      if (e.message !== 'bad memo') throw e;
      store.fail(id);
      return false;
    }
    console.log(`photo analysed ${id} ${Date.now() - started}ms`);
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
    state: () => ({ waiting: store.waiting(), working, aiDown }),
  };
}
