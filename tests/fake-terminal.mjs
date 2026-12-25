// Loaded before the command under test (`node --import`): its pipes say that they are a terminal, so
// a sign-in can be tried on Windows too. Says on standard error when the echo goes off and on.
process.stdin.isTTY = process.stdout.isTTY = true;
process.stdin.setRawMode = (raw) => {
  process.stderr.write(raw ? '<echo off>' : '<echo on>');
  return process.stdin;
};
