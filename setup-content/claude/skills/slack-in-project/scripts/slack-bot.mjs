// Works in a project's Slack workspace as the project's bot, through Slack's Web API and nothing
// else (SKILL.md, "The project's bot"). Node only, nothing to install, the same on Windows and macOS.
//
// The bot's token is kept in the PC's own store for secrets and is read from there for each call.
// It is never an argument, never in a file of a repository, and never in what this program prints:
//   macOS    the login keychain (`security`), service "slack-in-project", account <bot name>
//   Windows  %LOCALAPPDATA%\slack-in-project\<bot name>.token, encrypted for this Windows user (DPAPI)
//   other    ~/.config/slack-in-project/<bot name>.token, readable by its owner alone
//
//   node slack-bot.mjs <command> --bot <bot name> [--key value …]
//
//   store            keep the token. It comes on standard input (the relay sends it), or is typed at
//                    a prompt that does not show it. Nothing but a token of a bot (xoxb-…) is taken.
//   forget           remove the kept token
//   whoami           which workspace and which bot the token belongs to
//   scopes           what the token may really do: the scopes Slack names for it in its answer
//   channels         the channels the bot can see           [--include-archived true]
//   users            the people and bots of the workspace (no e-mail addresses)
//   members          --channel
//   join             --channel                              a public channel; a private one invites it
//   read             --channel [--oldest ts] [--latest ts] [--inclusive true] [--limit n]
//                    [--for-post true]                      newest first. Slack leaves out a post
//                    whose timestamp equals a bound; --inclusive true takes it in
//   thread           --channel --ts [--for-post true]
//                    --for-post adds `repost` to each message: its text in the form `post` takes.
//                    A row Slack wrote itself (a join notice) says `system: true` and has none.
//                    A message that carries cards (a link's preview is one) says how many:
//                    `attachments`
//   post             --channel [--thread ts] --text-file <path> | --text <text>
//                    [--format mrkdwn] [--previews true]
//                    without --previews no preview card is made for the addresses in a post
//   edit             --channel --ts --text-file <path> | --text <text>
//                    [--format mrkdwn] [--remove-cards true]
//                    an edit makes no card and keeps the ones a post has; --remove-cards true
//                    sends the empty list Slack documents for taking attachments off
//   delete           --channel --ts                         the bot's own posts only (Slack's rule)
//   react, unreact   --channel --ts --emoji <name>
//   upload           --channel --file <path> [--thread ts] [--title t] [--comment c]
//   download         --file-id <id> --out <path>            refused when <path> exists
//   create           --name <channel name>                  a public channel
//   describe         --channel --purpose <text> | --topic <text>
//   invite           --channel --users U…,U…                people who are already in the workspace
//   rename           --channel --name <channel name>
//   archive          --channel
//
// It prints one line of JSON: {"ok":true,…} or {"ok":false,"error":"…"}. `error` is Slack's own
// word (`not_in_channel`, `missing_scope` with `needed`) or one of this program's (`no token`).
// Exit codes: 0 done. 1 not done. 2 wrong arguments.
//
// For tests only: SLACK_BOT_API (an address on 127.0.0.1, nowhere else), SLACK_BOT_STORE
// (keychain | dpapi | file), SLACK_BOT_HOME (the folder of token files), SLACK_BOT_KEYCHAIN and
// SLACK_BOT_POWERSHELL (the programs to run; a .mjs file runs with this Node).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVICE = 'slack-in-project';
const TOKEN = /^xoxb-[A-Za-z0-9-]{20,250}$/;
const SHAPES = {
  bot: /^[a-z0-9][a-z0-9-]{0,62}$/,
  channel: /^[CG][A-Z0-9]{6,20}$/,
  ts: /^\d{6,12}\.\d{1,6}$/,
  thread: /^\d{6,12}\.\d{1,6}$/,
  oldest: /^\d{6,12}(\.\d{1,6})?$/,
  latest: /^\d{6,12}(\.\d{1,6})?$/,
  limit: /^[1-9]\d{0,3}$/,
  emoji: /^:?[a-z0-9_+'-]{1,80}:?$/,
  'file-id': /^F[A-Z0-9]{6,20}$/,
  users: /^[UW][A-Z0-9]{6,20}(,[UW][A-Z0-9]{6,20}){0,99}$/,
  name: /^[\p{Ll}\p{Lo}\p{N}_-]{1,80}$/u,
  format: /^(markdown|mrkdwn)$/,
  'include-archived': /^(true|false)$/,
  previews: /^(true|false)$/,
  'remove-cards': /^(true|false)$/,
  inclusive: /^(true|false)$/,
  'for-post': /^(true|false)$/,
};
/** Slack's limit for `markdown_text`; `text` is cut by Slack far later. */
const MAX_TEXT = 12000;

let token = '';
/** The scopes of the token, as Slack names them in the header of its last answer. */
let granted;
/** One line out. The token can never be part of it, whatever Slack answered. */
const say = (value) => {
  const line = JSON.stringify(value);
  process.stdout.write(`${token ? line.replaceAll(token, '[token]') : line}\n`);
};
class Failure extends Error {
  constructor(error, more = {}) {
    super(error);
    this.more = more;
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- where the token is kept ----------------------------------------------------------------

/** Runs one program without a shell. Its error output is dropped; `out` never leaves this file. */
function run(program, args, input = '') {
  const viaNode = /\.m?js$/i.test(program);
  return new Promise((resolve) => {
    const child = spawn(viaNode ? process.execPath : program, viaNode ? [program, ...args] : args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (part) => (out += part));
    child.on('error', () => resolve({ code: null, out: '' }));
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const home = () =>
  process.env.SLACK_BOT_HOME ||
  (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), SERVICE)
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), SERVICE));
const fileOf = (bot) => path.join(home(), `${bot}.token`);

function writeOwnerOnly(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
const readOrEmpty = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};

// Windows: the Data Protection API through the PowerShell every Windows has. The value goes in and
// comes out through the pipes of that one process; the script itself holds no value.
const READ_INPUT = `$v = [Console]::In.ReadToEnd(); if (-not $v) { $v = ($input | Out-String) }; $v = $v.Trim();`;
const PROTECT = `Add-Type -AssemblyName System.Security; ${READ_INPUT} [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v), $null, 'CurrentUser')))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; ${READ_INPUT} [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v), $null, 'CurrentUser')))`;
function powershell(script, input) {
  // Windows PowerShell by its full place when Windows says where it is, else by its name.
  const windows = process.env.SystemRoot;
  const program =
    process.env.SLACK_BOT_POWERSHELL ||
    (windows
      ? path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe');
  // An encoded command needs no quoting, so no shell and no argument can bend it.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return run(program, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], input);
}

const security = () => process.env.SLACK_BOT_KEYCHAIN || '/usr/bin/security';

const stores = {
  keychain: {
    // `security -i` takes its command from standard input, so the value is on no command line.
    // The value's shape was checked: it holds nothing the command reader could take for syntax.
    put: (bot, value) =>
      run(
        security(),
        ['-i'],
        `add-generic-password -U -a ${bot} -s ${SERVICE} -l ${SERVICE}-${bot} -w ${value}\n`,
      ),
    get: async (bot) =>
      (await run(security(), ['find-generic-password', '-a', bot, '-s', SERVICE, '-w'])).out.trim(),
    drop: (bot) => run(security(), ['delete-generic-password', '-a', bot, '-s', SERVICE]),
  },
  dpapi: {
    async put(bot, value) {
      const sealed = (await powershell(PROTECT, value)).out.trim();
      if (/^[A-Za-z0-9+/=]{40,}$/.test(sealed)) writeOwnerOnly(fileOf(bot), `${sealed}\n`);
    },
    async get(bot) {
      const sealed = readOrEmpty(fileOf(bot));
      return sealed ? (await powershell(UNPROTECT, sealed)).out.trim() : '';
    },
    drop: async (bot) => fs.rmSync(fileOf(bot), { force: true }),
  },
  file: {
    put: async (bot, value) => writeOwnerOnly(fileOf(bot), `${value}\n`),
    get: async (bot) => readOrEmpty(fileOf(bot)),
    drop: async (bot) => fs.rmSync(fileOf(bot), { force: true }),
  },
};
const storeName =
  process.env.SLACK_BOT_STORE ||
  (process.platform === 'darwin' ? 'keychain' : process.platform === 'win32' ? 'dpapi' : 'file');

/** A value from standard input: piped by the relay, or typed at a prompt that does not show it. */
function readValue() {
  const input = process.stdin;
  return new Promise((resolve) => {
    let text = '';
    if (!input.isTTY) {
      input.setEncoding('utf8');
      input.on('data', (part) => (text += part));
      input.on('end', () => resolve(text.trim()));
      return;
    }
    process.stderr.write('Paste the bot token and press Enter (it is not shown): ');
    input.setRawMode(true);
    input.setEncoding('utf8');
    input.on('data', (part) => {
      text += part;
      if (!/[\r\n\u0003\u0004]/.test(part)) return;
      input.setRawMode(false);
      input.pause();
      process.stderr.write('\n');
      resolve(text.includes('\u0003') ? '' : text.replace(/[\r\n\u0004][^]*$/, '').trim());
    });
  });
}

// ---- Slack's Web API --------------------------------------------------------------------------

/** Slack, or for tests a pretend Slack on this PC. The token is sent nowhere else. */
function apiBase() {
  const given = process.env.SLACK_BOT_API;
  if (!given) return 'https://slack.com/api/';
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}\/api\/$/.test(given)) throw new Failure('arguments');
  return given;
}
/** Whether an address of a file is Slack's own, so that the token may go with the request. */
const isSlackFile = (url, api) =>
  (url.protocol === 'https:' && url.hostname === 'files.slack.com') ||
  (api.startsWith('http://127.0.0.1:') && url.origin === new URL(api).origin);

async function call(method, params = {}) {
  const api = apiBase();
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== '') body.set(key, String(value));
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(api + method, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        },
        body,
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Failure('no answer from Slack', { method });
    }
    // Slack says how long to wait; three tries, then it is the caller's to decide.
    if (response.status === 429 && attempt < 3) {
      const wait = Number(response.headers.get('retry-after'));
      await sleep(Math.min(Number.isFinite(wait) ? wait : 1, 30) * 1000);
      continue;
    }
    granted = response.headers.get('x-oauth-scopes') ?? granted;
    const answer = await response.json().catch(() => undefined);
    if (!answer) throw new Failure('no answer from Slack', { method, status: response.status });
    if (!answer.ok)
      throw new Failure(answer.error || 'refused', {
        method,
        ...(answer.needed ? { needed: answer.needed } : {}),
      });
    return answer;
  }
}

