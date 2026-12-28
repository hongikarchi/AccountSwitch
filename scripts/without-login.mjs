import { jwtPayload } from '../src/core/accounts/account-usage.ts';

/** The texts of a login file that say who it is, and nothing one could sign in with. */
const SHOWN = ['emailAddress', 'subscriptionType'];

/**
 * The text of a login file of Claude Code or Codex CLI with x for every other text in it, so that
 * nobody can sign in with it; the claims of a JWT stay, which are nothing without its signature.
 * Undefined for what is no JSON, of which nobody can tell what is in it.
 */
export function withoutLogin(text) {
  try {
    JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
  let key;
  return text.replace(/"((?:[^"\\]|\\.)*)"(\s*:)?/g, (all, inner, isKey) => {
    if (isKey) key = inner;
    if (isKey || SHOWN.includes(key)) return all;
    const [head, claims, signature] = inner.split('.');
    const shown = signature && jwtPayload(inner) ? `${head}.${claims}.` : '';
    return `"${shown.padEnd(inner.length, 'x')}"`;
  });
}
