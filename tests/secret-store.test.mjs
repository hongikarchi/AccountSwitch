import { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engine, engineTests, startEngine } from './helpers/engine/start-engine.mjs';
import { FAKE_SECURITY, openStore } from './helpers/key-store.mjs';
import {
  canSave,
  emptyDraft,
  nameProblem,
  parseSecrets,
  rowLines,
  rowTooltip,
  saveRequest,
  stateText,
} from '../src/ui/keys/secrets-logic.ts';
import { errors } from '../src/ui/shared/gateway.ts';

const { test } = engineTests(import.meta);

// The 키 store (SPEC 8, ADR-026). Every value here is made up for the test.

const READER = fileURLToPath(
  new URL('../setup-content/claude/skills/secret-store/scripts/secret.mjs', import.meta.url),
);
/** The entries that the app explains, in the order of the tab (SPEC 8.1). */
const KNOWN = ['VWORLD_KEY', 'VWORLD_DOMAIN', 'DATA_GO_KR_KEY', 'NGII_LOGIN', 'LAW_OC'];
const KEY = 'fake-vworld-key-0000-test-only-abcd';
const SHORT = 'tiny-fake';
const USER = 'example-user';
// Spaces, quotes, a backslash, a dollar sign and Korean: a password is kept exactly.
const PASSWORD = ' not real "pass" \\ $HOME 가나다 ';

const scratches = [];
// A program a test started can hold a file a moment longer on Windows.
after(() =>
  scratches.forEach((folder) =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  ),
);

async function scratch() {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-secrets-'));
  scratches.push(directory);
  return directory;
}

/** A store on the fake keychain, which works on any OS (macOS's path of SPEC 8.2). */
async function keychainStore(t) {
  const directory = await scratch();
  const keychain = join(directory, 'fake-keychain.json');
  process.env.FAKE_KEYCHAIN_FILE = keychain;
  /** Another engine on the same folder, once the one before is closed. */
  const start = async () => {
    const store = await openStore({
      directory,
      standIns: { programs: { security: FAKE_SECURITY } },
    });
    t.after(() => store.close());
    return store;
  };
  return { directory, keychain, start, store: await start() };
}