/** Every page of a list, up to `most` items. */
async function all(method, params, key, most = 2000) {
  const items = [];
  let cursor;
  let last;
  do {
    last = await call(method, {
      ...params,
      limit: Math.min(200, most - items.length),
      cursor,
    });
    items.push(...(last[key] ?? []));
    cursor = last.response_metadata?.next_cursor;
  } while (cursor && items.length < most);
  return { items: items.slice(0, most), last, more: Boolean(cursor) };
}

/** What a reader needs of a message, and no more. */
const message = (m) => ({
  ts: m.ts,
  user: m.user,
  bot_id: m.bot_id,
  // The app a post was sent through: this is what tells a post Claude made under a person's name
  // from one that person typed.
  app_id: m.app_id,
  subtype: m.subtype,
  text: m.text,
  thread_ts: m.thread_ts && m.thread_ts !== m.ts ? m.thread_ts : undefined,
  reply_count: m.reply_count,
  edited: m.edited ? true : undefined,
  reactions: m.reactions?.map((r) => ({ name: r.name, users: r.users })),
  files: m.files?.map((f) => ({ id: f.id, name: f.name, mimetype: f.mimetype, size: f.size })),
  // How many cards hang on the message; the preview Slack makes for a link is one of them.
  attachments: m.attachments?.length || undefined,
});

