import { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { engine, engineTests, RUST_ENGINE, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

// What the PC program relies on when it starts an engine and ends it (SPEC 2.5), and that what the
// tests hand to one (docs/PLAN.md section 2) does nothing in an installed one.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-start-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const signIn = (app, token) =>
  fetch(app.url + '/api/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: app.url },
    body: JSON.stringify({ token }),
  });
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

test('the addresses that a test sets are nothing to an installed engine', async () => {
  // An invented ChatGPT account: its login is a file on Windows and on macOS.
  const home = join(root, 'home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  const login = { tokens: { access_token: 'x', account_id: 'x', id_token: 'x' } };
  writeFileSync(join(home, '.codex', 'auth.json'), JSON.stringify(login));
  let asked = 0;
  const standIn = createServer((_request, response) => {
    asked++;
    response.end('{}');
  });
  await once(standIn.listen(0, '127.0.0.1'), 'listening');
  const addresses = { 'https://chatgpt.com': `http://127.0.0.1:${standIn.address().port}` };
  try {
    // The same environment both times; only the engine under test looks at it.
    for (const [product, met, left] of [
      [false, 1, []],
      [true, 0, ['chatgpt.com']],
    ]) {
      asked = 0;
      const directory = join(root, `product-${product}`);
      const app = await startEngine({ directory, home, standIns: { addresses }, product });
      try {
        const session = await signIn(app, tokenOf(app));
        const Cookie = session.headers.get('set-cookie').split(';')[0];
        const usage = await fetch(app.url + '/api/v1/accounts/usage', { headers: { Cookie } });
        assert.equal(usage.status, 200);
        await usage.text();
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
    assert.equal(readFileSync(RUST_ENGINE).includes('ACCOUNTSWITCH_TEST'), false);
    return;
  }
  // As scripts/build-exe.mjs puts the installed engine together.
  const { metafile, outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/server/main.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    metafile: true,
    logOverride: { 'empty-import-meta': 'silent' },
  });
  assert.ok(Object.keys(metafile.inputs).some((path) => path.endsWith('src/server/server.ts')));
  assert.deepEqual(
    Object.keys(metafile.inputs).filter((path) => /(^|\/)tests\//.test(path)),
    [],
  );
  assert.equal(outputFiles[0].text.includes('ACCOUNTSWITCH_TEST'), false);
});
