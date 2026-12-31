// Loaded into the backend with NODE_OPTIONS=--import by tests/outbound.test.mjs. It writes every TCP connection the
// process tries to open to OUTBOUND_LOG, one JSON line each, and stops the ones that would leave this machine, so the
// test sees what St0r would contact without contacting it. Child processes (rsync, ssh, dpkg) are not covered.
import { appendFileSync } from 'node:fs';
import net from 'node:net';

const LOOPBACK = /^(localhost|127\.|::1$|::ffff:127\.)/;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function record(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === 'object' && first ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
  if (options.path) return connect.apply(this, args); // a local socket
  const host = options.servername || options.host || 'localhost';
  appendFileSync(process.env.OUTBOUND_LOG, `${JSON.stringify({ host, port: Number(options.port) })}\n`);
  if (LOOPBACK.test(options.host || 'localhost')) return connect.apply(this, args);
  process.nextTick(() => this.destroy(Object.assign(new Error('blocked by the outbound test'), { code: 'ECONNREFUSED' })));
  return this;
};
