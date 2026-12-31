// What the checks of the setup see of a computer: this one, but for what a test puts in its place.
// Nothing can start here: a test that has commands brings its own `run`.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';

/** A variable as Windows finds it, in any letter case. */
export const variable = (env, name) =>
  env[Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase())];

/** Also a link that leads nowhere is there: so an alias of the Store looks. */
const exists = (path) => {
  try {
    return !!lstatSync(path);
  } catch {
    return false;
  }
};
const namesIn = (kind) => (path) => {
  try {
    const entries = readdirSync(path, { withFileTypes: true });
    return entries.filter((entry) => entry[kind]()).map(({ name }) => name);
  } catch {
    return [];
  }
};
const readFile = (path) => {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
};

export const checkDeps = (deps) => ({
  platform: process.platform,
  env: process.env,
  startPath: variable(deps.env ?? process.env, 'PATH'),
  home: homedir(),
  exists,
  listFolders: namesIn('isDirectory'),
  listFiles: namesIn('isFile'),
  readFile,
  readFileLater: async (path) => readFile(path),
  executable: () => undefined,
  concurrency: 6,
  timeouts: { commandMs: 15_000, pipMs: 30_000, mcpLockWaitMs: 60_000, projectsMs: 5000 },
  ...deps,
});
