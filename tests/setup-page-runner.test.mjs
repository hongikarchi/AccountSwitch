// The page's rules and the runner's, together: whatever the page offers must do something when the
// runner gets the request the page would send. Everything runs on the pretend PC of the install tests.
import assert from 'node:assert/strict';
import { catalog, PINS } from '../src/core/setup/manifest.ts';
import { actionFor, runRequest } from '../src/ui/setup/setup-logic.ts';
import { confirmationsFor } from '../src/ui/setup/setup-sentences.ts';
import { itemOf, ok, PROGRAMS, withRunner } from './helpers/setup-install-helpers.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const BLENDER_FOLDER = `${PROGRAMS}\\Blender Foundation`;
const other = (id) => ({ id, status: 'version-mismatch', pinnedVersion: 'x', foundVersion: '1.0' });
const report = (...results) => ({ results });
const cleanupIds = ['shared-mcp', 'retired-mcp'];

test('auto mode offers no install over another version, except from the clean-up row', () => {
  for (const item of catalog.items) {
    const { kind } = actionFor(item, other(item.id), 'auto');
    assert.equal(kind, cleanupIds.includes(item.id) ? 'clean-up' : 'none', item.id);
  }
});

test('정리, as the page offers it, is a replace the runner accepts', () =>
  withRunner({}, async ({ runner }) => {
    for (const id of cleanupIds) {
      const asked = confirmationsFor(catalog, report(other(id)), [id], 'auto');
      const request = runRequest([id], 'auto', asked);
      assert.deepEqual(request.replace, [id]);
      await runner.start(request);
      await runner.settled();
    }
  }));

test('Blender over one elsewhere: the 점검만 button, once agreed to, really installs', () =>
  withRunner(
    {
      present: ['D:\\Blender\\blender.exe'],
      blenderInstalls: [{ name: 'Blender', version: '5.1.0', location: 'D:\\Blender\\' }],
      folders: { [BLENDER_FOLDER]: ['Blender 5.3'] },
      on: (request, name, pc) => {
        if (name !== 'winget') return undefined;
        pc.add(`${BLENDER_FOLDER}\\Blender 5.3\\blender.exe`);
        pc.versions.blender = `Blender ${PINS.blender}`;
        return ok();
      },
    },
    async ({ runner, pc }) => {
      const asked = confirmationsFor(catalog, report(other('blender')), ['blender'], 'check');
      assert.equal(asked.length, 1);
      await runner.start(runRequest(['blender'], 'check', asked));
      await runner.settled();
      assert.equal(itemOf(runner.progress(), 'blender').status, 'done');
      assert.deepEqual(pc.named('winget')[0].args.slice(-2), ['--version', PINS.blender]);
    },
  ));
