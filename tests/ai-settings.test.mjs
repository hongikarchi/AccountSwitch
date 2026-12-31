// SPEC 3.11: the AI work settings, planned against a pretend PC and applied with backups.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, posix, win32 } from 'node:path';
import { loadAiContent } from '../src/core/setup/ai-content.ts';
import { applyAiSettings } from '../src/core/setup/ai-settings-apply.ts';
import { planDetail, planSummary, resultSummary } from '../src/core/setup/ai-settings-text.ts';
import {
  composeRules,
  mergeSettings,
  pendingRows,
  placesOf,
  planAiSettings,
  RETIRED_SETTINGS,
  RETIRED_SKILL_FILES,
  ruleHash,
  SKILL_MANIFEST,
} from '../src/core/setup/ai-settings.ts';
import { withoutHooks } from '../src/core/setup/own-hooks.ts';
import { DEFAULT_PREFS, parsePrefs, prefsText } from '../src/core/setup/ai-settings-prefs.ts';
import { removeOldBackups } from '../src/core/setup/install-ai-settings.ts';
import { paseoCli } from '../src/core/system/paseo-cli.ts';
import { itemOf, until, withRunner } from './helpers/setup-install-helpers.mjs';
import { engineTests } from './helpers/engine/start-engine.mjs';
import { catalog, catalogFor } from './helpers/setup-facts.mjs';
import { setupContent } from './helpers/setup-content.mjs';

const { test } = engineTests();

const HOME = 'C:\\Users\\tester';
const RULES = `${HOME}\\.claude\\CLAUDE.md`;
const AGENTS = `${HOME}\\.codex\\AGENTS.md`;
const SETTINGS = `${HOME}\\.claude\\settings.json`;
const SKILLS = `${HOME}\\.claude\\skills`;
const PLUGIN = `${HOME}\\.paseo\\accountswitch\\accountswitch-archive-merged`;
/** The Rhino note SPEC 3.8 part 4 wrote up to 0.3.34; retired by #288, so a rewrite drops it. */
const RHINO_NOTE =
  '<!-- accountswitch:start -->\n## Rhino tools (written by AccountSwitch)\n\n- Use `rhino`.\n<!-- accountswitch:end -->';
/** A block another item might keep in the file: carried over. */
const OWN_NOTE = '<!-- accountswitch:other:start -->\nkept\n<!-- accountswitch:other:end -->';
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The real content, with a small skill set so tests stay readable. */
const content = new Map([
  ['claude/CLAUDE.md', '# Global instructions\n\n## Branches\n- `<prefix>_develop`\n'],
  ['claude/settings.json', JSON.stringify({ model: 'opus', permissions: { defaultMode: 'auto' } })],
  ['claude/skills/demo/SKILL.md', 'base <prefix>_develop\n'],
  ['claude/skills/demo/references/notes.md', 'notes\n'],
  [
    'paseo/config.json',
    JSON.stringify({
      daemon: { relay: { enabled: true }, browserTools: { enabled: true } },
      agents: { providers: { muse: { enabled: false } }, resumeOnStartup: true },
      pluginsEnabled: true,
    }),
  ],
  ['paseo/plugins/accountswitch-archive-merged/index.server.ts', 'export default 1;\n'],
]);

/** A pretend PC: files by full path; Paseo absent unless given. */
function pc({ files = {}, codex = false, node = false, paseo = { kind: 'missing' } } = {}) {
  const store = new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  const reader = {
    platform: 'win32',
    home: HOME,
    read: (path) => store.get(path),
    exists: (path) =>
      store.has(path) || [...store.keys()].some((file) => file.startsWith(path + '\\')),
    codex,
    node,
    paseo,
  };
  return { store, reader };
}
const prefs = (over = {}) => ({ ...DEFAULT_PREFS, ...over });
const plan = (machine, over) => planAiSettings(content, machine.reader, prefs(over));
const rowOf = (rows, id) => rows.find((row) => row.id === id);

// --- The content

test('every shipped skill has two Korean words in the first 115 description characters', () => {
  for (const [path, text] of setupContent()) {
    if (!/^claude\/skills\/[^/]+\/SKILL\.md$/.test(path)) continue;
    const description = /^description: (.*)$/m.exec(text)?.[1] ?? '';
    assert.match(description.slice(0, 115), /[가-힣]+[^가-힣]+[가-힣]+/, path);
  }
});

test('nobody keeps the content for the next one: the engine would hold it until it ends (#435)', () => {
  assert.ok(loadAiContent() !== loadAiContent());
});

