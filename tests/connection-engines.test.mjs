// The connections of the 키 tab (SPEC 8.6, 8.7): the engine starts the programs that were recorded, with
// the same arguments, and answers and leaves what was recorded, git's settings among it. The programs
// are stand-ins and keep their files in the scratch home.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRecorded } from './helpers/engine/recorded.mjs';
import { engineTests, openPage, startEngine } from './helpers/engine/start-engine.mjs';

const { test } = engineTests();
const fake = (name) => fileURLToPath(new URL(`./helpers/fake-${name}.mjs`, import.meta.url));
const programs = Object.fromEntries(
  ['gh', 'git', 'wrangler', 'vercel'].map((name) => [name, fake(name)]),
);

/**
 * The engine with these stand-ins in this state. `work` gets `step`, which asks and keeps the
 * answer for the comparison, `until`, which asks for the state until it is so and keeps that one,
 * `set`, which changes a file of the stand-ins, `forget`, which takes one away, and `approve`, the
 * approval in the browser.
 */
const compare = (t, { state = {}, git = {}, loginLimitMs, work }) =>
  compareRecorded(t, {
    prepare({ directory, home }) {
      writeFileSync(join(home, 'state.json'), JSON.stringify(state));
      // Set already, so that it is the same on every system; that it is set: github-login.test.mjs.
      const config = { 'core.longpaths': 'true', ...git.config };
      writeFileSync(join(home, 'git.json'), JSON.stringify({ ...git, config }));
    },
    options: ({ home }) => ({
      env: { FAKE_GH_DIR: home, FAKE_DEPLOY_DIR: home },
      standIns: { programs, loginLimitMs },
    }),
    // A process has its number, and only Windows is asked for git's long paths.
    alike(text, name) {
      if (name.endsWith('/grandchild.pid')) return '';
      const lines = text.split('\n').filter((line) => !line.includes('"core.longpaths"]'));
      if (!name.endsWith('/seen.log')) return lines.join('\n');
      const seen = lines.filter(Boolean).map((line) => JSON.parse(line));
      for (const { by, script, cwd } of seen) {
        assert.deepEqual([by, script], [process.execPath, undefined]);
        assert.equal(realpathSync(cwd), realpathSync(tmpdir()), "the engine's own folder");
      }
      // Of those from git each answers for a line of git-calls.log.
      return seen.flatMap(({ name }) => (name === 'git' ? [] : name)).join(' ');
    },
    async work({ ask, app, home }) {
      const answers = [];
      const keep = (asked, [status, body]) => {
        const { expiresAt, ...job } = body.job ?? {};
        if (expiresAt) assert.match(expiresAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
        const told = { ...body, ...(body.job && { job: { ...job, hasLimit: !!expiresAt } }) };
        answers.push({ asked, status, ...told });
        return body;
      };
      const step = async (method, path, data = method === 'POST' ? {} : undefined) =>
        keep(`${method} ${path}`, await ask(method, '/api/v1' + path, data));
      const until = async (path, so) => {
        for (const end = Date.now() + 30_000; Date.now() < end; ) {
          const answer = await ask('GET', '/api/v1' + path);
          if (so(answer[1].job ?? {})) return keep(`until ${path}`, answer);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error(`${path} did not come so far: ${JSON.stringify(answers)}`);
      };
      await work({
        app,
        step,
        waits: (path) => until(path, (job) => job.code || job.url),
        ended: (path) => until(path, (job) => job.state !== 'running'),
        set(name, change) {
          const file = join(home, name);
          writeFileSync(
            file,
            JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...change }),
          );
        },
        approve: () => writeFileSync(join(home, 'approve'), ''),
        forget: (name) => rmSync(join(home, name), { force: true }),
      });
      return answers;
    },
  });

