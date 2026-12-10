// Takes one secret value from a Slack page in the browser to the one place it belongs, without the
// value ever being shown or printed (SKILL.md, "Secrets go through the relay").
//
// It listens on 127.0.0.1 only, on a free port, for one POST whose path holds a one-time token, so
// nothing else on the PC can feed it. The posted body is the value. It goes to exactly one target
// and nowhere else: no log, no output, no command line. Then this program exits.
//
//   node secret-relay.mjs --to connection --name <connection name> --client-id <Client ID>
//                         --callback-port <port> [--cwd <repository folder>]
//   node secret-relay.mjs --to gh-secret --secret-name <NAME> [--expect webhook|client-secret]
//                         [--cwd <repository folder>]
//   node secret-relay.mjs --to env-file --file <path> --key <NAME> [--expect webhook|client-secret]
//   node secret-relay.mjs --to bot-token --name <bot name>
//
//   connection  `claude mcp add … --client-secret …` for Slack's MCP server, local scope, with the
//               value as MCP_CLIENT_SECRET in that one command's environment. Expects a Client Secret.
//   gh-secret   `gh secret set <NAME>` in the repository of --cwd, the value through its stdin.
//   env-file    the line `<NAME>=<value>` in --file, replacing only a line of that name. Only when
//               git ignores the file; a new file is made readable by its owner alone.
//   bot-token   the skill's own `slack-bot.mjs store --bot <bot name>`, the value through its stdin;
//               that program keeps it in the PC's store for secrets. Expects a bot's token.
//   --expect    what the value must look like; anything else is refused. Default for gh-secret and
//               env-file: webhook, an https://hooks.slack.com/services/… address.
//   --timeout   seconds to wait for the POST. Default 120.
//   --claude, --gh, --git, --bot-tool   the programs to run. A .mjs or .js file runs with this Node.
//
// It prints two lines of JSON and nothing else:
//   {"url":"http://127.0.0.1:<port>/<token>"}     where the page posts the value
//   {"delivered":true,"to":"…","length":32}       how it ended; `length` is the value's length
// Exit codes: 0 delivered. 1 not delivered (see `reason`). 2 wrong arguments.

import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SLACK_MCP = 'https://mcp.slack.com/mcp';
/** Slack's own pages; a page of any other site cannot post here from a browser. */
const ALLOWED_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*slack\.com$/;
const MAX_BODY = 512;
const MAX_WRONG = 5;
/** What a value must look like, by kind. One line of visible characters in every case. */
const SHAPES = {
  'client-secret': /^[\x21-\x7e]{8,200}$/,
  webhook: /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{10,200}$/,
  'bot-token': /^xoxb-[A-Za-z0-9-]{20,250}$/,
};
const KEYS = [
  'to',
  'name',
  'client-id',
  'callback-port',
  'secret-name',
  'file',
  'key',
  'expect',
  'cwd',
  'timeout',
  'claude',
  'gh',
  'git',
  'bot-tool',
];
const VARIABLE = /^[A-Z][A-Z0-9_]{0,99}$/;

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

