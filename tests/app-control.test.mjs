// One-shot commands and project MCP connections (SPEC 3.11, ADR-039).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import {
  codexTable,
  mergeClaude,
  mergeCodex,
  parseArgs,
  Refused,
  run,
  SERVERS,
} from '../setup-content/claude/skills/app-control/scripts/add.mjs';

const ALL = ['design-system', 'knowthings'];

test('Blender accepts a split JSON reply without waiting for the add-on to disconnect', () => {
  const mock = `
    import net from 'node:net';
    import { Duplex } from 'node:stream';
    import { syncBuiltinESMExports } from 'node:module';
    net.createConnection = () => {
      const socket = new Duplex({
        read() {},
        write(data, encoding, done) {
          const {type, params} = JSON.parse(data);
          if (type !== 'execute_code' || params.code !== 'print(42)') throw Error('bad command');
          this.push('{"status":"success","result":{"executed":true}');
          setImmediate(() => this.push('}'));
          done();
        },
      });
      socket.setTimeout = () => {};
      return socket;
    };
    syncBuiltinESMExports();
  `;
  const cli = 'setup-content/claude/skills/app-control/scripts/blender.mjs';
  const run = spawnSync(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(mock), cli, 'run', '-c', 'print(42)'],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.deepEqual(JSON.parse(run.stdout), { ok: true, result: { executed: true } });
});

test(
  'ZWCAD counts model-space references and text styles without starting CAD',
  { skip: process.platform !== 'win32' },
  () => {
    const script = readFileSync(
      'setup-content/claude/skills/app-control/scripts/zwcad.ps1',
      'utf8',
    );
    const mock = `@{ActiveDocument=@{ModelSpace=@(
    @{ObjectName='AcDbBlockReference'; Name='Seat'; Layer='A'}
    @{ObjectName='AcDbText'; StyleName='Label'; Layer='A'}
    @{ObjectName='AcDbMText'; StyleName='Label'; Layer='B'}
  )}}`;
    const code = script.replace(
      "[Runtime.InteropServices.Marshal]::GetActiveObject('ZWCAD.Application')",
      mock,
    );
    assert.notEqual(code, script);
    const run = spawnSync('powershell.exe', ['-NoProfile', '-Command', `& { ${code} } count`], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.deepEqual(JSON.parse(run.stdout).counts, {
      type: { AcDbBlockReference: 1, AcDbText: 1, AcDbMText: 1 },
      layer: { A: 2, B: 1 },
      block: { Seat: 1 },
      textStyle: { Label: 2 },
    });
  },
);

test('Rhino retries a transient Post error while listing live pipes', () => {
  const mock = `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const replies = ['Error 12:00 [rhinocode] Post error timeout', '[{"pipeId":"a"}]'];
    cp.execFile = (_, args, options, done) => {
      if (args.join(' ') !== 'list --json' || !replies.length) throw Error('unexpected call');
      done(null, replies.shift(), '');
    };
    syncBuiltinESMExports();
  `;
  const cli = 'setup-content/claude/skills/app-control/scripts/rhino/rhino.mjs';
  const run = spawnSync(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(mock), cli, 'list'],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.deepEqual(JSON.parse(run.stdout), { ok: true, instances: [{ pipeId: 'a' }] });
});

test('Rhino scripts require an unambiguous live pipe', () => {
  const cli = 'setup-content/claude/skills/app-control/scripts/rhino/rhino.mjs';
  function invoke(ids, ...args) {
    const mock = `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      cp.execFile = (_, args, options, done) => {
        if (args[0] !== 'list') throw Error('unexpected script dispatch');
        done(null, JSON.stringify(${JSON.stringify(ids)}.map(pipeId => ({pipeId}))));
      };
      syncBuiltinESMExports();
    `;
    const run = spawnSync(
      process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(mock), cli, ...args],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 1, run.stderr);
    return JSON.parse(run.stdout);
  }
  assert.equal(invoke([], 'ping').running, 0);
  assert.equal(invoke(['a', 'b'], 'gh', 'solve').instances.length, 2);
  assert.match(invoke(['a'], 'run', '-c', 'pass', '--rhino', 'b').error, /pipeId/);
});

