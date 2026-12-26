import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { Agent, request } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createServer } from 'node:net';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { catalogFor } from '../src/core/setup/manifest.ts';

// What the Node engine costs in memory, CPU time and start time, beside a PROBE of an engine in Rust
// (issue #389). On Windows and macOS, with Node 24.15 or later and `cargo`:
//
//   npm ci
//   npm run build:exe
//   node scripts/measure-engine.mjs           builds the probe, then the three parts: 15 minutes
//   node scripts/measure-engine.mjs starts    start times only: 1 minute
//   node scripts/measure-engine.mjs fresh     first start of a new file: 1 minute
//   node scripts/measure-engine.mjs memory    memory and CPU time: 4 minutes a round, 3 rounds
//   node scripts/measure-engine.mjs soak 30   one of each for 30 minutes, with the page's requests
//
// Leave the computer alone meanwhile. It prints tables for an issue: no name of the computer, the
// user or a folder is in them. Nothing real is touched (SPEC 2.5, 3.2):
//   - Every program gets a made-up home, data folder, CODEX_HOME and CLAUDE_CONFIG_DIR in a scratch
//     folder, and an environment that holds nothing else of the user's.
//   - The four accounts are made up and have no login, so the engine has nothing to ask a service
//     with. Claude Code and Codex are stand-ins that print a version. The probe has no login code.
//   - Only the requests below are sent. None signs in, switches, installs or looks for updates.
//   - HTTPS goes to a server of this script on this computer, with a certificate made for the run.
//   - What the engine starts is given a proxy that only counts who came and hangs up, and the
//     connections of every program are looked at as it runs. Both counts are printed.
// The setup check is the engine's own (SPEC 3.2): it runs the version commands of the programs on this
// computer, and asks a Paseo in /Applications or Program Files for its settings. It changes nothing.
// The probe runs the same commands.

const START_ROUNDS = 8;
/** New files of each kind whose first start is timed. */
const FRESH = 5;
/** Programs of each row that run side by side for memory and CPU time. */
const COPIES = 3;
const MEMORY_ROUNDS = 3;
/** Setup checks that run at once, so a round ends in minutes. */
const CHECKS_AT_ONCE = 3;
/** Seconds after the last setup check: CPU time from the first to the last, memory at the middle. */
const COUNT_FROM = 15;
const MEMORY_AT = 60;
const COUNT_TO = 90;
/**
 * A round is disturbed, and measured again, when more than this share of the processors was busy.
 * Start times grew by half at 36%, where memory was the same.
 */
const START_CALM = { busy: 0.33, repeats: 3 };
const MEMORY_CALM = { busy: 0.5, repeats: 1 };

const mac = process.platform === 'darwin';
if (!mac && process.platform !== 'win32') throw new Error('This measures on Windows or macOS.');
const suffix = mac ? '' : '.exe';
const repository = fileURLToPath(new URL('..', import.meta.url));
const parts = join(repository, 'scripts', 'measure-engine');
const built = join(repository, '.build', 'measure-engine');
const engine = join(repository, 'release', 'engine', 'AccountSwitch-engine' + suffix);
const run = promisify(execFile);
const quiet = { windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: 'pipe' };
const [only = 'all', minutesAsked = '30'] = process.argv.slice(2);
if (!['all', 'starts', 'fresh', 'memory', 'soak'].includes(only))
  throw new Error('No part ' + only);

// --- The programs ---

if (!existsSync(engine)) throw new Error('There is no engine: run `npm run build:exe` first.');
mkdirSync(built, { recursive: true });
// Only when it changed: the probe is built again for a newer file.
const catalog = JSON.stringify(catalogFor(process.platform));
const catalogFile = join(built, 'catalog.json');
if (!existsSync(catalogFile) || readFileSync(catalogFile, 'utf8') !== catalog)
  writeFileSync(catalogFile, catalog);
