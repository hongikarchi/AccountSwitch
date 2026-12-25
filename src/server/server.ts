import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAsset, isSea } from 'node:sea';
import { z } from 'zod';
import { AccountProfiles } from '../core/accounts/account-profiles.ts';
import { AccountLogin } from '../core/accounts/account-login.ts';
import { AccountUsageService } from '../core/accounts/account-usage.ts';
import { DomainError } from '../core/errors.ts';
import { providers } from '../core/providers.ts';
import { executable, status } from '../core/cli.ts';
import { DefaultLogin } from '../core/accounts/default-login.ts';
import { AutoSwitch } from '../core/accounts/auto-switch.ts';
import { Launcher, type LauncherOptions } from '../core/launcher/launcher.ts';
import { PaseoLauncher, type PaseoLauncherOptions } from '../core/launcher/launcher-paseo.ts';
import { SecretStore, type SecretStoreOptions } from '../core/secret-store.ts';
import { GitHubLogin, type GitHubLoginOptions } from '../core/connections/github-login.ts';
import { CloudflareLogin, VercelLogin } from '../core/connections/deploy-login.ts';
import type { ServiceLogin, ServiceLoginOptions } from '../core/connections/service-login.ts';
import { SetupService } from '../core/setup/service.ts';
import type { CheckDeps } from '../core/setup/checks.ts';
import type { InstallOverrides } from '../core/setup/install-deps.ts';
import { UsageSender, type UsageSenderOptions } from '../core/usage-report/usage-sender.ts';

// A local web app on 127.0.0.1 only. The page gets a session cookie from the one-time token in
// its launch link (#token); every API call needs that cookie and, for writes, this origin.

/**
 * A file of the built page: embedded in the executable when installed (asset "ui/<path>"),
 * else read from dist/ui. Undefined when there is no such file.
 */
async function webFile(pathname: string) {
  const name = pathname === '/' ? 'index.html' : pathname;
  if (isSea()) {
    const key = posix.normalize(name).replace(/^\/+/, '');
    if (key.split('/').includes('..')) return undefined;
    try {
      return Buffer.from(getAsset('ui/' + key));
    } catch {
      return undefined;
    }
  }
  // Worked out only here: a bundled executable has no module address.
  const web = fileURLToPath(new URL('../../dist/ui/', import.meta.url));
  const path = normalize(join(web, name));
  if (!path.startsWith(normalize(web))) return undefined;
  return readFile(path).catch(() => undefined);
}
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const STATUS: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  PROFILE_NOT_FOUND: 404,
  INVALID_INPUT: 400,
  JSON_REQUIRED: 400,
  INPUT_TOO_LARGE: 413,
};
const provider = z.enum(providers);
const equal = (a: unknown, b: string) =>
  typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function body(request: IncomingMessage) {
  if (!String(request.headers['content-type']).startsWith('application/json'))
    throw new DomainError('JSON_REQUIRED');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new DomainError('INPUT_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new DomainError('INVALID_INPUT');
  }
}

export interface Options {
  /** Where account folders and settings live. */
  directory: string;
  port?: number;
  /** Tests: start the terminal with this instead of a real process. */
  launcherSpawn?: LauncherOptions['spawnProcess'];
  /** Tests: Paseo's CLI and desktop app replaced, so the real Paseo is never touched (SPEC 4.1). */
  launcherPaseo?: PaseoLauncherOptions;
  /** Replaces parts of the setup checks, so tests start no real programs. */
  setupChecks?: Partial<CheckDeps>;
  /** Replaces the downloads and files of the installs; `setupChecks.run` starts their commands. */
  setupInstall?: InstallOverrides;
  /** Tests: another platform's protection, or stand-in programs for it (SPEC 8). */
  secretStore?: Omit<SecretStoreOptions, 'directory'>;
  /** Tests: a stand-in gh, so the real sign-in never runs (SPEC 8.6). */
  github?: GitHubLoginOptions;
  /** Tests: stand-in wrangler and vercel (SPEC 8.7). */
  cloudflare?: ServiceLoginOptions;
  vercel?: ServiceLoginOptions;
  /** Tests: a receiving server on this computer, and the time (SPEC 2.7). */
  usageReport?: UsageSenderOptions;
}

