// SPEC 3.11, ADR-046: the Paseo plugin that archives merged task workspaces, against a pretend
// Paseo and real git worktrees. What Paseo itself refuses (a running agent, uncommitted files) is
// Paseo's own; here is when the plugin asks at all.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import contribute from '../setup-content/paseo/plugins/accountswitch-archive-merged/index.server.ts';

const run = promisify(execFile);
const BACKUP = 'node ~/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs';
const URL = 'https://example.com/pull/7';

/** A worktree with its origin, whose pull request 7 ends at the worktree's last commit. */
async function worktree(t, { teardown = BACKUP, paseoJson, fork } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'paseo-plugin-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folder = join(root, 'work');
  const git = (...args) =>
    run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder });
  mkdirSync(folder);
  await git('init', '--quiet', '--bare', join(root, 'origin.git'));
  await git('init', '--quiet');
  await git('remote', 'add', 'origin', join(root, 'origin.git'));
  if (paseoJson !== null)
    writeFileSync(
      join(folder, 'paseo.json'),
      paseoJson ?? JSON.stringify({ worktree: { setup: 'exit 0', teardown } }),
    );
  await git('add', '--all');
  await git('commit', '--quiet', '--allow-empty', '-m', 'work');
  await git('push', '--quiet', 'origin', 'HEAD:refs/pull/7/head');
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

/**
 * The plugin, started by its first hook, with the workspaces Paseo lists then. As Paseo does, a
 * hidden workspace is told only when asked for, and its pull request only while an agent of
 * `seen.agents` is subscribed to.
 */
async function start(entries, answer = { archivedAt: 'now', error: null }) {
  const hooks = {};
  const seen = {
    archived: [],
    sent: [],
    listeners: new Set(),
    asked: undefined,
    hiddenToo: false,
    agents: [],
    watched: new Set(),
  };
  const paseo = {
    agents: {
      list: async ({ filter }) => ({
        entries: filter.includeBackground ? seen.agents.map((id) => ({ agent: { id } })) : [],
      }),
      ref: (id) => ({
        timeline: {
          subscribe: () => {
            seen.watched.add(id);
            return () => seen.watched.delete(id);
          },
        },
      }),
    },
    workspaces: {
      subscribe: (listener) => {
        seen.listeners.add(listener);
        return () => seen.listeners.delete(listener);
      },
      list: async ({ filter }) => {
        seen.hiddenToo = !!filter?.includeBackground;
        return { entries: entries.filter((one) => seen.hiddenToo || !one.background) };
      },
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
    if (one.background && !seen.hiddenToo) return;
    const told = one.background && !seen.watched.size ? { ...one, githubRuntime: null } : one;
    for (const listener of seen.listeners) listener({ kind: 'upsert', workspace: told });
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

// Side by side, since most of each test is waiting for git.
describe('the Paseo plugin', { concurrency: true }, () => {
  let probe;
  let removeProbe;
  before(async () => {
    probe = await worktree({ after: (remove) => (removeProbe = remove) });
  });
  after(() => removeProbe());
  /** What was archived, once every update sent so far is decided: they are taken one by one. */
  const archived = async ({ seen, update }) => {
    update(workspace(probe.folder, { id: 'probe' }));
    update(workspace(probe.folder, { id: 'probe', merged: true }));
    await until(() => seen.archived.at(-1)?.[0] === 'probe');
    seen.archived.pop();
    return seen.archived;
  };

  test('a merged pull request archives its worktree once, without force', async (t) => {
    const { folder } = await worktree(t);
    const plugin = await start([workspace(folder)]);
    const { seen, update } = plugin;
    assert.equal(seen.listeners.size, 1, 'followed once, however many hooks ran');
    assert.deepEqual(await archived(plugin), [], 'an open pull request stays');
    // Paseo may tell the same twice before the archive is done.
    update(workspace(folder, { merged: true }));
    update(workspace(folder, { merged: true }));
    assert.deepEqual(await archived(plugin), [['w1']]);
    assert.equal(seen.asked, undefined);
    assert.deepEqual(seen.sent, []);
    plugin.stop();
    assert.equal(seen.listeners.size, 0);
  });

  test('a worktree whose archive would not run the backup is never archived', async (t) => {
    const cases = [
      ['no teardown', { teardown: undefined, paseoJson: '{"worktree":{"setup":"npm ci"}}' }],
      ['another teardown', { teardown: 'docker compose down' }],
      ['no paseo.json', { paseoJson: null }],
      ['a broken paseo.json', { paseoJson: '{ worktree-backup' }],
      ["a fork's pull request", { fork: true }],
    ];
    await Promise.all(
      cases.map(async ([why, options]) => {
        const { folder } = await worktree(t, options);
        const plugin = await start([workspace(folder)]);
        plugin.update(workspace(folder, { merged: true }));
        assert.deepEqual(await archived(plugin), [], why);
      }),
    );
  });

  test('a hidden workspace is archived too, by watching an agent there until it is gone', async (t) => {
    const { folder } = await worktree(t);
    const hidden = (over) => workspace(folder, { background: true, ...over });
    const plugin = await start([hidden({ githubRuntime: null })]);
    const { seen, update, remove } = plugin;
    // Its agent comes after the workspace.
    seen.agents.push('a1');
    update(hidden());
    assert.deepEqual(await archived(plugin), []);
    assert.deepEqual([...seen.watched], ['a1']);
    update(hidden());
    update(hidden({ merged: true }));
    assert.deepEqual(await archived(plugin), [['w1']]);
    remove('w1');
    await archived(plugin);
    assert.equal(seen.watched.size, 0);
  });

  test('a list of teardown commands counts when one of them is the backup', async (t) => {
    const { folder } = await worktree(t, { teardown: ['echo bye', BACKUP] });
    const plugin = await start([workspace(folder)]);
    plugin.update(workspace(folder, { merged: true }));
    assert.deepEqual(await archived(plugin), [['w1']]);
  });

  test('a commit the pull request does not have keeps the worktree, until it is gone', async (t) => {
    const { folder, git } = await worktree(t);
    const plugin = await start([workspace(folder)]);
    await git('commit', '--quiet', '--allow-empty', '-m', 'late');
    plugin.update(workspace(folder, { merged: true }));
    assert.deepEqual(await archived(plugin), []);
    await git('reset', '--quiet', '--hard', 'HEAD~1');
    plugin.update(workspace(folder, { merged: true }));
    assert.deepEqual(await archived(plugin), [['w1']]);
  });

  test('work that is going on, uncommitted or not a Paseo worktree keeps the workspace', async (t) => {
    const { folder } = await worktree(t);
    const plugin = await start([workspace(folder)]);
    const { update } = plugin;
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
    assert.deepEqual(await archived(plugin), []);
  });

  test('only a merge seen happening counts: one from before, or a restored workspace, stays', async (t) => {
    const { folder } = await worktree(t);
    const early = await start([workspace(folder, { merged: true })]);
    assert.deepEqual(await archived(early), []);
    const restored = await start([workspace(folder)]);
    restored.remove('w1');
    restored.update(workspace(folder, { merged: true }));
    assert.deepEqual(await archived(restored), []);
  });

  test('a folder that stayed behind is told, and a fork is refused at the archive too', async (t) => {
    const { folder } = await worktree(t);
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
});
