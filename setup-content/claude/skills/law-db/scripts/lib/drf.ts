// The 법제처 DRF (Open API) client. The caller passes the OC (LAW_OC) it read; this module never
// puts it into a log line or an error message (redact).
//
// Rules learned in real use (the older engine's fetch_law.js, following korean-law-mcp (MIT)):
//   1. Without a Referer the API answers "사용자 정보 검증에 실패" even with a valid OC.
//   2. Node's default User-Agent is blocked as a bot, so a browser's is sent.
//   3. Bursts of calls get a 404 now and then that heals in seconds: 404, 429, 5xx and empty
//      answers are retried, and calls are spaced.
//   4. lawService by ID can stay on an old promulgation (one law sat two years behind). Bodies are
//      fetched by the 일련번호 (MST) of the newest in-force search hit; future-effective text only
//      comes through target=eflaw with efYd.
// Every HTTP attempt, retries included, is taken from the daily budget first (budget.ts).

import type { Budget } from './budget.ts';

/** eflaw: laws listed per effective date, staged and future versions included. */
export type DrfTarget = 'law' | 'eflaw' | 'ordin' | 'admrul';

export interface DrfClientOptions {
  oc: string;
  budget: Budget;
  base?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  /** Least gap between calls (ms). */
  minIntervalMs?: number;
  timeoutMs?: number;
}

export interface SearchHit {
  name: string;
  /** 법령ID, 자치법규ID or 행정규칙ID */
  sourceId: string;
  /** 법령일련번호 (MST), 자치법규일련번호 or 행정규칙일련번호 */
  mst: string;
  effective: string;
  promulgated: string;
  promulgationNo: string;
  /** 지자체기관명 of an ordinance */
  region: string | null;
  /** 법령구분명, 자치법규종류 or 행정규칙종류 */
  kindLabel: string;
}

export interface SearchPage {
  total: number;
  page: number;
  hits: SearchHit[];
}

export const DRF_BASE = 'https://www.law.go.kr/DRF';
export const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Referer: 'https://www.law.go.kr/',
  Accept: 'application/json, text/plain, */*',
};
const RETRY_ON = new Set([404, 429, 500, 502, 503, 504]);

export type DrfErrorCode = 'AUTH' | 'IP' | 'HTTP' | 'EMPTY' | 'NETWORK' | 'PARSE' | 'BUDGET';

