import { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { ENGINE_BUNDLE } from '../scripts/engine-bundle.mjs';
import { listen } from '../src/server/listen.ts';
import {
  engine,
  engineTests,
  openPage,
  RUST_ENGINE,
  RUST_PRODUCT,
  startEngine,
  written,
} from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// What the PC program relies on when it starts an engine and ends it (SPEC 2.5), and that what the
// tests hand to one (docs/PLAN.md section 2) does nothing in an installed one.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-start-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const signIn = (app, token) =>
  fetch(app.url + '/api/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: app.url },
    body: JSON.stringify({ token }),
  });
const isFree = (port) =>
  new Promise((resolve) => {
    const server = createServer().once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
async function freePort() {
  const server = await listen(() => {});
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
const tokenOf = (app) => new URL(app.launchUrl).hash.slice(1);

test('each start says its own address in one line, and the end of its input ends it', async () => {
  const apps = await Promise.all(
    ['one', 'two'].map((name) => startEngine({ directory: join(root, name) })),
  );
  try {
    for (const { line } of apps)
      assert.match(line, /^AccountSwitch launch: http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43}$/);
    const [one, two] = apps;
    assert.notEqual(one.url, two.url);
    assert.notEqual(tokenOf(one), tokenOf(two));
    assert.equal((await signIn(one, tokenOf(two))).status, 401);
    assert.equal((await signIn(one, tokenOf(one))).status, 200);
  } finally {
    await Promise.all(apps.map((app) => app.close()));
  }
  for (const { url } of apps) await assert.rejects(fetch(url), 'nobody answers any more');
});

test('launch.json names the running engine before the line is out', async () => {
  const directory = join(root, 'launch');
  const app = await startEngine({ directory });
  try {
    const launch = JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8'));
    assert.deepEqual(launch, { url: app.launchUrl, pid: app.pid });
  } finally {
    await app.close();
  }
});

test('without the PC program a start opens the browser, and a second one shows the same page', async () => {
  const [directory, opened] = [join(root, 'browser'), join(root, 'browser.jsonl')];
  const port = await freePort();
  const start = (...options) =>
    startEngine({
      directory,
      options,
      env: { ACCOUNTSWITCH_PORT: String(port) },
      standIns: { opened },
    });
  const app = await start();
  const url = `http://127.0.0.1:${port}/`;
  try {
    assert.equal(app.line, `AccountSwitch: ${url}`);
    const launch = JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8'));
    assert.equal(launch.pid, app.pid);
    assert.equal(new URL(launch.url).origin + '/', url);
    const second = await start();
    await second.close();
    assert.equal(second.line, `AccountSwitch is already running: ${new URL(url).origin}`);
    await (await start('--no-open')).close();
    const shown = written(opened).map(({ command, args }) => [command, args.at(-1)]);
    const browser = { win32: 'rundll32.exe', darwin: 'open' }[process.platform] ?? 'xdg-open';
    assert.deepEqual(shown, [
      [browser, launch.url],
      [browser, launch.url],
    ]);
    assert.match(app.log(), /\nClosing this window stops AccountSwitch\.\s*$/);
  } finally {
    // Ctrl+C and `kill` end it well on macOS; Windows has no such signal for another program.
    await app.close([], 'SIGTERM');
  }
});

/** The ports above 1023, which is all a system gives, that fetch refuses as a browser does. */
async function blockedPorts() {
  // Asks nobody: only what fetch lets through comes here.
  const dispatcher = {
    dispatch() {
      throw new Error('let through');
    },
  };
  const blocked = [];
  // The highest is 10080; to look at every port takes a busy PC 15 seconds.
  for (let port = 1024; port < 20_000; port++) {
    const error = await fetch(`http://127.0.0.1:${port}`, { dispatcher }).catch((it) => it);
    if (error.cause?.message === 'bad port') blocked.push(port);
  }
  return blocked;
}

test('a port that browsers refuse is not taken when the system gives it', async () => {
  const ports = [];
  // Without those that another program has.
  for (const port of await blockedPorts()) if (await isFree(port)) ports.push(port);
  assert.notEqual(ports.length, 0);
  const free = await freePort();
  const app = await startEngine({
    directory: join(root, 'blocked'),
    standIns: { ports: [...ports, free] },
  });
  try {
    assert.equal(app.url, `http://127.0.0.1:${free}`);
    await openPage(app);
    for (const port of ports) assert.equal(await isFree(port), true, 'nobody holds it any more');
  } finally {
    await app.close();
  }
});

test('a port that browsers refuse is not taken when ACCOUNTSWITCH_PORT names it', async () => {
  const start = startEngine({
    directory: join(root, 'chosen'),
    env: { ACCOUNTSWITCH_PORT: '10080' },
  });
  // The window shows the last line.
  await assert.rejects(start, /ended with 1 before its line: .*10080.*ACCOUNTSWITCH_PORT.*\s*$/);
});

test('without ACCOUNTSWITCH_DATA the data is in the folder for the apps of this user', async () => {
  const home = join(root, 'usual');
  const apps =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : join(home, 'AppData', 'Local');
  const directory = join(apps, 'AccountSwitch');
  const app = await startEngine({ directory, home, env: { ACCOUNTSWITCH_DATA: '' } });
  await app.close();
  assert.equal(JSON.parse(readFileSync(join(directory, 'launch.json'), 'utf8')).pid, app.pid);
});

test('the addresses that a test sets are nothing to an installed engine', async () => {
  // An invented ChatGPT account: its login is a file on Windows and on macOS.
  const home = join(root, 'home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  const login = { tokens: { access_token: 'x', account_id: 'x', id_token: 'x' } };
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify(login));
  let asked = 0;
  const standIn = await listen((_request, response) => {
    asked++;
    response.end('{}');
  });
  const addresses = { 'https://chatgpt.com': `http://127.0.0.1:${standIn.address().port}` };
  try {
    // The same environment both times; only the engine under test looks at it.
    for (const [product, met, state, left] of [
      [false, 1, 'ok', []],
      // Only the Node engine says there whom it tried to reach (start-engine.mjs, `environment`).
      [true, 0, 'error', engine === 'rust' ? [] : ['chatgpt.com']],
    ]) {
      asked = 0;
      const directory = join(root, `product-${product}`);
      const app = await startEngine({ directory, home, standIns: { addresses }, product });
      try {
        const session = await signIn(app, tokenOf(app));
        const Cookie = session.headers.get('set-cookie').split(';')[0];
        const usage = await fetch(app.url + '/api/v1/accounts/usage', { headers: { Cookie } });
        assert.equal(usage.status, 200);
        const { accounts } = await usage.json();
        const chatgpt = accounts.find((row) => row.provider === 'codex-cli');
        assert.equal(chatgpt.state, state);
      } finally {
        await app.close(left);
      }
      assert.equal(asked, met, `product: ${product}`);
    }
  } finally {
    standIn.close();
  }
});

test('nothing that is built knows of the settings of the tests', async () => {
  if (engine === 'rust') {
    // Built as an installed one would be, without the cargo feature of the engine under test (ADR-052).
    assert.equal(readFileSync(RUST_ENGINE).includes('ACCOUNTSWITCH_TEST'), true);
    assert.equal(readFileSync(RUST_PRODUCT).includes('ACCOUNTSWITCH_TEST'), false);
    return;
  }
  const { metafile, outputFiles } = await build({ ...ENGINE_BUNDLE, write: false, metafile: true });
  assert.ok(Object.keys(metafile.inputs).some((path) => path.endsWith('src/server/server.ts')));
  assert.deepEqual(
    Object.keys(metafile.inputs).filter((path) => /(^|\/)tests\//.test(path)),
    [],
  );
  assert.equal(outputFiles[0].text.includes('ACCOUNTSWITCH_TEST'), false);
});
