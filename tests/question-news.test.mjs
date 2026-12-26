import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SecretStore } from '../src/core/secret-store.ts';

// The script that tells project-manager a question waits (SPEC 3.11, ADR-045), against a receiver
// on this computer. Every key, name and address here is made up.

const NEWS = fileURLToPath(
  new URL('../setup-content/claude/skills/project-manager/scripts/news.mjs', import.meta.url),
);
const FAKE_SECURITY = fileURLToPath(new URL('./helpers/fake-security.mjs', import.meta.url));
const KEY = `news_${'a'.repeat(43)}`;
const OTHER_KEY = `news_${'b'.repeat(43)}`;
const SESSION = 'f3a1c1de-0000-4000-8000-00000000abcd';
const HASH = createHash('sha256').update(SESSION).digest('hex').slice(0, 32);
const LISTED = [{ repository: 'Example-Owner/Example-Repo', project: 'p1' }];

const root = mkdtempSync(join(tmpdir(), 'accountswitch-news-'));
const servers = [];
after(() => {
  for (const server of servers) server.closeAllConnections();
  for (const server of servers) server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A receiver that notes each call. `answers.now`: a status for every call, or 'never'. */
async function receiver() {
  const calls = [];
  const answers = { now: undefined };
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    calls.push({
      call: `${request.method} ${request.url}`,
      key: request.headers.authorization,
      type: request.headers['content-type'],
      body: body && JSON.parse(body),
    });
    if (answers.now === 'never') return;
    if (answers.now) response.writeHead(answers.now, { Location: '/elsewhere' }).end();
    else if (request.method === 'GET') response.end(JSON.stringify({ projects: LISTED }));
    else response.writeHead(204).end();
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { calls, answers, address: `http://127.0.0.1:${server.address().port}` };
}

/** Saves go one after another: the pretend keychain's file is named by this process's environment. */
let saving = Promise.resolve();

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, stdio: 'ignore', windowsHide: true });

/** A data folder with the string of the 키 tab in it, a repository, and the ways to run the script. */
async function setUp(
  text,
  { origin = 'https://github.com/example-owner/example-repo.git', local = '1' } = {},
) {
  const home = mkdtempSync(join(root, 'case-'));
  const data = join(home, 'data');
  const repo = join(home, 'repo');
  mkdirSync(data);
  mkdirSync(repo);
  git(repo, 'init', '-q');
  if (origin) git(repo, 'remote', 'add', 'origin', origin);
  const store = new SecretStore({ directory: data, platform: 'darwin', security: FAKE_SECURITY });
  const FAKE_KEYCHAIN_FILE = join(home, 'keychain.json');
  const save = (value) =>
    (saving = saving.then(() => {
      process.env.FAKE_KEYCHAIN_FILE = FAKE_KEYCHAIN_FILE;
      return store.save({ name: 'PROJECT_MANAGER_NEWS', kind: 'key', value });
    }));
  if (text) await save(text);
  const run = (args, input = '', more = {}) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [NEWS, ...args], {
        cwd: repo,
        windowsHide: true,
        env: {
          ...process.env,
          ACCOUNTSWITCH_DATA: data,
          FAKE_KEYCHAIN_FILE,
          ACCOUNTSWITCH_SECRET_SECURITY: FAKE_SECURITY,
          ACCOUNTSWITCH_NEWS_LOCAL_HTTP: local,
          ...more,
        },
      });
      let out = '';
      child.stdout.on('data', (part) => (out += part));
      child.stderr.on('data', (part) => (out += part));
      child.on('close', (code) => resolve({ code, out }));
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  return {
    data,
    repo,
    save,
    run,
    notes: () =>
      existsSync(join(data, 'question-news')) ? readdirSync(join(data, 'question-news')) : [],
    /** What Claude Code hands a hook. */
    hook: (hook_event_name, event = {}) =>
      run([], JSON.stringify({ session_id: SESSION, cwd: repo, hook_event_name, ...event })),
    /** The sender alone, until it is done, so a test can say that nothing was sent. */
    send: (news = {}) => {
      // The hook made it when it noted the question.
      mkdirSync(join(data, 'question-news'), { recursive: true });
      return run(['send'], '', {
        ACCOUNTSWITCH_NEWS: JSON.stringify({
          kind: 'asked',
          id: `question:${HASH}:toolu_1`,
          cwd: repo,
          session: HASH,
          sentAt: '2026-01-02T03:04:05.000+00:00',
          headers: ['색'],
          ...news,
        }),
      });
    },
  };
}

const QUESTION = {
  tool_name: 'AskUserQuestion',
  tool_use_id: 'toolu_1',
  tool_input: {
    questions: [
      {
        header: 'Colour',
        question: 'Which colour for the secret door?',
        options: [{ label: 'Red', description: 'like the C:\\private\\file' }],
        multiSelect: false,
      },
      { header: 'Ask first.last@example.com now', question: 'x', options: [] },
      { header: 'someone＠example.com', question: 'x', options: [] },
      { header: 'x'.repeat(90), question: 'x', options: [] },
      { header: 'a fifth', question: 'x', options: [] },
    ],
  },
};
const SILENT = { code: 0, out: '' };

