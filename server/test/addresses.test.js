import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withAddresses } from '../janus.js';

const host = 'a=candidate:1 1 udp 2015363327 172.18.0.5 20093 typ host', out = 'a=candidate:2 1 udp 1679819007 121.1.2.3 9420 typ srflx raddr 172.18.0.5 rport 20093';
const sdp = (...c) => ['v=0', 'c=IN IP4 172.18.0.5', 'm=video 9 UDP/TLS/RTP/SAVPF 96', ...c, 'a=end-of-candidates', ''].join('\r\n');

test('the container\'s own address is replaced by those phones can reach, on the same port; the one on the internet stays', () => {
  const lines = withAddresses(sdp(host, out), ['192.168.0.7', '100.64.0.1']).split('\r\n').filter(l => /^a=candidate/.test(l));
  assert.deepEqual(lines, [
    'a=candidate:11 1 udp 2015363327 192.168.0.7 20093 typ host',
    'a=candidate:12 1 udp 2015363326 100.64.0.1 20093 typ host',
    'a=candidate:2 1 udp 1679819007 121.1.2.3 9420 typ srflx raddr 0.0.0.0 rport 0',
  ]);
});

test('every media line has its own; no addresses given: as it came', () => {
  assert.equal(withAddresses(sdp(host) + sdp(host), ['192.168.0.7']).match(/192\.168\.0\.7 20093/g).length, 2);
  assert.equal(withAddresses(sdp(host, out), []), sdp(host, out));
});
