import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { dataFolder } from './data-folder.ts';

// The data folder is for this user, the system and administrators (SPEC 2.5, ADR-043). On Windows
// `icacls` sets it, by SID: the names are translated.

const system = async (program: string, ...args: string[]) =>
  (
    await promisify(execFile)(`${process.env.SystemRoot}\\System32\\${program}`, args, {
      windowsHide: true,
      timeout: 15_000,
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

/** What Windows has for a path (`/T`: and for all inside), a line each: "D:P(A;OICI;FA;;;SY)…". */
async function permissions(directory: string, ...args: string[]) {
  const list = join(directory, randomUUID() + '.tmp');
  try {
    // With /C it goes on after one it cannot read, and ends with an error.
    await system('icacls.exe', ...args, '/save', list, '/C', '/Q').catch(() => {});
    return readFileSync(list, 'utf16le')
      .split('\r\n')
      .filter((line) => line.startsWith('D:'));
  } catch {
    return [];
  } finally {
    rmSync(list, { force: true });
  }
}

async function keepOnWindows(directory: string, targets: string[], profiles: string) {
  // Each start looks at the folder itself and at the logins. The rest is done only when one of
  // them is not as it should be.
  const [who, logins, ...tops] = await Promise.all([
    system('whoami.exe', '/user', '/fo', 'csv', '/nh'),
    hasLink(profiles) ? [] : permissions(directory, profiles, '/T'),
    ...targets.map((target) => permissions(directory, target)),
  ]);
  const user = /"(S-1-[\d-]+)"\s*$/.exec(who)?.[1];
  if (!user) throw new Error('whoami.exe names no user');
  // Windows writes the built-in administrator as LA, the system as SY and administrators as BA.
  const self = user.endsWith('-500') ? [user, 'LA'] : [user];
  const names = (line: string) => [...line.matchAll(/;;;([^;)]+)/g)].map((entry) => entry[1]);
  const ours = (line: string) =>
    names(line).length > 0 && names(line).every((name) => [...self, 'SY', 'BA'].includes(name));
  /** "P": nothing comes from the folder it is in. */
  const closed = ([line = '']: string[]) =>
    line.startsWith('D:P') && ours(line) && names(line).some((name) => self.includes(name));

  const inside = logins.every(ours);
  for (const [i, target] of targets.entries()) {
    const done = closed(tops[i]);
    if (done && inside) continue;
    const folder = isFolder(target);
    // What is inside first and the folder last, so one found closed at the next start was finished.
    // WebView2 lets its own sandbox into parts of its folder: what it set there stays.
    if (folder)
      await Promise.all(
        readdirSync(target)
          .filter((name) => name !== 'webview')
          .map((name) => inherit(join(target, name))),
      );
    if (done) continue;
    const full = folder ? ':(OI)(CI)F' : ':F';
    const grants = [user, 'S-1-5-18', 'S-1-5-32-544'].map((sid) => `*${sid}${full}`);
    await system('icacls.exe', target, '/reset', '/Q');
    await system('icacls.exe', target, '/inheritance:r', '/grant:r', ...grants, '/Q');
    if (closed(await permissions(directory, target))) continue;
    await system('icacls.exe', target, '/reset', '/Q');
    throw new Error('icacls.exe did not set the permissions');
  }
}

/** Rejects when it could not be done; the folder then stays usable as it was. */
export async function keepToUser(directory: string, launchFile: string) {
  // A folder that ACCOUNTSWITCH_DATA names can hold other things, whose permissions are not the
  // app's to change: there only the logins and the launch link are.
  const whole =
    directory === dataFolder({ ...process.env, ACCOUNTSWITCH_DATA: '' }) ||
    !readdirSync(directory).length;
  const profiles = join(directory, 'profiles');
  mkdirSync(profiles, { recursive: true });
  if (!whole) appendFileSync(launchFile, '', { mode: 0o600 });
  const real = realpathSync.native(directory);
  const targets = whole ? [real] : [profiles, launchFile].filter((path) => !isLink(path));
  if (process.platform !== 'win32')
    for (const target of targets) chmodSync(target, isFolder(target) ? 0o700 : 0o600);
  // A network share knows other accounts than this computer.
  else if (!real.startsWith('\\\\')) await keepOnWindows(directory, targets, profiles);
}
