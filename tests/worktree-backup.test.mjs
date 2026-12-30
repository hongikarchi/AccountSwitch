// The paseo-workflow skill's backup script, which Paseo runs before it deletes a worktree
// (`worktree.teardown`). It runs here against a real git repository in the temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAiContent } from '../src/core/setup/ai-content.ts';

const SCRIPT = fileURLToPath(
  new URL(
    '../setup-content/claude/skills/paseo-workflow/scripts/worktree-backup.mjs',
    import.meta.url,
  ),
);
const TODAY = (() => {
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
})();

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

function write(root, relative, text) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function filesUnder(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).replace(/\\/g, '/'),
    )
    .sort();
}

// A main checkout with a `.env`, and a worktree of it on branch `team_task`, as Paseo makes one.
function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, 'main');
  const worktree = path.join(root, 'team-task');
  const backup = path.join(root, '백업 폴더');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  git(main, 'config', 'user.name', 'tester');
  git(main, 'config', 'user.email', 'tester@example.invalid');
  write(main, '.gitignore', 'renders/\nnode_modules/\n.env*\n');
  write(main, '.worktreeinclude', '.env*\n');
  write(main, 'src/app.txt', 'tracked\n');
  git(main, 'add', '-A');
  git(main, 'commit', '-q', '-m', 'first');
  write(main, '.env', 'KEY=1\n');
  git(main, 'worktree', 'add', '-q', '-b', 'team_task', worktree);
  // What `.worktreeinclude` does: the ignored local file is copied into the new worktree.
  fs.copyFileSync(path.join(main, '.env'), path.join(worktree, '.env'));
  return { main, worktree, backup };
}

function run(worktree, ...args) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('PASEO_')) delete env[name];
  const result = spawnSync(process.execPath, [SCRIPT, '--worktree', worktree, ...args], {
    encoding: 'utf8',
    env,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

// As Paseo runs it: in the worktree, with Paseo's variables and no arguments.
function teardown(worktree, main) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('PASEO_')) delete env[name];
  Object.assign(env, {
    PASEO_WORKTREE_PATH: worktree,
    PASEO_SOURCE_CHECKOUT_PATH: main,
    PASEO_BRANCH_NAME: 'team_task',
  });
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: worktree, encoding: 'utf8', env });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const status = (worktree) => git(worktree, 'status', '--porcelain');

test('copies what git does not keep, with Korean names and spaces, and verifies it', (t) => {
  const { main, worktree, backup } = scratch(t);
  write(worktree, 'renders/최종 렌더 1.png', 'picture');
  write(worktree, 'notes/회의 메모/새 메모 (2).txt', 'memo');
  write(worktree, 'settings.local.txt', 'made in the worktree');
  write(worktree, 'src/app.txt', 'tracked, changed\n');
  // Rebuildable folders, at any depth, and what `.worktreeinclude` copied in stay behind.
  write(worktree, 'node_modules/x/index.js', 'x');
  write(worktree, 'sub/dist/out.bin', 'x');
  write(worktree, 'sub/build/b.o', 'x');
  write(worktree, 'tools/.venv/lib/a.py', 'x');
  write(worktree, 'release/app.exe', 'x');
  write(worktree, 'app/.node-build/index.js', 'x');
  write(worktree, '.node-data/state.db', 'x');
  git(main, 'config', 'paseo-workflow.backupDir', backup);

  const listed = run(worktree, '--list');
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /3 file\(s\) would be copied/);
  assert.deepEqual(filesUnder(backup), []);

  const done = run(worktree);
  assert.equal(done.code, 0, done.err);
  assert.deepEqual(filesUnder(backup), [
    `team_task/${TODAY}/notes/회의 메모/새 메모 (2).txt`,
    `team_task/${TODAY}/renders/최종 렌더 1.png`,
    `team_task/${TODAY}/settings.local.txt`,
  ]);
  assert.equal(
    fs.readFileSync(path.join(backup, 'team_task', TODAY, 'renders/최종 렌더 1.png'), 'utf8'),
    'picture',
  );
  // The worktree is only read.
  assert.equal(fs.readFileSync(path.join(worktree, 'renders/최종 렌더 1.png'), 'utf8'), 'picture');
});