const COMPARED = {
  'GitHub: cancelled, connected, disconnected, and git set up': {
    state: { name: '  김 "Octo" \\ $HOME  ' },
    git: { config: { 'user.email': '  ' } },
    async work({ step, waits, ended, approve, forget }) {
      await step('GET', '/github');
      await step('POST', '/github/cancel');
      await step('POST', '/github/logout');
      await step('POST', '/github/git');
      await step('POST', '/github/login');
      await waits('/github');
      for (const what of ['login', 'logout', 'git', 'cancel'])
        await step('POST', '/github/' + what);
      await step('GET', '/github');
      await step('POST', '/github/login');
      await waits('/github');
      approve();
      await ended('/github');
      await step('GET', '/github');
      await step('POST', '/github/git');
      await step('POST', '/github/cancel');
      await step('POST', '/github/logout');
      await step('GET', '/github');
      forget('approve');
      await step('POST', '/github/login');
      await waits('/github');
      // The engine is ended while this one runs.
    },
  },

  'GitHub: what fails halfway is left as far as it came': {
    git: { failWrite: 'user.email' },
    async work({ step, ended, set, approve }) {
      approve();
      await step('POST', '/github/login');
      await ended('/github');
      await step('POST', '/github/git');
      set('git.json', { failWrite: undefined });
      set('state.json', { failApi: true });
      await step('POST', '/github/git');
      set('git.json', { broken: true });
      await step('GET', '/github');
      await step('POST', '/github/git');
      set('git.json', { broken: false });
      set('state.json', { failApi: false });
      await step('POST', '/github/git');
      set('state.json', { state: 'error' });
      await step('GET', '/github');
      await step('POST', '/github/git');
      // The name stays when the state cannot be told any more.
      set('state.json', { old: true });
      await step('GET', '/github');
      await step('POST', '/github/logout');
      set('state.json', { old: false, failLogin: true });
      await step('POST', '/github/login');
      await ended('/github');
    },
  },

  'Cloudflare: cancelled, connected, expired, disconnected and failed': {
    async work({ step, waits, ended, set, approve }) {
      await step('GET', '/cloudflare');
      await step('POST', '/cloudflare/logout');
      await step('POST', '/cloudflare/login');
      await waits('/cloudflare');
      for (const what of ['login', 'logout', 'cancel']) await step('POST', '/cloudflare/' + what);
      await step('POST', '/cloudflare/login');
      await waits('/cloudflare');
      approve();
      await ended('/cloudflare');
      set('state.json', { expired: true });
      await step('GET', '/cloudflare');
      await step('POST', '/cloudflare/logout');
      for (const why of ['portBusy', 'ownTimeout']) {
        set('state.json', { [why]: true });
        await step('POST', '/cloudflare/login');
        await ended('/cloudflare');
        set('state.json', { [why]: false });
      }
    },
  },

  'Vercel: cancelled, connected though it hangs, and disconnected': {
    state: { hangAfter: true },
    async work({ step, waits, ended, approve }) {
      await step('GET', '/vercel');
      await step('POST', '/vercel/login');
      await waits('/vercel');
      await step('POST', '/vercel/cancel');
      await step('POST', '/vercel/login');
      await waits('/vercel');
      approve();
      await ended('/vercel');
      await step('POST', '/vercel/logout');
      await step('POST', '/vercel/logout');
    },
  },

  'a sign-in that takes too long fails, and what is asked wrongly is refused': {
    loginLimitMs: 300,
    async work({ step, ended, forget }) {
      for (const service of ['/github', '/cloudflare', '/vercel']) {
        await step('POST', service + '/login');
        await ended(service);
        await step('GET', service + '/');
        await step('GET', service + '/login');
        await step('GET', service + '/nothing');
        await step('POST', service);
        await step('POST', service + '/login/');
        for (const body of [{ more: 1 }, [], 'text', 1])
          await step('POST', service + '/cancel', body);
      }
      await step('POST', '/cloudflare/git');
      await step('POST', '/vercel/git');
      await step('GET', '/github/git');
      await step('GET', '/githubs');
      // How far the programs came in so short a time is not the same twice.
      for (const name of ['calls.log', 'seen.log', 'grandchild.pid']) forget(name);
    },
  },
};

// Each has engines and folders of its own; three at once, so that the others are not slowed down.
test('the connections', { concurrency: 3 }, (t) =>
  Promise.all(Object.entries(COMPARED).map(([name, it]) => t.test(name, (t) => compare(t, it)))),
);

const later = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Whether a sign-in still waits for the approval a while after its engine was killed. */
async function outlivesKilled() {
  const folder = mkdtempSync(join(tmpdir(), 'accountswitch-killed-'));
  const pidFile = join(folder, 'grandchild.pid');
  let pid;
  try {
    const app = await startEngine({
      directory: join(folder, 'data'),
      env: { FAKE_DEPLOY_DIR: folder },
      standIns: { programs },
    });
    const ask = await openPage(app);
    await ask('POST', '/api/v1/vercel/login', {});
    for (const end = Date.now() + 20_000; Date.now() < end; await later(25))
      if ((await ask('GET', '/api/v1/vercel'))[1].job?.code) break;
    assert.ok(existsSync(pidFile), 'the sign-in did not begin');
    pid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(alive(pid));
    process.kill(app.pid, 'SIGKILL');
    await app.close().catch(() => {}); // It did not end well, as it was meant to.
    await later(2000);
    return alive(pid);
  } finally {
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

test('an engine that is killed takes a sign-in with it on Windows, and not on a Mac', async () => {
  assert.equal(await outlivesKilled(), process.platform !== 'win32');
});