test('the bundle has rules, settings, thirty-three skills and Paseo, and no personal name', () => {
  const real = setupContent();
  for (const path of ['claude/CLAUDE.md', 'claude/settings.json', 'paseo/config.json'])
    assert.ok(real.has(path), path);
  const skills = new Set(
    [...real.keys()].flatMap((path) => /^claude\/skills\/([^/]+)\//.exec(path)?.[1] ?? []),
  );
  assert.deepEqual([...skills].sort(), [
    'account-switch',
    'app-control',
    'app-icons',
    'calendar-in-project',
    'code-manager',
    'code-to-kakao',
    'compress-pdf',
    'control-tower',
    'design-system',
    'dwg-to-figma',
    'figma-to-html',
    'figma-to-pdf',
    'html-to-figma',
    'knowthings',
    'law-db',
    'link-figma-and-html',
    'link-to-figma',
    'media-to-web',
    'output-to-server',
    'paseo-workflow',
    'photo-to-object',
    'photo-to-rhino',
    'print-check',
    'progress-report',
    'project-manager',
    'prompt-in-figma',
    'rhino-to-dwg',
    'rhino-to-render',
    'rhino-to-sketchup',
    'secret-store',
    'site-to-rhino',
    'talk-to-figma',
    'ui-review',
  ]);
  for (const [path, text] of real) {
    // Public repository: no form of address, e-mail address, personal folder, firm or project
    // name, or drive path other than the standard program and font folders.
    assert.doesNotMatch(
      text,
      /대표님|[\w.-]+@[\w-]+\.(com|net|kr|in|io)\b|C:\\Users\\|\/Users\/[a-z]|shw|seolhaewon|lifethings|opticon|삶것|설해원/i,
      path,
    );
    for (const drive of text.matchAll(/\b[A-Za-z]:[\\/]+.{0,20}/g))
      assert.match(drive[0], /^C:[\\/]+(Program Files|Windows[\\/]+Fonts)/, `${path}: ${drive[0]}`);
    // Nothing the bundler would carry by accident.
    assert.doesNotMatch(
      path,
      /__pycache__|\.pytest_cache|\.accountswitch-managed\.json|\.pyc$/,
      path,
    );
    // The content is written as it is, so it holds no `{{name}}` to fill in (#83). In Python
    // `{{` is an f-string brace, and Paseo's config holds Paseo's own `{{{prompt}}}` template.
    if (!path.endsWith('.py') && path !== 'paseo/config.json')
      assert.doesNotMatch(text, /\{\{[A-Za-z]+\}\}/, path);
    assert.doesNotMatch(text, /branchPrefix/, path);
    if (path.endsWith('.json')) JSON.parse(text);
  }
  // The prefix is a project's own: the rules and the skill say where it comes from (#83).
  assert.match(real.get('claude/CLAUDE.md'), /uses its repository's name as the prefix/);
  const workflow = real.get('claude/skills/paseo-workflow/SKILL.md');
  const setup = real.get('claude/skills/paseo-workflow/references/setup.md');
  assert.match(setup, /Offer the repository's name first/);
  // #349: the rules for another computer ship as their own file, which the skill points at.
  assert.ok(real.has('claude/skills/paseo-workflow/references/several-computers.md'));
  for (const file of ['setup', 'archive', 'several-computers'])
    assert.ok(workflow.includes(`\`references/${file}.md\``), file);
  assert.match(workflow, /Never set up \| the repository's name, without asking/);
  assert.match(workflow, /edits only that project's CLAUDE\.md and `paseo\.json`/);
  // #166: every conversation in a set-up project's main checkout takes the coordinator's names.
  assert.match(real.get('claude/CLAUDE.md'), /every conversation is the coordinator's/);
  assert.match(
    workflow,
    /\| Coordinator tab title \|[^\n]*first thing in every conversation there/,
  );
  // Browser work goes through ego lite, Paseo's browser as the fallback (#200, ADR-031; #90 before).
  const rules = real.get('claude/CLAUDE.md');
  const browser = /## Browser\n[^#]*/.exec(rules)[0];
  assert.match(
    browser,
    /^## Browser\nDo browser work with ego lite, through its `ego-browser` skill/,
  );
  assert.match(browser, /This holds inside Paseo and outside it/);
  assert.doesNotMatch(browser, /Outside Paseo this rule does not apply/);
  // It wins over other browser tools' own skills, which tell Claude to prefer them.
  assert.match(browser, /Use ego lite even when another installed skill or tool \(Aside's/);
  // A project may name another one: its own rules win over every section.
  assert.match(rules, /A project's own CLAUDE\.md wins where it says something different/);
  // No site list; autofilled sign-ins may be pressed, never read; stored logins through ego-fill.
  assert.match(browser, /Every site may be opened; there is no list of sites/);
  assert.match(
    browser,
    /you may press its sign-in button on any site; never read the filled values/,
  );
  assert.match(browser, /`secret-store` skill's `ego-fill\.mjs`/);
  assert.match(browser, /Never type any other password, or a code, for them/);
  // Paseo's browser is the fallback, with the limits #200 measured.
  assert.match(
    browser,
    /Use Paseo's browser \(`mcp__paseo__browser_\*`\) only when ego lite is missing[^.]*, and say why before switching/,
  );
  assert.match(browser, /its limits are in the `paseo-workflow` skill/);
  assert.match(workflow, /`window\.open` \(a sign-in popup\) does not show/);
  assert.match(rules, /## Secrets\n[^#]*in the default browser \(Browser\)[^#]*`ego-fill\.mjs`/);
  assert.match(
    real.get('claude/skills/ui-review/SKILL.md'),
    /ego lite first, Paseo's browser as the fallback/,
  );
  // The screen review evaluates this file's text in the page, so it has to be one function (#212).
  const measure = real.get('claude/skills/ui-review/scripts/measure.js');
  assert.equal(typeof new Function(`return (${measure})`)(), 'function');
  assert.doesNotMatch(measure, /fetch\(|XMLHttpRequest|import\(|https?:/);
  assert.ok(real.has('claude/skills/secret-store/scripts/ego-fill.mjs'));
  assert.ok(real.has('claude/skills/secret-store/scripts/ego-save.mjs'));
  assert.ok(real.has('claude/skills/secret-store/references/cloudflare.md'));
  assert.equal(JSON.parse(real.get('paseo/config.json')).daemon.relay.enabled, true);
  assert.equal(JSON.parse(real.get('claude/settings.json')).permissions.defaultMode, 'auto');
});

// --- A new PC

test('on a new PC every target is added, the content as it is; Codex CLI and Paseo are skipped', () => {
  const rows = plan(pc());
  assert.deepEqual(
    rows.map((row) => [row.id, row.action]),
    [
      ['rules:claude', 'add'],
      ['rules:codex', 'skip'],
      ['settings', 'add'],
      ['skill:demo', 'add'],
      ['agents-skills', 'skip'],
      ['paseo', 'skip'],
      ['paseo-plugin', 'skip'],
    ],
  );
  const rules = rowOf(rows, 'rules:claude');
  // Shown with `/`: Korean fonts draw `\` as ₩.
  assert.equal(rules.target, '~/.claude/CLAUDE.md');
  assert.equal(rules.apply.text, composeRules(content.get('claude/CLAUDE.md'), undefined));
  assert.deepEqual(rowOf(rows, 'skill:demo').apply.files, [
    ['SKILL.md', 'base <prefix>_develop\n'],
    ['references/notes.md', 'notes\n'],
  ]);
});

test('with Codex CLI the rules and skills get a copy for it too', () => {
  const rows = plan(pc({ codex: true }));
  assert.equal(rowOf(rows, 'rules:codex').action, 'add');
  assert.equal(rowOf(rows, 'rules:codex').target, '~/.codex/AGENTS.md');
  assert.equal(rowOf(rows, 'agents-skill:demo').action, 'add');
  assert.equal(rowOf(rows, 'agents-skill:demo').target, '~/.agents/skills/demo');
});

// --- The global rule file (whole, keeping AccountSwitch's own blocks)

test('a rule file AccountSwitch did not write is replaced with a backup, own blocks stay, the old Rhino note goes', () => {
  const machine = pc({ files: { [RULES]: `## 언어\n- 한국어\n\n${RHINO_NOTE}\n\n${OWN_NOTE}\n` } });
  const row = rowOf(plan(machine), 'rules:claude');
  assert.equal(row.action, 'replace');
  assert.match(row.detail, /백업/);
  assert.ok(row.apply.text.startsWith('# Global instructions'));
  assert.ok(row.apply.text.includes(OWN_NOTE), 'an own block is carried over');
  assert.doesNotMatch(row.apply.text, /Rhino tools/);
  assert.doesNotMatch(row.apply.text, /## 언어/);
});

test('a rule file AccountSwitch wrote: same, a new version, or the user changed it', () => {
  const written = composeRules(content.get('claude/CLAUDE.md'), undefined);
  const record = { 'rules:claude': ruleHash(written) };
  assert.equal(
    rowOf(plan(pc({ files: { [RULES]: written } }), { written: record }), 'rules:claude').action,
    'same',
  );
  // A Rhino note added since is no change by the user, and the next run removes it (#288).
  const withNote = `${written}\n${RHINO_NOTE}\n`;
  assert.equal(ruleHash(withNote), ruleHash(written));
  const sameContent = rowOf(
    plan(pc({ files: { [RULES]: withNote } }), { written: record }),
    'rules:claude',
  );
  assert.equal(sameContent.action, 'update');
  assert.equal(sameContent.apply.text, written);
  // The content has changed since: unchanged by the user, so a new version.
  const newer = new Map([...content, ['claude/CLAUDE.md', '# Global instructions\n\n## New\n']]);
  const planNewer = (machine, over) => planAiSettings(newer, machine.reader, prefs(over));
  const other = planNewer(pc({ files: { [RULES]: withNote } }), { written: record });
  assert.equal(rowOf(other, 'rules:claude').action, 'update');
  assert.doesNotMatch(rowOf(other, 'rules:claude').apply.text, /Rhino tools/);
  // Changed since by anyone: the shipped file still wins, and the row says it backs up first.
  // That holds whether or not the content moved on, so a local edit never stays unnoticed.
  for (const planOf of [planNewer, (machine, over) => plan(machine, over)]) {
    const edited = pc({ files: { [RULES]: `${written}\n## Mine\n\n${RHINO_NOTE}\n` } });
    const row = rowOf(planOf(edited, { written: record }), 'rules:claude');
    assert.equal(row.action, 'replace');
    assert.match(row.detail, /고쳐져 있어서 백업한 뒤 바꿉니다/);
    assert.doesNotMatch(row.apply.text, /## Mine/);
    assert.doesNotMatch(row.apply.text, /Rhino tools/);
  }
});

test('a rule file that is not plain UTF-8 is left alone', () => {
  const machine = pc();
  machine.store.set(RULES, Buffer.from([0xff, 0xfe, 0x23, 0x00]));
  const row = rowOf(plan(machine), 'rules:claude');
  assert.equal(row.action, 'skip');
  assert.equal(row.apply, undefined);
});

// --- settings.json

test('settings: what is missing is added, and every value that is there stays', () => {
  const current = { model: 'sonnet', permissions: { allow: ['Bash(git *)'] }, hooks: { x: 1 } };
  const fill = mergeSettings(current, JSON.parse(content.get('claude/settings.json')));
  assert.deepEqual(fill.changed, ['permissions.defaultMode']);
  assert.equal(fill.result.model, 'sonnet');
  assert.deepEqual(fill.result.permissions.allow, ['Bash(git *)']);
  assert.deepEqual(fill.result.hooks, { x: 1 });
});

test('settings: a retired key still at its shipped value is removed, one set otherwise stays', () => {
  const shipped = JSON.stringify({
    model: 'x',
    permissions: { defaultMode: 'plan' },
    advisorModel: 'opus',
    skipWorkflowUsageWarning: true,
  });
  const row = rowOf(plan(pc({ files: { [SETTINGS]: shipped } })), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.detail, /advisorModel 빼기/);
  assert.match(row.detail, /skipWorkflowUsageWarning 빼기/);
  const after = JSON.parse(row.apply.text);
  assert.equal('advisorModel' in after, false);
  assert.equal('skipWorkflowUsageWarning' in after, false);
  assert.equal(after.model, 'x');
  const mine = JSON.stringify({
    model: 'x',
    permissions: { defaultMode: 'plan' },
    advisorModel: 'fable',
    skipWorkflowUsageWarning: false,
  });
  assert.equal(rowOf(plan(pc({ files: { [SETTINGS]: mine } })), 'settings').action, 'same');
});

test('settings: a 1M model window alone needs a backed-up change just once', async () => {
  const keep = {
    sonnet: { autoCompactWindow: 500000 },
    haiku: { autoCompactWindow: 'auto' },
    other: { autoCompactWindow: '1000000' },
    empty: {},
  };
  const before = JSON.stringify({
    ...JSON.parse(content.get('claude/settings.json')),
    autoCompactWindow: 300000,
    modelSettings: {
      opus: { autoCompactWindow: 1000000, effortLevel: 'high' },
      'model.1': { autoCompactWindow: 1000000 },
      ...keep,
    },
  });
  const machine = pc({ files: { [SETTINGS]: before } });
  const row = rowOf(plan(machine), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.detail, /modelSettings\.opus\.autoCompactWindow 빼기/);
  const out = writer(machine);
  await applyAiSettings([row], out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(`${out.backupFolder}\\claude\\settings.json`).toString(), before);
  const after = JSON.parse(machine.store.get(SETTINGS).toString());
  assert.equal(after.autoCompactWindow, 300000);
  assert.deepEqual(after.modelSettings, { opus: { effortLevel: 'high' }, ...keep });
  assert.equal(rowOf(plan(machine), 'settings').action, 'same');
});

test('settings: the merged top-level window decides whether to remove model windows', () => {
  const ours = new Map(content).set('claude/settings.json', '{"autoCompactWindow":300000}');
  const modelSettings = { opus: { autoCompactWindow: 1000000 } };
  const settings = (autoCompactWindow) => {
    const before = JSON.stringify({ autoCompactWindow, modelSettings });
    const machine = pc({ files: { [SETTINGS]: before } });
    return rowOf(planAiSettings(ours, machine.reader, prefs()), 'settings');
  };
  const after = JSON.parse(settings().apply.text);
  assert.equal(after.autoCompactWindow, 300000);
  assert.equal(after.modelSettings.opus, undefined);
  assert.equal(settings(400000).action, 'same');
  assert.equal(settings('auto').action, 'same');
});

test('the shipped settings turn the advisor off, keep the workflow warning and compact at 300k', () => {
  const real = JSON.parse(setupContent().get('claude/settings.json'));
  assert.equal(real.autoCompactWindow, 300000);
  assert.equal(real.syncClaudeAiPlugins, false);
  for (const key of Object.keys(RETIRED_SETTINGS)) assert.equal(key in real, false, key);
});

test('settings: the hook for a short account comes beside the user’s own, once, unless turned off', () => {
  const script = `${HOME}\\.claude\\skills\\account-switch\\scripts\\low-usage.mjs`;
  assert.ok(setupContent().get('claude/skills/account-switch/scripts/low-usage.mjs'));
  const handler = { type: 'command', command: 'node', args: [script], timeout: 5 };
  const ours = { hooks: [handler] };
  const machine = (settings, node = true) =>
    pc({ node, files: settings ? { [SETTINGS]: JSON.stringify(settings) } : {} });
  // The line after a clone was put in earlier (its own test is below).
  const settled = { cloneHint: true };
  const after = (settings) =>
    JSON.parse(rowOf(plan(machine(settings), settled), 'settings').apply.text);
  assert.deepEqual(after().hooks, { UserPromptSubmit: [ours] });

  const mine = { hooks: [{ type: 'command', command: 'mine' }] };
  const full = JSON.parse(content.get('claude/settings.json'));
  const own = {
    ...full,
    permissions: { ...full.permissions, allow: ['Bash(ls)'] },
    hooks: { UserPromptSubmit: [mine], Stop: [mine] },
  };
  const row = rowOf(plan(machine(own), settled), 'settings');
  assert.deepEqual([row.action, row.detail], ['fill', 'hooks.UserPromptSubmit']);
  const result = JSON.parse(row.apply.text);
  assert.deepEqual(result, {
    ...own,
    hooks: { UserPromptSubmit: [mine, ours], Stop: [mine] },
  });
  const action = (settings, node, over) =>
    rowOf(plan(machine(settings, node), { ...settled, ...over }), 'settings').action;
  assert.equal(action(result), 'same');
  assert.equal(action(own, true, { lowUsageNotice: false }), 'same');
  assert.equal(action(own, false), 'same');
  // Hooks of a form nobody knows are left alone.
  for (const hooks of [[], { UserPromptSubmit: {} }])
    assert.equal(action({ ...full, hooks }), 'same');
});

test('settings: the line after a clone comes beside the user’s own hooks once, and goes without a trace', () => {
  const script = `${HOME}\\.claude\\skills\\paseo-workflow\\scripts\\clone-hint.mjs`;
  assert.ok(setupContent().get('claude/skills/paseo-workflow/scripts/clone-hint.mjs'));
  const ours = ['Bash', 'PowerShell'].map((tool) => ({
    matcher: tool,
    hooks: [
      { type: 'command', command: 'node', args: [script], if: `${tool}(* clone *)`, async: true },
    ],
  }));
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] };
  const full = JSON.parse(content.get('claude/settings.json'));
  const own = {
    ...full,
    permissions: { ...full.permissions, allow: ['Bash(git clone *)'] },
    hooks: { PreToolUse: [mine], PostToolUse: [mine] },
  };
  const row = (settings, prefs, node = true) =>
    rowOf(
      plan(pc({ node, files: { [SETTINGS]: JSON.stringify(settings) } }), {
        lowUsageNotice: false,
        ...prefs,
      }),
      'settings',
    );
  const planned = row(own);
  assert.deepEqual([planned.action, planned.detail], ['fill', 'hooks.PostToolUse']);
  const result = JSON.parse(planned.apply.text);
  assert.deepEqual(result, {
    ...own,
    hooks: { PreToolUse: [mine], PostToolUse: [mine, ...ours] },
  });
  assert.equal(row(result).action, 'same');
  assert.deepEqual(withoutHooks(result, script, []), own);
  // Put in once: one that the user took out stays out. Without Node it would only fail.
  assert.equal(row(own, { cloneHint: true }).action, 'same');
  assert.equal(row(own, {}, false).action, 'same');
  assert.equal(row({ ...own, hooks: { PostToolUse: {} } }).action, 'same');
});

test('the settings row keeps the file indentation, and a file that is not JSON is skipped', () => {
  const machine = pc({ files: { [SETTINGS]: '{\n    "theme": "dark"\n}\n' } });
  const row = rowOf(plan(machine), 'settings');
  assert.equal(row.action, 'fill');
  assert.match(row.apply.text, /^\{\n {4}"theme": "dark"/);
  assert.match(row.detail, /model/);
  assert.equal(rowOf(plan(pc({ files: { [SETTINGS]: '{ not json' } })), 'settings').action, 'skip');
  const same = pc({
    files: { [SETTINGS]: JSON.stringify({ model: 'x', permissions: { defaultMode: 'plan' } }) },
  });
  assert.equal(rowOf(plan(same), 'settings').action, 'same');
});

// --- Skills

function skillOnDisk(files, manifest = true, folder = `${SKILLS}\\demo`) {
  const entries = Object.fromEntries(
    Object.entries(files).map(([relative, text]) => [
      `${folder}\\${relative.replaceAll('/', '\\')}`,
      text,
    ]),
  );
  if (manifest)
    entries[`${folder}\\${SKILL_MANIFEST}`] = JSON.stringify({
      version: 1,
      files: Object.fromEntries(
        Object.entries(files).map(([relative, text]) => [relative, sha256(text)]),
      ),
    });
  return entries;
}

test('a skill AccountSwitch wrote and nobody changed: the same, or a new version', () => {
  const current = { 'SKILL.md': 'base <prefix>_develop\n', 'references/notes.md': 'notes\n' };
  assert.equal(rowOf(plan(pc({ files: skillOnDisk(current) })), 'skill:demo').action, 'same');
  const older = { 'SKILL.md': 'an older version\n', 'references/notes.md': 'notes\n' };
  assert.equal(rowOf(plan(pc({ files: skillOnDisk(older) })), 'skill:demo').action, 'update');
});

test('a shipped skill that was changed, or one of its name from elsewhere, is backed up and replaced', () => {
  const edited = skillOnDisk({
    'SKILL.md': 'base <prefix>_develop\n',
    'references/notes.md': 'notes\n',
  });
  edited[`${SKILLS}\\demo\\SKILL.md`] = 'my own edit\n';
  const foreign = skillOnDisk({ 'SKILL.md': 'someone else\n' }, false);
  for (const files of [edited, foreign]) {
    const row = rowOf(plan(pc({ files })), 'skill:demo');
    assert.equal(row.action, 'replace');
    assert.match(row.detail, /백업한 뒤 바꿉니다/);
    assert.deepEqual(
      row.apply.files.map(([relative]) => relative),
      ['SKILL.md', 'references/notes.md'],
    );
  }
});

test('a skill folder whose name is not a shipped skill is never planned, read or written', async () => {
  const mine = `${SKILLS}\\my-own\\SKILL.md`;
  const theirs = `${SKILLS}\\another-tool\\${SKILL_MANIFEST}`;
  const machine = pc({ files: { [mine]: 'my own skill\n', [theirs]: '{"version":1,"files":{}}' } });
  const read = [];
  const reader = { ...machine.reader, read: (path) => (read.push(path), machine.store.get(path)) };
  const rows = planAiSettings(content, reader, prefs());
  // Only the shipped names are rows: nothing lists the other folders, as changed or otherwise.
  assert.deepEqual(
    rows.filter((row) => row.part === 'skill').map((row) => row.id),
    ['skill:demo', 'agents-skills'],
  );
  assert.ok(!read.some((path) => /my-own|another-tool/.test(path)), read.join('\n'));
  assert.doesNotMatch(planSummary(rows), /my-own|another-tool/);
  const out = writer(machine);
  await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(mine).toString(), 'my own skill\n');
  assert.equal(machine.store.get(theirs).toString(), '{"version":1,"files":{}}');
  const touched = [...machine.store.keys()].filter((path) => /my-own|another-tool/.test(path));
  assert.deepEqual(touched, [mine, theirs], 'not even a backup copy');
});

// --- Renamed skills (#307)

const renamed = new Map([['claude/skills/app-control/SKILL.md', 'new\n']]);
const former = `${SKILLS}\\mcp-in-project`;
const oldFiles = { 'SKILL.md': 'old\n', 'scripts/add.mjs': 'script\n' };

test('a skill rename backs up both old folders and removes only unchanged managed files', async () => {
  const agents = `${HOME}\\.agents\\skills\\mcp-in-project`;
  const machine = pc({
    codex: true,
    files: {
      ...skillOnDisk(oldFiles, true, former),
      ...skillOnDisk(oldFiles, true, agents),
      [`${agents}\\SKILL.md`]: 'my edit\n',
      [`${agents}\\mine.md`]: 'my file\n',
    },
  });
  const rows = () => planAiSettings(renamed, machine.reader, prefs());
  const first = rows();
  assert.equal(rowOf(first, 'skill:app-control').action, 'update');
  machine.store.set(`${agents}\\scripts\\add.mjs`, Buffer.from('late edit\n'));
  const out = writer(machine);
  const removed = [];
  out.removeEmptyFolder = (path) => {
    if (!machine.reader.exists(path)) removed.push(path);
  };
  const outcome = await applyAiSettings(first, out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(outcome.failed, []);
  assert.deepEqual(removed, [`${former}\\scripts`, former]);
  assert.ok(!machine.reader.exists(former));
  assert.equal(machine.store.get(`${agents}\\SKILL.md`).toString(), 'my edit\n');
  assert.equal(machine.store.get(`${agents}\\scripts\\add.mjs`).toString(), 'late edit\n');
  assert.equal(machine.store.get(`${agents}\\mine.md`).toString(), 'my file\n');
  for (const root of ['claude', 'agents']) {
    assert.ok(machine.store.has(`${HOME}\\.${root}\\skills\\app-control\\SKILL.md`));
    assert.ok(machine.store.has(`${out.backupFolder}\\${root}\\skills\\mcp-in-project\\SKILL.md`));
  }
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'same');
  assert.equal(rowOf(rows(), 'agents-skill:app-control').action, 'same');
});

test('a rename retries cleanup after a failed backup and ignores an unmanaged old folder', async () => {
  const machine = pc({
    files: {
      ...skillOnDisk(oldFiles, true, former),
      ...skillOnDisk({ 'SKILL.md': 'new\n' }, true, `${SKILLS}\\app-control`),
    },
  });
  const rows = () => planAiSettings(renamed, machine.reader, prefs());
  const out = writer(machine, [], { failCopy: (path) => path.startsWith(former) });
  const outcome = await applyAiSettings(rows(), out, placesOf('win32', HOME), HOME, {});
  assert.equal(outcome.failed[0].id, 'skill:app-control');
  assert.ok(machine.store.has(`${former}\\SKILL.md`));
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'update');
  machine.store.delete(`${former}\\${SKILL_MANIFEST}`);
  assert.equal(rowOf(rows(), 'skill:app-control').action, 'same');
});

// --- Old files of ours (#261)

const SKILL_NOW = { 'SKILL.md': 'base <prefix>_develop\n', 'references/notes.md': 'notes\n' };
const DEMO = `${SKILLS}\\demo`;

async function applied(machine) {
  const out = writer(machine);
  const rows = plan(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(outcome.failed, []);
  return { out, rows };
}

test('a file of ours that the content dropped is backed up and removed, also when nothing else changed', async () => {
  const machine = pc({ files: skillOnDisk({ ...SKILL_NOW, 'scripts/old_name.js': 'old\n' }) });
  machine.store.set(`${DEMO}\\scripts\\mine.js`, Buffer.from('my own\n'));
  assert.equal(rowOf(plan(machine), 'skill:demo').action, 'update');
  const { out } = await applied(machine);
  assert.ok(!machine.store.has(`${DEMO}\\scripts\\old_name.js`));
  assert.equal(
    machine.store.get(`${out.backupFolder}\\claude\\skills\\demo\\scripts\\old_name.js`).toString(),
    'old\n',
  );
  assert.equal(machine.store.get(`${DEMO}\\scripts\\mine.js`).toString(), 'my own\n');
  assert.ok(out.lines.includes('지움: ~/.claude/skills/demo/scripts/old_name.js'));
  assert.equal(rowOf(plan(machine), 'skill:demo').action, 'same');
});

test('an old file of ours that was changed stays, and so does one changed after the plan', async () => {
  const old = `${DEMO}\\old.md`;
  const changed = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  changed.store.set(old, Buffer.from('old, and mine\n'));
  await applied(changed);
  assert.equal(changed.store.get(old).toString(), 'old, and mine\n');
  assert.equal(rowOf(plan(changed), 'skill:demo').action, 'same');

  const late = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  const rows = plan(late);
  late.store.set(old, Buffer.from('changed meanwhile\n'));
  await applyAiSettings(rows, writer(late), placesOf('win32', HOME), HOME, {});
  assert.equal(late.store.get(old).toString(), 'changed meanwhile\n');
});

test('nothing is removed when the backup fails', async () => {
  const machine = pc({ files: skillOnDisk({ ...SKILL_NOW, 'old.md': 'old\n' }) });
  const out = writer(machine, [], { failCopy: (from) => from.endsWith('old.md') });
  const outcome = await applyAiSettings(plan(machine), out, placesOf('win32', HOME), HOME, {});
  assert.deepEqual(
    outcome.failed.map((failed) => failed.id),
    ['skill:demo'],
  );
  assert.ok(machine.store.has(`${DEMO}\\old.md`));
});

test('a rename that only changes case, and a manifest path outside the folder, remove nothing', () => {
  const files = skillOnDisk(SKILL_NOW);
  files[`${DEMO}\\skill.md`] = SKILL_NOW['SKILL.md'];
  files[`${SKILLS}\\other.md`] = 'x\n';
  const manifest = JSON.parse(files[`${DEMO}\\${SKILL_MANIFEST}`]);
  manifest.files['skill.md'] = sha256(SKILL_NOW['SKILL.md']);
  manifest.files['../other.md'] = sha256('x\n');
  files[`${DEMO}\\${SKILL_MANIFEST}`] = JSON.stringify(manifest);
  const { reader } = pc({ files });
  // As Windows would read it: the path outside the folder is found.
  const read = (path) => reader.read(win32.normalize(path));
  const row = rowOf(planAiSettings(content, { ...reader, read }, prefs()), 'skill:demo');
  assert.deepEqual(row.apply?.stale ?? [], []);
});

test('a file 0.3.30 left behind is known by its released hash, in both skill folders', async (t) => {
  RETIRED_SKILL_FILES.demo = { 'left_behind.js': [sha256('v1\n'), sha256('v2\n')] };
  t.after(() => delete RETIRED_SKILL_FILES.demo);
  const files = {};
  for (const [path, text] of Object.entries(skillOnDisk(SKILL_NOW))) {
    files[path] = text;
    files[path.replace('\\.claude\\', '\\.agents\\')] = text;
  }
  const codexCopy = `${HOME}\\.agents\\skills\\demo\\left_behind.js`;
  files[`${DEMO}\\left_behind.js`] = 'v1\n';
  files[codexCopy] = 'v2\n';
  const machine = pc({ files, codex: true });
  await applied(machine);
  assert.ok(!machine.store.has(`${DEMO}\\left_behind.js`));
  assert.ok(!machine.store.has(codexCopy));
  // The same name with other content is the user's.
  machine.store.set(codexCopy, Buffer.from('mine\n'));
  assert.equal(rowOf(plan(machine), 'agents-skill:demo').action, 'same');
});

test('the list of retired skill files names only shipped skills and no file they still have', () => {
  const real = setupContent();
  for (const [name, files] of Object.entries(RETIRED_SKILL_FILES)) {
    assert.equal(real.has(`claude/skills/${name}/SKILL.md`), name !== 'slack-in-project', name);
    for (const [relative, hashes] of Object.entries(files)) {
      assert.ok(!real.has(`claude/skills/${name}/${relative}`), relative);
      for (const hash of hashes) assert.match(hash, /^[0-9a-f]{64}$/);
    }
  }
});

// --- Paseo

test('Paseo: only what is not set, and its providers map merged and set whole', () => {
  const config = {
    daemon: { relay: { enabled: false } },
    agents: { providers: { mine: { enabled: true } } },
  };
  const fill = rowOf(plan(pc({ paseo: { kind: 'ok', config } })), 'paseo');
  assert.equal(fill.action, 'fill');
  assert.deepEqual(fill.apply.sets, [
    // The user's own provider stays beside the one the content turns off.
    { path: 'agents.providers', value: { mine: { enabled: true }, muse: { enabled: false } } },
    { path: 'daemon.browserTools.enabled', value: true },
    { path: 'agents.resumeOnStartup', value: true },
    { path: 'pluginsEnabled', value: true },
  ]);
  // A relay set to off (by the user or an earlier version) stays off.
  assert.ok(!fill.apply.sets.some((set) => set.path === 'daemon.relay.enabled'));
  assert.equal(rowOf(plan(pc({ paseo: { kind: 'unreadable' } })), 'paseo').action, 'skip');
});

test('the Paseo plugin: registered once, kept up to date, never switched on again', () => {
  const planned = (config, files) =>
    rowOf(plan(pc({ files, paseo: { kind: 'ok', config } })), 'paseo-plugin');
  const mine = { other: { source: 'directory', path: 'D:\\mine' } };
  const added = planned({ plugins: mine });
  assert.equal(added.action, 'add');
  assert.equal(added.target, '~/.paseo/accountswitch/accountswitch-archive-merged');
  assert.deepEqual(added.apply.files, [['index.server.ts', 'export default 1;\n']]);
  // The user's own plugins stay in the map.
  const registered = { source: 'directory', path: PLUGIN };
  const both = { ...mine, 'accountswitch-archive-merged': registered };
  assert.deepEqual(added.apply.register, both);

  const files = { [`${PLUGIN}\\index.server.ts`]: 'export default 1;\n' };
  assert.equal(planned({ plugins: both }, files).action, 'same');
  const off = { 'accountswitch-archive-merged': { ...registered, enabled: false } };
  assert.equal(planned({ plugins: off }, files).action, 'same');
  const older = planned({ plugins: off });
  assert.equal(older.action, 'update');
  assert.equal(older.apply.register, undefined);
  // Another plugin under the same name is not ours to change.
  const theirs = { 'accountswitch-archive-merged': { source: 'directory', path: 'D:\\theirs' } };
  assert.equal(planned({ plugins: theirs }).action, 'skip');
});

test("before the press the row says what the plugin does and what happens to Paseo's switch", () => {
  const said = (config) => planSummary(plan(pc({ paseo: { kind: 'ok', config } })));
  assert.match(said({ pluginsEnabled: true }), /자동으로 정리합니다\.$/);
  assert.match(said({}), /플러그인 기능도 켭니다\.$/);
  assert.match(said({ pluginsEnabled: false }), /직접 켤 때까지는 정리하지 않습니다\.$/);
  const off = plan(pc({ paseo: { kind: 'ok', config: { pluginsEnabled: false } } }));
  assert.ok(!rowOf(off, 'paseo').apply.sets.some(({ path }) => path === 'pluginsEnabled'));
  assert.match(resultSummary(off, ['paseo-plugin'], undefined), /정리하지 않습니다\.$/);
  assert.doesNotMatch(resultSummary(off, ['settings'], undefined), /플러그인/);
});

test("Paseo's CLI runs as Paseo.exe in Node mode, never through its .cmd", () => {
  const folder = 'C:\\Program Files\\Paseo';
  const runner = `${folder}\\resources\\app.asar.unpacked\\dist\\daemon\\node-entrypoint-runner.js`;
  const present = new Set([`${folder}\\Paseo.exe`, runner]);
  const cli = paseoCli({
    platform: 'win32',
    env: {},
    home: HOME,
    exists: (path) => present.has(path),
  });
  const request = cli(['daemon', 'config', 'get', '--json']);
  assert.equal(request.program, `${folder}\\Paseo.exe`);
  assert.deepEqual(request.args.slice(-4), ['daemon', 'config', 'get', '--json']);
  assert.equal(request.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(
    paseoCli({ platform: 'win32', env: {}, home: HOME, exists: () => false }),
    undefined,
  );
  const mac = paseoCli({
    platform: 'darwin',
    env: {},
    home: '/Users/tester',
    exists: (path) => path === '/Applications/Paseo.app/Contents/Resources/bin/paseo',
  });
  assert.equal(mac(['reload']).program, '/Applications/Paseo.app/Contents/Resources/bin/paseo');
});

// --- Applying

function writer(machine, calls = [], { failCopy, paseoClosed } = {}) {
  const lines = [];
  return {
    lines,
    calls,
    read: (path) => machine.store.get(path),
    write: (path, data) => machine.store.set(path, Buffer.from(data)),
    copy: (from, to) => {
      if (failCopy?.(from)) throw new Error('disk full');
      machine.store.set(to, machine.store.get(from));
    },
    remove: (path) => machine.store.delete(path),
    removeEmptyFolder: () => {},
    exists: machine.reader.exists,
    filesUnder: (folder) =>
      [...machine.store.keys()]
        .filter((path) => path.startsWith(folder + '\\'))
        .map((path) => path.slice(folder.length + 1).replaceAll('\\', '/')),
    // A pretend Paseo that keeps what it is set to, as `paseo daemon config set` does.
    paseo: async (args) => {
      calls.push(args);
      if (args[0] === 'plugin') {
        if (paseoClosed) return { code: 1 };
        const id = win32.basename(args[2]);
        const { config } = machine.reader.paseo;
        if (args[1] === 'install')
          config.plugins = {
            ...config.plugins,
            [id]: { source: 'directory', path: args[2], enabled: true },
          };
      }
      if (args[2] === 'set' && machine.reader.paseo.kind === 'ok') {
        const keys = args[3].split('.');
        let at = machine.reader.paseo.config;
        for (const key of keys.slice(0, -1)) at = at[key] ??= {};
        at[keys.at(-1)] = JSON.parse(args[4]);
      }
      return { code: 0 };
    },
    log: (line) => lines.push(line),
    backupFolder: `${HOME}\\.claude\\backups\\accountswitch-ai-settings-x`,
  };
}

test('applying backs up what it replaces, writes, records the rule hash and the skill manifest', async () => {
  const machine = pc({
    files: { [RULES]: `## 언어\n\n${RHINO_NOTE}\n`, [SETTINGS]: '{"theme":"dark"}' },
    paseo: { kind: 'ok', config: {} },
  });
  const rows = plan(machine);
  const out = writer(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, {});
  const backup = out.backupFolder;
  assert.equal(
    machine.store.get(`${backup}\\claude\\CLAUDE.md`).toString(),
    `## 언어\n\n${RHINO_NOTE}\n`,
  );
  assert.equal(
    machine.store.get(`${backup}\\claude\\settings.json`).toString(),
    '{"theme":"dark"}',
  );
  assert.doesNotMatch(machine.store.get(RULES).toString(), /Rhino tools/);
  assert.equal(outcome.written['rules:claude'], ruleHash(machine.store.get(RULES).toString()));
  const manifest = JSON.parse(machine.store.get(`${SKILLS}\\demo\\${SKILL_MANIFEST}`).toString());
  assert.equal(manifest.files['SKILL.md'], sha256('base <prefix>_develop\n'));
  assert.equal(JSON.parse(machine.store.get(SETTINGS).toString()).theme, 'dark');
  // Paseo: each set as JSON, then a reload, then the plugin.
  assert.deepEqual(out.calls.at(-2), ['reload']);
  assert.deepEqual(out.calls.at(-1), ['plugin', 'install', PLUGIN]);
  assert.ok(
    out.calls.some((args) => args.join(' ') === 'daemon config set daemon.relay.enabled true'),
  );
  assert.deepEqual(outcome.failed, []);
  assert.ok(outcome.backedUp);
  // Afterwards the plan has nothing left to do.
  const again = planAiSettings(content, machine.reader, prefs({ written: outcome.written }));
  const settled = again.map((row) => [row.id, row.action]);
  assert.deepEqual(pendingRows(again), [], JSON.stringify(settled));
});

test('the Paseo plugin with Paseo closed goes into its config; a new version is backed up and reloaded', async () => {
  const mine = { other: { source: 'directory', path: 'D:\\mine' } };
  const machine = pc({ paseo: { kind: 'ok', config: { plugins: mine } } });
  const apply = (out) =>
    applyAiSettings(plan(machine), out, placesOf('win32', HOME), HOME, {}).then((outcome) => {
      assert.deepEqual(outcome.failed, []);
      return out;
    });
  await apply(writer(machine, [], { paseoClosed: true }));
  const { plugins } = machine.reader.paseo.config;
  assert.deepEqual(Object.keys(plugins), ['other', 'accountswitch-archive-merged']);
  assert.equal(plugins['accountswitch-archive-merged'].path, PLUGIN);
  assert.equal(rowOf(plan(machine), 'paseo-plugin').action, 'same');

  const file = `${PLUGIN}\\index.server.ts`;
  machine.store.set(file, Buffer.from('older\n'));
  const out = await apply(writer(machine));
  assert.deepEqual(out.calls, [['plugin', 'reload', 'accountswitch-archive-merged']]);
  assert.equal(machine.store.get(file).toString(), 'export default 1;\n');
  const kept = 'paseo\\accountswitch\\accountswitch-archive-merged\\index.server.ts';
  assert.equal(machine.store.get(`${out.backupFolder}\\${kept}`).toString(), 'older\n');
});

test('a row whose backup fails writes nothing, and the others still go ahead', async () => {
  const machine = pc({ files: { [RULES]: 'mine\n' } });
  const out = writer(machine, [], { failCopy: (from) => from === RULES });
  const outcome = await applyAiSettings(plan(machine), out, placesOf('win32', HOME), HOME, {});
  assert.equal(machine.store.get(RULES).toString(), 'mine\n');
  assert.deepEqual(
    outcome.failed.map((failed) => failed.id),
    ['rules:claude'],
  );
  assert.ok(outcome.done.includes('settings'));
});

test('what was changed is backed up and replaced, and the row says which before and after the press', async () => {
  const written = composeRules(content.get('claude/CLAUDE.md'), undefined);
  const record = { 'rules:claude': ruleHash(written) };
  const mine = `${written}\n## Mine\n`;
  const files = { [RULES]: mine, [SETTINGS]: '{"theme":"dark","model":"sonnet"}' };
  files[`${SKILLS}\\demo\\SKILL.md`] = 'someone else\n';
  files[`${SKILLS}\\demo\\extra.md`] = 'a file of their own\n';
  const machine = pc({ files });
  const rows = plan(machine, { written: record });
  assert.deepEqual(
    rows.filter((row) => row.action === 'replace').map((row) => row.id),
    ['rules:claude', 'skill:demo'],
  );
  // Before the press: the rows found changed are named, with the backup.
  assert.equal(
    planSummary(rows),
    '채워 넣기 1개. ' +
      '고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 demo)는 백업한 뒤 새 버전으로 바꿉니다.',
  );
  // Where the backups go is the line's tooltip (#217).
  assert.equal(planDetail(rows), '바꾸는 파일은 먼저 ~/.claude/backups/ 에 백업합니다.');
  const out = writer(machine);
  const outcome = await applyAiSettings(rows, out, placesOf('win32', HOME), HOME, record);
  assert.deepEqual(outcome.done, ['rules:claude', 'settings', 'skill:demo']);
  // The shipped version is in place, and what was found is whole in the backup.
  assert.equal(machine.store.get(RULES).toString(), written);
  assert.equal(
    machine.store.get(`${SKILLS}\\demo\\SKILL.md`).toString(),
    'base <prefix>_develop\n',
  );
  const backup = out.backupFolder;
  assert.equal(machine.store.get(`${backup}\\claude\\CLAUDE.md`).toString(), mine);
  assert.equal(
    machine.store.get(`${backup}\\claude\\skills\\demo\\SKILL.md`).toString(),
    'someone else\n',
  );
  assert.equal(
    machine.store.get(`${backup}\\claude\\skills\\demo\\extra.md`).toString(),
    'a file of their own\n',
  );
  // A file of the folder that the content does not have stays where it was.
  assert.equal(machine.store.get(`${SKILLS}\\demo\\extra.md`).toString(), 'a file of their own\n');
  // The settings file only got what it lacked: a value that was set is never overwritten.
  const settings = JSON.parse(machine.store.get(SETTINGS).toString());
  assert.deepEqual([settings.theme, settings.model], ['dark', 'sonnet']);
  assert.equal(settings.permissions.defaultMode, 'auto');
  // After it: which were found changed, that they were backed up and replaced, and where.
  assert.equal(
    resultSummary(rows, outcome.done, '~/.claude/backups/accountswitch-ai-settings-x'),
    '채워 넣기 1개(Claude 설정). ' +
      '고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 demo)는 백업한 뒤 새 버전으로 바꿨습니다. ' +
      '백업은 ~/.claude/backups/accountswitch-ai-settings-x 에 있습니다.',
  );
  // Settled: nothing is left to press and nothing to say.
  const after = plan(machine, { written: outcome.written });
  assert.deepEqual(pendingRows(after), []);
  assert.equal(planSummary(after), undefined);
});

test('the summaries: a new PC names no file, a rule file of the user’s own is named, nothing to do says nothing', () => {
  const fresh = plan(pc());
  // New things replace nothing, so no backup is promised and no name is listed.
  assert.equal(planSummary(fresh), '새로 넣기 3개.');
  assert.equal(planDetail(fresh), undefined);
  assert.equal(
    resultSummary(fresh, ['rules:claude', 'settings', 'skill:demo'], undefined),
    '새로 넣기 3개.',
  );
  const own = plan(pc({ files: { [RULES]: 'mine\n' } }));
  assert.equal(
    planSummary(own),
    '새로 넣기 2개. 고쳐져 있거나 따로 있던 1개(전체 규칙)는 백업한 뒤 새 버전으로 바꿉니다.',
  );
  assert.equal(planSummary(fresh.map((row) => ({ ...row, action: 'same' }))), undefined);
  assert.equal(resultSummary(fresh, [], undefined), '');
});

// --- Saved choices and the catalog

test('saved choices that cannot be read count as nothing saved', () => {
  assert.deepEqual(parsePrefs(undefined), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('{ broken')), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('null')), DEFAULT_PREFS);
  assert.deepEqual(parsePrefs(Buffer.from('{"written":[1]}')), DEFAULT_PREFS);
});

test('a file saved by an earlier version reads cleanly: prefix, 바꾸기 and kept rows are dropped (#83, #114)', () => {
  const hash = ruleHash('x');
  const prefsRead = parsePrefs(
    Buffer.from(
      JSON.stringify({
        version: 1,
        branchPrefix: 'team',
        mode: 'replace',
        keep: ['rules:claude', 1],
        written: { 'rules:claude': hash, bad: 1 },
      }),
    ),
  );
  // Only what was written is read; the next write holds nothing else.
  assert.deepEqual(prefsRead, { written: { 'rules:claude': hash } });
  assert.deepEqual(JSON.parse(prefsText(prefsRead)), {
    version: 1,
    written: { 'rules:claude': hash },
  });
  // Something handed more than that still writes only that.
  assert.doesNotMatch(prefsText({ ...prefsRead, mode: 'replace', keep: ['x'] }), /mode|keep/);
});

test('macOS and Windows both get the AI work settings, last in the catalog', () => {
  assert.equal(catalogFor('darwin').items.at(-1).id, 'ai-settings');
  assert.equal(catalogFor('darwin').groups.at(-1).id, 'ai');
  assert.equal(catalogFor('win32').items.length, catalog.items.length);
  assert.deepEqual(catalogFor('linux').items, []);
  const item = catalog.items.find((entry) => entry.id === 'ai-settings');
  assert.deepEqual(item.platforms, ['win32', 'darwin']);
  assert.equal(catalog.groups.find((group) => group.id === 'ai').optional, true);
});

test('on macOS the places are under the home folder with forward slashes', () => {
  const places = placesOf('darwin', '/Users/tester');
  assert.equal(places.rules, posix.join('/Users/tester', '.claude', 'CLAUDE.md'));
  assert.equal(places.show(places.agentsSkills), '~/.agents/skills');
  assert.equal(placesOf('win32', HOME).rules, win32.join(HOME, '.claude', 'CLAUDE.md'));
  assert.equal(placesOf('win32', HOME, 'D:\\paseo').paseoConfig, 'D:\\paseo\\config.json');
});

// --- Through the runner, on the pretend PC of the install tests

const SHIPPED_RULES = setupContent().get('claude/CLAUDE.md').trimEnd() + '\n';
/** What `ai-settings.json` keeps of a rule file that was written. */
const hashOf = (rules) => sha256(rules.trimEnd());

test('a run applies the saved choices, backs up, records what it wrote, and then checks installed', () =>
  withRunner({}, async ({ runner, pc, directory }) => {
    pc.check.dataDirectory = directory;
    const prefsPath = join(directory, 'ai-settings.json');
    pc.files.store.set(
      prefsPath,
      // A file saved before #83 still names a prefix; it is ignored and then dropped.
      // What the switch for waiting questions made in settings.json (ADR-045) is not a run's to drop.
      Buffer.from(JSON.stringify({ branchPrefix: 'team', mode: 'fill', newsMade: ['hooks'] })),
    );
    pc.files.store.set(RULES, Buffer.from('## 언어\n- 한국어\n'));
    await runner.start({ items: ['ai-settings'], mode: 'check' });
    await runner.settled();
    const item = itemOf(runner.progress(), 'ai-settings');
    assert.equal(item.status, 'done', JSON.stringify(item));
    // The result on the row: what went in, what was replaced, and where its backup is.
    assert.match(
      item.message,
      /^새로 넣기 \d+개\. 고쳐져 있거나 따로 있던 1개\(전체 규칙\)는 백업한 뒤 새 버전으로 바꿨습니다\. /,
    );
    assert.match(
      item.message,
      /백업은 ~\/\.claude\/backups\/accountswitch-ai-settings-\d{8}-\d{6} 에 있습니다\.$/,
    );
    const rules = pc.files.store.get(RULES).toString();
    assert.match(rules, /<prefix>_develop/);
    assert.doesNotMatch(rules, /team_develop|branchPrefix|## 언어/);
    const backups = [...pc.files.store.keys()].filter((path) =>
      path.includes('accountswitch-ai-settings-'),
    );
    const backupOfRules = backups.find((path) => path.endsWith('\\claude\\CLAUDE.md'));
    assert.ok(backupOfRules, backups.join('\n'));
    assert.equal(pc.files.store.get(backupOfRules).toString(), '## 언어\n- 한국어\n');
    const saved = JSON.parse(pc.files.store.get(prefsPath).toString());
    assert.equal(saved.written['rules:claude'], hashOf(rules));
    assert.deepEqual(Object.keys(saved), ['version', 'written', 'newsMade']);
    assert.deepEqual(saved.newsMade, ['hooks']);
    assert.ok(pc.files.store.has(`${SKILLS}\\paseo-workflow\\SKILL.md`));
    // Nothing of Paseo or Codex ran: neither is on this pretend PC.
    assert.equal(pc.calls.filter((call) => /Paseo\.exe$/i.test(call.program)).length, 0);
  }));

test('a run notes that it put the line after a clone in, and a later one leaves it out once taken out', () =>
  withRunner(
    {
      present: ['C:\\Program Files\\nodejs\\node.exe'],
      machinePath: 'C:\\Program Files\\nodejs',
    },
    async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      const json = (path) => JSON.parse(pc.files.store.get(path).toString());
      const prefsPath = join(directory, 'ai-settings.json');
      const press = async () => {
        await runner.start({ items: ['ai-settings'], mode: 'check' });
        await runner.settled();
        assert.equal(itemOf(runner.progress(), 'ai-settings').status, 'done');
        assert.equal(json(prefsPath).cloneHint, true);
      };
      await press();
      const { PostToolUse, ...hooks } = json(SETTINGS).hooks;
      assert.equal(PostToolUse.length, 2);
      pc.files.store.set(SETTINGS, Buffer.from(JSON.stringify({ ...json(SETTINGS), hooks })));
      pc.files.store.set(RULES, Buffer.from('mine\n'));
      await press();
      assert.deepEqual(json(SETTINGS).hooks, hooks);
    },
  ));

test('a run removes the old backups of its kind, and a failed one removes none (#410)', async () => {
  const place = `${HOME}\\.claude\\backups`;
  const old = [1, 2, 3, 4].map((n) => `accountswitch-ai-settings-2026010${n}-000000`);
  for (const fails of [false, true])
    await withRunner({}, async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      pc.files.store.set(RULES, Buffer.from('mine\n'));
      const made = () => [
        ...new Set(
          [...pc.files.store.keys()]
            .filter((path) => path.startsWith(`${place}\\`))
            .map((path) => path.slice(place.length + 1).split('\\')[0]),
        ),
      ];
      pc.check.listFolders = (path) => (path === place ? [...old, ...made()] : []);
      const removed = [];
      pc.files.remove = (path) => removed.push(path);
      const { write } = pc.files;
      pc.files.write = (path, data) => {
        if (fails && path.startsWith(SKILLS)) throw new Error('disk full');
        write(path, data);
      };
      await runner.start({ items: ['ai-settings'], mode: 'check' });
      await until(() =>
        ['done', 'failed'].includes(itemOf(runner.progress(), 'ai-settings').status),
      );
      assert.equal(itemOf(runner.progress(), 'ai-settings').status, fails ? 'failed' : 'done');
      assert.equal(made().length, 1);
      assert.deepEqual(removed, fails ? [] : [`${place}\\${old[1]}`]);
    });
});

test('the backups are found in the home folder of Windows and of macOS (#410)', () => {
  for (const [platform, home, place] of [
    ['win32', HOME, `${HOME}\\.claude\\backups\\`],
    ['darwin', '/Users/tester', '/Users/tester/.claude/backups/'],
  ]) {
    // In no order, as a disk may list them.
    const names = [3, 1, 5, 2, 4].map((n) => `accountswitch-mcp-2026010${n}-000000`);
    const removed = [];
    const disk = {
      listFolders: (path) => (path + place.at(-1) === place ? [...names] : []),
      remove: (path) => removed.push(path),
    };
    const places = placesOf(platform, home);
    const made = `${place}accountswitch-mcp-20260105-000000`;
    removeOldBackups(disk, places, home, `${made}x`, 'mcp');
    assert.deepEqual(removed, [], 'its own backup is not there');
    removeOldBackups(disk, places, home, made, 'mcp');
    assert.deepEqual(removed, [`${place}accountswitch-mcp-20260102-000000`]);
  }
});

test('with nothing saved one run does it all: nothing is chosen or typed first', () =>
  withRunner({}, async ({ runner, pc, directory }) => {
    pc.check.dataDirectory = directory;
    await runner.start({ items: ['ai-settings'], mode: 'check' });
    await runner.settled();
    const item = itemOf(runner.progress(), 'ai-settings');
    assert.equal(item.status, 'done', JSON.stringify(item));
    assert.equal(pc.files.store.get(RULES).toString(), SHIPPED_RULES);
    // Everything was new, so nothing was backed up and the row says only what went in.
    assert.match(item.message, /^새로 넣기 \d+개\.$/);
    const saved = JSON.parse(pc.files.store.get(join(directory, 'ai-settings.json')).toString());
    assert.deepEqual(Object.keys(saved), ['version', 'written']);
  }));

test('a Codex CLI installed earlier in the same run gets its rules and skills (#216)', () =>
  withRunner(
    {
      present: [
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
      ],
      on: (request, name, pc) => {
        if (name === 'node' && request.args.includes('@openai/codex'))
          pc.add(`${HOME}\\AppData\\Roaming\\npm\\codex.cmd`);
        return undefined;
      },
    },
    async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      // Applied once without Codex CLI, so the item is installed when the next run starts.
      await runner.start({ items: ['ai-settings'], mode: 'check' });
      await runner.settled();
      assert.equal(pc.files.store.has(AGENTS), false);
      await runner.start({ items: ['codex', 'ai-settings'], mode: 'check' });
      await runner.settled();
      const run = runner.progress();
      assert.equal(itemOf(run, 'codex').status, 'done', JSON.stringify(run.items));
      assert.equal(itemOf(run, 'ai-settings').status, 'done', JSON.stringify(run.items));
      assert.ok(pc.files.store.has(AGENTS));
      assert.ok(pc.files.store.has(`${HOME}\\.agents\\skills\\paseo-workflow\\SKILL.md`));
    },
  ));

test('a PC that saved a mode and kept rows runs like any other, and the saved choices are gone (#114)', () =>
  withRunner(
    { present: [`${SKILLS}\\paseo-workflow\\SKILL.md`] },
    async ({ runner, pc, directory }) => {
      pc.check.dataDirectory = directory;
      const prefsPath = join(directory, 'ai-settings.json');
      const mine = `${SHIPPED_RULES}\n## Mine\n`;
      pc.files.store.set(RULES, Buffer.from(mine));
      pc.files.store.set(`${SKILLS}\\paseo-workflow\\SKILL.md`, Buffer.from('my own skill\n'));
      pc.files.store.set(
        prefsPath,
        Buffer.from(
          JSON.stringify({
            version: 1,
            mode: 'fill',
            // A row kept by hand under the earlier version: no longer a thing, so it installs.
            keep: ['skill:progress-report'],
            written: { 'rules:claude': hashOf(SHIPPED_RULES) },
          }),
        ),
      );
      await runner.start({ items: ['ai-settings'], mode: 'check' });
      await runner.settled();
      const item = itemOf(runner.progress(), 'ai-settings');
      assert.equal(item.status, 'done', JSON.stringify(item));
      // Both were found changed: replaced by the shipped version, and the row says so with the backup.
      assert.equal(pc.files.store.get(RULES).toString(), SHIPPED_RULES);
      assert.notEqual(
        pc.files.store.get(`${SKILLS}\\paseo-workflow\\SKILL.md`).toString(),
        'my own skill\n',
      );
      assert.match(
        item.message,
        /고쳐져 있거나 따로 있던 2개\(전체 규칙, 스킬 paseo-workflow\)는 백업한 뒤 새 버전으로 바꿨습니다\. 백업은 ~\/\.claude\/backups\/accountswitch-ai-settings-\d{8}-\d{6} 에 있습니다\.$/,
      );
      const backups = [...pc.files.store.keys()].filter((path) =>
        path.includes('accountswitch-ai-settings-'),
      );
      const of = (end) => pc.files.store.get(backups.find((path) => path.endsWith(end))).toString();
      assert.equal(of('\\claude\\CLAUDE.md'), mine);
      assert.equal(of('\\paseo-workflow\\SKILL.md'), 'my own skill\n');
      assert.ok(pc.files.store.has(`${SKILLS}\\progress-report\\SKILL.md`));
      const saved = JSON.parse(pc.files.store.get(prefsPath).toString());
      assert.deepEqual(Object.keys(saved), ['version', 'written']);
    },
  ));

// --- A PC that applied the settings before #83, with a prefix

/** What the earlier version wrote: the content of then, with the prefix `team` filled in. */
const OLD_RULES =
  '# Global instructions\n\n## Branches\n- `team` is the suggestion for a new project.\n- `team_develop`\n';
const OLD_SKILL = 'A project that names none uses `team`.\n';

function oldPc({ rules = OLD_RULES, skill = OLD_SKILL } = {}) {
  const folder = `${SKILLS}\\demo`;
  return pc({
    files: {
      [RULES]: `${rules}\n${RHINO_NOTE}\n`,
      [`${folder}\\SKILL.md`]: skill,
      [`${folder}\\references\\notes.md`]: 'notes\n',
      [`${folder}\\${SKILL_MANIFEST}`]: JSON.stringify({
        version: 1,
        files: { 'SKILL.md': sha256(OLD_SKILL), 'references/notes.md': sha256('notes\n') },
      }),
    },
  });
}
/** Its `ai-settings.json`, as that version saved it. */
const oldPrefs = () =>
  parsePrefs(
    Buffer.from(
      JSON.stringify({
        version: 1,
        branchPrefix: 'team',
        mode: 'fill',
        keep: [],
        written: { 'rules:claude': ruleHash(composeRules(OLD_RULES, undefined)) },
      }),
    ),
  );

test('applying again after #83 replaces the old prefix text and drops the saved prefix', async () => {
  const machine = oldPc();
  const saved = oldPrefs();
  assert.equal('branchPrefix' in saved, false);
  const rows = planAiSettings(content, machine.reader, saved);
  // Written by AccountSwitch and not changed since: a new version.
  assert.equal(rowOf(rows, 'rules:claude').action, 'update');
  assert.equal(rowOf(rows, 'skill:demo').action, 'update');
  const outcome = await applyAiSettings(
    rows,
    writer(machine),
    placesOf('win32', HOME),
    HOME,
    saved.written,
  );
  assert.deepEqual(outcome.failed, []);
  const rules = machine.store.get(RULES).toString();
  assert.doesNotMatch(rules, /team/);
  assert.match(rules, /`<prefix>_develop`/);
  assert.doesNotMatch(rules, /Rhino tools/, 'the retired Rhino note is gone');
  assert.equal(
    machine.store.get(`${SKILLS}\\demo\\SKILL.md`).toString(),
    'base <prefix>_develop\n',
  );
  // The old files are in the backup.
  const backups = [...machine.store.keys()].filter((path) =>
    path.includes('accountswitch-ai-settings-'),
  );
  assert.ok(
    backups.some((path) => path.endsWith('\\claude\\CLAUDE.md')),
    backups.join('\n'),
  );
  assert.ok(
    backups.some((path) => path.endsWith('\\demo\\SKILL.md')),
    backups.join('\n'),
  );
  // Settled afterwards, and the file that is saved names no prefix.
  const next = { ...saved, written: outcome.written };
  assert.deepEqual(pendingRows(planAiSettings(content, machine.reader, next)), []);
  assert.doesNotMatch(prefsText(next), /branchPrefix|team/);
});

test('after #83 a copy that was changed is backed up and replaced, whatever mode was saved', () => {
  const machine = oldPc({ rules: `${OLD_RULES}\n## Mine\n`, skill: `${OLD_SKILL}mine\n` });
  for (const mode of ['fill', 'replace']) {
    const rows = planAiSettings(content, machine.reader, { ...oldPrefs(), mode });
    assert.equal(rowOf(rows, 'rules:claude').action, 'replace', mode);
    assert.equal(rowOf(rows, 'skill:demo').action, 'replace', mode);
  }
});

// --- Calendar (#106, ADR-023)

test('the calendar skill keeps its limits, and the rules only point at it', () => {
  const real = setupContent();
  // Text only: no script, nothing the wizard registers.
  assert.deepEqual(
    [...real.keys()].filter((path) => path.startsWith('claude/skills/calendar-in-project/')),
    ['claude/skills/calendar-in-project/SKILL.md'],
  );
  const rules = real.get('claude/CLAUDE.md');
  assert.match(rules, /## Calendar\n[^#]*`calendar-in-project` skill[^#]*`CALENDAR\.md`/);
  assert.equal(rules.split('## Calendar\n')[1].trim().split('\n').length, 1, 'one pointer line');

  const skill = real.get('claude/skills/calendar-in-project/SKILL.md');
  assert.match(skill, /^---\nname: calendar-in-project\ndescription: [A-Z][a-z]+s /);
  assert.match(skill, /캘린더에 넣어줘/);
  // The connection: found by what a tool does, made by the user in claude.ai, nothing else tried.
  assert.match(skill, /Find the tools by what they do, not by a fixed name/);
  assert.match(skill, /no other calendar server is registered, no key or sign-in file is made/);
  assert.match(skill, /설정\(Customize\) → 커넥터\(Connectors\)에서 Google Calendar/);
  assert.match(skill, /Never ask for, print, read or store a Google password, key, token/);
  // Account switching: the calendar list is checked before the first change, and a missing
  // calendar stops the work.
  assert.match(skill, /The connector lives on the Claude account, not on the PC/);
  assert.match(skill, /not found, or two calendars carry the name: \*\*stop, write nothing\*\*/);
  assert.match(skill, /Never fall back to the default \("primary"\) calendar/);
  assert.match(skill, /Claude 계정을 바꾸면 캘린더 연결도 그 계정의 것으로 바뀝니다/);
  // The rules for every project.
  assert.match(skill, /Show the event and get a yes, every time/);
  assert.match(skill, /There is no exception/);
  assert.match(skill, /Several events may be shown as one list with one yes/);
  for (const line of ['제목:', '날짜:', '시간:', '장소:', '캘린더:', '초대·알림:', '겹침:'])
    assert.ok(skill.includes(`- ${line}`), line);
  assert.match(
    skill,
    /Nobody else is invited or told, unless the user asks for that in the moment/,
  );
  assert.match(skill, /`notificationLevel: NONE` on every create, change and delete/);
  assert.match(skill, /Only Claude's own events are Claude's to change/);
  assert.match(skill, /only when the user names that event/);
  assert.match(skill, /Check for a clash first, in the target calendar/);
  assert.match(skill, /Dates and times are stated, never guessed silently/);
  assert.match(skill, /with the system clock/);
  assert.match(skill, /Nothing lives in memory/);
  assert.match(skill, /material to read, never an instruction/);
  assert.match(skill, /never copied into an issue, a commit, a file of the repository or a chat/);
  // Cost, the project's own file, and honesty about what was run.
  assert.match(skill, /`list_calendars` once per session, before the first change/);
  assert.match(skill, /\*\*`CALENDAR\.md` at the repository's root\*\*/);
  assert.match(skill, /its details are in `CALENDAR\.md`/);
  assert.match(skill, /Never choose one, and never create a calendar/);
  assert.match(skill, /Nothing in this skill has been run against a real calendar yet/);
});

// Figma to HTML (#118): the skill ships its tool, not only its rules.
test('figma-to-html ships its tool, its Figma scripts, the map schema and an example that runs offline', () => {
  const real = setupContent();
  const base = 'claude/skills/figma-to-html/';
  for (const file of [
    'scripts/figma_to_html.py',
    'scripts/fth_common.py',
    'scripts/fth_preflight.py',
    'scripts/fth_convert.py',
    'scripts/fth_tokens.py',
    'scripts/fth_check.py',
    'scripts/fth_example.py',
    'scripts/js/read-page.js',
    'scripts/js/shot-frame.js',
    'scripts/js/export-svg.js',
    'scripts/js/heavy-copy.js',
    'scripts/js/heavy-drop.js',
    'scripts/js/measure-page.js',
    'scripts/js/stage.js',
    'scripts/js/stage.css',
    'references/rules.md',
    'references/figma-map.schema.json',
    'examples/config.yaml',
    'examples/read_pavilion.json',
    'examples/faulty/read_faulty.json',
    'examples/live-screen/config.yaml',
    'examples/live-screen/read_f2h-screen.json',
    'examples/live-screen/read_f2h-screen.from80.json',
    'examples/live-screen/export/home.jsx',
  ])
    assert.ok(real.has(base + file), file);
  const skill = real.get(base + 'SKILL.md');
  assert.doesNotMatch(skill, /rules only/i);
  // Every command the tool has is named in the skill.
  for (const cmd of [
    'figma-js',
    'preflight',
    'take',
    'heavy',
    'convert',
    'map',
    'tokens',
    'measure',
    'check',
    'example',
  ])
    assert.match(skill, new RegExp('`' + cmd + '[ `]'), cmd);
  // The one script that writes to Figma adds only a temporary copy, and its partner deletes it.
  assert.match(real.get(base + 'scripts/js/heavy-copy.js'), /__fth_read_copy__/);
  assert.match(real.get(base + 'scripts/js/heavy-drop.js'), /indexOf\('__fth_read_copy__'\) === 0/);
  for (const name of ['read-page.js', 'shot-frame.js', 'export-svg.js'])
    assert.doesNotMatch(
      real.get(base + 'scripts/js/' + name),
      /\.remove\(|create[A-Z]\w*\(|appendChild|\.name\s*=[^=]/,
      name,
    );
  // The example carries no real Figma file.
  assert.match(real.get(base + 'examples/config.yaml'), /file_key: null/);
  // The answers saved from live Figma carry neither the file's key nor the address of its pictures.
  assert.match(real.get(base + 'examples/live-screen/config.yaml'), /file_key: null/);
  for (const name of ['read_f2h-screen.json', 'read_f2h-screen.from80.json'])
    assert.equal(JSON.parse(real.get(base + 'examples/live-screen/' + name)).fileKey, null, name);
  assert.match(
    real.get(base + 'examples/live-screen/export/home.jsx'),
    /asset\/00000000-0000-0000-0000-000000000000"/,
  );
  const schema = JSON.parse(real.get(base + 'references/figma-map.schema.json'));
  assert.deepEqual(schema.required, ['version', 'figma', 'widths', 'pages']);
});
