// Stands in for the engine's program started with `--setup-check` (SPEC 3.4), and does what its
// argument says. First it writes its process number and its environment to FAKE_CHECK_FILE.
import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const say = (line) => process.stdout.write(JSON.stringify(line) + '\n');
const input = createInterface({ input: process.stdin });
const locked = () => {
  say({ lock: true });
  return new Promise((resolve) => input.once('line', resolve));
};
const stay = () => setInterval(() => {}, 1000);
const report = {
  platform: 'win32',
  supported: true,
  startedAt: '2026-12-27T00:00:00.000Z',
  finishedAt: '2026-12-27T00:00:01.000Z',
  pathSource: 'registry',
  results: [{ id: 'git', status: 'installed', pinnedVersion: null, message: '한글' }],
};

const { pid, env } = process;
writeFileSync(env.FAKE_CHECK_FILE, JSON.stringify({ pid, env }));
const does = {
  async answers() {
    say({ path: env.FAKE_CHECK_PATH ?? 'C:\\Fresh' });
    await locked();
    say({ lock: false });
    say({ report });
  },
  /** Says in a file that it has the lock, and gives it back when another one is there. */
  async 'works with the lock'() {
    await locked();
    writeFileSync(env.FAKE_CHECK_FILE + '.locked', '');
    while (!existsSync(env.FAKE_CHECK_FILE + '.finish'))
      await new Promise((resolve) => setTimeout(resolve, 10));
    say({ lock: false });
    say({ report });
  },
  dies: () => process.exit(3),
  async 'dies with the lock'() {
    await locked();
    process.exit(3);
  },
  hangs: stay,
  async 'hangs with the lock'() {
    await locked();
    stay();
  },
  'answers no JSON'() {
    process.stdout.write('hello\n');
    stay();
  },
  'answers another shape'() {
    say({ report: { supported: true } });
  },
};
await does[process.argv[2]]();
