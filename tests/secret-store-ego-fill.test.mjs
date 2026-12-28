// SPEC 8.4, ADR-031: secret-store's ego-fill.mjs hands a stored site login to ego lite on standard
// input, refuses a host of another organization, and never prints a value. Every value here is
// made up for the test, and `ego-browser` is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_SECURITY, writeStore } from './helpers/key-store.mjs';
import {
  fillCode,
  hostAllowed,
} from '../setup-content/claude/skills/secret-store/scripts/ego-fill.mjs';

const FILL = fileURLToPath(
  new URL('../setup-content/claude/skills/secret-store/scripts/ego-fill.mjs', import.meta.url),
);
const FAKE_EGO = fileURLToPath(new URL('./helpers/fake-ego.mjs', import.meta.url));
const USER = 'example-user-ego';
const PASSWORD = 'not-real "pass" \\ $HOME 가나다';

const scratches = [];
// A program a test started can hold a file a moment longer on Windows.
test.after(() =>
  scratches.forEach((folder) =>
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  ),
);

async function storeWithLogin() {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-ego-fill-'));
  scratches.push(directory);
  process.env.FAKE_KEYCHAIN_FILE = join(directory, 'fake-keychain.json');
  const login = { name: 'NGII_LOGIN', kind: 'login', site: 'https://map.ngii.go.kr' };
  writeStore(directory, process.env.FAKE_KEYCHAIN_FILE, [
    { ...login, id: USER, password: PASSWORD },
  ]);
  return directory;
}

function writeScript(directory, text) {
  const file = join(directory, 'sign-in.js');
  writeFileSync(file, text);
  return file;
}

const GOOD = [
  'const task = await useTaskSpace("t");',
  'const page = task.page("p2");',
  'await egoFill(page, { id: "input[name=mem_id]", password: "input[name=mem_pw]", press: "#go" });',
].join('\n');

function fill(directory, args) {
  const result = spawnSync(
    process.execPath,
    [FILL, ...args, '--ego', process.execPath, '--ego-arg', FAKE_EGO],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        ACCOUNTSWITCH_DATA: directory,
        ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
        FAKE_EGO_EXPECT: JSON.stringify({ id: USER, password: PASSWORD }),
      },
    },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function assertNoValue(text, label) {
  for (const value of [USER, PASSWORD, 'not-real'])
    assert.ok(!text.includes(value), `${label} holds a value`);
}

test('the sign-in host must be the stored site or under its registrable domain', () => {
  assert.equal(hostAllowed('map.ngii.go.kr', 'map.ngii.go.kr'), true);
  assert.equal(hostAllowed('www.ngii.go.kr', 'map.ngii.go.kr'), true);
  assert.equal(hostAllowed('ngii.go.kr', 'map.ngii.go.kr'), true);
  assert.equal(hostAllowed('a.example.com', 'example.com'), true);
  assert.equal(hostAllowed('login.example.com', 'www.example.com'), true);
  // Never another organization under the same public suffix, or any other site.
  assert.equal(hostAllowed('other.go.kr', 'map.ngii.go.kr'), false);
  assert.equal(hostAllowed('go.kr', 'ngii.go.kr'), false);
  assert.equal(hostAllowed('other.co.uk', 'www.co.uk'), false);
  assert.equal(hostAllowed('example.org', 'www.example.com'), false);
  assert.equal(hostAllowed('ngii.go.kr.example.com', 'map.ngii.go.kr'), false);
  assert.equal(hostAllowed('www.school.hs.kr', 'map.school.hs.kr'), true);
  assert.equal(hostAllowed('other.hs.kr', 'school.hs.kr'), false);
});

test('under a shared address only the stored host and hosts under it', () => {
  for (const shared of [
    'synology.me',
    'myqnapcloud.com',
    'iptime.org',
    'ipdisk.co.kr',
    'ddns.net',
    'cafe24.com',
    'imweb.me',
    'tistory.com',
    'github.io',
    'up.railway.app',
    'koreacentral-01.azurewebsites.net',
    'koreacentral.cloudapp.azure.com',
    's3.ap-northeast-2.amazonaws.com',
  ]) {
    const site = `office.${shared}`;
    assert.equal(hostAllowed(site, site), true, site);
    assert.equal(hostAllowed(`nas.${site}`, site), true, site);
    assert.equal(hostAllowed(`other.${shared}`, site), false, site);
    assert.equal(hostAllowed(shared, site), false, site);
    // A stored host deeper under it, and one with a port.
    assert.equal(hostAllowed(`www.${site}`, `nas.${site}`), false, site);
    assert.equal(hostAllowed(`other.${shared}`, `nas.${site}`), false, site);
    assert.equal(hostAllowed(`other.${shared}:5001`, `${site}:5001`), false, site);
  }
  // The shared address itself, and a site that has one under its own domain.
  assert.equal(hostAllowed('tistory.com', 'tistory.com'), true);
  assert.equal(hostAllowed('other.tistory.com', 'tistory.com'), false);
  assert.equal(hostAllowed('login.azure.com', 'portal.azure.com'), true);
  assert.equal(hostAllowed('other.westus.cloudapp.azure.com', 'portal.azure.com'), false);
});

test('the values reach ego on standard input, and every printed line is masked', async () => {
  const directory = await storeWithLogin();
  const run = fill(directory, [
    'NGII_LOGIN',
    '--host',
    'www.ngii.go.kr',
    writeScript(directory, GOOD),
  ]);
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /args:nodejs\n/);
  assert.match(run.out, /has-id:true/);
  assert.match(run.out, /has-password:true/);
  assert.match(run.out, /check-host:www\.ngii\.go\.kr/);
  assert.match(run.out, /\*\*\*/);
  assert.match(run.out, /<id>/);
  assertNoValue(run.out, 'stdout');
  assertNoValue(run.err, 'stderr');
});