test('app-control registers only Design System and knowthings (#318, #331)', () => {
  for (const client of ['claude', 'codex']) {
    assert.deepEqual(Object.keys(SERVERS[client]), ALL);
    assert.equal(SERVERS[client]['design-system'].url, 'http://127.0.0.1:47180/mcp');
    assert.equal(SERVERS[client].knowthings.url, 'http://127.0.0.1:47190/mcp');
  }
  assert.deepEqual(parseArgs(ALL).names, ALL);
  const { text } = mergeClaude(undefined, ['knowthings']);
  assert.deepEqual(JSON.parse(text).mcpServers, {
    knowthings: { type: 'http', url: 'http://127.0.0.1:47190/mcp' },
  });
  for (const retired of ['rhino', 'cordyceps', 'blender', 'zwcad'])
    assert.throws(() => parseArgs(['design-system', retired, '--replace']), Refused);
});

test('an existing .mcp.json keeps its other entries, keys, indent and line ends', () => {
  const before =
    '{\r\n    "note": 1,\r\n    "mcpServers": {\r\n        "mine": { "command": "x" }\r\n    }\r\n}\r\n';
  const { text } = mergeClaude(before, ['design-system']);
  assert.deepEqual(JSON.parse(text), {
    note: 1,
    mcpServers: { mine: { command: 'x' }, 'design-system': SERVERS.claude['design-system'] },
  });
  assert.match(text, /\r\n {4}"note"/);
  assert.doesNotMatch(text, /[^\r]\n/);
  // A second run has nothing to write.
  const again = mergeClaude(text, ['design-system']);
  assert.equal(again.text, text);
  assert.deepEqual(again.outcome, { 'design-system': 'same' });
});

test('a program that is open on its own is an address in both files (#237)', () => {
  const { text } = mergeClaude(undefined, ['design-system']);
  assert.deepEqual(JSON.parse(text).mcpServers, {
    'design-system': { type: 'http', url: 'http://127.0.0.1:47180/mcp' },
  });
  const codex = mergeCodex('[mcp_servers.design-system]\nenabled = false\n', ['design-system']);
  assert.equal(codex.outcome['design-system'], 'completed');
  assert.equal(
    codex.text,
    '[mcp_servers.design-system]\nurl = "http://127.0.0.1:47180/mcp"\nenabled = false\n',
  );
});

test('an entry of the same name that differs is left alone unless told to replace it', () => {
  const claude = JSON.stringify({ mcpServers: { 'design-system': { command: 'mine' } } });
  const left = mergeClaude(claude, ['design-system']);
  assert.deepEqual([left.text, left.outcome['design-system']], [claude, 'different']);
  const put = mergeClaude(claude, ['design-system'], { replace: true });
  assert.deepEqual(
    JSON.parse(put.text).mcpServers['design-system'],
    SERVERS.claude['design-system'],
  );

  const codex = '[mcp_servers.design-system]\ncommand = "mine"\n\n[tui]\na = 1\n';
  assert.deepEqual(mergeCodex(codex, ['design-system']), {
    text: codex,
    outcome: { 'design-system': 'different' },
  });
  const replaced = mergeCodex(codex, ['design-system'], { replace: true }).text;
  assert.equal(replaced, `[tui]\na = 1\n\n${codexTable('design-system')}\n`);
  // What the user set under it, or wrote in it, is never replaced.
  for (const own of [
    `${codexTable('design-system')}\n\n[mcp_servers.design-system.tools.run_command]\napproval_mode = "approve"\n`,
    '[mcp_servers.design-system]\n# mine\ncommand = "mine"\n',
  ])
    assert.equal(mergeCodex(own, ['design-system'], { replace: true }).text, own);
});

test('missing addresses are filled in without losing existing settings (#250)', () => {
  const before = '# mine\n[mcp_servers.design-system.tools.read]\napproval_mode = "approve"\n';
  const after = `${codexTable('design-system')}\n\n${before}\n${codexTable('knowthings')}\n`;
  assert.equal(mergeCodex(before, ALL).text, after);
  assert.equal(mergeCodex(after, ALL).text, after);
  assert.equal(
    mergeCodex(before.replaceAll('\n', '\r\n'), ALL).text,
    after.replaceAll('\n', '\r\n'),
  );
  assert.throws(() => mergeCodex('[mcp_servers]\ndesign-system = {}\n', ALL), Refused);
  const claude = JSON.stringify({ mcpServers: { 'design-system': { timeout: 9 } } });
  const filled = mergeClaude(claude, ALL);
  assert.equal(filled.outcome['design-system'], 'completed');
  assert.deepEqual(JSON.parse(filled.text).mcpServers['design-system'], {
    ...SERVERS.claude['design-system'],
    timeout: 9,
  });
});