test('with files to copy and no backup folder it fails, so Paseo keeps the worktree', (t) => {
  const { worktree, backup } = scratch(t);
  write(worktree, 'renders/a.png', 'picture');
  const result = run(worktree);
  assert.equal(result.code, 2);
  assert.match(result.err, /no backup folder is set/);
  assert.match(result.err, /git config paseo-workflow\.backupDir/);
  assert.deepEqual(filesUnder(backup), []);
});

test('with nothing to copy it succeeds without a backup folder', (t) => {
  const { worktree } = scratch(t);
  write(worktree, 'node_modules/x/index.js', 'x');
  const result = run(worktree);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /nothing to copy/);
});

test('a second run keeps what is there: same files are left, changed ones go to a new folder', (t) => {
  const { worktree, backup } = scratch(t);
  write(worktree, 'renders/a.png', 'first');
  assert.equal(run(worktree, '--to', backup).code, 0);
  assert.equal(run(worktree, '--to', backup).code, 0);
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/renders/a.png`]);

  write(worktree, 'renders/a.png', 'second, longer');
  assert.equal(run(worktree, '--to', backup).code, 0);
  assert.deepEqual(filesUnder(backup), [
    `team_task/${TODAY}-2/renders/a.png`,
    `team_task/${TODAY}/renders/a.png`,
  ]);
  assert.equal(
    fs.readFileSync(path.join(backup, 'team_task', TODAY, 'renders/a.png'), 'utf8'),
    'first',
  );
});

test('a half copy left by a stopped run is finished by the next run', (t) => {
  const { worktree, backup } = scratch(t);
  write(worktree, 'renders/a.png', 'the whole picture');
  write(backup, `team_task/${TODAY}/renders/a.png.worktree-backup-partial`, 'the who');
  const result = run(worktree, '--to', backup);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/renders/a.png`]);
  assert.equal(
    fs.readFileSync(path.join(backup, 'team_task', TODAY, 'renders/a.png'), 'utf8'),
    'the whole picture',
  );
});

test('a backup folder inside the worktree, or a copy that cannot be written, fails', (t) => {
  const { worktree, backup } = scratch(t);
  write(worktree, 'renders/a.png', 'picture');
  const inside = run(worktree, '--to', path.join(worktree, 'backup'));
  assert.equal(inside.code, 1);
  assert.match(inside.err, /inside the worktree/);

  // A file where the branch folder should be: nothing can be written under it.
  write(backup, 'team_task', 'in the way');
  const blocked = run(worktree, '--to', backup);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /did not reach/);
});

test('the backup folder may be written with ~ or %NAME%', (t) => {
  const { main, worktree } = scratch(t);
  write(worktree, 'renders/a.png', 'picture');
  const home = path.dirname(main);
  git(main, 'config', 'paseo-workflow.backupDir', '%BACKUP_TEST_HOME%/out');
  const env = { ...process.env, BACKUP_TEST_HOME: home };
  for (const name of Object.keys(env)) if (name.startsWith('PASEO_')) delete env[name];
  const result = spawnSync(process.execPath, [SCRIPT, '--worktree', worktree], {
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(filesUnder(path.join(home, 'out')), [`team_task/${TODAY}/renders/a.png`]);
});

// #375, ADR-046: secret files are never copied, only named; one that would be lost stops the run.
test('a secret file only here, or unlike the main checkout, fails every mode without its content', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(worktree, 'shots/a.png', 'picture');
  write(worktree, 'app/.env.local', 'INVENTED=only-here');
  write(worktree, 'tools/Secrets/deep/key.txt', 'invented-key');
  write(worktree, '.env', 'KEY=invented-other');

  for (const args of [['--list'], [], ['--clear'], ['--verify']]) {
    const result = run(worktree, ...args);
    assert.equal(result.code, 4, `${args}: ${result.err}`);
    assert.match(result.out, /only in this worktree\): app\/\.env\.local/);
    assert.match(result.out, /only in this worktree\): tools\/Secrets\/deep\/key\.txt/);
    assert.match(result.out, /differs from the main checkout's\): \.env\n/);
    assert.doesNotMatch(result.out + result.err, /invented/i);
  }
  const paseo = teardown(worktree, main);
  assert.equal(paseo.code, 4, 'Paseo keeps the worktree');
  // The rest is backed up all the same, and nothing is deleted.
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/shots/a.png`]);
  assert.ok(fs.existsSync(path.join(worktree, 'shots/a.png')));

  // With nothing else to copy it still fails.
  fs.rmSync(path.join(worktree, 'shots'), { recursive: true });
  assert.equal(teardown(worktree, main).code, 4);
});

test('a secret file the main checkout holds with the same content is named and does not hold back', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(main, 'secrets/key.txt', 'invented-key');
  write(worktree, 'secrets/key.txt', 'invented-key');
  write(worktree, 'renders/r.png', 'render');
  const result = teardown(worktree, main);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /the main checkout has the same\): \.env\n/);
  assert.match(result.out, /the main checkout has the same\): secrets\/key\.txt/);
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/renders/r.png`]);
  assert.equal(run(worktree, '--verify').code, 0);
});

