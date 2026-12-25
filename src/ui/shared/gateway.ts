import { z } from 'zod';
import { RESERVED_NAME_MESSAGE } from '../keys/secrets-logic.ts';

// The local server answers errors as {code}; the page shows them in Korean.
export const errors: Record<string, string> = {
  NETWORK_UNAVAILABLE: 'AccountSwitch에 연결하지 못했습니다. 프로그램이 켜져 있는지 확인하세요.',
  UNAUTHORIZED: '세션이 끝났습니다. AccountSwitch를 다시 실행하세요.',
  CLI_UNAVAILABLE: 'CLI를 찾지 못했습니다. Claude Code나 Codex CLI를 먼저 설치하세요.',
  SUBSCRIPTION_LOGIN_REQUIRED: '이 계정은 아직 로그인하지 않았습니다. 먼저 로그인하세요.',
  PROFILE_IN_USE: '이 서비스의 로그인이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  PROFILE_LOGIN_IN_PROGRESS: '로그인이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  PROFILE_LOGOUT_REQUIRED: '먼저 이 계정을 로그아웃하세요.',
  PROFILE_CLEANUP_FAILED: '계정 폴더를 정리하지 못했습니다. 계정은 목록에 남아 있습니다.',
  PROFILE_LIMIT: '계정은 서비스마다 합쳐 30개까지 추가할 수 있습니다.',
  PROFILE_PATH_INVALID: '계정 폴더가 올바르지 않습니다.',
  PROFILE_ACTIVE: '사용 중인 계정입니다. 먼저 다른 계정을 사용으로 바꾼 뒤 다시 시도하세요.',
  KEYCHAIN_UNAVAILABLE:
    '키체인을 읽거나 쓰지 못했습니다. 로그인 키체인이 잠겨 있지 않은지 확인하세요.',
  CLI_LOCK_TIMEOUT: 'Claude Code가 로그인을 갱신하는 중입니다. 잠시 후 다시 시도하세요.',
  CODEX_KEYRING:
    'Codex CLI 설정(config.toml의 cli_auth_credentials_store) 때문에 로그인을 바꿀 수 없습니다.',
  DEFAULT_LOGIN_UNREADABLE: '로그인 파일을 읽지 못해 기본 로그인을 바꾸지 않았습니다.',
  DEFAULT_LOGIN_LOCKED:
    '기본 로그인 파일을 쓰지 못했습니다. 그 파일을 연 프로그램을 닫고 다시 시도하세요.',
  LOGIN_NOT_WAITING: '지금은 코드를 받을 수 없습니다. 로그인을 다시 시작하세요.',
  INVALID_INPUT: '입력이 올바르지 않습니다.',
  SECRET_NAME_INVALID: '이름은 영문 대문자로 시작하고 대문자, 숫자, _만 씁니다.',
  SECRET_NAME_RESERVED: RESERVED_NAME_MESSAGE,
  SECRET_SITE_INVALID: '사이트 주소는 https://로 시작하는 주소여야 합니다.',
  SECRET_SITE_RESERVED: RESERVED_NAME_MESSAGE,
  GH_UNAVAILABLE: 'GitHub 프로그램(gh)이 없습니다. 설치 탭의 기본 항목에서 먼저 설치하세요.',
  GH_TOO_OLD:
    'GitHub 프로그램(gh)이 오래된 버전입니다. gh를 최신 버전으로 바꾼 뒤 다시 시도하세요.',
  GITHUB_BUSY: 'GitHub 연결이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  GITHUB_NOT_CONNECTED: '이미 연결이 끊겨 있습니다.',
  GITHUB_LOGIN_FAILED: 'GitHub에 연결하지 못했습니다. 연결을 다시 누르세요.',
  GITHUB_LOGIN_TIMEOUT: '15분 안에 승인하지 않아 코드가 만료됐습니다. 연결을 다시 누르세요.',
  GITHUB_LOGOUT_FAILED: 'GitHub 연결을 끊지 못했습니다. 잠시 후 다시 시도하세요.',
  GITHUB_STATUS_FAILED: 'GitHub 연결 상태를 확인하지 못했습니다. 인터넷 연결을 확인하세요.',
  GIT_UNAVAILABLE: 'git이 없습니다. 설치 탭의 기본 항목에서 먼저 설치하세요.',
  GIT_SETUP_FAILED: 'git 설정을 채우지 못했습니다. 잠시 후 다시 시도하세요.',
  WRANGLER_UNAVAILABLE:
    'Cloudflare 프로그램(wrangler)이 없습니다. 설치 탭의 기본 항목에서 먼저 설치하세요.',
  CLOUDFLARE_BUSY: 'Cloudflare 연결이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  CLOUDFLARE_NOT_CONNECTED: '이미 연결이 끊겨 있습니다.',
  CLOUDFLARE_LOGIN_FAILED: 'Cloudflare에 연결하지 못했습니다. 연결을 다시 누르세요.',
  CLOUDFLARE_LOGIN_TIMEOUT: '2분 안에 허용하지 않아 로그인이 끝났습니다. 연결을 다시 누르세요.',
  CLOUDFLARE_PORT_BUSY:
    '다른 프로그램이 로그인에 필요한 8976번 포트를 쓰고 있습니다. 열려 있는 wrangler 로그인을 끝낸 뒤 다시 시도하세요.',
  CLOUDFLARE_LOGOUT_FAILED: 'Cloudflare 연결을 끊지 못했습니다. 잠시 후 다시 시도하세요.',
  CLOUDFLARE_STATUS_FAILED: 'Cloudflare 연결 상태를 확인하지 못했습니다. 인터넷 연결을 확인하세요.',
  VERCEL_UNAVAILABLE:
    'Vercel 프로그램(vercel)이 없습니다. 설치 탭의 기본 항목에서 먼저 설치하세요.',
  VERCEL_BUSY: 'Vercel 연결이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  VERCEL_NOT_CONNECTED: '이미 연결이 끊겨 있습니다.',
  VERCEL_LOGIN_FAILED: 'Vercel에 연결하지 못했습니다. 연결을 다시 누르세요.',
  VERCEL_LOGIN_TIMEOUT: '승인하지 않아 코드가 만료됐습니다. 연결을 다시 누르세요.',
  VERCEL_LOGOUT_FAILED: 'Vercel 연결을 끊지 못했습니다. 잠시 후 다시 시도하세요.',
  VERCEL_STATUS_FAILED: 'Vercel 연결 상태를 확인하지 못했습니다. 인터넷 연결을 확인하세요.',
  SECRET_VALUE_INVALID: '값이 비어 있거나 너무 길거나 줄바꿈이 들어 있습니다.',
  SECRET_KIND_FIXED: '이 항목은 종류를 바꿀 수 없습니다.',
  SECRET_NOT_FOUND: '이미 지워진 항목입니다.',
  SECRET_STORE_UNREADABLE:
    '저장 파일을 읽지 못했습니다. 파일을 덮어쓰지 않았습니다. AccountSwitch 데이터 폴더의 secrets.json을 확인하세요.',
  SECRET_STORE_LOCKED:
    '저장된 값을 이 사용자로는 열 수 없습니다. 항목을 모두 지운 뒤 다시 입력하세요.',
  SECRET_STORE_UNAVAILABLE: '이 PC에서는 값을 잠가 저장할 수 없습니다. 저장하지 않았습니다.',
  SETUP_RUN_ACTIVE: '설치가 진행 중입니다. 끝난 뒤 다시 누르세요.',
  QUESTION_NEWS_NOT_INSTALLED: 'AI 작업 설정을 먼저 설치한 뒤 켜세요.',
  QUESTION_NEWS_CLAUDE_OLD: 'Claude Code 2.1.335 이상이 필요합니다. 새 버전으로 바꾼 뒤 켜세요.',
  QUESTION_NEWS_SETTINGS_UNREADABLE:
    'Claude 설정 파일(settings.json)을 읽을 수 없어 그대로 두었습니다. 파일 내용을 확인하세요.',
  QUESTION_NEWS_SETTINGS_BUSY:
    '다른 프로그램이 Claude 설정 파일을 바꾸고 있습니다. 잠시 후 다시 누르세요.',
  REPORT_ADDRESS_INVALID: '주소는 https://로 시작하는 주소여야 합니다.',
  REPORT_COMPUTER_INVALID: '컴퓨터 이름은 40자까지이고 @는 쓸 수 없습니다.',
  REPORT_CODE_REFUSED:
    '코드가 틀렸거나, 이미 썼거나, 10분이 지났습니다. 새 코드를 만들어 넣으세요.',
  REPORT_TOO_MANY_TRIES: '틀린 코드를 여러 번 넣어 잠시 막혔습니다. 조금 뒤에 다시 하세요.',
  REPORT_ADDRESS_MOVED: '다른 주소로 넘기는 주소라 연결하지 않았습니다. 주소를 확인하세요.',
  REPORT_NO_RECEIVER: '이 주소에 연결하지 못했습니다. 주소와 인터넷 연결을 확인하세요.',
};
export async function api(path: string, method = 'GET', data?: unknown): Promise<unknown> {
  let response;
  try {
    response = await fetch('api/v1' + path, {
      method,
      headers: data ? { 'Content-Type': 'application/json' } : {},
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch {
    throw new Error(errors.NETWORK_UNAVAILABLE);
  }
  const result: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = z.object({ code: z.string() }).safeParse(result).data?.code ?? 'REQUEST_FAILED';
    throw Object.assign(new Error(errors[code] ?? code), { code });
  }
  return result;
}
/** Sign the page in with the token of its launch link, then forget the token. */
export async function connect() {
  const token = location.hash.slice(1);
  if (!token) return;
  await api('/session', 'POST', { token });
  history.replaceState(null, '', location.pathname + location.search);
}
