// Adds the Rhino, Grasshopper, Blender and ZWCAD connections to one project: `.mcp.json` for Claude
// Code and `.codex/config.toml` for Codex CLI, at the project's root. Node only, no dependency.
//
//   node add.mjs <rhino|cordyceps|blender|zwcad>... [--only claude|codex] [--replace] [--dir <folder>]
//
// It only adds what is asked for and missing. Everything else in both files stays as it is.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const LAUNCHER = 'AccountSwitch/mcp/rhinomcp-launch.py';
const RUN = ['run', '--no-project', '--quiet'];
const RHINO_ENV = { RHINO_MCP_HOST: '127.0.0.1' };

// The versions and addresses are those of AccountSwitch's setup manifest; its test compares them.
const BLENDER = {
  command: 'uvx',
  args: ['--with', 'mcp==1.30.0', 'blender-mcp@1.5.5'],
  env: { DISABLE_TELEMETRY: 'true' },
};
const CORDYCEPS = { url: 'http://127.0.0.1:26929/mcp' };
// 1.3.0 and later report usage unless TELEMETRY=0; 1.2.1 sends nothing and does not read it.
const ZWCAD = { command: 'uvx', args: ['zwcad-mcp@1.2.1'] };

/** What each file gets. No personal path: both are committed and shared. */
export const SERVERS = {
  claude: {
    rhino: {
      type: 'stdio',
      command: 'uv',
      args: [...RUN, '${LOCALAPPDATA}/' + LAUNCHER],
      env: RHINO_ENV,
    },
    cordyceps: { type: 'http', ...CORDYCEPS },
    blender: { type: 'stdio', ...BLENDER },
    zwcad: { type: 'stdio', ...ZWCAD },
  },
  codex: {
    // Codex CLI does not fill in variables, so Python finds the launcher.
    rhino: {
      command: 'uv',
      args: [
        ...RUN,
        'python',
        '-c',
        `import os, runpy; runpy.run_path(os.path.expandvars('\${LOCALAPPDATA}/${LAUNCHER}'), run_name='__main__')`,
      ],
      env: RHINO_ENV,
    },
    cordyceps: CORDYCEPS,
    blender: BLENDER,
    zwcad: ZWCAD,
  },
};

export class Refused extends Error {}

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A file's line ends and BOM, put back on writing, so the change is only the lines added. */
function shape(text) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const crlf = text.includes('\r\n');
  return {
    plain: text.slice(bom.length).replaceAll('\r\n', '\n'),
    restore: (plain) => bom + (crlf ? plain.replaceAll('\n', '\r\n') : plain),
  };
}

/**
 * Each gives the file's new text and, by server name, `added`, `same`, `different` (left alone) or
 * `replaced`. `text` is undefined when there is no file yet.
 */
export function mergeClaude(text, names, { replace = false } = {}) {
  const { plain, restore } = shape(text ?? '');
  let config = {};
  if (plain.trim()) {
    try {
      config = JSON.parse(plain);
    } catch {
      throw new Refused('.mcp.json is not valid JSON; nothing was written');
    }
  }
  if (!isRecord(config) || (config.mcpServers !== undefined && !isRecord(config.mcpServers)))
    throw new Refused('.mcp.json does not have the expected shape; nothing was written');
  const servers = { ...config.mcpServers };
  const outcome = {};
  for (const name of names) {
    const wanted = SERVERS.claude[name];
    if (!Object.hasOwn(servers, name)) outcome[name] = 'added';
    else if (isDeepStrictEqual(servers[name], wanted)) outcome[name] = 'same';
    else outcome[name] = replace ? 'replaced' : 'different';
    if (['added', 'replaced'].includes(outcome[name])) servers[name] = wanted;
  }
  const changed = Object.values(outcome).some((what) => ['added', 'replaced'].includes(what));
  if (!changed) return { text, outcome };
  const indent = /\n([ \t]+)"/.exec(plain)?.[1] ?? 2;
  const next = JSON.stringify({ ...config, mcpServers: servers }, null, indent) + '\n';
  return { text: restore(next), outcome };
}

/** One server as TOML. Every string here is one JSON writes the way TOML reads it. */
export function codexTable(name) {
  const { env, ...server } = SERVERS.codex[name];
  const value = (entry) =>
    Array.isArray(entry)
      ? `[${entry.map((part) => JSON.stringify(part)).join(', ')}]`
      : JSON.stringify(entry);
  const lines = (object) =>
    Object.entries(object).map(([key, entry]) => `${key} = ${value(entry)}`);
  return [
    `[mcp_servers.${name}]`,
    ...lines(server),
    ...(env ? ['', `[mcp_servers.${name}.env]`, ...lines(env)] : []),
  ].join('\n');
}

const HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const tableName = (line) => HEADER.exec(line)?.[1].replace(/["'\s]/g, '');

export function mergeCodex(text, names, { replace = false } = {}) {
  const { plain, restore } = shape(text ?? '');
  // Servers written on one line, in place of tables, are more than adding tables can be safe with.
  if (
    /^\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*[.=]/m.test(plain) ||
    /"""|'''/.test(plain)
  )
    throw new Refused(
      '.codex/config.toml is written in a way this tool does not read; nothing was written',
    );
  let lines = plain.split('\n');
  const outcome = {};
  for (const name of names) {
    const key = `mcp_servers.${name}`;
    const mine = (line) => [key, `${key}.env`].includes(tableName(line));
    const other = lines.some((line) => tableName(line)?.startsWith(`${key}.`) && !mine(line));
    const kept = [];
    const found = [];
    let inside = false;
    for (const line of lines) {
      if (tableName(line) !== undefined) inside = mine(line);
      (inside ? found : kept).push(line);
    }
    const bare = (part) => part.filter((line) => line.trim()).map((line) => line.trim());
    if (!found.length && !other) outcome[name] = 'added';
    else if (!other && isDeepStrictEqual(bare(found), bare(codexTable(name).split('\n'))))
      outcome[name] = 'same';
    // Tables under it (tools the user allowed) or comments in it are the user's: never replaced.
    else if (replace && !other && !found.some((line) => line.trim().startsWith('#')))
      outcome[name] = 'replaced';
    else outcome[name] = 'different';
    if (!['added', 'replaced'].includes(outcome[name])) continue;
    const before = (outcome[name] === 'replaced' ? kept : lines).join('\n').trimEnd();
    lines = `${before ? before + '\n\n' : ''}${codexTable(name)}\n`.split('\n');
  }
  const changed = Object.values(outcome).some((what) => ['added', 'replaced'].includes(what));
  return { text: changed ? restore(lines.join('\n')) : text, outcome };
}

export function parseArgs(argv) {
  const options = { names: [], only: undefined, replace: false, dir: '.' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--replace') options.replace = true;
    else if (arg === '--only' || arg === '--dir') {
      if (argv[++index] === undefined) throw new Refused(`${arg} takes a value`);
      options[arg.slice(2)] = argv[index];
    } else if (Object.hasOwn(SERVERS.claude, arg)) options.names.push(arg);
    else throw new Refused(`Unknown argument: ${arg}`);
  }
  if (!options.names.length)
    throw new Refused(`Name at least one of: ${Object.keys(SERVERS.claude).join(', ')}`);
  if (options.only !== undefined && !['claude', 'codex'].includes(options.only))
    throw new Refused('--only takes claude or codex');
  return options;
}

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });

const SAID = {
  added: 'added',
  same: 'already there',
  replaced: 'replaced',
  different: 'LEFT ALONE: an entry of this name that differs is there (--replace writes over it)',
};

/** Both files are worked out before the first is written, so a refusal leaves both as they were. */
export function run(argv, log = console.log, platform = process.platform) {
  const { names, only, replace, dir } = parseArgs(argv);
  const start = resolve(dir);
  const top = git(start, 'rev-parse', '--show-toplevel');
  const root = top.status === 0 ? resolve(top.stdout.trim()) : start;
  const files = [
    { client: 'claude', path: '.mcp.json', merge: mergeClaude },
    { client: 'codex', path: '.codex/config.toml', merge: mergeCodex },
  ].filter(({ client }) => !only || only === client);
  const planned = files.map(({ path, merge }) => {
    const file = join(root, path);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    return { path, file, before: text, ...merge(text, names, { replace }) };
  });
  log(`Project: ${root}`);
  for (const { path, file, before, text, outcome } of planned) {
    if (text !== before) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    for (const [name, what] of Object.entries(outcome)) log(`${path}  ${name}: ${SAID[what]}`);
    if (top.status === 0 && git(root, 'check-ignore', '-q', path).status === 0)
      log(`${path} is ignored by git here: worktrees and other people will not get it.`);
  }
  for (const name of names.filter((name) => ['rhino', 'zwcad'].includes(name)))
    if (platform !== 'win32')
      log(`${name} works on Windows only for now; on this computer it will not connect.`);
  if (planned.some(({ text, before }) => text !== before))
    log('Commit the files, then open a new conversation in this project.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