function reader(directory, args, extra = {}) {
  const result = spawnSync(process.execPath, [READER, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ACCOUNTSWITCH_DATA: directory,
      ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
      ...extra,
    },
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const fileText = (directory) => readFileSync(join(directory, 'secrets.json'), 'utf8');

function assertNoValue(text, label) {
  for (const value of [KEY, USER, PASSWORD.trim(), 'not real', SHORT])
    assert.ok(!text.includes(value), `${label} holds a value`);
}

async function fill(store) {
  await store.save({ name: 'VWORLD_KEY', kind: 'key', value: `  ${KEY}  ` });
  await store.save({ name: 'MY_SHORT', kind: 'key', value: SHORT, description: '테스트용' });
  return store.save({
    name: 'NGII_LOGIN',
    kind: 'login',
    id: USER,
    password: PASSWORD,
  });
}

test('values are sealed in the file, and the list shows names and a hint only', async (t) => {
  const { directory, keychain, store } = await keychainStore(t);
  const list = await fill(store);
  const text = fileText(directory);
  assertNoValue(text, 'secrets.json');
  assertNoValue(JSON.stringify(list), 'the list');
  // The store key is in the (fake) keychain, not in the file.
  const data = JSON.parse(text);
  assert.equal(data.version, 1);
  assert.equal(data.key.protection, 'macos-keychain');
  assert.match(data.key.account, /^[0-9a-f]{32}$/);
  assert.ok(!text.includes(Object.values(JSON.parse(readFileSync(keychain, 'utf8')))[0]));

  const byName = Object.fromEntries(list.entries.map((entry) => [entry.name, entry]));
  assert.deepEqual(
    list.entries.slice(0, KNOWN.length).map((entry) => entry.name),
    KNOWN,
  );
  assert.equal(list.entries.at(-1).name, 'MY_SHORT');
  assert.equal(byName.VWORLD_KEY.hint, 'abcd');
  assert.equal(byName.MY_SHORT.hint, undefined, 'a short key shows no characters');
  assert.equal(byName.MY_SHORT.description, '테스트용');
  assert.equal(byName.NGII_LOGIN.hint, undefined, 'a login shows no characters');
  assert.equal(byName.NGII_LOGIN.site, 'https://map.ngii.go.kr');
  assert.equal('agentUse' in byName.NGII_LOGIN, false, 'there is no agent-use option (#151)');
  assert.equal(byName.DATA_GO_KR_KEY.stored, false);
  // A known row has a Korean title and a page to open; the user's own takes its description.
  assert.equal(byName.VWORLD_KEY.title, '브이월드 인증키');
  assert.equal(byName.DATA_GO_KR_KEY.title, '공공데이터포털 인증키');
  assert.equal(byName.NGII_LOGIN.title, '국토정보플랫폼 로그인');
  for (const name of KNOWN) assert.match(byName[name].url, /^https:\/\//);
  assert.ok(byName.DATA_GO_KR_KEY.url.startsWith('https://www.data.go.kr/'));
  assert.equal(byName.MY_SHORT.title, '테스트용');
  assert.equal(byName.MY_SHORT.url, undefined, 'the user’s own entry has no page');
  // The title is not stored: the file holds what it held before.
  assert.ok(!text.includes('"title"') && !text.includes('"url"'));
});

test('the title of an entry the user added without a description is its name', async (t) => {
  const { store } = await keychainStore(t);
  const list = await store.save({ name: 'MY_PLAIN', kind: 'key', value: SHORT });
  const row = list.entries.find((entry) => entry.name === 'MY_PLAIN');
  assert.deepEqual([row.title, row.description, row.url], ['MY_PLAIN', '', undefined]);
});

test('the shipped reader prints exactly one value, and nothing else', async (t) => {
  const { directory, store } = await keychainStore(t);
  await fill(store);
  const key = reader(directory, ['get', 'VWORLD_KEY']);
  assert.deepEqual(key, { code: 0, out: KEY, err: '' }, 'a key is trimmed, with no newline');
  assert.deepEqual(reader(directory, ['get', 'NGII_LOGIN', 'id']), { code: 0, out: USER, err: '' });
  assert.deepEqual(reader(directory, ['get', 'NGII_LOGIN', 'password']), {
    code: 0,
    out: PASSWORD,
    err: '',
  });
  assert.equal(reader(directory, ['get', 'NGII_LOGIN', 'site']).out, 'https://map.ngii.go.kr');

  const list = reader(directory, ['list']);
  assert.equal(list.code, 0);
  assertNoValue(list.out, 'list');
  assert.deepEqual(list.out.trim().split('\n').sort(), [
    'MY_SHORT\tkey\t',
    'NGII_LOGIN\tlogin\thttps://map.ngii.go.kr',
    'VWORLD_KEY\tkey\t',
  ]);

  // Missing, wrong field, a login through run, a mistaken value as a name: a plain line, no value.
  const missing = reader(directory, ['get', 'DATA_GO_KR_KEY']);
  assert.equal(missing.code, 1);
  assert.equal(missing.out, '');
  assert.match(missing.err, /DATA_GO_KR_KEY is not stored.*키/);
  assert.equal(reader(directory, ['get', 'NGII_LOGIN']).code, 2);
  assert.equal(reader(directory, ['get', 'VWORLD_KEY', 'id']).code, 2);
  const mistaken = reader(directory, ['get', 'sk-made-up-value']);
  assert.equal(mistaken.code, 2);
  assert.ok(!mistaken.err.includes('sk-made-up-value'), 'the argument is not repeated');
  assert.equal(reader(directory, ['run', 'NGII_LOGIN', '--', process.execPath, '-e', '']).code, 2);
  assert.equal(reader(directory, []).code, 2);
});

test('run hands keys to a program as environment variables and prints nothing', async (t) => {
  const { directory, store } = await keychainStore(t);
  await fill(store);
  const check = `process.exit(process.env.VWORLD_KEY === ${JSON.stringify(KEY)} && process.env.MY_SHORT === ${JSON.stringify(SHORT)} ? 7 : 1)`;
  const ran = reader(directory, [
    'run',
    'VWORLD_KEY',
    'MY_SHORT',
    '--',
    process.execPath,
    '-e',
    check,
  ]);
  assert.deepEqual(ran, { code: 7, out: '', err: '' }, 'the program’s own exit code comes back');
});

test('a field moved into another entry does not decrypt', async (t) => {
  const { directory, store } = await keychainStore(t);
  await fill(store);
  const data = JSON.parse(fileText(directory));
  const short = data.entries.find((entry) => entry.name === 'MY_SHORT');
  short.fields.value = data.entries.find((entry) => entry.name === 'VWORLD_KEY').fields.value;
  writeFileSync(join(directory, 'secrets.json'), JSON.stringify(data));
  const moved = reader(directory, ['get', 'MY_SHORT']);
  assert.equal(moved.code, 3);
  assert.equal(moved.out, '');
  assert.equal((await store.list()).error, 'SECRET_STORE_LOCKED');
});

test('saving a login is the consent: no mark, and an old mark in the file is ignored (#151)', async (t) => {
  const { directory, store } = await keychainStore(t);
  await fill(store);
  const data = JSON.parse(fileText(directory));
  const login = data.entries.find((entry) => entry.name === 'NGII_LOGIN');
  // Still written, for the readers installed before #151, which refuse a login without it.
  assert.equal(login.agentUse, true);
  for (const old of [false, undefined]) {
    if (old === undefined) delete login.agentUse;
    else login.agentUse = old;
    writeFileSync(join(directory, 'secrets.json'), JSON.stringify(data));
    const read = reader(directory, ['get', 'NGII_LOGIN', 'password']);
    assert.equal(read.code, 0, read.err);
    assert.equal(read.out, PASSWORD);
    assert.equal((await store.list()).entries.find((e) => e.name === 'NGII_LOGIN').stored, true);
  }
});

test('account logins, bad names, bad sites and bad values are refused', async (t) => {
  const { directory, store } = await keychainStore(t);
  const cases = [
    [{ name: 'ANTHROPIC_API_KEY', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'GH_TOKEN', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'OPENAI_API_KEY', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'CLOUDFLARE_API_KEY', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'CF_API_KEY', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'VERCEL_TOKEN', kind: 'key', value: KEY }, 'SECRET_NAME_RESERVED'],
    [{ name: 'lower_case', kind: 'key', value: KEY }, 'SECRET_NAME_INVALID'],
    [{ name: 'X', kind: 'key', value: KEY }, 'SECRET_NAME_INVALID'],
    [{ name: 'MY_KEY', kind: 'key', value: 'two\nlines' }, 'SECRET_VALUE_INVALID'],
    [{ name: 'MY_KEY', kind: 'key', value: '   ' }, 'SECRET_VALUE_INVALID'],
    [{ name: 'MY_KEY', kind: 'key', value: 'x'.repeat(4097) }, 'INVALID_INPUT'],
    // Few enough characters, and too many as JavaScript counts them.
    [{ name: 'MY_KEY', kind: 'key', value: '😀'.repeat(2049) }, 'SECRET_VALUE_INVALID'],
    [
      {
        name: 'VWORLD_KEY',
        kind: 'login',
        site: 'https://example.com',
        id: USER,
        password: PASSWORD,
      },
      'SECRET_KIND_FIXED',
    ],
    ...[
      'https://github.com',
      'https://login.github.com/x',
      'https://claude.ai',
      'https://chatgpt.com',
      'https://platform.openai.com',
      'https://console.anthropic.com',
      'https://dash.cloudflare.com',
      'https://vercel.com/login',
    ].map((site) => [
      { name: 'SOME_LOGIN', kind: 'login', site, id: USER, password: PASSWORD },
      'SECRET_SITE_RESERVED',
    ]),
    [
      {
        name: 'SOME_LOGIN',
        kind: 'login',
        site: 'http://example.com',
        id: USER,
        password: PASSWORD,
      },
      'SECRET_SITE_INVALID',
    ],
    [{ name: 'SOME_LOGIN', kind: 'login', id: USER, password: PASSWORD }, 'SECRET_SITE_INVALID'],
  ];
  for (const [input, code] of cases)
    await assert.rejects(store.save(input), { code }, `${input.name} ${input.site ?? ''}`);
  assert.equal(existsSync(join(directory, 'secrets.json')), false, 'nothing was written');
});

test('replace, remove, and a store that cannot be unlocked', async (t) => {
  const { directory, keychain, start, store } = await keychainStore(t);
  await fill(store);
  const replaced = await store.save({
    name: 'VWORLD_KEY',
    kind: 'key',
    value: 'another-fake-key-wxyz',
  });
  assert.equal(replaced.entries.find((entry) => entry.name === 'VWORLD_KEY').hint, 'wxyz');
  assert.equal(reader(directory, ['get', 'VWORLD_KEY']).out, 'another-fake-key-wxyz');
  await assert.rejects(store.remove('NOT_THERE'), { code: 'SECRET_NOT_FOUND' });

  // The keychain item is gone: listing says so, saving is refused, deleting still works.
  writeFileSync(keychain, '{}');
  await store.close();
  const fresh = await start();
  assert.equal((await fresh.list()).error, 'SECRET_STORE_LOCKED');
  await assert.rejects(fresh.save({ name: 'MY_KEY', kind: 'key', value: KEY }), {
    code: 'SECRET_STORE_LOCKED',
  });
  assert.equal(reader(directory, ['get', 'VWORLD_KEY']).code, 3);
  for (const name of ['VWORLD_KEY', 'MY_SHORT', 'NGII_LOGIN']) await fresh.remove(name);
  // Empty again: the next save makes a new key, under the same keychain account.
  const account = JSON.parse(fileText(directory)).key.account;
  await fresh.save({ name: 'MY_KEY', kind: 'key', value: KEY });
  assert.equal(JSON.parse(fileText(directory)).key.account, account);
  assert.equal(reader(directory, ['get', 'MY_KEY']).out, KEY);
});

test('an entry saved before its name was refused is listed and can be deleted', async (t) => {
  const { directory, store } = await keychainStore(t);
  await store.save({
    name: 'SOME_LOGIN',
    kind: 'login',
    site: 'https://example.com',
    id: USER,
    password: PASSWORD,
  });
  const data = JSON.parse(fileText(directory));
  data.entries[0].name = 'VERCEL_LOGIN';
  writeFileSync(join(directory, 'secrets.json'), JSON.stringify(data));
  assert.ok((await store.list()).entries.some((entry) => entry.name === 'VERCEL_LOGIN'));
  const left = await store.remove('VERCEL_LOGIN');
  assert.ok(!left.entries.some((entry) => entry.name === 'VERCEL_LOGIN'));
  await assert.rejects(store.remove('not a name'), { code: 'SECRET_NAME_INVALID' });
});

test('a file this version does not write is never overwritten', async (t) => {
  const { directory, store } = await keychainStore(t);
  writeFileSync(join(directory, 'secrets.json'), '{ not json');
  assert.equal((await store.list()).error, 'SECRET_STORE_UNREADABLE');
  await assert.rejects(store.save({ name: 'MY_KEY', kind: 'key', value: KEY }), {
    code: 'SECRET_STORE_UNREADABLE',
  });
  assert.equal(fileText(directory), '{ not json');
  assert.equal(reader(directory, ['get', 'MY_KEY']).code, 3);
  // Values without a key would be lost under a new one.
  writeFileSync(
    join(directory, 'secrets.json'),
    JSON.stringify({
      version: 1,
      entries: [{ name: 'MY_KEY', kind: 'key', fields: { value: 'x' } }],
    }),
  );
  assert.equal((await store.list()).error, 'SECRET_STORE_UNREADABLE');
});

// In the Rust engine: a test of its own in src/engine/src/keys/store.rs.
const onlyNode = { skip: engine !== 'node' && 'asks the module of the engine in src/server' };
test('another platform has no store', onlyNode, async () => {
  const { SecretStore } = await import('../src/core/secret-store.ts');
  const directory = await scratch();
  const store = new SecretStore({ directory, platform: 'linux' });
  const list = await store.list();
  assert.equal(list.supported, false);
  assert.equal(list.entries.length, KNOWN.length);
  await assert.rejects(store.save({ name: 'MY_KEY', kind: 'key', value: KEY }), {
    code: 'SECRET_STORE_UNAVAILABLE',
  });
  assert.equal(existsSync(join(directory, 'secrets.json')), false);
});

test(
  'Windows: the real DPAPI seals the key, and the shipped reader opens it',
  { skip: process.platform !== 'win32' && 'Windows only' },
  async (t) => {
    const directory = await scratch();
    const store = await openStore({ directory });
    t.after(() => store.close());
    await fill(store);
    const text = fileText(directory);
    assertNoValue(text, 'secrets.json');
    const data = JSON.parse(text);
    assert.equal(data.key.protection, 'dpapi-user');
    assert.match(data.key.sealed, /^[A-Za-z0-9+/]{100,}={0,2}$/);
    assert.deepEqual(reader(directory, ['get', 'VWORLD_KEY']), { code: 0, out: KEY, err: '' });
    assert.equal(reader(directory, ['get', 'NGII_LOGIN', 'password']).out, PASSWORD);
    // A store sealed for nobody (made-up bytes) cannot be opened.
    data.key.sealed = Buffer.alloc(200, 7).toString('base64');
    writeFileSync(join(directory, 'secrets.json'), JSON.stringify(data));
    assert.equal(reader(directory, ['get', 'VWORLD_KEY']).code, 3);
    assert.equal((await store.list()).error, 'SECRET_STORE_LOCKED');
  },
);

test('the routes take values and never answer one, and nothing is logged', async () => {
  const directory = await scratch();
  process.env.FAKE_KEYCHAIN_FILE = join(directory, 'fake-keychain.json');
  const app = await startEngine({
    directory,
    standIns: { programs: { security: FAKE_SECURITY } },
  });
  try {
    const origin = new URL(app.url).origin;
    const token = new URL(app.launchUrl).hash.slice(1);
    const session = await fetch(origin + '/api/v1/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ token }),
    });
    const cookie = session.headers.get('set-cookie').split(';')[0];
    const answers = [];
    const call = async (path, data) => {
      const response = await fetch(origin + '/api/v1' + path, {
        method: data ? 'POST' : 'GET',
        headers: data
          ? { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }
          : { Cookie: cookie },
        body: data ? JSON.stringify(data) : undefined,
      });
      const text = await response.text();
      answers.push(text);
      return { status: response.status, body: JSON.parse(text) };
    };
    assert.equal((await call('/secrets')).body.entries.length, KNOWN.length);
    assert.equal(
      (await call('/secrets', { name: 'VWORLD_KEY', kind: 'key', value: KEY })).status,
      200,
    );
    const login = await call('/secrets', {
      name: 'NGII_LOGIN',
      kind: 'login',
      id: USER,
      password: PASSWORD,
    });
    assert.equal(login.status, 200);
    const refused = await call('/secrets', { name: 'GH_TOKEN', kind: 'key', value: KEY });
    assert.deepEqual([refused.status, refused.body.code], [409, 'SECRET_NAME_RESERVED']);
    const extra = await call('/secrets', { name: 'MY_KEY', kind: 'key', value: KEY, other: 1 });
    assert.equal(extra.status, 400);
    const listed = await call('/secrets');
    assert.equal(listed.body.entries.find((entry) => entry.name === 'VWORLD_KEY').hint, 'abcd');
    assert.equal((await call('/secrets/remove', { name: 'NGII_LOGIN' })).status, 200);
    assert.equal(reader(directory, ['get', 'VWORLD_KEY']).out, KEY);
    for (const text of answers) assertNoValue(text, 'an answer');
  } finally {
    await app.close();
  }
  assertNoValue(app.log(), 'the console');
  const logs = join(directory, 'logs');
  if (existsSync(logs))
    for (const name of readdirSync(logs))
      assertNoValue(readFileSync(join(logs, name), 'utf8'), name);
});

test('the page: drafts, what 저장 needs, and the row state', () => {
  const list = parseSecrets({
    supported: true,
    entries: [
      {
        name: 'VWORLD_KEY',
        kind: 'key',
        known: true,
        title: '브이월드 인증키',
        description: '받는 곳',
        url: 'https://www.vworld.kr',
        stored: true,
        hint: 'abcd',
      },
      {
        name: 'DATA_GO_KR_KEY',
        kind: 'key',
        known: true,
        title: '공공데이터포털 인증키',
        description: '',
        stored: false,
      },
      {
        name: 'MY_NOTE',
        kind: 'key',
        known: false,
        title: '메모',
        description: '메모',
        stored: true,
      },
      {
        name: 'MY_BARE',
        kind: 'key',
        known: false,
        title: 'MY_BARE',
        description: '',
        stored: true,
      },
    ],
  });
  assert.equal(list.entries[0].url, 'https://www.vworld.kr');
  assert.throws(() =>
    parseSecrets({ supported: true, entries: [{ ...list.entries[1], title: 1 }] }),
  );
  // Line 2 repeats nothing of line 1.
  assert.deepEqual(rowLines(list.entries[0]), {
    title: '브이월드 인증키',
    code: 'VWORLD_KEY',
    description: '받는 곳',
  });
  assert.deepEqual(rowLines(list.entries[2]), { title: '메모', code: 'MY_NOTE', description: '' });
  assert.deepEqual(rowLines(list.entries[3]), { title: 'MY_BARE', code: '', description: '' });
  // The row shows only its title; the rest is its tooltip (#206).
  assert.equal(rowTooltip(list.entries[0]), '브이월드 인증키\nVWORLD_KEY\n받는 곳');
  assert.equal(rowTooltip(list.entries[2]), '메모\nMY_NOTE');
  assert.equal(rowTooltip(list.entries[3]), 'MY_BARE');
  assert.equal(
    rowTooltip({ ...list.entries[3], kind: 'login', site: 'https://example.org' }),
    'MY_BARE\nhttps://example.org',
  );
  assert.equal(stateText(list.entries[0]), '저장됨 ····abcd');
  assert.equal(stateText(list.entries[1]), '비어 있음');
  assert.equal(stateText({ ...list.entries[0], hint: undefined }), '저장됨');

  const taken = list.entries.map((entry) => entry.name);
  assert.equal(nameProblem('', taken), '');
  assert.match(nameProblem('my_key', taken), /대문자/);
  assert.match(nameProblem('GITHUB_TOKEN', taken), /넣지 않습니다/);
  // The page and the engine refuse a reserved name with the same words.
  assert.equal(nameProblem('VERCEL_TOKEN', taken), errors.SECRET_NAME_RESERVED);
  assert.match(nameProblem('VWORLD_KEY', taken), /이미/);

  const key = { ...emptyDraft(), value: KEY };
  assert.equal(canSave('key', emptyDraft(), false, taken), false);
  assert.equal(canSave('key', key, false, taken), true);
  assert.equal(canSave('key', key, true, taken), false, 'a new entry needs a name');
  assert.equal(canSave('key', { ...key, name: 'MY_KEY' }, true, taken), true);
  const login = { ...emptyDraft('https://map.ngii.go.kr'), id: USER, password: PASSWORD };
  assert.equal(canSave('login', login, false, taken), true, 'no mark to tick (#151)');
  assert.equal(canSave('login', { ...login, password: '' }, false, taken), false);

  assert.deepEqual(saveRequest('key', key, list.entries[0]), {
    name: 'VWORLD_KEY',
    kind: 'key',
    value: KEY,
  });
  assert.deepEqual(saveRequest('login', { ...login, name: 'MY_LOGIN', description: ' 메모 ' }), {
    name: 'MY_LOGIN',
    kind: 'login',
    description: '메모',
    site: 'https://map.ngii.go.kr',
    id: USER,
    password: PASSWORD,
  });
});