export async function startServer({
  directory,
  port = 0,
  launcherSpawn,
  launcherPaseo,
  setupChecks,
  setupInstall,
  secretStore,
  github: githubOptions,
  cloudflare: cloudflareOptions,
  vercel: vercelOptions,
  usageReport,
}: Options) {
  const launcher = new Launcher({ spawnProcess: launcherSpawn });
  const paseoLauncher = new PaseoLauncher(launcherPaseo);
  const accountLogin = new AccountLogin();
  const profiles = new AccountProfiles(join(directory, 'profiles'), (p) => accountLogin.busy(p));
  const defaultLogin = new DefaultLogin({ root: join(directory, 'profiles') });
  const accountUsage = new AccountUsageService({
    profiles,
    file: join(directory, 'profiles', 'usage-settings.json'),
    claudeCredentials: (folder) => defaultLogin.claudeCredentials(folder),
    // An account whose login expired is renewed so its usage shows without using it first; one
    // at a time with switches (see DefaultLogin.exclusive) and never during a sign-in.
    refresh: (p, id) =>
      defaultLogin.exclusive(p, async () => {
        if (accountLogin.busy(p)) return 'skipped';
        const folder = profiles.directory(p, id);
        // A running Codex renews the default login itself and has no lock to share; one refresh
        // token used twice signs the login out, so that one is left to Codex.
        if (!folder && p === 'codex-cli') return 'skipped';
        return defaultLogin.refresh(p, folder, globalThis.fetch);
      }),
  });
  const setup = new SetupService(
    directory,
    (task) => defaultLogin.exclusive('claude-cli', task),
    setupChecks,
    setupInstall,
  );
  const secrets = new SecretStore({ directory, ...secretStore });
  const github = new GitHubLogin(githubOptions);
  // The connections of the 키 tab (SPEC 8.6, 8.7): each CLI's own sign-in; no token passes here.
  const connections: Record<string, ServiceLogin> = {
    github,
    cloudflare: new CloudflareLogin(cloudflareOptions),
    vercel: new VercelLogin(vercelOptions),
  };
  const bootstrap = randomBytes(32).toString('base64url');
  const session = randomBytes(32).toString('base64url');
  let authority = '';
  const accountStatus = (p: z.infer<typeof provider>, id: string) =>
    status(p, executable(p), profiles.directory(p, id));
  /**
   * Make an account the login of the terminal and VS Code (the 사용 button and auto switch), also
   * while the CLI runs (see DefaultLogin.lock).
   */
  const switchTo = (p: z.infer<typeof provider>, id: string) =>
    defaultLogin.exclusive(p, async () => {
      if (accountLogin.busy(p)) throw new DomainError('PROFILE_LOGIN_IN_PROGRESS');
      if (profiles.selected(p) === id) return;
      if (!(await accountStatus(p, id)).available)
        throw new DomainError('SUBSCRIPTION_LOGIN_REQUIRED');
      defaultLogin.assertReady(p);
      const release = await defaultLogin.lock(p);
      try {
        profiles.select(p, id, (from, to) => defaultLogin.swap(p, from, to));
      } finally {
        release();
      }
    });
  const autoSwitch = new AutoSwitch({ usage: accountUsage, profiles, switchTo });
  autoSwitch.start();
  const usageSender = new UsageSender({
    directory,
    secrets,
    profiles,
    usage: accountUsage,
    ...usageReport,
  });
  usageSender.start();
  /** An added account's own folder, to sign in or out; the active one's login is the default. */
  /**
   * Where an account signs in: its folder, or (the account in use) the CLI's own login, so a
   * login that expired is renewed in place. Undefined: the CLI's own.
   */
  const loginFolder = (p: z.infer<typeof provider>, id: string) => {
    if (id !== 'default') profiles.directory(p, id); // An unknown account is refused.
    return profiles.directory(p, id);
  };
  /** An account's own folder while it is not in use (sign out, remove). */
  const ownFolder = (p: z.infer<typeof provider>, id: string) => {
    const folder = profiles.directory(p, id);
    if (!folder) throw new DomainError('PROFILE_ACTIVE');
    return folder;
  };

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const send = (code: number, data: unknown) => {
      response.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(data));
    };
    try {
      // Only this address, never another site's page (DNS rebinding, cross-site requests).
      if (request.headers.host !== authority) throw new DomainError('FORBIDDEN');
      const origin = 'http://' + authority;
      if (request.headers.origin && request.headers.origin !== origin)
        throw new DomainError('FORBIDDEN');
      const url = new URL(request.url || '/', origin);
      if (!url.pathname.startsWith('/api/')) {
        if (request.method !== 'GET') throw new DomainError('NOT_FOUND');
        const path = url.pathname === '/' ? 'index.html' : url.pathname;
        const file = await webFile(url.pathname);
        if (!file) throw new DomainError('NOT_FOUND');
        response.writeHead(200, {
          'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          ...(path.endsWith('.html')
            ? {
                'Content-Security-Policy':
                  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
              }
            : {}),
        });
        response.end(file);
        return;
      }
      if (request.method !== 'GET' && request.headers.origin !== origin)
        throw new DomainError('FORBIDDEN');
      if (url.pathname === '/api/v1/session' && request.method === 'POST') {
        const input = await body(request);
        if (!equal(input?.token, bootstrap)) throw new DomainError('UNAUTHORIZED');
        response.setHeader(
          'Set-Cookie',
          `accountswitch_${url.port}=${session}; HttpOnly; SameSite=Strict; Path=/`,
        );
        send(200, { authenticated: true });
        return;
      }
      const cookie = request.headers.cookie
        ?.split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`accountswitch_${url.port}=`))
        ?.split('=')[1];
      if (!equal(cookie, session)) throw new DomainError('UNAUTHORIZED');

      // "Paseo 열기" and "터미널 열기" (SPEC 4): what can open, and the browser fallback.
      if (url.pathname === '/api/v1/launcher' && request.method === 'GET') {
        send(200, { ...launcher.status(), paseo: paseoLauncher.available() });
        return;
      }
      if (url.pathname === '/api/v1/launcher/open' && request.method === 'POST') {
        const input = z
          .object({ provider, folder: z.string().max(4096) })
          .strict()
          .parse(await body(request));
        send(200, await launcher.open(input.provider, input.folder));
        return;
      }
      // Paseo 열기 (SPEC 4.1): the folder's workspace, and the Paseo window brought to it.
      if (url.pathname === '/api/v1/launcher/paseo' && request.method === 'POST') {
        const input = z
          .object({ folder: z.string().max(4096) })
          .strict()
          .parse(await body(request));
        send(200, await paseoLauncher.open(input.folder));
        return;
      }
      if (url.pathname === '/api/v1/accounts' && request.method === 'GET') {
        send(200, profiles.list());
        return;
      }
      if (url.pathname === '/api/v1/accounts' && request.method === 'POST') {
        const input = z
          .object({ provider, label: z.string() })
          .strict()
          .parse(await body(request));
        send(201, profiles.add(input.provider, input.label));
        return;
      }
      // Per-account sign-in, usage and reset times; the usage settings.
      if (url.pathname === '/api/v1/accounts/usage' && request.method === 'GET') {
        send(200, {
          settings: accountUsage.settings(),
          accounts: await accountUsage.all(url.searchParams.get('refresh') === '1'),
          autoSwitch: { last: autoSwitch.last, failure: autoSwitch.failure },
        });
        return;
      }
      if (url.pathname === '/api/v1/accounts/usage-settings' && request.method === 'POST') {
        const input = z
          .object({
            autoSwitch: z.boolean().optional(),
            threshold: z.number().int().min(50).max(100).optional(),
          })
          .strict()
          .parse(await body(request));
        const settings = accountUsage.setSettings(input);
        // Turned on or retuned: check now instead of within the minute.
        if (settings.autoSwitch) void autoSwitch.tick().catch(() => {});
        send(200, { settings });
        return;
      }
      // 사용량 보내기 (SPEC 2.7): the address, the code and the key go in and never come back out.
      if (url.pathname === '/api/v1/usage-report' && request.method === 'GET') {
        send(200, usageSender.status());
        return;
      }
      if (url.pathname === '/api/v1/usage-report/connect' && request.method === 'POST') {
        const input = z
          .object({
            address: z.string().max(2048),
            code: z.string().max(64),
            computer: z.string().max(400),
          })
          .strict()
          .parse(await body(request));
        send(200, await usageSender.connect(input));
        return;
      }
      if (url.pathname === '/api/v1/usage-report/disconnect' && request.method === 'POST') {
        z.object({})
          .strict()
          .parse(await body(request));
        send(200, await usageSender.disconnect());
        return;
      }
      if (url.pathname === '/api/v1/accounts/remove' && request.method === 'POST') {
        const input = z
          .object({
            provider,
            id: z.union([z.literal('default'), z.string().uuid()]),
            deleteLocalData: z.literal(true),
          })
          .strict()
          .parse(await body(request));
        profiles.assertIdle(input.provider);
        ownFolder(input.provider, input.id);
        const now = await accountStatus(input.provider, input.id);
        if (now.available || now.reason !== 'SUBSCRIPTION_LOGIN_REQUIRED')
          throw new DomainError('PROFILE_LOGOUT_REQUIRED');
        send(200, profiles.remove(input.provider, input.id));
        return;
      }
      if (url.pathname === '/api/v1/accounts/order' && request.method === 'POST') {
        const input = z
          .object({ provider, ids: z.array(z.string()).max(31) })
          .strict()
          .parse(await body(request));
        send(200, profiles.reorder(input.provider, input.ids));
        return;
      }
      if (url.pathname === '/api/v1/accounts/rename' && request.method === 'POST') {
        const input = z
          .object({ provider, id: z.string(), label: z.string().max(80) })
          .strict()
          .parse(await body(request));
        send(200, profiles.rename(input.provider, input.id, input.label));
        return;
      }
      if (url.pathname === '/api/v1/accounts/select' && request.method === 'POST') {
        const input = z
          .object({ provider, id: z.string() })
          .strict()
          .parse(await body(request));
        await switchTo(input.provider, input.id);
        send(200, profiles.list());
        return;
      }
      if (url.pathname === '/api/v1/accounts/login-command' && request.method === 'POST') {
        const input = z
          .object({ provider, id: z.string() })
          .strict()
          .parse(await body(request));
        profiles.assertIdle(input.provider);
        const folder = loginFolder(input.provider, input.id);
        const key = input.provider === 'codex-cli' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
        const args =
          input.provider === 'codex-cli'
            ? 'login -c \'cli_auth_credentials_store="file"\' -c \'forced_login_method="chatgpt"\''
            : 'auth login --claudeai';
        const program = executable(input.provider) ?? '';
        // PowerShell on Windows, a POSIX shell (Terminal) on macOS.
        const quote = (value: string) =>
          process.platform === 'win32'
            ? "'" + value.replaceAll("'", "''") + "'"
            : "'" + value.replaceAll("'", "'\\''") + "'";
        send(200, {
          command:
            process.platform === 'win32'
              ? `${folder ? `$env:${key}=${quote(folder)}; ` : ''}& ${quote(program)} ${args}`
              : `${folder ? `${key}=${quote(folder)} ` : ''}${quote(program)} ${args}`,
        });
        return;
      }
      if (url.pathname === '/api/v1/accounts/login' && request.method === 'GET') {
        send(200, accountLogin.list());
        return;
      }
      if (url.pathname === '/api/v1/accounts/login/code' && request.method === 'POST') {
        const input = z
          .object({ provider, code: z.string().max(2048) })
          .strict()
          .parse(await body(request));
        send(200, accountLogin.submitCode(input.provider, input.code));
        return;
      }
      if (
        ['/api/v1/accounts/login', '/api/v1/accounts/logout'].includes(url.pathname) &&
        request.method === 'POST'
      ) {
        const input = z
          .object({ provider, id: z.string(), browser: z.boolean().optional() })
          .strict()
          .parse(await body(request));
        profiles.assertIdle(input.provider);
        const logout = url.pathname.endsWith('/logout');
        // Signing out the account in use would sign out the terminal and VS Code: switch first.
        const folder = logout
          ? ownFolder(input.provider, input.id)
          : loginFolder(input.provider, input.id);
        const program = executable(input.provider);
        if (!program) throw new DomainError('CLI_UNAVAILABLE');
        send(
          202,
          accountLogin.start({
            operation: logout ? 'logout' : 'login',
            provider: input.provider,
            profileId: input.id,
            directory: folder,
            executable: program,
            browser: input.browser,
            verify: async () => {
              const state = await accountStatus(input.provider, input.id);
              if (!folder && state.available)
                try {
                  defaultLogin.adopt(input.provider, profiles.folder(input.provider, input.id));
                } catch {
                  /* The sign-in worked all the same; the next switch sets this login aside. */
                }
              return state;
            },
          }),
        );
        return;
      }
      if (url.pathname === '/api/v1/accounts/login/cancel' && request.method === 'POST') {
        const input = z
          .object({ provider })
          .strict()
          .parse(await body(request));
        send(200, accountLogin.cancel(input.provider));
        return;
      }
      if (url.pathname === '/api/v1/providers' && request.method === 'GET') {
        // ?installed=1: only whether each CLI is there (cheap enough to ask every few seconds).
        const quick = url.searchParams.get('installed') === '1';
        send(
          200,
          await Promise.all(
            providers.map(async (p) => {
              const installed = !!executable(p);
              // SPEC 3.10: missing only because an update stopped midway; the 계정 tab offers 고치기.
              const stuck = p === 'claude-cli' && setup.claudeUpdateStuck();
              return {
                id: p,
                installed,
                ...(stuck ? { stuck } : {}),
                ...(quick ? {} : await status(p, executable(p))),
              };
            }),
          ),
        );
        return;
      }
      // 키 (SPEC 8): names and states only; a value goes in and never comes back out.
      if (url.pathname === '/api/v1/secrets' && request.method === 'GET') {
        send(200, await secrets.list());
        return;
      }
      if (url.pathname === '/api/v1/secrets' && request.method === 'POST') {
        const value = z.string().max(4096).optional();
        const input = z
          .object({
            name: z.string().max(64),
            kind: z.enum(['key', 'login']),
            description: z.string().max(200).optional(),
            site: z.string().max(2048).optional(),
            value,
            id: value,
            password: value,
          })
          .strict()
          .parse(await body(request));
        send(200, await secrets.save(input));
        return;
      }
      if (url.pathname === '/api/v1/secrets/remove' && request.method === 'POST') {
        const input = z
          .object({ name: z.string().max(64) })
          .strict()
          .parse(await body(request));
        send(200, await secrets.remove(input.name));
        return;
      }
      // GitHub, Cloudflare and Vercel 연결 (SPEC 8.6, 8.7): each CLI's own sign-in; its token
      // never passes through here.
      const connection = /^\/api\/v1\/(github|cloudflare|vercel)(?:\/(login|cancel|logout))?$/.exec(
        url.pathname,
      );
      if (connection && !connection[2] && request.method === 'GET') {
        send(200, await connections[connection[1]].status());
        return;
      }
      // git 설정 채우기 (SPEC 8.6): fills the missing git settings of a connected PC.
      if (url.pathname === '/api/v1/github/git' && request.method === 'POST') {
        z.object({})
          .strict()
          .parse(await body(request));
        send(200, await github.fillGit());
        return;
      }
      if (connection?.[2] && request.method === 'POST') {
        z.object({})
          .strict()
          .parse(await body(request));
        const service = connections[connection[1]];
        if (connection[2] === 'login') send(202, await service.start());
        else if (connection[2] === 'cancel') send(200, await service.cancel());
        else send(200, await service.logout());
        return;
      }
      if (url.pathname === '/api/v1/setup' && request.method === 'GET') {
        send(200, await setup.overview());
        return;
      }
      if (url.pathname === '/api/v1/setup/check' && request.method === 'POST') {
        // The body is optional: { record: true } when the user chose 점검만 (see SetupService.check).
        const input = z
          .object({ record: z.boolean().optional() })
          .strict()
          .parse(request.headers['content-type'] ? await body(request) : {});
        send(200, await setup.check(input));
        return;
      }
      if (url.pathname === '/api/v1/setup/updates' && request.method === 'GET') {
        send(200, {
          updates: await setup.updates({ fresh: url.searchParams.get('fresh') === '1' }),
        });
        return;
      }
      if (url.pathname === '/api/v1/setup/run' && request.method === 'GET') {
        send(200, { run: setup.runProgress() });
        return;
      }
      if (url.pathname === '/api/v1/setup/run' && request.method === 'POST') {
        // Item ids are checked against the catalog by the runner.
        const input = z
          .object({
            items: z.array(z.string().min(1).max(100)).min(1).max(100),
            mode: z.enum(['check', 'auto']),
            replace: z.array(z.string().min(1).max(100)).max(100).optional(),
            update: z.boolean().optional(),
          })
          .strict()
          .parse(await body(request));
        send(200, { run: setup.startRun(input) });
        return;
      }
      if (
        ['/api/v1/setup/run/skip', '/api/v1/setup/run/retry'].includes(url.pathname) &&
        request.method === 'POST'
      ) {
        const { item } = z
          .object({ item: z.string().min(1).max(100) })
          .strict()
          .parse(await body(request));
        const run = url.pathname.endsWith('/skip') ? setup.skipItem(item) : setup.retryItem(item);
        send(200, { run });
        return;
      }
      if (url.pathname === '/api/v1/setup/cancel' && request.method === 'POST') {
        send(200, { run: setup.cancelRun() });
        return;
      }
      if (url.pathname === '/api/v1/setup/question-news' && request.method === 'GET') {
        send(200, setup.questionNews());
        return;
      }
      if (url.pathname === '/api/v1/setup/question-news' && request.method === 'PUT') {
        const { on } = z
          .object({ on: z.boolean() })
          .strict()
          .parse(await body(request));
        send(200, await setup.setQuestionNews(on));
        return;
      }
      if (url.pathname === '/api/v1/setup/log' && request.method === 'GET') {
        send(200, { text: setup.log() });
        return;
      }
      throw new DomainError('NOT_FOUND');
    } catch (error) {
      if (error instanceof DomainError) send(STATUS[error.code] ?? 409, { code: error.code });
      else if (error instanceof z.ZodError) send(400, { code: 'INVALID_INPUT' });
      else {
        console.error(error);
        send(500, { code: 'INTERNAL_ERROR' });
      }
    }
  }

  const server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('NO_ADDRESS');
  authority = `127.0.0.1:${address.port}`;
  return {
    url: `http://${authority}/`,
    /** The link that signs the page in; open it once. */
    launchUrl: `http://${authority}/#${bootstrap}`,
    close: async () => {
      autoSwitch.stop();
      // Together, not in turn: their waits added up would outlast what the PC program allows (SPEC 3.4).
      await Promise.allSettled([
        setup.close(),
        accountLogin.close(),
        defaultLogin.close(),
        usageSender.close(),
        ...Object.values(connections).map((service) => service.close()),
      ]);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
