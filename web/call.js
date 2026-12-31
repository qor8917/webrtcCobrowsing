// Signaling socket + the 1:1 call through the Janus VideoRoom (kept separate from the screen-share connection).
import { RTC } from './lib.js';
import { inApp, appVersion } from './phone.js';
import { createGate } from './sound-gate.js';
export function connect({ room, role, onMessage }) {
  let ws, resume = false, chain = Promise.resolve();
  const queue = [];
  function open() {
    ws = new WebSocket(`wss://${location.host}/ws`);
    const mine = ws, join = () => mine.send(JSON.stringify({ type: 'join', room, role, ...(resume && { resume: true }) }));
    ws.onopen = () => {
      join();
      queue.splice(0).forEach(s => ws.send(s));
    };
    // handlers are async (SDP/ICE); run them in arrival order
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.type === 'joined') resume = true; // not before: the first try may find no room yet
      // not open yet, finished, or the server restarted and the agent isn't back: keep asking
      if (m.type === 'no-room') { resume = false; setTimeout(() => { if (mine === ws && ws.readyState === 1) join(); }, 3000); }
      chain = chain.then(() => onMessage(m)).catch(console.error);
    };
    ws.onclose = e => { if (e.code !== 4000) setTimeout(open, 1000); };
  }
  open();
  return {
    // for what is stale in a second: dropped, not queued, while the line is down or full
    sendNow(obj) { if (ws.readyState === 1 && !ws.bufferedAmount) ws.send(JSON.stringify(obj)); },
    send(obj) { const s = JSON.stringify(obj); ws.readyState === 1 ? ws.send(s) : queue.push(s); },
    close() { ws.onclose = null; ws.close(); }, // for good: no reconnect
    // hold incoming messages until `promise` settles (e.g. the camera permission prompt), so an early offer isn't lost
    hold(promise) { chain = chain.then(() => promise).catch(() => {}); },
  };
}

// Chrome blocks autoplay *with sound* until the user has touched the page (the camera prompt doesn't count).
// Then play muted so the face shows, and let `askTap` offer an unmute that runs inside the user's tap.
export async function playRemote(video, askTap) {
  try { await video.play(); return; } catch (e) { if (e.name !== 'NotAllowedError') return; }
  video.muted = true;
  await video.play().catch(() => {});
  askTap(async () => { video.muted = false; await video.play().catch(() => {}); });
}

// One button for every blocked player (the call and the shared browser): one tap unmutes them all.
const waitingUnmutes = [];
export function askTapToUnmute(unmute) {
  waitingUnmutes.push(unmute);
  if (document.querySelector('.cb-unmute')) return;
  const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'cb-unmute', textContent: '🔊 탭해서 소리 켜기' });
  btn.onclick = () => { btn.remove(); waitingUnmutes.splice(0).forEach(f => f()); };
  document.body.append(btn);
}

// Each call video is capped at 1Mbps (a ceiling: WebRTC's congestion control still goes lower on a bad link).
export const MAX_VIDEO_BPS = 1_000_000;
export const MAX_SCREEN_BPS = 2_500_000; // small writing has to stay readable
export async function capVideoBitrate(pc, bps = MAX_VIDEO_BPS) {
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'video') continue;
    const p = s.getParameters();
    if (!p.encodings?.length) p.encodings = [{}];
    p.encodings.forEach(e => { e.maxBitrate = bps; });
    await s.setParameters(p).catch(e => console.warn('bitrate cap', e.message));
  }
}

// Off = disable the track: the call keeps flowing (silence, a black picture), no renegotiation. Returns true when on.
export function toggleTrack(stream, kind) {
  const t = stream.getTracks().find(t => t.kind === kind);
  t.enabled = !t.enabled;
  return t.enabled;
}