async function until(ready) {
  for (let i = 0; i < 600 && !ready(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ready(), 'nothing came');
}

test('a question and its answer: the exact fields, nothing of the question itself, and no output', async () => {
  const { calls, address } = await receiver();
  const pc = await setUp(`${address}/#${KEY}`);
  assert.deepEqual(await pc.hook('PreToolUse', QUESTION), SILENT);
  assert.deepEqual(
    pc.notes().filter((name) => name !== 'receiver.json'),
    [`${HASH}.json`],
  );
  await until(() => calls.length === 2);
  assert.deepEqual(
    calls.map(({ call, key }) => [call, key]),
    [
      ['GET /api/news_projects', `Bearer ${KEY}`],
      ['POST /api/send_news', `Bearer ${KEY}`],
    ],
  );
  const { sentAt, ...asked } = calls[1].body;
  assert.equal(calls[1].type, 'application/json');
  assert.deepEqual(asked, {
    version: 1,
    kind: 'asked',
    id: `question:${HASH}:toolu_1`,
    project: 'p1',
    session: HASH,
    questions: [
      { header: 'Colour' },
      { header: 'Ask now' },
      { header: '질문' },
      { header: 'x'.repeat(40) },
    ],
  });
  assert.match(sentAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+00:00$/);

  assert.deepEqual(await pc.hook('PostToolUse', QUESTION), SILENT);
  // The list is kept, so the third call is the news itself.
  await until(() => calls.length === 3);
  const { sentAt: later, ...settled } = calls[2].body;
  assert.deepEqual(settled, {
    version: 1,
    kind: 'settled',
    id: `question:${HASH}:toolu_1`,
    project: 'p1',
    session: HASH,
  });
  assert.ok(later > sentAt);
  assert.deepEqual(pc.notes(), ['receiver.json']);
  assert.ok(!JSON.stringify(calls).includes(SESSION), "Claude's own session id is never sent");
  assert.ok(!readFileSync(join(pc.data, 'question-news', 'receiver.json'), 'utf8').includes(KEY));
});

test('a dismissed question is settled by what follows it, and only once', () =>
  Promise.all(
    ['Interrupt', 'Stop', 'SessionEnd'].map(async (event) => {
      const { calls, address } = await receiver();
      const pc = await setUp(`${address}/#${KEY}`);
      const settled = () => calls.filter((call) => call.body?.kind === 'settled').length;
      await pc.hook('PreToolUse', QUESTION);
      // An answer to another question of the session is not this one's.
      await pc.hook('PostToolUse', { ...QUESTION, tool_use_id: 'toolu_0' });
      assert.ok(pc.notes().includes(`${HASH}.json`));
      assert.deepEqual(await pc.hook(event), SILENT);
      assert.ok(!pc.notes().includes(`${HASH}.json`), event);
      await until(() => settled() === 1);
      await pc.hook('Stop');
      assert.equal(settled(), 1);
    }),
  ));

test('a question asked again in the same turn settles the one before it', async () => {
  const { calls, address } = await receiver();
  const pc = await setUp(`${address}/#${KEY}`);
  const news = () =>
    calls.flatMap(({ body }) => (body ? [[body.kind, body.id.split(':')[2]]] : []));
  await pc.hook('PreToolUse', QUESTION);
  await until(() => news().length === 1);
  await pc.hook('PreToolUse', { ...QUESTION, tool_use_id: 'toolu_2' });
  await until(() => news().length === 3);
  await pc.hook('Stop');
  await until(() => news().length === 4);
  assert.deepEqual(news(), [
    ['asked', 'toolu_1'],
    ['settled', 'toolu_1'],
    ['asked', 'toolu_2'],
    ['settled', 'toolu_2'],
  ]);
});

test('what is not a question leaves no trace, and broken input is silent', async () => {
  const pc = await setUp();
  for (const answer of [
    await pc.hook('Stop'),
    await pc.hook('PreToolUse', { ...QUESTION, tool_name: 'Bash', tool_input: { command: 'x' } }),
    await pc.hook('PreToolUse', { ...QUESTION, tool_input: {} }),
    await pc.run([], '{ broken'),
    await pc.run([], ''),
    await pc.run(['send']),
  ])
    assert.deepEqual(answer, SILENT);
  assert.deepEqual(pc.notes(), []);
});

test('the repository: https and ssh forms, worktrees and folders inside; another one is not sent', async () => {
  const { calls, address } = await receiver();
  const pc = await setUp(`${address}/#${KEY}`, {
    origin: 'https://someone:not-a-real-token@github.com/Example-Owner/example-repo.git',
  });
  const who = ['-c', 'user.name=x', '-c', 'user.email=x@example.com'];
  git(pc.repo, ...who, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(pc.repo, 'worktree', 'add', '-q', '../tree');
  mkdirSync(join(pc.repo, 'src'));
  /** A folder whose origin is this address. */
  const from = (name, url) => {
    const folder = join(pc.repo, '..', name);
    mkdirSync(folder);
    git(folder, 'init', '-q');
    if (url) git(folder, 'remote', 'add', 'origin', url);
    return folder;
  };
  const listed = [
    join(pc.repo, '..', 'tree'),
    join(pc.repo, 'src'),
    from('short', 'git@github.com:example-owner/Example-Repo.git'),
    from('ssh', 'ssh://git@github.com:22/example-owner/example-repo'),
  ];
  const others = [
    join(pc.repo, 'gone'),
    from('none'),
    from('another', 'https://github.com/example-owner/another.git'),
    from('deep', 'https://example.com/deep/example-owner/example-repo.git'),
    from('local', 'C:/example-owner/example-repo.git'),
  ];
  const send = (cwd) => pc.send({ cwd, id: basename(cwd) });
  await Promise.all(listed.map(send));
  await Promise.all(others.map(send));
  const sent = calls.flatMap(({ body }) => (body ? [body.id] : []));
  assert.deepEqual(sent.sort(), ['short', 'src', 'ssh', 'tree']);
  assert.doesNotMatch(JSON.stringify(calls), /someone|not-a-real-token|github/);
});

test(
  'a program named git in the folder of the session is not run',
  { skip: process.platform !== 'win32' },
  async () => {
    const { calls, address } = await receiver();
    const pc = await setUp(`${address}/#${KEY}`);
    // It answers something else than git does, so the repository would not be found.
    copyFileSync(
      join(process.env.SystemRoot, 'System32', 'hostname.exe'),
      join(pc.repo, 'git.exe'),
    );
    assert.deepEqual(await pc.send(), SILENT);
    assert.equal(calls.length, 2);
  },
);

test('no key, or a string of another form: nothing is sent', async () => {
  const { calls, address } = await receiver();
  const texts = [
    undefined,
    address,
    `${address}/#news_short`,
    `${address}/path#${KEY}`,
    `http://localhost:${new URL(address).port}/#${KEY}`,
    `http://someone@127.0.0.1:${new URL(address).port}/#${KEY}`,
  ];
  const cases = texts.map((text) => setUp(text));
  // Without the tests' variable, only https.
  cases.push(setUp(`${address}/#${KEY}`, { local: '' }));
  await Promise.all(cases.map(async (pc) => assert.deepEqual(await (await pc).send(), SILENT)));
  assert.equal(calls.length, 0);
});

test('a refused key is not used again until it changes; the list is kept an hour', () =>
  Promise.all(
    [401, 403].map(async (refusal) => {
      const { calls, answers, address } = await receiver();
      const pc = await setUp(`${address}/#${KEY}`);
      answers.now = refusal;
      await pc.send();
      answers.now = undefined;
      await pc.send();
      assert.equal(calls.length, 1, 'one try, then silence');
      await pc.save(`${address}/#${OTHER_KEY}`);
      await pc.send();
      await pc.send();
      assert.deepEqual(
        calls.slice(1).map(({ call, key }) => [call.split(' ')[0], key]),
        [
          ['GET', `Bearer ${OTHER_KEY}`],
          ['POST', `Bearer ${OTHER_KEY}`],
          ['POST', `Bearer ${OTHER_KEY}`],
        ],
      );
      // An hour later it is asked for again.
      const file = join(pc.data, 'question-news', 'receiver.json');
      const known = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...known, readAt: known.readAt - 61 * 60_000 }));
      await pc.send();
      assert.deepEqual(
        calls.slice(4).map(({ call }) => call.split(' ')[0]),
        ['GET', 'POST'],
      );
    }),
  ));

