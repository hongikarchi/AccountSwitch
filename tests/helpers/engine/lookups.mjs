// The lookups of newer versions (SPEC 3.13) by the engine under test (ADR-061), on the pretend computer
// of a test and with its pretend publishers: `fakePc` or its like for a Mac.
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SetupService } from '../../../src/core/setup/service.ts';
import { answerFor } from './pc-answers.mjs';
import { engine, openPage, startEngine } from './start-engine.mjs';

const PUBLISHERS = [
  'api.github.com',
  'registry.npmjs.org',
  'nodejs.org',
  'release-assets.githubusercontent.com',
];

export const nodeSetup = (pc, directory) =>
  new SetupService(directory, pc.check.exclusive, pc.check, pc.overrides);

/** What of a `SetupService` only looks: `check`, `updates`, `log` and `close`. */
export const lookupsOf = engine === 'rust' ? rustLookups : nodeSetup;

async function rustLookups({ check, overrides }, directory) {
  const server = http.createServer(async (request, response) => {
    try {
      const answer = await overrides.fetch('https:/' + request.url);
      const headers = Object.fromEntries(answer.headers);
      response.writeHead(answer.status, headers).end(Buffer.from(await answer.arrayBuffer()));
    } catch {
      request.socket.destroy(); // As when there is no network.
    }
  });
  await once(server.listen(0, '127.0.0.1').unref(), 'listening');
  const here = `http://127.0.0.1:${server.address().port}`;
  const addresses = PUBLISHERS.map((host) => [`https://${host}`, `${here}/${host}`]);

  const scratch = mkdtempSync(join(tmpdir(), 'accountswitch-lookups-'));
  const clock = join(scratch, 'clock');
  const setClock = () =>
    overrides.now && writeFileSync(clock, String(overrides.now().getTime() - Date.now()));
  setClock();
  const answers = await answerFor(check);
  const app = await startEngine({
    directory,
    standIns: { pc: answers.pc, addresses: Object.fromEntries(addresses), clock },
  });
  const page = await openPage(app);
  const ask = async (method, path, data) => {
    setClock();
    const [status, answer] = await page(method, '/api/v1/setup' + path, data);
    if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(answer)}`);
    return answer;
  };
  return {
    check: () => ask('POST', '/check', {}),
    updates: async ({ fresh } = {}) =>
      (await ask('GET', '/updates' + (fresh ? '?fresh=1' : ''))).updates,
    log: async () => (await ask('GET', '/log')).text,
    async close() {
      await app.close();
      answers.close();
      server.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
