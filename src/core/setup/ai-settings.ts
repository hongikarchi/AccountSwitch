import { posix, win32 } from 'node:path';
import type { AiContent } from './ai-content.ts';
import { sha256Hex } from './install-download.ts';
import { isObject } from './json.ts';
import { hasHooks, LOW_USAGE_NOTICE, takesHooks, withHooks } from './own-hooks.ts';
import { RETIRED_SKILL_FILES } from './retired-skill-files.ts';

// SPEC 3.11: the plan of the AI work settings against this PC. It only reads: ai-settings-text.ts
// words it for the screen, and ai-settings-apply.ts writes it. There is one way to apply
// (ADR-024): rule files and shipped skills are always the shipped version, a changed one backed up
// first; the two settings files only get the keys they lack.

/** What happens to one target (SPEC 3.11). */
export type AiSettingsAction = 'add' | 'same' | 'fill' | 'update' | 'replace' | 'skip';

/** One row of the plan: one target on this PC. */
export interface AiSettingsRow {
  /**
   * Stable: `rules:claude`, `rules:codex`, `settings`, `skill:<name>`, `agents-skill:<name>`, `paseo`,
   * `paseo-plugin`.
   */
  id: string;
  part: 'rules' | 'settings' | 'skill' | 'paseo';
  /** The place on this PC, with `~` for the home folder. */
  target: string;
  action: AiSettingsAction;
  /** A plain Korean line: what gets added, or why the row is left alone. */
  detail?: string;
}

export const PREFS_FILE = 'ai-settings.json';
/** In a skill folder AccountSwitch wrote: what it wrote, by SHA-256. */
export const SKILL_MANIFEST = '.accountswitch-managed.json';
/** AccountSwitch's own marked blocks inside a rule file. */
const OWN_BLOCK =
  /<!-- accountswitch(?::[a-z0-9-]+)?:start -->[\s\S]*?<!-- accountswitch(?::[a-z0-9-]+)?:end -->/g;
// Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
/** The Rhino note SPEC 3.8 part 4 wrote up to 0.3.34, under the marker without a name (#288). */
const RETIRED_BLOCK = /^<!-- accountswitch:start -->/;

// Cleanup for versions before 0.3.35, shipped in v0.3.35 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
/**
 * Keys an earlier `settings.json` content shipped and this one dropped, with the value shipped.
 * One still holding that value is removed; one the user set otherwise stays (SPEC 3.11, #288).
 */
export const RETIRED_SETTINGS: Record<string, unknown> = {
  advisorModel: 'opus',
  skipWorkflowUsageWarning: true,
};

export interface AiPrefs {
  /** Rule files AccountSwitch wrote, by row id, as `ruleHash` of what was written. */
  written: Record<string, string>;
  /** While the switch for waiting questions is on: the lists it made in `settings.json`. */
  newsMade?: string[];
  /** The user turned the notice about a short account off, so a press does not add it again. */
  lowUsageNotice?: false;
}

export const DEFAULT_PREFS: AiPrefs = { written: {} };

/**
 * `ai-settings.json` of the data folder; anything unreadable counts as nothing saved. A file saved
 * by an earlier version also holds a `branchPrefix` (before #83), a `mode` and the `keep` rows
 * (before #114): none is read, so a saved `replace` behaves like everything else, and the next
 * write drops them (SPEC 3.11).
 */
export function parsePrefs(bytes: Buffer | undefined): AiPrefs {
  if (!bytes) return { written: {} };
  try {
    const value = JSON.parse(bytes.toString('utf8')) as Partial<AiPrefs> | null;
    const { written, newsMade, lowUsageNotice } = value ?? {};
    return {
      written:
        written && typeof written === 'object' && !Array.isArray(written)
          ? Object.fromEntries(
              Object.entries(written).filter(([, hash]) => typeof hash === 'string'),
            )
          : {},
      ...(Array.isArray(newsMade) ? { newsMade } : {}),
      ...(lowUsageNotice === false ? { lowUsageNotice } : {}),
    };
  } catch {
    return { written: {} };
  }
}

export const prefsText = ({ written, newsMade, lowUsageNotice }: AiPrefs) =>
  JSON.stringify({ version: 1, written, newsMade, lowUsageNotice }, null, 2) + '\n';

