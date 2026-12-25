// Copies what git does not keep out of a worktree before the worktree is deleted.
//
// Paseo runs this as `worktree.teardown` when a workspace is archived (SKILL.md, section 3).
// A non-zero exit makes Paseo keep the worktree on disk, so nothing is lost when the copy fails.
// It needs only Node and git. It never overwrites anything.
//
// Paseo 0.20 keeps a worktree that `git status` shows as changed, untracked files included,
// even after a teardown that succeeded (ADR-025). So when it runs as Paseo's teardown
// (PASEO_WORKTREE_PATH is set) or with --clear, and every file arrived with the same content,
// it deletes the untracked, not ignored files it has just copied, so Paseo sees a clean
// worktree and removes it. It deletes nothing when any copy or check failed, or when a
// tracked file is changed or staged (the worktree stays then anyway).
//
// Secret files (everything below a `secrets` folder, and `.env*` files) are never copied: the
// backup folder may be shared. They are only named. One that the main checkout does not hold with
// the same content would be lost with the worktree, so it makes every mode fail.
//
//   node worktree-backup.mjs [--worktree <folder>] [--to <backup folder>]
//                            [--list | --verify | --clear | --keep]
//
//   --worktree  the worktree to back up. Default: PASEO_WORKTREE_PATH, then the current folder.
//   --to        the backup folder. Default: `git config paseo-workflow.backupDir`.
//   --list      only print what would be copied.
//   --verify    copy nothing; check that every file is in an earlier backup of this branch with
//               the same size, and that no tracked change or unpushed commit is in the worktree.
//   --clear     delete the copied untracked files after the check, also when run by hand.
//   --keep      never delete, also when run as Paseo's teardown.
//
// Exit codes: 0 copied and verified, or nothing to copy. 1 a copy or a check failed.
// 2 there are files to copy and no backup folder is set. 3 (--verify only) every file is backed
// up, but the worktree has tracked changes or unpushed commits: it must not be removed. 4 every
// other file is safe, but a secret file is only here or differs from the main checkout's.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Folders that an install or a build makes again. Skipped at any depth.
const REBUILDABLE = new Set([
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'release',
  '.build',
  '.next',
  '.turbo',
  '.cache',
  'target',
  '.pytest_cache',
  '.node-build',
  '.node-data',
]);
const CONFIG_KEY = 'paseo-workflow.backupDir';
const CASE_BLIND = process.platform === 'win32' || process.platform === 'darwin';

class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = { list: false, verify: false, clear: false, keep: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (['--list', '--verify', '--clear', '--keep'].includes(arg)) args[arg.slice(2)] = true;
    else if (arg === '--worktree' || arg === '--to') {
      const value = argv[i + 1];
      if (!value) throw new Stop(1, `${arg} needs a folder`);
      args[arg.slice(2)] = value;
      i += 1;
    } else throw new Stop(1, `unknown argument: ${arg}`);
  }
  return args;
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitOrNull(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

// One spelling per path, so a name from git and the same name from the disk compare equal.
function key(relative) {
  const normal = relative.normalize('NFC');
  return CASE_BLIND ? normal.toLowerCase() : normal;
}

function nulList(text) {
  return text ? text.split('\0').filter(Boolean) : [];
}

// `~` and `%NAME%` are expanded, so the value can be written the same way on every PC.
function expandFolder(value) {
  let folder = value.trim().replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name) => {
    return process.env[name] ?? whole;
  });
  if (folder === '~' || /^~[\\/]/.test(folder)) folder = path.join(os.homedir(), folder.slice(1));
  return path.resolve(folder);
}

// The same folder can be spelled two ways (a Windows 8.3 short name such as `RUNNER~1`, a link),
// so both sides are compared by their real path. A folder that does not exist yet takes the real
// path of its nearest existing parent.
function realFolder(folder) {
  const rest = [];
  let at = path.resolve(folder);
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(folder);
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}

function isInside(parent, child) {
  const relative = path.relative(realFolder(parent), realFolder(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// Every file under the worktree that git does not track, without the rebuildable folders.
function untrackedFiles(worktree, tracked) {
  const found = [];
  const walk = (folder, relative) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(folder, entry.name);
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!REBUILDABLE.has(entry.name)) walk(full, rel);
      } else if (entry.isFile() && !tracked.has(key(rel))) {
        found.push(rel);
      }
    }
  };
  walk(worktree, '');
  return found;
}

// Ignored local files that `.worktreeinclude` copied in from the main checkout. The main
// checkout still has them, and they are often secrets, so they are not copied again.
function copiedIn(worktree, source) {
  if (!fs.existsSync(path.join(worktree, '.worktreeinclude'))) return new Set();
  if (!source || path.resolve(source) === path.resolve(worktree)) return new Set();
  const listed = gitOrNull(worktree, [
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-from=.worktreeinclude',
  ]);
  return new Set(
    nulList(listed)
      .filter((rel) => fs.existsSync(path.join(source, rel)))
      .map(key),
  );
}

function isSecret(relative) {
  const parts = relative.toLowerCase().split('/');
  const name = parts.pop();
  return name.startsWith('.env') || parts.includes('secrets');
}

