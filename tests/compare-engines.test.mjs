// scripts/compare-engines.mjs (docs/PLAN.md section 2): what it says, and that it can neither renew a
// login nor change what it reads. Everybody here is invented.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { withoutLogin } from '../scripts/without-login.mjs';
import { SecretStore } from '../src/core/secret-store.ts';
import { HOUR, codexLogin, jwt, put } from './helpers/accounts.mjs';
import {
  engine,
  engineTests,
  openPage,
  RUST_PRODUCT,
  startEngine,
} from './helpers/engine/start-engine.mjs';
import { writeStore } from './helpers/key-store.mjs';

const { test } = engineTests(import.meta);
const needsRust = { skip: engine === 'node' && 'asks the Rust engine too' };
const windows = process.platform === 'win32';
const SCRIPT = fileURLToPath(new URL('../scripts/compare-engines.mjs', import.meta.url));

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-compared-')));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

/** Everything that must not be printed: names, mail addresses, tokens and keys. */
const SECRETS = ['invented', 'example.com', '.sig', '가나다', 'INVENTED'];
const claude = (who, more) => ({
  claudeAiOauth: {
    accessToken: `invented-access-${who}`,
    refreshToken: `invented-refresh-${who}`,
    subscriptionType: 'max',
    ...more,
  },
});
const about = (who) => ({ oauthAccount: { emailAddress: `invented-${who}@example.com` } });

/** A computer with six accounts, in the list of the first version, and three keys. */
async function computer(name) {
  const at = (...path) => join(root, name, ...path);
  const [A, B, C, D] = ['1', '2', '3', '4'].map(
    (it) => `${it.repeat(8)}-1111-4111-8111-111111111111`,
  );
  for (const folder of ['home/.claude', 'home/.codex', `data/profiles/${A}`, `data/profiles/${C}`])
    mkdirSync(at(folder), { recursive: true });
  mkdirSync(at('data/profiles', D));
  // Every home has it; without it PowerShell, which opens the key of the store, would make it.
  mkdirSync(at('home/AppData/Roaming'), { recursive: true });
  const [past, future] = [Date.now() - HOUR, Date.now() + HOUR];
  put(at('home/.claude/.credentials.json'), claude('main', { expiresAt: future }));
  put(at('home/.claude.json'), about('main'));
  const ended = { expiresAt: past, refreshTokenExpiresAt: future };
  put(at('data/profiles', A, '.credentials.json'), claude('a', ended));
  put(at('data/profiles', A, '.claude.json'), about('a'));
  writeFileSync(at('data/profiles', D, '.credentials.json'), '{ "accessToken": "invented-half');
  const codex = (who, exp) => codexLogin(`invented-${who}`, { exp, refresh: 'invented-refresh' });
  put(at('home/.codex/auth.json'), codex('main', Math.round(past / 1000)));
  put(at('data/profiles', C, 'auth.json'), codex('c', Math.round(future / 1000)));
  put(at('data/profiles/profiles.json'), {
    version: 1,
    profiles: [
      { id: A, provider: 'claude-cli', label: '가나다' },
      { id: B, provider: 'claude-cli', label: 'invented B' },
      { id: C, provider: 'codex-cli', label: 'invented C' },
      { id: D, provider: 'claude-cli', label: 'invented D' },
    ],
    active: { 'claude-cli': A, 'codex-cli': 'default' },
  });
  const keys = [
    { name: 'VWORLD_KEY', kind: 'key', value: 'invented-key-0000-abcd' },
    { name: 'INVENTED_KEY', kind: 'key', value: 'invented-key-0000-wxyz' },
    {
      name: 'INVENTED_LOGIN',
      kind: 'login',
      site: 'https://example.com',
      id: 'invented',
      password: '가나다',
    },
  ];
  if (windows) {
    const store = new SecretStore({ directory: at('data') });
    for (const key of keys) await store.save(key);
  } else writeStore(at('data'), at('keychain.json'), keys); // Which neither engine can open.
  return { at, home: at('home'), directory: at('data') };
}

/** Every file and folder: what is in it, and when it was changed. */
function everything(folder) {
  const found = {};
  for (const name of readdirSync(folder, { recursive: true }).sort()) {
    const path = join(folder, name);
    const { mtimeMs, ctimeMs, mode } = lstatSync(path);
    const sum = lstatSync(path).isFile() && hash('sha256', readFileSync(path));
    found[name] = { mtimeMs, ctimeMs, mode, sum };
  }
  return found;
}

/** Counts who comes to where every question to a service has to pass. */
async function gate(t) {
  let came = 0;
  const server = createServer((socket) => {
    came++;
    socket.on('error', () => {}).destroy();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = `http://127.0.0.1:${server.address().port}`;
  const env = { HTTP_PROXY: address, HTTPS_PROXY: address, NODE_USE_ENV_PROXY: '1' };
  return { env, came: () => came };
}

async function run({ home, directory }, env, by = RUST_PRODUCT) {
  const temporary = join(home, '..', 'tmp');
  mkdirSync(temporary, { recursive: true });
  const child = spawn(process.execPath, [SCRIPT, '--data', directory, '--engine', by], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      USER: 'accountswitch-test', // Under this name a keychain has no login.
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      ...env,
    },
    windowsHide: true,
  });
  let printed = '';
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding('utf8').on('data', (text) => (printed += text));
  const [code] = await once(child, 'close');
  const left = readdirSync(temporary).filter((name) => name.startsWith('accountswitch-'));
  assert.deepEqual(left, [], 'its copies are gone');
  for (const secret of SECRETS) assert.equal(printed.includes(secret), false, printed);
  return {
    code,
    lines: printed
      .trim()
      .split('\n')
      .filter((line) => !line.startsWith('security: ')) // Apple's tool, when it finds no login.
      .map((line) => line.trim().split(/\s{2,}/)),
  };
}

