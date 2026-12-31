// The 10-photo trial: a page on this PC where the owner grades what the model says (README.md).
// Photos, memos and questions stay between the page, this process and the model. The terminal and score.json get
// counts and times only.
import { createServer } from 'node:http';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAi } from '../../server/photos/ai.js';

const PORT = 8790;
// Names the page is opened by. Any other Host is a website that pointed its own name at this PC.
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const FILES = { '/': ['page.html', 'text/html'], '/score.js': ['score.js', 'text/javascript'] };
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const BODY = 8 * 1024 * 1024, REFERENCE = 256 * 1024;
// data: is for the reference photos the page keeps itself
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const count = v => Number.isSafeInteger(v) && v >= 0;
const tally = v => has(v, ['graded', 'right']) && count(v.graded) && count(v.right) && v.right <= v.graded;
const times = v => Array.isArray(v) && v.length <= 1000 && v.every(count);
// Exactly this shape, so no name, memo, question or file name can end up in the file.
const isScore = s => has(s, ['who', 'action', 'posture', 'questions', 'ms', 'ungraded'])
  && has(s.who, ['bright', 'dark']) && tally(s.who.bright) && tally(s.who.dark)
  && tally(s.action) && tally(s.posture) && tally(s.questions)
  && has(s.ms, ['describe', 'understand']) && times(s.ms.describe) && times(s.ms.understand)
  && has(s.ungraded, ['photos', 'questions']) && count(s.ungraded.photos) && count(s.ungraded.questions);

const text = v => typeof v === 'string' ? v.trim().slice(0, 200) : '';
// A cat's reference photo as the page sends it: a small JPEG in base64. undefined: none, null: not one.
function toReference(v) {
  if (v === undefined || v === null || v === '') return;
  if (typeof v !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return null;
  const b = Buffer.from(v, 'base64');
  return b.length <= REFERENCE && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? b : null;
}
function toCats(v) {
  if (!Array.isArray(v) || !v.length || v.length > 10 || !v.every(isObject)) return;
  const cats = v.map(c => ({ name: text(c.name), looks: text(c.looks), nicknames: (Array.isArray(c.nicknames) ? c.nicknames : []).map(text).filter(Boolean), photo: toReference(c.photo) }));
  if (cats.every(c => c.name && c.photo !== null)) return cats;
}

// what went wrong, as a word the page has a sentence for
const why = m => m.includes('unreachable') ? 'off' : m.includes('404') ? 'no-model' : m.includes('timeout') ? 'timeout' : m.includes('bad answer') ? 'bad' : 'error';

export function createTrial({ dir, url, model, fetch = globalThis.fetch, hosts = HOSTS, log = console.log }) {
  const ai = createAi({ url, model, fetch });
  const done = { describe: 0, understand: 0 }, failed = { describe: 0, understand: 0 };

  async function photos() {
    const names = (await readdir(dir, { withFileTypes: true }).catch(() => []))
      .filter(f => f.isFile() && !f.name.startsWith('.')).map(f => f.name);
    return {
      photos: names.filter(n => Object.hasOwn(TYPES, ext(n))).sort(),
      heic: names.filter(n => ['heic', 'heif'].includes(ext(n))).length,
    };
  }
  const ext = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

  async function status() {
    try {
      const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return (await r.json()).models.some(m => m.name === model) ? 'on' : 'no-model';
    } catch { /* not there */ }
    return 'off';
  }

  async function timed(kind, work) {
    const started = Date.now();
    try {
      const answer = await work();
      const ms = Date.now() - started;
      log(`${kind} ${++done[kind]}: ${ms}ms`);
      return [200, { answer, ms }];
    } catch (e) {
      log(`${kind} failed ${++failed[kind]}`);
      return [502, { error: why(e.message), ms: Date.now() - started }];
    }
  }

  const posts = {
    async '/describe'(body) {
      const cats = toCats(body.cats);
      const jpeg = Buffer.from(typeof body.image === 'string' ? body.image : '', 'base64');
      if (!cats || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return [400, { error: 'input' }];
      const [status, { answer, ...rest }] = await timed('describe', () => ai.describe(jpeg, cats));
      return [status, { memo: answer, ...rest }];
    },
    async '/understand'(body) {
      const cats = toCats(body.cats), question = text(body.question);
      if (!cats || !question) return [400, { error: 'input' }];
      const [status, { answer, ...rest }] = await timed('understand', () => ai.understand(question, cats));
      return [status, { query: answer, ...rest }];
    },
    // loads the model ahead, so the first time measured is not the loading
    async '/warm'() {
      try { await ai.warm(); return [200, {}]; }
      catch (e) { return [502, { error: why(e.message) }]; }
    },
    async '/score'(body) {
      if (!isScore(body)) return [400, { error: 'input' }];
      await writeFile(join(dir, 'score.json'), JSON.stringify({ model, ...body }, null, 2) + '\n');
      return [200, {}];
    },
  };

  async function handle(req, res) {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'content-type': type, 'content-security-policy': CSP, 'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    if (!hosts.includes(req.headers.host)) return send(403, { error: 'host' });
    const path = req.url.split('?')[0];
    if (req.method === 'POST' && Object.hasOwn(posts, path)) {
      // a page elsewhere cannot send this type without asking first, and nothing here says yes
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(415, { error: 'type' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > BODY) return send(413, { error: 'input' });
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks)); } catch { /* not JSON */ }
      if (!isObject(body)) return send(400, { error: 'input' });
      return send(...await posts[path](body));
    }
    if (req.method !== 'GET') return send(404, { error: 'none' });
    if (Object.hasOwn(FILES, path)) {
      const [file, type] = FILES[path];
      return send(200, await readFile(new URL(file, import.meta.url)), `${type}; charset=utf-8`);
    }
    if (path === '/favicon.ico') return send(204);
    if (path === '/status') return send(200, { ai: await status(), model });
    if (path === '/photos') return send(200, await photos());
    if (path.startsWith('/photos/')) {
      let name;
      try { name = decodeURIComponent(path.slice('/photos/'.length)); } catch { /* not a name */ }
      // only a name from the list, so no path leads anywhere else
      if ((await photos()).photos.includes(name)) return send(200, await readFile(join(dir, name)), TYPES[ext(name)]);
    }
    send(404, { error: 'none' });
  }

  // an error's message could name a file: only its code is printed
  return createServer((req, res) => handle(req, res).catch(e => { log(`failed: ${e.code ?? e.name}`); res.destroy(); }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createTrial({
    dir: fileURLToPath(new URL('../../photo-trial/', import.meta.url)),
    url: process.env.OLLAMA_URL || 'http://photo-ai:11434',
    model: process.env.PHOTO_MODEL || 'qwen3-vl:8b-instruct-q4_K_M',
  }).listen(PORT, '0.0.0.0', () => console.log(`http://127.0.0.1:${PORT}`));
}
