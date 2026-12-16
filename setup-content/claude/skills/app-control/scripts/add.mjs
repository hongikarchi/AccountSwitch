// Adds named servers to one project's Claude Code and Codex CLI settings.
// node add.mjs <design-system|knowthings> ... [--only claude|codex] [--replace] [--dir <folder>]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const DESIGN_SYSTEM = { url: 'http://127.0.0.1:47180/mcp' };
const KNOWTHINGS = { url: 'http://127.0.0.1:47190/mcp' };

/** What each file gets. No personal path: both are committed and shared. */
export const SERVERS = {
  claude: {
    'design-system': { type: 'http', ...DESIGN_SYSTEM },
    knowthings: { type: 'http', ...KNOWTHINGS },
  },
  codex: { 'design-system': DESIGN_SYSTEM, knowthings: KNOWTHINGS },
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

const WRITTEN = ['added', 'completed', 'replaced'];
/** With one of these an entry is the user's own server. */
const OWN = ['command', 'url', 'args'];

/** An entry of `.mcp.json` without a command or address, filled in; undefined: it is the user's. */
function completeClaude(entry, wanted) {
  if (!isRecord(entry) || OWN.some((key) => Object.hasOwn(entry, key))) return undefined;
  if (entry.type !== undefined && entry.type !== wanted.type) return undefined;
  if (entry.env !== undefined) return undefined;
  return { ...entry, ...wanted };
}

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
    const entry = servers[name];
    const filled = completeClaude(entry, wanted);
    if (!Object.hasOwn(servers, name)) outcome[name] = 'added';
    else if (isDeepStrictEqual(servers[name], wanted)) outcome[name] = 'same';
    else if (filled) outcome[name] = 'completed';
    else outcome[name] = replace ? 'replaced' : 'different';
    if (WRITTEN.includes(outcome[name])) servers[name] = filled ?? wanted;
  }
  const changed = Object.values(outcome).some((what) => WRITTEN.includes(what));
  if (!changed) return { text, outcome };
  const indent = /\n([ \t]+)"/.exec(plain)?.[1] ?? 2;
  const next = JSON.stringify({ ...config, mcpServers: servers }, null, indent) + '\n';
  return { text: restore(next), outcome };
}

/** One server as TOML. */
export function codexTable(name) {
  return `[mcp_servers.${name}]\nurl = ${JSON.stringify(SERVERS.codex[name].url)}`;
}

const HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/;
const tableName = (line) => HEADER.exec(line)?.[1].replace(/["'\s]/g, '');

/** The first part of a `key = value` line's key. */
const keyOf = (line) => /^\s*(["']?)([\w-]+)\1\s*[.=]/.exec(line)?.[2];

/** For each line, the table it is in (a header is in its own). */
function tablesOf(lines) {
  let table;
  return lines.map((line) => (table = tableName(line) ?? table));
}

/** Fill a missing URL without replacing existing settings or tool permissions. */
function completeCodex(lines, name) {
  const key = `mcp_servers.${name}`;
  const tables = tablesOf(lines);
  if (lines.some((line) => tableName(line) === key && /^\s*\[\[/.test(line))) return undefined;
  if (lines.some((line, at) => tables[at] === key && [...OWN, 'env'].includes(keyOf(line))))
    return undefined;
  if (lines.some((line) => tableName(line) === `${key}.env`)) return undefined;

  const next = [...lines];
  const add = codexTable(name).split('\n').slice(1);
  const header = lines.findIndex((line) => tableName(line) === key);
  if (header >= 0) next[header] = [next[header], ...add].join('\n');
  else {
    // Only tables under it are there: its own goes before them and the comment above them.
    let first = lines.findIndex((line) => tableName(line)?.startsWith(`${key}.`));
    while (first > 0 && lines[first - 1].trim().startsWith('#')) first--;
    next.splice(first, 0, `[${key}]`, ...add, '');
  }
  return next.join('\n').split('\n');
}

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
  const tables = tablesOf(lines);
  if (lines.some((line, at) => tables[at] === 'mcp_servers' && names.includes(keyOf(line))))
    throw new Refused(
      '.codex/config.toml writes this server on one line, which this tool does not read; nothing was written',
    );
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
    const filled = found.length || other ? completeCodex(lines, name) : undefined;
    const bare = (part) => part.filter((line) => line.trim()).map((line) => line.trim());
    if (!found.length && !other) outcome[name] = 'added';
    else if (!other && isDeepStrictEqual(bare(found), bare(codexTable(name).split('\n'))))
      outcome[name] = 'same';
    else if (filled) outcome[name] = 'completed';
    // Tables under it (tools the user allowed) or comments in it are the user's: never replaced.
    else if (replace && !other && !found.some((line) => line.trim().startsWith('#')))
      outcome[name] = 'replaced';
    else outcome[name] = 'different';
    if (outcome[name] === 'completed') lines = filled;
    if (!['added', 'replaced'].includes(outcome[name])) continue;
    const before = (outcome[name] === 'replaced' ? kept : lines).join('\n').trimEnd();
    lines = `${before ? before + '\n\n' : ''}${codexTable(name)}\n`.split('\n');
  }
  const changed = Object.values(outcome).some((what) => WRITTEN.includes(what));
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
  completed: 'completed: the entry had no command or address; ours was filled in, the rest is kept',
  replaced: 'replaced',
  different: 'LEFT ALONE: an entry of this name that differs is there (--replace writes over it)',
};

/** Both files are worked out before the first is written, so a refusal leaves both as they were. */
export function run(argv, log = console.log) {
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
