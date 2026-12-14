import { tmpdir } from 'node:os';
import { z } from 'zod';
import {
  ServiceLogin,
  npmCli,
  withoutVariables,
  type ServiceDefinition,
  type ServiceLoginOptions,
  type ServiceStatus,
} from './service-login.ts';

// Cloudflare 연결 and Vercel 연결 (SPEC 8.7, ADR-029): wrangler and vercel sign in through the
// browser and keep their own credential, as gh does for GitHub 연결. Of their output this reads
// only the account name, the sign-in's browser address (checked against the service's host) and,
// for Vercel, the code in it. Never a token.

const QUIET = { NO_COLOR: '1', FORCE_COLOR: '0' };

// ---- Cloudflare (wrangler) ----

/**
 * Variables that make wrangler use a key of the environment instead of its own login, send the
 * sign-in to another server, or refuse it (a FedRAMP region has no OAuth). `CI` makes it treat
 * every command as unattended.
 */
export const CLOUDFLARE_DROPPED = [
  'CLOUDFLARE_API_TOKEN',
  'CF_API_TOKEN',
  'CLOUDFLARE_API_KEY',
  'CF_API_KEY',
  'CLOUDFLARE_EMAIL',
  'CF_EMAIL',
  'WRANGLER_AUTH_DOMAIN',
  'WRANGLER_AUTH_URL',
  'WRANGLER_CLIENT_ID',
  'WRANGLER_TOKEN_URL',
  'WRANGLER_REVOKE_URL',
  'CLOUDFLARE_COMPLIANCE_REGION',
  'CI',
];

