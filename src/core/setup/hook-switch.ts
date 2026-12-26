import { join } from 'node:path';
import { DomainError } from '../errors.ts';
import { placesOf } from './ai-settings.ts';
import { parsePrefs, PREFS_FILE, prefsText } from './ai-settings-prefs.ts';
import { backupFolderOf, removeOldBackups } from './install-ai-settings.ts';
import type { InstallFiles } from './install-deps.ts';
import { isObject } from './json.ts';
import { hasHooks, takesHooks, withHooks, withoutHooks, type OwnHooks } from './own-hooks.ts';

// SPEC 3.11, ADR-045, ADR-048: the switches under AI 작업 설정. On adds our hook handlers to Claude
// Code's settings.json, off takes exactly those out again. What they run is a skill's script;
// nothing here sends anything.

/** `Interrupt` came with it; an older one opens a dialog at its start about a name it does not know. */
export const NEWS_CLAUDE = '2.1.335';

/** The settings of a file; no file is no settings. Throws when it has a form we do not know. */
function settingsOf(bytes: Buffer | undefined, ours: OwnHooks) {
  let settings: unknown;
  try {
    settings = bytes ? JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) : {};
  } catch {
    // Not JSON: below.
  }
  if (!isObject(settings) || !takesHooks(settings, ours))
    throw new DomainError('HOOKS_SETTINGS_UNREADABLE');
  return settings;
}

interface HookDeps {
  files: Pick<InstallFiles, 'read' | 'write' | 'remove'>;
  listFolders: (path: string) => string[];
  platform: string;
  home: string;
  /** AccountSwitch's data folder, which holds `ai-settings.json`. */
  directory: string;
  now: () => Date;
}

const placesFor = ({ platform, home }: HookDeps, ours: OwnHooks) => {
  const places = placesOf(platform, home);
  return { places, script: places.join(places.skills, ...ours.script) };
};

function readSettings({ files }: HookDeps, path: string) {
  try {
    return files.read(path);
  } catch {
    throw new DomainError('HOOKS_SETTINGS_UNREADABLE');
  }
}

/** On when a handler of ours is in the file, whoever changed it last. */
export function hooksOn(deps: HookDeps, ours: OwnHooks) {
  const { places, script } = placesFor(deps, ours);
  try {
    return hasHooks(settingsOf(readSettings(deps, places.settings), ours), script);
  } catch {
    return false;
  }
}

/** The user's press of the switch. */
export function setHooks(deps: HookDeps, ours: OwnHooks, on: boolean) {
  const { files } = deps;
  const { places, script } = placesFor(deps, ours);
  if (on && !files.read(script)) throw new DomainError('HOOKS_NOT_INSTALLED');
  const prefsPath = join(deps.directory, PREFS_FILE);
  const prefs = parsePrefs(files.read(prefsPath));
  const folder = backupFolderOf(places, deps.home, deps.now(), ours.name);
  // A running Claude Code may write the file too, so it is read again just before the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const bytes = readSettings(deps, places.settings);
    const current = settingsOf(bytes, ours);
    const without = withoutHooks(current, script, ours.made(prefs));
    const next = on ? withHooks(without, script, ours) : { settings: without, made: [] };
    if (next.settings !== current) {
      if (bytes) files.write(places.join(folder, 'claude', 'settings.json'), bytes);
      const indent = /^([ \t]+)"/m.exec(bytes?.toString('utf8') ?? '')?.[1] ?? '  ';
      const again = readSettings(deps, places.settings);
      if (bytes ? !again?.equals(bytes) : again) continue;
      files.write(places.settings, JSON.stringify(next.settings, null, indent) + '\n');
    }
    const kept = prefsText({ ...prefs, ...ours.prefs(on, next.made) });
    if (kept !== prefsText(prefs)) files.write(prefsPath, kept);
    const disk = { listFolders: deps.listFolders, remove: files.remove };
    removeOldBackups(disk, places, deps.home, folder, ours.name);
    return;
  }
  throw new DomainError('HOOKS_SETTINGS_BUSY');
}
