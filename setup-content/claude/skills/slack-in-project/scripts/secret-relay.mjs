// Takes a Slack app's Client Secret from a browser page to `claude mcp add` without the value ever
// being shown, stored or printed (SKILL.md, step 5).
//
// It listens on 127.0.0.1 only, on a free port, for one POST whose path holds a one-time token, so
// nothing else on the PC can feed it. The posted body is the secret. It is passed to one child, as
// MCP_CLIENT_SECRET in that child's environment, and nowhere else: no file, no log, no output, no
// command line. The child's own output is discarded. Then this program exits.
//
//   node secret-relay.mjs --name <connection name> --client-id <Client ID> --callback-port <port>
//                         [--cwd <repository folder>] [--timeout <seconds>] [--claude <program>]
//
//   --cwd      where the connection is registered (local scope). Default: the current folder.
//   --timeout  how long to wait for the POST. Default 120.
//   --claude   the Claude Code program. Default: claude. A .mjs or .js file runs with this Node.
//
// It prints two lines of JSON and nothing else:
//   {"url":"http://127.0.0.1:<port>/<token>"}        where the page posts the secret
//   {"registered":true,"exit":0,"length":32}         how it ended; `length` is the value's length
// Exit codes: 0 registered. 1 not registered (see `reason`). 2 wrong arguments.

import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const SLACK_MCP = 'https://mcp.slack.com/mcp';
/** Slack's own pages; a page of any other site cannot post here from a browser. */
const ALLOWED_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*slack\.com$/;
const MAX_BODY = 512;
const MAX_WRONG = 5;

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

function parse(argv) {
  const options = { cwd: process.cwd(), timeout: '120', claude: 'claude' };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!/^--(name|client-id|callback-port|cwd|timeout|claude)$/.test(key) || value === undefined)
      return undefined;
    options[key.slice(2)] = value;
  }
  const port = Number(options['callback-port']);
  const timeout = Number(options.timeout);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.name ?? '')) return undefined;
  if (!/^\d+\.\d+$/.test(options['client-id'] ?? '')) return undefined;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined;
  if (!(timeout > 0 && timeout <= 600)) return undefined;
  return { ...options, port, timeout };
}

const options = parse(process.argv.slice(2));
if (!options) {
  say({ registered: false, reason: 'arguments' });
  process.exit(2);
}

const token = randomBytes(24).toString('hex');
const expected = Buffer.from(`/${token}`);
const samePath = (url) => {
  const given = Buffer.from(String(url));
  return given.length === expected.length && timingSafeEqual(given, expected);
};

function register(secret) {
  const args = [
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
  ];
  const script = /\.m?js$/.test(options.claude);
  return new Promise((resolve) => {
    const child = spawn(
      script ? process.execPath : options.claude,
      script ? [options.claude, ...args] : args,
      {
        cwd: options.cwd,
        // Only this child sees the value. Its output is discarded, so it cannot echo it anywhere.
        env: { ...process.env, MCP_CLIENT_SECRET: secret },
        stdio: 'ignore',
        // Windows: `claude` may be a .cmd. The arguments were checked above and hold no secret.
        shell: !script && process.platform === 'win32',
      },
    );
    child.on('error', () => resolve(null));
    child.on('exit', (code) => resolve(code));
  });
}

let wrong = 0;
let taken = false;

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
  if (
    request.method !== 'POST' ||
    !samePath(request.url) ||
    (origin && !cors['Access-Control-Allow-Origin'])
  ) {
    request.resume();
    answer(404);
    if (++wrong >= MAX_WRONG) finish({ registered: false, reason: 'refused' }, 1);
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
    const secret = size <= MAX_BODY ? Buffer.concat(parts).toString('utf8').trim() : '';
    // One line of visible characters; anything else is not a Client Secret.
    if (!/^[\x21-\x7e]{8,200}$/.test(secret)) {
      answer(400);
      return finish({ registered: false, reason: 'not a secret', length: secret.length }, 1);
    }
    answer(204);
    const exit = await register(secret);
    for (const part of parts) part.fill(0);
    finish(
      exit === 0
        ? { registered: true, exit, length: secret.length }
        : { registered: false, reason: exit === null ? 'claude not found' : 'claude failed', exit },
      exit === 0 ? 0 : 1,
    );
  });
});

const waiting = setTimeout(() => {
  if (!taken) finish({ registered: false, reason: 'timeout' }, 1);
}, options.timeout * 1000);

server.listen(0, '127.0.0.1', () => {
  say({ url: `http://127.0.0.1:${server.address().port}/${token}` });
});
