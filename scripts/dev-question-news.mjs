import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { openPage, startEngine } from '../tests/helpers/engine/start-engine.mjs';

// Waiting questions (SPEC 3.11, ADR-045) in real sessions of Claude Code, one after another:
//
//   node scripts/dev-question-news.mjs [rounds]     1 round when not given, 8 short sessions each
//
// The engine that `npm run test:rust` builds turns the switch, on a scratch home. Claude Code is
// ACCOUNTSWITCH_CLAUDE_PATH or `claude` on the PATH, with its sign-in on this computer (Haiku). The
// settings the switch writes are handed over with `--settings`, so ~/.claude/settings.json is neither
// read for it nor changed; the key, the repository and the receiver are made up and deleted at the
// end. A row each: how long the question, the answer and the close took with the hooks (on) and
// without them (off), and what the receiver got. `printed` must be empty. A turn is closed a second
// after its end, as a person does; at once would take about half a second longer with the hooks on
// (ADR-045, Consequences).

const WAYS = {
  answered: { behavior: 'allow' },
  refused: { behavior: 'deny', message: 'No answer.' },
  interrupted: { behavior: 'deny', message: 'No answer.', interrupt: true },
  closed: undefined,
};
const PROMPT =
  'Use the AskUserQuestion tool once: header Color, question Which color?, options Red and Blue. ' +
  'If it is refused, do not ask again. Then reply with the single word done.';
const SESSION_MS = 60_000;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-try-')));
const home = join(root, 'home');
const repo = join(root, 'repo');
const data = join(root, 'data');
for (const folder of [repo, data]) mkdirSync(folder);
execFileSync('git', ['init', '-q'], { cwd: repo });
const origin = 'https://github.com/example-owner/example-repo.git';
execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: repo });

const news = [];
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.method === 'GET') {
    const projects = [{ repository: 'example-owner/example-repo', project: 'p1' }];
    response.end(JSON.stringify({ projects }));
  } else {
    news.push(JSON.parse(body));
    response.writeHead(204).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));

const { platform } = process;
process.env.ACCOUNTSWITCH_DATA = data;
process.env.ACCOUNTSWITCH_NEWS_LOCAL_HTTP = '1';
// Never in the real macOS keychain.
const security = resolve('tests/helpers/fake-security.mjs');
process.env.FAKE_KEYCHAIN_FILE = join(root, 'keychain.json');
if (platform === 'darwin') process.env.ACCOUNTSWITCH_SECRET_SECURITY = security;
for (const skill of ['project-manager', 'secret-store'])
  cpSync(`setup-content/claude/skills/${skill}`, join(home, '.claude', 'skills', skill), {
    recursive: true,
  });
const claude = process.env.ACCOUNTSWITCH_CLAUDE_PATH || 'claude';
const app = await startEngine({
  directory: data,
  home,
  by: 'rust',
  env: { ACCOUNTSWITCH_CLAUDE_PATH: claude === 'claude' ? '' : claude, PATH: process.env.PATH },
  standIns: platform === 'darwin' ? { programs: { security } } : {},
});
const ask = await openPage(app);
const key = {
  name: 'PROJECT_MANAGER_NEWS',
  kind: 'key',
  value: `http://127.0.0.1:${server.address().port}/#news_${'a'.repeat(43)}`,
};
for (const [method, path, body] of [
  ['POST', '/api/v1/secrets', key],
  ['PUT', '/api/v1/setup/question-news', { on: true }],
]) {
  const [status, answer] = await ask(method, path, body);
  if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(answer)}`);
}
await app.close();
const settings = { on: join(home, '.claude', 'settings.json'), off: join(root, 'off.json') };
writeFileSync(settings.off, '{}');

/** A session as a host such as Paseo runs it: the question comes here, and is met in one way. */
async function session(way, hooks) {
  const child = spawn(
    claude,
    [
      ...['-p', '--model', 'haiku', '--verbose', '--no-session-persistence'],
      ...['--input-format', 'stream-json', '--output-format', 'stream-json'],
      ...['--permission-prompt-tool', 'stdio', '--settings', settings[hooks]],
    ],
    { cwd: repo, windowsHide: true },
  );
  const stop = setTimeout(() => child.kill(), SESSION_MS);
  const closed = new Promise((done) => child.on('close', done));
  const say = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  let printed = '';
  child.stderr.on('data', (part) => (printed += part));
  say({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
  say({ type: 'user', message: { role: 'user', content: PROMPT } });
  const row = { way, hooks };
  let id = '';
  let from = 0;
  const since = () => Math.round(performance.now() - from);
  const end = () => {
    from = performance.now();
    child.stdin.end();
  };
  for await (const line of createInterface({ input: child.stdout })) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      printed += line;
      continue;
    }
    const { type, request } = message;
    if (type === 'system' && message.subtype === 'init') id = message.session_id;
    if (type === 'assistant' && message.message.content.some((part) => part.type === 'tool_use'))
      from = performance.now();
    if (type === 'control_request' && request.subtype === 'can_use_tool') {
      row.questionMs = since();
      // Long enough for the news of the question to be on its way, as with a person.
      await new Promise((done) => setTimeout(done, 1000));
      if (!WAYS[way]) {
        end();
        continue;
      }
      const response = { ...WAYS[way] };
      if (response.behavior === 'allow')
        response.updatedInput = { ...request.input, answers: { 'Which color?': 'Red' } };
      from = performance.now();
      say({
        type: 'control_response',
        response: { subtype: 'success', request_id: message.request_id, response },
      });
    }
    if (type === 'user') row.answerMs ??= since();
    if (type === 'result' && WAYS[way]) {
      await new Promise((done) => setTimeout(done, 1000));
      end();
    }
  }
  await closed;
  clearTimeout(stop);
  row.closeMs = since();
  row.printed = printed.trim();
  return { id: createHash('sha256').update(id).digest('hex').slice(0, 32), row };
}

/** What the receiver got of a session. Two senders can overtake each other, so by their own time. */
const newsOf = (id) =>
  news
    .filter((item) => item.session === id)
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt))
    .map((item) => item.kind)
    .join(', ');

const sessions = [];
try {
  for (let round = Number(process.argv[2]) || 1; round > 0; round--)
    for (const way of Object.keys(WAYS))
      for (const hooks of ['off', 'on']) {
        sessions.push(await session(way, hooks));
        console.log(`${sessions.length}: ${way}, ${hooks}`);
      }
  // The news is sent behind the session's back, so the last may still be on its way.
  const want = sessions.filter(({ row }) => row.hooks === 'on').length * 2;
  for (let i = 0; i < 60 && news.length < want; i++) await new Promise((d) => setTimeout(d, 1000));
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.table(sessions.map(({ id, row }) => ({ ...row, news: newsOf(id) })));
