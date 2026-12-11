// The basic facts of a 법제처 body answer (lawService). Laws, ordinances and administrative rules
// answer with different roots and field names. A notice imported by hand (notice.ts) is stored in a
// shape of its own: { NoticeImport: { 고시기본정보: {…}, 본문: <text> } }.

export type RawShape = 'law' | 'ordin' | 'admrul' | 'notice';

export interface RawMeta {
  shape: RawShape;
  name: string;
  /** YYYYMMDD as 법제처 writes it */
  effective: string;
  promulgated: string;
  promulgationNo: string;
  kindLabel: string;
  sourceId: string;
  region: string | null;
  root: Record<string, unknown>;
}

const s = (x: unknown): string => {
  if (x && typeof x === 'object' && 'content' in (x as Record<string, unknown>))
    return String((x as Record<string, unknown>).content ?? '').trim();
  return x == null ? '' : String(x).trim();
};

export function rawRoot(raw: Record<string, unknown>): Record<string, unknown> {
  return (raw['법령'] ??
    raw.LawService ??
    raw.AdmRulService ??
    raw[Object.keys(raw)[0]] ??
    raw) as Record<string, unknown>;
}

export function rawMeta(raw: Record<string, unknown>): RawMeta {
  const root = rawRoot(raw);
  const ordin = root['자치법규기본정보'] as Record<string, unknown> | undefined;
  if (ordin)
    return {
      shape: 'ordin',
      name: s(ordin['자치법규명']),
      effective: s(ordin['시행일자']),
      promulgated: s(ordin['공포일자']),
      promulgationNo: s(ordin['공포번호']),
      kindLabel: s(ordin['자치법규종류']),
      sourceId: s(ordin['자치법규ID']),
      region: s(ordin['지자체기관명']) || null,
      root,
    };
  const notice = root['고시기본정보'] as Record<string, unknown> | undefined;
  if (notice)
    return {
      shape: 'notice',
      name: s(notice['고시명']),
      effective: s(notice['시행일자']),
      promulgated: s(notice['발령일자']),
      promulgationNo: s(notice['발령번호']),
      kindLabel: '고시',
      sourceId: s(notice['원본MD5']),
      region: null,
      root,
    };
  const adm = root['행정규칙기본정보'] as Record<string, unknown> | undefined;
  if (adm)
    return {
      shape: 'admrul',
      name: s(adm['행정규칙명']),
      effective: s(adm['시행일자']),
      promulgated: s(adm['발령일자']),
      promulgationNo: s(adm['발령번호']),
      kindLabel: s(adm['행정규칙종류']),
      sourceId: s(adm['행정규칙ID']),
      region: null,
      root,
    };
  const bi = (root['기본정보'] ?? {}) as Record<string, unknown>;
  return {
    shape: 'law',
    name: s(bi['법령명_한글'] ?? bi['법령명한글']),
    effective: s(bi['시행일자']),
    promulgated: s(bi['공포일자']),
    promulgationNo: s(bi['공포번호']),
    kindLabel: s(bi['법종구분']),
    sourceId: s(bi['법령ID']),
    region: null,
    root,
  };
}
