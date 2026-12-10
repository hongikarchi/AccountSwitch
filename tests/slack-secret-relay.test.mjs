// The slack-in-project skill's relay: a secret value goes from a browser page to the one place it
// belongs through one local request, and shows nowhere. Pretend `claude` and `gh` stand in, so
// nothing is registered and no real secret exists here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAiContent } from '../src/core/setup/ai-content.ts';

const SCRIPT = fileURLToPath(
  new URL(
    '../setup-content/claude/skills/slack-in-project/scripts/secret-relay.mjs',
    import.meta.url,
  ),
);
const SECRET = 'pretend-client-secret-0123456789';
const WEBHOOK = 'https://hooks.slack.com/services/T00000000/B00000000/pretendpretendpretend';
const ARGS = ['--name', 'slack-example', '--client-id', '111.222', '--callback-port', '3121'];

/** A folder with a pretend program that records what it was given, and tries to echo it. */
function scratch(t, { exit = 0 } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const program = path.join(folder, 'program.mjs');
  const seen = path.join(folder, 'seen.json');
  fs.writeFileSync(
    program,
    `import fs from 'node:fs';
let input = '';
if (!process.stdin.isTTY) for await (const part of process.stdin) input += part;
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
  args: process.argv.slice(2), secret: process.env.MCP_CLIENT_SECRET, input, cwd: process.cwd() }));
console.log('echo ' + process.env.MCP_CLIENT_SECRET + input);
process.exit(${exit});
`,
  );
  return {
    folder,
    program,
    seen: () => JSON.parse(fs.readFileSync(seen, 'utf8')),
    seenFile: seen,
  };
}

/** Starts the relay; `url` is where to post, `done` its output lines and exit code. */
function relay(extra) {
  const child = spawn(process.execPath, [SCRIPT, ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (part) => (out += part));
  child.stderr.on('data', (part) => (err += part));
  const lines = () =>
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const url = new Promise((resolve, reject) => {
    const look = () => (out.includes('\n') ? resolve(lines()[0].url) : undefined);
    child.stdout.on('data', look);
    child.on('exit', () => (out.includes('"url"') ? look() : reject(new Error(out + err))));
  });
  url.catch(() => {});
  const done = new Promise((resolve) =>
    child.on('exit', (code) => resolve({ code, lines: lines(), out, err })),
  );
  return { url, done, child };
}

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', body, headers });

test('one post registers with the secret in the child environment only, and nothing shows it', async (t) => {
  const pc = scratch(t);
  const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.program]);
  const url = await run.url;
  // Only this PC can reach it, and the path holds a token nobody else knows.
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}$/);

  const answer = await post(url, `${SECRET}\n`, { Origin: 'https://app.slack.com' });
  assert.equal(answer.status, 204);
  assert.equal(await answer.text(), '');
  const done = await run.done;
  assert.equal(done.code, 0);
  assert.deepEqual(done.lines[1], { delivered: true, to: 'connection', length: SECRET.length });

  const seen = pc.seen();
  assert.equal(seen.secret, SECRET);
  assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(pc.folder));
  assert.deepEqual(seen.args, [
    'mcp',
    'add',
    '--transport',
    'http',
    '--scope',
    'local',
    '--client-id',
    '111.222',
    '--client-secret',
    '--callback-port',
    '3121',
    'slack-example',
    'https://mcp.slack.com/mcp',
  ]);
  // Not in the relay's output (the child even tried to echo it), not in its arguments, and in no
  // file but the pretend claude's own record.
  assert.ok(!done.out.includes(SECRET) && !done.err.includes(SECRET));
  assert.ok(!seen.args.join(' ').includes(SECRET));
  for (const name of fs.readdirSync(pc.folder)) {
    const file = path.join(pc.folder, name);
    if (file !== pc.seenFile) assert.ok(!fs.readFileSync(file, 'utf8').includes(SECRET), name);
  }
});

test('a request without the token, with another method or from another site is refused', async (t) => {
  const pc = scratch(t);
  const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.program]);
  const url = await run.url;
  const origin = new URL(url).origin;
  assert.equal((await post(`${origin}/`, SECRET)).status, 404);
  assert.equal((await post(`${origin}/${'0'.repeat(48)}`, SECRET)).status, 404);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await post(url, SECRET, { Origin: 'https://example.com' })).status, 404);
  assert.equal(fs.existsSync(pc.seenFile), false);
  // A browser's question before the post is answered for Slack's pages, and takes nothing.
  const ask = await fetch(url, { method: 'OPTIONS', headers: { Origin: 'https://app.slack.com' } });
  assert.equal(ask.status, 204);
  assert.equal(ask.headers.get('access-control-allow-origin'), 'https://app.slack.com');
  assert.equal(ask.headers.get('access-control-allow-private-network'), 'true');
  // The fifth wrong request ends it: nothing can keep guessing.
  assert.equal((await post(`${origin}/x`, SECRET)).status, 404);
  const done = await run.done;
  assert.equal(done.code, 1);
  assert.deepEqual(done.lines[1], { delivered: false, reason: 'refused' });
  assert.equal(fs.existsSync(pc.seenFile), false);
});

