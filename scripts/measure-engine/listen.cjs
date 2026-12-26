// The empty Node program of scripts/measure-engine.mjs: it only listens on 127.0.0.1. Built into a
// single executable, as the engine is, so its script is one CommonJS file.
//
//   measure-node                     answers "ok"
//   measure-node --beside <program>  starts that Rust program with it and answers once both listen
//   measure-node --addon <library>   loads that Rust library and answers once both listen
//
// It prints `listening http://127.0.0.1:<port>/` and stops when its input closes.
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { createInterface } = require('node:readline');

const [kind, file] = process.argv.slice(2);

async function rust() {
  if (kind === '--addon') {
    const library = { exports: {} };
    process.dlopen(library, file);
    if (!library.exports.port) throw new Error('The Rust library did not start.');
  }
  if (kind === '--beside') {
    const child = spawn(file, [], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    await new Promise((resolve, reject) => {
      child.on('error', reject);
      createInterface({ input: child.stdout }).once('line', resolve);
    });
  }
}

const server = createServer((request, response) => response.end('ok'));
server.listen(0, '127.0.0.1', async () => {
  await rust();
  console.log(`listening http://127.0.0.1:${server.address().port}/`);
  process.stdin.on('close', () => process.exit(0)).resume();
});
