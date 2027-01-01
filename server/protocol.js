// Validation of client → server messages (trust boundary). See plan "메시지 프로토콜".
const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isNum = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const isUnit = v => isNum(v, 0, 1);
const optStr = (v, max) => v === undefined || isStr(v, max);
// CDP modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8
const optMods = v => v === undefined || isInt(v, 0, 15);
// the customer's browser identity (web/lib.js deviceInfo), applied to every shared tab (browser/tabs.js)
const isTz = v => isStr(v, 64) && /^[A-Za-z0-9_+\-/]+$/.test(v);
const isLangs = v => Array.isArray(v) && v.length <= 10 && v.every(l => isStr(l, 35) && /^[A-Za-z0-9-]+$/.test(l));
const isBrands = v => Array.isArray(v) && v.length <= 10 && v.every(b => isObj(b) && isStr(b.brand, 64) && isStr(b.version, 32));
const isUaData = v => isObj(v) && isBrands(v.brands) && (v.fullVersionList === undefined || isBrands(v.fullVersionList))
  && typeof v.mobile === 'boolean' && typeof v.wow64 === 'boolean'
  && ['platform', 'platformVersion', 'architecture', 'model', 'bitness'].every(k => isStr(v[k], 64));
const MAX_FILE_B64 = Math.ceil(7 * 1024 * 1024 * 4 / 3);

