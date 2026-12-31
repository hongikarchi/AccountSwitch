// The 키 store (#440): the engine answers and writes what was recorded, and goes on with the file of an
// earlier version or of the other engine. Every value here is made up.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compareRecorded } from './helpers/engine/recorded.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';
import { FAKE_SECURITY, openStore, writeStore } from './helpers/key-store.mjs';

const { test } = engineTests();
const READER = fileURLToPath(
  new URL('../setup-content/claude/skills/secret-store/scripts/secret.mjs', import.meta.url),
);

/** A text without what differs each time: times, sealed values, keys and their accounts. */
const alike = (text) =>
  text
    .replace(/"updatedAt":( ?)"20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/g, '"updatedAt":$1"a time"')
    .replace(
      /"(value|id|password)":( ?)"([A-Za-z0-9+/]+={0,2})"/g,
      (_, field, space, sealed) =>
        `"${field}":${space}"${Buffer.from(sealed, 'base64').length} bytes"`,
    )
    .replace(/\b[0-9a-f]{64}\b/g, 'a key')
    .replace(/\b[0-9a-f]{32}\b/g, 'an account');

/**
 * The engine on the fake keychain, which works on any system. `requests` are bodies for the
 * address that saves, `{ remove }` for the one that removes, or a function that changes the folder in
 * between, after which the list is asked for. What is refused must leave the file as it was.
 */
const compareStores = (t, requests, before = () => {}) =>
  compareRecorded(t, {
    prepare: ({ directory, home }) => {
      before({ directory, keychain: join(home, 'keychain.json'), home });
    },
    options: ({ home }) => ({
      env: { FAKE_KEYCHAIN_FILE: join(home, 'keychain.json') },
      standIns: { programs: { security: FAKE_SECURITY }, held: join(home, 'held') },
    }),
    work: async ({ ask, directory, home }) => {
      const file = () => {
        const path = join(directory, 'secrets.json');
        return statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path) : null;
      };
      const answers = [];
      let last = [];
      let lastFile;
      /** Of an entry that is as it was in the last answer only its name is kept. */
      const note = (asked, answer) => {
        const [status, { entries, ...said }] = JSON.parse(alike(JSON.stringify(answer)));
        const known = last;
        if (entries) last = entries.map((entry) => JSON.stringify(entry));
        const changed = entries?.map((entry, at) =>
          known.includes(last[at]) ? entry.name : entry,
        );
        const text = alike(String(file()));
        answers.push([asked, status, said, changed, text === lastFile ? 'as before' : text]);
        lastFile = text;
      };
      for (const request of requests) {
        if (typeof request === 'function') {
          request({ directory, keychain: join(home, 'keychain.json'), home });
          note('list', await ask('GET', '/api/v1/secrets'));
          continue;
        }
        const there = file();
        const answer = await (request?.remove === undefined
          ? ask('POST', '/api/v1/secrets', request)
          : ask('POST', '/api/v1/secrets/remove', request.remove));
        note(JSON.stringify(request)?.slice(0, 200), answer);
        if (answer[0] !== 200) assert.deepEqual(file(), there, 'refused, and still written');
      }
      note('list', await ask('GET', '/api/v1/secrets'));
      return answers;
    },
    alike,
  });

const key = (name, value, more = {}) => ({ name, kind: 'key', value, ...more });
const login = (name, site, more = {}) => ({
  name,
  kind: 'login',
  ...(site === undefined ? {} : { site }),
  id: 'example-user',
  password: ' made "up" \\ $HOME 가나다 ',
  ...more,
});
const remove = (name) => ({ remove: { name } });

test('keys and logins are saved, replaced and removed', (t) =>
  compareStores(t, [
    key('VWORLD_KEY', '  invented-key-0000-abcd\t'),
    key('VWORLD_DOMAIN', 'localhost', { description: '이 설명은 저장되지 않습니다' }),
    key('MY_ELEVEN', '12345678901'),
    key('MY_TWELVE', '123456789012', { description: ' 열두 글자 ' }),
    key('MY_KOREAN', '가나다라마바사아자차카타'),
    key('MY_LONG', '긴'.repeat(4096), { description: '' }),
    key('A_FIRST', '이름 순서를 봅니다', { site: 'https://ignored.example' }),
    key('CLOUDFLARE_API_TOKEN_TEAM', 'invented-token-0000', { description: '무시됩니다' }),
    login('NGII_LOGIN'),
    login('NGII_LOGIN', 'https://map.example.org/login?to=%EA%B0%80'),
    login('MY_LOGIN', 'https://example.org/', { description: '어떤 사이트' }),
    key('MY_TWELVE', 'replaced-0000-wxyz'),
    remove('MY_KOREAN'),
    remove('MY_KOREAN'),
    remove('NGII_LOGIN'),
  ]));

