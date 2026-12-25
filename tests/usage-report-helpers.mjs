import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

// Stand-ins for the tests of SPEC 2.7 and for trying it by hand (scripts/dev-usage-report.mjs): the
// receiving server, written from the table of #362 and not from the sender, and invented accounts.

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
const time = (value) => typeof value === 'string' && TIME.test(value) && !!Date.parse(value);
const orNull = (check) => (value) => value === null || check(value);
const flag = (value) => typeof value === 'boolean';
// Ports `fetch` refuses, and Windows may hand out one of them.
const REFUSED = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
]);
/** Listens on 127.0.0.1, on a port that can be called. */
export async function listen(server, port = 0) {
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  if (!REFUSED.has(server.address().port)) return;
  await new Promise((resolve) => server.close(resolve));
  await listen(server);
}
/** Exactly these keys, each as its check says. */
const shape = (checks) => (value) =>
  !!value &&
  typeof value === 'object' &&
  Object.keys(value).sort().join() === Object.keys(checks).sort().join() &&
  Object.entries(checks).every(([key, check]) => check(value[key]));
const name = (most) => (value) =>
  typeof value === 'string' &&
  !value.includes('@') &&
  !!value.replace(/[\p{C}\p{Z}\p{DI}]/gu, '') &&
  [...value].length <= most;
const limit = orNull(
  shape({ usedPercent: (value) => Number.isInteger(value) && value >= 0, resetsAt: orNull(time) }),
);
const account = shape({
  name: name(80),
  service: (value) => value === 'claude' || value === 'codex',
  active: flag,
  needsSignIn: flag,
  checkedAt: orNull(time),
  fiveHour: limit,
  sevenDay: limit,
  signInEndsAt: orNull(time),
});
const report = shape({
  version: (value) => value === 1,
  sentAt: time,
  accounts: (value) => Array.isArray(value) && value.length <= 250 && value.every(account),
});
const connecting = shape({
  version: (value) => value === 1,
  code: (value) => typeof value === 'string',
  computer: name(40),
});

/** The receiving server on 127.0.0.1. `answer`: what it says to every call instead of its own. */
export async function startReceiver(port = 0) {
  const codes = new Map();
  const states = new Map();
  let keys = 0;
  const receiver = {
    calls: [],
    /** Of every computer that is connected: its key, name and last report. */
    states,
    answer: undefined,
    code(value = 'ABCD-EFGH', minutes = 10) {
      codes.set(value, Date.now() + minutes * 60_000);
      return value;
    },
  };
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const part of request.setEncoding('utf8')) text += part;
    const { method, url, headers } = request;
    receiver.calls.push({ method, url, headers, text });
    const say = (status, body, more) => {
      response.writeHead(status, { ...(body && { 'Content-Type': 'application/json' }), ...more });
      response.end(body && JSON.stringify(body));
    };
    if (receiver.answer) {
      // `hold`: never answers, until the caller goes.
      if (receiver.answer !== 'hold') say(...receiver.answer);
      return;
    }
    const json = headers['content-type'] === 'application/json';
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      /* Left undefined: no call that needs a body accepts it. */
    }
    if (method !== 'POST') return say(405);
    if (url === '/api/connect_computer') {
      if (!json || !connecting(body) || !(codes.get(body.code) > Date.now())) return say(400);
      codes.delete(body.code);
      const key = `invented-key-${++keys}`;
      states.set(key, { computer: body.computer });
      return say(200, { key });
    }
    const key = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1];
    if (!states.has(key)) return say(401);
    if (url === '/api/report_usage') {
      if (Buffer.byteLength(text) > 32 * 1024) return say(413);
      if (!json || !report(body)) return say(400);
      states.get(key).report = body;
      return say(204);
    }
    if (url === '/api/disconnect_computer') {
      if (text || headers['content-type']) return say(400);
      states.delete(key);
      return say(204);
    }
    say(404);
  });
  await listen(server, port);
  receiver.address = `http://127.0.0.1:${server.address().port}`;
  receiver.close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  return receiver;
}

/**
 * Makes `root` a home with invented accounts for this process: no real login, folder or program is
 * used from then on. Before the app's own code is loaded.
 */
export function useScratchHome(root) {
  const home = join(root, 'home');
  for (const folder of ['.claude', '.codex', 'gh'])
    mkdirSync(join(home, folder), { recursive: true });
  delete process.env.CLAUDE_CONFIG_DIR;
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    APPDATA: home,
    CODEX_HOME: join(home, '.codex'),
    GH_CONFIG_DIR: join(home, 'gh'),
    ACCOUNTSWITCH_CLAUDE_PATH: process.execPath,
    ACCOUNTSWITCH_CODEX_PATH: process.execPath,
    // No keychain item belongs to this name, should anything ever ask for one.
    USER: 'accountswitch-test',
  });
  return home;
}

const put = (file, value) => writeFileSync(file, JSON.stringify(value));
/** Signs an account folder (undefined: the CLI's own) in as this invented person. */
export function signIn(home, provider, who, folder, more) {
  if (provider === 'claude-cli') {
    put(join(folder ?? join(home, '.claude'), '.credentials.json'), {
      claudeAiOauth: { accessToken: `token-of-${who}`, subscriptionType: 'max', ...more },
    });
    put(join(folder ?? home, '.claude.json'), {
      oauthAccount: { accountUuid: who, emailAddress: `${who}@example.com` },
    });
    return;
  }
  const claims = Buffer.from(JSON.stringify({ email: `${who}@example.com` })).toString('base64url');
  put(join(folder ?? join(home, '.codex'), 'auth.json'), {
    tokens: { access_token: `token-of-${who}`, account_id: who, id_token: `x.${claims}.x` },
  });
}

/**
 * Stands in for the providers: `use` holds [five hours, seven days] in percent by person. Calls to
 * this computer go through, any other is refused and noted in `outside`.
 */
export function standInForProviders(use) {
  const network = globalThis.fetch;
  const seen = { reads: 0, outside: [] };
  const inHours = (hours) => Date.now() + hours * 3600_000;
  globalThis.fetch = async (url, init) => {
    const { host, hostname } = new URL(url);
    if (hostname === '127.0.0.1') return network(url, init);
    const [short, long] =
      use[/^Bearer token-of-(.+)$/.exec(init?.headers?.Authorization)?.[1]] ?? [];
    if (host === 'api.anthropic.com' && short !== undefined) {
      seen.reads++;
      return Response.json({
        five_hour: { utilization: short, resets_at: new Date(inHours(3)).toISOString() },
        seven_day: { utilization: long, resets_at: new Date(inHours(90)).toISOString() },
      });
    }
    if (host === 'chatgpt.com' && short !== undefined) {
      seen.reads++;
      const window = (percent, hours, left) => ({
        used_percent: percent,
        limit_window_seconds: hours * 3600,
        reset_at: Math.round(inHours(left) / 1000),
      });
      return Response.json({
        rate_limit: {
          primary_window: window(short, 5, 2),
          secondary_window: window(long, 168, 60),
        },
      });
    }
    seen.outside.push(host);
    throw new Error('No network here');
  };
  return { seen, restore: () => (globalThis.fetch = network) };
}