test('a receiver that fails, redirects, never answers or is not there: one try, no output', async () => {
  await Promise.all(
    [500, 302, 'never'].map(async (now) => {
      const { calls, answers, address } = await receiver();
      const pc = await setUp(`${address}/#${KEY}`);
      await pc.send();
      calls.length = 0;
      answers.now = now;
      assert.deepEqual(await pc.send(), SILENT);
      assert.deepEqual(
        calls.map(({ call }) => call),
        ['POST /api/send_news'],
      );
      // It is no refusal, so the next news is tried again.
      const receiverFile = join(pc.data, 'question-news', 'receiver.json');
      assert.equal(JSON.parse(readFileSync(receiverFile, 'utf8')).refused, undefined);
    }),
  );
  const gone = await setUp(`http://127.0.0.1:1/#${KEY}`);
  assert.deepEqual(await gone.send(), SILENT);
});

test('notes of sessions that never came back are deleted after a day', async () => {
  const { address } = await receiver();
  const pc = await setUp(`${address}/#${KEY}`);
  const folder = join(pc.data, 'question-news');
  mkdirSync(folder);
  for (const [name, hours] of [
    ['old.json', 25],
    ['new.json', 23],
  ]) {
    writeFileSync(join(folder, name), '{}');
    const at = Date.now() / 1000 - hours * 3600;
    utimesSync(join(folder, name), at, at);
  }
  await pc.send();
  assert.deepEqual(pc.notes().sort(), ['new.json', 'receiver.json']);
});
