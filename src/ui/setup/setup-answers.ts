import type { AutoOpen, CheckReport, SetupOverview, UpdateNews } from '../../core/setup/types.ts';
import { isRecord, REQUEST_FAILED_MESSAGE } from '../shared/engine-answers.ts';

// Reads the engine's answers to the 설치 tab's requests. `parseRun`, which other tabs use too, and
// the reason for these checks are in ../shared/engine-answers.ts.

export function parseOverview(value: unknown): SetupOverview {
  const catalog = isRecord(value) ? value.catalog : undefined;
  if (!isRecord(catalog) || !Array.isArray(catalog.items) || !Array.isArray(catalog.groups))
    throw new Error(REQUEST_FAILED_MESSAGE);
  return value as unknown as SetupOverview;
}
export function parseReport(value: unknown): CheckReport {
  if (!isRecord(value) || !Array.isArray(value.results)) throw new Error(REQUEST_FAILED_MESSAGE);
  return value as unknown as CheckReport;
}
/** Anything unexpected is no news: a lookup never shows an error (SPEC 3.13). */
export function parseUpdates(value: unknown): UpdateNews[] {
  const updates = isRecord(value) ? value.updates : undefined;
  return Array.isArray(updates)
    ? updates.filter(
        (news): news is UpdateNews =>
          isRecord(news) &&
          [news.id, news.installed, news.latest].every((v) => typeof v === 'string'),
      )
    : [];
}
export function parseLog(value: unknown): string {
  if (!isRecord(value) || typeof value.text !== 'string') throw new Error(REQUEST_FAILED_MESSAGE);
  return value.text;
}
export function autoOpens(value: unknown) {
  const autoOpen = isRecord(value) ? value.autoOpen : undefined;
  return isRecord(autoOpen) && (autoOpen as unknown as AutoOpen).open === true;
}
