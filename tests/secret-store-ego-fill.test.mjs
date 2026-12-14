// SPEC 8.4, ADR-031: secret-store's ego-fill.mjs hands a stored site login to ego lite on standard
// input, refuses a host of another organization, and never prints a value. Every value here is
// made up for the test, and `ego-browser` is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SecretStore } from '../src/core/secret-store.ts';
import { hostAllowed } from '../setup-content/claude/skills/secret-store/scripts/ego-fill.mjs';

const FILL = fileURLToPath(
  new URL('../setup-content/claude/skills/secret-store/scripts/ego-fill.mjs', import.meta.url),
);
const FAKE_EGO = fileURLToPath(new URL('./fake-ego.mjs', import.meta.url));
const FAKE_SECURITY = fileURLToPath(new URL('./fake-security.mjs', import.meta.url));
const USER = 'example-user-ego';
const PASSWORD = 'not-real "pass" \\ $HOME 가나다';

async function storeWithLogin() {
  const directory = await mkdtemp(join(tmpdir(), 'accountswitch-ego-fill-'));
  process.env.FAKE_KEYCHAIN_FILE = join(directory, 'fake-keychain.json');
  const store = new SecretStore({ directory, platform: 'darwin', security: FAKE_SECURITY });
  await store.save({
    name: 'NGII_LOGIN',
    kind: 'login',
    site: 'https://map.ngii.go.kr',
    id: USER,
    password: PASSWORD,
  });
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
  'await egoFillCheck(page);',
  'await page.fill("input[name=mem_id]", __ID__);',
  'await page.fill("input[name=mem_pw]", __PASSWORD__);',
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
  assert.match(run.out, /placeholders-left:false/);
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

test('a script without the placeholders or the page check is a usage mistake', async () => {
  const directory = await storeWithLogin();
  for (const text of [
    GOOD.replace('__ID__', '"x"'),
    GOOD.replace('__PASSWORD__', '"x"'),
    GOOD.replace('await egoFillCheck(page);', ''),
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
