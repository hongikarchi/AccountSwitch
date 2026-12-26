import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAsset, isSea } from 'node:sea';
import { DomainError } from '../core/errors.ts';

// The built page (src/ui). Needs nothing from the rest of the server.

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Whether an address is the page's; every other one is the API's. */
export const isPageFile = (url: URL) => !url.pathname.startsWith('/api/');

/**
 * A file of the built page: embedded in the executable when installed (asset "ui/<path>"),
 * else read from dist/ui. Undefined when there is no such file.
 */
async function webFile(pathname: string) {
  const name = pathname === '/' ? 'index.html' : pathname;
  if (isSea()) {
    const key = posix.normalize(name).replace(/^\/+/, '');
    if (key.split('/').includes('..')) return undefined;
    try {
      return Buffer.from(getAsset('ui/' + key));
    } catch {
      return undefined;
    }
  }
  // Worked out only here: a bundled executable has no module address.
  const web = fileURLToPath(new URL('../../dist/ui/', import.meta.url));
  const path = normalize(join(web, name));
  if (!path.startsWith(normalize(web))) return undefined;
  return readFile(path).catch(() => undefined);
}

export async function sendPageFile(request: IncomingMessage, url: URL, response: ServerResponse) {
  if (request.method !== 'GET') throw new DomainError('NOT_FOUND');
  const path = url.pathname === '/' ? 'index.html' : url.pathname;
  const file = await webFile(url.pathname);
  if (!file) throw new DomainError('NOT_FOUND');
  response.writeHead(200, {
    'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    ...(path.endsWith('.html')
      ? {
          'Content-Security-Policy':
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        }
      : {}),
  });
  response.end(file);
}