/**
 * A message's text as Slack gives it back, turned into what `post` takes, so that a thread can be
 * written again with nothing lost: Slack answers bullets as "•", links in angle brackets, `&`,
 * `<` and `>` as entities, bold with one asterisk (which standard Markdown reads as italic), a
 * struck text with one tilde, a bare address as a link labelled with itself, and an empty line
 * after a first line that a list follows. Mentions of channels and people (`<#C…>`, `<@U…>`) are left as they are: `post`
 * takes them.
 */
function postReady(text = '') {
  let fenced = false;
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const fence = /^\s*```/.test(line);
      if (fence) fenced = !fenced;
      return (fenced || fence ? line : marks(line))
        .replace(/^(\s*)[•◦▪]\s+/, '$1- ')
        .replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, link)
        .replace(/<((?:https?:\/\/|mailto:)[^|>\s]+)>/g, '$1')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
    });
  // Only the empty line Slack puts between a first line and a list; a break between paragraphs stays.
  if (lines.length > 2 && lines[1].trim() === '' && /^\s*(- |\d+\. )/.test(lines[2]))
    lines.splice(1, 1);
  return lines.join('\n');
}
/**
 * Slack's marks as standard Markdown, outside code spans: `*bold*` becomes `**bold**` and
 * `~struck~` becomes `~~struck~~`. `_italic_` reads the same in both. A mark with a space right
 * inside it, or with a letter or digit right outside it, is none.
 */
const marks = (line) =>
  line
    .split(/(`[^`]*`)/)
    .map((piece, index) =>
      index % 2
        ? piece
        : piece.replace(
            /(?<![*~\p{L}\p{N}])([*~])(?=[^\s*~])([^*~]*?)(?<=[^\s*~])\1(?![*~\p{L}\p{N}])/gu,
            '$1$1$2$1$1',
          ),
    )
    .join('');
