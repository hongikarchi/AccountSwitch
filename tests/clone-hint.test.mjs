import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

// The line after a clone in a workspace without a project (SPEC 3.11, ADR-050): the script as Claude
// Code runs it, in a pretended Paseo folder. A `.git` folder stands for a clone.

const SCRIPT = resolve('setup-content/claude/skills/paseo-workflow/scripts/clone-hint.mjs');
const base = mkdtempSync(join(tmpdir(), 'accountswitch-clone-hint-'));
after(() => rmSync(base, { recursive: true, force: true }));

const folder = (...parts) => {
  const path = join(base, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const paseo = folder('.paseo');
let count = 0;
const workspace = () => folder('.paseo', 'workspaces', `wks_${++count}`);

function run(input, env = { PASEO_HOME: paseo }) {
  const { PASEO_HOME: _, ...others } = process.env;
  const result = spawnSync(process.execPath, [SCRIPT], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...others, ...env },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  return result.stdout;
}
const input = (cwd, took = 60_000) => ({
  hook_event_name: 'PostToolUse',
  cwd,
  duration_ms: took,
  tool_input: { command: 'git clone https://example.invalid/garden.git' },
});

test('a repository that appeared in the workspace gives one line, and decides nothing', () => {
  const here = workspace();
  mkdirSync(join(here, 'garden', '.git'), { recursive: true });
  const { hookSpecificOutput: said, ...rest } = JSON.parse(run(input(here)));
  assert.deepEqual(rest, {});
  assert.deepEqual(Object.keys(said), ['hookEventName', 'additionalContext']);
  assert.equal(said.hookEventName, 'PostToolUse');
  assert.match(said.additionalContext, /its own Paseo project \(skill paseo-workflow\)/);
  assert.match(said.additionalContext, /fine for only looking/);
});

test('it is found in the workspace itself, beside the session’s folder and inside it', () => {
  const itself = workspace();
  mkdirSync(join(itself, '.git'));
  assert.ok(run(input(itself)));
  const beside = workspace();
  mkdirSync(join(beside, 'garden', '.git'), { recursive: true });
  mkdirSync(join(beside, 'notes'));
  assert.ok(run(input(join(beside, 'notes'))));
  const inside = workspace();
  mkdirSync(join(inside, 'a', 'b', 'garden', '.git'), { recursive: true });
  assert.ok(run(input(join(inside, 'a', 'b'))));
});

test('Paseo’s folder is the usual one without PASEO_HOME, and `~` in it is the home folder', () => {
  const here = workspace();
  mkdirSync(join(here, 'garden', '.git'), { recursive: true });
  const home = { HOME: base, USERPROFILE: base };
  assert.ok(run(input(here), home));
  assert.ok(run(input(here), { ...home, PASEO_HOME: '~/.paseo' }));
  assert.equal(run(input(here), { ...home, PASEO_HOME: '~/other' }), '');
});

test('silent when nothing was cloned here, or it was there before', () => {
  const here = workspace();
  mkdirSync(join(here, 'notes'));
  assert.equal(run(input(here)), '');
  mkdirSync(join(here, 'garden', '.git'), { recursive: true });
  // A command that began after the repository was made: its time counts back from the hook's start.
  assert.equal(run(input(here, -60_000)), '');
  // Claude Code starts the hook for other commands too.
  const other = { command: 'git init garden && echo $(date)' };
  assert.equal(run({ ...input(here), tool_input: other }), '');
});

test('silent for a clone anywhere else', () => {
  for (const place of [['projects'], ['.paseo', 'worktrees', 'x'], ['.paseo', 'workspaces']]) {
    const elsewhere = folder(...place);
    mkdirSync(join(elsewhere, 'garden', '.git'), { recursive: true });
    assert.equal(run(input(elsewhere)), '', place.join('/'));
  }
});

test('silent, and no failure, when the input is not as expected', () => {
  const here = workspace();
  mkdirSync(join(here, 'garden', '.git'), { recursive: true });
  const { duration_ms: _, ...untimed } = input(here);
  const { tool_input: __, ...unknown } = input(here);
  const noFolder = { ...input(here), cwd: 5 };
  for (const broken of ['', '{ "cwd": ', '[]', 'null', {}, noFolder, untimed, unknown])
    assert.equal(run(broken), '', JSON.stringify(broken));
  assert.equal(run(input(join(here, 'gone'))), '');
  assert.equal(run(input(here), { PASEO_HOME: join(base, 'gone') }), '');
});
