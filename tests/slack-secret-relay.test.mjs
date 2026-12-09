// The slack-in-project skill's relay: a Slack app's Client Secret goes from a browser page to
// `claude mcp add` through one local request, and shows nowhere. A pretend `claude` stands in, so
// nothing is registered and no real secret exists here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
const ARGS = ['--name', 'slack-example', '--client-id', '111.222', '--callback-port', '3121'];

/** A folder with a pretend `claude` that records what it was given, and never prints. */
function scratch(t, { exit = 0 } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const claude = path.join(folder, 'claude.mjs');
  const seen = path.join(folder, 'seen.json');
  fs.writeFileSync(
    claude,
    `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
  args: process.argv.slice(2), secret: process.env.MCP_CLIENT_SECRET, cwd: process.cwd() }));
console.log('echo ' + process.env.MCP_CLIENT_SECRET);
process.exit(${exit});
`,
  );
  return { folder, claude, seen: () => JSON.parse(fs.readFileSync(seen, 'utf8')), seenFile: seen };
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
  const done = new Promise((resolve) =>
    child.on('exit', (code) => resolve({ code, lines: lines(), out, err })),
  );
  return { url, done, child };
}

const post = (url, body, headers = {}) => fetch(url, { method: 'POST', body, headers });

test('one post registers with the secret in the child environment only, and nothing shows it', async (t) => {
  const pc = scratch(t);
  const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.claude]);
  const url = await run.url;
  // Only this PC can reach it, and the path holds a token nobody else knows.
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}$/);

  const answer = await post(url, `${SECRET}\n`, { Origin: 'https://app.slack.com' });
  assert.equal(answer.status, 204);
  assert.equal(await answer.text(), '');
  const done = await run.done;
  assert.equal(done.code, 0);
  assert.deepEqual(done.lines[1], { registered: true, exit: 0, length: SECRET.length });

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
  const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.claude]);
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
  assert.deepEqual(done.lines[1], { registered: false, reason: 'refused' });
  assert.equal(fs.existsSync(pc.seenFile), false);
});

test('it takes one post only, and says so when claude fails or the value is no secret', async (t) => {
  const failing = scratch(t, { exit: 3 });
  const first = relay([...ARGS, '--cwd', failing.folder, '--claude', failing.claude]);
  assert.equal((await post(await first.url, SECRET)).status, 204);
  const failed = await first.done;
  assert.equal(failed.code, 1);
  assert.deepEqual(failed.lines[1], { registered: false, reason: 'claude failed', exit: 3 });
  assert.ok(!failed.out.includes(SECRET));

  const pc = scratch(t);
  for (const body of ['', 'two lines\nof text', 'x'.repeat(600)]) {
    const run = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.claude]);
    assert.equal((await post(await run.url, body)).status, 400);
    const done = await run.done;
    assert.equal(done.lines[1].reason, 'not a secret');
    assert.equal(fs.existsSync(pc.seenFile), false);
  }

  const missing = relay([...ARGS, '--cwd', pc.folder, '--claude', path.join(pc.folder, 'none')]);
  assert.equal((await post(await missing.url, SECRET)).status, 204);
  assert.equal((await missing.done).lines[1].reason, 'claude not found');
});

test('it gives up after the timeout, and refuses arguments it does not know', async (t) => {
  const pc = scratch(t);
  const slow = relay([...ARGS, '--cwd', pc.folder, '--claude', pc.claude, '--timeout', '0.2']);
  await slow.url;
  const timedOut = await slow.done;
  assert.equal(timedOut.code, 1);
  assert.deepEqual(timedOut.lines[1], { registered: false, reason: 'timeout' });

  for (const bad of [
    [],
    ['--name', 'Has Space', '--client-id', '1.2', '--callback-port', '3121'],
    ['--name', 'ok', '--client-id', 'not-an-id', '--callback-port', '3121'],
    ['--name', 'ok', '--client-id', '1.2', '--callback-port', '80'],
    [...ARGS, '--secret', SECRET],
  ]) {
    const run = relay(bad);
    const done = await run.done.finally(() => run.url.catch(() => {}));
    assert.equal(done.code, 2, bad.join(' '));
    assert.ok(!done.out.includes(SECRET));
  }
});

test('the relay ships with the skill, and writes the secret nowhere', () => {
  const text = loadAiContent().get('claude/skills/slack-in-project/scripts/secret-relay.mjs');
  assert.equal(text, fs.readFileSync(SCRIPT, 'utf8'));
  // No file is written and nothing but its two JSON lines is printed.
  assert.doesNotMatch(text, /node:fs|writeFile|appendFile|console\./);
  assert.match(text, /server\.listen\(0, '127\.0\.0\.1'/);
  assert.match(text, /stdio: 'ignore'/);
});
