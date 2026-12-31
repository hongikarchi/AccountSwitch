// The rules of the usage lines with no page around them.

/** "5시간", "7일": the length a service reports for a window. */
export function windowLabel(window?: { windowSeconds?: number }) {
  const seconds = window?.windowSeconds;
  if (!seconds || seconds <= 0) return '한도';
  if (seconds < 3600) return `${Math.round(seconds / 60)}분`;
  const hours = Math.round(seconds / 3600);
  return hours < 24 ? `${hours}시간` : `${Math.round(hours / 24)}일`;
}

/**
 * Whether an account has a line for its shorter window. Both services can report a weekly window
 * and no shorter one, and then there is nothing to show. Without any answer yet the line stays.
 */
export function showsSession(account: { session?: unknown; weekly?: unknown }) {
  return !!account.session || !account.weekly;
}

/**
 * The saved resets as the page shows them: "1/10" for each day on which some end, in the order of
 * `expiresAt`, then one without a day for those of which no end is known.
 */
export function resetCoupons({ count, expiresAt }: { count: number; expiresAt: string[] }) {
  const byDay = new Map<string, string[]>();
  for (const it of expiresAt) {
    const day = new Date(it).toDateString();
    byDay.set(day, [...(byDay.get(day) ?? []), it]);
  }
  const coupons: { text?: string; label: string }[] = [...byDay.values()].map((ends) => {
    // Of several on one day the first end counts for all, so that none is used too late.
    const end = new Date(ends[0]);
    const [month, day, hour] = [end.getMonth() + 1, end.getDate(), end.getHours()];
    const until = `${month}월 ${day}일 ${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}시까지`;
    return ends.length > 1
      ? { text: `${month}/${day} ×${ends.length}`, label: `초기화 쿠폰 ${ends.length}장, ${until}` }
      : { text: `${month}/${day}`, label: `초기화 쿠폰, ${until}` };
  });
  const undated = count - expiresAt.length;
  if (undated > 0) coupons.push({ label: `초기화 쿠폰 ${undated}장` });
  return coupons;
}
