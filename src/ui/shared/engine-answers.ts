import type { RunProgress } from '../../core/setup/types.ts';

export const REQUEST_FAILED_MESSAGE = '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.';

/** A failure's sentence: the page's own Korean for a known code, never a bare code. */
export function failureMessage(error: unknown, known: Record<string, string>) {
  if (!(error instanceof Error)) return REQUEST_FAILED_MESSAGE;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === 'string' && !(code in known)) return REQUEST_FAILED_MESSAGE;
  return error.message || REQUEST_FAILED_MESSAGE;
}

// The page trusts the shape of src/core/setup/types.ts, but an answer that is not that shape at all
// must end in the error state, not in a crash inside a render.
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function parseRun(value: unknown): RunProgress | null {
  const run = isRecord(value) ? value.run : undefined;
  if (run === null) return null;
  if (!isRecord(run) || !Array.isArray(run.items)) throw new Error(REQUEST_FAILED_MESSAGE);
  return run as unknown as RunProgress;
}
