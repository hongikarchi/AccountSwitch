// SPEC 3.3, latest by default (#25): the newest installers with their publisher's hash, Node 22 or
// newer left alone.
import assert from 'node:assert/strict';
import {
  exit,
  itemOf,
  latestAnswer,
  PRETEND_INSTALLER,
  until,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { catalog } from './helpers/setup-facts.mjs';

const { test } = engineTests();

const reason = async (promise) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error.reason;
  }
};

// --- Finding the newest installer

test('a lookup that answers nonsense ends the item before anything is downloaded or run', () =>
  withRunner(
    {
      on: (request, name) => (name === 'winget' ? exit(1) : undefined),
      fetch: async () => new Response('<html>not the index</html>'),
    },
    async ({ runner, pc }) => {
      await runner.start({ items: ['node'], mode: 'auto' });
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'node').reason, 'LATEST_UNKNOWN');
      assert.equal(pc.named('msiexec').length, 0);
      assert.ok(![...pc.files.store.keys()].some((path) => path.endsWith('.msi')));
    },
  ));

test('the newest installer still has to match the hash it was announced with', () =>
  withRunner(
    {
      on: (request, name) => (name === 'winget' ? exit(1) : undefined),
      fetch: async (url) => new Response(latestAnswer(url) ?? `not ${PRETEND_INSTALLER}`),
    },
    async ({ runner, pc }) => {
      await runner.start({ items: ['gh'], mode: 'auto' });
      await until(() => runner.progress().phase === 'waiting');
      assert.equal(itemOf(runner.progress(), 'gh').reason, 'HASH_MISMATCH');
      assert.equal(pc.named('msiexec').length, 0);
    },
  ));

// --- Versions

test('the Node item says latest, and leaves any 22 or newer alone', () => {
  const node = catalog.items.find((item) => item.id === 'node');
  assert.equal(node.pinnedVersion, 'latest');
  assert.equal(node.check.acceptVersion, '>=22');
});
