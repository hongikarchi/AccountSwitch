// The slack-in-project skill's bot tool: it works in Slack as the project's bot through Slack's Web
// API, and keeps the bot's token where it shows nowhere. A pretend Slack on 127.0.0.1 and a pretend
// keychain stand in, so no real Slack is called and no real token exists here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAiContent } from '../src/core/setup/ai-content.ts';

const FOLDER = '../setup-content/claude/skills/slack-in-project/scripts/';
const SCRIPT = fileURLToPath(new URL(`${FOLDER}slack-bot.mjs`, import.meta.url));
const RELAY = fileURLToPath(new URL(`${FOLDER}secret-relay.mjs`, import.meta.url));
// Put together here, so that this file holds nothing that looks like a token to a scanner.
const pretend = (kind) => [kind, '000000000000', 'pretend'.repeat(3)].join('-');
const TOKEN = pretend('xoxb');
const USER_TOKEN = pretend('xoxp');
const BOT = 'slack-bot-example';
/** What every post and edit carries unless previews were asked for. */
const QUIET = { unfurl_links: 'false', unfurl_media: 'false' };

function scratch(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-bot-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Runs a Node script to its end without blocking this process, which is also the pretend Slack. */
function node(script, args, { env = {}, input = '' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (part) => (out += part));
    child.stderr.on('data', (part) => (err += part));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', (code) => {
      let json;
      try {
        json = JSON.parse(out.trim().split('\n').at(-1));
      } catch {
        json = undefined;
      }
      resolve({ code, out, err, json });
    });
  });
}

/** A pretend Slack. `answers[method]` is an answer, or a function of the request's form fields. */
async function pretendSlack(t, answers = {}) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const body = Buffer.concat(parts);
      const url = new URL(request.url, 'http://127.0.0.1');
      const method = url.pathname.replace(/^\/api\//, '');
      const seen = {
        method,
        path: url.pathname,
        verb: request.method,
        authorization: request.headers.authorization,
        type: request.headers['content-type'],
        form: Object.fromEntries(new URLSearchParams(body.toString('utf8'))),
        size: body.length,
      };
      requests.push(seen);
      const answer = answers[method] ?? answers[url.pathname] ?? { ok: true };
      const made = typeof answer === 'function' ? answer(seen, requests) : answer;
      const { status = 200, headers = {}, raw, ...json } = made;
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      response.end(raw ?? JSON.stringify(json));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, api: `${origin}/api/`, requests };
}

/** A PC whose token store is a plain file in a scratch folder, with the token already kept. */
async function pc(t, slack) {
  const home = scratch(t);
  const env = { SLACK_BOT_STORE: 'file', SLACK_BOT_HOME: home, SLACK_BOT_API: slack?.api ?? '' };
  if (!slack) delete env.SLACK_BOT_API;
  const kept = await node(SCRIPT, ['store', '--bot', BOT], { env, input: `${TOKEN}\n` });
  assert.equal(kept.code, 0, kept.out);
  return { home, env, bot: (...args) => node(SCRIPT, [...args, '--bot', BOT], { env }) };
}

test('the token is kept through the keychain command and is on no command line', async (t) => {
  const folder = scratch(t);
  const items = path.join(folder, 'items.json');
  const calls = path.join(folder, 'calls.json');
  const security = path.join(folder, 'security.mjs');
  // A pretend `security`: it keeps items in a file and records every command line it was given.
  fs.writeFileSync(
    security,
    `import fs from 'node:fs';
const load = (file, empty) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : empty);
const args = process.argv.slice(2);
const calls = load(${JSON.stringify(calls)}, []);
calls.push(args);
fs.writeFileSync(${JSON.stringify(calls)}, JSON.stringify(calls));
const items = load(${JSON.stringify(items)}, {});
const flag = (list, name) => list[list.indexOf(name) + 1];
if (args[0] === '-i') {
  let input = '';
  for await (const part of process.stdin) input += part;
  const words = input.trim().split(' ');
  if (words[0] !== 'add-generic-password') process.exit(1);
  items[flag(words, '-s') + '/' + flag(words, '-a')] = flag(words, '-w');
} else if (args[0] === 'find-generic-password') {
  const value = items[flag(args, '-s') + '/' + flag(args, '-a')];
  if (value === undefined) process.exit(44);
  console.log(value);
} else if (args[0] === 'delete-generic-password') {
  delete items[flag(args, '-s') + '/' + flag(args, '-a')];
} else process.exit(2);
fs.writeFileSync(${JSON.stringify(items)}, JSON.stringify(items));
`,
  );
  const slack = await pretendSlack(t, {
    'auth.test': { ok: true, team: 'Example', team_id: 'T0000000001', user: 'claude_bot' },
  });
  const env = {
    SLACK_BOT_STORE: 'keychain',
    SLACK_BOT_KEYCHAIN: security,
    SLACK_BOT_API: slack.api,
  };
  const run = (args, input) => node(SCRIPT, args, { env, input });

  const kept = await run(['store', '--bot', BOT], `${TOKEN}\n`);
  assert.deepEqual(kept.json, { ok: true, stored: true, store: 'keychain', length: TOKEN.length });
  assert.deepEqual(JSON.parse(fs.readFileSync(items, 'utf8')), {
    [`slack-in-project/${BOT}`]: TOKEN,
  });
  const who = await run(['whoami', '--bot', BOT]);
  assert.equal(who.json.team, 'Example');
  assert.equal(slack.requests[0].authorization, `Bearer ${TOKEN}`);
  const gone = await run(['forget', '--bot', BOT]);
  assert.deepEqual(gone.json, { ok: true, forgotten: true });
  const after = await run(['whoami', '--bot', BOT]);
  assert.equal(after.code, 1);
  assert.equal(after.json.error, 'no token');

  // The value was on no command line and in nothing the tool printed.
  assert.ok(!fs.readFileSync(calls, 'utf8').includes(TOKEN));
  for (const result of [kept, who, gone, after])
    assert.ok(!(result.out + result.err).includes(TOKEN));
});

