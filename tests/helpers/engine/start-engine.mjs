// Starts the engine the tests talk to, the way the PC program does (src/desktop): a process of its
// own that says its address on standard output and ends when its input closes. What it may see of
// this computer is only what is written here. ACCOUNTSWITCH_TEST_ENGINE=rust starts the Rust
// engine instead of the Node one (docs/PLAN.md section 2).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const windows = process.platform === 'win32';

export const engine = process.env.ACCOUNTSWITCH_TEST_ENGINE || 'node';
const RUST_BUILD = `../../../.build/engine-target/debug/accountswitch-engine${windows ? '.exe' : ''}`;
/** Built with the stand-ins, and beside it as an installed one would be. */
export const RUST_ENGINE = here(RUST_BUILD);
export const RUST_PRODUCT = here(RUST_BUILD + '.product');
const COMMANDS = {
  node: () => [process.execPath, here('node-engine.mjs')],
  rust: () => {
    if (!existsSync(RUST_ENGINE)) throw new Error('Not built yet: npm run test:rust builds it');
    return [RUST_ENGINE];
  },
};
/** The product's own start, with nothing of the tests in it but the refusal of the network. */
const PRODUCT = {
  node: [
    process.execPath,
    '--import',
    new URL('no-network.mjs', import.meta.url).href,
    here('../../../src/server/main.ts'),
  ],
  rust: [RUST_PRODUCT],
};

/** What Windows and macOS themselves need, and what the stand-in programs read. */
const KEPT =
  /^(systemroot|systemdrive|windir|comspec|pathext|temp|tmp|tmpdir|lang|lc_\w+|fake_\w+)$/i;
const system = process.env.SystemRoot ?? 'C:\\Windows';
const PATH = windows
  ? [`${system}\\System32`, system, `${system}\\System32\\WindowsPowerShell\\v1.0`]
  : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
// Nothing listens there, for a program that would go around the refusal of the network.
const NOWHERE = 'http://127.0.0.1:9';

function environment({ directory, home, standIns, env = {}, by }) {
  const missing = join(home, 'no-such-program');
  // Windows knows one variable by several spellings, and of two the test's would not always win.
  const given = new Set(Object.keys(env).map((name) => name.toLowerCase()));
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => KEPT.test(name) && !given.has(name.toLowerCase()),
      ),
    ),
    PATH: PATH.join(delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    ProgramFiles: join(home, 'Program Files'),
    CODEX_HOME: join(home, '.codex'),
    USER: 'accountswitch-test', // the account name in the macOS keychain
    HTTP_PROXY: NOWHERE,
    HTTPS_PROXY: NOWHERE,
    NO_PROXY: '127.0.0.1,localhost',
    // The Rust engine as a product has no other refusal of the network than that proxy.
    ...(by === 'rust' ? { NODE_USE_ENV_PROXY: '1' } : {}),
    ACCOUNTSWITCH_DATA: directory,
    ACCOUNTSWITCH_CLAUDE_PATH: missing,
    ACCOUNTSWITCH_CODEX_PATH: missing,
    // `node` runs the stand-in programs, which are scripts, and beside the Rust engine
    // `nodeEngine`, which does the setup for it (ADR-059).
    ACCOUNTSWITCH_TEST_STAND_INS: JSON.stringify({
      node: process.execPath,
      ...(by === 'rust' ? { nodeEngine: here('node-engine.mjs') } : {}),
      ...standIns,
    }),
    // Under the test runner no real install starts (install-deps.ts).
    NODE_TEST_CONTEXT: 'child',
    ...env,
  };
}

/**
 * What an environment that the engine gave to a program differs in from the engine's own: the new
 * values by name in capitals, null for what is gone.
 */
