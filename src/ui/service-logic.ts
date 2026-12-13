import { z } from 'zod';

// The connections of the 키 tab (SPEC 8.6, 8.7; DESIGN 5.8), the parts without React. The page
// gets a state, an account name and, while a sign-in runs, a code or a browser address; never a
// token.

const job = z.object({
  state: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  code: z.string().optional(),
  copied: z.boolean().optional(),
  url: z.string().optional(),
  expiresAt: z.string().optional(),
  reason: z.string().optional(),
});
const status = z.object({
  state: z.enum(['missing', 'disconnected', 'connected', 'expired', 'unknown']),
  login: z.string().optional(),
  reason: z.string().optional(),
  job: job.optional(),
  /** GitHub only (SPEC 8.6): a git setting is missing on this PC. */
  git: z.literal('incomplete').optional(),
});
export type ServiceStatus = z.infer<typeof status>;

export function parseService(data: unknown): ServiceStatus {
  return status.parse(data);
}

export const running = (value?: ServiceStatus) => value?.job?.state === 'running';

/** The text at the right of the row; `missing`: what it says when the CLI is not there. */
export function stateText(value: ServiceStatus, missing: string) {
  const named = !!value.login;
  switch (value.state) {
    case 'missing':
      return missing;
    case 'disconnected':
      return '연결 안 됨';
    case 'connected':
      return named ? '연결됨: ' : '연결됨';
    case 'expired':
      return named ? '다시 연결해야 해요: ' : '다시 연결해야 해요';
    default:
      return '확인하지 못했어요';
  }
}

/** Which button the row offers: 연결 when there is no login to sign out, else 연결 끊기. */
export function action(value: ServiceStatus): 'connect' | 'disconnect' | 'none' {
  if (value.state === 'missing' || running(value)) return 'none';
  if (value.state === 'connected') return 'disconnect';
  // An expired login with no name (wrangler, vercel) is simply signed in again.
  if (value.state === 'expired') return value.login ? 'disconnect' : 'connect';
  if (value.state === 'unknown' && value.login) return 'disconnect';
  return 'connect';
}

/** m:ss left until the sign-in ends. */
export function remaining(expiresAt: string | undefined, now = Date.now()) {
  if (!expiresAt) return '';
  const seconds = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** What one row says; the engine route is `/api/v1/<id>`. */
export interface ServiceView {
  id: 'github' | 'cloudflare' | 'vercel';
  title: string;
  line: string;
  missingLine: string;
  missingState: string;
  /** A fixed page opened in the 연결 click itself, before the engine starts the sign-in. */
  openFirst?: string;
  /** The service's sign-up page, linked while the row offers 연결 (GitHub, SPEC 8.6). */
  signup?: string;
  /** The panel's heading while the sign-in runs. */
  waitTitle: string;
  /** Under the panel before the code or the address arrives. */
  waitNote: string;
  /** Under the 연결 끊기 confirmation. */
  confirmNote: string;
}

/** GitHub's own page for the one-time code; fixed, never taken from gh's output. */
export const DEVICE_URL = 'https://github.com/login/device';
/** GitHub's sign-up page; the user signs up there themselves. */
export const SIGNUP_URL = 'https://github.com/signup';

export const SERVICES: ServiceView[] = [
  {
    id: 'github',
    title: 'GitHub 연결',
    line: 'Claude가 GitHub에 올리고 받을 때 쓰는 로그인이에요. 토큰은 GitHub 프로그램(gh)이 보관하고 AccountSwitch에는 저장하지 않아요.',
    missingLine: 'GitHub 프로그램(gh)이 없어요. 설치 탭의 기본 항목에서 먼저 설치하세요.',
    missingState: 'gh 없음',
    openFirst: DEVICE_URL,
    signup: SIGNUP_URL,
    waitTitle: '브라우저에 이 코드를 붙여 넣고 승인하세요',
    waitNote: '코드를 받는 중…',
    confirmNote:
      '이 PC의 GitHub 로그인만 지워요. GitHub 사이트의 승인까지 거두려면 GitHub 설정의 Applications에서 GitHub CLI를 지우세요.',
  },
  {
    id: 'cloudflare',
    title: 'Cloudflare 연결',
    line: 'Claude가 웹페이지와 간단한 서버를 Cloudflare에 올릴 때 쓰는 로그인이에요. 토큰은 Cloudflare 프로그램(wrangler)이 보관하고 AccountSwitch에는 저장하지 않아요.',
    missingLine: 'Cloudflare 프로그램(wrangler)이 없어요. 설치 탭의 기본 항목에서 먼저 설치하세요.',
    missingState: 'wrangler 없음',
    waitTitle: '열린 브라우저에서 Cloudflare에 로그인하고 허용을 누르세요',
    waitNote: '브라우저를 여는 중…',
    confirmNote: '이 PC의 Cloudflare 로그인을 지워요. 다시 쓰려면 연결을 한 번 더 누르면 돼요.',
  },
  {
    id: 'vercel',
    title: 'Vercel 연결',
    line: 'Claude가 웹 앱을 Vercel에 올릴 때 쓰는 로그인이에요. 토큰은 Vercel 프로그램(vercel)이 보관하고 AccountSwitch에는 저장하지 않아요.',
    missingLine: 'Vercel 프로그램(vercel)이 없어요. 설치 탭의 기본 항목에서 먼저 설치하세요.',
    missingState: 'vercel 없음',
    waitTitle: '열린 브라우저에 이 코드가 보이면 승인하세요',
    waitNote: '브라우저를 여는 중…',
    confirmNote: '이 PC의 Vercel 로그인을 지워요. 다시 쓰려면 연결을 한 번 더 누르면 돼요.',
  },
];
