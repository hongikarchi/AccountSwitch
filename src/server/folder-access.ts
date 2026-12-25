import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { dataFolder } from './data-folder.ts';

// The data folder is for this user, the system and administrators (SPEC 2.5, ADR-043). On Windows
// `icacls` sets it, by SID: the names are translated.

const system = async (program: string, ...args: string[]) =>
  (
    await promisify(execFile)(`${process.env.SystemRoot}\\System32\\${program}`, args, {
      windowsHide: true,
      // Long, because a slow computer goes on while the app runs (main.ts waits three seconds).
      timeout: 600_000,
    })
  ).stdout;
const isLink = (path: string) => lstatSync(path).isSymbolicLink();
const isFolder = (path: string) => lstatSync(path).isDirectory();
/** Whether there is a link anywhere inside, or a folder that cannot be looked into. */
function hasLink(folder: string): boolean {
  try {
    return readdirSync(folder, { withFileTypes: true }).some(
      (entry) =>
        entry.isSymbolicLink() || (entry.isDirectory() && hasLink(join(folder, entry.name))),
    );
  } catch {
    return true;
  }
}

/**
 * Gives a path, and all inside it, the permissions of the folder it is in and nothing else. For a
 * folder `/T` does that at once, but it goes through a link and changes what is there, so a folder
 * with a link is taken entry by entry. (For a file `/T` means every file of that name below.)
 */
async function inherit(path: string): Promise<void> {
  // One that is gone or cannot be changed does not keep the others from it.
  try {
    if (isLink(path)) return;
    const folder = isFolder(path);
    const linked = folder && hasLink(path);
    const all = folder && !linked ? ['/T'] : [];
    await system('icacls.exe', path, '/reset', '/C', '/Q', ...all).catch(() => {});
    if (linked) for (const name of readdirSync(path)) await inherit(join(path, name));
  } catch {}
}

/** What Windows has for a path (`/T`: and for all inside): ["profiles\\x", "D:P(A;OICI;FA;;;SY)…"]. */
async function permissions(directory: string, ...args: string[]): Promise<[string, string][]> {
  const list = join(directory, randomUUID() + '.tmp');
  try {
    // With /C it goes on after one it cannot read, and ends with an error.
    await system('icacls.exe', ...args, '/save', list, '/C', '/Q').catch(() => {});
    const lines = readFileSync(list, 'utf16le').split('\r\n');
    return lines.flatMap((line, i) => (line.startsWith('D:') ? [[lines[i - 1], line]] : []));
  } catch {
    return [];
  } finally {
    rmSync(list, { force: true });
  }
}

async function keepOnWindows(directory: string, targets: string[], profiles: string) {
  const look = () =>
    Promise.all([
      hasLink(profiles) ? [] : permissions(directory, profiles, '/T'),
      ...targets.map((target) => permissions(directory, target)),
    ]);
  // Each start looks at the folder itself and at the logins. The rest is done only when one of
  // them is not as it should be.
  const [who, [logins, ...tops]] = await Promise.all([
    system('whoami.exe', '/user', '/fo', 'csv', '/nh'),
    look(),
  ]);
  const user = /"(S-1-[\d-]+)"\s*$/.exec(who)?.[1];
  if (!user) throw new Error('whoami.exe names no user');
  // Windows writes the built-in administrator as LA, the system as SY and administrators as BA.
  const self = user.endsWith('-500') ? [user, 'LA'] : [user];
  const names = (line: string) => [...line.matchAll(/;;;([^;)]+)/g)].map((entry) => entry[1]);
  const others = (line: string) =>
    names(line).filter((name) => ![...self, 'SY', 'BA'].includes(name));
  const ours = ([, line]: [string, string]) => names(line).length > 0 && !others(line).length;
  /** "P": nothing comes from the folder it is in. */
  const closed = ([top]: [string, string][]) =>
    !!top && top[1].startsWith('D:P') && ours(top) && names(top[1]).some((n) => self.includes(n));

  const inside = logins.every(ours);
  if (inside && tops.every(closed)) return;
  for (const [i, target] of targets.entries()) {
    const done = closed(tops[i]);
    const folder = isFolder(target);
    const grant = (sid: string) => `*${sid}${folder ? ':(OI)(CI)F' : ':F'}`;
    // WebView2 lets its own sandbox into parts of its folder: what it set there stays.
    const follow = () =>
      Promise.all(
        (folder ? readdirSync(target) : [])
          .filter((name) => name !== 'webview')
          .map((name) => inherit(join(target, name))),
      );
    // The user first, so that no step after it can take the user's access away: the folder can be
    // somebody else's.
    if (!done) await system('icacls.exe', target, '/grant', grant(user), '/Q');
    // What is inside next and the folder last, so a start that was cut off is done again.
    await follow();
    if (done) continue;
    const grants = [user, 'S-1-5-18', 'S-1-5-32-544'].map(grant);
    await system('icacls.exe', target, '/inheritance:r', '/grant:r', ...grants, '/Q');
    // What is left are entries of the folder's own. icacls takes the letters for a SID too. One at a
    // time: with one it does not know, such as an account of an earlier Windows, it removes none.
    const left = (await permissions(directory, target)).flatMap(([, line]) => others(line));
    for (const name of left)
      await system('icacls.exe', target, '/remove', '*' + name, '/Q').catch(() => {});
    // Once more, for what was made in the folder just before it was closed.
    await follow();
  }

  const [after, ...now] = await look();
  const open = [
    ...targets.filter((_, i) => !closed(now[i])).map((target) => basename(target)),
    ...after.filter((entry) => !ours(entry)).map(([path]) => path.split('\\', 2).join('\\')),
  ];
  if (open.length) throw new Error('Not set: ' + [...new Set(open)].join(', '));
}

/** Rejects when something could not be set; the folder is usable all the same. */
export async function keepToUser(directory: string, launchFile: string) {
  // A folder that ACCOUNTSWITCH_DATA names, or a link in the usual place leads to, can hold other
  // things, whose permissions are not the app's to change: there only the logins and the launch
  // link are.
  const real = realpathSync.native(directory);
  const usual = resolve(dataFolder({ ...process.env, ACCOUNTSWITCH_DATA: '' }));
  const whole =
    !readdirSync(directory).length ||
    (existsSync(usual) && !isLink(usual) && realpathSync.native(usual) === real);
  const profiles = join(directory, 'profiles');
  mkdirSync(profiles, { recursive: true });
  if (!whole) appendFileSync(launchFile, '', { mode: 0o600 });
  const targets = whole ? [real] : [profiles, launchFile].filter((path) => !isLink(path));
  if (process.platform !== 'win32')
    for (const target of targets) chmodSync(target, isFolder(target) ? 0o700 : 0o600);
  // A network share knows other accounts than this computer.
  else if (!real.startsWith('\\\\')) await keepOnWindows(directory, targets, profiles);
}
