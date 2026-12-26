import type { CommandRunner } from '../system/command-types.ts';
import type { Env } from '../system/environment.ts';

// What the checks, and the steps after them, use of this PC. checks.ts puts the real one together.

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
