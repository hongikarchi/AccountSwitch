import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { executable } from '../src/core/cli.ts';
import { realCheckDeps } from '../src/core/setup/check-deps.ts';
import { catalogFor } from '../src/core/setup/manifest.ts';
import { runChecks } from '../src/core/setup/run-checks.ts';
import { dataFolder } from '../src/server/data-folder.ts';

// Whether the Rust engine and the Node engine find the same of the setup on this computer (#443,
// ADR-061):
//
//   node scripts/compare-checks.mjs [--engine <Rust engine>]
//
// Without the option: the engine in release/engine. It ends with 0 when every item is the same, 1 when
// one differs, and 2 when it could not compare. It prints the items, their states and the names of the
// fields that differ, never what is in them.
//
// Neither engine starts as an app, and nothing here is changed: each does one check, with a data folder
// of its own. Two commands of a check do more than look. Claude Code's list of plugins writes its
// settings, which only the running app may allow (SPEC 3.7): it gets a copy, with no login in it. And
// Blender would start, if only to say its version: that item is left out.

const WITHOUT = ['blender'];
const windows = process.platform === 'win32';
const { engine } = parseArgs({
  options: {
    engine: {
      type: 'string',
      default: fileURLToPath(
        new URL(`../release/engine/AccountSwitch-engine${windows ? '.exe' : ''}`, import.meta.url),
      ),
    },
  },
}).values;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'accountswitch-checks-')));
process.on('exit', () =>
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
);

function copy(from, to) {
  if (!existsSync(from)) return;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

/** A Claude Code that has only a copy of what its plugins are. */
function claudeWithACopy(claude) {
  const own = join(scratch, 'claude');
  for (const file of ['settings.json', 'plugins/installed_plugins.json'])
    copy(join(homedir(), '.claude', file), join(own, file));
  const program = join(scratch, windows ? 'claude.cmd' : 'claude-with-a-copy');
  const lines = windows
    ? ['@echo off', `set "CLAUDE_CONFIG_DIR=${own}"`, `"${claude}" %*`]
    : ['#!/bin/sh', `CLAUDE_CONFIG_DIR='${own}' exec '${claude}' "$@"`];
  writeFileSync(program, lines.join(windows ? '\r\n' : '\n') + '\n');
  chmodSync(program, 0o755);
  return program;
}

function rust() {
  // An older one does not know the option and has the Node engine check, which starts Blender. This
  // name is one of the facts that only an engine that checks by itself holds (setup-manifest/check.jsonc).
  if (!readFileSync(engine).includes('snapshotScript'))
    throw new Error('This engine does not check by itself: build the Rust one first');
  const { status, stdout } = spawnSync(engine, ['--setup-check', '--without', ...WITHOUT], {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    timeout: 6 * 60_000,
    windowsHide: true,
  });
  if (status !== 0) throw new Error('The Rust engine made no report');
  return JSON.parse(stdout).report;
}

const node = (dataDirectory) =>
  runChecks(
    realCheckDeps({ dataDirectory, exclusive: (task) => task() }),
    catalogFor(process.platform).items.filter(({ id }) => !WITHOUT.includes(id)),
  );

let differences = 0;
function compare(what, one, other, state) {
  const fields = Object.keys({ ...one, ...other });
  const differ = fields.filter((it) => JSON.stringify(one?.[it]) !== JSON.stringify(other?.[it]));
  if (differ.length) differences++;
  const states = [one, other].map((it) => String(it?.[state]).padEnd(17));
  const end = differ.length ? `different: ${differ.join(', ')}` : 'same';
  console.log(`${what.padEnd(18)} ${states.join(' ')} ${end}`);
}

try {
  const data = join(scratch, 'data');
  // What the user chose of the AI work settings.
  copy(join(dataFolder(), 'ai-settings.json'), join(data, 'ai-settings.json'));
  process.env.ACCOUNTSWITCH_DATA = data;
  const claude = executable('claude-cli');
  if (claude) process.env.ACCOUNTSWITCH_CLAUDE_PATH = claudeWithACopy(claude);

  const ours = rust();
  const theirs = await node(data);
  const about = ({ platform, supported, pathSource }) => ({ platform, supported, pathSource });
  compare('', about(ours), about(theirs), 'pathSource');
  for (let at = 0; at < Math.max(ours.results.length, theirs.results.length); at++) {
    const [one, other] = [ours.results[at], theirs.results[at]];
    compare((other ?? one).id, one, other, 'status');
  }
  process.exitCode = differences ? 1 : 0;
} catch (error) {
  console.error(error);
  process.exitCode = 2;
}