test('a token file is the owner’s alone, and on Windows it is encrypted for that user', async (t) => {
  const home = scratch(t);
  const native = process.platform === 'win32' ? 'dpapi' : 'file';
  const env = { SLACK_BOT_STORE: native, SLACK_BOT_HOME: home };
  const kept = await node(SCRIPT, ['store', '--bot', BOT], { env, input: TOKEN });
  assert.deepEqual(kept.json, { ok: true, stored: true, store: native, length: TOKEN.length });
  const file = path.join(home, `${BOT}.token`);
  const text = fs.readFileSync(file, 'utf8');
  if (process.platform === 'win32') {
    // Really encrypted by Windows, and really read back (the store checks that itself).
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes('xoxb-'));
    assert.match(text.trim(), /^[A-Za-z0-9+/=]{40,}$/);
  } else {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const slack = await pretendSlack(t);
  const who = await node(SCRIPT, ['whoami', '--bot', BOT], {
    env: { ...env, SLACK_BOT_API: slack.api },
  });
  assert.equal(who.code, 0, who.out);
  assert.equal(slack.requests[0].authorization, `Bearer ${TOKEN}`);
  await node(SCRIPT, ['forget', '--bot', BOT], { env });
  assert.equal(fs.existsSync(file), false);
});

test('only a bot token is kept, and wrong arguments end before anything is sent', async (t) => {
  const home = scratch(t);
  const env = { SLACK_BOT_STORE: 'file', SLACK_BOT_HOME: home };
  for (const value of [
    USER_TOKEN,
    'https://hooks.slack.com/services/T00000000/B00000000/pretendpretendpretend',
    'pretend-client-secret-0123456789',
    '',
    `${TOKEN} extra`,
  ]) {
    const refused = await node(SCRIPT, ['store', '--bot', BOT], { env, input: value });
    assert.equal(refused.code, 1, value);
    assert.equal(refused.json.error, 'not a bot token');
    assert.ok(!value || !refused.out.includes(value));
  }
  assert.deepEqual(fs.readdirSync(home), []);

  const slack = await pretendSlack(t);
  const ready = await pc(t, slack);
  for (const bad of [
    [],
    ['explode', '--bot', BOT],
    ['post', '--channel', 'C0000000001'],
    ['post', '--bot', BOT, '--channel', 'general', '--text', 'x'],
    ['post', '--bot', BOT, '--channel', 'D0000000001', '--text', 'x'],
    ['post', '--bot', BOT, '--channel', 'C0000000001', '--text', 'x', '--token', TOKEN],
    ['post', '--bot', BOT, '--channel', 'C0000000001'],
    ['edit', '--bot', BOT, '--channel', 'C0000000001', '--ts', 'yesterday', '--text', 'x'],
    [
      'react',
      '--bot',
      BOT,
      '--channel',
      'C0000000001',
      '--ts',
      '1700000000.000100',
      '--emoji',
      'a b',
    ],
    ['invite', '--bot', BOT, '--channel', 'C0000000001', '--users', 'someone@example.com'],
    ['whoami', '--bot', 'Has Space'],
    ['describe', '--bot', BOT, '--channel', 'C0000000001'],
  ]) {
    const done = await node(SCRIPT, bad, { env: ready.env });
    assert.equal(done.code, 2, bad.join(' '));
    assert.deepEqual(done.json, { ok: false, error: 'arguments' });
  }
  assert.equal(slack.requests.length, 0);
});

