import { join } from 'node:path';
import { DomainError } from '../errors.ts';
import { isObject, parsePrefs, placesOf, PREFS_FILE, prefsText } from './ai-settings.ts';
import { backupFolderOf } from './install-ai-settings.ts';
import type { InstallFiles } from './install-deps.ts';

// SPEC 3.11, ADR-045: the switch for waiting questions. On adds our hook handlers to Claude Code's
// settings.json, off takes exactly those out again. What they run is the project-manager skill's
// `news.mjs`; nothing here sends anything.

/** `Interrupt` came with it; an older one opens a dialog at its start about a name it does not know. */
export const NEWS_CLAUDE = '2.1.335';

/** SPEC 3.11 says what each event tells. Those without `async` are ones Claude Code waits for. */
const EVENTS = [
  { event: 'PreToolUse', group: { matcher: 'AskUserQuestion' }, handler: { async: true } },
  { event: 'PostToolUse', group: { matcher: 'AskUserQuestion' }, handler: { async: true } },
  { event: 'Stop', group: {}, handler: { async: true } },
  { event: 'Interrupt', group: {}, handler: { timeout: 5 } },
  { event: 'SessionEnd', group: {}, handler: { timeout: 5 } },
];

type Settings = Record<string, unknown>;

const samePath = (a: unknown, b: string) =>
  typeof a === 'string' &&
  a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase();
/** A handler of ours is one with our script among its arguments. */
const isOurs = (handler: unknown, script: string) =>
  isObject(handler) &&
  Array.isArray(handler.args) &&
  handler.args.some((arg) => samePath(arg, script));

export const hasNews = (settings: Settings, script: string) =>
  isObject(settings.hooks) &&
  Object.values(settings.hooks).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some(
        (group) =>
          isObject(group) &&
          Array.isArray(group.hooks) &&
          group.hooks.some((handler) => isOurs(handler, script)),
      ),
  );

/** Our handlers added after whatever is there, and the names of the lists this had to make. */
export function withNews(settings: Settings, script: string) {
  const made = Object.hasOwn(settings, 'hooks') ? [] : ['hooks'];
  const hooks: Record<string, unknown> = { ...(settings.hooks as Settings | undefined) };
  for (const { event, group, handler } of EVENTS) {
    if (!Object.hasOwn(hooks, event)) made.push(event);
    hooks[event] = [
      ...((hooks[event] as unknown[] | undefined) ?? []),
      { ...group, hooks: [{ type: 'command', command: 'node', args: [script], ...handler }] },
    ];
  }
  return { settings: { ...settings, hooks }, made };
}

/** Without our handlers, and without the lists named in `made` once they are empty. */
export function withoutNews(settings: Settings, script: string, made: string[]): Settings {
  if (!hasNews(settings, script)) return settings;
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(settings.hooks as Settings)) {
    const left = !Array.isArray(groups)
      ? groups
      : groups.flatMap((group) => {
          if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
          const others = group.hooks.filter((handler) => !isOurs(handler, script));
          if (others.length === group.hooks.length) return [group];
          return others.length ? [{ ...group, hooks: others }] : [];
        });
    if (Array.isArray(left) && !left.length && made.includes(event)) continue;
    hooks[event] = left;
  }
  if (Object.keys(hooks).length || !made.includes('hooks')) return { ...settings, hooks };
  const { hooks: _, ...rest } = settings;
  return rest;
}

/** The settings of a file; no file is no settings. Throws when it has a form we do not know. */
function settingsOf(bytes: Buffer | undefined): Settings {
  let settings: unknown;
  try {
    settings = bytes ? JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) : {};
  } catch {
    // Not JSON: below.
  }
  const hooks = isObject(settings) ? (settings.hooks ?? {}) : undefined;
  if (
    !isObject(settings) ||
    !isObject(hooks) ||
    EVENTS.some(({ event }) => !Array.isArray(hooks[event] ?? []))
  )
    throw new DomainError('QUESTION_NEWS_SETTINGS_UNREADABLE');
  return settings;
}

interface NewsDeps {
  files: Pick<InstallFiles, 'read' | 'write'>;
  platform: string;
  home: string;
  /** AccountSwitch's data folder, which holds `ai-settings.json`. */
  directory: string;
  now: () => Date;
}

const placesFor = ({ platform, home }: NewsDeps) => {
  const places = placesOf(platform, home);
  const script = places.join(places.skills, 'project-manager', 'scripts', 'news.mjs');
  return { places, script };
};

function readSettings({ files }: NewsDeps, path: string) {
  try {
    return files.read(path);
  } catch {
    throw new DomainError('QUESTION_NEWS_SETTINGS_UNREADABLE');
  }
}

/** On when a handler of ours is in the file, whoever changed it last. */
export function questionNewsOn(deps: NewsDeps) {
  const { places, script } = placesFor(deps);
  try {
    return hasNews(settingsOf(readSettings(deps, places.settings)), script);
  } catch {
    return false;
  }
}

/** The user's press of the switch. */
export function setQuestionNews(deps: NewsDeps, on: boolean) {
  const { files } = deps;
  const { places, script } = placesFor(deps);
  if (on && !files.read(script)) throw new DomainError('QUESTION_NEWS_NOT_INSTALLED');
  const prefsPath = join(deps.directory, PREFS_FILE);
  const prefs = parsePrefs(files.read(prefsPath));
  // A running Claude Code may write the file too, so it is read again just before the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const bytes = readSettings(deps, places.settings);
    const current = settingsOf(bytes);
    const without = withoutNews(current, script, prefs.newsMade ?? []);
    const next = on ? withNews(without, script) : { settings: without, made: undefined };
    if (next.settings === current) return;
    if (bytes) {
      const folder = backupFolderOf(places, deps.home, deps.now(), 'question-news');
      files.write(places.join(folder, 'claude', 'settings.json'), bytes);
    }
    const indent = /^([ \t]+)"/m.exec(bytes?.toString('utf8') ?? '')?.[1] ?? '  ';
    const again = readSettings(deps, places.settings);
    if (bytes ? !again?.equals(bytes) : again) continue;
    files.write(places.settings, JSON.stringify(next.settings, null, indent) + '\n');
    files.write(prefsPath, prefsText({ ...prefs, newsMade: next.made }));
    return;
  }
  throw new DomainError('QUESTION_NEWS_SETTINGS_BUSY');
}
