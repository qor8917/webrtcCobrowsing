// Validation of client → server messages (trust boundary). See plan "메시지 프로토콜".
const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isNum = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const isUnit = v => isNum(v, 0, 1);
const optStr = (v, max) => v === undefined || isStr(v, max);

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const MAX_FILE_B64 = Math.ceil(7 * 1024 * 1024 * 4 / 3);

const ANY = ['agent', 'customer'];
const RULES = {
  join: [null, m => /^[A-Za-z0-9-]{1,64}$/.test(m.room ?? '') && ANY.includes(m.role)
    && (m.resume === undefined || typeof m.resume === 'boolean')],
  device: [['customer'], m => isInt(m.w, 200, 2000) && isInt(m.h, 200, 2000) && isNum(m.dpr, 1, 4) && isStr(m.ua, 512)],
  p2p: [ANY, m => isObj(m.data)],
  'share-start': [['agent'], () => true],
  'share-stop': [['agent'], () => true],
  'share-answer': [ANY, m => isObj(m.jsep) && m.jsep.type === 'answer' && typeof m.jsep.sdp === 'string'],
  'share-ice': [ANY, m => m.candidate === null || isObj(m.candidate)],
  touch: [ANY, m => ['start', 'move', 'end', 'cancel'].includes(m.phase) && Array.isArray(m.points) && m.points.length <= 5
    && m.points.every(p => isObj(p) && isUnit(p.x) && isUnit(p.y) && isInt(p.id, 0, 9))
    && (m.t === undefined || isNum(m.t, 0, 1e12))],
  wheel: [ANY, m => isUnit(m.x) && isUnit(m.y) && isNum(m.dy, -5000, 5000)],
  mouse: [ANY, m => ['down', 'move', 'up'].includes(m.phase) && isUnit(m.x) && isUnit(m.y) && (m.clicks === undefined || isInt(m.clicks, 1, 3))],
  key: [ANY, m => KEYS.has(m.key)],
  text: [ANY, m => isStr(m.value, 10000) && isInt(m.selStart, 0, 10000) && isInt(m.selEnd, 0, 10000)],
  tab: [ANY, m => ['new', 'close', 'activate'].includes(m.action) && optStr(m.id, 16)],
  nav: [ANY, m => ['go', 'back', 'forward', 'reload'].includes(m.action) && optStr(m.url, 2048)],
  'dialog-reply': [ANY, m => isStr(m.id, 16) && typeof m.accept === 'boolean' && optStr(m.text, 10000)],
  'pick-reply': [ANY, m => isStr(m.id, 16) && (isStr(m.value, 1000)
    || (Array.isArray(m.value) && m.value.length <= 100 && m.value.every(v => isStr(v, 1000))))],
  'file-reply': [ANY, m => isStr(m.id, 16) && Array.isArray(m.files)
    && m.files.every(f => isObj(f) && isStr(f.name, 255) && typeof f.data === 'string')
    && m.files.reduce((n, f) => n + f.data.length, 0) <= MAX_FILE_B64],
};

export const FORWARD_TYPES = new Set(['touch', 'wheel', 'mouse', 'key', 'text', 'tab', 'nav', 'dialog-reply', 'pick-reply', 'file-reply']);

export function validateClient(msg, role) {
  if (!isObj(msg) || !Object.hasOwn(RULES, msg.type)) return false;
  const [roles, check] = RULES[msg.type];
  if (roles === null ? role !== null : !roles.includes(role)) return false;
  return check(msg);
}

export function parseClientMessage(raw, role) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return null; }
  return validateClient(msg, role) ? msg : null;
}
