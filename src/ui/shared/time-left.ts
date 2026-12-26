/** m:ss left until the sign-in ends. */
export function remaining(expiresAt: string | undefined, now = Date.now()) {
  if (!expiresAt) return '';
  const seconds = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
