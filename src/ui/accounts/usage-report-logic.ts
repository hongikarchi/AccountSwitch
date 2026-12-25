import { z } from 'zod';
import { clock } from '../setup/setup-logic.ts';

// 사용량 보내기 (SPEC 2.7), the parts without React. The page gets a name, a time and a problem;
// never the address, the code or the key.

const PROBLEMS = {
  CUT_OFF: '받는 쪽에서 연결이 끊겨 보내기를 멈췄습니다. 다시 연결하세요.',
  MOVED: '받는 주소가 바뀌어 보내기를 멈췄습니다. 다시 연결하세요.',
  LOCKED: '이 컴퓨터에 저장한 연결을 열지 못했습니다. 다시 연결하세요.',
  REFUSED: '받는 쪽이 내용을 받지 않았습니다. 사용량이 바뀌면 다시 보냅니다.',
  UNSENT: '보내지 못했습니다. 잠시 뒤 다시 보냅니다.',
};
const status = z.object({
  connected: z.boolean(),
  computer: z.string().optional(),
  sentAt: z.string().optional(),
  problem: z.enum(Object.keys(PROBLEMS) as [keyof typeof PROBLEMS]).optional(),
  /** After 연결 끊기: whether the receiver knows. */
  told: z.boolean().optional(),
});
export type ReportStatus = z.infer<typeof status>;
export const parseReport = (data: unknown): ReportStatus => status.parse(data);

/** What the row says in red. */
export function problemText({ problem, told }: ReportStatus) {
  if (problem) return PROBLEMS[problem];
  return told === false
    ? '연결을 끊었지만 받는 쪽에 알리지 못했습니다. 그쪽에서도 끊을 때까지 마지막 사용량이 보일 수 있습니다.'
    : '';
}

export const needsReconnect = ({ problem }: ReportStatus) =>
  problem === 'CUT_OFF' || problem === 'MOVED' || problem === 'LOCKED';

/** "작업용 컴퓨터 · 오후 06:05 보냄", with the day when it was not today. */
export function sentText({ computer, sentAt }: ReportStatus, now = new Date()) {
  if (!sentAt) return computer ?? '';
  const at = new Date(sentAt);
  const day =
    at.toDateString() === now.toDateString() ? '' : `${at.getMonth() + 1}월 ${at.getDate()}일 `;
  return `${computer} · ${day}${clock(sentAt)} 보냄`;
}

const CODE_USED = ['REPORT_CODE_REFUSED', 'REPORT_TOO_MANY_TRIES', 'REPORT_ADDRESS_MOVED'];
/** After this error of connecting the code was sent and is of no more use. */
export const codeUsed = (error: unknown) =>
  CODE_USED.includes((error as { code?: string } | undefined)?.code ?? '');