test('the token goes to Slack and to a pretend Slack on this PC, nowhere else', async (t) => {
  const ready = await pc(t);
  for (const api of [
    'https://example.com/api/',
    'http://127.0.0.1.example.com:8080/api/',
    'http://localhost:8080/api/',
    'http://127.0.0.1:8080/other/',
  ]) {
    const done = await node(SCRIPT, ['whoami', '--bot', BOT], {
      env: { ...ready.env, SLACK_BOT_API: api },
    });
    assert.equal(done.code, 2, api);
  }
  const text = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(text, /return 'https:\/\/slack\.com\/api\/';/);
  assert.match(text, /url\.protocol === 'https:' && url\.hostname === 'files\.slack\.com'/);
});

test('posting, replying, editing, deleting and reactions go out as Slack documents them', async (t) => {
  const slack = await pretendSlack(t, {
    'chat.postMessage': { ok: true, channel: 'C0000000001', ts: '1700000000.000100' },
    'chat.update': { ok: true, channel: 'C0000000001', ts: '1700000000.000100' },
    'chat.delete': { ok: true, channel: 'C0000000001', ts: '1700000000.000100' },
  });
  const { bot, home } = await pc(t, slack);
  const note = path.join(home, 'post.txt');
  const korean = '예약 취소 버튼 위치 변경\n- 현재: 예약 상세 화면 맨 아래\n- 미정: 버튼 위치';
  fs.writeFileSync(note, `${korean}\n`);
  const where = ['--channel', 'C0000000001'];
  const at = [...where, '--ts', '1700000000.000100'];

  const posted = await bot('post', ...where, '--text-file', note);
  assert.deepEqual(posted.json, { ok: true, channel: 'C0000000001', ts: '1700000000.000100' });
  await bot('post', ...where, '--thread', '1700000000.000100', '--text', '조사: 후보 둘');
  await bot('post', ...where, '--text', '*old form*', '--format', 'mrkdwn');
  await bot('edit', ...at, '--text', '결정: 상단 오른쪽');
  await bot('delete', ...at);
  await bot('react', ...at, '--emoji', ':white_check_mark:');
  await bot('unreact', ...at, '--emoji', 'eyes');

  const [post, reply, old, edit, del, react, unreact] = slack.requests;
  assert.deepEqual(post.form, { channel: 'C0000000001', markdown_text: korean, ...QUIET });
  assert.equal(post.method, 'chat.postMessage');
  assert.equal(post.verb, 'POST');
  assert.equal(post.authorization, `Bearer ${TOKEN}`);
  assert.match(post.type, /^application\/x-www-form-urlencoded/);
  assert.deepEqual(reply.form, {
    channel: 'C0000000001',
    thread_ts: '1700000000.000100',
    markdown_text: '조사: 후보 둘',
    ...QUIET,
  });
  assert.deepEqual(old.form, { channel: 'C0000000001', text: '*old form*', ...QUIET });
  assert.equal(edit.method, 'chat.update');
  assert.deepEqual(edit.form, {
    channel: 'C0000000001',
    ts: '1700000000.000100',
    markdown_text: '결정: 상단 오른쪽',
    ...QUIET,
  });
  assert.equal(del.method, 'chat.delete');
  assert.deepEqual(del.form, { channel: 'C0000000001', ts: '1700000000.000100' });
  assert.equal(react.method, 'reactions.add');
  assert.deepEqual(react.form, {
    channel: 'C0000000001',
    timestamp: '1700000000.000100',
    name: 'white_check_mark',
  });
  assert.equal(unreact.method, 'reactions.remove');
  assert.equal(unreact.form.name, 'eyes');

  const long = await bot('post', ...where, '--text', 'x'.repeat(12001));
  assert.equal(long.code, 1);
  assert.equal(long.json.error, 'text too long');
  assert.equal(slack.requests.length, 7);
});