/** A link whose label is only its own address (Slack's form of a bare address) goes back bare. */
const short = (address) => address.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
const link = (whole, address, label) =>
  short(label) === short(address) ? address : `[${label}](${address})`;
/** Rows Slack writes itself (someone joined, a description changed): no posts, nothing to move. */
const POSTS = ['bot_message', 'thread_broadcast', 'file_share', 'me_message'];
const isSystem = (m) => Boolean(m.subtype) && !POSTS.includes(m.subtype);
const messages = (items, o) =>
  items.map((m) => ({
    ...message(m),
    ...(isSystem(m) ? { system: true } : {}),
    ...(o['for-post'] === 'true' && !isSystem(m) ? { repost: postReady(m.text) } : {}),
  }));
/** No preview card per address unless it was asked for: a post full of links stays a post. */
const previews = (o) =>
  o.previews === 'true' ? {} : { unfurl_links: 'false', unfurl_media: 'false' };

function textOf(options) {
  const text =
    options['text-file'] === undefined
      ? options.text
      : fs.readFileSync(options['text-file'], 'utf8').replace(/\r?\n$/, '');
  if (!text?.trim()) throw new Failure('arguments');
  if (text.length > MAX_TEXT) throw new Failure('text too long', { most: MAX_TEXT });
  // Standard Markdown by default, as Slack's own connection takes it; `mrkdwn` is Slack's older form.
  return options.format === 'mrkdwn' ? { text } : { markdown_text: text };
}