export type PaseoState =
  | { kind: 'missing' }
  | { kind: 'unreadable' }
  | { kind: 'ok'; config: Record<string, unknown> };

/** What the plan reads of the PC. */
export interface AiReader {
  platform: string;
  home: string;
  read: (path: string) => Buffer | undefined;
  exists: (path: string) => boolean;
  /** Codex CLI is there, so its rule file and skills folder get a copy. */
  codex: boolean;
  /** Node is there, which runs our hook. */
  node: boolean;
  paseo: PaseoState;
}

/** A file of a skill folder that AccountSwitch wrote and the content no longer has. */
export interface StaleFile {
  /** Relative to the skill folder, with `/`. */
  relative: string;
  /** The hashes AccountSwitch wrote it with: only a file that still has one is removed. */
  hashes: string[];
}

/** What applying a row writes. */
type AiApply =
  | { kind: 'file'; path: string; text: string; hash?: string }
  | {
      kind: 'skill';
      folder: string;
      files: [string, string][];
      stale: StaleFile[];
      former?: { folder: string; stale: StaleFile[] };
    }
  | { kind: 'withdraw'; former: { folder: string; stale: StaleFile[] } }
  | { kind: 'paseo'; sets: { path: string; value: unknown }[] }
  | {
      kind: 'paseo-plugin';
      folder: string;
      files: [string, string][];
      /** Paseo's whole `plugins` map with ours added; undefined when ours is already in it. */
      register?: Record<string, unknown>;
    };

export type PlannedRow = AiSettingsRow & { apply?: AiApply };

const normal = (text: string) => text.replace(/\r\n/g, '\n');
/** A rule file without AccountSwitch's own blocks, so a block another item adds or removes is no change. */
export const ruleHash = (text: string) =>
  sha256Hex(normal(text).replace(OWN_BLOCK, '').replace(/\s+$/, ''));
/** The content, then the blocks of the file it replaces, in their order, without retired ones. */
export function composeRules(content: string, current: string | undefined) {
  const blocks = (current ? (normal(current).match(OWN_BLOCK) ?? []) : []).filter(
    (block) => !RETIRED_BLOCK.test(block),
  );
  return content.replace(/\s+$/, '') + '\n' + blocks.map((block) => `\n${block}\n`).join('');
}

/** `ours` merged into `current`: what is missing is added, and what is there stays. */
export function mergeSettings(
  current: Record<string, unknown>,
  ours: Record<string, unknown>,
  at = '',
): { result: Record<string, unknown>; changed: string[] } {
  const result: Record<string, unknown> = { ...current };
  const changed: string[] = [];
  for (const [key, value] of Object.entries(ours)) {
    const path = at ? `${at}.${key}` : key;
    if (!Object.hasOwn(result, key)) {
      result[key] = value;
      changed.push(path);
    } else if (isObject(value) && isObject(result[key])) {
      const inner = mergeSettings(result[key], value, path);
      result[key] = inner.result;
      changed.push(...inner.changed);
    }
  }
  return { result, changed };
}

/** Every leaf of a config, an array counting as one. */
export function leaves(
  value: Record<string, unknown>,
  at = '',
): { path: string; value: unknown }[] {
  return Object.entries(value).flatMap(([key, inner]) => {
    const path = at ? `${at}.${key}` : key;
    return isObject(inner) ? leaves(inner, path) : [{ path, value: inner }];
  });
}
const lookup = (value: unknown, path: string) =>
  path.split('.').reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value);

export const listed = (changed: string[]) =>
  changed.length > 3
    ? `${changed.slice(0, 3).join(', ')} 외 ${changed.length - 3}개`
    : changed.join(', ');

export interface Places {
  rules: string;
  agentsRules: string;
  settings: string;
  skills: string;
  agentsSkills: string;
  paseoFolder: string;
  paseoConfig: string;
  /** How a place is shown: `~` for the home folder. */
  show: (path: string) => string;
  join: (...parts: string[]) => string;
}