test('reading gives what a reader needs, page after page, and no e-mail addresses', async (t) => {
  const slack = await pretendSlack(t, {
    'conversations.history': (seen) =>
      seen.form.cursor
        ? { ok: true, messages: [{ ts: '1700000000.000100', user: 'U0000000001', text: 'older' }] }
        : {
            ok: true,
            has_more: true,
            response_metadata: { next_cursor: 'next' },
            messages: [
              {
                ts: '1700000000.000300',
                user: 'U0000000002',
                app_id: 'A0000000001',
                text: 'newest',
                thread_ts: '1700000000.000300',
                reply_count: 2,
                reactions: [{ name: 'eyes', count: 1, users: ['U0000000001'] }],
                files: [
                  {
                    id: 'F0000000001',
                    name: 'shot.png',
                    mimetype: 'image/png',
                    size: 10,
                    url_private: 'x',
                  },
                ],
                blocks: [{ type: 'rich_text' }],
              },
            ],
          },
    'conversations.list': {
      ok: true,
      channels: [
        { id: 'C0000000001', name: 'general', is_member: true, is_general: true, num_members: 3 },
        { id: 'G0000000002', name: 'quiet', is_private: true, is_member: false },
      ],
    },
    'users.list': {
      ok: true,
      members: [
        { id: 'U0000000001', real_name: 'A Person', profile: { email: 'person@example.com' } },
        { id: 'U0000000003', name: 'claude_bot', is_bot: true, profile: {} },
        { id: 'U0000000004', name: 'gone', deleted: true },
      ],
    },
  });
  const { bot } = await pc(t, slack);
  const read = await bot(
    'read',
    '--channel',
    'C0000000001',
    '--oldest',
    '1700000000',
    '--limit',
    '50',
  );
  assert.deepEqual(read.json.messages, [
    {
      ts: '1700000000.000300',
      user: 'U0000000002',
      app_id: 'A0000000001',
      text: 'newest',
      reply_count: 2,
      reactions: [{ name: 'eyes', users: ['U0000000001'] }],
      files: [{ id: 'F0000000001', name: 'shot.png', mimetype: 'image/png', size: 10 }],
    },
    { ts: '1700000000.000100', user: 'U0000000001', text: 'older' },
  ]);
  assert.equal(slack.requests[0].form.oldest, '1700000000');
  assert.equal(slack.requests[0].form.limit, '50');
  assert.equal(slack.requests[1].form.cursor, 'next');

  const channels = await bot('channels');
  assert.deepEqual(channels.json.channels, [
    { id: 'C0000000001', name: 'general', member: true, general: true, members: 3 },
    { id: 'G0000000002', name: 'quiet', private: true, member: false },
  ]);
  assert.equal(slack.requests[2].form.types, 'public_channel,private_channel');
  assert.equal(slack.requests[2].form.exclude_archived, 'true');

  const users = await bot('users');
  assert.deepEqual(users.json.users, [
    { id: 'U0000000001', name: 'A Person' },
    { id: 'U0000000003', name: 'claude_bot', bot: true },
  ]);
  assert.ok(!users.out.includes('example.com'));

  await bot('thread', '--channel', 'C0000000001', '--ts', '1700000000.000300');
  assert.equal(slack.requests.at(-1).method, 'conversations.replies');
  assert.equal(slack.requests.at(-1).form.ts, '1700000000.000300');
});

test('channels are created, described, joined, filled, renamed and archived by their methods', async (t) => {
  const slack = await pretendSlack(t, {
    'conversations.create': { ok: true, channel: { id: 'C0000000009', name: '개발' } },
  });
  const { bot } = await pc(t, slack);
  const made = await bot('create', '--name', '개발');
  assert.deepEqual(made.json, { ok: true, channel: 'C0000000009', name: '개발' });
  await bot('describe', '--channel', 'C0000000009', '--purpose', '앱을 고치는 주제');
  await bot('join', '--channel', 'C0000000001');
  await bot('invite', '--channel', 'C0000000009', '--users', 'U0000000001,U0000000002');
  await bot('rename', '--channel', 'C0000000009', '--name', 'dev');
  await bot('archive', '--channel', 'C0000000009');
  await bot('members', '--channel', 'C0000000009');
  assert.deepEqual(
    slack.requests.map((request) => request.method),
    [
      'conversations.create',
      'conversations.setPurpose',
      'conversations.join',
      'conversations.invite',
      'conversations.rename',
      'conversations.archive',
      'conversations.members',
    ],
  );
  assert.deepEqual(slack.requests[1].form, { channel: 'C0000000009', purpose: '앱을 고치는 주제' });
  assert.equal(slack.requests[3].form.users, 'U0000000001,U0000000002');
});

