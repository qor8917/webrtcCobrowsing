// Rooms: one agent + one customer, P2P relay, reconnect grace.
const other = role => (role === 'agent' ? 'customer' : 'agent');

export function createRooms({ janus, ctrlHandle, docker, makeToken, graceMs = 30000, shareTimeoutMs = 15000, maxShares = 3 }) {
  const rooms = new Map();
  const send = (conn, msg) => { if (conn) conn.send(JSON.stringify(msg)); };

  function getRoom(id) {
    if (!rooms.has(id)) rooms.set(id, { id, conns: { agent: null, customer: null }, grace: { agent: null, customer: null }, device: null });
    return rooms.get(id);
  }
  const present = (room, role) => Boolean(room.conns[role] || room.grace[role]);

  function join(conn, { room: id, role, resume }) {
    const room = getRoom(id);
    const old = room.conns[role];
    if (old && old !== conn) { old.replaced = true; old.close(); }
    const wasGrace = Boolean(room.grace[role]);
    clearTimeout(room.grace[role]);
    room.grace[role] = null;
    conn.room = room;
    conn.role = role;
    room.conns[role] = conn;
    const peer = room.conns[other(role)];
    send(conn, { type: 'joined', role, peerPresent: present(room, other(role)) });
    // a socket-only reconnect keeps the P2P call alive; anything else means the peer must renegotiate
    if (!(resume && (wasGrace || old))) send(peer, { type: 'peer-joined' });
  }

  function leave(room, role) {
    room.grace[role] = null;
    send(room.conns[other(role)], { type: 'peer-left' });
    if (!present(room, 'agent') && !present(room, 'customer')) rooms.delete(room.id);
  }

  return {
    async onClientMessage(conn, msg) {
      if (msg.type === 'join') { if (!conn.room) join(conn, msg); return; }
      const room = conn.room;
      if (!room || room.conns[conn.role] !== conn) return;
      if (msg.type === 'p2p') send(room.conns[other(conn.role)], msg);
      else if (msg.type === 'device') room.device = { w: msg.w, h: msg.h, dpr: msg.dpr, ua: msg.ua };
    },
    async onClientClose(conn) {
      const room = conn.room;
      if (!room || conn.replaced || room.conns[conn.role] !== conn) return;
      room.conns[conn.role] = null;
      room.grace[conn.role] = setTimeout(() => leave(room, conn.role), graceMs);
    },
    async onAgentMessage() {},
    async onAgentClose() {},
  };
}
