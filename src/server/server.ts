import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { AccountProfiles } from '../core/accounts/account-profiles.ts';
import { AccountLogin } from '../core/accounts/account-login.ts';
import { AccountUsageService } from '../core/accounts/account-usage.ts';
import { DomainError } from '../core/errors.ts';
import { providers } from '../core/providers.ts';
import { executable, status } from '../core/cli.ts';
import { DefaultLogin } from '../core/accounts/default-login.ts';
import { AutoSwitch } from '../core/accounts/auto-switch.ts';
import { LowUsage } from '../core/accounts/low-usage.ts';
import { Launcher, type LauncherOptions } from '../core/launcher/launcher.ts';
import { PaseoLauncher, type PaseoLauncherOptions } from '../core/launcher/launcher-paseo.ts';
import { SecretStore, type SecretStoreOptions } from '../core/secret-store.ts';
import { GitHubLogin, type GitHubLoginOptions } from '../core/connections/github-login.ts';
import { CloudflareLogin, VercelLogin } from '../core/connections/deploy-login.ts';
import type { ServiceLogin, ServiceLoginOptions } from '../core/connections/service-login.ts';
import { SetupService } from '../core/setup/service.ts';
import type { CheckDeps } from '../core/setup/check-deps.ts';
import type { InstallOverrides } from '../core/setup/install-deps.ts';
import { accessRoutes, checkAccess } from './access.ts';
import { launcherRoutes } from './launcher-routes.ts';
import { isPageFile, sendPageFile } from './page-files.ts';
import { programRoutes } from './program-routes.ts';
import { body, routeOf, type Routes } from './routes.ts';
import { setupRoutes } from './setup-routes.ts';

// A local web app on 127.0.0.1 only: makes the parts of the app and answers with them. access.ts
// says who may ask.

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
  /** Runs a setup check in a process of its own (SPEC 3.4); without it, in this one. */
  setupCheckProgram?: string[];
  /** Tests: another platform's protection, or stand-in programs for it (SPEC 8). */
  secretStore?: Omit<SecretStoreOptions, 'directory'>;
  /** Tests: a stand-in gh, so the real sign-in never runs (SPEC 8.6). */
  github?: GitHubLoginOptions;
  /** Tests: stand-in wrangler and vercel (SPEC 8.7). */
  cloudflare?: ServiceLoginOptions;
  vercel?: ServiceLoginOptions;
}

export async function startServer({
  directory,
  port = 0,
  launcherSpawn,
  launcherPaseo,
  setupChecks,
  setupInstall,
  setupCheckProgram,
  secretStore,
  github: githubOptions,
  cloudflare: cloudflareOptions,
  vercel: vercelOptions,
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
    setupCheckProgram,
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
  const autoSwitch = new AutoSwitch({
    usage: accountUsage,
    profiles,
    switchTo,
    checked: () => void lowUsage.look(),
  });
  const lowUsage = new LowUsage({
    directory,
    profiles,
    usage: accountUsage,
    autoSwitch,
    on: () => setup.lowUsageNotice().on,
  });
  autoSwitch.start();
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

  const routes: Routes = {
    ...accessRoutes(bootstrap, session),
    ...launcherRoutes(launcher, paseoLauncher),
    ...programRoutes({ executable, status, claudeUpdateStuck: () => setup.claudeUpdateStuck() }),
    ...setupRoutes(setup, () => lowUsage.update()),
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
      const url = checkAccess(request, authority, session);
      if (isPageFile(url)) {
        await sendPageFile(request, url, response);
        return;
      }
      const route = routes[routeOf(request, url)];
      if (route) {
        send(200, await route(request, url, response));
        return;
      }
      // Accounts, keys and connections are not in a table yet (#392).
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
        const accounts = await accountUsage.all(url.searchParams.get('refresh') === '1');
        lowUsage.update();
        send(200, {
          settings: accountUsage.settings(),
          accounts,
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
        lowUsage.update();
        // Turned on or retuned: check now instead of within the minute.
        if (settings.autoSwitch) void autoSwitch.tick().catch(() => {});
        send(200, { settings });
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
        lowUsage.update();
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
        ...Object.values(connections).map((service) => service.close()),
      ]);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