// No direct browser-to-browser link: each side sends its camera to Janus ("pub", send-only) and receives the
// other side's feed from Janus ("sub", receive-only). The server drives both through the VideoRoom plugin.
// The browser or the phone asks the person about camera and microphone, and they may take their time, allow only one, or
// say no. The call does not wait for it: the other side is seen and heard meanwhile, and whatever is allowed goes out then.
// onState({ asking, audio, video, trouble }): what goes out, and why something does not.
const ANSWER_MS = 10_000; // who has not answered the question by then is let in with a silent microphone
export async function startCall({ send, localVideo, remoteVideo, doc = globalThis.document, onState = () => {}, gate = createGate() }) {
  let stream = new MediaStream(), asking = false, joined = false, trouble = null;
  let offers = 0; // each offer has a number and its answer the same one: back from another app, two can be under way at once
  let pub = null, sub = null, facing = 'user', switching = false, closed = false, screen = null, onScreen;
  const newPc = target => {
    const pc = new RTCPeerConnection(RTC);
    pc.onicecandidate = e => { if (pc === (target === 'pub' ? pub : sub)) send({ type: 'call-ice', target, candidate: e.candidate }); };
    return pc;
  };

  // From some networks the first try does not get through and the next one does. The browser takes 15 seconds to give up:
  // the first two times we do not wait for that. isNow: still the connection in use
  const early = { pub: 0, sub: 0 };
  function keepTrying(pc, target, isNow, again) {
    let retried = false;
    const retry = () => { if (!retried && isNow() && !closed) { retried = true; again(); } };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') early[target] = 0;
      if (pc.connectionState === 'failed') setTimeout(retry, 1000);
    };
    return () => { // both sides know of each other now
      const wait = [7000, 12_000][early[target]];
      if (wait) setTimeout(() => { if (pc.connectionState === 'connecting' && isNow()) { early[target]++; retry(); } }, wait);
    };
  }

  const track = kind => stream.getTracks().find(t => t.kind === kind);
  const has = kind => Boolean(track(kind)) && track(kind).readyState !== 'ended';
  let voice = null; // theirs, at the gate
  // Without a microphone of their own (refused, or no answer) a silent one goes out, and only then the other side is heard. It
  // plays on no output: that would be one by the media volume (sound-gate.js). Not in `stream`: the buttons know there is none.
  let standIn = null;
  const useStandIn = () => {
    if (standIn || closed) return;
    const Audio = globalThis.AudioContext;
    if (!Audio) { standIn = { close() {} }; return; }
    const audio = new Audio({ sinkId: { type: 'none' } });
    if (!('sinkId' in audio)) audio.suspend(); // older: it would open one
    standIn = { track: audio.createMediaStreamDestination().stream.getTracks()[0], close: () => audio.close() };
  };
  // a microphone that is only silent still counts: Android stays in its call mode
  const tellGate = () => gate.mic(track('audio')?.readyState === 'live' ? 'on' : standIn ? 'stand-in' : 'coming');
  let told; // what the page last heard
  const heard = () => JSON.stringify([has('audio'), has('video'), trouble?.name]);
  const say = () => {
    if (closed) return;
    told = heard();
    const state = { asking, audio: has('audio'), video: has('video') };
    if (joined) send({ type: 'my-media', ...state });
    onState({ ...state, trouble });
    tellGate();
  };

  let answered = () => {}; // the offer that is out
  async function publish() {
    pub?.close();
    const out = [track('audio') ?? standIn?.track, screen ?? track('video')].filter(Boolean);
    if (!out.length) { pub = null; return; }
    const me = pub = newPc('pub'), n = ++offers;
    answered = keepTrying(me, 'pub', () => pub === me, () => publish().catch(console.error));
    out.forEach(t => pub.addTransceiver(t, { direction: 'sendonly', streams: [stream] }));
    await me.setLocalDescription(await me.createOffer());
    await capVideoBitrate(me, screen ? MAX_SCREEN_BPS : undefined); // encodings exist only after setLocalDescription
    if (pub === me) send({ type: 'call-publish', n, jsep: { type: 'offer', sdp: me.localDescription.sdp } });
  }

  // Both at once: one question. If that fails, what works by itself; but a no is not followed by more questions, only by
  // what is allowed already (our app cannot tell, but answers without asking again: app/lib/permissions.dart; before version 2 it did ask).
  async function open(kinds) {
    const ask = list => navigator.mediaDevices.getUserMedia({ ...(list.includes('audio') && { audio: true }), ...(list.includes('video') && { video: { facingMode: facing } }) });
    const allowed = kind => navigator.permissions?.query({ name: { audio: 'microphone', video: 'camera' }[kind] }).then(p => p.state === 'granted', () => false);
    try { return { got: await ask(kinds) }; }
    catch (error) {
      const got = [];
      if (kinds.length > 1) for (const kind of kinds) {
        if (closed || (error.name === 'NotAllowedError' && !(inApp(navigator.userAgent) ? appVersion(navigator.userAgent) >= 2 : await allowed(kind)))) continue;
        await ask([kind]).then(s => got.push(...s.getTracks()), () => {});
      }
      return { error, got: { getTracks: () => got } };
    }
  }
  async function askMedia() {
    const kinds = ['audio', 'video'].filter(k => !has(k));
    if (asking || closed) return;
    if (!kinds.length) { trouble = null; say(); return revive(); } // back meanwhile, or there but silent
    asking = true; trouble = null; say();
    const late = setTimeout(async () => {
      if (closed || has('audio')) return;
      useStandIn();
      if (joined && !pub) await publish();
      tellGate();
    }, ANSWER_MS);
    const { got, error } = await open(kinds), fresh = got.getTracks();
    clearTimeout(late);
    asking = false; trouble = error ?? null;
    if (closed) return fresh.forEach(t => t.stop());
    if (!stream.getTracks().length && got.addTrack) stream = got;
    else for (const t of fresh) { if (track(t.kind)) stream.removeTrack(track(t.kind)); stream.addTrack(t); }
    fresh.forEach(guard);
    if (!screen) localVideo.srcObject = stream;
    if (!has('audio')) useStandIn();
    // the silent one goes out before the other side is heard
    const sent = joined && (fresh.length || !pub) ? publish() : null;
    say();
    await sent;
    if (has('audio')) { standIn?.close(); standIn = null; } // the real one took its place
  }

  async function watch(offer) {
    sub?.close();
    sub = newPc('sub');
    const remote = new MediaStream();
    let face = false; // without a camera there is a voice only
    const me = sub;
    // the server makes this one: it has to be asked for another
    const under = keepTrying(me, 'sub', () => sub === me, () => send({ type: 'call-again' }));
    voice?.end(); // that of the connection before
    voice = null;
    const play = t => {
      if (sub !== me || closed) return;
      remote.addTrack(t);
      if (remoteVideo.srcObject === remote) return; // once per track
      remoteVideo.srcObject = remote;
      playRemote(remoteVideo, askTapToUnmute);
    };
    sub.ontrack = ({ track: t }) => {
      if (t.kind === 'audio') { voice?.end(); voice = gate.play(() => play(t), () => remote.removeTrack(t)); return; }
      face = true;
      remoteVideo.classList.add('live');
      play(t);
    };
    await sub.setRemoteDescription(offer);
    if (!face) remoteVideo.classList?.remove('live');
    await sub.setLocalDescription(await sub.createAnswer());
    send({ type: 'call-answer', jsep: { type: 'answer', sdp: sub.localDescription.sdp } });
    under();
  }

  // A phone takes the camera, and a little later the microphone, from a page in the background or for another app. They
  // do not always come back by themselves: the other side then keeps looking at a picture that stands still.
  const lost = t => t.readyState === 'ended' || t.muted;
  // still: the camera says it is on but gives no picture (media.js)
  async function revive({ still = false } = {}) {
    if (closed || switching || doc?.hidden) return;
    switching = true;
    let failed = null;
    const gone = stream.getTracks().filter(t => lost(t) || (still && t.kind === 'video')).sort((a, b) => a.kind.localeCompare(b.kind)); // the microphone first
    for (const old of gone) {
      const { kind } = old;
      try { // each by itself: without the camera there is still the voice
        if (kind === 'video') old.stop(); // many phones can't have it open twice
        else if (old.readyState === 'ended') gate.mic('coming');
        const next = kind === 'video' ? await camera({ facingMode: facing }) : (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks()[0];
        if (kind === 'audio') old.stop(); // only now: without any microphone Android leaves its call mode (sound-gate.js)
        if (closed) return next.stop();
        next.enabled = old.enabled; // off stays off
        if (track(kind) !== old) { next.stop(); continue; } // the button was quicker
        stream.removeTrack(old);
        stream.addTrack(next);
        guard(next);
        if (kind === 'video' && screen) continue; // theirs again when the screen ends
        if (kind === 'video') localVideo.srcObject = stream;
        await pub?.getSenders().find(s => s.track?.kind === kind)?.replaceTrack(next);
      } catch (e) {
        console.warn(kind, 'back', e.message);
        failed = e;
        if (kind === 'audio') useStandIn();
      }
    }
    switching = false;
    if (gone.length) trouble = failed;
    if (failed && failed.name !== 'NotAllowedError') setTimeout(() => revive(), 3000); // something else still has it
    if (heard() !== told) say(); // the page may have said that they are off
    tellGate();
  }
  const guard = t => { t.onended = () => revive(); }; // not called for our own stop()
  // what does come back by itself needs a moment
  doc?.addEventListener?.('visibilitychange', () => {
    if (doc.hidden) return;
    for (const v of [localVideo, remoteVideo]) if (v.paused && v.srcObject) v.play().catch(() => {});
    setTimeout(() => revive(), 1500);
  });

  // no picture goes out though it should: the camera again, or a new connection for both
  async function mend(how) {
    if (closed || switching || screen || doc?.hidden) return;
    return how === 'camera' ? revive({ still: true }) : publish();
  }

  const camera = async video => (await navigator.mediaDevices.getUserMedia({ video })).getTracks()[0];

  // Front <-> back, on the same connection: only the picture changes. True when it did.
  async function switchCamera() {
    if (switching || !has('video')) return false;
    switching = true;
    const old = stream.getTracks().find(t => t.kind === 'video'), to = facing === 'user' ? 'environment' : 'user';
    try {
      old.stop(); // many phones can't have both open
      let next, changed = true;
      try { next = await camera({ facingMode: { exact: to } }); }
      catch (e) { console.warn('camera', e.message); changed = false; next = await camera({ facingMode: facing }); }
      if (closed) { next.stop(); return false; }
      next.enabled = old.enabled; // off stays off
      stream.removeTrack(old);
      stream.addTrack(next);
      guard(next);
      localVideo.srcObject = stream;
      await pub?.getSenders().find(s => s.track?.kind === 'video')?.replaceTrack(next);
      if (changed) facing = to;
      return changed;
    } finally { switching = false; }
  }

  // Our own screen in place of the camera, on the same connection; the voice goes on. Only computers can: phone browsers have no
  // getDisplayMedia. 'on', or why not: 'denied' by the person, by the computer's own settings ('system'), or allowed only when
  // something else was already showing (fits() says no: 'taken').
  async function showOut(track, bps) {
    const sender = pub?.getSenders().find(s => s.track?.kind === 'video');
    if (!sender || !track) return joined ? publish() : undefined; // there is no camera whose place it could take
    await sender.replaceTrack(track);
    await capVideoBitrate(pub, bps);
  }
  async function startScreen(changed, fits = () => true) {
    let shown;
    try { shown = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 15 } }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }); }
    catch (e) { if (e.name === 'NotAllowedError') return /system/i.test(e.message) ? 'system' : 'denied'; throw e; }
    const [track] = shown.getTracks();
    if (closed || !fits()) { track.stop(); return 'taken'; }
    screen = track;
    onScreen = changed;
    track.contentHint = 'detail'; // rather fewer pictures than blurred ones
    track.onended = stopScreen; // the browser's own stop button
    localVideo.srcObject = shown;
    await showOut(track, MAX_SCREEN_BPS);
    send({ type: 'screen', on: true });
    onScreen(true);
    return 'on';
  }
  async function stopScreen() {
    if (!screen) return;
    screen.stop();
    screen = null;
    localVideo.srcObject = stream;
    await showOut(stream.getTracks().find(t => t.kind === 'video'), MAX_VIDEO_BPS);
    send({ type: 'screen', on: false });
    onScreen(false);
    revive(); // the camera may have been lost meanwhile
  }

  const ready = askMedia();
  return {
    ready, // the first question is answered
    askMedia,
    get stream() { return stream; },
    switchCamera,
    mend,
    startScreen,
    stopScreen,
    get voice() { return gate.heard; },
    restartVoice() { return gate.again(); }, // see app-sound.js
    get screen() { return screen; },
    get pub() { return pub; },
    get sub() { return sub; },
    close() { closed = true; standIn?.close(); voice?.end(); sub?.close(); screen?.stop(); stream.getTracks().forEach(t => t.stop()); pub?.close(); },
    async onMessage(m) {
      // a socket-only reconnect keeps the media flowing: the server says we're still published
      if (m.type === 'joined' && screen) send({ type: 'screen', on: true }); // a restarted server does not know
      if (m.type === 'joined') { joined = true; say(); }
      if (m.type === 'joined' && !m.published) return publish();
      if (m.type === 'call-pub-answer') {
        if (m.n !== offers) return;
        await pub?.setRemoteDescription(m.jsep);
        return answered();
      }
      if (m.type === 'call-offer') return watch(m.jsep);
      if (m.type === 'peer-left') { voice?.end(); voice = null; sub?.close(); sub = null; remoteVideo.srcObject = null; remoteVideo.classList.remove('live'); }
    },
  };
}