export function changedFrom(app, given) {
  const [own, got] = [app.environment, given].map((env) =>
    Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value])),
  );
  // When it starts on a Mac, the engine adds the install folders to its PATH (SPEC 3.12).
  if (process.platform === 'darwin')
    own.PATH = [
      own.PATH,
      join(own.HOME, '.local/bin'),
      join(own.HOME, '.local/node/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ].join(delimiter);
  // Node gives these to every program it starts on Windows, the engine too.
  for (const name of ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME'])
    delete got[name];
  const names = Object.keys({ ...own, ...got }).filter((name) => own[name] !== got[name]);
  return Object.fromEntries(names.map((name) => [name, got[name] ?? null]));
}

/** What a stand-in wrote down in `file` so far, one JSON line each. */
export const written = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];

/** A list for each part of the engine. */
const notYet = readdirSync(here('rust-not-yet')).map((part) =>
  JSON.parse(readFileSync(here(`rust-not-yet/${part}`), 'utf8')),
);

/**
 * `test` and `before` for the tests that ask an engine. With the Rust one, those that
 * a list in rust-not-yet/ has for their file ("*": all of them) are skipped; a name there that no
 * test has any more fails the file, so that the lists stay true.
 */
export function engineTests({ filename }) {
  if (engine === 'node') return { test, before };
  const lists = notYet.map((part) => part[basename(filename)] ?? []);
  const all = lists.includes('*');
  const left = new Set(all ? [] : lists.flat());
  after(() => assert.deepEqual([...left], [], 'in rust-not-yet/, but no test has this name'));
  const skip = 'not yet in the Rust engine';
  return {
    test(name, options, work = options) {
      const wait = left.delete(name) || all;
      return test(name, { ...(work === options ? {} : options), ...(wait ? { skip } : {}) }, work);
    },
    before: (work) => (all ? undefined : before(work)),
  };
}

/** The pretend PC `pc` for the checks that the Rust engine does itself, as node-engine.mjs makes it. */
async function answersFor(pc, dataDirectory) {
  const [{ pretendPc }, { realCheckDeps }, { answerFor }] = await Promise.all([
    import('./pretend-pc.mjs'),
    import('../../../src/core/setup/check-deps.ts'),
    import('./pc-answers.mjs'),
  ]);
  return answerFor(realCheckDeps({ dataDirectory, ...pretendPc(pc).checks }));
}

/**
 * An engine on the data folder `directory`. `standIns` is what it gets instead of real programs,
 * addresses and windows (node-engine.mjs), `env` what a test adds to its environment, `home` a
 * scratch home that the test prepared. `product` starts what is installed, for the tests of the
 * start itself, `options` is its command line, and `by` another engine than the one under test, to
 * compare the two. `close` ends it as the PC program does, or with a signal, and fails when it tried
 * to leave this computer or did not end well; one that showed a running app has ended by itself.
 */
export async function startEngine({
  directory,
  home,
  cwd,
  env,
  standIns = {},
  product,
  options = ['--desktop'],
  by = engine,
}) {
  const [program, ...args] = product ? PRODUCT[by] : COMMANDS[by]();
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-engine-')));
  let answers;
  const clean = () => {
    answers?.close();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  home ??= scratch;
  mkdirSync(directory, { recursive: true });
  // One with a port is answered for by the test itself.
  if (by === 'rust' && standIns.pc && !standIns.pc.port) {
    answers = await answersFor(standIns.pc, directory);
    standIns = { ...standIns, pc: { ...standIns.pc, ...answers.pc } };
  }
  const seen = environment({ directory, home, standIns, env, by });
  const child = spawn(program, [...args, ...options], {
    cwd: cwd ?? tmpdir(), // not `scratch`: a program it leaves behind would hold that folder
    env: seen,
    windowsHide: true,
  });
  const ended = once(child, 'close');
  child.stdin.on('error', () => {}); // It has ended by itself.
  let output = '';
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  const late = setTimeout(() => child.kill('SIGKILL'), 60_000);
  const line = await new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8').on('data', (text) => {
      output += text;
      if (output.includes('\n')) resolve(output.slice(0, output.indexOf('\n')).trimEnd());
    });
    ended.then(([code]) => {
      clean();
      reject(new Error(`The engine ended with ${code} before its line: ${errors}`));
    }, reject);
  }).finally(() => clearTimeout(late));
  // A test that failed before its `close` leaves the engine: its file then ends all the same, and the
  // engine with it, as its input closes.
  for (const it of [child, ...child.stdio]) it.unref();
  const launchUrl = line.replace(/^AccountSwitch( launch| attached| is already running)?: /, '');
  const outside = () => [...errors.matchAll(/^No network in a test: (.*)$/gm)].map(([, to]) => to);
  let closing;
  return {
    line,
    launchUrl,
    /** Undefined for a start that only does something, such as --restore-default-login. */
    url: URL.parse(launchUrl)?.origin,
    pid: child.pid,
    /** The environment it was started with. */
    environment: seen,
    /** Everything it wrote, on both of its outputs. */
    log: () => output + errors,
    /** The names of other computers it tried to reach. */
    outside,
    close: (expectedOutside = [], signal) =>
      (closing ??= (async () => {
        if (signal) child.kill(signal);
        else child.stdin.end();
        const late = setTimeout(() => child.kill('SIGKILL'), 30_000);
        const end = await ended;
        clearTimeout(late);
        clean();
        // Windows ends a program at once for any signal.
        const well = signal && windows ? [null, signal] : [0, null];
        assert.deepEqual(end, well, 'the engine did not end well: ' + errors);
        assert.deepEqual([...new Set(outside())], expectedOutside, 'it tried to leave this PC');
      })()),
  };
}

/** Signs in as the page does; what is asked then answers with its status and its JSON. */
export async function openPage({ url, launchUrl }) {
  const headers = { 'Content-Type': 'application/json', Origin: url };
  const ask = async (method, path, data) => {
    const body = data && JSON.stringify(data);
    const response = await fetch(url + path, { method, headers, body });
    headers.Cookie ??= response.headers.get('set-cookie')?.split(';')[0];
    return [response.status, await response.json()];
  };
  const token = new URL(launchUrl).hash.slice(1);
  const [status] = await ask('POST', '/api/v1/session', { token });
  assert.equal(status, 200);
  return ask;
}