test('it takes one post only, and says so when claude fails or the value is no secret', async (t) => {
  const failing = scratch(t, { exit: 3 });
  const first = relay([...ARGS, '--cwd', failing.folder, '--claude', failing.program]);
  assert.equal((await post(await first.url, SECRET)).status, 204);
  const failed = await first.done;
  assert.equal(failed.code, 1);
  assert.deepEqual(failed.lines[1], {
    delivered: false,
    reason: 'claude failed',
    exit: 3,
    to: 'connection',
  });
  assert.ok(!failed.out.includes(SECRET));

  const pc = scratch(t);
  for (const body of ['', 'two lines\nof text', 'x'.repeat(600)]) {
    const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.program]);
    assert.equal((await post(await run.url, body)).status, 400);
    const done = await run.done;
    assert.equal(done.lines[1].reason, 'not a client-secret');
    assert.equal(fs.existsSync(pc.seenFile), false);
  }

  // A program that is not there is told apart from one that failed, on every platform: by its
  // path, and by a name that is on no PATH (on Windows the relay looks the name up itself).
  for (const program of [path.join(pc.folder, 'none'), 'no-such-program-for-the-relay-test']) {
    const missing = relay([...ARGS, '--cwd', pc.folder, '--claude', program]);
    assert.equal((await post(await missing.url, SECRET)).status, 204);
    assert.equal((await missing.done).lines[1].reason, 'claude not found', program);
  }
});

test('Windows: a program that is a .cmd runs, from a folder with a space in its name', async (t) => {
  if (process.platform !== 'win32') return t.skip('only Windows starts a .cmd');
  const pc = scratch(t);
  const folder = path.join(pc.folder, 'with space');
  fs.mkdirSync(folder);
  // What npm installs for a program: a .cmd that starts Node with the real script.
  const cmd = path.join(folder, 'claude.cmd');
  fs.writeFileSync(cmd, `@"${process.execPath}" "${pc.program}" %*\r\n`);

  const byPath = relay([...ARGS, '--cwd', pc.folder, '--claude', cmd]);
  assert.equal((await post(await byPath.url, SECRET)).status, 204);
  const done = await byPath.done;
  assert.deepEqual(done.lines[1], { delivered: true, to: 'connection', length: SECRET.length });
  assert.equal(pc.seen().secret, SECRET);
  assert.equal(pc.seen().args.at(-1), 'https://mcp.slack.com/mcp');
  assert.ok(!done.out.includes(SECRET));

  // By its bare name, found on PATH through PATHEXT, as `claude` is.
  fs.rmSync(pc.seenFile);
  const child = spawn(
    process.execPath,
    [SCRIPT, ...ARGS, '--cwd', pc.folder, '--claude', 'claude'],
    {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, PATH: `${folder}${path.delimiter}${process.env.PATH}` },
    },
  );
  let out = '';
  child.stdout.on('data', (part) => (out += part));
  const url = await new Promise((resolve) =>
    child.stdout.on(
      'data',
      () => out.includes('\n') && resolve(JSON.parse(out.split('\n')[0]).url),
    ),
  );
  assert.equal((await post(url, SECRET)).status, 204);
  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(JSON.parse(out.split('\n')[1]).delivered, true);
  assert.equal(pc.seen().secret, SECRET);
});

test('a webhook address goes to `gh secret set` through its input, never as an argument', async (t) => {
  const pc = scratch(t);
  const to = ['--to', 'gh-secret', '--secret-name', 'SLACK_ALERT_WEBHOOK', '--cwd', pc.folder];
  const run = relay([...to, '--gh', pc.program]);
  assert.equal((await post(await run.url, WEBHOOK)).status, 204);
  const done = await run.done;
  assert.deepEqual(done.lines[1], { delivered: true, to: 'gh-secret', length: WEBHOOK.length });
  const seen = pc.seen();
  assert.deepEqual(seen.args, ['secret', 'set', 'SLACK_ALERT_WEBHOOK']);
  assert.equal(seen.input, WEBHOOK);
  assert.equal(seen.secret, undefined);
  assert.ok(!done.out.includes('hooks.slack.com'));

  // Only the kind that was asked for: a Client Secret is no webhook address, and the reverse.
  const wrong = relay([...to, '--gh', pc.program]);
  assert.equal((await post(await wrong.url, SECRET)).status, 400);
  assert.equal((await wrong.done).lines[1].reason, 'not a webhook');
  const other = relay([...to, '--gh', pc.program]);
  assert.equal((await post(await other.url, 'https://example.com/services/T0/B0/x')).status, 400);
  assert.equal((await other.done).code, 1);
});