const small = 'small-server,system-tls';
const certMaker = cargo('cert', 'cert', 'probe-cert');
const kinds = {
  engine: { title: 'Node engine', command: [engine, '--desktop'] },
  probe: { title: 'Rust probe', command: [cargo('probe', 'probe', 'probe-engine', small)] },
  rustls: {
    title: 'Rust probe, rustls',
    command: [cargo('probe', 'probe-rustls', 'probe-engine', 'small-server,bundled-tls')],
  },
  tokio: {
    title: 'Rust probe, hyper on tokio',
    command: [cargo('probe', 'probe-tokio', 'probe-engine', 'tokio-server,system-tls')],
  },
  node: { title: 'Empty Node', command: [buildNode()] },
  rust: { title: 'Empty Rust', command: [cargo('rust', 'cargo', 'measure-empty')] },
};
/** Those that take the engine's place: the same first line, folder and addresses. */
const whole = new Set(['engine', 'probe', 'rustls', 'tokio']);

/** With few jobs at a low priority, because the computer can be in use. */
function cargo(crate, target, program, features) {
  const args = [
    ...['build', '--release', '--locked', '--jobs', '3'],
    ...['--manifest-path', join(parts, crate, 'Cargo.toml'), '--target-dir', join(built, target)],
    ...(features ? ['--no-default-features', '--features', features] : []),
  ];
  const home = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.cargo', 'bin');
  const own = join(home, 'cargo' + suffix);
  // What cargo downloads stays in this folder too.
  const env = { ...process.env, CARGO_HOME: join(repository, '.build', 'cargo-home') };
  env.PATH = home + (mac ? ':' : ';') + env.PATH;
  execFileSync(existsSync(own) ? own : 'cargo', args, { ...quiet, env });
  return join(built, target, 'release', program + suffix);
}

/** As scripts/build-exe.mjs makes the engine, without the page. */
function buildNode() {
  const file = join(built, 'measure-node' + suffix);
  const config = join(built, 'sea-config.json');
  const blob = join(built, 'sea-prep.blob');
  writeFileSync(
    config,
    JSON.stringify({
      main: join(parts, 'listen.cjs'),
      output: blob,
      disableExperimentalSEAWarning: true,
    }),
  );
  execFileSync(process.execPath, ['--experimental-sea-config', config], quiet);
  copyFileSync(process.execPath, file);
  if (mac) execFileSync('codesign', ['--remove-signature', file], quiet);
  execFileSync(
    process.execPath,
    [
      join(repository, 'node_modules', 'postject', 'dist', 'cli.js'),
      file,
      'NODE_SEA_BLOB',
      blob,
      '--sentinel-fuse',
      'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
      ...(mac ? ['--macho-segment-name', 'NODE_SEA'] : []),
    ],
    quiet,
  );
  if (mac) execFileSync('codesign', ['--sign', '-', '--force', file], quiet);
  chmodSync(file, 0o755);
  return file;
}

// --- The made-up computer ---

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-measure-')));
const standIn = join(scratch, mac ? 'cli' : 'cli.cmd');
writeFileSync(standIn, mac ? '#!/bin/sh\necho 0.0.0\n' : '@echo 0.0.0\r\n');
chmodSync(standIn, 0o755);
const accounts = ['claude-cli', 'claude-cli', 'codex-cli', 'codex-cli'].map((provider, index) => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  provider,
  label: `Made up ${index}`,
}));

/** Who came to the proxy that leads nowhere. */
const proxied = [];
const proxy = createServer((socket) => {
  socket.on('error', () => {});
  socket.once('data', (data) => {
    proxied.push(data.toString('latin1').split('\r\n')[0]);
    socket.destroy();
  });
});
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');

/** The stand-in for a service: it answers with a made-up use. */
execFileSync(certMaker, [scratch], quiet);
let httpsAnswers = 0;
const service = createSecureServer(
  { key: readFileSync(join(scratch, 'key.pem')), cert: readFileSync(join(scratch, 'cert.pem')) },
  (_request, response) => {
    httpsAnswers++;
    const window = (percent, hours) => ({
      percent,
      resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
    });
    const text = JSON.stringify({ five_hour: window(37.5, 3), seven_day: window(61, 90) });
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(text);
  },
);
service.on('tlsClientError', () => {}); // The probe's first request, which must not trust it.
service.listen(0, '127.0.0.1');
await once(service, 'listening');
const serviceUrl = `https://localhost:${service.address().port}/usage`;

