import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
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

const STATUS: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PROFILE_NOT_FOUND: 404,
  INVALID_INPUT: 400,
  JSON_REQUIRED: 400,
  INPUT_TOO_LARGE: 413,
};

/** The status and the answer for what a handler threw. What nobody expected is written down. */
export function refusalOf(error: unknown): [status: number, answer: { code: string }] {
  if (error instanceof DomainError) return [STATUS[error.code] ?? 409, { code: error.code }];
  if (error instanceof z.ZodError) return [400, { code: 'INVALID_INPUT' }];
  console.error(error);
  return [500, { code: 'INTERNAL_ERROR' }];
}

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