test('Slack’s refusal is passed on by its name, a wait is obeyed, and no answer shows the token', async (t) => {
  let tries = 0;
  const slack = await pretendSlack(t, {
    'chat.postMessage': () =>
      ++tries < 3
        ? { status: 429, headers: { 'Retry-After': '0' }, ok: false, error: 'ratelimited' }
        : { ok: true, channel: 'C0000000001', ts: '1700000000.000100' },
    'conversations.join': { ok: false, error: 'missing_scope', needed: 'channels:join' },
    'chat.delete': { ok: false, error: 'cant_delete_message' },
    // A pretend Slack that repeats the token it was sent.
    'auth.test': (seen) => ({ ok: true, team: seen.authorization }),
    'conversations.archive': { raw: '<html>not json</html>' },
  });
  const { bot } = await pc(t, slack);
  const posted = await bot('post', '--channel', 'C0000000001', '--text', 'x');
  assert.equal(posted.code, 0, posted.out);
  assert.equal(tries, 3);

  const joined = await bot('join', '--channel', 'C0000000002');
  assert.equal(joined.code, 1);
  assert.deepEqual(joined.json, {
    ok: false,
    error: 'missing_scope',
    method: 'conversations.join',
    needed: 'channels:join',
  });
  const deleted = await bot('delete', '--channel', 'C0000000001', '--ts', '1700000000.000100');
  assert.equal(deleted.json.error, 'cant_delete_message');

  const who = await bot('whoami');
  assert.equal(who.json.team, 'Bearer [token]');
  const broken = await bot('archive', '--channel', 'C0000000001');
  assert.equal(broken.json.error, 'no answer from Slack');
  for (const result of [posted, joined, deleted, who, broken])
    assert.ok(!(result.out + result.err).includes(TOKEN));
});

test('a file is uploaded in Slack’s three steps, and the bytes travel without the token', async (t) => {
  let origin = '';
  const slack = await pretendSlack(t, {
    'files.getUploadURLExternal': () => ({
      ok: true,
      upload_url: `${origin}/upload/v1/pretend`,
      file_id: 'F0000000007',
    }),
    '/upload/v1/pretend': { raw: 'OK - 5' },
  });
  origin = slack.origin;
  const { bot, home } = await pc(t, slack);
  const file = path.join(home, '그림.png');
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4, 5]));
  const done = await bot(
    'upload',
    '--channel',
    'C0000000001',
    '--file',
    file,
    '--comment',
    '참고 그림',
  );
  assert.deepEqual(done.json, { ok: true, file_id: 'F0000000007', name: '그림.png', size: 5 });
  const [ask, bytes, complete] = slack.requests;
  assert.deepEqual(ask.form, { filename: '그림.png', length: '5' });
  assert.equal(bytes.authorization, undefined);
  assert.equal(bytes.size, 5);
  assert.equal(bytes.type, 'application/octet-stream');
  assert.deepEqual(complete.form, {
    files: JSON.stringify([{ id: 'F0000000007', title: '그림.png' }]),
    channel_id: 'C0000000001',
    initial_comment: '참고 그림',
  });

  // An upload address that is not Slack's gets no bytes.
  const elsewhere = await pretendSlack(t, {
    'files.getUploadURLExternal': {
      ok: true,
      upload_url: 'https://example.com/up',
      file_id: 'F0000000008',
    },
  });
  const other = await pc(t, elsewhere);
  const refused = await other.bot('upload', '--channel', 'C0000000001', '--file', file);
  assert.equal(refused.json.error, 'upload address is not Slack');
  assert.equal(elsewhere.requests.length, 1);
});

test('a file is read only from Slack, and the token follows no address that leaves it', async (t) => {
  let origin = '';
  const info = (address) => ({
    ok: true,
    file: { name: 'shot.png', mimetype: 'image/png', size: 4, url_private_download: address },
  });
  const slack = await pretendSlack(t, {
    'files.info': (seen) =>
      seen.form.file === 'F0000000001'
        ? info(`${origin}/files-pri/T1-F1/download/shot.png`)
        : seen.form.file === 'F0000000002'
          ? info('https://example.com/elsewhere.png')
          : seen.form.file === 'F0000000003'
            ? info(`${origin}/files-pri/moved`)
            : info(`${origin}/files-pri/sign-in`),
    '/files-pri/T1-F1/download/shot.png': { raw: 'PNG!', headers: { 'Content-Type': 'image/png' } },
    '/files-pri/moved': {
      status: 302,
      headers: { Location: 'https://example.com/caught' },
      raw: '',
    },
    '/files-pri/sign-in': { raw: '<html>sign in</html>', headers: { 'Content-Type': 'text/html' } },
  });
  origin = slack.origin;
  const { bot, home } = await pc(t, slack);
  const out = path.join(home, 'shot.png');

  const got = await bot('download', '--file-id', 'F0000000001', '--out', out);
  assert.equal(got.code, 0, got.out);
  assert.equal(fs.readFileSync(out, 'utf8'), 'PNG!');
  assert.equal(slack.requests[1].authorization, `Bearer ${TOKEN}`);
  assert.equal(slack.requests[1].verb, 'GET');

  const again = await bot('download', '--file-id', 'F0000000001', '--out', out);
  assert.equal(again.json.error, 'out exists');

  const before = slack.requests.length;
  const outside = await bot('download', '--file-id', 'F0000000002', '--out', path.join(home, 'a'));
  assert.equal(outside.json.error, 'file is not kept by Slack');
  assert.equal(slack.requests.length, before + 1); // files.info only

  const moved = await bot('download', '--file-id', 'F0000000003', '--out', path.join(home, 'b'));
  assert.equal(moved.json.error, 'file is not kept by Slack');
  const page = await bot('download', '--file-id', 'F0000000004', '--out', path.join(home, 'c'));
  assert.equal(page.json.error, 'file not readable');
  for (const name of ['a', 'b', 'c']) assert.equal(fs.existsSync(path.join(home, name)), false);
});

