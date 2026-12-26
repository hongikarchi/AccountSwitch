// Loaded into an engine under test: a connection to anywhere but this computer is refused before it
// is made and named on standard error, where startEngine finds it and fails the test.
import net from 'node:net';

const HERE = ['127.0.0.1', '::1', 'localhost'];
const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (...args) {
  // As net.connect passes its arguments on, or as written: (options), (path) or (port, host).
  const [to, host] = Array.isArray(args[0]) ? args[0] : args;
  const name = typeof to === 'object' ? (to.path ? undefined : to.host) : host;
  if (typeof name !== 'string' || HERE.includes(name)) return connect.apply(this, args);
  console.error(`No network in a test: ${name}`);
  process.nextTick(() => this.destroy(new Error('No network in a test')));
  return this;
};
