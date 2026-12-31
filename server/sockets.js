import { WebSocketServer } from 'ws';
import { parseClientMessage } from './protocol.js';

// must exceed protocol.js MAX_FILE_B64 (7MiB raw as base64 ≈ 9.8MB) plus JSON overhead
const MAX_PAYLOAD = 12 * 1024 * 1024;

const typeOf = raw => { try { return JSON.stringify(JSON.parse(raw).type)?.slice(0, 40); } catch { return 'not JSON'; } };

// isAgent, guestOf(cookie header): the pages ask for the login too, but anyone can open a socket without them
// isOwner: the agent whose cat photos can be shown in the call
export function attachClientSockets(server, rooms, { isAgent, guestOf, isOwner = () => false }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD });
  wss.on('connection', (ws, req) => {
    // 4000 tells the client it was replaced by a newer tab and must not auto-reconnect
    // without an error listener an oversized/bad frame is an uncaught exception that kills the server
    ws.on('error', e => console.error('client ws', e.message));
    const conn = { send: s => ws.send(s), close: () => ws.close(4000, 'replaced'), isAgent: isAgent(req.headers.cookie), guest: guestOf(req.headers.cookie), isOwner: isOwner(req.headers.cookie) };
    // handlers are async (Janus round-trips); keep each socket's messages in arrival order
    let chain = Promise.resolve();
    ws.on('message', raw => { chain = chain.then(() => onMessage(raw)); });
    async function onMessage(raw) {
      try {
        const msg = parseClientMessage(raw, conn.role ?? null);
        if (msg) await rooms.onClientMessage(conn, msg);
        else console.log('rejected', conn.role ?? '-', typeOf(raw)); // not what was in it: it may be typed text
      } catch (e) { console.error('client message', e.message); }
    }
    ws.on('close', () => { rooms.onClientClose(conn).catch(e => console.error('client close', e.message)); });
  });
  return wss;
}

// Browser containers connect here over the internal Docker network only (port not published).
export function attachAgentSockets(server, rooms) {
  // the shared Chrome can reach this port: a web page in it sends an Origin, our agent (Node) doesn't
  const wss = new WebSocketServer({ server, path: '/agent', maxPayload: MAX_PAYLOAD, verifyClient: ({ req }) => !req.headers.origin });
  wss.on('connection', ws => {
    ws.on('error', e => console.error('agent ws', e.message));
    const conn = { send: s => ws.send(s), close: () => ws.close() };
    let chain = Promise.resolve();
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (typeof m?.type !== 'string') return;
      chain = chain.then(() => rooms.onAgentMessage(conn, m)).catch(e => console.error('agent message', e.message));
    });
    ws.on('close', () => { chain = chain.then(() => rooms.onAgentClose(conn)).catch(e => console.error('agent close', e.message)); });
  });
  return wss;
}
