// The skill's own cap on calls to 법제처 per Seoul day. 법제처 publishes no per-key daily number
// (searched 2026-12-11), so this is self-imposed: it keeps a mistaken loop from hammering the API.
// Every HTTP attempt counts, retries included. The count lives in the data folder.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { seoulDate } from './date.ts';

export const DEFAULT_DAILY_LIMIT = 1000;

export class BudgetExceeded extends Error {
  constructor(limit: number) {
    super(
      `오늘(서울 기준) 법제처 호출 한도 ${limit}회를 다 썼습니다. 내일 다시 하거나, 꼭 필요하면 LAW_DB_DAILY_LIMIT로 한도를 올리세요.`,
    );
  }
}

export interface Budget {
  /** Takes one call; throws BudgetExceeded when the day's limit is used up. */
  take(): void;
  /** Calls used today. */
  used(): number;
  readonly limit: number;
}

/** A budget kept in a JSON file: { day, calls }. */
export function fileBudget(
  file: string,
  limit: number = DEFAULT_DAILY_LIMIT,
  now: () => Date = () => new Date(),
): Budget {
  const read = (): { day: string; calls: number } => {
    const day = seoulDate(now());
    if (!existsSync(file)) return { day, calls: 0 };
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { day: string; calls: number };
      return saved.day === day ? saved : { day, calls: 0 };
    } catch {
      return { day, calls: 0 };
    }
  };
  return {
    limit,
    used: () => read().calls,
    take() {
      const state = read();
      if (state.calls >= limit) throw new BudgetExceeded(limit);
      state.calls++;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(state)}\n`);
    },
  };
}

/** A budget in memory (tests). */
export function memoryBudget(limit: number = DEFAULT_DAILY_LIMIT): Budget {
  let calls = 0;
  return {
    limit,
    used: () => calls,
    take() {
      if (calls >= limit) throw new BudgetExceeded(limit);
      calls++;
    },
  };
}
