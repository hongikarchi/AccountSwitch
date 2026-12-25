// SPEC 3.11, ADR-046: the Paseo plugin that archives merged task workspaces, against a pretend
// Paseo and real git worktrees. What Paseo itself refuses (a running agent, uncommitted files) is
// Paseo's own; here is when the plugin asks at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import contribute from '../setup-content/paseo/plugins/accountswitch-archive-merged/index.server.ts';

const BACKUP = 'node ~/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs';
const URL = 'https://example.com/pull/7';

/** A worktree with its origin, whose pull request 7 ends at the worktree's last commit. */
function worktree(t, { teardown = BACKUP, paseoJson, fork } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'paseo-plugin-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(root, 'work');
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: folder,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  mkdirSync(folder);
  execFileSync('git', ['init', '--quiet', '--bare', join(root, 'origin.git')]);
  git('init', '--quiet');
  git('remote', 'add', 'origin', join(root, 'origin.git'));
  if (paseoJson !== null)
    writeFileSync(
      join(folder, 'paseo.json'),
      paseoJson ?? JSON.stringify({ worktree: { setup: 'exit 0', teardown } }),
    );
  git('add', '--all');
  git('commit', '--quiet', '--allow-empty', '-m', 'work');
  git('push', '--quiet', 'origin', 'HEAD:refs/pull/7/head');
  mkdirSync(join(folder, '.git', 'paseo'));
  writeFileSync(
    join(folder, '.git', 'paseo', 'worktree.json'),
    JSON.stringify(fork ? { untrustedSource: { kind: 'fork' } } : { version: 1 }),
  );
  return { folder, git };
}

/** The descriptor Paseo sends for a workspace. */
const workspace = (folder, { merged = false, ...over } = {}) => ({
  id: 'w1',
  status: 'attention',
  archivingAt: null,
  workspaceDirectory: folder,
  gitRuntime: { isPaseoOwnedWorktree: true, isDirty: false },
  githubRuntime: {
    pullRequest: { number: 7, url: URL, state: merged ? 'merged' : 'open', isMerged: merged },
  },
  ...over,
});