test('a channel’s canvas is found, or made once, by the way the workspace allows', async (t) => {
  let info = { ok: true, channel: { id: 'C0000000001', properties: {} } };
  let refusal;
  const slack = await pretendSlack(t, {
    'conversations.info': () => info,
    'conversations.canvases.create': () =>
      refusal ? { ok: false, error: refusal } : { ok: true, canvas_id: 'F0000000011' },
    'canvases.create': { ok: true, canvas_id: 'F0000000012' },
  });
  const { bot } = await pc(t, slack);
  const where = ['--channel', 'C0000000001'];

  assert.deepEqual((await bot('board-find', ...where)).json, { ok: true, canvas: null });
  const made = await bot('board-create', ...where, '--title', '현황판');
  assert.deepEqual(made.json, { ok: true, canvas: 'F0000000011', created: true });
  assert.deepEqual(slack.requests.at(-1).form, { channel_id: 'C0000000001', title: '현황판' });

  // A workspace whose plan has no channel canvas: one canvas as a tab of the channel instead.
  refusal = 'team_tier_cannot_create_channel_canvases';
  const tab = await bot('board-create', ...where);
  assert.deepEqual(tab.json, { ok: true, canvas: 'F0000000012', created: true, kind: 'tab' });
  assert.equal(slack.requests.at(-1).method, 'canvases.create');
  assert.equal(slack.requests.at(-1).form.channel_id, 'C0000000001');

  // Any other refusal is passed on, and nothing else is tried.
  refusal = 'missing_scope';
  const before = slack.requests.length;
  const refused = await bot('board-create', ...where);
  assert.equal(refused.json.error, 'missing_scope');
  assert.equal(slack.requests.length, before + 2);

  // One that is already there is answered, never made a second time.
  info = {
    ok: true,
    channel: { properties: { canvas: { file_id: 'F0000000021', is_empty: false } } },
  };
  const count = slack.requests.length;
  const there = await bot('board-create', ...where);
  assert.deepEqual(there.json, {
    ok: true,
    canvas: 'F0000000021',
    kind: 'channel canvas',
    created: false,
  });
  assert.equal(slack.requests.length, count + 1);
  info = {
    ok: true,
    channel: {
      properties: {
        tabs: [
          { id: 'Ct1', type: 'bookmarks' },
          { id: 'Ct2', type: 'canvas', data: { file_id: 'F0000000022' } },
        ],
      },
    },
  };
  assert.deepEqual((await bot('board-find', ...where)).json, {
    ok: true,
    canvas: 'F0000000022',
    kind: 'tab',
    tabs: 1,
  });
});