export function placesOf(platform: string, home: string, paseoHome?: string): Places {
  const path = platform === 'win32' ? win32 : posix;
  const paseoFolder = path.normalize(paseoHome || path.join(home, '.paseo'));
  return {
    rules: path.join(home, '.claude', 'CLAUDE.md'),
    agentsRules: path.join(home, '.codex', 'AGENTS.md'),
    settings: path.join(home, '.claude', 'settings.json'),
    skills: path.join(home, '.claude', 'skills'),
    agentsSkills: path.join(home, '.agents', 'skills'),
    paseoFolder,
    paseoConfig: path.join(paseoFolder, 'config.json'),
    // With `/`: Korean fonts draw `\` as ₩, which read as a currency sign in the plan.
    show: (place) =>
      (place.toLowerCase().startsWith(home.toLowerCase())
        ? '~' + place.slice(home.length)
        : place
      ).replaceAll('\\', '/'),
    join: (...parts) => path.join(...parts),
  };
}

/** A file that decodes and encodes back to the same bytes, with no NUL (SPEC 3.8's rule). */
const plainText = (bytes: Buffer) =>
  !bytes.includes(0) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes);

function rulesRow(
  id: string,
  label: string,
  path: string,
  reader: AiReader,
  places: Places,
  content: string,
  prefs: AiPrefs,
): PlannedRow {
  const base = { id, part: 'rules' as const, target: places.show(path) };
  const bytes = reader.read(path);
  if (!bytes) {
    const text = composeRules(content, undefined);
    return { ...base, action: 'add', apply: { kind: 'file', path, text, hash: ruleHash(text) } };
  }
  if (!plainText(bytes))
    return { ...base, action: 'skip', detail: `${label}이 UTF-8 파일이 아니라서 그대로 둡니다.` };
  const current = bytes.toString('utf8');
  const text = composeRules(content, current);
  if (normal(current) === text) return { ...base, action: 'same' };
  const recorded = prefs.written[id];
  const apply: AiApply = { kind: 'file', path, text, hash: ruleHash(text) };
  // Written by AccountSwitch and not changed since: only the content moved on.
  if (recorded === ruleHash(current)) return { ...base, action: 'update', apply };
  // Not written by AccountSwitch, or changed since by anyone: the shipped file still wins, and
  // the one found goes to the backup (ADR-024).
  return {
    ...base,
    action: 'replace',
    detail: recorded ? '고쳐져 있어서 백업한 뒤 바꿉니다.' : '원래 파일은 백업한 뒤 바꿉니다.',
    apply,
  };
}

/** Our hook for a short account among the settings, unless it is there or cannot or may not be. */
function addNotice(
  settings: Record<string, unknown>,
  reader: AiReader,
  places: Places,
  prefs: AiPrefs,
) {
  const script = places.join(places.skills, ...LOW_USAGE_NOTICE.script);
  return reader.node &&
    prefs.lowUsageNotice !== false &&
    takesHooks(settings, LOW_USAGE_NOTICE) &&
    !hasHooks(settings, script)
    ? withHooks(settings, script, LOW_USAGE_NOTICE).settings
    : settings;
}

function settingsRow(reader: AiReader, places: Places, content: string, prefs: AiPrefs) {
  const path = places.settings;
  const base = { id: 'settings', part: 'settings' as const, target: places.show(path) };
  const ours = JSON.parse(content) as Record<string, unknown>;
  const bytes = reader.read(path);
  if (!bytes)
    return {
      ...base,
      action: 'add',
      apply: {
        kind: 'file',
        path,
        text: JSON.stringify(addNotice(ours, reader, places, prefs), null, 2) + '\n',
      },
    } satisfies PlannedRow;
  let current: unknown;
  try {
    current = JSON.parse(bytes.toString('utf8').replace(/^﻿/, ''));
  } catch {
    current = undefined;
  }
  if (!isObject(current))
    return {
      ...base,
      action: 'skip',
      detail: 'JSON으로 읽을 수 없는 파일이라 그대로 둡니다.',
    } satisfies PlannedRow;
  const { result, changed } = mergeSettings(current, ours);
  const removed = Object.entries(RETIRED_SETTINGS)
    .filter(([key, shipped]) => !Object.hasOwn(ours, key) && Object.is(result[key], shipped))
    .map(([key]) => key);
  for (const key of removed) delete result[key];
  // Cleanup for versions before 0.3.45, shipped in v0.3.45 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
  if (result.autoCompactWindow === 300000 && isObject(result.modelSettings)) {
    for (const [model, settings] of Object.entries(result.modelSettings)) {
      if (!isObject(settings) || settings.autoCompactWindow !== 1000000) continue;
      delete settings.autoCompactWindow;
      if (!Object.keys(settings).length) delete result.modelSettings[model];
      removed.push(`modelSettings.${model}.autoCompactWindow`);
    }
  }
  changed.push(...removed.map((key) => `${key} 빼기`));
  const complete = addNotice(result, reader, places, prefs);
  if (complete !== result) changed.push('hooks.UserPromptSubmit');
  if (!changed.length) return { ...base, action: 'same' } satisfies PlannedRow;
  const indent = /^([ \t]+)"/m.exec(bytes.toString('utf8'))?.[1] ?? '  ';
  return {
    ...base,
    action: 'fill',
    detail: listed(changed),
    apply: { kind: 'file', path, text: JSON.stringify(complete, null, indent) + '\n' },
  } satisfies PlannedRow;
}

