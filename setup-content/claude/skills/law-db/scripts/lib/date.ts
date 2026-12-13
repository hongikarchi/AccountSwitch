// The reference day is always a Seoul date (UTC+9, no daylight saving). With UTC dates a version
// that takes effect today would count as not yet in force between 00:00 and 09:00 in Seoul.

const KST_OFFSET_MS = 9 * 3600_000;

/** Seoul date as YYYY-MM-DD. */
export function seoulDate(now: Date = new Date()): string {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Seoul date as YYYYMMDD (the archive's and 법제처's form). */
export function seoulDay(now: Date = new Date()): string {
  return seoulDate(now).replace(/-/gu, '');
}