function parse(argv) {
  const options = {
    to: 'connection',
    cwd: process.cwd(),
    timeout: '120',
    claude: 'claude',
    gh: 'gh',
    git: 'git',
    'bot-tool': fileURLToPath(new URL('./slack-bot.mjs', import.meta.url)),
  };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, '');
    const value = argv[index + 1];
    if (!argv[index].startsWith('--') || !KEYS.includes(key) || value === undefined)
      return undefined;
    options[key] = value;
  }
  const timeout = Number(options.timeout);
  if (!(timeout > 0 && timeout <= 600)) return undefined;
  if (options.to === 'connection') {
    const port = Number(options['callback-port']);
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.name ?? '')) return undefined;
    if (!/^\d+\.\d+$/.test(options['client-id'] ?? '')) return undefined;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined;
    // A connection takes a Client Secret and nothing else.
    if (options.expect && options.expect !== 'client-secret') return undefined;
    return { ...options, port, timeout, expect: 'client-secret' };
  }
  if (options.to === 'bot-token') {
    // The bot's store takes a bot's token and nothing else.
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.name ?? '')) return undefined;
    if (options.expect && options.expect !== 'bot-token') return undefined;
    return { ...options, timeout, expect: 'bot-token' };
  }
  const expect = options.expect ?? 'webhook';
  // A bot's token belongs in the bot's store, never in a repository's secrets or a file.
  if (expect === 'bot-token') return undefined;
  if (!Object.hasOwn(SHAPES, expect)) return undefined;
  if (options.to === 'gh-secret')
    return VARIABLE.test(options['secret-name'] ?? '')
      ? { ...options, timeout, expect }
      : undefined;
  if (options.to === 'env-file')
    return options.file && VARIABLE.test(options.key ?? '')
      ? { ...options, timeout, expect, file: path.resolve(options.file) }
      : undefined;
  return undefined;
}

const options = parse(process.argv.slice(2));
if (!options) {
  say({ delivered: false, reason: 'arguments' });
  process.exit(2);
}

/**
 * Runs one program with its output discarded, so it cannot echo the value anywhere. The value
 * reaches it only through `env` or `input`. Resolves to its exit code, or null when it cannot start.
 */
function run(program, args, { cwd = options.cwd, env, input } = {}) {
  const command = commandFor(program, args);
  if (!command) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = spawn(command.file, command.args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'],
      shell: command.shell,
    });
    child.on('error', () => resolve(null));
    child.on('exit', (code) => resolve(code));
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * Windows: the file a program name stands for, found here rather than by a shell. A shell would
 * start even for a program that does not exist and only exit with a code, so "not found" could not
 * be told from "failed". Undefined: there is none. A name without an extension takes the ones of
 * PATHEXT only, as cmd does: npm puts an extensionless shell script next to each `.cmd`.
 */
function locateOnWindows(program) {
  const extensions = path.extname(program)
    ? ['']
    : (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const folders = /[\\/]/.test(program)
    ? ['']
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const folder of folders)
    for (const extension of extensions) {
      const file = folder ? path.join(folder, program + extension) : program + extension;
      if (isFile(file)) return file;
    }
  return undefined;
}

/** How to start `program`: a .mjs or .js file with this Node, anything else as itself. */
function commandFor(program, args) {
  if (/\.m?js$/i.test(program)) return { file: process.execPath, args: [program, ...args] };
  if (process.platform !== 'win32') return { file: program, args };
  const file = locateOnWindows(program);
  if (!file) return undefined;
  // Node starts a .cmd or .bat only through a shell. Then each part is quoted here; the arguments
  // were checked above, hold no secret, and a path among them may hold spaces.
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
  const quoted = (text) => `"${String(text).replaceAll('"', '')}"`;
  return { file: quoted(file), args: args.map(quoted), shell: true };
}

const ended = (program, exit) =>
  exit === 0
    ? { delivered: true }
    : {
        delivered: false,
        reason: exit === null ? `${program} not found` : `${program} failed`,
        exit,
      };

