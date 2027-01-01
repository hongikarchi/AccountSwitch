// SPEC 3.11: the AI work settings, planned against a pretend PC and applied with backups.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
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
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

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
// --- The content

test('every shipped skill has two Korean words in the first 115 description characters', () => {
  for (const [path, text] of setupContent()) {
    if (!/^claude\/skills\/[^/]+\/SKILL\.md$/.test(path)) continue;
    const description = /^description: (.*)$/m.exec(text)?.[1] ?? '';
    assert.match(description.slice(0, 115), /[가-힣]+[^가-힣]+[가-힣]+/, path);
  }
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

// --- The global rule file (whole, keeping AccountSwitch's own blocks)

// --- settings.json

// --- Skills

// --- Renamed skills (#307)

// --- Old files of ours (#261)

// --- Paseo

// --- Applying

// --- Saved choices and the catalog

test('macOS and Windows both get the AI work settings, last in the catalog', () => {
  assert.equal(catalogFor('darwin').items.at(-1).id, 'ai-settings');
  assert.equal(catalogFor('darwin').groups.at(-1).id, 'ai');
  assert.equal(catalogFor('win32').items.length, catalog.items.length);
  assert.deepEqual(catalogFor('linux').items, []);
  const item = catalog.items.find((entry) => entry.id === 'ai-settings');
  assert.deepEqual(item.platforms, ['win32', 'darwin']);
  assert.equal(catalog.groups.find((group) => group.id === 'ai').optional, true);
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