// #124, ADR-025: Paseo 0.20 keeps a worktree with untracked files, so its teardown deletes them
// once they are backed up and checked.
test('as Paseo teardown it deletes the backed-up untracked files, so git sees a clean worktree', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(worktree, 'shots/화면 1.png', 'picture');
  write(worktree, 'shots/sub/b.png', 'b');
  write(worktree, 'renders/r.png', 'ignored render');
  write(worktree, 'node_modules/x/index.js', 'x');

  const result = teardown(worktree, main);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(filesUnder(backup), [
    `team_task/${TODAY}/renders/r.png`,
    `team_task/${TODAY}/shots/sub/b.png`,
    `team_task/${TODAY}/shots/화면 1.png`,
  ]);
  assert.equal(status(worktree), '');
  assert.ok(!fs.existsSync(path.join(worktree, 'shots')), 'empty folders go too');
  // Ignored files do not hold Paseo back: they stay for Paseo to remove with the worktree.
  assert.ok(fs.existsSync(path.join(worktree, 'renders/r.png')));
  assert.ok(fs.existsSync(path.join(worktree, 'node_modules/x/index.js')));
  assert.ok(fs.existsSync(path.join(worktree, '.env')));
});

test('as Paseo teardown it deletes nothing when a tracked file is changed', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(worktree, 'shots/a.png', 'picture');
  write(worktree, 'src/app.txt', 'tracked, changed\n');
  const result = teardown(worktree, main);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /nothing deleted/);
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/shots/a.png`]);
  assert.ok(fs.existsSync(path.join(worktree, 'shots/a.png')));
});

test('as Paseo teardown it deletes nothing when the backup fails', (t) => {
  const { main, worktree } = scratch(t);
  write(worktree, 'shots/a.png', 'picture');
  const result = teardown(worktree, main);
  assert.equal(result.code, 2);
  assert.ok(fs.existsSync(path.join(worktree, 'shots/a.png')));
});

test('--keep never deletes; --clear deletes when run by hand; a plain run only copies', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(worktree, 'shots/a.png', 'picture');
  assert.equal(run(worktree).code, 0);
  assert.ok(fs.existsSync(path.join(worktree, 'shots/a.png')));

  const env = { ...process.env, PASEO_WORKTREE_PATH: worktree };
  const kept = spawnSync(process.execPath, [SCRIPT, '--keep'], { cwd: worktree, env });
  assert.equal(kept.status, 0);
  assert.ok(fs.existsSync(path.join(worktree, 'shots/a.png')));

  const cleared = run(worktree, '--clear');
  assert.equal(cleared.code, 0, cleared.err);
  assert.equal(status(worktree), '');
  assert.deepEqual(filesUnder(backup), [`team_task/${TODAY}/shots/a.png`]);
});

test('--verify passes only when every file is in a backup of the branch', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  write(worktree, 'shots/a.png', 'picture');
  write(worktree, 'renders/r.png', 'render');

  const before = run(worktree, '--verify');
  assert.equal(before.code, 1);
  assert.match(before.err, /not in the backup: renders\/r\.png/);
  assert.deepEqual(filesUnder(backup), [], '--verify copies nothing');

  // A backup that went to another dated folder counts too.
  write(backup, 'team_task/2026-01-01-2/shots/a.png', 'picture');
  write(backup, `team_task/${TODAY}/renders/r.png`, 'render');
  const after = run(worktree, '--verify');
  assert.equal(after.code, 0, after.err);

  write(worktree, 'renders/r.png', 'render, now longer');
  assert.equal(run(worktree, '--verify').code, 1, 'a size that differs fails');
});

test('--verify exits 3 for changed tracked files and unpushed commits', (t) => {
  const { main, worktree, backup } = scratch(t);
  git(main, 'config', 'paseo-workflow.backupDir', backup);
  const remote = path.join(path.dirname(main), 'origin.git');
  git(path.dirname(main), 'init', '-q', '--bare', remote);
  git(main, 'remote', 'add', 'origin', remote);
  git(main, 'push', '-q', 'origin', 'main', 'team_task');
  assert.equal(run(worktree, '--verify').code, 0);

  write(worktree, 'src/app.txt', 'changed\n');
  const changed = run(worktree, '--verify');
  assert.equal(changed.code, 3);
  assert.match(changed.err, /changed: src\/app\.txt/);
  git(worktree, 'checkout', '--', 'src/app.txt');

  write(worktree, 'src/new.txt', 'new\n');
  git(worktree, 'add', 'src/new.txt');
  assert.equal(run(worktree, '--verify').code, 3, 'a staged file');
  git(worktree, 'commit', '-q', '-m', 'local only');
  const unpushed = run(worktree, '--verify');
  assert.equal(unpushed.code, 3);
  assert.match(unpushed.err, /not pushed: \w+ local only/);
});

test('the skill ships the script, and both teardown lines point at it', () => {
  const content = loadAiContent();
  const inBundle = 'claude/skills/paseo-workflow/scripts/worktree-backup.mjs';
  assert.equal(content.get(inBundle), fs.readFileSync(SCRIPT, 'utf8'));
  // Other projects call the installed copy; the skill's `paseo.json` example names that path.
  const setup = content.get('claude/skills/paseo-workflow/references/setup.md');
  assert.ok(
    setup.includes(`homedir()+'/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs'`),
  );
  // This repository calls its own copy, by a path from the worktree's root.
  const root = fileURLToPath(new URL('..', import.meta.url));
  const paseo = JSON.parse(fs.readFileSync(path.join(root, 'paseo.json'), 'utf8'));
  assert.equal(paseo.worktree.teardown, `node setup-content/${inBundle}`);
  assert.ok(Number.isInteger(paseo.worktree.teardownTimeoutMs));
  for (const kind of ['title', 'branchName', 'commitMessage', 'pullRequest'])
    assert.ok(paseo.metadataGeneration[kind].instructions, kind);
  // #84: the title says what the task is, with its issue number; the branch keeps the prefix.
  const { title, branchName } = paseo.metadataGeneration;
  assert.match(title.instructions, /#<issue number> <short task>/);
  assert.match(title.instructions, /never the branch name/);
  assert.doesNotMatch(title.instructions, /accountswitch_/);
  assert.match(branchName.instructions, /^accountswitch_<task>/);
  assert.doesNotMatch(branchName.instructions, /same name as the title/i);
  // The skill's example for other projects and its naming table say the same.
  const skill = content.get('claude/skills/paseo-workflow/SKILL.md');
  const example = /```json\n([\s\S]*?)\n\s*```/.exec(setup)[1];
  const generated = JSON.parse(example).metadataGeneration;
  assert.match(generated.title.instructions, /#<issue number> <short task>/);
  assert.match(generated.branchName.instructions, /^<prefix>_<task>/);
  assert.doesNotMatch(generated.branchName.instructions, /same name as the title/i);
  assert.match(skill, /\| Task workspace title \| `#<issue> <short task>` in the user's language/);
  assert.match(skill, /\| Task tab \(agent\) title \| the same as its workspace title/);
  assert.match(skill, /\| Task branch \| `<prefix>_<task>`/);
  assert.match(skill, /\| Worktree slug \| the same as its branch/);
  assert.doesNotMatch(skill, /\{\{branchPrefix\}\}/);
});
