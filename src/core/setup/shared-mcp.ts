import { PINS, RHINOMCP_LAUNCHER } from './manifest.ts';
import { LAUNCHER_RUN } from './rhinomcp-launcher.ts';

// SPEC 3.3, ADR-033: the connections earlier versions registered for every project, at user scope in
// `~/.claude.json` and in `~/.codex/config.toml`. They are recognised by their whole content, `env`
// included: an entry with anything more, less or different is the user's and is never touched.

interface Server {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
}

/** The programs by the names of their connections, as the user knows them. */
const PROGRAMS: Record<string, string> = {
  rhino: 'Rhino',
  cordyceps: 'Grasshopper',
  blender: 'Blender',
};

export const CORDYCEPS_URL = 'http://127.0.0.1:26929/mcp';

const RHINO_ENV = { RHINO_MCP_HOST: '127.0.0.1' };
const BLENDER_ENV = { DISABLE_TELEMETRY: 'true' };
const BLENDER_PACKAGE = `blender-mcp@${PINS.blenderMcp}`;

/** Every form a released version wrote. The launcher's path may hold %NAME% variables. */
const WRITTEN: Record<string, Server[]> = {
  rhino: [
    { command: 'uv', args: [...LAUNCHER_RUN, RHINOMCP_LAUNCHER], env: RHINO_ENV },
    // 0.3.5
    { command: 'uvx', args: ['rhinomcp'], env: RHINO_ENV },
    // 0.3.0 to 0.3.3
    { command: 'uvx', args: ['rhinomcp@0.4.1.1'], env: RHINO_ENV },
  ],
  cordyceps: [{ url: CORDYCEPS_URL }],
  blender: [
    {
      command: 'uvx',
      args: ['--with', `mcp==${PINS.blenderMcpSdk}`, BLENDER_PACKAGE],
      env: BLENDER_ENV,
    },
    // Before the SDK was pinned.
    { command: 'uvx', args: [BLENDER_PACKAGE], env: BLENDER_ENV },
  ],
};

/** One spelling for a path: Windows ignores its case and which way the slashes lean. */
const normal = (text: string) => text.replaceAll('/', '\\').toLowerCase();

const sameEnv = (a: Record<string, string> = {}, b: Record<string, string> = {}) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => b[key] === value);

function isWritten(name: string, server: Server, path: (template: string) => string) {
  return WRITTEN[name].some(
    (form) =>
      server.command === form.command &&
      server.url === form.url &&
      sameEnv(server.env, form.env) &&
      (server.args ?? []).length === (form.args ?? []).length &&
      (form.args ?? []).every((arg, index) => {
        const found = server.args?.[index] as string;
        return arg.includes('%') ? normal(found) === normal(path(arg)) : found === arg;
      }),
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isText = (value: unknown) => typeof value === 'string';

/** An entry of `mcpServers` when it holds only what the forms hold, in the types they have. */
function claudeServer(value: unknown): Server | undefined {
  if (!isRecord(value)) return undefined;
  const { type, command, args, env, url, ...more } = value;
  if (Object.keys(more).length) return undefined;
  if (type !== undefined && type !== (url === undefined ? 'stdio' : 'http')) return undefined;
  if (args !== undefined && !(Array.isArray(args) && args.every(isText))) return undefined;
  if (env !== undefined && !(isRecord(env) && Object.values(env).every(isText))) return undefined;
  return { command, args, env, url } as Server;
}

/**
 * The entries of `~/.claude.json` that an earlier version wrote, whole, by name. Null: the file
 * cannot be understood. Only such entries leave this function, so nothing of the user's does.
 */
export function sharedClaudeServers(
  config: Buffer,
  path: (template: string) => string,
): Record<string, Server> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(config.toString('utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
  return Object.fromEntries(
    Object.keys(WRITTEN).flatMap((name) => {
      const entry = Object.hasOwn(servers, name) ? claudeServer(servers[name]) : undefined;
      return entry && isWritten(name, entry, path) ? [[name, servers[name] as Server]] : [];
    }),
  );
}

/** A TOML string as Codex writes one: `"…"` with JSON's escapes, or `'…'` as it stands. */
function tomlText(value: string) {
  if (/^'[^']*'$/.test(value)) return value.slice(1, -1);
  if (!/^"(?:[^"\\]|\\.)*"$/.test(value)) return undefined;
  try {
    return JSON.parse(value) as string;
  } catch {
    return undefined;
  }
}

function tomlList(value: string) {
  const inner = /^\[(.*)\]$/.exec(value)?.[1];
  if (inner === undefined) return undefined;
  const parts = inner.match(/"(?:[^"\\]|\\.)*"|'[^']*'/g) ?? [];
  if (inner.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '').replace(/[\s,]/g, '')) return undefined;
  const texts = parts.map(tomlText);
  return texts.every((text) => text !== undefined) ? (texts as string[]) : undefined;
}

/**
 * The tables of `~/.codex/config.toml` that an earlier version wrote (through `codex mcp add`), as
 * text by name. Not a whole TOML reader: a line it does not expect makes the entry the user's.
 */
export function sharedCodexServers(
  config: Buffer,
  path: (template: string) => string,
): Record<string, string> {
  const lines = config.toString('utf8').replace(/^﻿/, '').split(/\r?\n/);
  const found: Record<string, string> = {};
  for (const name of Object.keys(WRITTEN)) {
    const server: Server = {};
    const text: string[] = [];
    let table: 'server' | 'env' | undefined;
    let ours = true;
    for (const line of lines) {
      const header = /^\s*\[([^[\]]+)\]\s*$/.exec(line)?.[1].replace(/["'\s]/g, '');
      if (header === `mcp_servers.${name}`) table = 'server';
      else if (header === `mcp_servers.${name}.env`) table = 'env';
      // A table under it, such as the tools the user allowed, is something the user set.
      else if (header?.startsWith(`mcp_servers.${name}.`)) ours = false;
      else if (/^\s*\[/.test(line)) table = undefined;
      if (!table || !line.trim() || line.trim().startsWith('#')) continue;
      text.push(line.trim());
      if (header) continue;
      const [, key, value] = /^\s*([\w-]+)\s*=\s*(.+?)\s*$/.exec(line) ?? [];
      const read = value && (key === 'args' ? tomlList(value) : tomlText(value));
      if (read === undefined || read === '') ours = false;
      else if (table === 'env') (server.env ??= {})[key] = read as string;
      else if (key === 'command' || key === 'url') server[key] = read as string;
      else if (key === 'args') server.args = read as string[];
      else ours = false;
    }
    if (text.length && ours && isWritten(name, server, path)) found[name] = text.join('\n') + '\n';
  }
  return found;
}

/** "Rhino·Grasshopper·Blender", in that order, for the names found in either file. */
export function programNames(names: string[]) {
  return Object.keys(PROGRAMS)
    .filter((name) => names.includes(name))
    .map((name) => PROGRAMS[name])
    .join('·');
}