// Names the secret files, never what is in them, and returns those that only this worktree holds.
function nameSecrets(worktree, mainCheckout, secrets) {
  const main =
    mainCheckout && realFolder(mainCheckout) !== realFolder(worktree) ? mainCheckout : null;
  const held = [];
  for (const rel of secrets) {
    const there = main && fs.existsSync(path.join(main, rel));
    const same = there && sameFile(path.join(worktree, rel), path.join(main, rel));
    if (!same) held.push(rel);
    const where = same
      ? 'the main checkout has the same'
      : there
        ? "differs from the main checkout's"
        : 'only in this worktree';
    console.log(`  secret, not copied (${where}): ${rel}`);
  }
  return held;
}

function sha256(file) {
  const hash = createHash('sha256');
  const handle = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(handle, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest('hex');
}

function sameFile(a, b) {
  if (fs.statSync(a).size !== fs.statSync(b).size) return false;
  return sha256(a) === sha256(b);
}

// `<backup>/<branch>/<date>`. A file from an earlier run stays as it is: when one of today's
// files is already there with other content, the whole run goes to `<date>-2`, `-3`, ...
function chooseTarget(base, worktree, files) {
  for (let n = 1; n <= 99; n += 1) {
    const target = n === 1 ? base : `${base}-${n}`;
    const clash = files.some((rel) => {
      const to = path.join(target, rel);
      return fs.existsSync(to) && !sameFile(path.join(worktree, rel), to);
    });
    if (!clash) return target;
  }
  throw new Stop(1, `no free folder next to ${base}`);
}

// What the backup does not cover: changed or staged tracked files, and commits that no remote
// branch holds. A worktree with any of these is never deleted on the strength of a backup.
function notBackedUp(worktree) {
  const changes = nulList(
    gitOrNull(worktree, ['status', '--porcelain=v1', '-z', '--untracked-files=no']) ?? '',
  ).filter((entry) => /^[ MADRCUT?!]{2} /.test(entry));
  const hasRemote = Boolean(gitOrNull(worktree, ['remote'])?.trim());
  const commits = hasRemote
    ? (gitOrNull(worktree, ['log', '--format=%h %s', 'HEAD', '--not', '--remotes']) ?? '')
        .split('\n')
        .filter(Boolean)
    : [];
  return { changes, commits };
}

// --verify: is every file already in one of this branch's dated backup folders, with the same
// size? Any dated folder counts, since the real run may have gone to `<date>-2` or another day.
function verify(worktree, backupBranch, files) {
  const runs = fs.existsSync(backupBranch)
    ? fs
        .readdirSync(backupBranch, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(backupBranch, entry.name))
    : [];
  const missing = files.filter((rel) => {
    const size = fs.statSync(path.join(worktree, rel)).size;
    return !runs.some((folder) => {
      const to = path.join(folder, rel);
      return fs.existsSync(to) && fs.statSync(to).size === size;
    });
  });
  if (missing.length > 0) {
    for (const rel of missing) console.error(`  not in the backup: ${rel}`);
    throw new Stop(1, `${missing.length} of ${files.length} file(s) are not in ${backupBranch}`);
  }
  console.log(`worktree-backup: all ${files.length} file(s) are in ${backupBranch}`);
}

// After a verified copy: delete the untracked, not ignored files that were copied, so Paseo's
// check sees a clean worktree. Ignored files do not hold Paseo back and are left to it. All
// files are compared by content first; one that differs stops the run before anything goes.
function clearCopied(worktree, target, files) {
  const { changes } = notBackedUp(worktree);
  if (changes.length > 0) {
    console.log(
      `worktree-backup: nothing deleted: ${changes.length} tracked file(s) are changed, so the worktree stays`,
    );
    return;
  }
  const untracked = new Set(
    nulList(git(worktree, ['ls-files', '-z', '--others', '--exclude-standard'])).map(key),
  );
  const doomed = files.filter((rel) => untracked.has(key(rel)));
  const differ = doomed.filter(
    (rel) => !sameFile(path.join(worktree, rel), path.join(target, rel)),
  );
  if (differ.length > 0) {
    for (const rel of differ) console.error(`  differs from the backup: ${rel}`);
    throw new Stop(1, `${differ.length} file(s) differ from the backup; nothing was deleted`);
  }
  const stuck = [];
  for (const rel of doomed) {
    try {
      fs.rmSync(path.join(worktree, rel));
    } catch (error) {
      stuck.push(`${rel}: ${error.message}`);
      continue;
    }
    // Empty folders left behind go too, up to the worktree's root.
    let folder = path.dirname(path.join(worktree, rel));
    while (folder !== worktree && isInside(worktree, folder)) {
      try {
        fs.rmdirSync(folder);
      } catch {
        break;
      }
      folder = path.dirname(folder);
    }
  }
  for (const line of stuck) console.error(`  not deleted: ${line}`);
  console.log(
    `worktree-backup: deleted ${doomed.length - stuck.length} backed-up untracked file(s) from the worktree`,
  );
}

function today() {
  const now = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

// Returns the secret files that keep this worktree from being removed.
function run() {
  const args = parseArgs(process.argv.slice(2));
  const asked = args.worktree ?? process.env.PASEO_WORKTREE_PATH ?? process.cwd();
  const top = gitOrNull(asked, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Stop(1, `not a git worktree: ${asked}`);
  const worktree = path.resolve(top.trim());

  const branch =
    process.env.PASEO_BRANCH_NAME?.trim() ||
    gitOrNull(worktree, ['branch', '--show-current'])?.trim() ||
    path.basename(worktree);
  const mainCheckout = gitOrNull(worktree, ['worktree', 'list', '--porcelain'])
    ?.split('\n')
    .find((line) => line.startsWith('worktree '))
    ?.slice('worktree '.length)
    .trim();
  const source = process.env.PASEO_SOURCE_CHECKOUT_PATH?.trim() || mainCheckout;

  const tracked = new Set(
    nulList(
      gitOrNull(worktree, ['ls-files', '-z', '--recurse-submodules']) ??
        git(worktree, ['ls-files', '-z']),
    ).map(key),
  );
  const fromMain = copiedIn(worktree, source);
  const found = untrackedFiles(worktree, tracked);
  const files = found.filter((rel) => !isSecret(rel) && !fromMain.has(key(rel)));
  const held = nameSecrets(worktree, mainCheckout, found.filter(isSecret));
  const configured = args.to ?? gitOrNull(worktree, ['config', '--get', CONFIG_KEY])?.trim();

  if (args.verify) {
    if (files.length > 0) {
      if (!configured) throw new Stop(2, `${files.length} file(s) and no backup folder is set`);
      const safe = branch.replace(/[\\/:*?"<>|]+/g, '-');
      verify(worktree, path.join(expandFolder(configured), safe), files);
    } else console.log(`worktree-backup: nothing to back up in ${worktree}`);
    const { changes, commits } = notBackedUp(worktree);
    if (changes.length > 0 || commits.length > 0) {
      for (const entry of changes) console.error(`  changed: ${entry.slice(3)}`);
      for (const line of commits) console.error(`  not pushed: ${line}`);
      throw new Stop(
        3,
        `${changes.length} changed tracked file(s) and ${commits.length} unpushed commit(s) ` +
          `are not in any backup: keep this worktree`,
      );
    }
    return held;
  }

  if (files.length === 0) {
    console.log(`worktree-backup: nothing to copy from ${worktree}`);
    return held;
  }

  if (!configured) {
    for (const rel of files) console.log(`  ${rel}`);
    throw new Stop(
      2,
      `${files.length} file(s) to copy and no backup folder is set. ` +
        `Set it once per PC in the main checkout: git config ${CONFIG_KEY} "<folder>"`,
    );
  }
  const backup = expandFolder(configured);
  if (isInside(worktree, backup))
    throw new Stop(1, `the backup folder is inside the worktree: ${backup}`);

  const safeBranch = branch.replace(/[\\/:*?"<>|]+/g, '-');
  const target = chooseTarget(path.join(backup, safeBranch, today()), worktree, files);

  if (args.list) {
    console.log(`worktree-backup: ${files.length} file(s) would be copied to ${target}`);
    for (const rel of files) console.log(`  ${rel}`);
    return held;
  }

  let bytes = 0;
  const failed = [];
  for (const rel of files) {
    const from = path.join(worktree, rel);
    const to = path.join(target, rel);
    try {
      const size = fs.statSync(from).size;
      if (!fs.existsSync(to)) {
        // Copied under another name first, so a run that is stopped halfway (Paseo's time
        // limit) leaves no half file under the real name, and the next run starts it again.
        const partial = `${to}.worktree-backup-partial`;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, partial);
        const { atime, mtime } = fs.statSync(from);
        fs.utimesSync(partial, atime, mtime);
        fs.renameSync(partial, to);
      }
      const arrived = fs.statSync(to).size;
      if (arrived !== size) throw new Error(`size differs: ${size} here, ${arrived} in the backup`);
      bytes += size;
    } catch (error) {
      failed.push(`${rel}: ${error.message}`);
    }
  }
  if (failed.length > 0) {
    for (const line of failed) console.error(`  ${line}`);
    throw new Stop(1, `${failed.length} of ${files.length} file(s) did not reach ${target}`);
  }
  console.log(`worktree-backup: ${files.length} file(s), ${bytes} bytes copied to ${target}`);
  for (const rel of files) console.log(`  ${rel}`);
  const clear = args.clear || Boolean(process.env.PASEO_WORKTREE_PATH);
  if (clear && !args.keep && held.length === 0) clearCopied(worktree, target, files);
  return held;
}

try {
  const held = run();
  if (held.length > 0)
    throw new Stop(
      4,
      `${held.length} secret file(s) would be lost with this worktree: ${held.join(', ')}. ` +
        `Keep it until the user has decided what happens to them`,
    );
} catch (error) {
  console.error(`worktree-backup: ${error.message}`);
  process.exitCode = error instanceof Stop ? error.code : 1;
}
