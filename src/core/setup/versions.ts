// Version numbers: how they are read, and the one way they are compared.

/**
 * Newest first, comparing the numbers in the names. Any text has a place, such as a version from the
 * registry. With the same numbers, the one with a part more is newer: `3.0.0` over `3.0`.
 */
export const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true });

/** Whether a version such as `4.5` comes before another one. */
export const isOlderVersion = (version: string, than: string) => newestFirst(version, than) > 0;

/**
 * `2.56.1.windows.2` (what git says) and `2.56.1.2` (what its installer is named) are the same, and
 * `.windows.1` is the plain version. Undefined: not a plain version, such as a preview.
 */
export function plainVersion(text: string | undefined) {
  const [, version, build] =
    /^v?(\d+\.\d+\.\d+(?:\.\d+)?)(?:\.windows\.(\d+))?$/.exec(text?.trim() ?? '') ?? [];
  if (!version) return undefined;
  return build && build !== '1' ? `${version}.${build}` : version;
}

/** Whether `latest` is certainly newer than `installed`; false when either cannot be read. */
export function isNewer(latest: string | undefined, installed: string | undefined) {
  const [a, b] = [plainVersion(latest), plainVersion(installed)];
  return !!a && !!b && isOlderVersion(b, a);
}
