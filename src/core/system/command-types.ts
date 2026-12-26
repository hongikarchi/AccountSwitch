// Every program the setup code starts goes through a CommandRunner, so tests use fakes.

export interface CommandRequest {
  program: string;
  args: string[];
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Aborting kills this command's own process tree, by its process id, and nothing else. */
  signal?: AbortSignal;
}
export interface CommandResult {
  /** Exit code; null when it timed out or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Why it never started (`ENOENT`, `UNSAFE_SHIM`, ...). */
  spawnError?: string;
  /** `signal` stopped it. */
  cancelled?: boolean;
}
export type CommandRunner = (request: CommandRequest) => Promise<CommandResult>;
