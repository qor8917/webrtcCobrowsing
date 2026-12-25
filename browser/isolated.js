import net from 'node:net';

// Can this container open a connection to host:port? People drive this Chrome from outside, so this PC and its network
// must stay out of its reach (firewall/): the agent asks before it reports in, whatever order things started in.
export function reaches(target, ms = 1500) {
  const [host, port] = target.split(':');
  return new Promise(resolve => {
    const s = net.connect({ host, port: Number(port) });
    const done = open => { s.destroy(); resolve(open); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