test('what is refused writes nothing', (t) => {
  const long = (length) => 'X'.repeat(length);
  return compareStores(t, [
    // What the page never sends.
    {},
    [],
    null,
    'text',
    { name: 'MY_KEY' },
    { name: 'MY_KEY', kind: 'other', value: 'x' },
    { name: 1, kind: 'key', value: 'x' },
    key('MY_KEY', null),
    key('MY_KEY', 'x', { other: 1 }),
    key('MY_KEY', 'x', { description: null }),
    key(long(65), 'x'),
    key('MY_KEY', long(4097)),
    key('MY_KEY', 'x', { description: '긴'.repeat(201) }),
    login('MY_LOGIN', 'https://example.org/' + long(2048)),
    { remove: {} },
    { remove: { name: 'MY_KEY', other: 1 } },
    remove(long(65)),
    remove(1),
    // Names.
    ...['', 'X', '1_KEY', '_KEY', 'my_key', 'MY-KEY', 'MY_KEY\n', '키_이름', 'É_KEY'].map((name) =>
      key(name, 'x'),
    ),
    ...['ANTHROPIC_X', 'CLAUDE_X', 'OPENAI_X', 'CODEX_X', 'GITHUB_X', 'GH_X', 'CLOUDFLARE_X'].map(
      (name) => key(name, 'x'),
    ),
    ...['CF_X', 'VERCEL_X', 'ACCOUNTSWITCH_X', 'CLOUDFLARE_API_TOKEN_', 'CLOUDFLARE_API_TOKEN'].map(
      (name) => key(name, 'x'),
    ),
    key('CLOUDFLARE_API_TOKEN__X', 'x'),
    remove('my_key'),
    remove('MY_KEY'),
    remove('GH_TOKEN'),
    // The kind of a known one, and which fault is said first.
    login('VWORLD_KEY', 'https://example.org'),
    login('CLOUDFLARE_API_TOKEN_TEAM', 'https://example.org'),
    key('NGII_LOGIN', 'x'),
    key('gh_x', ''),
    key('MY_KEY', '', { description: 'two\nlines' }),
    login('MY_LOGIN', 'http://example.org', { id: '' }),
    // Values.
    { name: 'MY_KEY', kind: 'key' },
    { name: 'MY_LOGIN', kind: 'login', site: 'https://example.org' },
    ...['', ' \t\u00a0\u3000\ufeff', 'two\nlines', 'two\rlines', '😀'.repeat(2049)].map((value) =>
      key('MY_KEY', value),
    ),
    key('MY_KEY', 'x', { description: 'two\nlines' }),
    key('MY_KEY', 'x', { description: '😀'.repeat(101) }),
    login('MY_LOGIN', 'https://example.org', { id: ' ' }),
    login('MY_LOGIN', 'https://example.org', { password: '' }),
    login('MY_LOGIN', 'https://example.org', { password: 'two\nlines' }),
    login('MY_LOGIN'),
  ]);
});

