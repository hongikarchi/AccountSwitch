// Made-up 법제처 answers for tests. Law names, articles and numbers are invented and every body is
// marked [시험 문구]. No real law text or project material; only the shape follows the DRF JSON.

type J = Record<string, unknown>;

const lawArticle = (no: number, title: string, body: string, extra: J = {}): J => ({
  조문번호: String(no),
  조문여부: '조문',
  조문제목: title,
  조문내용: body,
  조문시행일자: '',
  ...extra,
});

export interface LawVariant {
  effective: string;
  promulgated: string;
  promulgationNo: string;
  para61: string;
  extraArticles?: J[];
}

/** The made-up law 「시험건축법」. */
export function testLaw(v: LawVariant): J {
  return {
    법령: {
      기본정보: {
        법령ID: '900001',
        법령명_한글: '시험건축법',
        시행일자: v.effective,
        공포일자: v.promulgated,
        공포번호: v.promulgationNo,
        법종구분: { content: '법률' },
      },
      조문: {
        조문단위: [
          { 조문번호: '1', 조문여부: '전문', 조문내용: '제1장 총칙' },
          lawArticle(1, '목적', '제1조(목적) [시험 문구] 이 법은 시험용 건축 기준을 정한다.'),
          lawArticle(2, '정의', '제2조(정의)', {
            항: [
              {
                항번호: '①',
                항내용: '① [시험 문구] 이 법에서 사용하는 용어의 뜻은 다음과 같다.',
                호: [
                  { 호번호: '1.', 호내용: '1. "대지"란 [시험 문구] 시험용 토지를 말한다.' },
                  {
                    호번호: '2.',
                    호내용: '2. "건축물"이란 [시험 문구] 다음 각 목의 것을 말한다.',
                    목: [
                      { 목번호: '가.', 목내용: '가. [시험 문구] 지붕과 기둥이 있는 것' },
                      { 목번호: '나.', 목내용: [['나. [시험 문구] 지하에 설치하는 것']] },
                    ],
                  },
                ],
              },
              {
                항번호: '②',
                항내용: '② [시험 문구] 그 밖의 용어는 「시험건축법 시행령」 제3조에서 정한다.',
              },
            ],
          }),
          { 조문번호: '7', 조문여부: '전문', 조문내용: '제7장 건축물의 높이' },
          lawArticle(
            61,
            '일조 등의 확보를 위한 건축물의 높이 제한',
            '제61조(일조 등의 확보를 위한 건축물의 높이 제한)',
            {
              항: [
                { 항번호: '①', 항내용: v.para61 },
                {
                  항번호: '②',
                  항내용:
                    '② [시험 문구] 제1항에도 불구하고 시장이 정하는 구역에는 적용하지 아니한다.',
                },
              ],
            },
          ),
          lawArticle(
            61,
            '부설주차장의 설치',
            '제61조의2(부설주차장의 설치) [시험 문구] 부설주차장은 조례로 정하는 기준에 따라 설치한다.',
            {
              조문가지번호: '2',
            },
          ),
          lawArticle(62, '', '제62조 삭제 <2024.12.31>'),
          lawArticle(
            63,
            '시행 예정 조문',
            '제63조(시행 예정 조문) [시험 문구] 이 조는 먼 뒷날 시행한다.',
            { 조문시행일자: '20991231' },
          ),
          ...(v.extraArticles ?? []),
        ],
      },
      별표: {
        별표단위: [
          {
            별표번호: '0001',
            별표가지번호: '00',
            별표구분: '별표',
            별표제목: '[별표 1] 용도별 시험 기준(제2조 관련)',
            별표내용: [
              [
                '┏━━━━━━━━━━━━┯━━━━━━━━━━━━━━┓',
                '┃1. 단독주택   │ 시설면적 100㎡당 1대 ┃',
                '┃2. 공동주택   │ 세대당 1대           ┃',
                '┃   (다세대    │   (시험 문구)        ┃',
                '┃   주택 포함) │                      ┃',
                '┗━━━━━━━━━━━━┷━━━━━━━━━━━━━━┛',
              ],
            ],
            별표서식PDF파일링크: '/LSW/flDownload.do?flSeq=1',
          },
          {
            별표번호: '0001',
            별표가지번호: '00',
            별표구분: '서식',
            별표제목: '[별지 제1호서식] 시험 신청서',
            별표내용: '',
          },
        ],
      },
      부칙: {
        부칙단위: [
          {
            부칙공포일자: v.promulgated,
            부칙공포번호: v.promulgationNo,
            부칙내용: [
              [
                `부칙 <제${v.promulgationNo}호, 시험>`,
                '제1조(시행일) [시험 문구] 이 법은 공포 후 시행한다.',
                '제2조(경과조치) [시험 문구] 이 법 시행 전에 허가를 신청한 경우에는 종전의 규정에 따른다.',
              ],
            ],
          },
        ],
      },
    },
  };
}

export const LAW_V1 = testLaw({
  effective: '20250101',
  promulgated: '20241231',
  promulgationNo: '20000',
  para61:
    '① [시험 문구] 주거지역 안의 건축물 높이는 정북방향 인접 대지경계선으로부터의 거리에 따라 대통령령으로 정하는 높이 이하로 한다.',
});

export const LAW_V2 = testLaw({
  effective: '20260301',
  promulgated: '20260201',
  promulgationNo: '20100',
  para61:
    '① [시험 문구] 전용주거지역과 일반주거지역 안의 건축물 높이는 정북방향 인접 대지경계선으로부터의 거리에 따라 대통령령으로 정하는 높이 이하로 한다.',
  extraArticles: [
    lawArticle(
      64,
      '공개 공지 등의 확보',
      '제64조(공개 공지 등의 확보) [시험 문구] 일정 규모 이상 건축물은 공개공지를 둔다.',
    ),
  ],
});

