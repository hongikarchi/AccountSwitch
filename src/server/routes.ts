import type { IncomingMessage, ServerResponse } from 'node:http';
import { DomainError } from '../core/errors.ts';

// Each area of the app has its addresses in a table of its own (`<area>-routes.ts`), made by a
// function whose parameters are everything the area needs from the rest of the server.

/**
 * Answers one address: what it returns goes out as JSON with status 200, a DomainError as its
 * code. access.ts has let the request in before this is called.
 */
export type Handler = (request: IncomingMessage, url: URL, response: ServerResponse) => unknown;
/** By method and path: `GET /api/v1/setup`. */
export type Routes = Record<string, Handler | undefined>;

export const routeOf = (request: IncomingMessage, url: URL) => `${request.method} ${url.pathname}`;

/** What a request sends, as JSON. */
export async function body(request: IncomingMessage) {
  if (!String(request.headers['content-type']).startsWith('application/json'))
    throw new DomainError('JSON_REQUIRED');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new DomainError('INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new DomainError('INVALID_INPUT');
  }
}
