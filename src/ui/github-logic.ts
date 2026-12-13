import { z } from 'zod';

// GitHub 연결 (SPEC 8.6, DESIGN 5.8), the parts without React. The page gets a state, a login
// name and, while a sign-in runs, the one-time code; never a token.

/** GitHub's own page for the one-time code; fixed, never taken from gh's output. */
export const DEVICE_URL = 'https://github.com/login/device';

const job = z.object({
  state: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  code: z.string().optional(),
  copied: z.boolean().optional(),
  expiresAt: z.string().optional(),
  reason: z.string().optional(),
});
const status = z.object({
  state: z.enum(['missing', 'disconnected', 'connected', 'expired', 'unknown']),
  login: z.string().optional(),
  reason: z.string().optional(),
  job: job.optional(),
});
export type GitHubStatus = z.infer<typeof status>;

export function parseGitHub(data: unknown): GitHubStatus {
  return status.parse(data);
}

export const running = (value?: GitHubStatus) => value?.job?.state === 'running';

/** The text at the right of the row. */
export function stateText(value: GitHubStatus) {
  switch (value.state) {
    case 'missing':
      return 'gh 없음';
    case 'disconnected':
      return '연결 안 됨';
    case 'connected':
      return '연결됨: ';
    case 'expired':
      return '다시 연결해야 해요: ';
    default:
      return '확인하지 못했어요';
  }
}

/** Which button the row offers: 연결 when there is no login to sign out, else 연결 끊기. */
export function action(value: GitHubStatus): 'connect' | 'disconnect' | 'none' {
  if (value.state === 'missing' || running(value)) return 'none';
  if (value.state === 'connected' || value.state === 'expired') return 'disconnect';
  if (value.state === 'unknown' && value.login) return 'disconnect';
  return 'connect';
}

/** m:ss left until the code expires. */
export function remaining(expiresAt: string | undefined, now = Date.now()) {
  if (!expiresAt) return '';
  const seconds = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