test('which addresses of sites are taken, and how they are written', (t) =>
  compareStores(
    t,
    [
      'https://example.org',
      ' https://example.org/ ',
      'HTTPS://EXAMPLE.ORG:443/A/../b/?q=1#part',
      'https://example.org:8443//',
      'https:example.org',
      'https:\\\\example.org\\path',
      'https://exa\tmple.org/a b',
      'https://example.org/가나?다=라#마',
      'https://한글.example/',
      'https://faß.example',
      'https://ＥＸＡＭＰＬＥ.org',
      'https://example.org./',
      'https://127.1/',
      'https://0x7f.0.0.1/',
      'https://[::1]:8080/',
      'https://user@example.org',
      'https://user:pass@example.org',
      'https://:pass@example.org',
      'https://:@example.org',
      'https://@example.org',
      'https://',
      'https:///example.org',
      'https://exa mple.org',
      'https://example.org:99999',
      'https://%65xample.org',
      'https://example%2eorg',
      'https://a..b/',
      'https://1.2.3.4.5/',
      'https://999.1.1.1/',
      'http://example.org',
      'ftp://example.org',
      'file:///etc/hosts',
      'javascript:alert(1)',
      'example.org',
      '//example.org',
      '',
      ' ',
      // Kept for account logins.
      'https://github.com',
      'https://GitHub.com/login',
      'https://gist.github.com',
      'https://github。com',
      'https://ｇithub.com',
      'https://%67ithub.com',
      'https://claude.ai/',
      'https://www.claude.com',
      'https://console.anthropic.com',
      'https://chatgpt.com',
      'https://platform.openai.com',
      'https://dash.cloudflare.com',
      'https://vercel.com/login',
      // Not those.
      'https://notgithub.com',
      'https://github.com.example.org',
      'https://github.com./',
    ].map((site) => login('MY_LOGIN', site)),
  ));

test('a store that cannot be opened is left as it is', async (t) => {
  const good = [key('VWORLD_KEY', 'invented-key-0000-abcd'), key('MY_KEY', 'invented-0000-efgh')];
  const change =
    (edit) =>
    ({ directory, keychain }) => {
      writeStore(directory, keychain, good);
      const file = join(directory, 'secrets.json');
      const store = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify(edit(store) ?? store));
    };
  const text =
    (content) =>
    ({ directory }) =>
      writeFileSync(join(directory, 'secrets.json'), content);
  const asked = [key('MY_OTHER', 'invented-other-0000'), remove('MY_KEY')];
  await compareStores(
    t,
    [
      '',
      '{ not json',
      'null',
      '[]',
      '{}',
      '{"version":2,"entries":[]}',
      '{"version":"1","entries":[]}',
      '{"version":1,"entries":{}}',
      '{"version":1,"key":null,"entries":[]}',
      '{"version":1,"key":{"protection":"other","sealed":"x"},"entries":[]}',
      '\ufeff{"version":1,"entries":[]}',
      Buffer.from([0xff, 0xfe, 0x7b, 0x00]),
    ].flatMap((content) => [text(content), ...asked]),
  );
  await compareStores(
    t,
    [
      (store) => void delete store.key,
      (store) => void (store.entries[1].name = 'bad name'),
      (store) => void (store.entries[1].kind = 'other'),
      (store) => void delete store.entries[1].fields,
      (store) => void (store.entries[1].fields = { value: 1 }),
      (store) => void (store.entries[1].kind = 'login'),
      (store) => void (store.entries[1] = null),
    ].flatMap((edit) => [change(edit), ...asked]),
  );
  // It can be read, and its values cannot be opened: removing still works.
  const damage = (sealed) =>
    sealed.slice(0, 20) + (sealed[20] === 'A' ? 'B' : 'A') + sealed.slice(21);
  await compareStores(
    t,
    [
      (store) => void (store.key.account = '0'.repeat(32)),
      (store) => void (store.key.account = ''),
      (store) => void (store.key = { protection: 'dpapi-user', sealed: 'AAAA' }),
      (store) => void (store.entries[0].fields.value = damage(store.entries[0].fields.value)),
      (store) => void (store.entries[1].fields.value = damage(store.entries[1].fields.value)),
      (store) => void (store.entries[1].fields.value = 'AAAA'),
      (store) => void (store.entries[1].fields.value = store.entries[0].fields.value),
    ].flatMap((edit) => [change(edit), ...asked, remove('VWORLD_KEY')]),
  );
  // A folder has its name.
  await compareStores(t, asked, ({ directory }) => mkdirSync(join(directory, 'secrets.json')));
});