const targets = {
  /** Checked before listening, so a value is never asked for that could not be kept. */
  async ready() {
    if (options.to !== 'env-file') return undefined;
    const folder = path.dirname(options.file);
    if (!fs.existsSync(folder)) return 'no folder';
    // Never a file git would commit: `check-ignore` exits 0 only for an ignored path.
    const ignored = await run(options.git, ['check-ignore', '-q', '--', options.file], {
      cwd: folder,
    });
    return ignored === 0 ? undefined : 'not ignored';
  },
  async connection(value) {
    const exit = await run(
      options.claude,
      [
        'mcp',
        'add',
        '--transport',
        'http',
        '--scope',
        'local',
        '--client-id',
        options['client-id'],
        '--client-secret',
        '--callback-port',
        String(options.port),
        options.name,
        SLACK_MCP,
      ],
      { env: { MCP_CLIENT_SECRET: value } },
    );
    return ended('claude', exit);
  },
  async 'gh-secret'(value) {
    // Without --body, `gh secret set` reads the value from its standard input.
    return ended(
      'gh',
      await run(options.gh, ['secret', 'set', options['secret-name']], { input: value }),
    );
  },
  async 'bot-token'(value) {
    return ended(
      'slack-bot',
      await run(options['bot-tool'], ['store', '--bot', options.name], { input: value }),
    );
  },
  async 'env-file'(value) {
    try {
      const line = `${options.key}=${value}`;
      const existed = fs.existsSync(options.file);
      const before = existed ? fs.readFileSync(options.file, 'utf8') : '';
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      const lines = before === '' ? [] : before.replace(/\r?\n$/, '').split(/\r?\n/);
      const own = (text) => new RegExp(`^\\s*(export\\s+)?${options.key}\\s*=`).test(text);
      const kept = lines.filter((text) => !own(text));
      const at = lines.findIndex(own);
      kept.splice(at < 0 ? kept.length : at, 0, line);
      fs.writeFileSync(options.file, kept.join(eol) + eol, existed ? {} : { mode: 0o600 });
      return { delivered: true };
    } catch {
      return { delivered: false, reason: 'file not written' };
    }
  },
};

const token = randomBytes(24).toString('hex');
const expected = Buffer.from(`/${token}`);
const samePath = (url) => {
  const given = Buffer.from(String(url));
  return given.length === expected.length && timingSafeEqual(given, expected);
};

let wrong = 0;
let taken = false;
let waiting;

function finish(result, code) {
  clearTimeout(waiting);
  say(result);
  server.close();
  server.closeAllConnections?.();
  process.exitCode = code;
}

const server = http.createServer((request, response) => {
  const origin = request.headers.origin;
  const cors =
    origin && ALLOWED_ORIGIN.test(origin)
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'content-type',
          'Access-Control-Allow-Private-Network': 'true',
        }
      : {};
  const answer = (status) => {
    response.writeHead(status, { ...cors, 'Content-Length': '0', Connection: 'close' });
    response.end();
  };
  // A browser asks first whether a page may post to this PC. It carries no secret.
  if (request.method === 'OPTIONS') return answer(samePath(request.url) ? 204 : 404);
  if (taken) return answer(410);
  const foreign = origin && !cors['Access-Control-Allow-Origin'];
  if (request.method !== 'POST' || !samePath(request.url) || foreign) {
    request.resume();
    answer(404);
    if (++wrong >= MAX_WRONG) finish({ delivered: false, reason: 'refused' }, 1);
    return;
  }
  taken = true;
  const parts = [];
  let size = 0;
  request.on('data', (part) => {
    size += part.length;
    if (size <= MAX_BODY) parts.push(part);
  });
  request.on('end', async () => {
    const value = size <= MAX_BODY ? Buffer.concat(parts).toString('utf8').trim() : '';
    if (!SHAPES[options.expect].test(value)) {
      answer(400);
      return finish(
        { delivered: false, reason: `not a ${options.expect}`, length: value.length },
        1,
      );
    }
    answer(204);
    const result = await targets[options.to](value);
    for (const part of parts) part.fill(0);
    finish(
      { ...result, to: options.to, ...(result.delivered ? { length: value.length } : {}) },
      result.delivered ? 0 : 1,
    );
  });
});

const refusal = await targets.ready();
if (refusal) {
  say({ delivered: false, reason: refusal });
  process.exit(1);
}
waiting = setTimeout(() => {
  if (!taken) finish({ delivered: false, reason: 'timeout' }, 1);
}, options.timeout * 1000);
server.listen(0, '127.0.0.1', () => {
  say({ url: `http://127.0.0.1:${server.address().port}/${token}` });
});