test('a board update replaces only its own sections and leaves people’s parts as they were', async (t) => {
  const people =
    '# 현황판\n\n사람이 적은 메모\n\n## 내 메모\n- 직접 적은 줄\n### 작은 제목\n- 그 아래';
  let content = `${people}\n\n## 직접 할 일\n- [x] 환불 수수료 문의\n- [ ] 촬영 장소 예약\n`;
  let spoil = false;
  const slack = await pretendSlack(t, {
    'canvases.getContent': () => ({ ok: true, content }),
    'canvases.edit': (seen) => {
      const [change] = JSON.parse(seen.form.changes);
      content = spoil
        ? change.document_content.markdown.replace('직접 적은 줄', '바뀐 줄')
        : change.document_content.markdown;
      return { ok: true };
    },
  });
  const { bot, home } = await pc(t, slack);
  const at = ['--canvas', 'F0000000021'];

  const read = await bot('board-read', ...at);
  assert.equal(read.json.content, content);
  assert.deepEqual(read.json.headings, ['내 메모', '직접 할 일']);
  assert.match(read.json.seen, /^[a-f0-9]{16}$/);
  assert.equal(slack.requests.at(-1).form.canvas_id, 'F0000000021');

  const file = path.join(home, 'board.md');
  fs.writeFileSync(
    file,
    '## 열린 주제\n- :eyes: [#120 예약 취소 버튼](https://example.slack.com/archives/C0000000001/p1700000000000100)\n\n## 직접 할 일\n- [ ] 촬영 장소 예약\n',
  );
  const done = await bot('board-update', ...at, '--text-file', file, '--seen', read.json.seen);
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(
    { updated: done.json.updated, added: done.json.added, same: done.json.outside_unchanged },
    { updated: ['직접 할 일'], added: ['열린 주제'], same: true },
  );
  // One change in the one call, the whole text: people's parts first and untouched, then the bot's.
  const edit = slack.requests.find((request) => request.method === 'canvases.edit');
  const changes = JSON.parse(edit.form.changes);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].operation, 'replace');
  assert.equal(changes[0].section_id, undefined);
  assert.equal(
    content,
    `${people}\n\n## 직접 할 일\n- [ ] 촬영 장소 예약\n\n## 열린 주제\n- :eyes: [#120 예약 취소 버튼](https://example.slack.com/archives/C0000000001/p1700000000000100)\n`,
  );
  assert.equal(done.json.seen, (await bot('board-read', ...at)).json.seen);

  // The canvas changed after it was read: nothing is written.
  const edits = () => slack.requests.filter((request) => request.method === 'canvases.edit').length;
  const stale = await bot('board-update', ...at, '--text-file', file, '--seen', read.json.seen);
  assert.equal(stale.code, 1);
  assert.equal(stale.json.error, 'changed since read');
  assert.equal(edits(), 1);

  // When Slack gives the other parts back changed, the answer says so.
  spoil = true;
  const spoiled = await bot('board-update', ...at, '--text-file', file, '--seen', done.json.seen);
  assert.equal(spoiled.json.outside_unchanged, false);

  // The file is sections only, each under a `## ` heading of its own; a heading that is twice in
  // the canvas is nobody's to guess.
  spoil = false;
  const now = (await bot('board-read', ...at)).json.seen;
  for (const bad of [
    'no heading\n- x\n',
    '# 큰 제목\n- x\n',
    '## 같은\n- a\n\n## 같은\n- b\n',
    '',
  ]) {
    fs.writeFileSync(file, bad);
    const refused = await bot('board-update', ...at, '--text-file', file, '--seen', now);
    assert.equal(refused.code, 2, bad);
  }
  content = '## 직접 할 일\n- a\n\n## 직접 할 일\n- b\n';
  fs.writeFileSync(file, '## 직접 할 일\n- [ ] c\n');
  const twice = await bot(
    'board-update',
    ...at,
    '--text-file',
    file,
    '--seen',
    (await bot('board-read', ...at)).json.seen,
  );
  assert.deepEqual(twice.json, { ok: false, error: 'heading twice', heading: '직접 할 일' });
  assert.equal(edits(), 2);
});

test('a post makes no preview cards unless asked, and whoami gives the name posts show', async (t) => {
  const slack = await pretendSlack(t, {
    'auth.test': {
      ok: true,
      team: 'Example',
      user: 'demo_app',
      user_id: 'U0000000009',
      bot_id: 'B0000000001',
    },
    'users.info': (seen) =>
      seen.form.user === 'U0000000009'
        ? {
            ok: true,
            user: {
              profile: { display_name: '', real_name: 'Claude Bot', email: 'x@example.com' },
            },
          }
        : { ok: false, error: 'user_not_found' },
  });
  const { bot } = await pc(t, slack);
  await bot(
    'post',
    '--channel',
    'C0000000001',
    '--text',
    'https://example.com',
    '--previews',
    'true',
  );
  assert.deepEqual(slack.requests[0].form, {
    channel: 'C0000000001',
    markdown_text: 'https://example.com',
  });
  await bot(
    'edit',
    '--channel',
    'C0000000001',
    '--ts',
    '1700000000.000100',
    '--text',
    'x',
    '--previews',
    'false',
  );
  assert.equal(slack.requests[1].form.unfurl_links, 'false');
  assert.equal(slack.requests[1].form.unfurl_media, 'false');

  const who = await bot('whoami');
  assert.equal(who.json.bot, 'demo_app');
  assert.equal(who.json.display_name, 'Claude Bot');
  assert.ok(!who.out.includes('example.com'));
});

