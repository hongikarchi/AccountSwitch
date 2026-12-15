#!/usr/bin/env node
// Drives the Rhino 8 the user has open, through Rhino's own RhinoCode.exe, without an MCP server (#307).
// Every call runs one Python 3 script inside Rhino; the script writes its answer as UTF-8 JSON to a
// temporary file, which this tool reads and prints. Nothing stays running after a call.
//
//   node rhino.mjs ping                     is a Rhino open and answering; which document
//   node rhino.mjs run <file.py> | -c <code> run Python in the open document; `result = ...` and print() come back
//   node rhino.mjs info [--objects]         layers, object counts, selection (read only)
//   node rhino.mjs capture <out.png> [--view <name>] [--width 1600] [--height 1000]
//   node rhino.mjs gh [set <slider-id> <value> | solve]
//   option: --rhino <id>                    which Rhino when several are open (pipeId from list)
//   option: --timeout <seconds>             default 60 (ping: 10)
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RHINOCODE = join(
  process.env.ProgramFiles ?? 'C:\\Program Files',
  'Rhino 8',
  'System',
  'RhinoCode.exe',
);

function option(args, name, fallback) {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const [, value] = args.splice(at, 2);
  if (!value || value.startsWith('--')) throw new Error(`missing value for ${name}`);
  return value;
}

function rhinocode(args, timeoutMs) {
  return new Promise((done) => {
    execFile(
      RHINOCODE,
      args,
      { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => done({ error, stdout, stderr }),
    );
  });
}

async function instances(retries = 2) {
  const { error, stdout, stderr } = await rhinocode(['list', '--json'], 10_000);
  // Concurrent list calls can return a plain-text pipe error even with exit code 0.
  if (retries && /^Error .*\[rhinocode\] Post error/.test(stdout)) {
    await new Promise((resolve) => setTimeout(resolve, 150 + Math.random() * 350));
    return instances(retries - 1);
  }
  if (error) throw new Error(`RhinoCode list failed: ${stderr || error.message}`);
  return JSON.parse(stdout || '[]');
}

/** Runs `code` (Python 3 source) in Rhino and returns { ok, result, stdout, error }. */
async function runInRhino(code, { rhino, timeoutMs }) {
  const work = mkdtempSync(join(tmpdir(), 'rhino-cli-'));
  const source = join(work, 'job.py');
  const answer = join(work, 'answer.json');
  writeFileSync(source, code, 'utf8');
  writeFileSync(
    join(work, 'run.py'),
    readFileSync(join(HERE, 'runner.py'), 'utf8')
      .replace('__SOURCE__', JSON.stringify(source))
      .replace('__ANSWER__', JSON.stringify(answer)),
    'utf8',
  );
  try {
    const started = Date.now();
    const args = [...(rhino ? ['--rhino', rhino] : []), 'script', join(work, 'run.py')];
    const call = await rhinocode(args, timeoutMs);
    // RhinoCode may return before Rhino has run the script; wait for the answer file.
    while (!existsSync(answer) && Date.now() - started < timeoutMs)
      await new Promise((r) => setTimeout(r, 50));
    if (!existsSync(answer)) {
      const why = call.error?.killed
        ? 'no answer in time'
        : (call.stderr || call.stdout || 'no answer').trim();
      return { ok: false, error: `Rhino did not answer: ${why}` };
    }
    return JSON.parse(readFileSync(answer, 'utf8'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const id = option(args, '--rhino');
const [verb, ...rest] = args;
const timeoutMs = Number(option(rest, '--timeout', verb === 'ping' ? 10 : 60)) * 1000;
let out;

const started = Date.now();
const list = await instances();
const rhino = id ?? (list.length === 1 ? list[0].pipeId : undefined);
if (verb === 'list') out = { ok: true, instances: list };
else if (!list.length) out = { ok: false, running: 0, error: 'Rhino 8 is not open' };
else if (!rhino || !list.some((item) => item.pipeId === rhino)) {
  out = { ok: false, error: 'choose --rhino <pipeId>', instances: list };
} else if (verb === 'ping') {
  const answer = await runInRhino(readFileSync(join(HERE, 'ping.py'), 'utf8'), {
    rhino,
    timeoutMs,
  });
  out = { ...answer, instances: list, ms: Date.now() - started };
} else if (verb === 'gh') {
  const code = `ARGS = ${JSON.stringify(rest)}\n` + readFileSync(join(HERE, 'gh.py'), 'utf8');
  out = await runInRhino(code, { rhino, timeoutMs });
} else if (verb === 'run') {
  const code = rest[0] === '-c' ? rest[1] : rest[0] && readFileSync(resolve(rest[0]), 'utf8');
  if (!code) throw new Error('usage: run <file.py> | run -c "<code>"');
  out = await runInRhino(code, { rhino, timeoutMs });
} else if (verb === 'info') {
  const code =
    `OBJECTS = ${rest.includes('--objects') ? 'True' : 'False'}\n` +
    readFileSync(join(HERE, 'info.py'), 'utf8');
  out = await runInRhino(code, { rhino, timeoutMs });
} else if (verb === 'capture') {
  const file = rest[0] && resolve(rest[0]);
  if (!file) throw new Error('usage: capture <out.png> [--view <name>] [--width N] [--height N]');
  const settings = {
    file,
    view: option(rest, '--view', null),
    width: Number(option(rest, '--width', 1600)),
    height: Number(option(rest, '--height', 1000)),
  };
  const code =
    `SETTINGS = __import__("json").loads(${JSON.stringify(JSON.stringify(settings))})\n` +
    readFileSync(join(HERE, 'capture.py'), 'utf8');
  out = await runInRhino(code, { rhino, timeoutMs });
} else {
  console.error(
    'usage: rhino.mjs list | ping | gh [set <id> <value> | solve] | run <file.py> | run -c <code> | info [--objects] | capture <out.png>',
  );
  process.exit(2);
}

process.stdout.write(JSON.stringify(out, null, 2) + '\n');
process.exit(out.ok ? 0 : 1);
