import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { executable } from '../cli.ts';
import type { CommandRunner } from '../system/command-types.ts';
import { runCommand } from '../system/commands.ts';
import {
  getEnv,
  macEnginePath,
  readWindowsSnapshot,
  rebuildPath,
  setEnginePath,
  type Env,
} from '../system/environment.ts';

// What the checks, and the steps after them, use of this PC. Nothing here writes to it: the refresh
// changes only the engine's own PATH, in memory (SPEC 3.5 step 1).

export interface CheckDeps {
  platform: string;
  run: CommandRunner;
  /** The engine's environment; only PATH is ever replaced. */
  env: Env;
  /**
   * macOS: the PATH the engine started with, the login shell's (SPEC 3.12). The engine's own PATH
   * is rebuilt from it, and it tells what a new terminal already finds.
   */
  startPath?: string;
  /** Told the PATH rebuilt from the registry: a check in its own process passes it to the engine. */
  pathRebuilt?: (path: string) => void;
  home: string;
  exists: (path: string) => boolean;
  /** Names of the folders directly inside a folder; empty when it cannot be read. */
  listFolders: (path: string) => string[];
  /** Names of the files directly inside a folder; empty when it cannot be read. */
  listFiles: (path: string) => string[];
  /** AccountSwitch's data folder, where the AI work settings keep the user's choices (SPEC 3.11). */
  dataDirectory?: string;
  /** Undefined when the file cannot be read. */
  readFile: (path: string) => Buffer | undefined;
  /** The same without holding up the engine: for a project folder, which can be on a slow drive. */
  readFileLater: (path: string) => Promise<Buffer | undefined>;
  executable: (provider: 'claude-cli' | 'codex-cli') => string | undefined;
  /** `DefaultLogin.exclusive('claude-cli', task)`: one at a time with account switches. */
  exclusive: <T>(task: () => Promise<T>) => Promise<T>;
  /** How many commands may run at once. */
  concurrency: number;
  timeouts: { commandMs: number; pipMs: number; mcpLockWaitMs: number; projectsMs: number };
}

export const DEFAULT_TIMEOUTS: CheckDeps['timeouts'] = {
  commandMs: 15000,
  pipMs: 30000,
  mcpLockWaitMs: 60000,
  projectsMs: 5000,
};

/**
 * `existsSync` follows a link, and says false for an app-execution alias in WindowsApps (measured on
 * winget's: `lstat` works, and starting it works). So a link that is there counts as there.
 */
export function pathExists(path: string) {
  if (existsSync(path)) return true;
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function entriesOf(path: string, folders: boolean) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => (folders ? entry.isDirectory() : entry.isFile()))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Names of the files directly inside a folder; empty when it cannot be read. */
export const listFiles = (path: string) => entriesOf(path, false);
/** Names of the folders directly inside a folder; empty when it cannot be read. */
export const listFolders = (path: string) => entriesOf(path, true);

export function realCheckDeps(
  options: Pick<CheckDeps, 'exclusive'> & Partial<CheckDeps>,
): CheckDeps {
  return {
    platform: process.platform,
    run: runCommand,
    env: process.env,
    startPath: getEnv(options.env ?? process.env, 'PATH'),
    home: homedir(),
    exists: pathExists,
    listFolders,
    listFiles,
    readFile: (path) => {
      try {
        return readFileSync(path);
      } catch {
        return undefined;
      }
    },
    readFileLater: (path) => readFile(path).catch(() => undefined),
    executable,
    concurrency: 6,
    timeouts: DEFAULT_TIMEOUTS,
    ...options,
  };
}

/** The engine's PATH on macOS (SPEC 3.12): no command runs, so it can be set at any moment. */
export function refreshMacPath(deps: CheckDeps) {
  setEnginePath(deps.env, macEnginePath(deps.startPath, deps.home));
}

/** Rebuild the engine's PATH from the registry; a failed read keeps the PATH it had. */
export async function refreshEnginePath(deps: CheckDeps) {
  if (deps.platform === 'darwin') {
    refreshMacPath(deps);
    return { snapshot: undefined, refreshed: true };
  }
  const snapshot = await readWindowsSnapshot(deps.run, deps.env, deps.home);
  const path = snapshot && rebuildPath(snapshot, deps.env, deps.home);
  if (path) {
    setEnginePath(deps.env, path);
    deps.pathRebuilt?.(path);
  }
  return { snapshot, refreshed: !!path };
}
