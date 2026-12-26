import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SecretStore } from '../src/core/secret-store.ts';

// Whatever the script of the waiting questions waits for, it ends, and leaves no process (SPEC
// 3.11, ADR-045). A file of its own because one wait takes 30 seconds. All data is made up.

const SKILLS = fileURLToPath(new URL('../setup-content/claude/skills/', import.meta.url));
const FAKE_SECURITY = fileURLToPath(new URL('./helpers/fake-security.mjs', import.meta.url));

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-news-limits-')));
const servers = [];
const hooks = [];
after(() => {
  for (const hook of hooks) hook.kill('SIGKILL');
  for (const server of servers) server.closeAllConnections();
  for (const server of servers) server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** The command lines on this computer that name a folder of this test. */
function processes() {
  const find = basename(root);
  const list =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
          ],
          { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
        )
      : execFileSync('ps', ['-axww', '-o', 'pid=,command='], {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        });
  return list.split(/\r?\n/).filter((line) => line.includes(find));
}

async function noneLeft(limitMs) {
  const from = performance.now();
  let left = processes();
  while (left.length && performance.now() - from < limitMs) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    left = processes();
  }
  assert.deepEqual(left, []);
}

/** The scripts in a folder of their own, a repository, a key, and a receiver that `answer`s. */
async function setUp(name, answer = (_request, response) => response.end()) {
  const home = join(root, name);
  const data = join(home, 'data');
  const repo = join(home, 'repo');
  for (const folder of [data, repo]) mkdirSync(folder, { recursive: true });
  for (const script of ['project-manager/scripts/news.mjs', 'secret-store/scripts/secret.mjs']) {
    mkdirSync(dirname(join(home, script)), { recursive: true });
    cpSync(join(SKILLS, script), join(home, script));
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd: repo, stdio: 'ignore', windowsHide: true });
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/example-owner/example-repo.git');
  const calls = [];
  const server = createServer((request, response) => {
    calls.push(request.method);
    answer(request, response);
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const keychain = join(home, 'keychain.json');
  process.env.FAKE_KEYCHAIN_FILE = keychain;
  await new SecretStore({ directory: data, platform: 'darwin', security: FAKE_SECURITY }).save({
    name: 'PROJECT_MANAGER_NEWS',
    kind: 'key',
    value: `http://127.0.0.1:${server.address().port}/#news_${'a'.repeat(43)}`,
  });
  const env = {
    ...process.env,
    ACCOUNTSWITCH_DATA: data,
    FAKE_KEYCHAIN_FILE: keychain,
    ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
    ACCOUNTSWITCH_NEWS_LOCAL_HTTP: '1',
  };
  const event = JSON.stringify({
    session_id: name,
    cwd: repo,
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_use_id: 'toolu_1',
    tool_input: { questions: [{ header: 'Colour' }] },
  });
  /** The hook with this on its standard input, which stays open. */
  const start = (input, more = {}) => {
    const child = spawn(process.execPath, [join(home, 'project-manager/scripts/news.mjs')], {
      cwd: repo,
      windowsHide: true,
      env: { ...env, ...more },
    });
    hooks.push(child);
    child.stdin.on('error', () => {});
    child.stdin.write(input);
    return child;
  };
  const hook = (input, more) =>
    new Promise((resolve) => {
      const from = performance.now();
      const child = start(input, more);
      let out = '';
      child.stdout.on('data', (part) => (out += part));
      child.stderr.on('data', (part) => (out += part));
      child.on('close', (code) => resolve({ code, out, ms: performance.now() - from }));
    });
  return { home, event, calls, start, hook };
}

const projects = JSON.stringify({
  projects: [{ repository: 'example-owner/example-repo', project: 'p1' }],
});

const LIMIT = { timeout: 120_000 };

test(
  'input that never closes, a key read that never returns, a receiver that never answers: all end',
  LIMIT,
  async () => {
    const open = await setUp('open', (request, response) =>
      response.end(request.method === 'GET' ? projects : ''),
    );
    const key = await setUp('key');
    const stuck = join(key.home, 'stuck.mjs');
    writeFileSync(stuck, 'setInterval(() => {}, 1000);\n');
    const silent = await setUp('silent', () => {});
    const half = await setUp('half', (request, response) => {
      if (request.method === 'GET') response.end(projects);
      else response.writeHead(200, { 'Content-Length': 9 }).write('{');
    });
    const answers = await Promise.all([
      open.hook(open.event),
      open.hook(open.event.slice(0, 40)),
      open.hook(''),
      key.hook(key.event, { ACCOUNTSWITCH_SECRET_SECURITY: stuck }),
      silent.hook(silent.event),
      half.hook(half.event),
    ]);
    for (const { code, out, ms } of answers) {
      assert.deepEqual({ code, out }, { code: 0, out: '' });
      // What Claude Code gives SessionEnd; a computer that runs all tests at once is slower.
      assert.ok(ms < 8000, `${Math.round(ms)} ms`);
    }
    await noneLeft(65_000);
    assert.deepEqual(open.calls, ['GET', 'POST'], 'an event that is whole is told');
    assert.deepEqual([key.calls, silent.calls, half.calls], [[], ['GET'], ['GET', 'POST']]);
  },
);

test('a hook that is ended on the way leaves no process', LIMIT, async () => {
  const pc = await setUp('ended', (request, response) =>
    response.end(request.method === 'GET' ? projects : ''),
  );
  let left = 200;
  const one = () =>
    new Promise((resolve) => {
      const child = pc.start(pc.event);
      child.stdin.end();
      const stop = setTimeout(() => child.kill('SIGKILL'), 90 + Math.random() * 230);
      child.on('exit', () => resolve(clearTimeout(stop)));
    });
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (left-- > 0) await one();
    }),
  );
  await noneLeft(65_000);
});
