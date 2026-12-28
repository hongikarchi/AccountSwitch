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

/** "초기화 쿠폰 1장, 1월 10일까지": the saved resets, and by when to use the first of them. */
export function resetCreditsLine({ count, expiresAt }: { count: number; expiresAt?: string }) {
  const line = `초기화 쿠폰 ${count}장`;
  if (!expiresAt) return line;
  const day = new Date(expiresAt).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
  return count > 1 ? `${line}, 가장 이른 기한 ${day}` : `${line}, ${day}까지`;
}
