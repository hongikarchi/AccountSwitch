// Loaded before the command under test (`node --import`): its pipes say that they are a terminal, so
// a sign-in can be tried on Windows too. Says on standard error when the echo goes off and on.
process.stdin.isTTY = process.stdout.isTTY = true;
// Ctrl+Break, which one process cannot send another: the test sends its name instead.
process.on('message', (signal) => process.emit(signal));
process.channel?.unref();
process.stdin.setRawMode = (raw) => {
  process.stderr.write(raw ? '<echo off>' : '<echo on>');
  return process.stdin;
};