export class DrfError extends Error {
  readonly code: DrfErrorCode;
  constructor(code: DrfErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Removes the OC value from a URL or message. */
export function redact(text: string, oc?: string): string {
  let out = text.replace(/([?&]OC=)[^&\s]*/gu, '$1***');
  if (oc && oc.length >= 2) out = out.split(oc).join('***');
  return out;
}

export const arr = <T>(x: T | T[] | null | undefined): T[] =>
  x == null ? [] : Array.isArray(x) ? x : [x];
const str = (x: unknown): string => (x == null ? '' : String(x)).trim();

function searchRoot(json: Record<string, unknown>): Record<string, unknown> {
  return (json.LawSearch ??
    json.OrdinSearch ??
    json.AdmRulSearch ??
    json[Object.keys(json)[0]] ??
    {}) as Record<string, unknown>;
}

export function parseSearch(target: DrfTarget, json: Record<string, unknown>): SearchPage {
  const root = searchRoot(json);
  const list = arr(
    (root.law ?? root.admrul ?? []) as Record<string, unknown>[] | Record<string, unknown>,
  );
  const hits = list.map((x): SearchHit => {
    if (target === 'ordin')
      return {
        name: str(x['자치법규명']),
        sourceId: str(x['자치법규ID']),
        mst: str(x['자치법규일련번호']),
        effective: str(x['시행일자']),
        promulgated: str(x['공포일자']),
        promulgationNo: str(x['공포번호']),
        region: str(x['지자체기관명']) || null,
        kindLabel: str(x['자치법규종류']),
      };
    if (target === 'admrul')
      return {
        name: str(x['행정규칙명']),
        sourceId: str(x['행정규칙ID']),
        mst: str(x['행정규칙일련번호']),
        effective: str(x['시행일자']),
        promulgated: str(x['발령일자']),
        promulgationNo: str(x['발령번호']),
        region: null,
        kindLabel: str(x['행정규칙종류']),
      };
    return {
      name: str(x['법령명한글']),
      sourceId: str(x['법령ID']),
      mst: str(x['법령일련번호']),
      effective: str(x['시행일자']),
      promulgated: str(x['공포일자']),
      promulgationNo: str(x['공포번호']),
      region: null,
      kindLabel: str(x['법령구분명'] ?? x['법종구분']),
    };
  });
  return {
    total: Number(root.totalCnt ?? hits.length) || hits.length,
    page: Number(root.page ?? 1) || 1,
    hits,
  };
}

export interface DrfClient {
  /** Raw JSON of lawSearch.do or lawService.do with the given parameters (OC and type added). */
  get(
    path: 'lawSearch.do' | 'lawService.do',
    params: Record<string, string>,
  ): Promise<Record<string, unknown>>;
  search(
    target: DrfTarget,
    query: string,
    options?: { page?: number; display?: number; body?: boolean },
  ): Promise<SearchPage>;
  /** Current text, by MST when there is one (laws too); by law ID only when there is no MST. */
  service(
    target: DrfTarget,
    id: { sourceId?: string; mst?: string },
  ): Promise<Record<string, unknown>>;
  /** Future-effective (or missed current) text: target=eflaw&MST=&efYd=. */
  futureLaw(mst: string, effective: string): Promise<Record<string, unknown>>;
}

export function createDrfClient(options: DrfClientOptions): DrfClient {
  if (!options.oc) throw new DrfError('AUTH', 'LAW_OC가 없습니다.');
  const oc = options.oc;
  const base = options.base ?? DRF_BASE;
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = options.retries ?? 3;
  const minInterval = options.minIntervalMs ?? 200;
  const timeoutMs = options.timeoutMs ?? 30_000;
  let last = 0;

  async function get(
    path: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ OC: oc, type: 'JSON', ...params });
    const url = `${base}/${path}?${query}`;
    for (let attempt = 0; ; attempt++) {
      options.budget.take();
      const wait = last + minInterval - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      let response: Response;
      try {
        response = await doFetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        if (attempt < retries) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw new DrfError('NETWORK', redact(`${path} 연결 실패: ${(error as Error).message}`, oc));
      }
      if (response.status === 403)
        throw new DrfError(
          'IP',
          `${path} HTTP 403: 법제처가 이 PC의 IP를 막았습니다. 오픈API 신청에 이 PC의 IP가 등록돼 있는지 확인하세요.`,
        );
      if (!response.ok) {
        if (RETRY_ON.has(response.status) && attempt < retries) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw new DrfError('HTTP', `${path} HTTP ${response.status}`);
      }
      const text = await response.text();
      if (/사용자 정보 검증에 실패/u.test(text))
        throw new DrfError(
          'AUTH',
          '법제처가 인증을 거부했습니다. 키 탭의 LAW_OC 값과, 오픈API 신청에 등록한 IP를 확인하세요.',
        );
      if (text.trim() === '{}' || text.trim().length < 10) {
        if (attempt < Math.min(2, retries)) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw new DrfError('EMPTY', `${path} 빈 응답`);
      }
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new DrfError('PARSE', `${path} JSON이 아닌 응답`);
      }
    }
  }

  return {
    get,
    async search(target, query, { page = 1, display = 100, body = false } = {}) {
      const json = await get('lawSearch.do', {
        target,
        query,
        display: String(display),
        page: String(page),
        ...(body ? { search: '2' } : {}),
      });
      return parseSearch(target, json);
    },
    service(target, id) {
      const mst = String(id.mst ?? '').trim();
      let param: Record<string, string>;
      if (mst) param = { MST: mst };
      else if (target === 'law' && id.sourceId) param = { ID: id.sourceId };
      else
        return Promise.reject(
          new DrfError('HTTP', `lawService.do(${target}): 일련번호(MST)가 없습니다`),
        );
      return get('lawService.do', { target, ...param });
    },
    futureLaw(mst, effective) {
      return get('lawService.do', {
        target: 'eflaw',
        MST: mst,
        efYd: effective.replace(/-/gu, ''),
      });
    },
  };
}