export function cloudflareEnvironment(source: NodeJS.ProcessEnv = process.env) {
  return withoutVariables(source, CLOUDFLARE_DROPPED, {
    ...QUIET,
    WRANGLER_HIDE_BANNER: 'true',
    WRANGLER_SEND_METRICS: 'false',
  });
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/;
const NAME = /^[^\u0000-\u001f<>]{1,100}$/u;
const whoami = z.object({
  loggedIn: z.boolean(),
  email: z.string().optional(),
  accounts: z.array(z.object({ name: z.string() }).loose()).optional(),
});

/** What `wrangler whoami --json` says, reduced to the state and an account name. */
export function readCloudflare(code: number | null, out: string, err: string): ServiceStatus {
  let parsed;
  try {
    parsed = whoami.parse(JSON.parse(out.trim()));
  } catch {
    parsed = undefined;
  }
  if (parsed?.loggedIn && code === 0) {
    const login = [parsed.email, parsed.accounts?.[0]?.name].find(
      (value) => value && (EMAIL.test(value) || NAME.test(value)),
    );
    return login ? { state: 'connected', login } : { state: 'connected' };
  }
  if (parsed && !parsed.loggedIn) return { state: 'disconnected' };
  // An expired login that could not be renewed: wrangler says so and prints no JSON.
  if (code !== null && code !== 0 && /has expired|could not be refreshed/i.test(err))
    return { state: 'expired' };
  return { state: 'unknown', reason: 'CLOUDFLARE_STATUS_FAILED' };
}

const CLOUDFLARE_PAGE = 'https://dash.cloudflare.com';
/** wrangler's callback server, and its own limit for the sign-in (measured, wrangler 4.173). */
export const CLOUDFLARE_PORT = 8976;
const CLOUDFLARE_LIMIT_MS = 120_000;

/** The sign-in's address, when it is Cloudflare's own page and returns to wrangler on this PC. */
export function cloudflareUrl(text: string) {
  const found = text.match(/https:\/\/dash\.cloudflare\.com\/oauth2\/auth\?\S{1,4000}/);
  if (!found) return undefined;
  try {
    const url = new URL(found[0]);
    const back = new URL(url.searchParams.get('redirect_uri') ?? '');
    if (url.origin !== CLOUDFLARE_PAGE || url.pathname !== '/oauth2/auth') return undefined;
    if (back.protocol !== 'http:' || back.hostname !== 'localhost') return undefined;
    if (back.port !== String(CLOUDFLARE_PORT)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export function cloudflareService(): ServiceDefinition {
  return {
    codes: {
      unavailable: 'WRANGLER_UNAVAILABLE',
      busy: 'CLOUDFLARE_BUSY',
      notConnected: 'CLOUDFLARE_NOT_CONNECTED',
      loginFailed: 'CLOUDFLARE_LOGIN_FAILED',
      loginTimeout: 'CLOUDFLARE_LOGIN_TIMEOUT',
      logoutFailed: 'CLOUDFLARE_LOGOUT_FAILED',
      statusFailed: 'CLOUDFLARE_STATUS_FAILED',
    },
    find: () => npmCli('wrangler', 'wrangler', 'bin/wrangler.js'),
    environment: () => cloudflareEnvironment(),
    // wrangler reads `.env` and its configuration from the folder it runs in.
    cwd: () => tmpdir(),
    // It asks Cloudflare, and may renew the login first.
    status: { args: ['whoami', '--json'], timeoutMs: 20_000, read: readCloudflare },
    login: {
      // wrangler opens the default browser itself and waits on localhost for the approval.
      args: ['login'],
      // A little past wrangler's own limit, so wrangler is the one that ends it.
      limitMs: CLOUDFLARE_LIMIT_MS + 15_000,
      showLimit: true,
      read: (seen, job) => {
        if (!job.url) job.url = cloudflareUrl(seen);
      },
      failure: (seen) =>
        /already in use|EADDRINUSE/i.test(seen)
          ? 'CLOUDFLARE_PORT_BUSY'
          : /Timed out waiting for authori[sz]ation/i.test(seen)
            ? 'CLOUDFLARE_LOGIN_TIMEOUT'
            : undefined,
      judgeByState: true,
      doneText: /Successfully logged in/i,
    },
    logout: { args: () => ['logout'], needsLogin: false },
  };
}

// ---- Vercel (vercel) ----

/** Variables that make vercel use a token of the environment; `CI` keeps it from the browser. */
export const VERCEL_DROPPED = [
  'VERCEL_TOKEN',
  'VERCEL_AUTH_TOKEN',
  'VERCEL_OIDC_TOKEN',
  'VERCEL_OIDC_TOKEN_FILE',
  'CI',
];

export function vercelEnvironment(source: NodeJS.ProcessEnv = process.env) {
  return withoutVariables(source, VERCEL_DROPPED, { ...QUIET, VERCEL_TELEMETRY_DISABLED: '1' });
}

const VERCEL_USER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const VERCEL_CODE = /^[A-Z0-9]{4,10}(?:-[A-Z0-9]{4,10})?$/;

/** What `vercel whoami` says without a terminal: the user name alone on standard output. */
export function readVercel(code: number | null, out: string, err: string): ServiceStatus {
  const text = out.trim();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  // Started by an AI agent, vercel answers in JSON instead.
  const named =
    json && typeof json === 'object' && 'username' in json ? String(json.username) : text;
  if (code === 0 && VERCEL_USER.test(named)) return { state: 'connected', login: named };
  const all = out + '\n' + err;
  if (code !== 0 && /login_required|not valid or has expired/i.test(all))
    return { state: 'expired' };
  if (code !== null && code !== 0 && /Logged out/i.test(all)) return { state: 'disconnected' };
  return { state: 'unknown', reason: 'VERCEL_STATUS_FAILED' };
}

/** The sign-in's address and code, rebuilt from the code alone, on Vercel's own page. */
export function vercelDevice(text: string) {
  const found = text.match(/https:\/\/vercel\.com\/oauth\/device\?user_code=([A-Za-z0-9-]{4,21})/);
  if (!found || !VERCEL_CODE.test(found[1])) return undefined;
  return {
    code: found[1],
    url: `https://vercel.com/oauth/device?user_code=${encodeURIComponent(found[1])}`,
  };
}

export function vercelService(): ServiceDefinition {
  return {
    codes: {
      unavailable: 'VERCEL_UNAVAILABLE',
      busy: 'VERCEL_BUSY',
      notConnected: 'VERCEL_NOT_CONNECTED',
      loginFailed: 'VERCEL_LOGIN_FAILED',
      loginTimeout: 'VERCEL_LOGIN_TIMEOUT',
      logoutFailed: 'VERCEL_LOGOUT_FAILED',
      statusFailed: 'VERCEL_STATUS_FAILED',
    },
    find: () => npmCli('vercel', 'vercel', 'dist/vc.js'),
    environment: () => vercelEnvironment(),
    // A linked project in the folder would change whose scope vercel looks at.
    cwd: () => tmpdir(),
    status: { args: ['whoami'], timeoutMs: 20_000, read: readVercel },
    login: {
      // The device flow: vercel opens the default browser itself on a page that holds the code.
      args: ['login'],
      // Vercel's server sets the code's life and vercel does not print it.
      limitMs: 15 * 60_000,
      showLimit: false,
      read: (seen, job) => {
        if (job.url) return;
        const device = vercelDevice(seen);
        if (device) Object.assign(job, device);
      },
      // After saving the login it may still ask something, which without a terminal can hang.
      judgeByState: true,
      doneText: /Congratulations|Logged in|Signed in/i,
    },
    logout: { args: () => ['logout'], needsLogin: false },
  };
}

export class CloudflareLogin extends ServiceLogin {
  constructor(options: ServiceLoginOptions = {}) {
    super(cloudflareService(), options);
  }
}

export class VercelLogin extends ServiceLogin {
  constructor(options: ServiceLoginOptions = {}) {
    super(vercelService(), options);
  }
}
