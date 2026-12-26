// What ego-fill.mjs and ego-save.mjs share: their command line, where ego lite's program is, and
// whether a file was started as a program.

import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The arguments, the same for both. `wrong` says how the program is used and ends it. */
export function parseArgs(argv, wrong) {
  const out = { name: '', host: '', file: '', ego: '', egoArgs: [] };
  const rest = [...argv];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--host') out.host = rest.shift() ?? '';
    else if (arg === '--ego') out.ego = rest.shift() ?? '';
    else if (arg === '--ego-arg') out.egoArgs.push(rest.shift() ?? '');
    else if (!out.name) out.name = arg;
    else if (!out.file) out.file = arg;
    else wrong();
  }
  if (!out.name || !out.host || !out.file) wrong();
  return out;
}

/** ego-browser where its first run puts it, when it is not given. */
export function findEgo() {
  const names = process.platform === 'win32' ? ['ego-browser.exe'] : ['ego-browser'];
  const folders = (process.env.PATH ?? '').split(path.delimiter);
  if (process.platform === 'win32')
    folders.push(
      path.join(
        process.env.ProgramFiles ?? 'C:\\Program Files',
        'Citro Labs',
        'ego lite',
        'Application',
        'Current',
      ),
      path.join(os.homedir(), '.local', 'share', 'ego', 'active_version_dir'),
    );
  else folders.push(path.join(os.homedir(), '.local', 'bin'));
  for (const folder of folders)
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (folder && existsSync(candidate)) return candidate;
    }
  return '';
}

const real = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
/** Run as a program, also through a linked skills folder (Node resolves links for the main file). */
export const isMain = (url) =>
  Boolean(process.argv[1]) && real(process.argv[1]) === real(fileURLToPath(url));
