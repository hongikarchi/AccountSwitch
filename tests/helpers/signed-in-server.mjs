import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startEngine } from './engine/start-engine.mjs';

/**
 * An engine on a scratch data folder, signed in as its page is, with stand-ins for `programs` and
 * what else startEngine takes. It keeps every answer (`texts`) and everything the engine wrote on its
 * outputs (`logged`), so a test can look for what must not be there.
 */
export async function signedInServer({ programs, loginLimitMs, ...options }) {
  const directory = mkdtempSync(join(tmpdir(), 'accountswitch-data-'));
  const app = await startEngine({ directory, ...options, standIns: { programs, loginLimitMs } });
  // Written by every start; the tests look at what else comes into the folder (`files`).
  rmSync(join(directory, 'launch.json'), { force: true });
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
    environment: app.environment,
    call,
    texts,
    /** What is in the data folder, but for the count that the Rust engine makes beside its start (SPEC 2.7). */
    files: () => readdirSync(directory).filter((name) => !name.startsWith('signed-out.json')),
    get logged() {
      return [app.log()];
    },
    close: async () => {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
