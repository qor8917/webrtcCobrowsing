import { mountpointBody, audioPort } from './janus.js';
import { INPUT_TYPES, parseClientMessage } from './protocol.js';
import { openInputPort } from './input-port.js';
import { createQuality, STEPS } from './quality.js';

// Rooms: one agent + one customer, P2P relay, reconnect grace, and the screen-share lifecycle
// (Janus mountpoint + a browser container taken from the warm pool (pool.js) + one Janus watcher per client).
const other = role => (role === 'agent' ? 'customer' : 'agent');
const ROLES = ['agent', 'customer'];
const RTP_PORTS = Array.from({ length: 25 }, (_, i) => 5000 + 4 * i); // 4 ports a share (janus.js audioPort): 5000-5099
const VIDEOROOM = 'janus.plugin.videoroom';
// each call video is capped at 1Mbps, as the clients' own sender cap (web/call.js MAX_VIDEO_BPS)
const CALL_BITRATE = STEPS[0].face * 1000;
const NET_GAP_MS = 4000; // a page reports its line every second: silence means the line is stuck
const ALONE = { w: 412, h: 780 }; // the shared screen until a customer has been there: a common phone
const identity = ({ ua, platform, langs, tz, uaData }) => ({ ua, platform, langs, tz, uaData });
// What is in a private field goes to nobody (the shared browser doesn't send it either). An agent alone may type in one
// (a password), so it is not marked as closed to them.
const withoutPrivate = (m, alone) => {
  const field = f => { if (!f.private) return f; const { value, selStart, selEnd, ...rest } = f; return { ...rest, private: !alone }; };
  return m.type === 'focus' ? field(m) : m.type === 'editables' ? { ...m, items: m.items.map(field) } : m;
};
let nextCallId = 1, nextFeed = 1;

