// SPEC 3.3, 3.7, 3.12 (#337). Only the pretend CLI sees these arguments.
import assert from 'node:assert/strict';
import { catalog, catalogFor } from '../src/core/setup/manifest.ts';
import {
  BIN,
  changesOf,
  CLAUDE_CONFIG,
  exit,
  fakePc,
  itemOf,
  ok,
  SECRET,
  withRunner,
} from './helpers/setup-install-helpers.mjs';
import { BIN as MAC_BIN, runItems, withMacRunner } from './helpers/setup-mac-helpers.mjs';
import { runChecks } from './helpers/engine/checks.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';

const { test } = engineTests(import.meta);

const CLAUDE = `${BIN}\\claude.exe`;
const FIGMA = 'figma@claude-plugins-official';
const KORDOC = 'kordoc@kordoc';
const marketplace = { name: 'kordoc', source: 'github', repo: 'chrisryugj/kordoc' };
const json = (value) => ok(JSON.stringify(value));
const calls = (pc) => pc.named('claude').filter((request) => request.args[0] === 'plugin');

test('each plugin needs Claude Code and has its own unchecked card on both platforms', () => {
  for (const { items, groups } of [catalog, catalogFor('darwin')]) {
    for (const id of ['figma', 'kordoc']) {
      const group = groups.find((entry) => entry.id === id);
      assert.equal(group.optional, true);
      assert.ok(!group.defaultPicked);
      const item = items.find((entry) => entry.id === id);
      assert.equal(item.group, id);
      assert.deepEqual(item.dependsOn, ['claude']);
      assert.equal(item.update, undefined);
    }
  }
});

test('a disabled user plugin counts, another source or a project installation does not', async () => {
  const pc = fakePc({
    present: [CLAUDE],
    on: ({ args }) => {
      if (args[0] === 'plugin')
        return json([
          { id: FIGMA, enabled: false, scope: 'user' },
          { id: KORDOC, enabled: true, scope: 'project' },
          { id: 'kordoc@elsewhere', enabled: true, scope: 'user' },
        ]);
    },
  });
  const report = await runChecks(pc.check);
  const figma = report.results.find((entry) => entry.id === 'figma');
  assert.equal(figma.status, 'installed');
  assert.match(figma.message, /꺼/);
  assert.equal(report.results.find((entry) => entry.id === 'kordoc').status, 'missing');
  assert.deepEqual(
    calls(pc).map((call) => call.args),
    [['plugin', 'list', '--json']],
  );
});

test('an unreadable or failed plugin list never starts an install', async () => {
  for (const result of [ok('not JSON'), exit(1, SECRET)]) {
    await withRunner(
      { present: [CLAUDE], on: ({ args }) => (args[0] === 'plugin' ? result : undefined) },
      async ({ runner, pc }) => {
        const run = await runItems(runner, ['figma']);
        assert.equal(itemOf(run, 'figma').reason, 'CHECK_FAILED');
        for (const call of calls(pc)) assert.deepEqual(call.args, ['plugin', 'list', '--json']);
        assert.ok(!pc.log().includes(SECRET));
      },
    );
  }
});

// A successful install appears in the next list, as on a real PC.
function pluginCli(markets, installResult = json({ success: true, message: SECRET })) {
  const installed = [];
  return ({ args }) => {
    if (args[0] !== 'plugin') return;
    if (args[1] === 'list') return json(installed);
    if (args[1] === 'marketplace' && args[2] === 'list') return json(markets);
    if (args[1] === 'marketplace' && args[2] === 'add') {
      markets.push({ name: args[3].split('/')[1], source: 'github', repo: args[3] });
      return json({ success: true });
    }
    if (args[1] === 'install') {
      if (installResult.code === 0) installed.push({ id: args[2], enabled: true, scope: 'user' });
      return installResult;
    }
    return exit(1);
  };
}