export const LAW_FUTURE = testLaw({
  effective: '20270101',
  promulgated: '20260901',
  promulgationNo: '20200',
  para61:
    '① [시험 문구] 개정 예정: 모든 주거지역 안의 건축물 높이는 대통령령으로 정하는 높이 이하로 한다.',
  extraArticles: [
    lawArticle(
      64,
      '공개 공지 등의 확보',
      '제64조(공개 공지 등의 확보) [시험 문구] 일정 규모 이상 건축물은 공개공지를 둔다.',
    ),
  ],
});

/** The made-up decree 「시험건축법 시행령」. */
export const DECREE = {
  법령: {
    기본정보: {
      법령ID: '900002',
      법령명_한글: '시험건축법 시행령',
      시행일자: '20260301',
      공포일자: '20260210',
      공포번호: '30100',
      법종구분: { content: '대통령령' },
    },
    조문: {
      조문단위: [
        lawArticle(
          3,
          '용어',
          '제3조(용어) [시험 문구] 법 제2조제2항에 따른 용어는 국토교통부령으로 정하는 바에 따른다.',
        ),
        lawArticle(
          86,
          '일조 등의 확보를 위한 건축물의 높이 제한',
          '제86조(일조 등의 확보를 위한 건축물의 높이 제한)',
          {
            항: [
              {
                항번호: '①',
                항내용:
                  '① [시험 문구] 법 제61조제1항에 따라 높이 10미터 이하인 부분은 인접 대지경계선으로부터 1.5미터 이상 띄어 건축한다.',
              },
            ],
          },
        ),
      ],
    },
    부칙: {
      부칙단위: [
        {
          부칙공포일자: '20260210',
          부칙공포번호: '30100',
          부칙내용: [['부칙', '이 영은 공포한 날부터 시행한다.']],
        },
      ],
    },
  },
};

/** The made-up ordinance 「시험시 건축 조례」 of 시험시. Its 별표 comes as ELIS sends it: 별표구분 서식 and an empty body. */
export const ORDINANCE = {
  LawService: {
    자치법규기본정보: {
      자치법규ID: '7000001',
      자치법규명: '시험시 건축 조례',
      시행일자: '20260101',
      공포일자: '20251231',
      공포번호: '501',
      지자체기관명: '시험시',
      자치법규종류: '조례',
    },
    조문: {
      조: [
        { 조문번호: '000000', 조문여부: 'N', 조내용: '제1장 총칙' },
        {
          조문번호: '000100',
          조문여부: 'Y',
          조제목: '목적',
          조내용:
            '제1조(목적) [시험 문구] 이 조례는 「시험건축법」 제61조의2에 따라 위임된 사항을 정한다.',
        },
        {
          조문번호: '000200',
          조문여부: 'Y',
          조제목: '대지 안의 공지',
          조내용:
            '제2조(대지 안의 공지) ① [시험 문구] 건축선으로부터 다음 각 호의 거리를 띄운다. 1. 공동주택: 2미터 이상 2. 판매시설: 3미터 이상 ② [시험 문구] 제1항은 시장이 따로 정한 구역에는 적용하지 아니한다.',
        },
        {
          조문번호: '000202',
          조문여부: 'Y',
          조제목: '부설주차장',
          조내용:
            '제2조의2(부설주차장) [시험 문구] 부설주차장은 시설면적 150제곱미터당 1대로 한다.',
        },
      ],
    },
    별표: {
      별표단위: [
        {
          별표번호: '0002',
          별표구분: '서식',
          별표제목: '[별표 1] 시험 주차 기준(제2조의2 관련)',
          별표내용: '',
          별표첨부파일명: 'http://www.law.go.kr/flDownload.do?flSeq=999',
        },
      ],
    },
    부칙: {
      부칙단위: [
        {
          부칙공포일자: '20251231',
          부칙공포번호: '501',
          부칙내용: '부칙 이 조례는 2026년 1월 1일부터 시행한다.',
        },
      ],
    },
  },
};

/** The made-up administrative rule 「시험조경기준」. */
export const ADMRUL = {
  AdmRulService: {
    행정규칙기본정보: {
      행정규칙ID: '8000001',
      행정규칙명: '시험조경기준',
      시행일자: '20250601',
      발령일자: '20250520',
      발령번호: '2025-100',
      행정규칙종류: '고시',
    },
    조문내용: [
      '제1조(목적) [시험 문구] 이 기준은 시험건축법 제42조에 따른 조경 기준을 정한다.',
      '제2조(조경면적) ① [시험 문구] 조경면적은 대지면적의 15퍼센트 이상으로 한다. ② [시험 문구] 옥상 조경은 그 면적의 2분의 1을 인정한다.',
    ],
  },
};

/** A 별표 number used twice (a slip in the source text). */
export function withDuplicateTable(raw: J): J {
  const copy = structuredClone(raw) as { 법령: { 별표: { 별표단위: J[] } } };
  copy.법령.별표.별표단위.push({
    별표번호: '0001',
    별표가지번호: '00',
    별표구분: '별표',
    별표제목: '[별표 1] 두 번째 시험 표',
    별표내용: [['┃가. 시험 │ 값 ┃']],
  });
  return copy as unknown as J;
}

/** A lawSearch answer. */
export function lawSearchResponse(
  target: 'law' | 'ordin' | 'admrul',
  items: J[],
  total = items.length,
  page = 1,
): J {
  if (target === 'ordin')
    return { OrdinSearch: { totalCnt: String(total), page: String(page), law: items } };
  if (target === 'admrul')
    return { AdmRulSearch: { totalCnt: String(total), page: String(page), admrul: items } };
  return { LawSearch: { totalCnt: String(total), page: String(page), law: items } };
}