const ANY = ['agent', 'customer'];
const RULES = {
  join: [null, m => /^[A-Za-z0-9-]{1,64}$/.test(m.room ?? '') && ANY.includes(m.role)
    && (m.resume === undefined || typeof m.resume === 'boolean')],
  device: [['customer'], m => isInt(m.w, 200, 2000) && isInt(m.h, 200, 2000) && isNum(m.dpr, 1, 4) && isStr(m.ua, 512)
    && optStr(m.platform, 64) && (m.tz === undefined || isTz(m.tz)) && (m.langs === undefined || isLangs(m.langs))
    && (m.uaData === undefined || isUaData(m.uaData))],
  // the call: each side publishes to the Janus VideoRoom (offer) and answers the server's offer for the other side's feed
  'call-publish': [ANY, m => isObj(m.jsep) && m.jsep.type === 'offer' && typeof m.jsep.sdp === 'string' && (m.n === undefined || isInt(m.n, 0, 1e9))],
  'call-answer': [ANY, m => isObj(m.jsep) && m.jsep.type === 'answer' && typeof m.jsep.sdp === 'string'],
  'call-again': [ANY, () => true], // the other side's picture and voice did not get through
  'call-ice': [ANY, m => ['pub', 'sub', 'input', 'screen'].includes(m.target) && (m.candidate === null || isObj(m.candidate))],
  // the data channel for what they do on the shared screen (web/input-channel.js)
  'input-publish': [ANY, m => isObj(m.jsep) && m.jsep.type === 'offer' && typeof m.jsep.sdp === 'string' && (m.n === undefined || isInt(m.n, 0, 1e9))],
  leave: [ANY, () => true], // the call's own button: no reconnect grace
  screen: [ANY, m => typeof m.on === 'boolean'], // their own screen goes out in place of their camera
  'screen-marks': [ANY, m => typeof m.on === 'boolean'], // whether what the other side draws can be seen on that phone
  'screen-trouble': [ANY, m => isStr(m.detail, 300)], // for the log: why our app could not show it
  'screen-sends': [ANY, m => isStr(m.detail, 300)], // for the log: format, encoder, size and rate of the phone's screen
  // our app sends the phone's screen on a connection of its own (web/app-screen.js)
  'screen-publish': [ANY, m => isObj(m.jsep) && m.jsep.type === 'offer' && typeof m.jsep.sdp === 'string' && (m.n === undefined || isInt(m.n, 0, 1e9))],
  'share-start': [ANY, () => true],
  'share-stop': [ANY, () => true],
  'share-answer': [ANY, m => isObj(m.jsep) && m.jsep.type === 'answer' && typeof m.jsep.sdp === 'string'],
  'share-again': [ANY, () => true], // the shared browser did not get through
  'share-ice': [ANY, m => m.candidate === null || isObj(m.candidate)],
  touch: [ANY, m => ['start', 'move', 'end', 'cancel'].includes(m.phase) && Array.isArray(m.points) && m.points.length <= 5
    && m.points.every(p => isObj(p) && isUnit(p.x) && isUnit(p.y) && isInt(p.id, 0, 9))
    && (m.t === undefined || isNum(m.t, 0, 1e12))],
  wheel: [ANY, m => isUnit(m.x) && isUnit(m.y) && isNum(m.dy, -5000, 5000) && optMods(m.mods)],
  mouse: [ANY, m => ['down', 'move', 'up'].includes(m.phase) && isUnit(m.x) && isUnit(m.y) && (m.clicks === undefined || isInt(m.clicks, 1, 3)) && optMods(m.mods)],
  // any key (as KeyboardEvent.key/code); no phase = press (down + up)
  key: [ANY, m => isStr(m.key, 32) && m.key.length > 0 && optStr(m.code, 32) && optMods(m.mods)
    && (m.phase === undefined || m.phase === 'down' || m.phase === 'up')],
  text: [ANY, m => isStr(m.value, 10000) && isInt(m.selStart, 0, 10000) && isInt(m.selEnd, 0, 10000)],
  // the field the customer is typing in: dots for the agent, or readable again (browser/inject.js)
  private: [['customer'], m => typeof m.on === 'boolean'],
  // one points something out to the other (web/marks.js)
  mark: [ANY, m => isInt(m.id, 0, 1e9) && ['start', 'move', 'end'].includes(m.phase) && Array.isArray(m.points) && m.points.length <= 50
    && m.points.every(p => Array.isArray(p) && p.length === 2 && p.every(isUnit))],
  'file-reply': [ANY, m => isStr(m.id, 16) && Array.isArray(m.files)
    && m.files.every(f => isObj(f) && isStr(f.name, 255) && typeof f.data === 'string')
    && m.files.reduce((n, f) => n + f.data.length, 0) <= MAX_FILE_B64],
  // only the customer's device answers a site's location request, with its own position
  // how their line does (web/net.js), or that they stopped measuring
  net: [ANY, m => m.off === true || (isNum(m.loss, 0, 100) && (m.delay === undefined || isNum(m.delay, 0, 60000)))],
  // what they let the page use, or are still being asked for; and that they are choosing a screen to show
  'my-media': [ANY, m => ['asking', 'audio', 'video'].every(k => typeof m[k] === 'boolean')],
  'screen-asking': [ANY, m => typeof m.on === 'boolean'],
  // for the log: why a picture stands still (web/media.js)
  media: [ANY, m => ['live', 'muted', 'ended', 'off'].includes(m.camera) && ['hidden', 'sending', 'receiving', 'playing', 'self'].every(k => typeof m[k] === 'boolean')],
  // for the log: what was done about their camera's picture not going out, and whether the camera still gave any
  mend: [ANY, m => ['camera', 'connection'].includes(m.how) && typeof m.source === 'boolean'],
  // for the log: by which of Android's volumes the other side is heard (web/app-sound.js)
  sound: [ANY, m => ['normal', 'call', 'other'].includes(m.mode) && typeof m.aec === 'boolean' && Array.isArray(m.uses) && m.uses.length <= 4 && m.uses.every(u => ['voice', 'media', 'ring', 'other'].includes(u))
    && (m.waited === undefined || (Number.isInteger(m.waited) && m.waited >= 0 && m.waited < 600_000)) && (m.repair === undefined || ['begins', 'done'].includes(m.repair))],
  // the cat photos both look at (photos/view.js)
  'photo-ask': [ANY, m => isStr(m.text, 200) && m.text.trim().length > 0],
  'photo-drop': [ANY, m => isStr(m.key, 60) && m.key.length > 0],
  'photo-more': [ANY, () => true],
  'photo-open': [ANY, m => m.id === null || isInt(m.id, 1, Number.MAX_SAFE_INTEGER)],
  'photo-close': [ANY, () => true],
  'geo-reply': [['customer'], m => isStr(m.id, 16) && typeof m.ok === 'boolean'
    && (!m.ok || (isNum(m.lat, -90, 90) && isNum(m.lng, -180, 180) && isNum(m.acc, 0, 1e7)))],
};

// what comes over the data channel, and nothing else does (files are too big for it: they stay on the websocket)
export const INPUT_TYPES = new Set(['touch', 'wheel', 'mouse', 'key', 'text', 'private', 'mark']);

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
