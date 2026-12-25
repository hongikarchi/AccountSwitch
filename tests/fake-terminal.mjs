// Loaded before the command under test (`node --import`): its pipes say that they are a terminal, so
// a sign-in can be tried on Windows too. Says on standard error when the echo goes off and on.
// With `?input` or `?output` only that side is one.
const only = new URL(import.meta.url).search.slice(1);
if (only !== 'output') process.stdin.isTTY = true;
if (only !== 'input') process.stdout.isTTY = true;
// Ctrl+Break, and on Windows any signal, cannot come from another process: the test sends its name.
process.on('message', (signal) => process.emit(signal));
process.channel?.unref();
process.stdin.setRawMode = (raw) => {
  process.stderr.write(raw ? '<echo off>' : '<echo on>');
  return process.stdin;
};
