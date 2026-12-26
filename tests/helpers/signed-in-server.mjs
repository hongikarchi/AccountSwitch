import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../../src/server/server.ts';

/**
 * The app's server on a scratch data folder, signed in as its page is. It keeps every answer
 * (`texts`) and every line for the console (`logged`), so a test can look for what must not be there.
 */
export async function signedInServer(options) {
  const directory = mkdtempSync(join(tmpdir(), 'accountswitch-data-'));
  const logged = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  for (const name of Object.keys(original))
    console[name] = (...parts) => logged.push(parts.map(String).join(' '));
  const app = await startServer({ directory, ...options });
  const origin = new URL(app.url).origin;
  const token = new URL(app.launchUrl).hash.slice(1);
  const session = await fetch(origin + '/api/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ token }),
  });
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const texts = [];
  const call = async (path, data) => {
    const response = await fetch(origin + '/api/v1' + path, {
      method: data ? 'POST' : 'GET',
      headers: data
        ? { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin }
        : { Cookie: cookie },
      body: data ? JSON.stringify(data) : undefined,
    });
    const text = await response.text();
    texts.push(text);
    return { status: response.status, body: JSON.parse(text) };
  };
  return {
    directory,
    call,
    texts,
    logged,
    close: async () => {
      await app.close();
      Object.assign(console, original);
      await rm(directory, { recursive: true, force: true });
    },
  };
}
