import { Socket } from 'node:net';

// Loaded before the command under test (`node --import`): its pipes say that they are a terminal, so
// a sign-in can be tried on Windows too. Says on standard error when the echo goes off and on.
// With `?input` or `?output` only that side is one. With `?patient` the command waits ten times as long
// for the app, for a test that is not about those limits: on a busy computer they pass by themselves.
const only = new URL(import.meta.url).search.slice(1);
if (only !== 'output') process.stdin.isTTY = true;
if (only !== 'input') process.stdout.isTTY = true;
// Ctrl+Break, and on Windows any signal, cannot come from another process: the test sends its name.
process.on('message', (signal) => process.emit(signal));
process.channel?.unref();
if (only === 'patient') {
  const { setTimeout } = Socket.prototype;
  Socket.prototype.setTimeout = function (ms, done) {
    return setTimeout.call(this, ms * 10, done);
  };
  const { now } = Date;
  const from = now();
  Date.now = () => from + (now() - from) / 10;
}
process.stdin.setRawMode = (raw) => {
  process.stderr.write(raw ? '<echo off>' : '<echo on>');
  return process.stdin;
};