/** The plugin, started by its first hook, with the workspaces Paseo lists then. */
async function start(entries, answer = { archivedAt: 'now', error: null }) {
  const hooks = {};
  const seen = { archived: [], sent: [], listeners: new Set(), asked: undefined };
  const paseo = {
    workspaces: {
      subscribe: (listener) => {
        seen.listeners.add(listener);
        return () => seen.listeners.delete(listener);
      },
      list: async () => ({ entries }),
      archive: async (...args) => {
        seen.archived.push(args);
        seen.asked = await hooks['workspace.archive.before']({
          workspace: { id: args[0], untrusted: seen.untrusted },
        });
        return answer;
      },
    },
  };
  const stop = contribute({
    addHook: (name, handler) => {
      hooks[name] = handler;
      return () => delete hooks[name];
    },
    notifications: { send: async (message) => seen.sent.push(message) },
  });
  await hooks['agent.turn.before']({}, { paseo });
  await hooks['agent.turn.after']({}, { paseo });
  const update = (one) => {
    for (const listener of seen.listeners) listener({ kind: 'upsert', workspace: one });
  };
  const remove = (id) => {
    for (const listener of seen.listeners) listener({ kind: 'remove', id });
  };
  return { hooks, seen, stop, update, remove };
}
const until = async (ready) => {
  for (let tries = 0; !ready() && tries < 200; tries++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ready(), 'waited too long');
};
/** Long enough for the plugin's git commands, when nothing is expected to happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1500));

test('a merged pull request archives its worktree once, without force', async (t) => {
  const { folder } = worktree(t);
  const { seen, update, stop } = await start([workspace(folder)]);
  assert.equal(seen.listeners.size, 1, 'followed once, however many hooks ran');
  await quiet();
  assert.deepEqual(seen.archived, [], 'an open pull request stays');
  update(workspace(folder, { merged: true }));
  await until(() => seen.archived.length);
  assert.deepEqual(seen.archived, [['w1']]);
  assert.equal(seen.asked, undefined);
  assert.deepEqual(seen.sent, []);
  stop();
  assert.equal(seen.listeners.size, 0);
});

test('a worktree whose archive would not run the backup is never archived', async (t) => {
  for (const [why, options] of [
    ['no teardown', { teardown: undefined, paseoJson: '{"worktree":{"setup":"npm ci"}}' }],
    ['another teardown', { teardown: 'docker compose down' }],
    ['no paseo.json', { paseoJson: null }],
    ['a broken paseo.json', { paseoJson: '{ worktree-backup' }],
    ["a fork's pull request", { fork: true }],
  ]) {
    const { folder } = worktree(t, options);
    const { seen, update, stop } = await start([workspace(folder)]);
    update(workspace(folder, { merged: true }));
    await quiet();
    assert.deepEqual(seen.archived, [], why);
    stop();
  }
});

test('a list of teardown commands counts when one of them is the backup', async (t) => {
  const { folder } = worktree(t, { teardown: ['echo bye', BACKUP] });
  const { seen, update } = await start([workspace(folder)]);
  update(workspace(folder, { merged: true }));
  await until(() => seen.archived.length);
});

test('a commit the pull request does not have keeps the worktree, until it is gone', async (t) => {
  const { folder, git } = worktree(t);
  const { seen, update } = await start([workspace(folder)]);
  git('commit', '--quiet', '--allow-empty', '-m', 'late');
  update(workspace(folder, { merged: true }));
  await quiet();
  assert.deepEqual(seen.archived, []);
  git('reset', '--quiet', '--hard', 'HEAD~1');
  update(workspace(folder, { merged: true }));
  await until(() => seen.archived.length);
});

test('work that is going on, uncommitted or not a Paseo worktree keeps the workspace', async (t) => {
  const { folder } = worktree(t);
  const { seen, update } = await start([workspace(folder)]);
  for (const status of ['running', 'waiting', 'needs_input', 'failed'])
    update(workspace(folder, { merged: true, status }));
  for (const gitRuntime of [
    { isPaseoOwnedWorktree: true, isDirty: true },
    { isPaseoOwnedWorktree: true, isDirty: null },
    { isPaseoOwnedWorktree: false, isDirty: false },
    null,
  ])
    update(workspace(folder, { merged: true, gitRuntime }));
  update(workspace(folder, { merged: true, archivingAt: 'now' }));
  await quiet();
  assert.deepEqual(seen.archived, []);
});

test('only a merge seen happening counts: one from before, or a restored workspace, stays', async (t) => {
  const { folder } = worktree(t);
  const before = await start([workspace(folder, { merged: true })]);
  await quiet();
  assert.deepEqual(before.seen.archived, []);
  const restored = await start([workspace(folder)]);
  await quiet();
  restored.remove('w1');
  restored.update(workspace(folder, { merged: true }));
  await quiet();
  assert.deepEqual(restored.seen.archived, []);
});

test('a folder that stayed behind is told, and a fork is refused at the archive too', async (t) => {
  const { folder } = worktree(t);
  const { hooks, seen, update } = await start([workspace(folder)], {
    archivedAt: 'now',
    error: null,
    directoryLeftBehind: { path: folder, reason: 'teardown failed' },
  });
  seen.untrusted = true;
  update(workspace(folder, { merged: true }));
  await until(() => seen.sent.length);
  assert.ok(seen.sent[0].body.includes(folder));
  assert.equal(seen.asked.warnings.length, 1);
  // Archived by hand, a workspace from a fork is the user's own decision.
  assert.equal(
    await hooks['workspace.archive.before']({ workspace: { id: 'w1', untrusted: true } }),
    undefined,
  );
});
