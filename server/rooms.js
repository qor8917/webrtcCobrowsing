import { mountpointBody } from './janus.js';
import { FORWARD_TYPES } from './protocol.js';

// Rooms: one agent + one customer, P2P relay, reconnect grace, and the screen-share lifecycle
// (Janus mountpoint + per-session browser container + one Janus watcher per client).
const other = role => (role === 'agent' ? 'customer' : 'agent');
const ROLES = ['agent', 'customer'];
const RTP_PORTS = Array.from({ length: 100 }, (_, i) => 5000 + i);

// browser/chrome.js runs Xvfb at 2000x2000; the capture (w*dpr x h*dpr) must fit in either orientation
const SCREEN_PX = 2000;
export const captureDpr = d => Math.floor(Math.min(d.dpr, 2, SCREEN_PX / Math.max(d.w, d.h)) * 100) / 100;

export function createRooms({ janus, ctrlHandle, docker, makeToken, graceMs = 30000, shareTimeoutMs = 15000, maxShares = 3 }) {
  const rooms = new Map();
  const usedPorts = new Set();
  let activeShares = 0;
  const send = (conn, msg) => { if (conn) conn.send(JSON.stringify(msg)); };
  const safe = async (what, fn) => { try { await fn(); } catch (e) { console.error(what, e.message); } };

  function getRoom(id) {
    if (!rooms.has(id)) {
      rooms.set(id, { id, conns: { agent: null, customer: null }, grace: { agent: null, customer: null }, device: null, share: null, lastInputFrom: null });
    }
    return rooms.get(id);
  }
  const present = (room, role) => Boolean(room.conns[role] || room.grace[role]);

  async function join(conn, { room: id, role, resume }) {
    const room = getRoom(id);
    const old = room.conns[role];
    if (old && old !== conn) { old.replaced = true; old.close(); }
    const wasGrace = Boolean(room.grace[role]);
    clearTimeout(room.grace[role]);
    room.grace[role] = null;
    conn.room = room;
    conn.role = role;
    room.conns[role] = conn;
    send(conn, { type: 'joined', role, peerPresent: present(room, other(role)) });
    // a socket-only reconnect keeps the P2P call alive; anything else means the peer must renegotiate
    if (!(resume && (wasGrace || old))) send(room.conns[other(role)], { type: 'peer-joined' });
    if (room.share?.ready) {
      await watch(room, role);
      send(room.share?.agentConn, { type: 'resync' });
    }
  }

  async function leave(room, role) {
    room.grace[role] = null;
    if (room.share) await stopShare(room, room.share);
    send(room.conns[other(role)], { type: 'peer-left' });
    if (!present(room, 'agent') && !present(room, 'customer')) rooms.delete(room.id);
  }

  async function startShare(room) {
    if (room.share) return;
    const agentConn = room.conns.agent;
    if (!room.conns.customer || !room.device) return send(agentConn, { type: 'share-error', reason: 'no-customer' });
    const port = RTP_PORTS.find(p => !usedPorts.has(p));
    if (activeShares >= maxShares || port === undefined) return send(agentConn, { type: 'share-error', reason: 'busy' });

    const share = { port, dpr: captureDpr(room.device), token: makeToken(), handles: {}, containerId: null, agentConn: null, ready: false, stopped: false };
    room.share = share;
    usedPorts.add(port);
    activeShares++;
    share.timer = setTimeout(() => stopShare(room, share, 'timeout'), shareTimeoutMs);
    try {
      await janus.message(ctrlHandle, mountpointBody(port, port));
      const d = room.device;
      share.containerId = await docker.createBrowser({
        sessionId: room.id, token: share.token, rtpPort: port, width: d.w, height: d.h, dpr: share.dpr, ua: d.ua,
      });
      // stopped while the container was being created: stopShare could not remove it yet
      if (share.stopped) await safe('remove late container', () => docker.removeContainer(share.containerId));
    } catch (e) {
      console.error('share start', e.message);
      await stopShare(room, share, 'failed');
    }
  }

  async function stopShare(room, share, errorReason) {
    if (share.stopped) return;
    share.stopped = true;
    clearTimeout(share.timer);
    if (room.share === share) {
      room.share = null;
      for (const role of ROLES) send(room.conns[role], errorReason ? { type: 'share-error', reason: errorReason } : { type: 'share-stopped' });
    }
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
      send(room.conns[role], { type: 'share-offer', jsep });
    } catch (e) {
      console.error('watch', e.message);
      send(room.conns[role], { type: 'share-error', reason: 'failed' });
    }
  }

  return {
    async onClientMessage(conn, msg) {
      if (msg.type === 'join') { console.log('join', msg.room, msg.role, msg.resume ? 'resume' : ''); if (!conn.room) await join(conn, msg); return; }
      const room = conn.room;
      if (!room || room.conns[conn.role] !== conn) return;
      const share = room.share;
      switch (msg.type) {
        case 'p2p': return send(room.conns[other(conn.role)], msg);
        case 'device': {
          // clients resend their device on every (re)join; only a real size change restarts the capture
          const changed = !room.device || room.device.w !== msg.w || room.device.h !== msg.h;
          room.device = { w: msg.w, h: msg.h, dpr: msg.dpr, ua: msg.ua };
          const fits = Math.max(msg.w, msg.h) * (share?.dpr ?? 1) <= SCREEN_PX;
          if (share?.ready && changed && fits) send(share.agentConn, { type: 'resize', w: msg.w, h: msg.h });
          return;
        }
        case 'share-start': return startShare(room);
        case 'share-stop': return share && stopShare(room, share);
        case 'share-answer':
          if (share?.handles[conn.role]) await janus.message(share.handles[conn.role], { request: 'start' }, msg.jsep);
          return;
        case 'share-ice':
          if (share?.handles[conn.role]) await janus.trickle(share.handles[conn.role], msg.candidate);
          return;
      }
      if (FORWARD_TYPES.has(msg.type) && share?.ready) {
        room.lastInputFrom = conn.role;
        send(share.agentConn, { ...msg, from: conn.role });
      }
    },

    async onClientClose(conn) {
      const room = conn.room;
      if (!room || conn.replaced || room.conns[conn.role] !== conn) return;
      room.conns[conn.role] = null;
      room.grace[conn.role] = setTimeout(() => leave(room, conn.role), graceMs);
    },

    async onAgentMessage(conn, msg) {
      if (msg.type === 'hello') {
        const room = rooms.get(msg.sessionId);
        const share = room?.share;
        if (!share || share.token !== msg.token || share.agentConn) return conn.close();
        share.agentConn = conn;
        conn.share = share;
        conn.room = room;
        return;
      }
      const share = conn.share;
      if (!share) return conn.close();
      const room = conn.room;
      if (msg.type === 'ready') {
        clearTimeout(share.timer);
        share.ready = true;
        await Promise.all(ROLES.map(role => watch(room, role)));
      } else if (msg.type === 'filechooser') {
        send(room.conns[room.lastInputFrom ?? 'agent'], msg);
      } else {
        for (const role of ROLES) send(room.conns[role], msg);
      }
    },

    async onAgentClose(conn) {
      if (conn.share && !conn.share.stopped) await stopShare(conn.room, conn.share, 'failed');
    },
  };
}