/** A path of a manifest is only followed when it stays inside the skill folder. */
const insideFolder = (relative: string) =>
  !/[\\:]/.test(relative) &&
  relative.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/**
 * Files AccountSwitch wrote into this skill folder that the content no longer has, unchanged since:
 * named by the folder's manifest, or released up to 0.3.30, whose manifests forgot them. A path is
 * compared without case, so a rename that only changes case never removes the new file.
 */
function staleFiles(
  name: string,
  files: [string, string][],
  manifest: Record<string, unknown> | undefined,
  read: (relative: string) => Buffer | undefined,
): StaleFile[] {
  const shipped = new Set(files.map(([relative]) => relative.toLowerCase()));
  const known = new Map<string, string[]>();
  const add = (relative: string, hashes: string[]) => {
    if (shipped.has(relative.toLowerCase()) || !insideFolder(relative)) return;
    known.set(relative, [...(known.get(relative) ?? []), ...hashes]);
  };
  for (const [relative, hash] of Object.entries(manifest ?? {}))
    if (typeof hash === 'string') add(relative, [hash]);
  for (const [relative, hashes] of Object.entries(RETIRED_SKILL_FILES[name] ?? {}))
    add(relative, hashes);
  return [...known]
    .map(([relative, hashes]) => ({ relative, hashes }))
    .filter(({ relative, hashes }) => {
      const bytes = read(relative);
      return !!bytes && hashes.includes(sha256Hex(bytes));
    });
}

function skillManifest(bytes: Buffer | undefined) {
  if (!bytes) return;
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (isObject(parsed) && isObject(parsed.files))
      return { version: parsed.version, files: parsed.files };
  } catch {
    return undefined;
  }
}