for (const [id, plugin, claude, setup] of [
  ['figma', FIGMA, CLAUDE, withRunner],
  ['kordoc', KORDOC, `${MAC_BIN}/claude`, withMacRunner],
]) {
  test(`${id}: add only a missing marketplace, install under the lock, then verify`, () =>
    setup({ present: [claude], on: pluginCli([marketplace]) }, async ({ runner, pc, mac }) => {
      const machine = pc ?? mac;
      const result = itemOf(await runItems(runner, [id]), id);
      assert.equal(result.status, 'done');
      if (id === 'figma') assert.match(result.message, /\/mcp.*Figma/);
      else assert.doesNotMatch(result.message ?? '', /Figma/);
      const commands = calls(machine);
      for (const request of commands) {
        assert.ok(machine.insideLock.includes(request));
        assert.equal(request.cwd, machine.check.home);
        assert.equal(request.env.CLAUDE_CONFIG_DIR, undefined);
        assert.equal(request.env.ANTHROPIC_API_KEY, undefined);
      }
      assert.ok(!machine.log().includes(SECRET));
      assert.deepEqual(commands[0].args, ['plugin', 'list', '--json']);
      assert.deepEqual(commands[1].args, ['plugin', 'marketplace', 'list', '--json']);
      assert.deepEqual(commands.at(-1).args, ['plugin', 'list', '--json']);
      const writes = commands.filter(({ args }) => !args.includes('list'));
      const expected = [['plugin', 'install', plugin, '--scope', 'user', '--json']];
      if (id === 'figma')
        expected.unshift([
          'plugin',
          'marketplace',
          'add',
          'anthropics/claude-plugins-official',
          '--scope',
          'user',
          '--json',
        ]);
      assert.deepEqual(
        writes.map(({ args }) => args),
        expected,
      );
    }));
}

test('only Claude Code changes ~/.claude.json, and what it leaves stays byte for byte', () => {
  const cli = pluginCli([]);
  let text = `{ "oauthAccount" : {"emailAddress":"${SECRET}"},\r\n  "same": 1.0, "same": 2 }\r\n\r\n`;
  const on = (request, name, pc) => {
    if (!request.args.includes('list') && request.args[0] === 'plugin') {
      assert.ok(pc.lockHolders, 'inside the lock');
      assert.equal(pc.files.read(CLAUDE_CONFIG).toString(), text);
      text += ' ';
      pc.files.store.set(CLAUDE_CONFIG, Buffer.from(text));
    }
    return cli(request, name, pc);
  };
  const files = { [CLAUDE_CONFIG]: text };
  return withRunner({ present: [CLAUDE], files, on }, async ({ runner, pc }) => {
    const changes = changesOf(pc, CLAUDE_CONFIG);
    assert.equal(itemOf(await runItems(runner, ['kordoc']), 'kordoc').status, 'done');
    assert.ok(text.endsWith('\n  '), 'it added the marketplace and the plugin');
    assert.equal(pc.files.read(CLAUDE_CONFIG).toString(), text);
    assert.deepEqual(changes, []);
  });
});

test('a different repository using the same marketplace name stops the install', () =>
  withRunner(
    { present: [CLAUDE], on: pluginCli([{ ...marketplace, repo: 'elsewhere/kordoc' }]) },
    async ({ runner, pc }) => {
      const run = await runItems(runner, ['kordoc']);
      assert.notEqual(itemOf(run, 'kordoc').status, 'done');
      assert.ok(calls(pc).every(({ args }) => args.includes('list')));
    },
  ));

test('a marketplace command needs personal review, with no approval or output in the log', () => {
  const prompt = {
    ...json({ shownCommand: { sha256: 'a'.repeat(64), command: SECRET } }),
    code: 1,
  };
  return withRunner(
    { present: [CLAUDE], on: pluginCli([marketplace], prompt) },
    async ({ runner, pc }) => {
      const result = itemOf(await runItems(runner, ['kordoc']), 'kordoc');
      assert.equal(result.status, 'needs-user');
      assert.match(result.message, /\/plugin/);
      assert.ok(!pc.log().includes(SECRET));
      const installs = calls(pc).filter(({ args }) => args[1] === 'install');
      assert.deepEqual(
        installs.map(({ args }) => args),
        [['plugin', 'install', KORDOC, '--scope', 'user', '--json']],
      );
    },
  );
});