const commands = {
  whoami: {
    async run() {
      const a = await call('auth.test');
      // `bot` is the handle Slack derived from the app's name; posts show the display name.
      const profile = await call('users.info', { user: a.user_id }).then(
        (found) => found.user?.profile,
        () => undefined,
      );
      return {
        team: a.team,
        team_id: a.team_id,
        url: a.url,
        bot: a.user,
        display_name: profile?.display_name || profile?.real_name || undefined,
        user_id: a.user_id,
        bot_id: a.bot_id,
      };
    },
  },
  scopes: {
    // What was granted to the token, which is not always what the app's manifest lists now.
    async run() {
      await call('auth.test');
      if (granted === undefined) throw new Failure('no scopes in the answer');
      const scopes = granted
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean)
        .sort();
      return { scopes };
    },
  },
  channels: {
    may: ['include-archived'],
    async run(o) {
      const { items } = await all(
        'conversations.list',
        {
          types: 'public_channel,private_channel',
          exclude_archived: o['include-archived'] === 'true' ? 'false' : 'true',
        },
        'channels',
      );
      return {
        channels: items.map((c) => ({
          id: c.id,
          name: c.name,
          private: c.is_private || undefined,
          member: Boolean(c.is_member),
          archived: c.is_archived || undefined,
          general: c.is_general || undefined,
          members: c.num_members,
          purpose: c.purpose?.value || undefined,
        })),
      };
    },
  },
  users: {
    async run() {
      const { items } = await all('users.list', {}, 'members');
      return {
        users: items
          .filter((u) => !u.deleted)
          .map((u) => ({
            id: u.id,
            name: u.profile?.display_name || u.real_name || u.name,
            bot: u.is_bot || u.id === 'USLACKBOT' || undefined,
          })),
      };
    },
  },
  members: {
    needs: ['channel'],
    run: async (o) => ({
      members: (await all('conversations.members', { channel: o.channel }, 'members')).items,
    }),
  },
  join: {
    needs: ['channel'],
    run: async (o) => {
      const a = await call('conversations.join', { channel: o.channel });
      return { channel: a.channel?.id, name: a.channel?.name };
    },
  },
  read: {
    needs: ['channel'],
    may: ['oldest', 'latest', 'inclusive', 'limit', 'for-post'],
    async run(o) {
      const { items, last, more } = await all(
        'conversations.history',
        {
          channel: o.channel,
          oldest: o.oldest,
          latest: o.latest,
          inclusive: o.inclusive === 'true' ? 'true' : undefined,
        },
        'messages',
        Number(o.limit ?? 100),
      );
      return {
        messages: messages(items, o),
        more: more || Boolean(last.has_more) || undefined,
        // A free workspace: older messages exist but are beyond what Slack shows.
        beyond_free_limit: last.is_limited || undefined,
      };
    },
  },
  thread: {
    needs: ['channel', 'ts'],
    may: ['for-post'],
    run: async (o) => ({
      messages: messages(
        (await all('conversations.replies', { channel: o.channel, ts: o.ts }, 'messages')).items,
        o,
      ),
    }),
  },
  post: {
    needs: ['channel'],
    may: ['thread', 'text', 'text-file', 'format', 'previews'],
    async run(o) {
      const a = await call('chat.postMessage', {
        channel: o.channel,
        thread_ts: o.thread,
        ...textOf(o),
        ...previews(o),
      });
      return { channel: a.channel, ts: a.ts };
    },
  },
  edit: {
    needs: ['channel', 'ts'],
    may: ['text', 'text-file', 'format', 'remove-cards'],
    async run(o) {
      // `chat.update` takes no unfurl flags. Without `attachments` a post keeps the ones it has.
      const a = await call('chat.update', {
        channel: o.channel,
        ts: o.ts,
        ...textOf(o),
        ...(o['remove-cards'] === 'true' ? { attachments: '[]' } : {}),
      });
      return { channel: a.channel, ts: a.ts };
    },
  },
  delete: {
    needs: ['channel', 'ts'],
    run: async (o) => {
      const a = await call('chat.delete', { channel: o.channel, ts: o.ts });
      return { channel: a.channel, ts: a.ts };
    },
  },
  react: {
    needs: ['channel', 'ts', 'emoji'],
    run: async (o) => {
      const name = o.emoji.replaceAll(':', '');
      await call('reactions.add', { channel: o.channel, timestamp: o.ts, name });
      return { emoji: name };
    },
  },
  unreact: {
    needs: ['channel', 'ts', 'emoji'],
    run: async (o) => {
      const name = o.emoji.replaceAll(':', '');
      await call('reactions.remove', { channel: o.channel, timestamp: o.ts, name });
      return { emoji: name };
    },
  },
  upload: {
    needs: ['channel', 'file'],
    may: ['thread', 'title', 'comment'],
    async run(o) {
      const data = fs.readFileSync(o.file);
      const filename = path.basename(o.file);
      const place = await call('files.getUploadURLExternal', { filename, length: data.length });
      const target = new URL(place.upload_url);
      if (!isSlackFile(target, apiBase())) throw new Failure('upload address is not Slack');
      // The upload address is its own permission: no token goes with the bytes.
      const sent = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: data,
        signal: AbortSignal.timeout(120000),
      }).catch(() => undefined);
      if (!sent?.ok) throw new Failure('upload failed', { status: sent?.status });
      await call('files.completeUploadExternal', {
        files: JSON.stringify([{ id: place.file_id, title: o.title ?? filename }]),
        channel_id: o.channel,
        thread_ts: o.thread,
        initial_comment: o.comment,
      });
      return { file_id: place.file_id, name: filename, size: data.length };
    },
  },
  download: {
    needs: ['file-id', 'out'],
    async run(o) {
      if (fs.existsSync(o.out)) throw new Failure('out exists');
      const { file } = await call('files.info', { file: o['file-id'] });
      let address = file?.url_private_download || file?.url_private;
      if (!address) throw new Failure('no file address');
      const api = apiBase();
      for (let hop = 0; hop < 4; hop++) {
        const url = new URL(address);
        // A file kept on another site has an address elsewhere: the token never goes there.
        if (!isSlackFile(url, api)) throw new Failure('file is not kept by Slack');
        const got = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          redirect: 'manual',
          signal: AbortSignal.timeout(120000),
        }).catch(() => undefined);
        if (!got) throw new Failure('no answer from Slack');
        if (got.status >= 300 && got.status < 400 && got.headers.get('location')) {
          address = new URL(got.headers.get('location'), url).href;
          continue;
        }
        // Without the right to read files Slack answers with its sign-in page, not the file.
        const html = (got.headers.get('content-type') ?? '').startsWith('text/html');
        if (!got.ok || (html && !/html/.test(file.mimetype ?? '')))
          throw new Failure('file not readable', { status: got.status });
        fs.writeFileSync(o.out, Buffer.from(await got.arrayBuffer()), { flag: 'wx' });
        return {
          out: path.resolve(o.out),
          name: file.name,
          mimetype: file.mimetype,
          size: file.size,
        };
      }
      throw new Failure('too many redirects');
    },
  },
  create: {
    needs: ['name'],
    run: async (o) => {
      const a = await call('conversations.create', { name: o.name });
      return { channel: a.channel?.id, name: a.channel?.name };
    },
  },
  describe: {
    needs: ['channel'],
    may: ['purpose', 'topic'],
    async run(o) {
      if (o.purpose === undefined && o.topic === undefined) throw new Failure('arguments');
      if (o.purpose !== undefined)
        await call('conversations.setPurpose', { channel: o.channel, purpose: o.purpose });
      if (o.topic !== undefined)
        await call('conversations.setTopic', { channel: o.channel, topic: o.topic });
      return { channel: o.channel };
    },
  },
  invite: {
    needs: ['channel', 'users'],
    run: async (o) => {
      await call('conversations.invite', { channel: o.channel, users: o.users });
      return { channel: o.channel, users: o.users.split(',') };
    },
  },
  rename: {
    needs: ['channel', 'name'],
    run: async (o) => {
      const a = await call('conversations.rename', { channel: o.channel, name: o.name });
      return { channel: a.channel?.id, name: a.channel?.name };
    },
  },
  archive: {
    needs: ['channel'],
    run: async (o) => {
      await call('conversations.archive', { channel: o.channel });
      return { channel: o.channel };
    },
  },
};

