// How many accounts are signed out before and after the update to the Rust engine (SPEC 2.7). The
// accounts are made with the Node engine, as on a computer that is updated.
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE, CODEX, MINUTE, claudeUsage, computer, get, until } from './helpers/accounts.mjs';
import { engine, engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);
const updated = { skip: engine === 'node' && 'only the Rust engine counts' };
const ENDED = { expiresAt: Date.now() - MINUTE, refreshToken: 'r', scopes: ['user:inference'] };
const REFUSED = [400, { error: 'invalid_grant' }];

/** Codex CLI is signed out, and of Claude Code `signs` says who is signed in, and how. */
async function update(t, signs) {
  const pc = await computer(t, { prepare: (pc) => (pc.engine.by = 'node') });
  const ids = {};
  for (const [who, more] of Object.entries(signs)) {
    ids[who] = await pc.add(CLAUDE, who);
    if (more) pc.signIn(CLAUDE, who, ids[who], more);
  }
  pc.signIn(CLAUDE, 'main');
  pc.answers['claude usage'] = () => [200, claudeUsage(10, 10)];
  await pc.app.close();
  const file = join(pc.directory, 'signed-out.json');
  assert.equal(existsSync(file), false);
  await pc.start('rust');
  await until(() => existsSync(file), 'the count before');
  return { pc, ids, counted: () => get(file) };
}

test('more than before are told until they are signed in again', updated, async (t) => {
  const over = { refreshTokenExpiresAt: Date.now() - MINUTE };
  const { pc, ids, counted } = await update(t, { works: {}, lost: ENDED, over, out: undefined });
  // Codex CLI, `out` and `over`, of which the file itself says that it has ended.
  assert.deepEqual(counted(), { before: 3 });
  pc.answers['claude renewal'] = () => REFUSED;
  assert.deepEqual((await pc.usage()).signedOut, { before: 3, after: 4 });
  assert.deepEqual(counted(), { before: 3, after: 4 });
  await pc.restart();
  assert.deepEqual((await pc.usage()).signedOut, { before: 3, after: 4 });

  pc.signIn(CLAUDE, 'again', ids.lost);
  assert.equal((await pc.usage(true)).signedOut, undefined);
  assert.deepEqual(counted(), { before: 3, after: 3 });
  // From here on it is the user who signs out.
  rmSync(pc.files(pc.folder(ids.works)).credentials);
  rmSync(pc.files().credentials);
  assert.equal((await pc.usage(true)).signedOut, undefined);
  await pc.restart();
  assert.equal((await pc.usage()).signedOut, undefined);
  assert.deepEqual(counted(), { before: 3, after: 3 });
});

test('a login that cannot be renewed just now is not counted yet', updated, async (t) => {
  const { pc, counted } = await update(t, { late: ENDED });
  pc.answers['claude renewal'] = () => [503, {}];
  assert.equal((await pc.usage()).signedOut, undefined);
  assert.deepEqual(counted(), { before: 1 });
  pc.advance(16 * MINUTE);
  pc.answers['claude renewal'] = () => REFUSED;
  assert.deepEqual((await pc.usage()).signedOut, { before: 1, after: 2 });
});

test('nothing is told when all are as before', updated, async (t) => {
  const { pc, counted } = await update(t, { works: {}, out: undefined });
  pc.signIn(CODEX, 'new');
  pc.answers['codex usage'] = () => [500, {}];
  assert.equal((await pc.usage()).signedOut, undefined);
  assert.deepEqual(counted(), { before: 2, after: 1 });
});
