import { join } from 'node:path';
import type { CheckDeps } from './check-deps.ts';
import type { CommandRequest, CommandResult } from '../system/command-types.ts';
import { findProgram, getEnv } from '../system/environment.ts';
import { paseoCli, type PaseoCli } from '../system/paseo-cli.ts';
import type { AiReader, PaseoState } from './ai-settings.ts';
import { DEFAULT_PREFS, parsePrefs, PREFS_FILE, type AiPrefs } from './ai-settings-prefs.ts';

// SPEC 3.11: what the AI work settings need from this PC: the saved choices, Codex CLI, and
// Paseo's config through Paseo's own CLI. Shared by the check, the step and the plan route.

const PASEO_TIMEOUT_MS = 30_000;

/** The config Paseo has set, from `paseo daemon config get --json`; read only. */
async function readPaseo(
  cli: PaseoCli | undefined,
  run: (
    request: Omit<CommandRequest, 'timeoutMs'> & { timeoutMs?: number },
  ) => Promise<CommandResult>,
): Promise<PaseoState> {
  if (!cli) return { kind: 'missing' };
  const request = cli(['daemon', 'config', 'get', '--json']);
  const result = await run({ ...request, timeoutMs: PASEO_TIMEOUT_MS });
  if (result.code !== 0) return { kind: 'unreadable' };
  try {
    const answer = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))) as {
      value?: unknown;
    };
    const value = answer.value;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { kind: 'ok', config: value as Record<string, unknown> }
      : { kind: 'unreadable' };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** `PASEO_HOME`, when set, moves Paseo's config like it moves Paseo. */
export const paseoHome = (deps: Pick<CheckDeps, 'env'>) =>
  getEnv(deps.env, 'PASEO_HOME') || undefined;

/**
 * The data folder is a folder of the computer the engine runs on, so its path is joined the way
 * that computer joins paths, as the step and the save do (`node:path`'s own `join`).
 */
export function readPrefs(deps: Pick<CheckDeps, 'readFile' | 'dataDirectory'>): AiPrefs {
  if (!deps.dataDirectory) return { ...DEFAULT_PREFS };
  return parsePrefs(deps.readFile(join(deps.dataDirectory, PREFS_FILE)));
}

/** A `node` that Claude Code finds, for our hook. */
export const nodeThere = ({ env, exists, platform }: CheckDeps) =>
  !!findProgram('node', [], env, exists, platform);

/** The plan's view of this PC. */
export async function aiReader(
  deps: CheckDeps,
  run: Parameters<typeof readPaseo>[1],
): Promise<AiReader> {
  return {
    platform: deps.platform,
    home: deps.home,
    read: deps.readFile,
    exists: deps.exists,
    codex: !!deps.executable('codex-cli'),
    node: nodeThere(deps),
    paseo: await readPaseo(paseoCli(deps), run),
  };
}