/** What a setup check of the Node engine starts on this computer; the probe starts the same. */
let commands;

/** A folder of its own for one program, and the environment that points there. */
function computer(name, does = []) {
  const home = join(scratch, name);
  const local = join(home, 'local');
  const data = mac
    ? join(home, 'Library', 'Application Support', 'AccountSwitch')
    : join(local, 'AccountSwitch');
  const temporary = join(home, 'temp');
  for (const folder of [temporary, ...accounts.map(({ id }) => join(data, 'profiles', id))])
    mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(data, 'profiles', 'profiles.json'),
    JSON.stringify({
      version: 2,
      profiles: accounts,
      active: { 'claude-cli': 'default', 'codex-cli': 'default' },
      // The CLIs' own login is not in the list, so it is not looked for either.
      removedDefaults: { 'claude-cli': true, 'codex-cli': true },
    }),
  );
  if (commands) writeFileSync(join(data, 'commands.json'), JSON.stringify(commands));
  const nowhere = `http://127.0.0.1:${proxy.address().port}`;
  const system = mac
    ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin' }
    : Object.fromEntries(
        [
          ...['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'PATH', 'OS'],
          ...['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData'],
          ...['NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'],
        ].map((key) => [key, process.env[key]]),
      );
  const preload = join(parts, 'preload.cjs').replaceAll('\\', '/');
  return {
    ...system,
    // On macOS the keychain is asked by this name, for which it holds nothing.
    USER: 'accountswitch-measure',
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: local,
    APPDATA: join(home, 'roaming'),
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
    ACCOUNTSWITCH_DATA: data,
    ACCOUNTSWITCH_CLAUDE_PATH: standIn,
    ACCOUNTSWITCH_CODEX_PATH: standIn,
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CODEX_HOME: join(home, 'codex'),
    GH_CONFIG_DIR: join(home, 'gh'),
    HTTP_PROXY: nowhere,
    HTTPS_PROXY: nowhere,
    ALL_PROXY: nowhere,
    NO_PROXY: '127.0.0.1,localhost',
    ...(does.includes('https') && {
      PROBE_HTTPS_URL: serviceUrl,
      PROBE_HTTPS_ROOT: join(scratch, 'root.pem'),
      NODE_EXTRA_CA_CERTS: join(scratch, 'root.pem'),
    }),
    ...(does.includes('tidy') && { PROBE_TIDY: '1' }),
    ...(does.some((one) => one === 'https' || one === 'tidy') && {
      NODE_OPTIONS: `--require="${preload}"`,
    }),
  };
}

/** What a setup check of the Node engine starts on this computer; the probe starts the same. */
commands = JSON.parse(
  execFileSync(process.execPath, [join(parts, 'commands.mjs')], {
    ...quiet,
    env: computer('commands'),
  }),
);

// --- Starting, asking, stopping ---

