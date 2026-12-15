// The connections a project carries itself (SPEC 3.3 and 3.11, ADR-033): what the skill's script
// writes, what it leaves alone, and that its versions are the manifest's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { PINS, RHINOMCP_LAUNCHER } from '../src/core/setup/manifest.ts';
import { LAUNCHER_RUN } from '../src/core/setup/rhinomcp-launcher.ts';
import { CORDYCEPS_URL } from '../src/core/setup/shared-mcp.ts';
import {
  codexTable,
  mergeClaude,
  mergeCodex,
  parseArgs,
  Refused,
  run,
  SERVERS,
} from '../setup-content/claude/skills/app-control/scripts/add.mjs';

const ALL = ['rhino', 'cordyceps', 'blender', 'zwcad', 'design-system'];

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

test('the versions, the address and the launcher are those of the setup manifest', () => {
  const launcher = RHINOMCP_LAUNCHER.replace('%LOCALAPPDATA%', '${LOCALAPPDATA}').replaceAll(
    '\\',
    '/',
  );
  for (const client of ['claude', 'codex']) {
    const { rhino, cordyceps, blender, zwcad } = SERVERS[client];
    assert.equal(cordyceps.url, CORDYCEPS_URL);
    assert.deepEqual(blender.args, [
      '--with',
      `mcp==${PINS.blenderMcpSdk}`,
      `mcp-for-blender==${PINS.blenderMcp}`,
    ]);
    assert.deepEqual(blender.env, { DISABLE_TELEMETRY: 'true' });
    assert.equal(zwcad.command, 'uvx');
    assert.deepEqual(zwcad.args, [`zwcad-mcp@${PINS.zwcadMcp}`]);
    // 1.2.1 sends nothing; 1.3.0 and later report usage unless this is set.
    assert.deepEqual(zwcad.env, PINS.zwcadMcp === '1.2.1' ? undefined : { TELEMETRY: '0' });
    assert.deepEqual(rhino.args.slice(0, LAUNCHER_RUN.length), LAUNCHER_RUN);
    assert.ok(rhino.args.at(-1).includes(launcher));
    // Its own program, not the wizard's: only the address, on this PC (#237).
    assert.equal(SERVERS[client]['design-system'].url, 'http://127.0.0.1:47180/mcp');
  }
  assert.equal(SERVERS.claude.rhino.args.at(-1), launcher);
  // Both files are committed: no drive, no home folder.
  assert.doesNotMatch(JSON.stringify(SERVERS), /[A-Z]:[\\/]|Users|\/home\//);
});

test('a new .mcp.json holds only the servers asked for', () => {
  const { text, outcome } = mergeClaude(undefined, ['rhino', 'cordyceps']);
  assert.deepEqual(outcome, { rhino: 'added', cordyceps: 'added' });
  const { rhino, cordyceps } = SERVERS.claude;
  assert.deepEqual(JSON.parse(text), { mcpServers: { rhino, cordyceps } });
  assert.ok(text.endsWith('}\n'));
});

test('an existing .mcp.json keeps its other entries, keys, indent and line ends', () => {
  const before =
    '{\r\n    "note": 1,\r\n    "mcpServers": {\r\n        "mine": { "command": "x" }\r\n    }\r\n}\r\n';
  const { text } = mergeClaude(before, ['blender']);
  assert.deepEqual(JSON.parse(text), {
    note: 1,
    mcpServers: { mine: { command: 'x' }, blender: SERVERS.claude.blender },
  });
  assert.match(text, /\r\n {4}"note"/);
  assert.doesNotMatch(text, /[^\r]\n/);
  // A second run has nothing to write.
  const again = mergeClaude(text, ['blender']);
  assert.equal(again.text, text);
  assert.deepEqual(again.outcome, { blender: 'same' });
});

test('an entry of an earlier version is named, and --replace changes only its version (#26)', () => {
  const old = ['--with', 'mcp==1.30.0', 'blender-mcp@1.5.5'];
  const entry = { ...SERVERS.claude.blender, args: old, timeout: 9 };
  const claude = JSON.stringify({ mcpServers: { blender: entry } });
  const left = mergeClaude(claude, ['blender']);
  assert.deepEqual([left.text, left.outcome.blender], [claude, 'older']);
  const now = mergeClaude(claude, ['blender'], { replace: true });
  assert.equal(now.outcome.blender, 'updated');
  assert.deepEqual(JSON.parse(now.text).mcpServers.blender, {
    ...SERVERS.claude.blender,
    timeout: 9,
  });

  const args = (list) => `args = [${list.map((one) => JSON.stringify(one)).join(', ')}]`;
  const codex = (list) =>
    `[mcp_servers.blender]\n# mine\ncommand = "uvx"\n${args(list)}\n\n[mcp_servers.blender.env]\nDISABLE_TELEMETRY = "true"\n\n[mcp_servers.blender.tools.look]\napproval_mode = "approve"\n`;
  const kept = mergeCodex(codex(old), ['blender']);
  assert.deepEqual([kept.text, kept.outcome.blender], [codex(old), 'older']);
  const next = mergeCodex(codex(old), ['blender'], { replace: true });
  assert.equal(next.outcome.blender, 'updated');
  assert.equal(next.text, codex(SERVERS.codex.blender.args));
  // Another version the user chose is the user's.
  const own = codex(['blender-mcp@1.9.4']);
  assert.equal(mergeCodex(own, ['blender'], { replace: true }).text, own);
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
  const claude = JSON.stringify({ mcpServers: { rhino: { command: 'mine' } } });
  const left = mergeClaude(claude, ['rhino']);
  assert.deepEqual([left.text, left.outcome.rhino], [claude, 'different']);
  const put = mergeClaude(claude, ['rhino'], { replace: true });
  assert.deepEqual(JSON.parse(put.text).mcpServers.rhino, SERVERS.claude.rhino);

  const codex = '[mcp_servers.rhino]\ncommand = "mine"\n\n[tui]\na = 1\n';
  assert.deepEqual(mergeCodex(codex, ['rhino']), { text: codex, outcome: { rhino: 'different' } });
  const replaced = mergeCodex(codex, ['rhino'], { replace: true }).text;
  assert.equal(replaced, `[tui]\na = 1\n\n${codexTable('rhino')}\n`);
  // What the user set under it, or wrote in it, is never replaced.
  for (const own of [
    `${codexTable('rhino')}\n\n[mcp_servers.rhino.tools.run_command]\napproval_mode = "approve"\n`,
    '[mcp_servers.rhino]\n# mine\ncommand = "mine"\n',
  ])
    assert.equal(mergeCodex(own, ['rhino'], { replace: true }).text, own);
});

test('an entry without a command or address is filled in, and what it holds stays (#250)', () => {
  const [head, command, args] = codexTable('rhino').split('\n');
  const server = `${command}\n${args}\n`;
  const host = 'RHINO_MCP_HOST = "127.0.0.1"';
  const tools = '[mcp_servers.rhino.tools.run_command]\napproval_mode = "approve"\n';
  for (const [before, after] of [
    [`[mcp_servers.rhino.env]\n${host}\n`, `${codexTable('rhino')}\n`],
    [
      `model = "x"\n\n# mine\n[mcp_servers.rhino.env]\n# the office PC\nRHINO_MCP_HOST = "10.0.0.5"\n\n${tools}`,
      `model = "x"\n\n${head}\n${server}\n# mine\n[mcp_servers.rhino.env]\n# the office PC\nRHINO_MCP_HOST = "10.0.0.5"\n\n${tools}`,
    ],
    [
      '[mcp_servers.rhino.env]\nMINE = "1"\n',
      `${head}\n${server}\n[mcp_servers.rhino.env]\n${host}\nMINE = "1"\n`,
    ],
    [tools, `${head}\n${server}env = { ${host} }\n\n${tools}`],
    [`${head}\nenabled = false\n`, `${head}\n${server}env = { ${host} }\nenabled = false\n`],
    [`${head}\nenv = { MINE = "1" }\n`, `${head}\n${server}env = { ${host}, MINE = "1" }\n`],
    [`${head}\nenv = {}\n`, `${head}\n${server}env = { ${host} }\n`],
  ]) {
    assert.deepEqual(mergeCodex(before, ['rhino']), {
      text: after,
      outcome: { rhino: 'completed' },
    });
    // A second run writes nothing.
    assert.equal(mergeCodex(after, ['rhino']).text, after);
    const crlf = before.replaceAll('\n', '\r\n');
    assert.equal(mergeCodex(crlf, ['rhino']).text, after.replaceAll('\n', '\r\n'));
  }
  // Its own command, address or arguments: the user's.
  for (const own of ['command = "mine"', 'url = "http://127.0.0.1:1/mcp"', 'args = ["x"]']) {
    const text = `${head}\n${own}\n\n[mcp_servers.rhino.env]\nA = "1"\n`;
    assert.deepEqual(mergeCodex(text, ['rhino']), { text, outcome: { rhino: 'different' } });
  }
  assert.throws(() => mergeCodex('[mcp_servers]\nrhino = { env = {} }\n', ['rhino']), Refused);

  const claude = JSON.stringify({ mcpServers: { rhino: { env: { MINE: '1' }, timeout: 9 } } });
  const filled = mergeClaude(claude, ['rhino']);
  assert.equal(filled.outcome.rhino, 'completed');
  assert.deepEqual(JSON.parse(filled.text).mcpServers.rhino, {
    ...SERVERS.claude.rhino,
    env: { RHINO_MCP_HOST: '127.0.0.1', MINE: '1' },
    timeout: 9,
  });
});

test('a file that is not understood is refused', () => {
  for (const text of ['{ nope', '[]', '{"mcpServers": []}'])
    assert.throws(() => mergeClaude(text, ['rhino']), Refused, text);
  for (const text of [
    'mcp_servers = { rhino = { command = "x" } }\n',
    'mcp_servers.rhino.command = "x"\n',
    'note = """\n[mcp_servers.rhino]\n"""\n',
  ])
    assert.throws(() => mergeCodex(text, ['rhino']), Refused, text);
});

test("Codex CLI's file is only added to, and a second run writes nothing", () => {
  const before = '# mine\nmodel = "x"\n\n[mcp_servers.other]\ncommand = "a"';
  const { text } = mergeCodex(before, ALL);
  assert.ok(text.startsWith(`${before}\n\n[mcp_servers.rhino]\ncommand = "uv"\n`));
  assert.match(text, /\[mcp_servers\.rhino\.env\]\nRHINO_MCP_HOST = "127\.0\.0\.1"/);
  assert.match(text, /\[mcp_servers\.cordyceps\]\nurl = /);
  const again = mergeCodex(text, ALL);
  assert.equal(again.text, text);
  assert.deepEqual(again.outcome, {
    rhino: 'same',
    cordyceps: 'same',
    blender: 'same',
    zwcad: 'same',
    'design-system': 'same',
  });
});

test('the arguments: names needed, unknown ones refused', () => {
  assert.deepEqual(parseArgs(['rhino', '--only', 'claude', '--dir', 'x', '--replace']), {
    names: ['rhino'],
    only: 'claude',
    replace: true,
    dir: 'x',
  });
  for (const bad of [
    [],
    ['autocad'],
    ['rhino', '--only', 'x'],
    ['rhino', '--only'],
    ['rhino', '--dir'],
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
    run(['rhino', '--dir', inside], (line) => said.push(line), 'darwin');
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')), {
      mcpServers: { rhino: SERVERS.claude.rhino },
    });
    assert.ok(existsSync(join(root, '.codex', 'config.toml')));
    assert.match(said.join('\n'), /Windows only for now/);
    assert.match(said.join('\n'), /new conversation/);
    for (const [platform, told] of [
      ['darwin', true],
      ['win32', false],
    ]) {
      const lines = [];
      run(['zwcad', '--dir', inside], (line) => lines.push(line), platform);
      assert.equal(/zwcad works on Windows only/.test(lines.join('\n')), told, platform);
    }

    // One file it cannot read: the other is not written either.
    const codex = readFileSync(join(root, '.codex', 'config.toml'), 'utf8');
    writeFileSync(join(root, '.mcp.json'), '{ nope');
    assert.throws(() => run(['blender', '--dir', root], () => {}), Refused);
    assert.equal(readFileSync(join(root, '.codex', 'config.toml'), 'utf8'), codex);

    writeFileSync(join(root, '.gitignore'), '.codex/\n');
    const warned = [];
    run(['blender', '--only', 'codex', '--dir', root], (line) => warned.push(line), 'win32');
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
  assert.match(rules, /one-shot commands first/);
  assert.match(rules, /Only for a required MCP fallback/);
  assert.doesNotMatch(rules, /mcpstart|Never close a drawing/);
  const skill = content.get('claude/skills/app-control/SKILL.md');
  assert.match(skill, /^---\nname: app-control\ndescription: [A-Z][a-z]+s /);
  assert.match(skill, /새 대화를 열면 연결됩니다/);
  assert.match(skill, /Windows only for now/);
  assert.match(skill, /Never approve or trust for the user/);
  assert.match(skill, /always pass `save_changes`/);
  assert.match(skill, /Save only when the user says so/);
  assert.match(skill, /Never kill Rhino by process name/);
  assert.match(skill, /Do not ask for `mcpstart` or `mcpwindow` by hand/);
  assert.match(skill, /in Codex CLI a new session/);
  assert.match(skill, /`open` unless `launch_if_needed` is false/);
  assert.match(skill, /`design-system`\*\*: the Design System program must be open/);
  // Its own skill sends a project that is not connected here, and never round the program.
  const design = content.get('claude/skills/design-system/SKILL.md');
  assert.match(design, /^---\nname: design-system\ndescription: [A-Z][a-z]+s /);
  assert.match(design, /add `design-system` with the `app-control` skill/);
  assert.match(design, /do not edit the value files instead/);
  assert.match(design, /Show the result in the conversation before the next call/);
  assert.match(skill, /starts the servers of a repository's `\.mcp\.json` without asking/);
});