test('text read from Slack comes back ready to be posted again, with nothing lost', async (t) => {
  const asSlackGivesIt = [
    '#120 예약 취소 버튼 - 찾기 쉬운 위치로',
    '',
    '• 현재: 예약 상세 화면 맨 아래 &amp; 스크롤 필요',
    '• 참고: <https://example.com/a?b=1&amp;c=2>',
    '    ◦ 안쪽 줄 <https://example.com/doc|문서>',
    '• 채널 <#C0000000002> 담당 <@U0000000001> 3 &lt; 5 &gt; 1',
  ].join('\n');
  const slack = await pretendSlack(t, {
    'conversations.replies': {
      ok: true,
      messages: [
        {
          ts: '1700000000.000100',
          user: 'U0000000001',
          app_id: 'A0000000001',
          text: asSlackGivesIt,
        },
        { ts: '1700000000.000200', user: 'U0000000001', text: '결정: 상단 오른쪽\n\n다음 문단' },
      ],
    },
  });
  const { bot } = await pc(t, slack);
  const at = ['--channel', 'C0000000001', '--ts', '1700000000.000100'];
  const plain = await bot('thread', ...at);
  assert.equal(plain.json.messages[0].repost, undefined);
  assert.equal(plain.json.messages[0].text, asSlackGivesIt);

  const ready = await bot('thread', ...at, '--for-post', 'true');
  assert.equal(ready.json.messages[0].text, asSlackGivesIt);
  assert.equal(
    ready.json.messages[0].repost,
    [
      '#120 예약 취소 버튼 - 찾기 쉬운 위치로',
      '- 현재: 예약 상세 화면 맨 아래 & 스크롤 필요',
      '- 참고: https://example.com/a?b=1&c=2',
      '    - 안쪽 줄 [문서](https://example.com/doc)',
      '- 채널 <#C0000000002> 담당 <@U0000000001> 3 < 5 > 1',
    ].join('\n'),
  );
  // Only the empty line between a first line and a list is dropped; paragraphs stay apart.
  assert.equal(ready.json.messages[1].repost, '결정: 상단 오른쪽\n\n다음 문단');
  assert.equal(ready.json.messages[0].app_id, 'A0000000001');
});

/** Starts the relay and posts one value to it, as a Slack page would. */
async function throughRelay(args, value, env) {
  const child = spawn(process.execPath, [RELAY, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (part) => (out += part));
  const closed = new Promise((resolve) => child.on('close', resolve));
  await new Promise((resolve) => {
    child.stdout.on('data', () => out.includes('\n') && resolve());
    child.on('close', resolve);
  });
  const lines = () =>
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  if (!lines()[0]?.url) return { code: await closed, lines: lines(), out };
  await fetch(lines()[0].url, {
    method: 'POST',
    headers: { Origin: 'https://api.slack.com' },
    body: value,
  }).catch(() => {});
  return { code: await closed, lines: lines(), out };
}

test('the relay takes a bot token from Slack’s page into the bot’s store, and nothing else there', async (t) => {
  const home = scratch(t);
  const env = { SLACK_BOT_STORE: 'file', SLACK_BOT_HOME: home };
  const done = await throughRelay(['--to', 'bot-token', '--name', BOT], TOKEN, env);
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(done.lines[1], { delivered: true, to: 'bot-token', length: TOKEN.length });
  assert.ok(!done.out.includes(TOKEN));
  assert.equal(fs.readFileSync(path.join(home, `${BOT}.token`), 'utf8').trim(), TOKEN);

  // A user's token, or any other value, is not a bot's token.
  const other = scratch(t);
  const user = await throughRelay(['--to', 'bot-token', '--name', BOT], USER_TOKEN, {
    SLACK_BOT_STORE: 'file',
    SLACK_BOT_HOME: other,
  });
  assert.equal(user.code, 1);
  assert.equal(user.lines[1].reason, 'not a bot-token');
  assert.deepEqual(fs.readdirSync(other), []);

  // A bot's token goes to the bot's store only: never into a repository's secrets or a file.
  for (const bad of [
    ['--to', 'gh-secret', '--secret-name', 'SLACK_BOT_TOKEN', '--expect', 'bot-token'],
    ['--to', 'env-file', '--file', 'x.env', '--key', 'SLACK_BOT_TOKEN', '--expect', 'bot-token'],
    ['--to', 'bot-token', '--name', 'Has Space'],
    ['--to', 'bot-token', '--name', BOT, '--expect', 'webhook'],
  ]) {
    const refused = await throughRelay(bad, TOKEN, env);
    assert.equal(refused.code, 2, bad.join(' '));
  }
});

test('the bot tool ships with the skill and prints nothing but its one line', () => {
  const text = loadAiContent().get('claude/skills/slack-in-project/scripts/slack-bot.mjs');
  assert.equal(text, fs.readFileSync(SCRIPT, 'utf8'));
  // One way out for text, and it replaces the token whatever is printed.
  assert.doesNotMatch(text, /console\.|appendFile/);
  assert.equal(text.match(/process\.stdout\.write\(/g).length, 1);
  assert.match(text, /line\.replaceAll\(token, '\[token\]'\)/);
  // No shell, no dependency, and the token on no command line.
  assert.doesNotMatch(text, /shell: true|from '(?!node:)/);
  assert.match(text, /\['-i'\]/);
  assert.match(text, /'-EncodedCommand'/);
  // No direct messages: the tool takes channels only.
  assert.match(text, /channel: \/\^\[CG\]/);
  assert.doesNotMatch(text, /conversations\.open|im:|search\./);
});