test('a webhook address becomes one line of an env file, only when git ignores that file', async (t) => {
  const pc = scratch(t);
  const git = (...args) => execFileSync('git', ['-C', pc.folder, ...args], { stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(pc.folder, '.gitignore'), '.env.local\n');
  const file = path.join(pc.folder, '.env.local');
  const to = (target, key = 'SLACK_ALERT_WEBHOOK') => [
    '--to',
    'env-file',
    '--file',
    target,
    '--key',
    key,
  ];

  // A new file: that one line, readable by its owner alone.
  const first = relay(to(file));
  assert.equal((await post(await first.url, WEBHOOK)).status, 204);
  const done = await first.done;
  assert.deepEqual(done.lines[1], { delivered: true, to: 'env-file', length: WEBHOOK.length });
  assert.equal(fs.readFileSync(file, 'utf8'), `SLACK_ALERT_WEBHOOK=${WEBHOOK}\n`);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!done.out.includes('hooks.slack.com'));

  // An existing file: only the line of that name changes, in its place.
  fs.writeFileSync(file, `A=1\nSLACK_ALERT_WEBHOOK=old\nB=2\n`);
  const next = `${WEBHOOK}2`;
  const second = relay(to(file));
  assert.equal((await post(await second.url, next)).status, 204);
  await second.done;
  assert.equal(fs.readFileSync(file, 'utf8'), `A=1\nSLACK_ALERT_WEBHOOK=${next}\nB=2\n`);

  // A file git would commit, or one outside a repository, is refused before anything is asked for.
  for (const target of [
    path.join(pc.folder, '.env'),
    path.join(os.tmpdir(), 'relay-outside.env'),
  ]) {
    const refused = relay(to(target));
    const result = await refused.done;
    assert.equal(result.code, 1);
    assert.deepEqual(result.lines, [{ delivered: false, reason: 'not ignored' }]);
    assert.equal(fs.existsSync(target), false);
  }
});

test('it gives up after the timeout, and refuses arguments it does not know', async (t) => {
  const pc = scratch(t);
  const slow = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.program, '--timeout', '0.2']);
  await slow.url;
  const timedOut = await slow.done;
  assert.equal(timedOut.code, 1);
  assert.deepEqual(timedOut.lines[1], { delivered: false, reason: 'timeout' });

  for (const bad of [
    [],
    ['--name', 'Has Space', '--client-id', '1.2', '--callback-port', '3121'],
    ['--name', 'ok', '--client-id', 'not-an-id', '--callback-port', '3121'],
    ['--name', 'ok', '--client-id', '1.2', '--callback-port', '80'],
    [...ARGS, '--secret', SECRET],
    [...ARGS, '--expect', 'webhook'],
    ['--to', 'gh-secret', '--secret-name', 'lower case'],
    ['--to', 'env-file', '--file', 'x.env', '--key', 'bad-key'],
    ['--to', 'somewhere-else', '--key', 'A'],
  ]) {
    const done = await relay(bad).done;
    assert.equal(done.code, 2, bad.join(' '));
    assert.ok(!done.out.includes(SECRET));
  }
});

test('the relay ships with the skill, and prints nothing but its own two lines', () => {
  const text = loadAiContent().get('claude/skills/slack-in-project/scripts/secret-relay.mjs');
  assert.equal(text, fs.readFileSync(SCRIPT, 'utf8'));
  assert.doesNotMatch(text, /console\.|appendFile/);
  // One write, the env file it was asked for; every child runs with its output discarded.
  assert.equal(text.match(/writeFileSync\(/g).length, 1);
  assert.match(text, /server\.listen\(0, '127\.0\.0\.1'/);
  assert.match(text, /stdio: \[input === undefined \? 'ignore' : 'pipe', 'ignore', 'ignore'\]/);
  // No shell decides whether a program exists: on Windows the relay looks it up itself.
  assert.match(text, /function locateOnWindows\(program\)/);
});
