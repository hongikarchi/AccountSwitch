// Signing in and out through the official CLIs (SPEC 2.1), asked of a whole engine on a scratch
// computer; the CLIs are stand-ins, which helpers/accounts.mjs describes.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE, CODEX, computer, until } from './helpers/accounts.mjs';
import { changedFrom, engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const PROVIDERS = [CLAUDE, CODEX];
const IN_FILE = ['-c', 'cli_auth_credentials_store="file"', '-c', 'forced_login_method="chatgpt"'];
/** For the scripts of the CLIs: `when(name, work)` waits for a file that the test makes. */
const WHEN = `
  const { existsSync, readFileSync, writeFileSync } = require('node:fs');
  const when = (name, work) => {
    const look = setInterval(() => {
      if (!existsSync(root + '/' + name)) return;
      clearInterval(look);
      work();
    }, 20);
  };`;
const FOREVER = 'setInterval(() => {}, 1000);';
const NOWHERE =
  process.platform === 'win32' ? `${process.env.SystemRoot}\\System32\\where.exe` : '/usr/bin/true';

const say = (pc, name) => writeFileSync(join(pc.root, name), '');
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** The process of the first sign-in of a service, or of a later one, once it runs. */
const program = (pc, provider, time = 0) =>
  until(() => {
    const own = provider === CLAUDE ? 'auth' : 'log';
    return pc.cliCalls().filter((call) => call.args[0].startsWith(own))[time];
  }, 'the start of a CLI');

test('a sign-in counts until its CLI has ended and says who is signed in; its output is not shown', async (t) => {
  // No key reaches a CLI, so that only the login of the subscription is used.
  const keys = { ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: 'x' };
  const others = { OPENAI_API_KEY: 'y', CODEX_API_KEY: 'y', CODEX_THREAD_ID: 'y' };
  const pc = await computer(t, { env: { ...keys, ...others } });
  const gone = (names) => Object.fromEntries(Object.keys(names).map((name) => [name, null]));
  const does = `${WHEN}
    console.log('SENSITIVE_TEST_OUTPUT');
    console.error('SENSITIVE_TEST_OUTPUT');
    signIn('new');
    when('go', () => process.exit(0));`;
  pc.cli({ claude: does, codex: does });
  const expected = {
    [CLAUDE]: [
      ['auth', 'login', '--claudeai'],
      (folder) => ({ ...gone(keys), CLAUDE_CONFIG_DIR: folder, BROWSER: NOWHERE }),
    ],
    [CODEX]: [
      ['login', '--device-auth', ...IN_FILE],
      (folder) => ({ ...gone(others), CODEX_HOME: folder }),
    ],
  };
  const ids = {};
  for (const provider of PROVIDERS) {
    const id = (ids[provider] = await pc.add(provider, 'New'));
    const started = await pc.ok('/login', { provider, id });
    const { args, env } = await program(pc, provider);
    const [ownArgs, ownEnv] = expected[provider];
    assert.deepEqual(args, ownArgs);
    assert.deepEqual(changedFrom(pc.app, env), ownEnv(pc.folder(id)));
    const { startedAt, expiresAt, id: job, ...rest } = started;
    assert.deepEqual(rest, {
      provider,
      profileId: id,
      state: 'running',
      operation: 'login',
      mode: 'address',
      prompt: { needsCode: provider === CLAUDE },
    });
    assert.match(job, /^[0-9a-f-]{36}$/);
    // The engine reads the clock once for each.
    const lasts = Date.parse(expiresAt) - Date.parse(startedAt);
    assert.ok(lasts >= 10 * 60_000 && lasts < 10 * 60_000 + 1000, `${lasts} ms`);
    await pc.refused('/login', { provider, id }, 'PROFILE_IN_USE');
  }

  // The CLI has ended and is asked whether somebody is signed in: not over yet.
  pc.cli({ status: { waitsFor: 'answer' } });
  say(pc, 'go');
  await until(() => pc.cliCalls(true).length === 2, 'the question for the status');
  for (const provider of PROVIDERS) {
    assert.equal((await pc.signingIn(provider)).state, 'running');
    await pc.refused('/select', { provider, id: 'default' }, 'PROFILE_LOGIN_IN_PROGRESS');
  }
  for (const call of pc.cliCalls(true)) {
    const [provider, args, more] =
      call.args[0] === 'auth'
        ? [CLAUDE, ['auth', 'status', '--json'], {}]
        : [CODEX, ['login', 'status', ...IN_FILE.slice(0, 2)], {}];
    assert.deepEqual(call.args, args);
    const { BROWSER: _, ...own } = expected[provider][1](pc.folder(ids[provider]));
    assert.deepEqual(changedFrom(pc.app, call.env), { ...own, ...more });
  }
  say(pc, 'answer');
  for (const provider of PROVIDERS) {
    const { state, prompt, reason } = await pc.signedIn(provider);
    assert.deepEqual([state, prompt, reason], ['succeeded', undefined, undefined]);
  }
  assert.equal(JSON.stringify(await pc.ok('/login')).includes('SENSITIVE'), false);
  assert.equal(pc.app.log().includes('SENSITIVE'), false);
  // Signing in chooses no account.
  assert.deepEqual((await pc.ok('')).active, { [CLAUDE]: 'default', [CODEX]: 'default' });
});

for (const [how, does, signedIn, expected] of [
  ['is cancelled', FOREVER, true, ['cancelled', 'LOGIN_CANCELLED']],
  ['fails', 'process.exit(1);', true, ['failed', 'LOGIN_FAILED']],
  ['leaves nobody signed in', '', false, ['failed', 'LOGIN_FAILED']],
])
  test(`a sign-in that ${how} ends with its CLI and chooses no account`, async (t) => {
    const pc = await computer(t);
    pc.cli({ claude: does, codex: does, status: { signedIn } });
    await Promise.all(
      PROVIDERS.map(async (provider) => {
        const id = await pc.add(provider, 'New');
        // A second time: the first one is over.
        for (let time = 0; time < 2; time++) {
          const { id: job } = await pc.ok('/login', { provider, id });
          const { pid } = await program(pc, provider, time);
          if (how === 'is cancelled') {
            const rows = await pc.ok('/login/cancel', { provider });
            assert.equal(rows.find((row) => row.id === job).state, 'stopping');
          }
          const row = await pc.signedIn(provider);
          assert.deepEqual([row.id, row.state, row.reason], [job, ...expected]);
          assert.equal(isRunning(pid), false);
          assert.equal(row.prompt, undefined);
        }
        // One that is over is left alone.
        await pc.ok('/login/cancel', { provider });
        assert.equal((await pc.signingIn(provider)).state, expected[0]);
      }),
    );
    assert.deepEqual((await pc.ok('')).active, { [CLAUDE]: 'default', [CODEX]: 'default' });
  });

test('the account in use signs in where the terminal has its login', async (t) => {
  const pc = await computer(t);
  for (const provider of PROVIDERS) {
    assert.equal(await pc.signInAgain(provider, 'default'), 'succeeded');
    const { env } = await program(pc, provider);
    // Told of no folder, a CLI takes its own; the test's CLI finds that in the home.
    const own = provider === CLAUDE ? { BROWSER: NOWHERE } : { CODEX_HOME: null };
    assert.deepEqual(changedFrom(pc.app, env), own);
  }
  assert.deepEqual(pc.login(CLAUDE), ['new', 'new']);
  assert.equal(pc.login(CODEX), 'new');
});

test('a sign-in that nobody finishes is ended after ten minutes', async (t) => {
  const pc = await computer(t, { minute: 100 });
  pc.cli({ claude: FOREVER, codex: FOREVER });
  await Promise.all(
    PROVIDERS.map(async (provider) => {
      await pc.ok('/login', { provider, id: await pc.add(provider, 'New') });
      const { pid } = await program(pc, provider);
      const { state, reason } = await pc.signedIn(provider);
      assert.deepEqual([state, reason], ['failed', 'LOGIN_TIMEOUT']);
      assert.equal(isRunning(pid), false);
    }),
  );
});

test('each service has its own sign-in, and an engine that ends takes them along', async (t) => {
  const pc = await computer(t);
  pc.cli({ claude: FOREVER, codex: FOREVER });
  const pids = [];
  for (const provider of PROVIDERS) {
    await pc.ok('/login', { provider, id: await pc.add(provider, 'New') });
    pids.push((await program(pc, provider)).pid);
  }
  await pc.app.close();
  assert.deepEqual(pids.map(isRunning), [false, false]);
});

for (const [reason, status, state] of [
  ['nobody is signed in', { signedIn: false }, 'succeeded'],
  ['somebody still is', { signedIn: true }, 'failed'],
  ['far more than an answer', { signedIn: 'x'.repeat(70_000) }, 'failed'],
  ['nothing for ten seconds', { waitsFor: 'never' }, 'failed'],
])
  test(`a sign-out has worked only when the CLI says so: ${reason}`, async (t) => {
    const pc = await computer(t);
    await Promise.all(
      PROVIDERS.map(async (provider) => {
        const id = await pc.add(provider, 'Old');
        pc.signIn(provider, 'old', id);
        pc.cli({ status });
        const started = await pc.ok('/logout', { provider, id });
        assert.equal(started.operation, 'logout');
        for (const name of ['mode', 'expiresAt', 'prompt']) assert.equal(name in started, false);
        const { args, env } = await program(pc, provider);
        assert.deepEqual(args, provider === CLAUDE ? ['auth', 'logout'] : ['logout', ...IN_FILE]);
        const name = provider === CLAUDE ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
        assert.deepEqual(changedFrom(pc.app, env), { [name]: pc.folder(id) });
        const row = await pc.signedIn(provider);
        assert.equal(row.state, state);
        assert.equal(row.reason, state === 'failed' ? 'LOGIN_FAILED' : undefined);
      }),
    );
  });

test('the account in use is not signed out: the terminal would be too', async (t) => {
  const pc = await computer(t);
  for (const provider of PROVIDERS)
    await pc.refused('/logout', { provider, id: 'default' }, 'PROFILE_ACTIVE');
  assert.deepEqual(pc.cliCalls(), []);
});

test('Codex: its address and its one-time code are shown while it runs, and nothing else', async (t) => {
  const pc = await computer(t);
  const url = 'https://auth.openai.com/codex/device';
  pc.cli({
    codex: `${WHEN}
      process.stdout.write('\\x1b[1mWelcome\\x1b[0m SENSITIVE_TEST_OUTPUT\\n1. Open this link\\n   \\x1b[94m${url}\\x1b[0m\\n');
      when('more', () => {
        process.stdout.write('2. Enter this one-time code\\n   \\x1b[94mABCD-12345\\x1b[0m\\n');
        when('go', () => { signIn('new'); process.exit(0); });
      });`,
  });
  await pc.ok('/login', { provider: CODEX, id: await pc.add(CODEX, 'New') });
  const prompt = async () => (await pc.signingIn(CODEX)).prompt;
  assert.deepEqual(await until(async () => (await prompt()).url && prompt()), {
    url,
    needsCode: false,
  });
  say(pc, 'more');
  assert.deepEqual(await until(async () => (await prompt()).code && prompt()), {
    url,
    code: 'ABCD-12345',
    needsCode: false,
  });
  assert.equal(JSON.stringify(await pc.ok('/login')).includes('SENSITIVE'), false);
  await pc.refused('/login/code', { provider: CODEX, code: 'x-1234' }, 'LOGIN_NOT_WAITING');
  await pc.refused('/login/code', { provider: CLAUDE, code: 'x-1234' }, 'LOGIN_NOT_WAITING');
  say(pc, 'go');
  assert.equal((await pc.signedIn(CODEX)).prompt, undefined);
});

test('Claude: its address is shown, no other one, and the pasted code goes to it', async (t) => {
  const pc = await computer(t);
  const url = 'https://claude.com/cai/oauth/authorize?code=true&state=s';
  // The address comes as a link of the terminal, after a foreign one.
  pc.cli({
    claude: `${WHEN}
      process.stdout.write('see https://evil.example/login\\n');
      process.stdout.write("If the browser didn't open, visit: \\x1b]8;;${url}\\x07${url}\\x1b]8;;\\x07\\nPaste code here if prompted > ");
      process.stdin.once('data', (data) => {
        writeFileSync(root + '/code', data);
        when('go', () => { signIn('new'); process.exit(0); });
      });`,
  });
  await pc.ok('/login', { provider: CLAUDE, id: await pc.add(CLAUDE, 'New') });
  const prompt = async () => (await pc.signingIn(CLAUDE)).prompt;
  assert.deepEqual(await until(async () => (await prompt()).url && prompt()), {
    url,
    needsCode: true,
  });
  for (const code of ['has space', 'abc', '코드입니다', 'x'.repeat(2049)])
    await pc.refused('/login/code', { provider: CLAUDE, code }, 'INVALID_INPUT', 400);
  const sent = await pc.ok('/login/code', { provider: CLAUDE, code: '  abcDEF123#state  ' });
  assert.deepEqual(sent.prompt, { url, needsCode: true, codeSent: true });
  const code = join(pc.root, 'code');
  await until(() => existsSync(code) && readFileSync(code, 'utf8'), 'the code');
  assert.equal(readFileSync(code, 'utf8'), 'abcDEF123#state\n');
  assert.equal((await prompt()).codeSent, true);
  say(pc, 'go');
  assert.equal((await pc.signedIn(CLAUDE)).prompt, undefined);
  assert.equal(pc.app.log().includes('abcDEF123'), false);
});

test('a code for a CLI that closed its input and still runs does not end the app', async (t) => {
  const pc = await computer(t);
  // Its output is opened first: on macOS Node ends when it opens a pipe while the number 0 is free.
  pc.cli({
    claude: `process.stdout;
      require('node:fs').closeSync(0);
      console.log('https://claude.ai/oauth/authorize?state=invented');
      ${FOREVER}`,
  });
  await pc.ok('/login', { provider: CLAUDE, id: await pc.add(CLAUDE, 'New') });
  await until(async () => (await pc.signingIn(CLAUDE)).prompt.url, 'the address');
  // The second one finds a pipe that nobody reads any more in any case.
  for (let times = 0; times < 2; times++)
    await pc.ok('/login/code', { provider: CLAUDE, code: 'invented-code' });
  assert.equal((await pc.signingIn(CLAUDE)).state, 'running');
  await pc.ok('/login/cancel', { provider: CLAUDE });
  assert.equal((await pc.signedIn(CLAUDE)).state, 'cancelled');
});

test('the earlier way opens the browser; a workspace without one-time codes says so', async (t) => {
  const pc = await computer(t, { env: { BROWSER: 'own' } });
  pc.cli({
    // It has no input that anybody could write into.
    claude: `if (require('node:fs').readFileSync(0).length === 0) signIn('new');`,
    codex: `console.error('Device code login is not enabled for this Codex server.'); process.exit(1);`,
  });
  const claude = await pc.add(CLAUDE, 'New');
  const started = await pc.ok('/login', { provider: CLAUDE, id: claude, browser: true });
  assert.deepEqual([started.mode, started.prompt], ['browser', { needsCode: false }]);
  const { env } = await program(pc, CLAUDE);
  assert.deepEqual(changedFrom(pc.app, env), { CLAUDE_CONFIG_DIR: pc.folder(claude) });
  await pc.refused('/login/code', { provider: CLAUDE, code: 'x-1234' }, 'LOGIN_NOT_WAITING');
  assert.equal((await pc.signedIn(CLAUDE)).state, 'succeeded');

  const codex = await pc.add(CODEX, 'New');
  await pc.ok('/login', { provider: CODEX, id: codex });
  const { state, reason } = await pc.signedIn(CODEX);
  assert.deepEqual([state, reason], ['failed', 'DEVICE_LOGIN_DISABLED']);
  await pc.ok('/login', { provider: CODEX, id: codex, browser: true });
  assert.deepEqual((await program(pc, CODEX, 1)).args, ['login', ...IN_FILE]);
});
