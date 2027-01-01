import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { testsFor } from '../scripts/changed-tests.mjs';

// Which tests a pull request runs (docs/PLAN.md section 1). Too many cost minutes; one too few lets
// a fault through until the release.

const all = readdirSync('tests').filter((name) => name.endsWith('.test.mjs')).length;
const chosen = (...files) =>
  testsFor(files).tests.map((file) => /^tests\/(.+)\.test\.mjs$/.exec(file)[1]);
const holds = (list, ...names) =>
  assert.deepEqual(
    names.filter((name) => !list.includes(name)),
    [],
  );

test('what every test stands on, and what nobody knows, runs all of them', () => {
  for (const file of ['package-lock.json', 'tests/helpers/engine/start-engine.mjs', 'new/thing.x'])
    assert.equal(chosen(file).length, all, file);
});

test('a change of the accounts runs every test of them', () => {
  const accounts = [
    'account-command account-login account-profiles account-usage accounts-engines auto-switch',
    'default-login low-usage-file quit-during-refresh sign-in-again signed-out switch-interrupted',
    'token-refresh recorded engine-start folder-access server server-routes',
  ].flatMap((line) => line.split(' '));
  holds(chosen('src/engine/src/accounts/switching.rs'), ...accounts);
});

test('a file that several parts use runs the tests of each', () => {
  for (const file of ['src/engine/src/json.rs', 'src/engine/src/running.rs'])
    holds(chosen(file), 'account-login', 'github-login', 'secret-store', 'launcher');
});

test('one part leaves the others alone', () => {
  const tests = chosen('src/engine/src/keys/seal.rs');
  holds(tests, 'secret-store', 'secret-store-engines', 'server');
  assert.ok(!tests.includes('account-login') && !tests.includes('launcher'));
});

test('a fact of the setup runs what uses it', () => {
  const pins = chosen('setup-manifest/pins.jsonc');
  holds(pins, 'setup-manifest', 'setup-runner', 'setup-engine');
  assert.ok(!pins.includes('account-login'));
  // Read by the tests themselves.
  holds(chosen('setup-manifest/switches.jsonc'), 'ai-settings', 'hook-switch');
  holds(chosen('setup-manifest/scripts/snapshot.ps1'), 'setup-runner', 'launcher');
  assert.deepEqual(chosen('setup-manifest/README.md'), []);
});

test('a record runs the test that compares with it', () => {
  assert.deepEqual(chosen('tests/recorded/setup-engine.snapshot'), ['setup-engine']);
});

test('a skill runs its own tests and those of the content; a document runs none', () => {
  const tests = chosen('setup-content/claude/skills/law-db/scripts/law.mjs');
  holds(tests, 'law-db', 'ai-settings', 'skill-copies');
  assert.ok(!tests.includes('code-manager') && !tests.includes('account-login'));
  assert.deepEqual(chosen('docs/PLAN.md', 'README.md'), []);
});