export function createRooms({ janus, ctrlHandle, docker, pool, graceMs = 30000, keepMs = 30 * 60000, shareTimeoutMs = 15000, maxShares = 3, openInput = openInputPort, now = Date.now, photos = null }) {
  const rooms = new Map();
  const over = new Set(); // ended by one of the two: a page that comes back late must not open them again
  const usedPorts = new Set();
  let activeShares = 0;
  const send = (conn, msg) => { if (conn) conn.send(JSON.stringify(msg)); };
  // the cat photos (photos/view.js) are an extra: whatever is wrong with them, the call goes on
  const withPhotos = fn => { try { return photos ? fn(photos) : undefined; } catch (e) { console.error('photos', e.code ?? 'error'); } };
  const safe = async (what, fn) => { try { await fn(); } catch (e) { console.error(what, e.message); } };
  let videoCtrl = null; // one handle for VideoRoom create/destroy, attached on first use
  const ctrl = () => (videoCtrl ??= janus.attach(VIDEOROOM).catch(e => { videoCtrl = null; throw e; }));

  // Our ids start over with this process while Janus keeps running: what already has this id is an earlier process's leftover
  async function createFresh(handle, body, existsError, destroy) {
    try { await janus.message(handle, body); }
    catch (e) {
      if (!e.message.includes(`error ${existsError}:`)) throw e;
      await janus.message(handle, { request: 'destroy', ...destroy });
      await janus.message(handle, body);
    }
  }

  function getRoom(id) {
    if (!rooms.has(id)) {
      rooms.set(id, { id, conns: { agent: null, customer: null }, grace: { agent: null, customer: null }, away: { agent: false, customer: false }, left: { agent: false, customer: false }, input: { agent: null, customer: null }, net: { agent: null, customer: null }, device: null, share: null, lastInputFrom: null });
    }
    return rooms.get(id);
  }
  const present = (room, role) => Boolean(room.conns[role] || room.grace[role]);

  async function join(conn, { room: id, role, resume }) {
    if (role === 'agent' && !conn.isAgent) return send(conn, { type: 'login-required' });
    if (over.has(id)) return send(conn, { type: 'ended' });
    // only an agent opens a room: a finished one's link leads nowhere, and nobody can make up their own
    if (role === 'customer' && !rooms.has(id)) return send(conn, { type: 'no-room' });
    const room = getRoom(id);
    // the link is for the first browser that opens it (auth.js guestOf): the agent knows it too, and would be the customer
    if (role === 'customer' && (room.guest ??= conn.guest) !== conn.guest) return send(conn, { type: 'taken' });
    const old = room.conns[role];
    if (old && old !== conn) { old.replaced = true; old.close(); }
    const wasGrace = Boolean(room.grace[role]);
    clearTimeout(room.grace[role]);
    room.grace[role] = null;
    clearTimeout(room.closing);
    conn.room = room;
    conn.role = role;
    room.conns[role] = conn;
    room.left[role] = false;
    const resumed = resume && (wasGrace || old);
    // a socket-only reconnect keeps the call's media (browser <-> Janus) alive; a reloaded page publishes again
    if (!resumed) setScreen(room, role, false); // a page loaded again starts with the camera
    if (!resumed) dropNet(room, role);
    if (!resumed) await callOp(room, async () => { await dropInput(room, role); await dropScreen(room, role); await dropFeed(room, role); });
    send(conn, { type: 'joined', role, peerPresent: present(room, other(role)), published: Boolean(room.call?.pub[role]) });
    setAway(room, role, false);
    if (room.screen?.[other(role)]) send(conn, peerScreen(room, other(role)));
    if (!resumed) { room.media = { ...room.media, [role]: null }; room.sending = { ...room.sending, [role]: null }; lookStill(room, role); }
    if (room.still?.[other(role)]) send(conn, { type: 'peer-still', still: true });
    if (room.media?.[other(role)]) send(conn, { type: 'peer-media', ...room.media[other(role)] });
    if (room.away[other(role)] && present(room, other(role))) send(conn, { type: 'peer-away', away: true });
    if (!resumed) send(room.conns[other(role)], { type: 'peer-joined' });
    withPhotos(p => p.joined(room, conn, ROLES.every(r => present(room, r))));
    applyNet(room);
    // the other side may have (re)published while this one was away
    await callOp(room, () => subscribe(room, role));
    if (room.share?.ready) {
      await watch(room, role);
      send(room.share?.agentConn, { type: 'resync' });
    }
  }

  // dropped: the connection went away and did not come back, nobody pressed leave. A phone does that to a page in the
  // background, such as the agent's while the link is being sent: the room stays, so the customer can come in and wait.
  // their page is in the background: the phone stops its camera, and a picture standing still looks broken
  // app: a phone's, where our app draws the marks on the screen itself. marks false: that phone does not let it
  const peerScreen = (room, role) => ({ type: 'peer-screen', on: room.screen[role], app: Boolean(room.screen[role] && room.call?.screen[role]?.up), ...(room.screen[role] && room.noMarks?.[role] && { marks: false }) });
  function setMarks(room, role, on) {
    room.noMarks ??= {};
    if (Boolean(room.noMarks[role]) === !on) return;
    room.noMarks[role] = !on;
    console.log('screen', role, on ? 'marks can be seen on that phone' : 'marks NOT allowed on that phone: the other side gets no drawing button');
    if (room.screen?.[role]) send(room.conns[other(role)], peerScreen(room, role));
  }
  // someone shows their own screen in place of their camera: small writing needs more than a face
  function setScreen(room, role, on) {
    room.screen ??= { agent: false, customer: false };
    if (room.screen[role] === on) return;
    room.screen[role] = on;
    room.drawn = false;
    if (on) withPhotos(p => p.shared(room));
    console.log('screen', role, on ? 'shown' : 'over');
    lookStill(room, role);
    send(room.conns[other(role)], peerScreen(room, role));
    if (room.call) callOp(room, () => fitFace(room, other(role)));
  }

  function setAway(room, role, away) {
    if (room.away[role] === away) return;
    room.away[role] = away;
    send(room.conns[other(role)], { type: 'peer-away', away });
  }

  // they are here and their camera is on, but no picture comes
  function lookStill(room, role) {
    const seen = room.sending?.[role], still = Boolean(seen && !seen.sending && !seen.hidden && seen.camera !== 'off' && room.media?.[role]?.video && !room.screen?.[role]);
    room.still ??= {};
    if (Boolean(room.still[role]) === still) return;
    room.still[role] = still;
    send(room.conns[other(role)], { type: 'peer-still', still });
  }

  async function leave(room, role, { dropped = false } = {}) {
    room.grace[role] = null;
    withPhotos(p => p.left(room, role)); // first: the pictures are closed to them at once
    room.away[role] = false; // peer-left says it
    if (room.media) room.media[role] = null;
    if (room.sending) room.sending[role] = null;
    if (room.still) room.still[role] = false; // peer-left says it
    dropNet(room, role);
    setScreen(room, role, false);
    if (room.share) await stopShare(room, room.share);
    send(room.conns[other(role)], { type: 'peer-left' });
    const empty = !present(room, 'agent') && !present(room, 'customer');
    if (empty && dropped) room.closing = setTimeout(() => closeRoom(room), keepMs);
    else if (empty) rooms.delete(room.id);
    else applyNet(room);
    await callOp(room, async () => { await dropInput(room, role); await dropScreen(room, role); await dropFeed(room, role); });
    if (empty && !dropped) await closeRoom(room);
  }

  // The customer said goodbye: nobody is left to wait for, so it ends for the agent as well.
  // one of them pressed leave: over for both
  async function end(room, role) {
    const peer = other(role);
    over.add(room.id);
    if (over.size > 1000) over.delete(over.values().next().value);
    await leave(room, role);
    if (rooms.get(room.id) !== room) return; // the other one was not in
    send(room.conns[peer], { type: 'ended' });
    room.conns[peer] = null;
    clearTimeout(room.grace[peer]);
    clearTimeout(room.closing);
    await leave(room, peer);
  }

  async function closeRoom(room) {
    if (rooms.get(room.id) === room) rooms.delete(room.id);
    const call = room.call;
    if (call?.created) await safe('destroy videoroom', async () => janus.message(await ctrl(), { request: 'destroy', room: call.id }));
  }

  // ---- a weak line gets less picture (quality.js) ----
  const levelOf = (room, role) => room.net[role]?.quality.level ?? 0;
  const faceOff = (room, viewer) => Boolean(STEPS[levelOf(room, viewer)].faceOff && room.share?.ready);

  function onNet(room, role, msg) {
    const net = room.net[role] ??= { quality: createQuality({ now }), timer: null };
    clearTimeout(net.timer);
    if (msg.off) return;
    net.timer = setTimeout(() => onNet(room, role, { loss: 100 }), NET_GAP_MS);
    const was = net.quality.level;
    net.quality.report(msg);
    if (net.quality.level === was) return;
    console.log('net', role, `${was} -> ${net.quality.level}`, `loss ${Math.round(msg.loss)}%`, msg.delay === undefined ? '' : `delay ${Math.round(msg.delay)}ms`);
    applyNet(room);
  }

  function dropNet(room, role) {
    clearTimeout(room.net[role]?.timer);
    room.net[role] = null;
  }

  function applyNet(room) {
    const share = room.share;
    if (share?.ready) {
      // one encoder for both: the weaker line decides
      const kbps = STEPS[Math.max(...ROLES.map(r => levelOf(room, r)))].screen;
      if (kbps !== share.kbps) send(share.agentConn, { type: 'bitrate', kbps: share.kbps = kbps });
    }
    if (room.call) callOp(room, async () => { for (const role of ROLES) await safe('face', () => fitFace(room, role)); });
    for (const role of ROLES) {
      const conn = room.conns[role];
      const state = { type: 'net-state', self: levelOf(room, role), peer: levelOf(room, other(role)), faceOff: faceOff(room, role) };
      if (!conn || JSON.stringify(state) === (conn.netState ?? '{"type":"net-state","self":0,"peer":0,"faceOff":false}')) continue;
      conn.netState = JSON.stringify(state);
      send(conn, state);
    }
  }

  // what the viewer sees of the other side: Janus tells that browser how much to send
  async function fitFace(room, viewer) {
    const call = room.call, sender = other(viewer), pub = call.pub[sender], sub = call.sub[viewer];
    const step = STEPS[levelOf(room, viewer)], forScreen = Math.round(step.screen * 5 / 3) * 1000, screen = call.screen[sender], forPhone = step.screen * 1000;
    if (screen && screen.bitrate !== forPhone) {
      screen.bitrate = forPhone;
      await janus.message(screen.h, { request: 'configure', bitrate: forPhone });
    }
    // while the app sends the screen, nobody looks at the camera
    const bitrate = screen?.up ? 64_000 : room.screen?.[sender] ? forScreen : step.face * 1000;
    if (pub && bitrate !== (call.bitrate[sender] ?? CALL_BITRATE)) {
      call.bitrate[sender] = bitrate;
      await janus.message(pub, { request: 'configure', bitrate });
    }
    const off = faceOff(room, viewer);
    if (sub?.video && off !== Boolean(sub.off)) {
      sub.off = off;
      await janus.message(sub.h, { request: 'configure', streams: [{ mid: sub.video, send: !off }] });
    }
  }

  // ---- the call: Janus VideoRoom, one publisher per side, each side subscribed to the other's feed ----
  // call steps of both sides touch the same handles: run them one at a time per room
  function callOp(room, fn) {
    room.callOps = (room.callOps ?? Promise.resolve()).then(fn).catch(e => console.error('call', e.message));
    return room.callOps;
  }

  // both sides' cameras and input channels are publishers in one private VideoRoom
  async function openCall(room) {
    room.call ??= { id: nextCallId++, created: false, feed: {}, pub: {}, sub: {}, bitrate: {}, screen: {}, voice: {}, face: {} };
    const call = room.call;
    if (!call.created) {
      await createFresh(await ctrl(), { request: 'create', room: call.id, permanent: false, is_private: true, publishers: 6, bitrate: CALL_BITRATE,
        videocodec: 'h264', h264_profile: '42e01f', // phones have a chip for it. One format only: Janus switches from face to screen within one
        opus_fec: true }, // a lost bit of voice is rebuilt from the next packet
        427, { room: call.id });
      call.created = true;
    }
    return call;
  }

  const videoMid = sdp => sdp.split(/\r?\nm=/).find(s => s.startsWith('video'))?.match(/a=mid:(\S+)/)?.[1] ?? null;
  async function publish(room, role, offer, n) {
    const call = await openCall(room);
    await dropFeed(room, role, { keepSub: true });
    const h = await janus.attach(VIDEOROOM);
    call.pub[role] = h;
    call.voice[role] = offer.sdp.split(/\r?\nm=/).find(s => s.startsWith('audio'))?.match(/a=mid:(\S+)/)?.[1] ?? (/^m=/m.test(offer.sdp) ? null : '0'); // null: no microphone
    call.face[role] = videoMid(offer.sdp);
    call.bitrate[role] = undefined; // a new publisher starts at the room's
    const feed = nextFeed++;
    // Janus lets others subscribe to a feed only once its WebRTC media is up ("No such feed" before that)
    janus.on(h, m => {
      if (m.janus === 'webrtcup' && call.pub[role] === h) callOp(room, () => { call.feed[role] = feed; return subscribe(room, other(role)); });
    });
    await janus.message(h, { request: 'join', ptype: 'publisher', room: call.id, id: feed });
    const { jsep } = await janus.message(h, { request: 'publish', audio: true, video: true }, offer);
    send(room.conns[role], { type: 'call-pub-answer', n, jsep });
    await fitFace(room, other(role));
    await subscribe(room, role); // this side watches the other, if the other's media is already up
  }

  async function subscribe(room, viewer) {
    const call = room.call, conn = room.conns[viewer];
    const feed = call?.feed[other(viewer)] ?? null;
    const screen = call?.screen[other(viewer)], shown = screen?.up ? screen.feed : null;
    if ((!feed && !shown) || !conn || (call.sub[viewer]?.feed === feed && call.sub[viewer].shown === shown)) return;
    if (await switchPicture(room, viewer, feed, shown)) return fitFace(room, viewer);
    if (call.sub[viewer]) await safe('detach', () => janus.detach(call.sub[viewer].h));
    const h = await janus.attach(VIDEOROOM);
    call.sub[viewer] = { h, feed, shown };
    const { data, jsep } = await janus.message(h, { request: 'join', ptype: 'subscriber', room: call.id,
      streams: shown ? [...(feed && call.voice[other(viewer)] ? [{ feed, mid: call.voice[other(viewer)] }] : []), { feed: shown }] : [{ feed }] });
    call.sub[viewer].video = data.streams?.find(s => s.type === 'video')?.mid;
    send(conn, { type: 'call-offer', jsep });
    await fitFace(room, viewer);
  }

  // From the face to the phone's screen or back on the connection that is there: a new one would interrupt the voice.
  async function switchPicture(room, viewer, feed, shown) {
    const call = room.call, sub = call.sub[viewer], from = other(viewer), mid = shown ? call.screen[from].mid : call.face[from];
    if (!sub?.video || !mid || !feed || sub.feed !== feed || sub.lost) return false;
    const r = await janus.message(sub.h, { request: 'switch', streams: [{ feed: shown ?? feed, mid, sub_mid: sub.video }] }).catch(e => console.warn('switch', e.message));
    if (!r?.data?.changes) return false;
    sub.shown = shown;
    return true;
  }

  // the phone's screen from our app: a feed of its own, which the other side then gets in place of the camera
  async function publishScreen(room, role, offer, n) {
    const call = await openCall(room);
    await dropScreen(room, role);
    const h = await janus.attach(VIDEOROOM), screen = call.screen[role] = { h, mid: videoMid(offer.sdp), feed: nextFeed++, up: false, bitrate: CALL_BITRATE };
    janus.on(h, m => {
      if (m.janus === 'hangup') lose(call, role, screen); // older apps close it before they say so
      if (m.janus === 'webrtcup') callOp(room, () => {
        if (call.screen[role] !== screen) return;
        screen.up = true;
        setScreen(room, role, true);
        return subscribe(room, other(role));
      });
    });
    await janus.message(h, { request: 'join', ptype: 'publisher', room: call.id, id: screen.feed });
    const { jsep } = await janus.message(h, { request: 'publish', audio: false, video: true }, offer);
    send(room.conns[role], { type: 'screen-answer', n, jsep });
    await fitFace(room, other(role));
  }

  // Janus takes away the picture of whoever looks at it: nothing is left there to switch
  function lose(call, role, screen) {
    const sub = call.sub[other(role)];
    if (sub?.shown === screen.feed) sub.lost = true;
  }

  async function dropScreen(room, role, { look = false } = {}) {
    const screen = room.call?.screen[role];
    if (!screen) return;
    room.call.screen[role] = null;
    if (look) await subscribe(room, other(role)); // the face first: only then is nobody looking at the screen
    lose(room.call, role, screen);
    await safe('detach', () => janus.detach(screen.h));
  }

  // drop a side's publisher and the other side's subscription to it (and, unless kept, this side's own subscription)
  async function dropFeed(room, role, { keepSub = false } = {}) {
    const call = room.call;
    if (!call) return;
    const handles = [call.pub[role], call.sub[other(role)]?.h, keepSub ? null : call.sub[role]?.h];
    call.pub[role] = null; call.feed[role] = null; call.sub[other(role)] = null;
    if (!keepSub) call.sub[role] = null;
    for (const h of handles) if (h) await safe('detach', () => janus.detach(h));
  }

  // ---- input: a data channel to Janus, which hands each message on to a UDP port of ours. Nobody subscribes to it. ----
  async function publishInput(room, role, offer, n) {
    const call = await openCall(room);
    await dropInput(room, role);
    const input = room.input[role] = { h: null, port: null, next: 0 };
    try {
      input.port = await openInput(raw => onInput(room, role, input, raw));
      const h = input.h = await janus.attach(VIDEOROOM);
      const feed = nextFeed++;
      await janus.message(h, { request: 'join', ptype: 'publisher', room: call.id, id: feed });
      const { jsep } = await janus.message(h, { request: 'publish', audio: false, video: false, data: true }, offer);
      await janus.message(await ctrl(), { request: 'rtp_forward', room: call.id, publisher_id: feed,
        host: input.port.host, host_family: 'ipv4', data_port: input.port.port });
      send(room.conns[role], { type: 'input-answer', n, jsep });
    } catch (e) {
      console.error('input channel', e.message);
      await dropInput(room, role);
    }
  }

  async function dropInput(room, role) {
    const input = room.input[role];
    if (!input) return;
    room.input[role] = null;
    input.port?.close();
    if (input.h) await safe('detach', () => janus.detach(input.h));
  }

  function onInput(room, role, input, raw) {
    if (room.input[role] !== input) return;
    const msg = parseClientMessage(raw, role);
    if (!msg || !INPUT_TYPES.has(msg.type)) return console.log('rejected input from', role);
    const { n, ...rest } = msg;
    if (n > input.next) console.error(`input: ${n - input.next} lost from ${role}`);
    input.next = n + 1;
    if (rest.type === 'mark') { // for the other person, not the page
      if (!room.drawn && (room.screen?.agent || room.screen?.customer)) { room.drawn = true; console.log('screen first mark by', role); }
      if (room.share?.ready || room.screen?.agent || room.screen?.customer) send(room.conns[other(role)], rest);
      return;
    }
    toBrowser(room, role, rest);
  }

  function toBrowser(room, role, msg) {
    const share = room.share;
    if (!share?.ready) return;
    // a mouse passing over the screen is not input: a file picker goes to whoever clicked
    if (msg.phase !== 'move') room.lastInputFrom = role;
    const alone = role === 'agent' && !present(room, 'customer');
    send(share.agentConn, { ...msg, from: role, ...(alone && { alone }) });
  }

  async function startShare(room) {
    if (room.share) return;
    const agentConn = room.conns.agent;
    const port = RTP_PORTS.find(p => !usedPorts.has(p));
    if (activeShares >= maxShares || port === undefined) return send(agentConn, { type: 'share-error', reason: 'busy' });

    const share = { port, handles: {}, containerId: null, agentConn: null, ready: false, stopped: false, kbps: STEPS[0].screen };
    room.share = share;
    withPhotos(p => p.shared(room));
    usedPorts.add(port);
    activeShares++;
    share.timer = setTimeout(() => stopShare(room, share, 'timeout'), shareTimeoutMs);
    try {
      await createFresh(ctrlHandle, mountpointBody(port, port), 456, { id: port, permanent: false });
      const box = await pool.take();
      share.containerId = box.id;
      // stopped while we waited for a container: stopShare could not remove it yet
      if (share.stopped) { await safe('remove late container', () => docker.removeContainer(box.id)); return; }
      share.agentConn = box.conn;
      box.conn.share = share;
      box.conn.room = room;
      const d = share.device = room.device ?? ALONE;
      send(box.conn, { type: 'claim', w: d.w, h: d.h, ...identity(d), rtpPort: port, audioPort: audioPort(port) });
    } catch (e) {
      console.error('share start', e.message);
      await stopShare(room, share, 'failed');
    }
  }

  // The shared browser follows the customer's device: turned, unfolded, or only now come in.
  // Clients resend their device on every (re)join; only a real change restarts the capture.
  function syncDevice(room) {
    const share = room.share, was = share?.device, now = room.device;
    if (!share?.ready || !now || was === now) return;
    share.device = now;
    if (was.w !== now.w) for (const role of ROLES) sendSize(room, role);
    const who = JSON.stringify(identity(was)) !== JSON.stringify(identity(now));
    if (who || was.w !== now.w || was.h !== now.h) send(share.agentConn, { type: 'resize', w: now.w, h: now.h, ...(who && identity(now)) });
  }

  // how wide the shared page is in its own pixels: marks on it are sized in those (web/marks.js)
  const sendSize = (room, role) => send(room.conns[role], { type: 'share-size', w: room.share.device.w });

  async function stopShare(room, share, errorReason) {
    if (share.stopped) return;
    share.stopped = true;
    console.log('share stop', errorReason ?? 'stopped', share.containerId?.slice(0, 12) ?? '-');
    clearTimeout(share.timer);
    if (room.share === share) {
      room.share = null;
      for (const role of ROLES) send(room.conns[role], errorReason ? { type: 'share-error', reason: errorReason } : { type: 'share-stopped' });
    }
    applyNet(room); // a face that gave way comes back
    if (share.agentConn) share.agentConn.share = null;
    for (const h of Object.values(share.handles)) await safe('detach', () => janus.detach(h));
    await safe('destroy mountpoint', () => janus.message(ctrlHandle, { request: 'destroy', id: share.port, permanent: false }));
    if (share.containerId) await safe('remove container', () => docker.removeContainer(share.containerId));
    usedPorts.delete(share.port);
    activeShares--;
  }

  async function watch(room, role) {
    const share = room.share;
    if (!share?.ready || !room.conns[role]) return;
    try {
      if (share.handles[role]) await safe('detach', () => janus.detach(share.handles[role]));
      const h = await janus.attach();
      share.handles[role] = h;
      const { jsep } = await janus.message(h, { request: 'watch', id: share.port });
      sendSize(room, role);
      send(room.conns[role], { type: 'share-offer', jsep });
    } catch (e) {
      console.error('watch', e.message);
      send(room.conns[role], { type: 'share-error', reason: 'failed' });
    }
  }

  return {
    isOpen: id => rooms.has(id),
    // two people in a room, one of them perhaps only cut off for the moment, or a shared screen: the graphics card is theirs
    inCall: () => [...rooms.values()].some(room => room.share || ROLES.every(role => present(room, role))),
    // nobody has pressed leave: whoever is out of it now lost the page or the line
    isOngoing: id => rooms.has(id) && !rooms.get(id).left.agent && !rooms.get(id).left.customer,
    // leaving without being in the page any more (phone.html)
    async hangUp(id, role) {
      const room = rooms.get(id), conn = room?.conns[role];
      if (!room) return;
      if (conn) { conn.replaced = true; conn.close(); room.conns[role] = null; }
      clearTimeout(room.grace[role]);
      clearTimeout(room.closing);
      room.left[role] = true;
      await end(room, role);
    },
    isOver: id => over.has(id),
    // may that browser have this cat photo: the customer's, in the room at this moment, for what the call shows. guest: auth.js guestOf
    mayView(id, guest, photoId) {
      const room = rooms.get(id), conn = room?.conns.customer;
      return Boolean(guest && conn && conn.guest === guest && present(room, 'agent') && withPhotos(p => p.shows(room, photoId)));
    },
    occupied: (id, role) => Boolean(rooms.get(id)?.conns[role]),
    async onClientMessage(conn, msg) {
      if (msg.type === 'join') { console.log('join', msg.room, msg.role, msg.resume ? 'resume' : ''); if (!conn.room) await join(conn, msg); return; }
      const room = conn.room;
      if (!room || room.conns[conn.role] !== conn) return;
      const share = room.share;
      switch (msg.type) {
        case 'leave':
          room.conns[conn.role] = null; // its socket closing later finds nothing to do
          room.left[conn.role] = true;
          return end(room, conn.role);
        case 'call-publish': return callOp(room, () => publish(room, conn.role, msg.jsep, msg.n));
        case 'input-publish': return callOp(room, () => publishInput(room, conn.role, msg.jsep, msg.n));
        case 'call-answer': {
          const h = room.call?.sub[conn.role]?.h;
          if (h) await janus.message(h, { request: 'start' }, msg.jsep);
          return;
        }
        case 'call-again': return callOp(room, async () => {
          const call = room.call, old = call?.sub[conn.role];
          if (!old || room.conns[conn.role] !== conn) return;
          console.log('call', conn.role, 'did not get the other side: another try');
          call.sub[conn.role] = null;
          await safe('detach', () => janus.detach(old.h));
          await subscribe(room, conn.role);
        });
        case 'call-ice': {
          const h = { pub: room.call?.pub[conn.role], sub: room.call?.sub[conn.role]?.h, input: room.input[conn.role]?.h, screen: room.call?.screen[conn.role]?.h }[msg.target];
          if (h) await janus.trickle(h, msg.candidate);
          return;
        }
        case 'device': {
          room.device = { w: msg.w, h: msg.h, dpr: msg.dpr, ua: msg.ua, platform: msg.platform, langs: msg.langs, tz: msg.tz, uaData: msg.uaData };
          return syncDevice(room);
        }
        case 'net': return onNet(room, conn.role, msg);
        case 'media': setAway(room, conn.role, msg.hidden); room.sending = { ...room.sending, [conn.role]: msg }; lookStill(room, conn.role); return console.log('media', conn.role, msg.hidden ? 'page hidden,' : 'page shown,', `camera ${msg.camera},`,
          msg.sending ? 'sending,' : 'NOT sending,', msg.receiving ? 'receiving,' : 'NOT receiving,', msg.playing ? 'playing' : 'NOT playing', msg.self ? '' : '(own picture stands still)');
        case 'mend': return console.log('mend', conn.role, `opens the ${msg.how} again, the camera`, msg.source ? 'gives pictures' : 'gives none');
        case 'sound': return console.log('sound', conn.role, `phone in ${msg.mode} mode, heard by`, msg.uses.join(' and ') || 'nothing', msg.aec ? '' : '(no echo canceller of its own)',
          msg.waited === undefined ? '' : `(started ${msg.waited}ms after the microphone)`, msg.repair ? `(starting it again: ${msg.repair})` : '');
        case 'my-media': {
          const { asking, audio, video } = msg;
          room.media = { ...room.media, [conn.role]: { asking, audio, video } };
          lookStill(room, conn.role);
          console.log('allowed', conn.role, asking ? 'being asked' : `microphone ${audio ? 'yes' : 'NO'}, camera ${video ? 'yes' : 'NO'}`);
          return send(room.conns[other(conn.role)], { type: 'peer-media', asking, audio, video });
        }
        case 'screen-asking': return send(room.conns[other(conn.role)], { type: 'peer-screen-asking', on: msg.on });
        case 'screen':
          setScreen(room, conn.role, msg.on);
          if (msg.on) return;
          return callOp(room, async () => { await dropScreen(room, conn.role, { look: true }); await subscribe(room, other(conn.role)); });
        case 'screen-trouble': return console.log('screen', conn.role, 'trouble', JSON.stringify(msg.detail));
        case 'screen-sends': return console.log('screen', conn.role, 'sends', JSON.stringify(msg.detail));
        case 'screen-marks': return setMarks(room, conn.role, msg.on);
        case 'screen-publish': withPhotos(p => p.shared(room)); return callOp(room, () => publishScreen(room, conn.role, msg.jsep, msg.n));
        case 'share-start': return startShare(room);
        case 'share-stop': return share && stopShare(room, share);
        case 'share-again':
          if (!room.share?.handles[conn.role] || room.conns[conn.role] !== conn) return;
          console.log('share', conn.role, 'did not get it: another try');
          return watch(room, conn.role);
        case 'share-answer':
          if (share?.handles[conn.role]) await janus.message(share.handles[conn.role], { request: 'start' }, msg.jsep);
          return;
        case 'share-ice':
          if (share?.handles[conn.role]) await janus.trickle(share.handles[conn.role], msg.candidate);
          return;
        case 'geo-reply': // an answer, not input: lastInputFrom stays
          if (share?.ready) send(share.agentConn, msg);
          return;
        case 'file-reply': return toBrowser(room, conn.role, msg);
        case 'photo-ask': case 'photo-drop': case 'photo-more': case 'photo-open': case 'photo-close':
          withPhotos(p => p.onMessage(room, conn, msg)); // not waited for: the model may take a minute
          return;
      }
    },

    async onClientClose(conn) {
      const room = conn.room;
      if (!room || conn.replaced || room.conns[conn.role] !== conn) return;
      room.conns[conn.role] = null;
      clearTimeout(room.net[conn.role]?.timer);
      setAway(room, conn.role, true);
      room.grace[conn.role] = setTimeout(() => leave(room, conn.role, { dropped: true }), graceMs);
    },

    // a container socket belongs to the pool until a share claims it
    async onAgentMessage(conn, msg) {
      const share = conn.share;
      if (!share) return pool.onMessage(conn, msg);
      const room = conn.room;
      if (msg.type === 'health-ok') return; // a pool health check answered after the claim
      if (msg.type === 'ready') {
        clearTimeout(share.timer);
        share.ready = true;
        syncDevice(room); // they may have come in while it was starting
        applyNet(room);
        await Promise.all(ROLES.map(role => watch(room, role)));
      } else if (msg.type === 'geo-request') {
        if (room.conns.customer) send(room.conns.customer, msg); // the customer's location: theirs to allow
        else send(conn, { type: 'geo-reply', id: msg.id, ok: false });
      } else if (msg.type === 'filechooser' || msg.type === 'clipboard') {
        send(room.conns[room.lastInputFrom ?? 'agent'], msg);
      } else {
        send(room.conns.customer, withoutPrivate(msg));
        send(room.conns.agent, withoutPrivate(msg, !present(room, 'customer')));
      }
    },

    async onAgentClose(conn) {
      if (!conn.share) return pool.onClose(conn);
      if (!conn.share.stopped) await stopShare(conn.room, conn.share, 'failed');
    },
  };
}
