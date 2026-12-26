import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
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
import { createServer } from 'node:net';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// What the engine costs in start time, memory and CPU time, beside an empty Node program, an empty
// Rust program, and the two together (issue #389). About two minutes, on Windows and macOS:
//
//   npm run build:exe
//   node scripts/measure-engine.mjs [engine]     release/engine/AccountSwitch-engine(.exe) if not given
//
// Run it with the Node that built the engine: the empty Node program is made of the running one. The
// Rust rows need `cargo` and are left out without it.
//
// It prints tables for an issue: no name of the computer, the user or a folder is in them. Nothing
// real is touched (SPEC 2.5, 3.2):
//   - Every program gets a made-up home, data folder, CODEX_HOME and CLAUDE_CONFIG_DIR in a scratch
//     folder, and an environment that holds nothing else of the user's.
//   - The four accounts are made up and have no login, so the engine has nothing to ask a service
//     with. Claude Code and Codex are stand-ins that print a version.
//   - Only the requests below are sent. None signs in, switches, installs or looks for updates.
//   - What the engine starts is given a proxy that only counts who came and hangs up, and the
//     connections of every program are looked at as it runs. Both counts are printed.
// The setup check is the engine's own (SPEC 3.2): it runs the version commands of the programs on this
// computer, and asks a Paseo in /Applications or Program Files for its settings. It changes nothing.

const START_ROUNDS = 8;
/** Programs of each kind that run side by side for memory and CPU time. */
const COPIES = 3;
/** Seconds after the start: CPU time is counted from the first to the last, memory at the middle. */
const COUNT_FROM = 20;
const MEMORY_AT = 60;
const COUNT_TO = 80;
/**
 * A round is disturbed, and measured again, when more than this share of the processors was busy.
 * Start times grew by half at 36%, where memory was the same.
 */
const START_CALM = { busy: 0.33, repeats: 2 };
const REST_CALM = { busy: 0.5, repeats: 1 };

const mac = process.platform === 'darwin';
if (!mac && process.platform !== 'win32') throw new Error('This measures on Windows or macOS.');
const suffix = mac ? '' : '.exe';
const repository = fileURLToPath(new URL('..', import.meta.url));
const parts = join(repository, 'scripts', 'measure-engine');
const built = join(repository, '.build', 'measure-engine');
const engine = resolve(
  process.argv[2] ?? join(repository, 'release', 'engine', 'AccountSwitch-engine' + suffix),
);
const run = promisify(execFile);
const quiet = { windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: 'pipe' };

// --- The programs ---

if (!existsSync(engine)) throw new Error('There is no engine: run `npm run build:exe` first.');
const engineNode = nodeOf(engine);
if (!engineNode)
  console.error(`Which Node the engine holds could not be read; this is ${process.version}.`);
else if (engineNode !== process.version)
  throw new Error(
    `The engine holds Node ${engineNode}, this is ${process.version}: run it with that.`,
  );
mkdirSync(built, { recursive: true });
const node = buildNode();
const rust = buildRust();

const kinds = {
  engine: { title: 'Engine', command: [engine, '--desktop'] },
  node: { title: 'Empty Node', command: [node] },
  ...(rust && {
    rust: { title: 'Empty Rust', command: [rust.program] },
    beside: { title: '(a) Node, Rust beside it', command: [node, '--beside', rust.program] },
    addon: { title: '(b) Node, Rust loaded by it', command: [node, '--addon', rust.library] },
    outer: { title: '(c) Rust, Node started by it', command: [rust.program, node] },
  }),
};