const started = new Set();
process.on('exit', () => {
  for (const child of started) child.kill();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
process.on('SIGINT', () => process.exit(130));

/** Starts a program and waits for its first answer; `ms` is how long that took. */
async function start(kind, env, program = kinds[kind].command[0]) {
  const args = kinds[kind].command.slice(1);
  const from = performance.now();
  const child = spawn(program, args, { env, cwd: scratch, windowsHide: true });
  started.add(child);
  child.once('exit', () => started.delete(child));
  let errors = '';
  child.stderr.on('data', (part) => (errors += part));
  const line = await Promise.race([
    once(createInterface({ input: child.stdout }), 'line').then(([text]) => text),
    once(child, 'exit').then(() => undefined),
    sleep(60_000, undefined, { ref: false }),
  ]);
  const [, url, token] = /(http:\/\/127\.0\.0\.1:\d+)\/(?:#(\S+))?/.exec(line ?? '') ?? [];
  if (!url) throw new Error(`${kinds[kind].title} did not start: ${line ?? errors}`);
  await ask(url + '/');
  return { child, url, token, pid: child.pid, ms: performance.now() - from, errors: () => errors };
}

async function stop({ child }) {
  if (child.exitCode !== null) return;
  const ended = once(child, 'exit');
  child.stdin.end();
  await Promise.race([ended, sleep(5_000)]);
  if (child.exitCode === null) child.kill();
  await ended;
}

function ask(url, { method = 'GET', headers, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, headers, agent }, async (response) => {
      let text = '';
      try {
        for await (const part of response) text += part;
      } catch (error) {
        return reject(error);
      }
      if (response.statusCode === 200) resolve({ text, headers: response.headers });
      else reject(new Error(`${method} ${new URL(url).pathname}: ${response.statusCode} ${text}`));
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

// --- The page ---

/** Usage rows of the Node engine, and how many of them had no login. */
const usage = { rows: 0, signedOut: 0 };
/** Bytes of each answer, by kind and address: the probe's must be like the engine's. */
const sizes = {};
let requests = 0;

/** The page of one engine, with the requests of SPEC 2.5. `get` and `post` take what follows /api/v1. */
async function openPage(app, kind) {
  const agent = new Agent({ keepAlive: true });
  const json = { 'content-type': 'application/json', origin: app.url };
  const { text: html } = await ask(app.url + '/', { agent });
  for (const [, path] of html.matchAll(/(?:src|href)="(\/[^"]+)"/g))
    await ask(app.url + path, { agent });
  const body = JSON.stringify({ token: app.token });
  const signedIn = await ask(app.url + '/api/v1/session', {
    ...{ method: 'POST', headers: json, body, agent },
  });
  const cookie = signedIn.headers['set-cookie'][0].split(';')[0];
  const get = async (path) => {
    const { text } = await ask(`${app.url}/api/v1${path}`, { headers: { cookie }, agent });
    requests++;
    (sizes[path] ??= {})[kind] = text.length;
    const answer = JSON.parse(text);
    if (path !== '/accounts/usage' || kind !== 'engine') return answer;
    const states = answer.accounts.map(({ state }) => state);
    usage.rows += states.length;
    usage.signedOut += states.filter((state) => state === 'signed-out').length;
    if (usage.signedOut !== usage.rows || states.length !== accounts.length)
      throw new Error('Not only the made-up accounts without a login: ' + states.join(', '));
    return answer;
  };
  const post = (path) =>
    ask(`${app.url}/api/v1${path}`, {
      method: 'POST',
      headers: { origin: app.url, cookie },
      agent,
    });
  await Promise.all(
    ['/providers?installed=1', '/setup', '/launcher', '/accounts', '/accounts/login'].map(get),
  );
  await get('/accounts/usage');
  return { get, post };
}

/** Asks again and again, `ms` after each answer, until the end. */
async function beat(page, path, ms, end) {
  while (!end.aborted) {
    await sleep(ms, undefined, { signal: end }).catch(() => {});
    if (!end.aborted) await page.get(path);
  }
}

/** What a page on the screen asks. */
const visible = (page, end) =>
  Promise.all([
    beat(page, '/accounts/usage', 60_000, end),
    beat(page, '/accounts', 2_000, end),
    beat(page, '/accounts/login', 5_000, end),
  ]);

// --- Memory, CPU time, connections ---

const sampler = mac ? undefined : await windowsSampler();
/** The processes below the given ones, themselves included, each with its `root`. */
const processes = (roots) => (mac ? macProcesses(roots) : sampler(roots));
/** The same with `memory`, which on macOS is a question of its own for each of them. */
async function sample(roots) {
  const rows = await processes(roots);
  if (!mac) return rows;
  const memory = await Promise.all(rows.map(({ pid }) => footprint(pid)));
  return rows.flatMap((row, i) => (memory[i] === undefined ? [] : [{ ...row, memory: memory[i] }]));
}

async function windowsSampler() {
  const script = join(parts, 'windows-sample.ps1');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true },
  );
  started.add(child);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const { value, done } = await lines.next();
    if (done) throw new Error('The PowerShell that reads the memory has stopped.');
    return value;
  };
  await next();
  let last = Promise.resolve();
  // One question at a time.
  return (roots) =>
    (last = last.then(async () => {
      child.stdin.write(roots.join(' ') + '\n');
      return JSON.parse(await next());
    }));
}

async function macProcesses(roots) {
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,ppid=,rss=,cputime=,comm='], quiet);
  const all = stdout.split('\n').flatMap((line) => {
    const [, pid, parent, rss, time, name] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:\d+-)?([\d:.]+)\s+(.*)$/.exec(line) ?? [];
    if (!pid) return [];
    const seconds = time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    const cpuMs = seconds * 1000;
    return [{ pid: Number(pid), parent: Number(parent), name, cpuMs, all: Number(rss) * 1024 }];
  });
  const root = new Map(roots.map((pid) => [pid, pid]));
  for (let size = 0; size !== root.size; ) {
    size = root.size;
    for (const { pid, parent } of all)
      if (root.has(parent) && !root.has(pid)) root.set(pid, root.get(parent));
  }
  return all.flatMap((row) => (root.has(row.pid) ? [{ ...row, root: root.get(row.pid) }] : []));
}

/** The physical footprint, which the Activity Monitor calls Memory. Undefined: it has ended. */
async function footprint(pid) {
  const answers = [];
  for (const [program, args, pattern] of [
    ['/usr/bin/footprint', ['-p', String(pid)], /Footprint:\s*([\d.]+)\s*([KMG]?)B/i],
    [
      '/usr/bin/top',
      ['-l', '1', '-pid', String(pid), '-stats', 'mem'],
      /^([\d.]+)([BKMG])[+-]?\s*$/m,
    ],
  ]) {
    const { stdout, stderr } = await run(program, args, quiet).catch((error) => error);
    const [, value, unit] = pattern.exec(stdout ?? '') ?? [];
    if (value)
      return Number(value) * 1024 ** Math.max(0, ' KMG'.indexOf((unit || ' ').toUpperCase()));
    answers.push(program, stdout, stderr);
  }
  try {
    process.kill(pid, 0);
  } catch {
    return undefined;
  }
  throw new Error('The memory of a process could not be read:\n' + answers.join('\n'));
}

/** The other ends of the connections of these processes that are not on this computer. */
async function outside(pids) {
  const ends = [];
  if (mac) {
    const args = ['-nP', '-a', '-i', '-p', pids.join(',')];
    // It ends with 1 when there is none.
    const { stdout } = await run('/usr/sbin/lsof', args, quiet).catch((error) => error);
    for (const [, end] of (stdout ?? '').matchAll(/->(\S+)/g)) ends.push(end);
  } else {
    const { stdout } = await run('netstat.exe', ['-ano'], quiet);
    for (const line of stdout.split('\n')) {
      const [protocol, , end, ...rest] = line.trim().split(/\s+/);
      if (protocol === 'TCP' && pids.includes(Number(rest.at(-1)))) ends.push(end);
    }
  }
  return ends.filter((end) => !/^(127\.|\[::1\]|0\.0\.0\.0:0$|\[::\]:0$)/.test(end));
}
const outsiders = new Set();
/** Looks every second at where the programs, and what they started, are connected to. */
async function watch(roots, end) {
  while (!end.aborted) {
    const rows = await processes(roots);
    for (const other of await outside(rows.map(({ pid }) => pid))) outsiders.add(other);
    await sleep(1_000, undefined, { signal: end }).catch(() => {});
  }
}

/** Processor time of the whole computer: call it at the start, and its answer at the end. */
function load() {
  const read = () =>
    cpus().reduce(
      (sum, { times }) => ({
        idle: sum.idle + times.idle,
        all: sum.all + times.user + times.nice + times.sys + times.idle + times.irq,
      }),
      { idle: 0, all: 0 },
    );
  const before = read();
  return () => {
    const after = read();
    return 1 - (after.idle - before.idle) / (after.all - before.all);
  };
}

let repeated = 0;
let disturbed = 0;
const loads = [];
/** Measures `round` until it was not disturbed, `repeats` more times at most. */
async function calm(round, { busy, repeats }) {
  for (let left = repeats; ; left--) {
    const read = load();
    const result = await round();
    const share = read();
    if (share > busy && left > 0) {
      repeated++;
      continue;
    }
    if (share > busy) disturbed++;
    loads.push(share);
    return result;
  }
}

// --- The tables ---

const MB = 1024 * 1024;
const sorted = (values) => values.toSorted((a, b) => a - b);
const median = (values) => {
  const all = sorted(values);
  return (all[Math.floor((all.length - 1) / 2)] + all[Math.ceil((all.length - 1) / 2)]) / 2;
};
/** The median, and the least and the most in brackets. */
const spread = (values, digits = 0) => {
  if (!values.length) return '-';
  const all = sorted(values);
  const [least, most] = [all[0], all.at(-1)].map((value) => value.toFixed(digits));
  return `${median(values).toFixed(digits)} (${least}-${most})`;
};
const megabytes = (values) =>
  spread(
    values.map((value) => value / MB),
    1,
  );
const table = (...rows) => {
  const [head, ...others] = rows.map((cells) => `| ${cells.join(' | ')} |`);
  console.log(['', head, `|${'---|'.repeat(rows[0].length)}`, ...others].join('\n'));
};
const percent = (share) => `${Math.round(share * 100)}%`;
const size = (file) => (statSync(file).size / MB).toFixed(1);
const total = (rows, key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);

// --- Start time: one program at a time, the kinds in turn ---

async function starts() {
  // On Windows the engine looks at the permissions of its folder with three programs before it
  // starts, and so does the probe. The last row leaves that out: Windows can be asked directly.
  const rows = [
    ...Object.entries(kinds).map(([kind, { title }]) => ({ title, kind, times: [] })),
    ...(mac ? [] : [{ title: 'Rust probe, asks Windows itself', kind: 'probe', bare: true }]),
  ].map((row) => ({
    ...row,
    times: [],
    env: { ...computer(`start-${row.title}`), ...(row.bare && { PROBE_BARE_START: '1' }) },
  }));
  const round = async () => {
    const times = [];
    for (const { kind, env } of rows) {
      const app = await start(kind, env);
      times.push(app.ms);
      await stop(app);
    }
    return times;
  };
  await round(); // The first start of a file is looked at by the virus scanner.
  for (let left = START_ROUNDS; left; left--)
    for (const [i, ms] of (await calm(round, START_CALM)).entries()) rows[i].times.push(ms);
  table(
    ['Start to first answer', `ms, ${START_ROUNDS} rounds`, 'file, MB'],
    ...rows.map(({ title, kind, times }) => [title, spread(times), size(kinds[kind].command[0])]),
  );
}

// --- The first start of a new file, as after an update ---

async function fresh() {
  const rows = ['engine', 'probe', 'node'].map((kind) => ({ kind, first: [], second: [] }));
  for (let count = 0; count < FRESH; count++)
    for (const row of rows) {
      const file = join(scratch, `fresh-${row.kind}-${count}${suffix}`);
      copyFileSync(kinds[row.kind].command[0], file);
      // A file no scanner has seen: other bytes at its end, on macOS another signature.
      if (mac) {
        const name = 'probe-' + randomBytes(8).toString('hex');
        execFileSync('codesign', ['--force', '--sign', '-', '--identifier', name, file], quiet);
      } else appendFileSync(file, randomBytes(64));
      const env = computer(`fresh-${row.kind}`);
      for (const times of [row.first, row.second]) {
        const app = await start(row.kind, env, file);
        times.push(app.ms);
        await stop(app);
      }
      rmSync(file, { force: true, maxRetries: 10, retryDelay: 200 });
    }
  table(
    [`New file, ${FRESH} of each`, 'first start, ms', 'second start, ms'],
    ...rows.map(({ kind, first, second }) => [kinds[kind].title, spread(first), spread(second)]),
  );
}

// --- Memory and CPU time: every row side by side ---

/** page: on the screen. https: one request, and one every three minutes. check: one setup check. */
const DAY = ['page', 'https', 'check'];
const uses = [
  ['engine', 'at rest', []],
  ['engine', 'at rest, used HTTPS', ['https']],
  ['engine', 'page on the screen', ['page']],
  ['engine', 'page and HTTPS, no check', ['page', 'https']],
  ['engine', 'after one setup check', ['check']],
  ['engine', 'all three', DAY],
  ['engine', 'all three, memory given back', [...DAY, 'tidy']],
  ['probe', 'at rest', []],
  ['probe', 'at rest, used HTTPS', ['https']],
  ['probe', 'page on the screen', ['page']],
  ['probe', 'after one setup check', ['check']],
  ['probe', 'all three', DAY],
  ['rustls', 'at rest', []],
  ['rustls', 'all three', DAY],
  ['tokio', 'at rest', []],
  ['tokio', 'all three', DAY],
  ['node', 'at rest', []],
  ['rust', 'at rest', []],
].map(([kind, what, does]) => ({ kind, does, title: `${kinds[kind].title}, ${what}` }));

const checkTimes = { engine: [], probe: [] };
let rounds = 0;

async function memoryRound() {
  const name = `memory-${rounds++}`;
  const rows = uses.flatMap((use, i) =>
    Array.from({ length: COPIES }, (_, copy) => ({
      use,
      env: computer(`${name}-${i}-${copy}`, use.does),
    })),
  );
  // The first start of a data folder sets its permissions, which every later one finds done.
  for (const { use, env } of rows)
    if (use.kind === 'engine') await stop(await start(use.kind, env));
  await Promise.all(rows.map(async (row) => (row.app = await start(row.use.kind, row.env))));
  const roots = rows.map(({ app }) => app.pid);
  const end = new AbortController();
  const work = [watch(roots, end.signal)];
  const waiting = [];
  for (const { use, app } of rows) {
    if (!use.does.includes('page') && !use.does.includes('check')) continue;
    const page = await openPage(app, use.kind);
    if (use.does.includes('page')) work.push(visible(page, end.signal));
    if (use.does.includes('check')) waiting.push({ page, use });
  }
  await Promise.all(
    Array.from({ length: CHECKS_AT_ONCE }, async () => {
      for (let next; (next = waiting.shift()); ) {
        const from = performance.now();
        await next.page.post('/setup/check');
        checkTimes[next.use.kind]?.push(performance.now() - from);
      }
    }),
  );
  const from = performance.now();
  const until = (seconds) => sleep(Math.max(0, from + seconds * 1000 - performance.now()));
  await until(COUNT_FROM);
  const first = { rows: await sample(roots), at: performance.now() };
  await until(MEMORY_AT);
  const middle = await sample(roots);
  await until(COUNT_TO);
  const last = { rows: await sample(roots), at: performance.now() };
  end.abort();
  await Promise.all(work);

  const minutes = (last.at - first.at) / 60_000;
  const cpu = new Map(first.rows.map(({ pid, cpuMs }) => [pid, cpuMs]));
  const result = rows.map(({ use, app }) => {
    const own = middle.filter(({ root }) => root === app.pid);
    return {
      use,
      memory: total(own, 'memory'),
      consoles: total(
        own.filter(({ name }) => name === 'conhost.exe'),
        'memory',
      ),
      all: total(
        own.filter(({ pid }) => pid === app.pid),
        'all',
      ),
      cpuMs:
        last.rows
          .filter(({ root, pid }) => root === app.pid && cpu.has(pid))
          .reduce((sum, { pid, cpuMs }) => sum + cpuMs - cpu.get(pid), 0) / minutes,
    };
  });
  for (const { app, use } of rows)
    if (app.errors()) console.error(use.title, app.errors().slice(0, 500));
  await Promise.all(rows.map(({ app }) => stop(app)));
  return result;
}

async function memory() {
  const all = [];
  for (let left = MEMORY_ROUNDS; left; left--) all.push(...(await calm(memoryRound, MEMORY_CALM)));
  table(
    [
      `${COPIES} of each, ${MEMORY_ROUNDS} rounds`,
      mac ? 'physical footprint, MB' : 'private working set, MB',
      ...(mac ? [] : ['of it console host, MB']),
      mac ? 'resident with shared, MB' : 'the program with shared, MB',
      'CPU ms a minute',
    ],
    ...uses.map((use) => {
      const of = (key) => all.filter((row) => row.use === use).map((row) => row[key]);
      return [
        use.title,
        megabytes(of('memory')),
        ...(mac ? [] : [megabytes(of('consoles'))]),
        megabytes(of('all')),
        spread(of('cpuMs'), 1),
      ];
    }),
  );
  table(
    ['Setup check', `s, ${commands.length} programs, ${CHECKS_AT_ONCE} checks at once`],
    ...Object.entries(checkTimes).map(([kind, times]) => [
      kinds[kind].title,
      spread(
        times.map((ms) => ms / 1000),
        1,
      ),
    ]),
  );
  table(
    ['Answer, bytes', 'Node engine', 'Rust probe'],
    ...Object.entries(sizes).map(([path, of]) => [path, of.engine, of.probe]),
  );
}

// --- One of each for a long time ---

async function soak(minutes) {
  const rows = ['engine', 'probe'].map((kind) => ({ kind, env: computer(`soak-${kind}`, DAY) }));
  for (const row of rows) row.app = await start(row.kind, row.env);
  const roots = rows.map(({ app }) => app.pid);
  const end = new AbortController();
  const work = [watch(roots, end.signal)];
  for (const { kind, app } of rows) {
    const page = await openPage(app, kind);
    work.push(visible(page, end.signal));
    await page.post('/setup/check');
  }
  const from = performance.now();
  const lines = [];
  for (let minute = 1; minute <= minutes; minute++) {
    await sleep(Math.max(0, from + minute * 60_000 - performance.now()));
    const now = await sample(roots);
    lines.push([
      minute,
      ...roots.map((root) => {
        const own = now.filter((row) => row.root === root);
        return (total(own, 'memory') / MB).toFixed(1);
      }),
    ]);
    console.error(lines.at(-1).join('  '));
  }
  end.abort();
  await Promise.all(work);
  for (const { app } of rows) if (app.errors()) console.error(app.errors().slice(0, 500));
  await Promise.all(rows.map(({ app }) => stop(app)));
  const shown = lines.filter(([minute]) => minute === 1 || minute % 5 === 0);
  table(['Minutes', ...rows.map(({ kind }) => kinds[kind].title + ', MB')], ...shown);
}

console.log(
  `${mac ? 'macOS' : 'Windows'} ${process.arch}, ${cpus().length} processors, ` +
    `${Math.round(totalmem() / 1024 / MB)} GB, Node ${process.version}. Median (least-most).`,
);
const began = performance.now();
if (only === 'all' || only === 'starts') await starts();
if (only === 'all' || only === 'fresh') await fresh();
if (only === 'all' || only === 'memory') await memory();
if (only === 'soak') await soak(Number(minutesAsked));
table(
  ['The run itself', 'value'],
  ['processors busy, median', loads.length ? percent(median(loads)) : '-'],
  ['processors busy, most', loads.length ? percent(Math.max(...loads)) : '-'],
  ['rounds repeated, disturbed', repeated],
  ['rounds kept although disturbed', disturbed],
  ['minutes', ((performance.now() - began) / 60_000).toFixed(1)],
  ['requests of the page', requests],
  ['usage rows of the engine without a login', `${usage.signedOut} of ${usage.rows}`],
  ['HTTPS answers of the server here', httpsAnswers],
  ['connections to another computer', outsiders.size],
  ['requests that came to the proxy', proxied.length],
);
for (const line of new Set([...outsiders, ...proxied])) console.error('Went out:', line);
process.exit(outsiders.size || proxied.length ? 1 : 0);
