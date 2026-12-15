import { z } from 'zod';

// The 키 tab (SPEC 8.5, DESIGN 5.8), the parts without React. The page never receives a
// value: rows carry names, states and at most the last characters of a long key. A draft holds
// what the user types until 저장, and is dropped after it.

const row = z.object({
  name: z.string(),
  kind: z.enum(['key', 'login']),
  known: z.boolean(),
  title: z.string(),
  description: z.string(),
  url: z.string().optional(),
  site: z.string().optional(),
  stored: z.boolean(),
  hint: z.string().optional(),
  updatedAt: z.string().optional(),
});
const list = z.object({
  supported: z.boolean(),
  error: z.string().optional(),
  entries: z.array(row),
});
export type SecretRow = z.infer<typeof row>;
export type SecretList = z.infer<typeof list>;
export type SecretKind = SecretRow['kind'];

export function parseSecrets(data: unknown): SecretList {
  return list.parse(data);
}

/** The same rule as the engine's (`checkName` in src/core/secret-store.ts). */
const NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const RESERVED = [
  'ANTHROPIC_',
  'CLAUDE_',
  'OPENAI_',
  'CODEX_',
  'GITHUB_',
  'GH_',
  'CLOUDFLARE_',
  'CF_',
  'VERCEL_',
  'ACCOUNTSWITCH_',
];
/**
 * A Cloudflare deploy token of one account, allowed despite the prefix: the same rule as
 * `CLOUDFLARE_TOKEN_NAME` in src/core/secret-store.ts (#209).
 */
export const CLOUDFLARE_TOKEN_NAME = /^CLOUDFLARE_API_TOKEN_([A-Z0-9][A-Z0-9_]{0,42})$/;
export const CLOUDFLARE_TOKEN_PREFIX = 'CLOUDFLARE_API_TOKEN_';
export const isCloudflareToken = (name: string) => CLOUDFLARE_TOKEN_NAME.test(name);

/**
 * The refusal of a reserved name or site, the same on the page and from the engine
 * (`SECRET_NAME_RESERVED`, `SECRET_SITE_RESERVED` in gateway.ts). It replaces the standing warning
 * the tab once had (SPEC 8.5, #206).
 */
export const RESERVED_NAME_MESSAGE =
  'Claude·ChatGPT·GitHub·Cloudflare·Vercel·AccountSwitch 계정은 여기에 넣지 않습니다. GitHub·Cloudflare·Vercel은 위의 연결을 쓰세요.';

/** Why a typed name cannot be used, in Korean; empty when it can. */
export function nameProblem(name: string, taken: readonly string[]) {
  if (!name) return '';
  if (!NAME_PATTERN.test(name))
    return '이름은 영문 대문자로 시작하고 대문자, 숫자, _만 쓸 수 있습니다.';
  if (!isCloudflareToken(name) && RESERVED.some((prefix) => name.startsWith(prefix)))
    return RESERVED_NAME_MESSAGE;
  if (taken.includes(name)) return '같은 이름이 이미 있습니다.';
  return '';
}

export interface Draft {
  name: string;
  description: string;
  value: string;
  site: string;
  id: string;
  password: string;
}

export const emptyDraft = (site = ''): Draft => ({
  name: '',
  description: '',
  value: '',
  site,
  id: '',
  password: '',
});

const filled = (text: string) => text.trim().length > 0;

/** Whether 저장 can be pressed: every field of the kind filled. Saving a login is the consent. */
export function canSave(kind: SecretKind, draft: Draft, adding: boolean, taken: readonly string[]) {
  if (adding && (!filled(draft.name) || nameProblem(draft.name, taken))) return false;
  if (kind === 'key') return filled(draft.value);
  return filled(draft.site) && filled(draft.id) && draft.password.length > 0;
}

/** The body of `POST /api/v1/secrets`. */
export function saveRequest(kind: SecretKind, draft: Draft, existing?: SecretRow) {
  const name = existing?.name ?? draft.name;
  const description = existing ? undefined : draft.description.trim() || undefined;
  return kind === 'key'
    ? { name, kind, ...(description ? { description } : {}), value: draft.value }
    : {
        name,
        kind,
        ...(description ? { description } : {}),
        site: draft.site.trim(),
        id: draft.id,
        password: draft.password,
      };
}

/**
 * A row's title, and the code name and description behind it. A part that would only repeat the
 * title is left out, so the user's own entry without a description shows its name once.
 */
export function rowLines(entry: SecretRow) {
  return {
    // Under "Cloudflare 배포" the account's label says it all (DESIGN 5.8).
    title: CLOUDFLARE_TOKEN_NAME.exec(entry.name)?.[1] ?? entry.title,
    code: entry.title === entry.name ? '' : entry.name,
    description: entry.description === entry.title ? '' : entry.description,
  };
}

/**
 * The row's tooltip: the whole title, which the row may cut, then the code name, the description and
 * a login's site (SPEC 8.5, DESIGN 5.8).
 */
export function rowTooltip(entry: SecretRow) {
  const lines = rowLines(entry);
  return [entry.title, lines.code, lines.description, entry.site].filter(Boolean).join('\n');
}

/** The state at the right of a row: the label of its check, or of nothing to see (DESIGN 5.8). */
export function stateText(entry: SecretRow) {
  if (!entry.stored) return '비어 있음';
  return entry.hint ? `저장됨 ····${entry.hint}` : '저장됨';
}

export const KIND_TITLES: Record<SecretKind, string> = {
  key: 'API 키',
  login: '사이트 로그인',
};

/** The Cloudflare part's add form: the account's label, upper-cased as it is typed (#209). */
export function cloudflareLabel(typed: string) {
  return typed.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

/** Why a typed account label cannot be used, in Korean; empty when it can. */
export function cloudflareLabelProblem(label: string, taken: readonly string[]) {
  if (!label) return '';
  if (!isCloudflareToken(CLOUDFLARE_TOKEN_PREFIX + label))
    return '계정 이름은 영문 대문자나 숫자로 시작하고 43글자까지 쓸 수 있습니다.';
  if (taken.includes(CLOUDFLARE_TOKEN_PREFIX + label)) return '그 계정의 토큰이 이미 있습니다.';
  return '';
}