test('the engine goes on with what an older version or a hand has left in the file', (t) =>
  compareStores(
    t,
    [
      ({ directory }) => {
        const file = join(directory, 'secrets.json');
        const store = JSON.parse(readFileSync(file, 'utf8'));
        // As before #151 and #209, and with what no version wrote.
        store.entries[0].agentUse = false;
        delete store.entries[0].updatedAt;
        Object.assign(store.entries[1], { name: 'CLOUDFLARE_API_TOKEN', description: '예전 이름' });
        Object.assign(store.entries[2], {
          description: null,
          site: '',
          more: { 나중: [1.5, null] },
        });
        store.key.more = true;
        store.version = 1.0;
        writeFileSync(file, JSON.stringify({ more: 1, ...store }));
      },
      key('MY_KEY', 'invented-new-0000'),
      remove('CLOUDFLARE_API_TOKEN'),
      key('CLOUDFLARE_API_TOKEN', 'x'),
      login('NGII_LOGIN'),
    ],
    ({ directory, keychain }) =>
      writeStore(directory, keychain, [
        login('NGII_LOGIN', 'https://map.ngii.go.kr'),
        key('MY_TOKEN', 'invented-token-0000'),
        key('ZZ_LAST', 'invented-last-0000'),
      ]),
  ));

test('a store emptied gets a new key, and one that cannot be kept saves nothing', (t) =>
  compareStores(t, [
    key('MY_KEY', 'invented-key-0000'),
    remove('MY_KEY'),
    key('MY_KEY', 'invented-key-1111'),
    // The keychain is gone: what is sealed cannot be opened by the next start, and by this one can.
    ({ keychain }) => writeFileSync(keychain, '{}'),
    key('MY_OTHER', 'invented-key-2222'),
    remove('MY_KEY'),
    remove('MY_OTHER'),
    // The keychain takes nothing.
    ({ keychain }) => {
      rmSync(keychain);
      mkdirSync(keychain);
    },
    key('MY_KEY', 'invented-key-3333'),
    ({ keychain }) => rmSync(keychain, { recursive: true }),
    key('MY_KEY', 'invented-key-4444'),
  ]));

test('a write that fails halfway leaves the store as it was', (t) =>
  compareStores(t, [
    key('MY_KEY', 'invented-key-0000'),
    ({ directory, home }) =>
      writeFileSync(join(home, 'held'), realpathSync(join(directory, 'secrets.json'))),
    key('MY_KEY', 'invented-key-1111'),
    key('MY_OTHER', 'invented-key-2222'),
    remove('MY_KEY'),
    ({ home }) => rmSync(join(home, 'held')),
    key('MY_OTHER', 'invented-key-3333'),
  ]));

/** What the shipped reader prints of this store. */
async function read(directory, home, env, ...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [READER, 'get', ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ACCOUNTSWITCH_DATA: directory, ...env },
  });
  return stdout;
}

/**
 * `one` saves, `other` reads, changes and saves, and `one` goes on with that. `write({ directory,
 * home }, entries)` makes the first store instead of `one`.
 */
