#!/usr/bin/env node
// Types a site login stored in AccountSwitch's 키 tab into that site's sign-in form in ego lite,
// without the agent seeing it (SPEC 8.4, ADR-031). The agent writes an ego-browser script in which
// __ID__ and __PASSWORD__ stand for the values and which calls `await egoFillCheck(page)` on the
// page with the form before filling it. This reads the login with secret.mjs, refuses a sign-in
// host that is not the stored site's, puts the values in as string literals, runs
// `ego-browser nodejs` with the script on standard input, and prints ego's output with both values
// masked. Nothing goes into a file or onto a command line.
//
//   node ego-fill.mjs <NAME> --host <sign-in host> <script file> [--ego <program>] [--ego-arg <arg>]...
//
// Exit codes: ego's own; 1 refused or not stored; 2 a usage mistake; 3 the store cannot be read.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const READER = path.join(HERE, 'secret.mjs');
const USAGE =
  'usage: node ego-fill.mjs <NAME> --host <sign-in host> <script file> [--ego <program>] [--ego-arg <arg>]...';

/** Second-level labels that are public suffixes under a country code (`go.kr`, `co.uk`). */
const SECOND_LEVEL = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'go',
  'gov',
  'mil',
  'ne',
  'net',
  'or',
  'org',
  're',
  'pe',
]);

function fail(code, message) {
  process.stderr.write(`ego-fill: ${message}\n`);
  process.exit(code);
}

/**
 * Whether a sign-in form on `host` may get the login stored for `siteHost`: the same host, a host
 * under it, or a host under the site's registrable domain when that domain is more than a public
 * suffix (`www.ngii.go.kr` for `map.ngii.go.kr`, never anything under bare `go.kr`).
 */
export function hostAllowed(host, siteHost) {
  const h = host.toLowerCase();
  const site = siteHost.toLowerCase();
  if (!h || !site) return false;
  if (h === site || h.endsWith(`.${site}`)) return true;
  const labels = site.split('.');
  if (labels.length < 3) return false;
  const parent = labels.slice(1);
  const isSuffix =
    parent.length < 2 ||
    (parent.length === 2 && SECOND_LEVEL.has(parent[0]) && parent[1].length === 2);
  if (isSuffix) return false;
  const domain = parent.join('.');
  return h === domain || h.endsWith(`.${domain}`);
}

function parseArgs(argv) {
  const out = { name: '', host: '', file: '', ego: '', egoArgs: [] };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--host') out.host = rest.shift() ?? '';
    else if (arg === '--ego') out.ego = rest.shift() ?? '';
    else if (arg === '--ego-arg') out.egoArgs.push(rest.shift() ?? '');
    else if (!out.name) out.name = arg;
    else if (!out.file) out.file = arg;
    else fail(2, USAGE);
  }
  if (!out.name || !out.host || !out.file) fail(2, USAGE);
  return out;
}

function read(name, field) {
  const result = spawnSync(process.execPath, [READER, 'get', name, field], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status === 3 ? 3 : 1);
  }
  return result.stdout;
}

/** ego-browser where its first run puts it, when it is not given. */
export function findEgo() {
  const names = process.platform === 'win32' ? ['ego-browser.exe'] : ['ego-browser'];
  const folders = (process.env.PATH ?? '').split(path.delimiter);
  if (process.platform === 'win32')
    folders.push(
      path.join(
        process.env.ProgramFiles ?? 'C:\\Program Files',
        'Citro Labs',
        'ego lite',
        'Application',
        'Current',
      ),
      path.join(os.homedir(), '.local', 'share', 'ego', 'active_version_dir'),
    );
  else folders.push(path.join(os.homedir(), '.local', 'bin'));
  for (const folder of folders)
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (folder && existsSync(candidate)) return candidate;
    }
  return '';
}

/** Run as a program, also through a linked skills folder (Node resolves links for the main file). */
const real = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const isMain =
  Boolean(process.argv[1]) && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!/^[a-z0-9.-]+$/i.test(args.host))
    fail(2, 'the host is a name like www.example.com, without https://');
  let script;
  try {
    script = readFileSync(args.file, 'utf8');
  } catch {
    fail(2, `cannot read ${args.file}`);
  }
  if (!script.includes('__ID__') || !script.includes('__PASSWORD__'))
    fail(2, 'the script must use __ID__ and __PASSWORD__ where the values go');
  if (!script.includes('egoFillCheck('))
    fail(2, 'the script must call await egoFillCheck(page) on the sign-in page before filling it');

  let siteHost = '';
  try {
    siteHost = new URL(read(args.name, 'site')).host;
  } catch {
    fail(1, `${args.name} has no site address in the 키 tab`);
  }
  if (!hostAllowed(args.host, siteHost))
    fail(1, `refused: ${args.host} is not ${siteHost} or a host of the same organization`);

  const ego = args.ego || findEgo();
  if (!ego)
    fail(1, 'ego-browser was not found: is ego lite installed and its first-run setup finished?');

  const id = read(args.name, 'id');
  const password = read(args.name, 'password');
  const check =
    `const EGO_FILL_HOST = ${JSON.stringify(args.host.toLowerCase())};\n` +
    'async function egoFillCheck(p) {\n' +
    '  const h = new URL(await p.url()).host.toLowerCase();\n' +
    '  if (h !== EGO_FILL_HOST) throw new Error("ego-fill: the page is on " + h + ", not " + EGO_FILL_HOST);\n' +
    '}\n';
  const code =
    check +
    script
      .replaceAll('__ID__', JSON.stringify(id))
      .replaceAll('__PASSWORD__', JSON.stringify(password));

  // Each value as it is and as it stands in the script (an error may echo a line of it).
  const forms = (value) => [JSON.stringify(value).slice(1, -1), value].filter(Boolean);
  const mask = (text) => {
    let out = text;
    for (const [value, stand] of [
      [password, '***'],
      [id, '<id>'],
    ])
      for (const form of forms(value)) out = out.split(form).join(stand);
    return out;
  };
  const child = spawn(ego, [...args.egoArgs, 'nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  // Kept whole and masked at the end, so a value split between two chunks is masked too.
  const out = [];
  const err = [];
  child.stdout.on('data', (chunk) => out.push(chunk));
  child.stderr.on('data', (chunk) => err.push(chunk));
  child.on('error', () => fail(1, `could not start ${ego}`));
  child.on('close', (status) => {
    process.stdout.write(mask(Buffer.concat(out).toString('utf8')));
    process.stderr.write(mask(Buffer.concat(err).toString('utf8')));
    process.exitCode = status ?? 1;
  });
  child.stdin.on('error', () => {});
  child.stdin.end(code);
}
