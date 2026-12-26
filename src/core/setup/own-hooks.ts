import type { AiPrefs } from './ai-settings-prefs.ts';
import { isObject } from './json.ts';

// SPEC 3.11: the hook handlers of this app in Claude Code's settings.json, always beside the user's
// own: what they are, and how they get into the settings and out again. Works on parsed settings
// only; hook-switch.ts writes the file for a switch, and the AI work settings for their press.

interface OwnHook {
  event: string;
  group: Record<string, unknown>;
  handler: Record<string, unknown>;
}
export interface OwnHooks {
  /** Names the backups. */
  name: string;
  /** What the handlers run, in the skills folder. */
  script: string[];
  hooks: OwnHook[];
  /** The lists that turning on had to make in the file, which go again once they are empty. */
  made: (prefs: AiPrefs) => string[];
  /** What a press of the switch leaves in `ai-settings.json`. */
  prefs: (on: boolean, made: string[]) => Partial<AiPrefs>;
}

/** Waiting questions (ADR-045). SPEC says what each event tells; Claude Code waits for those without `async`. */
export const QUESTION_NEWS: OwnHooks = {
  name: 'question-news',
  script: ['project-manager', 'scripts', 'news.mjs'],
  hooks: [
    { event: 'PreToolUse', group: { matcher: 'AskUserQuestion' }, handler: { async: true } },
    { event: 'PostToolUse', group: { matcher: 'AskUserQuestion' }, handler: { async: true } },
    { event: 'Stop', group: {}, handler: { async: true } },
    { event: 'Interrupt', group: {}, handler: { timeout: 5 } },
    { event: 'SessionEnd', group: {}, handler: { timeout: 5 } },
  ],
  made: (prefs) => prefs.newsMade ?? [],
  prefs: (on, made) => ({ newsMade: on ? made : undefined }),
};

/** An account that runs short (ADR-048). Comes with the AI work settings; off is what is kept. */
export const LOW_USAGE_NOTICE: OwnHooks = {
  name: 'low-usage-notice',
  script: ['account-switch', 'scripts', 'low-usage.mjs'],
  hooks: [{ event: 'UserPromptSubmit', group: {}, handler: { timeout: 5 } }],
  made: () => ['hooks', 'UserPromptSubmit'],
  prefs: (on) => ({ lowUsageNotice: on ? undefined : false }),
};

/** A clone in a Paseo workspace without a project (ADR-050). Comes with the AI work settings, once. */
export const CLONE_HINT: Pick<OwnHooks, 'script' | 'hooks'> = {
  script: ['paseo-workflow', 'scripts', 'clone-hint.mjs'],
  hooks: ['Bash', 'PowerShell'].map((tool) => ({
    event: 'PostToolUse',
    group: { matcher: tool },
    handler: { if: `${tool}(* clone *)`, async: true },
  })),
};

type Settings = Record<string, unknown>;

const samePath = (a: unknown, b: string) =>
  typeof a === 'string' &&
  a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase();
/** A handler of ours is one with our script among its arguments. */
const isOurs = (handler: unknown, script: string) =>
  isObject(handler) &&
  Array.isArray(handler.args) &&
  handler.args.some((arg) => samePath(arg, script));

/** Whether the lists our handlers go into have the form we know. */
export function takesHooks(settings: Settings, { hooks: ours }: Pick<OwnHooks, 'hooks'>) {
  const hooks = settings.hooks ?? {};
  return isObject(hooks) && ours.every(({ event }) => Array.isArray(hooks[event] ?? []));
}

export const hasHooks = (settings: Settings, script: string) =>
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
export function withHooks(settings: Settings, script: string, ours: Pick<OwnHooks, 'hooks'>) {
  const made = Object.hasOwn(settings, 'hooks') ? [] : ['hooks'];
  const hooks: Record<string, unknown> = { ...(settings.hooks as Settings | undefined) };
  for (const { event, group, handler } of ours.hooks) {
    if (!Object.hasOwn(hooks, event)) made.push(event);
    hooks[event] = [
      ...((hooks[event] as unknown[] | undefined) ?? []),
      { ...group, hooks: [{ type: 'command', command: 'node', args: [script], ...handler }] },
    ];
  }
  return { settings: { ...settings, hooks }, made };
}

/** Without our handlers, and without the lists named in `made` once they are empty. */
export function withoutHooks(settings: Settings, script: string, made: string[]): Settings {
  if (!hasHooks(settings, script)) return settings;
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