async function handOver(t, one, other, { prepare = () => {}, write, standIns, env = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-hand-over-')));
  const [directory, home] = [join(root, 'data'), join(root, 'home')];
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  for (const folder of [directory, home]) mkdirSync(folder);
  prepare(home);
  const seen = { ...env, FAKE_KEYCHAIN_FILE: join(home, 'keychain.json') };
  const withEngine = async (by, work) => {
    const store = await openStore({ directory, home, standIns, env: seen, by });
    try {
      return await work(store);
    } finally {
      await store.close();
    }
  };
  const values = {};
  const save = async (store, entry) => {
    values[entry.name] = entry;
    return store.save(entry);
  };
  /** Every value as it was typed, by the shipped reader. */
  const readAll = () =>
    Promise.all(
      Object.values(values).flatMap(({ name, kind, ...typed }) =>
        (kind === 'key' ? ['value'] : ['id', 'password']).map(async (field) => {
          const which = kind === 'key' ? [name] : [name, field];
          assert.equal(await read(directory, home, seen, ...which), typed[field], which.join(' '));
        }),
      ),
    );

  const entries = [
    key('VWORLD_KEY', '가나다 invented-0000-끝입니다'),
    key('MY_LONG', '긴'.repeat(4095) + '끝'),
    key('MY_SHORT', 'tiny', { description: '짧은 값' }),
    login('MY_SITE', 'https://example.org/로그인'),
    login('NGII_LOGIN', 'https://map.ngii.go.kr'),
  ];
  write?.({ directory, home }, entries);
  const first = await withEngine(one, async (store) => {
    for (const entry of entries)
      if (write) values[entry.name] = entry;
      else await save(store, entry);
    return store.list();
  });
  await readAll();
  const second = await withEngine(other, async (store) => {
    assert.deepEqual(await store.list(), first, 'the other engine sees the same');
    // At once: neither may lose what the other saves.
    await Promise.all([
      save(store, key('MY_NEW', 'invented-new-0000')),
      save(store, login('MY_SITE', 'https://example.org', { password: '바꾼 비밀번호' })),
    ]);
    delete values.MY_SHORT;
    return store.remove('MY_SHORT');
  });
  await readAll();
  await withEngine(one, async (store) => {
    assert.deepEqual(await store.list(), second, 'and the first what the other left');
    // Emptied by one and filled again by the other.
    for (const name of Object.keys(values)) {
      delete values[name];
      await store.remove(name);
    }
  });
  await withEngine(other, (store) => save(store, key('MY_NEW', 'invented-again-0000')));
  await readAll();
  await withEngine(one, async (store) => {
    assert.equal((await store.list()).error, undefined);
    await save(store, key('MY_KEY', 'invented-last-0000'));
  });
  await readAll();
  return directory;
}

const FAKE_KEYCHAIN = {
  standIns: { programs: { security: FAKE_SECURITY } },
  env: { ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY },
};
const ONLY_WINDOWS = process.platform !== 'win32' && 'the DPAPI of Windows';

test('a store of an earlier version is gone on with: a keychain on any system', (t) =>
  handOver(t, engine, engine, {
    ...FAKE_KEYCHAIN,
    write: ({ directory, home }, entries) =>
      writeStore(directory, join(home, 'keychain.json'), entries),
  }));

test('a store of an earlier version is gone on with: Windows', { skip: ONLY_WINDOWS }, (t) =>
  handOver(t, engine, engine, {
    write: ({ directory }, entries) => writeStore(directory, null, entries),
  }),
);

// Those with `node` go with that engine.
const WAYS = [
  ['node', 'rust'],
  ['rust', 'node'],
  ['rust', 'rust'],
];

for (const [one, other] of WAYS) {
  const needsRust = engine === 'node' && 'asks the Rust engine too';
  const onAny = { skip: needsRust };
  test(`written by ${one}, gone on with by ${other}: a keychain on any system`, onAny, (t) =>
    handOver(t, one, other, FAKE_KEYCHAIN),
  );

  const onWindows = { skip: needsRust || ONLY_WINDOWS };
  test(`written by ${one}, gone on with by ${other}: Windows`, onWindows, async (t) => {
    const directory = await handOver(t, one, other);
    const store = JSON.parse(readFileSync(join(directory, 'secrets.json'), 'utf8'));
    assert.equal(store.key.protection, 'dpapi-user');
  });

  const onMac = { skip: needsRust || (process.platform !== 'darwin' && 'the keychain of macOS') };
  test(`written by ${one}, gone on with by ${other}: macOS`, onMac, async (t) => {
    // The default keychain of the scratch home: `security` finds it by HOME, and never the user's own.
    // It is not called `login`, which macOS then does not unlock with its password.
    const directory = await handOver(t, one, other, {
      prepare(home) {
        assert.notEqual(home, homedir());
        for (const folder of ['Keychains', 'Preferences'])
          mkdirSync(join(home, 'Library', folder), { recursive: true });
        const keychain = join(home, 'Library', 'Keychains', 'scratch.keychain-db');
        const security = (...args) =>
          execFileSync('/usr/bin/security', args, {
            env: { PATH: '/usr/bin:/bin', HOME: home },
            encoding: 'utf8',
          });
        security('create-keychain', '-p', 'made-up', keychain);
        security('default-keychain', '-d', 'user', '-s', keychain);
        security('list-keychains', '-d', 'user', '-s', keychain);
        security('unlock-keychain', '-p', 'made-up', keychain);
        assert.ok(security('default-keychain', '-d', 'user').includes(home), 'the scratch one');
      },
    });
    const store = JSON.parse(readFileSync(join(directory, 'secrets.json'), 'utf8'));
    assert.equal(store.key.protection, 'macos-keychain');
  });
}
