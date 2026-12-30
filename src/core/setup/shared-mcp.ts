// Cleanup for versions before 0.3.28, shipped in v0.3.28 on 2026-12-14; remove after 2027-06-14 (PLAN 4).
import { win32 } from 'node:path';
import { isObject } from './json.ts';
import { RHINOMCP_LAUNCHER } from './manifest.ts';
const LAUNCHER_RUN = ['run', '--no-project', '--quiet'];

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
export const PROGRAMS: Record<string, string> = {
  rhino: 'Rhino',
  cordyceps: 'Grasshopper',
  blender: 'Blender',
};

export const CORDYCEPS_URL = 'http://127.0.0.1:26929/mcp';

/** The same as the user says them to Claude ("라이노 이전 MCP 연결을 지워 주세요"). */
export const SPOKEN: Record<string, string> = {
  rhino: '라이노',
  cordyceps: '그래스호퍼',
  blender: '블렌더',
};

const RHINO_ENV = { RHINO_MCP_HOST: '127.0.0.1' };
const BLENDER_ENV = { DISABLE_TELEMETRY: 'true' };
/** The only one ever registered for every project; 2.x goes into projects alone (ADR-033). */
const BLENDER_PACKAGE = 'blender-mcp@1.5.5';

/** Every form a released version wrote. The launcher's path may hold %NAME% variables. */
export const WRITTEN: Record<string, Server[]> = {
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
      args: ['--with', 'mcp==1.30.0', BLENDER_PACKAGE],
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

const isText = (value: unknown) => typeof value === 'string';

/** An entry of `mcpServers` when it holds only what the forms hold, in the types they have. */
function claudeServer(value: unknown): Server | undefined {
  if (!isObject(value)) return undefined;
  const { type, command, args, env, url, ...more } = value;
  if (Object.keys(more).length) return undefined;
  if (type !== undefined && type !== (url === undefined ? 'stdio' : 'http')) return undefined;
  if (args !== undefined && !(Array.isArray(args) && args.every(isText))) return undefined;
  if (env !== undefined && !(isObject(env) && Object.values(env).every(isText))) return undefined;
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
  if (!isObject(parsed)) return null;
  const servers = isObject(parsed.mcpServers) ? parsed.mcpServers : {};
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
function sharedCodexServers(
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

const QUOTED = String.raw`"(?:[^"\\]|\\.)*"|'[^']*'`;
const KEY = String.raw`(?:${QUOTED}|[^"'=\[\]{}#])+`;
const HEADER_LINE = new RegExp(String.raw`^\s*\[\[?(${KEY})\]`);
const VALUE_LINE = new RegExp(`^(${KEY})=(.*)$`);
const KEY_PART = new RegExp(String.raw`${QUOTED}|[^\s."']+`, 'g');

/** Each header and `key = value` line of a TOML text, with its whole path of keys. */
function tomlPaths(config: Buffer) {
  const parts = (key: string) =>
    (key.match(KEY_PART) ?? []).map((part) =>
      /^["']/.test(part) ? (tomlText(part) ?? part) : part,
    );
  const found: { path: string[]; value: string }[] = [];
  let table: string[] = [];
  for (const line of config
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)) {
    const header = HEADER_LINE.exec(line);
    if (header) found.push({ path: (table = parts(header[1])), value: '' });
    else {
      const [, key, value] = VALUE_LINE.exec(line) ?? [];
      if (key) found.push({ path: [...table, ...parts(key)], value });
    }
  }
  return found;
}

/** Which of our names a Codex CLI file speaks of, and which of those have a command or address. */
function codexNames(config: Buffer) {
  const named = new Set<string>();
  const whole = new Set<string>();
  for (const { path, value } of tomlPaths(config)) {
    const [top, name, key] = path;
    if (top !== 'mcp_servers' || !Object.hasOwn(WRITTEN, name ?? '')) continue;
    named.add(name);
    if (key === 'command' || key === 'url' || (!key && /\b(command|url)\s*=/.test(value)))
      whole.add(name);
  }
  return { named, whole };
}

/** The folders of the `[projects]` tables. Codex CLI does not read an untrusted one's file. */
function codexProjects(config: Buffer) {
  const folders = new Map<string, string>();
  const untrusted = new Set<string>();
  for (const { path, value } of tomlPaths(config)) {
    const [top, folder] = path;
    if (top !== 'projects' || !folder || !win32.isAbsolute(folder)) continue;
    const key = normal(folder);
    if (!folders.has(key)) folders.set(key, folder);
    if (/["']untrusted["']/.test(value)) untrusted.add(key);
  }
  return [...folders].filter(([key]) => !untrusted.has(key)).map(([, folder]) => folder);
}

type ReadLater = (path: string) => Promise<Buffer | undefined>;

/** Drives whose last read never answered: not asked again until it does, so reads do not pile up. */
const silent = new Set<string>();

/**
 * Reads the files one at a time per drive, all drives at once, so a network drive that does not
 * answer holds up only itself; after `waitMs` what was read by then is the answer.
 */
async function readWithin(files: string[], read: ReadLater, waitMs: number) {
  const drives = new Map<string, string[]>();
  for (const file of files) {
    const drive = normal(win32.parse(file).root);
    if (!silent.has(drive)) drives.set(drive, [...(drives.get(drive) ?? []), file]);
  }
  const found = new Map<string, Buffer>();
  const open = new Set(drives.keys());
  let over = false;
  const all = Promise.all(
    [...drives].map(async ([drive, own]) => {
      for (const file of own) {
        if (over) break;
        const config = await read(file).catch(() => undefined);
        if (config && !over) found.set(file, config);
      }
      open.delete(drive);
      silent.delete(drive);
    }),
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([all, new Promise((resolve) => (timer = setTimeout(resolve, waitMs)))]);
  clearTimeout(timer);
  over = true;
  for (const drive of open) silent.add(drive);
  return found;
}

/** A project whose own file names these servers without a command or address. */
export interface LeaningProject {
  folder: string;
  names: string[];
}

/**
 * What 정리 may take out of `~/.codex/config.toml` (`file`), and the projects that lean on an entry
 * there: without it Codex CLI refuses to start in them (SPEC 3.3), so that entry stays. They are
 * listed too when the entry is already gone, but not when it is the user's own.
 */
export async function codexCleanUp(
  config: Buffer,
  file: string,
  path: (template: string) => string,
  read: ReadLater,
  waitMs: number,
) {
  const ours = sharedCodexServers(config, path);
  const { whole } = codexNames(config);
  const fileOf = (folder: string) => win32.join(folder, '.codex', 'config.toml');
  // The home folder can be a project too; its file is the user's configuration itself.
  const folders = codexProjects(config).filter((one) => normal(fileOf(one)) !== normal(file));
  const configs = await readWithin(folders.map(fileOf), read, waitMs);
  const projects: LeaningProject[] = [];
  for (const folder of folders) {
    const own = configs.get(fileOf(folder));
    if (!own) continue;
    const project = codexNames(own);
    const names = [...project.named].filter(
      (name) => !project.whole.has(name) && (name in ours || !whole.has(name)),
    );
    if (names.length) projects.push({ folder, names });
  }
  const kept = projects.flatMap(({ names }) => names);
  const remove = Object.fromEntries(Object.entries(ours).filter(([name]) => !kept.includes(name)));
  return { remove, projects };
}

const inOrder = (words: Record<string, string>, names: string[]) =>
  Object.keys(words)
    .filter((name) => names.includes(name))
    .map((name) => words[name])
    .join('·');

/** "Rhino·Grasshopper·Blender", in that order, for the names found in either file. */
export const programNames = (names: string[]) => inOrder(PROGRAMS, names);

const SHOWN = 5;

/** Codex CLI may not open in these, so the words go to Claude Code, or to another folder. */
export function leaningMessage(projects: LeaningProject[], hasClaude: boolean) {
  const folders = projects.map(({ folder }) => folder);
  const rest = folders.length - SHOWN;
  const list = folders.slice(0, SHOWN).join(', ') + (rest > 0 ? ` 외 ${rest}곳` : '');
  const programs = inOrder(
    SPOKEN,
    projects.flatMap(({ names }) => names),
  );
  const what = hasClaude
    ? `그 프로젝트의 Claude Code에서 "${programs} 이전 MCP 연결을 지워 주세요"라고 하세요.`
    : `다른 폴더의 Codex에서 폴더 이름과 함께 "${programs} 이전 MCP 연결을 지워 주세요"라고 하세요.`;
  return `공통 연결이 없으면 Codex CLI가 열리지 않는 프로젝트가 있습니다: ${list}. ${what}`;
}
