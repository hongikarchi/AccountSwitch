import { posix } from 'node:path';
import { getEnv, posixPathHasFolder, type Env } from '../system/environment.ts';

// SPEC 3.12: how new terminals on macOS find user-scope programs. One block in the shell profile,
// AccountSwitch's alone, holding one line. Pure, so the check and the step read the file the same
// way; the step writes through the file rules of SPEC 3.8.

export const PROFILE_START = '# >>> AccountSwitch PATH >>>';
export const PROFILE_END = '# <<< AccountSwitch PATH <<<';

/**
 * The file the user's login shell reads for a new terminal, or undefined for a shell this code does
 * not know. bash reads only the first of its three that exists, so a new `.bash_profile` must not
 * be put in front of a `.profile` that is there.
 */
export function profileFile(env: Env, home: string, exists: (path: string) => boolean) {
  const shell = posix.basename(getEnv(env, 'SHELL') || '/bin/zsh');
  if (shell === 'zsh') return posix.join(getEnv(env, 'ZDOTDIR') || home, '.zshrc');
  if (shell === 'bash') {
    const files = ['.bash_profile', '.bash_login', '.profile'].map((name) =>
      posix.join(home, name),
    );
    return files.find(exists) ?? files[0];
  }
  return undefined;
}

const LINE = /^export PATH="\$PATH:([^"\n]*)"\s*$/m;

/** The folders AccountSwitch's block names, with `$HOME` filled in. Empty without a block. */
export function profileFolders(text: string | undefined, home: string) {
  if (!text) return [];
  const start = text.indexOf(PROFILE_START);
  const end = text.indexOf(PROFILE_END);
  if (start < 0 || end < start) return [];
  const line = LINE.exec(text.slice(start + PROFILE_START.length, end));
  return (line?.[1] ?? '')
    .split(':')
    .filter(Boolean)
    .map((folder) => folder.replace(/^\$HOME(?=\/|$)/, home));
}

/**
 * The block's one line for these folders. A folder under the home folder is written with `$HOME`.
 * Inside double quotes `$`, a backtick, `"` and `\` mean something to the shell, so a folder with
 * anything but plain characters is refused rather than quoted.
 */
export function profileLine(folders: string[], home: string) {
  const written = folders.map((folder) => {
    const inHome = folder === home || folder.startsWith(`${home}/`);
    const rest = inHome ? folder.slice(home.length) : folder;
    if (!/^[\w./ -]*$/.test(rest) || !posix.isAbsolute(folder))
      throw new Error('PROFILE_FOLDER_UNSAFE');
    return inHome ? `$HOME${rest}` : rest;
  });
  return `export PATH="$PATH:${written.join(':')}"`;
}

/**
 * Whether a new terminal finds this folder: the PATH the engine started with is the login shell's,
 * and the block covers what was added since.
 */
export function onTerminalPath(
  folder: string,
  startPath: string | undefined,
  profile: string | undefined,
  home: string,
) {
  return (
    posixPathHasFolder(startPath, folder) ||
    posixPathHasFolder(profileFolders(profile, home).join(':'), folder)
  );
}