/** The version of the Node inside a program, read from the address of its headers. */
function nodeOf(file) {
  const bytes = readFileSync(file);
  const at = bytes.indexOf('/download/release/v');
  return at < 0 ? undefined : bytes.toString('latin1', at + 18, at + 40).split('/')[0];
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

/** Undefined without the Rust tools. */
function buildRust() {
  const target = join(built, 'cargo');
  const manifest = join(parts, 'rust', 'Cargo.toml');
  const args = ['--release', '--locked', '--manifest-path', manifest, '--target-dir', target];
  try {
    execFileSync('cargo', ['build', ...args], quiet);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    console.error('cargo was not found on PATH: the Rust rows are left out.');
    return undefined;
  }
  const library = mac ? 'libmeasure_empty_addon.dylib' : 'measure_empty_addon.dll';
  return {
    program: join(target, 'release', 'measure-empty' + suffix),
    library: join(target, 'release', library),
  };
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

/** A folder of its own for one program, and the environment that points there. */
function computer(name) {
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
  };
}

// --- Starting, asking, stopping ---

const started = new Set();
process.on('exit', () => {
  for (const child of started) child.kill();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
process.on('SIGINT', () => process.exit(130));

/** Starts a program and waits for its first answer; `ms` is how long that took. */
async function start(kind, env) {
  const [file, ...args] = kinds[kind].command;
  const from = performance.now();
  const child = spawn(file, args, { env, cwd: scratch, windowsHide: true });
  started.add(child);
  child.once('exit', () => started.delete(child));
  let errors = '';
  child.stderr.on('data', (part) => (errors += part));
  const line = await Promise.race([
    once(createInterface({ input: child.stdout }), 'line').then(([text]) => text),
    once(child, 'exit').then(() => undefined),
    sleep(30_000, undefined, { ref: false }),
  ]);
  const [, url, token] = /(http:\/\/127\.0\.0\.1:\d+)\/(?:#(\S+))?/.exec(line ?? '') ?? [];
  if (!url) throw new Error(`${kinds[kind].title} did not start: ${line ?? errors}`);
  await ask(url + '/');
  return { child, pid: child.pid, url, token, ms: performance.now() - from };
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

/** Usage rows seen, and how many of them had no login. */
const usage = { rows: 0, signedOut: 0 };

/** The page of one engine, with the requests of SPEC 2.5. `get` and `post` take what follows /api/v1. */
async function openPage(app) {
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
    const answer = JSON.parse(text);
    if (path !== '/accounts/usage') return answer;
    const states = answer.accounts.map(({ state }) => state);
    usage.rows += states.length;
    usage.signedOut += states.filter((state) => state === 'signed-out').length;
    if (usage.signedOut !== usage.rows || states.length !== accounts.length)
      throw new Error(
        'Not only the made-up accounts, or not without a login: ' + states.join(', '),
      );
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

/** What a page asks that knows it is out of sight, and what one on the screen asks. */
const hidden = async (app, end) => beat(await openPage(app), '/accounts/usage', 60_000, end);
async function visible(app, end) {
  const page = await openPage(app);
  await Promise.all([
    beat(page, '/accounts/usage', 60_000, end),
    beat(page, '/accounts', 2_000, end),
    beat(page, '/accounts/login', 5_000, end),
  ]);
}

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
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,ppid=,cputime=,comm='], quiet);
  const all = stdout.split('\n').flatMap((line) => {
    const [, pid, parent, time, name] =
      /^\s*(\d+)\s+(\d+)\s+(?:\d+-)?([\d:.]+)\s+(.*)$/.exec(line) ?? [];
    if (!pid) return [];
    const seconds = time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    return [{ pid: Number(pid), parent: Number(parent), name, cpuMs: seconds * 1000 }];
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

// --- Start time: one program at a time, the kinds in turn ---

const starts = Object.fromEntries(Object.keys(kinds).map((kind) => [kind, []]));
const onDemand = [];
const homes = Object.fromEntries(
  Object.keys(kinds).map((kind) => [kind, computer(`start-${kind}`)]),
);

async function startRound() {
  const times = {};
  for (const kind of Object.keys(kinds)) {
    const app = await start(kind, homes[kind]);
    times[kind] = app.ms;
    if (kind === 'outer') {
      const from = performance.now();
      await startInner(app);
      times.onDemand = performance.now() - from;
    }
    await stop(app);
  }
  return times;
}
/** Has the outer Rust program start Node, and waits for Node's own answer. */
async function startInner(app) {
  const { text } = await ask(app.url + '/start');
  await ask(/http:\S+/.exec(text)[0]);
}

const whole = performance.now();
await startRound(); // The first start of a file is looked at by the virus scanner.
for (let round = 0; round < START_ROUNDS; round++) {
  const { onDemand: inner, ...times } = await calm(startRound, START_CALM);
  for (const kind of Object.keys(times)) starts[kind].push(times[kind]);
  if (inner) onDemand.push(inner);
}

// --- Memory and CPU time: every row side by side ---

const uses = {
  engine: { title: 'Engine, at rest', kind: 'engine' },
  hidden: { title: 'Engine, page that knows it is hidden', kind: 'engine', use: hidden },
  visible: { title: 'Engine, page on the screen', kind: 'engine', use: visible },
  checked: { title: 'Engine, after one setup check', kind: 'engine' },
  ...Object.fromEntries(
    Object.entries(kinds)
      .filter(([kind]) => kind !== 'engine')
      .map(([kind, { title }]) => [kind, { title, kind }]),
  ),
};
const outsiders = new Set();

async function restRound() {
  const rows = Object.entries(uses).flatMap(([use, { kind }]) =>
    Array.from({ length: COPIES }, (_, copy) => ({ use, kind, env: computer(`${use}-${copy}`) })),
  );
  // The first start of a data folder sets its permissions, which every later one finds done.
  await Promise.all(
    rows.map(async (row) => row.kind === 'engine' && (await stop(await start(row.kind, row.env)))),
  );
  const from = performance.now();
  await Promise.all(rows.map(async (row) => (row.app = await start(row.kind, row.env))));
  await Promise.all(rows.map((row) => row.kind === 'outer' && startInner(row.app)));
  const until = (seconds) => sleep(Math.max(0, from + seconds * 1000 - performance.now()));
  const roots = rows.map(({ app }) => app.pid);

  const end = new AbortController();
  const work = [
    ...rows.map((row) => uses[row.use].use?.(row.app, end.signal)),
    watch(roots, end.signal),
    checkInTurn(rows.filter(({ use }) => use === 'checked').map(({ app }) => app)),
  ];
  const measured = (async () => {
    await until(COUNT_FROM);
    const first = { rows: await sample(roots), at: performance.now() };
    await until(MEMORY_AT);
    const middle = await sample(roots);
    await until(COUNT_TO);
    const last = { rows: await sample(roots), at: performance.now() };
    end.abort();
    return { first, middle, last };
  })();
  const ended = await Promise.all([measured, ...work]);
  const { first, middle, last } = ended[0];
  const checks = ended.at(-1);

  const minutes = (last.at - first.at) / 60_000;
  const cpu = new Map(first.rows.map(({ pid, cpuMs }) => [pid, cpuMs]));
  const result = rows.map(({ use, app }) => {
    const own = middle.filter(({ root }) => root === app.pid);
    const consoles = own.filter(({ name }) => name === 'conhost.exe');
    return {
      use,
      processes: own.length,
      memory: total(own, 'memory'),
      consoles: total(consoles, 'memory'),
      private: total(own, 'private'),
      cpuMs:
        last.rows
          .filter(({ root, pid }) => root === app.pid && cpu.has(pid))
          .reduce((sum, { pid, cpuMs }) => sum + cpuMs - cpu.get(pid), 0) / minutes,
    };
  });

  // Once Node is no longer needed, what does the outer Rust program keep?
  const outer = rows.filter(({ use }) => use === 'outer').map(({ app }) => app);
  await Promise.all(outer.map((app) => ask(app.url + '/stop')));
  const left = outer.length ? await sample(outer.map(({ pid }) => pid)) : [];
  await Promise.all(rows.map(({ app }) => stop(app)));
  return { rows: result, checks, afterNode: left.map(({ memory }) => memory) };
}
const total = (rows, key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);

/** One setup check in each engine, one engine after another. */
async function checkInTurn(apps) {
  const checks = [];
  for (const app of apps) {
    const page = await openPage(app);
    const own = (rows) => rows.find(({ pid }) => pid === app.pid)?.memory ?? 0;
    const before = own(await sample([app.pid]));
    const from = performance.now();
    let done = false;
    const check = page.post('/setup/check').finally(() => (done = true));
    const peak = { engine: 0, all: 0 };
    while (!done) {
      const rows = await sample([app.pid]);
      peak.engine = Math.max(peak.engine, own(rows));
      peak.all = Math.max(peak.all, total(rows, 'memory'));
      await sleep(200);
    }
    await check;
    checks.push({ before, peak, ms: performance.now() - from });
  }
  return checks;
}

/** Looks every second at where the programs, and what they started, are connected to. */
async function watch(roots, end) {
  while (!end.aborted) {
    const pids = (await processes(roots)).map(({ pid }) => pid);
    for (const other of await outside(pids)) outsiders.add(other);
    await sleep(1_000, undefined, { signal: end }).catch(() => {});
  }
}

const { rows: rest, checks, afterNode } = await calm(restRound, REST_CALM);
const minutes = (performance.now() - whole) / 60_000;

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

console.log(
  `${mac ? 'macOS' : 'Windows'} ${process.arch}, ${cpus().length} processors, ` +
    `${Math.round(totalmem() / 1024 / MB)} GB, Node ${process.version}. Median (least-most).`,
);
table(
  ['Start to first answer', `ms, ${START_ROUNDS} rounds`, 'file, MB'],
  ...Object.entries(kinds).map(([kind, { title, command }]) => [
    title,
    spread(starts[kind]),
    size(command[0]),
  ]),
  ...(rust ? [['(c) then Node, when it is needed', spread(onDemand), '']] : []),
);
table(
  [
    `At ${MEMORY_AT} s, ${COPIES} of each`,
    'processes',
    mac ? 'physical footprint, MB' : 'private working set, MB',
    ...(mac ? [] : ['of it console host, MB', 'private bytes, MB']),
    'CPU ms a minute',
  ],
  ...Object.entries(uses).map(([use, { title }]) => {
    const own = rest.filter((row) => row.use === use);
    const of = (key) => own.map((row) => row[key]);
    return [
      title,
      median(of('processes')),
      megabytes(of('memory')),
      ...(mac ? [] : [megabytes(of('consoles')), megabytes(of('private'))]),
      spread(of('cpuMs'), 1),
    ];
  }),
  ...(rust
    ? [['(c) after Node was ended', 1, megabytes(afterNode), ...(mac ? [] : ['', '']), '']]
    : []),
);
table(
  ['One setup check', 'value'],
  [
    'time, s',
    spread(
      checks.map(({ ms }) => ms / 1000),
      1,
    ),
  ],
  ['engine before, MB', megabytes(checks.map(({ before }) => before))],
  ['engine at most, MB', megabytes(checks.map(({ peak }) => peak.engine))],
  ['with the programs it runs at most, MB', megabytes(checks.map(({ peak }) => peak.all))],
);
table(
  ['The round itself', 'value'],
  ['processors busy, median', percent(median(loads))],
  ['processors busy, most', percent(Math.max(...loads))],
  ['rounds repeated, disturbed', repeated],
  ['rounds kept although disturbed', disturbed],
  ['minutes', minutes.toFixed(1)],
  ['usage rows without a login', `${usage.signedOut} of ${usage.rows}`],
  ['connections to another computer', [...outsiders].length],
  ['requests that came to the proxy', proxied.length],
);
for (const line of new Set([...outsiders, ...proxied])) console.error('Went out:', line);
proxy.close();
process.exit(outsiders.size || proxied.length ? 1 : 0);