function formerSkill(old: string, folder: string, reader: AiReader, places: Places) {
  const read = (relative: string) => reader.read(places.join(folder, ...relative.split('/')));
  const bytes = read(SKILL_MANIFEST);
  const manifest = skillManifest(bytes);
  if (!bytes || manifest?.version !== 1 || !Object.hasOwn(manifest.files, 'SKILL.md')) return;
  for (const [relative, hash] of Object.entries(manifest.files))
    if (!insideFolder(relative) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return;
  const stale = staleFiles(old, [], manifest.files, read);
  // Last so a failed removal can still be retried from the old manifest.
  stale.push({ relative: SKILL_MANIFEST, hashes: [sha256Hex(bytes)] });
  return { folder, stale };
}

function skillRow(
  id: string,
  name: string,
  folder: string,
  files: [string, string][],
  reader: AiReader,
  places: Places,
): PlannedRow {
  const base = { id, part: 'skill' as const, target: places.show(folder) };
  const at = (relative: string) => places.join(folder, ...relative.split('/'));
  // A skill is there when its manifest or one of its files is; every skill has a SKILL.md.
  const there = [SKILL_MANIFEST, ...files.map(([relative]) => relative)].some(
    (relative) => reader.read(at(relative)) !== undefined,
  );
  const manifest = skillManifest(reader.read(at(SKILL_MANIFEST)))?.files;
  const stale = staleFiles(name, files, manifest, (relative) => reader.read(at(relative)));
  // Cleanup for versions before 0.3.39, shipped in v0.3.39 on 2026-12-15; remove after 2027-06-15 (PLAN 4).
  const former =
    name === 'app-control'
      ? formerSkill('mcp-in-project', places.join(folder, '..', 'mcp-in-project'), reader, places)
      : undefined;
  const apply: AiApply = { kind: 'skill', folder, files, stale, former };
  if (!there) return { ...base, action: former ? 'update' : 'add', apply };
  const ours =
    !!manifest &&
    Object.entries(manifest).every(([relative, hash]) => {
      const bytes = reader.read(at(relative));
      return !!bytes && sha256Hex(bytes) === hash;
    });
  if (ours) {
    const same = files.every(
      ([relative, text]) => reader.read(at(relative))?.toString('utf8') === text,
    );
    return same && !stale.length && !former
      ? { ...base, action: 'same' }
      : { ...base, action: 'update', apply };
  }
  // A folder with a shipped skill's name that AccountSwitch did not write, or one changed since:
  // replaced, the folder found backed up first. A folder of any other name is never planned.
  return { ...base, action: 'replace', detail: '고쳐져 있어서 백업한 뒤 바꿉니다.', apply };
}

function paseoRow(reader: AiReader, places: Places, content: string) {
  const base = { id: 'paseo', part: 'paseo' as const, target: places.show(places.paseoConfig) };
  if (reader.paseo.kind === 'missing')
    return {
      ...base,
      action: 'skip',
      detail: 'Paseo가 없어서 건너뜁니다.',
    } satisfies PlannedRow;
  if (reader.paseo.kind === 'unreadable')
    return {
      ...base,
      action: 'skip',
      detail: 'Paseo 설정을 읽지 못해서 그대로 둡니다.',
    } satisfies PlannedRow;
  const { config } = reader.paseo;
  const ours = JSON.parse(content) as Record<string, unknown>;
  const sets: { path: string; value: unknown }[] = [];
  // Paseo sets the keys of a map only with the whole map (measured: "Replace its containing
  // object with JSON for dynamic keys"), so the user's own entries are merged in first.
  for (const path of PASEO_MAPS) {
    const value = lookup(ours, path);
    if (!isObject(value)) continue;
    const current = lookup(config, path);
    const { result, changed } = mergeSettings(isObject(current) ? current : {}, value);
    if (changed.length) sets.push({ path, value: result });
  }
  for (const leaf of leaves(withoutPaths(ours, PASEO_MAPS))) {
    // A value the user set stays: a relay set to off stays off.
    if (lookup(config, leaf.path) === undefined) sets.push(leaf);
  }
  if (!sets.length) return { ...base, action: 'same' } satisfies PlannedRow;
  return {
    ...base,
    action: 'fill',
    detail: listed(sets.map(({ path }) => path)),
    apply: { kind: 'paseo', sets },
  } satisfies PlannedRow;
}

/** The plugin that archives merged task workspaces (SPEC 3.11, ADR-046). */
export const PASEO_PLUGIN = 'accountswitch-archive-merged';

function paseoPluginRow(reader: AiReader, places: Places, content: AiContent) {
  const folder = places.join(places.paseoFolder, 'accountswitch', PASEO_PLUGIN);
  const base = { id: 'paseo-plugin', part: 'paseo' as const, target: places.show(folder) };
  const skip = (detail: string) => ({ ...base, action: 'skip', detail }) satisfies PlannedRow;
  if (reader.paseo.kind !== 'ok') return skip('Paseo 설정을 읽을 수 없어서 건너뜁니다.');
  const { config } = reader.paseo;
  const plugins = isObject(config.plugins) ? config.plugins : {};
  const ours = plugins[PASEO_PLUGIN];
  if (isObject(ours) && ours.path !== folder)
    return skip('같은 이름의 플러그인이 다른 폴더에 있어서 그대로 둡니다.');
  const at = `paseo/plugins/${PASEO_PLUGIN}/`;
  const files = [...content].flatMap(([path, text]): [string, string][] =>
    path.startsWith(at) ? [[path.slice(at.length), text]] : [],
  );
  const same = files.every(
    ([relative, text]) => reader.read(places.join(folder, relative))?.toString('utf8') === text,
  );
  if (ours && same) return { ...base, action: 'same' } satisfies PlannedRow;
  const apply: AiApply = { kind: 'paseo-plugin', folder, files };
  if (ours) return { ...base, action: 'update', apply } satisfies PlannedRow;
  const register = { ...plugins, [PASEO_PLUGIN]: { source: 'directory', path: folder } };
  const line = 'Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다.';
  const off = 'Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다.';
  const unset = 'Paseo의 플러그인 기능도 켭니다.';
  const more = { true: '', false: ` ${off}` }[String(config.pluginsEnabled)] ?? ` ${unset}`;
  return {
    ...base,
    action: 'add',
    detail: line + more,
    apply: { ...apply, register },
  } satisfies PlannedRow;
}

/** Paseo's config keys whose children are names, not fixed keys (its `agents.providers`). */
const PASEO_MAPS = ['agents.providers'];

/** A copy without these dotted paths. */
function withoutPaths(value: Record<string, unknown>, paths: string[]): Record<string, unknown> {
  const copy = structuredClone(value);
  for (const path of paths) {
    const keys = path.split('.');
    const parent = lookup(copy, keys.slice(0, -1).join('.'));
    const target = keys.length > 1 ? parent : copy;
    if (isObject(target)) delete target[keys.at(-1) as string];
  }
  return copy;
}

/** Skill folders of the content, each with its files (relative to the folder) and their text. */
function skillsOf(content: AiContent) {
  const skills = new Map<string, [string, string][]>();
  for (const [path, text] of content) {
    const match = /^claude\/skills\/([^/]+)\/(.+)$/.exec(path);
    if (!match) continue;
    const [, name, relative] = match;
    skills.set(name, [...(skills.get(name) ?? []), [relative, text]]);
  }
  return [...skills.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** The plan: one row per target, in a fixed order (SPEC 3.11). Reads only. */
export function planAiSettings(
  content: AiContent,
  reader: AiReader,
  prefs: AiPrefs,
  paseoHome?: string,
): PlannedRow[] {
  const places = placesOf(reader.platform, reader.home, paseoHome);
  const rules = content.get('claude/CLAUDE.md') ?? '';
  const rows: PlannedRow[] = [
    rulesRow('rules:claude', '전체 규칙', places.rules, reader, places, rules, prefs),
  ];
  rows.push(
    reader.codex
      ? rulesRow('rules:codex', 'Codex CLI 규칙', places.agentsRules, reader, places, rules, prefs)
      : {
          id: 'rules:codex',
          part: 'rules',
          target: places.show(places.agentsRules),
          action: 'skip',
          detail: 'Codex CLI가 없어서 건너뜁니다.',
        },
  );
  rows.push(settingsRow(reader, places, content.get('claude/settings.json') ?? '{}', prefs));
  const skills = skillsOf(content);
  for (const [name, files] of skills)
    rows.push(
      skillRow(`skill:${name}`, name, places.join(places.skills, name), files, reader, places),
    );
  if (reader.codex)
    for (const [name, files] of skills)
      rows.push(
        skillRow(
          `agents-skill:${name}`,
          name,
          places.join(places.agentsSkills, name),
          files,
          reader,
          places,
        ),
      );
  else
    rows.push({
      id: 'agents-skills',
      part: 'skill',
      target: places.show(places.agentsSkills),
      action: 'skip',
      detail: 'Codex CLI가 없어서 건너뜁니다.',
    });
  // Cleanup for versions before 0.3.48, shipped in v0.3.48 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
  const withdrawn = 'slack-in-project';
  if (!skills.some(([name]) => name === withdrawn)) {
    for (const [prefix, root] of [
      ['skill', places.skills],
      ['agents-skill', places.agentsSkills],
    ] as const) {
      const former = formerSkill(withdrawn, places.join(root, withdrawn), reader, places);
      if (former)
        rows.push({
          id: `${prefix}:${withdrawn}`,
          part: 'skill',
          target: places.show(former.folder),
          action: 'update',
          detail: '이전 스킬 정리',
          apply: { kind: 'withdraw', former },
        });
    }
  }
  rows.push(paseoRow(reader, places, content.get('paseo/config.json') ?? '{}'));
  // After the config, which may turn Paseo's plugins on.
  rows.push(paseoPluginRow(reader, places, content));
  return rows;
}

const SETTLED: AiSettingsAction[] = ['same', 'skip'];
/** Rows a press of 설치 writes: everything that is not 같음 or 건너뜀. */
export const pendingRows = (rows: PlannedRow[]) =>
  rows.filter((row) => !SETTLED.includes(row.action));
