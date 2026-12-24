import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import os from 'node:os';

const JANUS_HOST = new URL(process.env.JANUS_URL ?? 'ws://janus:8188').hostname;

// Where Janus hands on one person's data channel, message by message (VideoRoom rtp_forward). UDP, but it never leaves
// this host; one port a person, so the port says who it is. The browser containers share the network: Janus only.
export async function openInputPort(onMessage, { janusHost = JANUS_HOST } = {}) {
  const { address: janus } = await dns.lookup(janusHost, 4);
  const host = Object.values(os.networkInterfaces()).flat().find(i => !i.internal && i.family === 'IPv4')?.address ?? '127.0.0.1';
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf, from) => { if (from.address === janus) onMessage(buf.toString()); });
  await new Promise((resolve, reject) => { sock.once('error', reject); sock.bind(0, resolve); });
  sock.on('error', e => console.error('input port', e.message));
  return { host, port: sock.address().port, close: () => sock.close() };
}