test(
  'it shows both the same, asks nobody and leaves everything as it was',
  needsRust,
  async (t) => {
    const pc = await computer('same');
    const { env, came } = await gate(t);
    const before = everything(root);
    const { code, lines } = await run(pc, env);
    rmSync(pc.at('tmp'), { recursive: true });
    const states = lines.filter(([what]) => /^(list|account|key store)/.test(what));
    const keys = windows ? 'opened' : 'failed';
    assert.deepEqual(states, [
      ['list 1', 'opened', 'opened', 'same'],
      ['account 1', 'signed-in', 'signed-in', 'same'],
      ['account 2', 'token-expired', 'token-expired', 'same'],
      ['account 3', 'signed-out', 'signed-out', 'same'],
      ['account 4', 'signed-out', 'signed-out', 'same'],
      ['account 5', 'token-expired', 'token-expired', 'same'],
      ['account 6', 'signed-in', 'signed-in', 'same'],
      ['key store 1', keys, keys, 'same'],
    ]);
    assert.equal(
      lines.filter(([, one, other]) => one === 'stored' && other === 'stored').length,
      3,
    );
    assert.deepEqual(lines.slice(-2), [
      ['Login files that are no JSON, for both the same: 1'],
      ['Both show the same.'],
    ]);
    assert.equal(code, 0);
    const now = everything(root);
    // The folder with the scratch copies was in it.
    (delete before.same, delete now.same);
    assert.deepEqual(now, before);
    assert.equal(came(), 0);

    // A usual start on the same files does come there, and changes them.
    const app = await startEngine({ ...pc, env, product: true });
    await (
      await openPage(app)
    )('GET', '/api/v1/accounts/usage');
    await app.close();
    assert.ok(came() > 0);
    assert.notDeepEqual(everything(root), before);
  },
);

test('it says what differs, and compares with no other engine', needsRust, async () => {
  const pc = await computer('different');
  const other = await run(pc, {}, process.execPath);
  assert.equal(other.code, 2);
  assert.match(other.lines.join(), /^Not compared: This engine cannot show a copy/);
  const missing = await run(pc, {}, join(root, 'nothing.exe'));
  assert.deepEqual([missing.code, missing.lines], [2, [['Not compared: ENOENT']]]);
  if (!windows) return; // A Mac does not start a program that was changed.
  const changed = join(root, 'changed.exe');
  const program = readFileSync(RUST_PRODUCT, 'latin1').replaceAll('signed-out', 'signed-on!');
  writeFileSync(changed, program, 'latin1');
  const { code, lines } = await run(pc, {}, changed);
  assert.equal(code, 1);
  const different = lines.filter(([, , , how]) => how !== 'same' && how);
  assert.deepEqual(different, [
    ['account 3', 'signed-on!', 'signed-out', 'different: state'],
    ['account 4', 'signed-on!', 'signed-out', 'different: state'],
  ]);
});

test('the engine shows nothing but such a copy', needsRust, async () => {
  const { home, directory } = await computer('no copy');
  const before = everything(root);
  for (const option of ['--show-accounts', '--show-keys']) {
    const env = { ...process.env, HOME: home, USERPROFILE: home, ACCOUNTSWITCH_DATA: directory };
    const { status, stdout, stderr } = spawnSync(RUST_PRODUCT, [option], { env, encoding: 'utf8' });
    assert.deepEqual([status, stdout], [1, '']);
    assert.match(stderr, /only a copy/);
  }
  assert.deepEqual(everything(root), before);
});

test('nobody can sign in with what is left of a login', () => {
  const token = jwt({ email: 'invented@example.com', exp: 1 });
  const text = `\uFEFF{ "claudeAiOauth" : {"accessToken":"sk-1.2.3", "refreshToken" :"r\\"가\\u1234",
    "expiresAt":12.0,"scopes":["one","two"],"subscriptionType":"max"},
    "tokens":{"id_token":"${token}"}, "OPENAI_API_KEY":null,"emailAddress":"a@example.com","none":""}`;
  const left = `\uFEFF{ "claudeAiOauth" : {"accessToken":"xxxxxxxx", "refreshToken" :"xxxxxxxxxx",
    "expiresAt":12.0,"scopes":["xxx","xxx"],"subscriptionType":"max"},
    "tokens":{"id_token":"${token.replace(/sig$/, 'xxx')}"}, "OPENAI_API_KEY":null,"emailAddress":"a@example.com","none":""}`;
  assert.equal(withoutLogin(text), left);
  assert.equal(withoutLogin('{"accessToken":"half'), undefined);
});
