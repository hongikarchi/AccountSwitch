import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PluginServerContext } from '@getpaseo/plugin/server';

// Archives a task's workspace after its pull request was merged (AccountSwitch SPEC 3.11, ADR-046).
// Paseo's own switch for this also archives a worktree whose paseo.json has no teardown, and its
// ignored files are gone. Here everything that is not known to be safe stays, and while this plugin
// is off or has crashed nothing is archived.

const run = promisify(execFile);
const git = async (folder: string, ...args: string[]) => {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const options = { cwd: folder, timeout: 60_000, windowsHide: true, env };
  return (await run('git', args, options)).stdout.trim();
};
const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

/** Archiving this worktree runs the backup: its own paseo.json says so, and Paseo trusts it. */
async function backedUp(folder: string) {
  const { worktree } = await json(join(folder, 'paseo.json'));
  if (!JSON.stringify(worktree?.teardown ?? '').includes('worktree-backup')) return false;
  // Paseo skips the teardown of a worktree made from a fork's pull request, and deletes it anyway.
  const own = await git(folder, 'rev-parse', '--absolute-git-dir');
  return !(await json(join(own, 'paseo', 'worktree.json'))).untrustedSource;
}

/** The last commit here is the pull request's last commit, so none was left out of the merge. */
async function merged(folder: string, number: number) {
  const [sha] = (await git(folder, 'ls-remote', 'origin', `refs/pull/${number}/head`)).split(/\s/);
  return !!sha && sha === (await git(folder, 'rev-parse', 'HEAD'));
}

export default function contribute(server: PluginServerContext) {
  /** The pull request seen open, by workspace: a workspace restored after its merge stays. */
  const open = new Map<string, string>();
  /** What ends the watch on a hidden workspace, by workspace. */
  const watched = new Map<string, () => void>();
  let archiving: string | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let following: Promise<unknown> | undefined;
  let stop = () => {};

  /** Paseo asks for a hidden workspace's pull request only while an agent there is subscribed to. */
  async function watch(paseo: any, id: string) {
    const filter = { workspaceId: id, includeBackground: true };
    const [entry] = (await paseo.agents.list({ filter })).entries;
    if (!entry) return;
    const { timeline } = paseo.agents.ref(entry.agent.id);
    const unwatch = timeline.subscribe(() => {});
    watched.set(id, unwatch);
  }

  async function look(paseo: any, workspace: any) {
    const { id, status, workspaceDirectory: folder, gitRuntime } = workspace;
    if (workspace.background && !watched.has(id)) await watch(paseo, id);
    const pull = workspace.githubRuntime?.pullRequest;
    if (!pull || !folder || !gitRuntime?.isPaseoOwnedWorktree || workspace.archivingAt) return;
    if (!pull.isMerged) {
      if (pull.state.toLowerCase() === 'open') open.set(id, pull.url);
      return;
    }
    if (open.get(id) !== pull.url || gitRuntime.isDirty !== false) return;
    if (status !== 'done' && status !== 'attention') return;
    if (!(await backedUp(folder)) || !(await merged(folder, pull.number))) return;
    archiving = id;
    // Not forced: Paseo refuses when an agent is running or something is uncommitted by now.
    const answer = await paseo.workspaces.archive(id).finally(() => (archiving = undefined));
    if (answer.archivedAt) open.delete(id);
    if (!answer.directoryLeftBehind) return;
    await server.notifications.send({
      title: '정리하지 못한 작업 폴더가 있습니다',
      body: `백업이 끝나지 않아 폴더를 지우지 않았습니다: ${folder}`,
    });
  }

  function forget(id: string) {
    open.delete(id);
    watched.get(id)?.();
    watched.delete(id);
  }

  /**
   * Follows every workspace, hidden ones too. The first hook starts it, since only hooks are given
   * `paseo`.
   */
  const follow = async (_event: unknown, { paseo }: any) => {
    // One after another, in the order Paseo tells them.
    const next = (task: () => unknown) => {
      queue = queue.then(task).then(undefined, (error) => console.error(error));
    };
    const seen = (workspace: any) => next(() => look(paseo, workspace));
    following ??= (async () => {
      stop = paseo.workspaces.subscribe((update: any) => {
        if (update.kind === 'upsert') seen(update.workspace);
        else next(() => forget(update.id));
      });
      const filter = { includeBackground: true };
      (await paseo.workspaces.list({ filter, subscribe: {} })).entries.forEach(seen);
    })().catch((error) => {
      stop();
      following = undefined;
      throw error;
    });
    await following;
  };

  const hooks = [
    server.addHook('agent.turn.before', follow),
    server.addHook('agent.turn.after', follow),
    server.addHook('workspace.create.after', follow),
    // Asked by Paseo right before it archives; a workspace archived by hand is not our business.
    server.addHook('workspace.archive.before', async ({ workspace }: any) =>
      workspace.id === archiving && workspace.untrusted
        ? { warnings: [{ message: '다른 저장소에서 온 PR이라 백업 없이 지워집니다.' }] }
        : undefined,
    ),
  ];
  return () => {
    stop();
    for (const unwatch of watched.values()) unwatch();
    for (const remove of hooks) remove();
  };
}