/** The command and its options, or undefined when anything about them is not as documented. */
function parse(argv) {
  const [command, ...rest] = argv;
  const known = commands[command];
  if (!known && command !== 'store' && command !== 'forget') return undefined;
  const allowed = ['bot', ...(known?.needs ?? []), ...(known?.may ?? [])];
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index].replace(/^--/, '');
    const value = rest[index + 1];
    if (!rest[index].startsWith('--') || !allowed.includes(key) || value === undefined)
      return undefined;
    if (SHAPES[key] && !SHAPES[key].test(value)) return undefined;
    options[key] = value;
  }
  if (!options.bot || (known?.needs ?? []).some((key) => options[key] === undefined))
    return undefined;
  return { command, options };
}

const asked = parse(process.argv.slice(2));
if (!asked) {
  say({ ok: false, error: 'arguments' });
  process.exit(2);
}
const { command, options } = asked;
const store = stores[storeName];

try {
  if (!store) throw new Failure('arguments');
  if (command === 'store') {
    const value = await readValue();
    if (!TOKEN.test(value)) throw new Failure('not a bot token', { length: value.length });
    token = value;
    await store.put(options.bot, value);
    // Only what can be read back was kept.
    if ((await store.get(options.bot)) !== value)
      throw new Failure('not kept', { store: storeName });
    say({ ok: true, stored: true, store: storeName, length: value.length });
  } else if (command === 'forget') {
    await store.drop(options.bot);
    const left = await store.get(options.bot);
    if (left) throw new Failure('not removed', { store: storeName });
    say({ ok: true, forgotten: true });
  } else {
    token = await store.get(options.bot);
    if (!TOKEN.test(token)) {
      token = '';
      throw new Failure('no token', { bot: options.bot, store: storeName });
    }
    say({ ok: true, ...(await commands[command].run(options)) });
  }
} catch (failure) {
  const known = failure instanceof Failure;
  say({ ok: false, error: known ? failure.message : 'failed', ...(known ? failure.more : {}) });
  process.exitCode = failure?.message === 'arguments' ? 2 : 1;
}