test('a host of another site is refused before anything is read or run', async () => {
  const directory = await storeWithLogin();
  const run = fill(directory, [
    'NGII_LOGIN',
    '--host',
    'example.com',
    writeScript(directory, GOOD),
  ]);
  assert.equal(run.code, 1);
  assert.match(run.err, /refused/);
  assert.doesNotMatch(run.out, /has-id/);
  assertNoValue(run.out + run.err, 'output');
});

test('a script that fills the form around egoFill is a usage mistake', async () => {
  const directory = await storeWithLogin();
  for (const text of [
    GOOD.replace('egoFill(', 'other('),
    `${GOOD}\nawait page.fill("input[name=mem_id]", __ID__);`,
    `await egoFillCheck(page);\n${GOOD}`,
  ]) {
    const run = fill(directory, [
      'NGII_LOGIN',
      '--host',
      'www.ngii.go.kr',
      writeScript(directory, text),
    ]);
    assert.equal(run.code, 2, text);
    assert.doesNotMatch(run.out, /has-id/);
  }
  const missing = fill(directory, ['NGII_LOGIN', writeScript(directory, GOOD)]);
  assert.equal(missing.code, 2);
});

test('a login that is not stored ends with the reader’s message and no value', async () => {
  const directory = await storeWithLogin();
  const run = fill(directory, [
    'OTHER_LOGIN',
    '--host',
    'www.ngii.go.kr',
    writeScript(directory, GOOD),
  ]);
  assert.equal(run.code, 1);
  assert.doesNotMatch(run.out, /has-id/);
  assertNoValue(run.out + run.err, 'output');
});

// A page with two fields and a button. `meddle(field, round)` is what the site does to a field after
// it was filled: the value it holds from then on.
async function signIn({
  meddle = (_f, _r, v) => v,
  form,
  url = 'https://www.ngii.go.kr/login',
  later = url,
} = {}) {
  const fields = { '#id': '', '#pw': '' };
  const said = [];
  const did = { fills: 0, presses: 0 };
  const page = {
    url: async () => (did.fills ? later : url),
    waitForLoadState: async () => {
      throw new Error('never at rest');
    },
    fill: async (selector, value) => {
      did.fills += 1;
      if (selector in fields) fields[selector] = value;
    },
    waitForTimeout: async () => {
      const round = Math.ceil(did.fills / 2);
      for (const f of Object.keys(fields)) fields[f] = meddle(f, round, fields[f]);
    },
    evaluate: async (fn, arg) => {
      const document = {
        querySelector: (s) => (s in fields ? { value: fields[s] } : null),
      };
      return new Function('document', 'arg', `return (${fn})(arg)`)(document, arg);
    },
    click: async () => {
      did.presses += 1;
      return { dialog: null };
    },
  };
  const code = fillCode('www.ngii.go.kr', USER, PASSWORD, 0);
  const make = new Function('console', `${code}\nreturn egoFill;`);
  let error = '';
  try {
    await make({ log: (line) => said.push(line) })(
      page,
      form ?? { id: '#id', password: '#pw', press: '#go' },
    );
  } catch (e) {
    error = e.message;
  }
  assertNoValue(said.join('\n') + error, 'what egoFill says');
  return { ...did, fields, error, said: said.join('\n') };
}

test('egoFill presses once when both fields keep the stored values', async () => {
  const run = await signIn();
  assert.equal(run.error, '');
  assert.deepEqual([run.fills, run.presses], [2, 1]);
  assert.deepEqual(run.fields, { '#id': USER, '#pw': PASSWORD });
});

test('a field the site changes once is filled again, then pressed', async () => {
  const run = await signIn({ meddle: (f, round, v) => (f === '#id' && round === 1 ? 'other' : v) });
  assert.equal(run.error, '');
  assert.deepEqual([run.fills, run.presses], [4, 1]);
  assert.match(run.said, /the id field changed/);
});

test('a field that keeps changing is never sent, and the reason names it', async () => {
  for (const [field, name] of [
    ['#id', /the id field did not keep/],
    ['#pw', /the password field did not keep/],
  ]) {
    const run = await signIn({ meddle: (f, _r, v) => (f === field ? 'other' : v) });
    assert.deepEqual([run.fills, run.presses], [4, 0]);
    assert.match(run.error, name);
    assert.match(run.error, /nothing was pressed/);
  }
});

test('egoFill refuses another host, a page without https, a field that is not there, and a form without fields', async () => {
  const elsewhere = await signIn({ url: 'https://example.com/login' });
  assert.match(elsewhere.error, /the page is on example\.com/);
  assert.deepEqual([elsewhere.fills, elsewhere.presses], [0, 0]);
  const plain = 'http://www.ngii.go.kr/login';
  const before = await signIn({ url: plain });
  assert.match(before.error, /the page is not https/);
  assert.deepEqual([before.fills, before.presses], [0, 0]);
  const after = await signIn({ later: plain });
  assert.match(after.error, /the page is not https/);
  assert.deepEqual([after.fills, after.presses], [2, 0]);
  const missing = await signIn({ form: { id: '#nothing', password: '#pw', press: '#go' } });
  assert.equal(missing.presses, 0);
  assert.match(missing.error, /the id field was not found/);
  assert.match((await signIn({ form: { press: '#go' } })).error, /give the CSS selector/);
});

test('one field at a time, without a button, only fills', async () => {
  const run = await signIn({ form: { id: '#id' } });
  assert.deepEqual([run.fills, run.presses, run.error], [1, 0, '']);
});
