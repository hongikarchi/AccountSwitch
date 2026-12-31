import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { testsFor } from '../scripts/changed-tests.mjs';

// Which tests a pull request runs (docs/PLAN.md section 1). Too many cost minutes; one too few lets
// a fault through until the release.

const all = readdirSync('tests').filter((name) => name.endsWith('.test.mjs')).length;
const chosen = (...files) => {
  const { node, rust } = testsFor(files);
  const names = (list) => list.map((file) => /^tests\/(.+)\.test\.mjs$/.exec(file)[1]);
  return { node: names(node), rust: names(rust) };
};
const holds = (list, ...names) =>
  assert.deepEqual(
    names.filter((name) => !list.includes(name)),
    [],
  );

test('what every test stands on, and what nobody knows, runs all of them', () => {
  for (const file of [
    'package-lock.json',
    'tests/helpers/engine/start-engine.mjs',
    'new/thing.x',
  ]) {
    const { node, rust } = chosen(file);
    assert.equal(node.length, all, file);
    holds(rust, 'account-login', 'secret-store', 'setup-engine', 'server');
  }
});

test('a change of the accounts runs every test of them, on both engines', () => {
  const accounts = [
    'account-command account-login account-profiles account-usage accounts-engines auto-switch',
    'default-login low-usage-file quit-during-refresh sign-in-again signed-out switch-interrupted',
    'token-refresh compare-engines recorded engine-start folder-access server server-routes',
  ].flatMap((line) => line.split(' '));
  holds(chosen('src/core/accounts/default-login.ts').node, ...accounts);
  holds(chosen('src/engine/src/accounts/switching.rs').rust, ...accounts);
  // The Rust engine goes on with what the Node engine wrote.
  holds(chosen('src/core/accounts/default-login.ts').rust, 'accounts-engines', 'folder-access');
  holds(chosen('src/core/accounts/keychain.ts').node, 'keychain');
});

test('a file that several parts use runs the tests of each', () => {
  for (const file of ['src/engine/src/json.rs', 'src/core/system/commands.ts'])
    holds(chosen(file).rust, 'account-login', 'github-login', 'secret-store', 'launcher');
});

test('one part leaves the others alone', () => {
  const { node, rust } = chosen('src/engine/src/keys/seal.rs');
  holds(rust, 'secret-store', 'secret-store-engines', 'server');
  assert.ok(!node.includes('account-login') && !node.includes('launcher'));
});

test('a fact of the setup runs what uses it, on both engines', () => {
  const pins = chosen('setup-manifest/pins.jsonc');
  holds(pins.node, 'setup-manifest', 'setup-runner', 'setup-engine');
  holds(pins.rust, 'setup-runner', 'setup-engine');
  assert.ok(!pins.node.includes('account-login'));
  // Read by the tests themselves.
  const switches = chosen('setup-manifest/switches.jsonc');
  holds(switches.node, 'ai-settings', 'hook-switch');
  holds(switches.rust, 'ai-settings', 'hook-switch');
  // The script of the snapshot finds programs for every part.
  holds(chosen('setup-manifest/scripts/snapshot.ps1').rust, 'setup-runner', 'launcher');
  assert.deepEqual(chosen('setup-manifest/README.md'), { node: [], rust: [] });
});

test('a record runs the test that compares with it, on both engines', () => {
  const record = chosen('tests/recorded/setup-engine.snapshot');
  assert.deepEqual(record, { node: ['setup-engine'], rust: ['setup-engine'] });
});

test('a skill runs its own tests and those of the content; a document runs none', () => {
  const { node, rust } = chosen('setup-content/claude/skills/law-db/scripts/law.mjs');
  holds(node, 'law-db', 'ai-settings', 'skill-copies');
  assert.ok(!node.includes('code-manager') && !rust.length);
  assert.deepEqual(chosen('docs/PLAN.md', 'README.md'), { node: [], rust: [] });
});
