import type { IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { DomainError } from '../core/errors.ts';
import { isPageFile } from './page-files.ts';
import { body, routeOf, type Routes } from './routes.ts';

// Who may ask. The page gets a session cookie from the one-time token in its launch link (#token);
// every API call needs that cookie and, for writes, this origin.

const SIGN_IN = 'POST /api/v1/session';

const equal = (a: unknown, b: string) =>
  typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The one check, before anything else looks at a request: refuses it, or gives its address.
 * `authority` is the server's own host and port.
 */
export function checkAccess(request: IncomingMessage, authority: string, session: string) {
  // Only this address, never another site's page (DNS rebinding, cross-site requests).
  if (request.headers.host !== authority) throw new DomainError('FORBIDDEN');
  const origin = 'http://' + authority;
  if (request.headers.origin && request.headers.origin !== origin)
    throw new DomainError('FORBIDDEN');
  const url = new URL(request.url || '/', origin);
  // The page's files hold nothing of the user, and it needs them before it can sign in.
  if (isPageFile(url)) return url;
  if (request.method !== 'GET' && request.headers.origin !== origin)
    throw new DomainError('FORBIDDEN');
  if (routeOf(request, url) === SIGN_IN) return url;
  const cookie = request.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`accountswitch_${url.port}=`))
    ?.split('=')[1];
  if (!equal(cookie, session)) throw new DomainError('UNAUTHORIZED');
  return url;
}

/** `bootstrap` is the token of the launch link, `session` what the cookie holds. */
export const accessRoutes = (bootstrap: string, session: string): Routes => ({
  [SIGN_IN]: async (request, url, response) => {
    const input = await body(request);
    if (!equal(input?.token, bootstrap)) throw new DomainError('UNAUTHORIZED');
    response.setHeader(
      'Set-Cookie',
      `accountswitch_${url.port}=${session}; HttpOnly; SameSite=Strict; Path=/`,
    );
    return { authenticated: true };
  },
});