test('a file that is not understood is refused', () => {
  for (const text of ['{ nope', '[]', '{"mcpServers": []}'])
    assert.throws(() => mergeClaude(text, ['design-system']), Refused, text);
  for (const text of [
    'mcp_servers = { design-system = { command = "x" } }\n',
    'mcp_servers.design-system.command = "x"\n',
    'note = """\n[mcp_servers.design-system]\n"""\n',
  ])
    assert.throws(() => mergeCodex(text, ['design-system']), Refused, text);
});

test("Codex CLI's file is only added to, and a second run writes nothing", () => {
  const before = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "a"';
  const { text } = mergeCodex(before, ALL);
  assert.equal(
    text,
    `${before}\n\n${codexTable('design-system')}\n\n${codexTable('knowthings')}\n`,
  );
  const again = mergeCodex(text, ALL);
  assert.equal(again.text, text);
  assert.deepEqual(again.outcome, {
    'design-system': 'same',
    knowthings: 'same',
  });
});

test('the arguments: names needed, unknown ones refused', () => {
  assert.deepEqual(parseArgs(['design-system', '--only', 'claude', '--dir', 'x', '--replace']), {
    names: ['design-system'],
    only: 'claude',
    replace: true,
    dir: 'x',
  });
  for (const bad of [
    [],
    ['autocad'],
    ['design-system', '--only', 'x'],
    ['design-system', '--only'],
    ['design-system', '--dir'],
  ])
    assert.throws(() => parseArgs(bad), Refused, bad.join(' '));
});

test('a run writes both files at the project root, or neither', async () => {
  const root = await mkdtemp(join(tmpdir(), 'accountswitch-mcp-'));
  try {
    const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(git('init', '-q').status, 0);
    const inside = join(root, 'a', 'b');
    mkdirSync(inside, { recursive: true });
    const said = [];
    run(['design-system', '--dir', inside], (line) => said.push(line));
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')), {
      mcpServers: { 'design-system': SERVERS.claude['design-system'] },
    });
    assert.ok(existsSync(join(root, '.codex', 'config.toml')));
    assert.match(said.join('\n'), /new conversation/);
    // One file it cannot read: the other is not written either.
    const codex = readFileSync(join(root, '.codex', 'config.toml'), 'utf8');
    writeFileSync(join(root, '.mcp.json'), '{ nope');
    assert.throws(() => run(['design-system', '--dir', root], () => {}), Refused);
    assert.equal(readFileSync(join(root, '.codex', 'config.toml'), 'utf8'), codex);

    writeFileSync(join(root, '.gitignore'), '.codex/\n');
    const warned = [];
    run(['design-system', '--only', 'codex', '--dir', root], (line) => warned.push(line));
    assert.match(warned.join('\n'), /ignored by git/);
    assert.equal(readFileSync(join(root, '.mcp.json'), 'utf8'), '{ nope');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the rules say when, the skill says how, and nothing approves for the user', () => {
  const content = loadAiContent();
  const rules = content
    .get('claude/CLAUDE.md')
    .split('## Rhino, Grasshopper, Blender and ZWCAD\n')[1];
  // The rules only point; how the programs start and the rules of work are the skill's (#288).
  assert.match(rules, /Read the `app-control` skill before working/);
  assert.match(rules, /fast control first and its one-shot scripts as the fallback/);
  assert.match(rules, /remove old project MCP registrations/);
  assert.doesNotMatch(rules, /mcpstart|Never close a drawing/);
  const skill = content.get('claude/skills/app-control/SKILL.md');
  assert.match(skill, /^---\nname: app-control\ndescription: [A-Z][a-z]+s /);
  assert.match(skill, /새 대화를 열면 연결됩니다/);
  assert.match(skill, /Never use or add MCP for Rhino, Grasshopper, Blender or ZWCAD/);
  assert.match(skill, /`rhino`, `cordyceps`, `blender` or `zwcad`/);
  assert.match(skill, /\.mcp\.json.*\.codex\/config\.toml.*project's own commit/);
  assert.match(skill, /Preserve Design System/);
  assert.match(skill, /Never approve or trust for the user/);
  assert.match(skill, /Save only when the user says so/);
  assert.match(skill, /Never kill Rhino by process name/);
  assert.match(skill, /Design System keeps answering from the tray when its window closes/);
  // Its own skill sends a project that is not connected here, and never round the program.
  const design = content.get('claude/skills/design-system/SKILL.md');
  assert.match(design, /^---\nname: design-system\ndescription: [A-Z][a-z]+s /);
  assert.match(design, /add `design-system` with the `app-control` skill/);
  assert.match(design, /do not edit the value files instead/);
  assert.match(design, /Show the result in the conversation before the next call/);
  assert.match(skill, /starts the servers of a repository's `\.mcp\.json` without asking/);
});
