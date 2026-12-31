// The code-manager skill's tool: the structure checker, `init`, `plan` and `apply`, and the web
// template's `design-system` command. Everything runs against real folders and real git
// repositories in the temp folder, offline (`init --offline` chooses no package versions).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupContent } from './helpers/setup-content.mjs';

const SKILL = fileURLToPath(
  new URL('../setup-content/claude/skills/code-manager/', import.meta.url),
);
const TOOL = path.join(SKILL, 'scripts', 'code-manager.mjs');
const checker = await import(
  new URL(
    '../setup-content/claude/skills/code-manager/scripts/check-structure.mjs',
    import.meta.url,
  )
);

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const FONT = 'FONT-BYTES-'.repeat(12);

function write(root, relative, text = 'x\n') {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function filesUnder(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).replace(/\\/g, '/'),
    )
    .filter((file) => !file.startsWith('.git/'))
    .sort();
}

function scratch(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-manager-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function repo(folder) {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'tester');
  git(folder, 'config', 'user.email', 'tester@example.invalid');
  return folder;
}

const commit = (folder, message = 'work') => {
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', message);
};

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

/** A web project as `init` makes it, in a git repository, committed. */
function webProject(t) {
  const root = path.join(scratch(t), 'shop');
  const made = run(os.tmpdir(), 'init', root, '--template', 'web', '--offline');
  assert.equal(made.code, 0, made.out + made.err);
  repo(root);
  commit(root, 'scaffold');
  return root;
}

const rulesOf = (root) => checker.checkStructure(root).findings.map((f) => `${f.rule}:${f.path}`);

// --- init

test('init makes the web tree, the documents and the checker, and its own check passes', (t) => {
  const root = path.join(scratch(t), 'shop');
  const made = run(os.tmpdir(), 'init', root, '--template', 'web', '--offline', '--lang', 'ko');
  assert.equal(made.code, 0, made.out + made.err);
  assert.deepEqual(filesUnder(root), [
    '.gitattributes',
    '.gitignore',
    '.prettierrc.json',
    'AGENTS.md',
    'CLAUDE.md',
    'README.md',
    'SKILLS.md',
    'docs/DESIGN.md',
    'docs/PLAN.md',
    'docs/SPEC.md',
    'docs/adr/ADR-001-folder-structure.md',
    'index.html',
    'package.json',
    'public/fonts/.gitkeep',
    'scripts/check-structure.mjs',
    'scripts/check-structure.web.json',
    'src/components/button/Button.css',
    'src/components/button/Button.test.tsx',
    'src/components/button/Button.tsx',
    'src/lib/.gitkeep',
    'src/main.tsx',
    'src/pages/Home.tsx',
    'src/tokens/tokens.css',
    'src/tokens/tokens.test.ts',
    'src/tokens/tokens.ts',
    'structure.json',
    'tests/home.test.tsx',
    'tsconfig.json',
    'vite.config.ts',
  ]);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  // Nothing left to fill in, and the names are the project's.
  for (const file of filesUnder(root)) assert.doesNotMatch(read(file), /__[A-Z_]{3,}__/, file);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'shop');
  for (const script of ['dev', 'build', 'typecheck', 'test', 'format:check', 'check:structure'])
    assert.ok(pkg.scripts[script], script);
  assert.equal(JSON.parse(read('tsconfig.json')).compilerOptions.strict, true);
  // Versions are chosen when the project is made, never frozen in the skill.
  assert.equal(pkg.dependencies, undefined);
  assert.match(made.out, /versions not chosen \(--offline\)/);
  // One set of working notes: AGENTS.md holds them, CLAUDE.md only imports them.
  assert.match(read('CLAUDE.md'), /^@AGENTS\.md$/m);
  assert.match(read('AGENTS.md'), /\| How it looks \| `docs\/DESIGN\.md` \|/);
  // The skill invents no look, and says so.
  assert.match(read('docs/DESIGN.md'), /^Design system: not set\.$/m);
  assert.match(read('src/tokens/tokens.css'), /Design system: not set/);
  assert.match(read('README.md'), /아직 설명이 없습니다/);
  assert.match(read('index.html'), /<html lang="ko">/);
  assert.match(read('.gitignore'), /^node_modules\/\n[^]*^\.scratch\/$/m);
  assert.deepEqual(JSON.parse(read('structure.json')), {
    version: 1,
    parts: [{ root: '.', template: 'web' }],
    allow: [],
  });

  // The copy in the project runs alone, as `npm run check:structure` and CI do, without git...
  const alone = spawnSync(process.execPath, ['scripts/check-structure.mjs'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(alone.status, 0, alone.stdout);
  assert.match(alone.stdout, /structure: 0 errors, 0 warnings, 29 files checked/);
  assert.match(alone.stdout, /part `\.`: the `web` template, node \(stated in structure\.json\)/);
  assert.match(alone.stdout, /note {4}Design system: not set/);
  // ...and in a git repository with a legacy project document.
  repo(root);
  write(root, 'SLACK.md');
  assert.deepEqual(rulesOf(root), []);
});

/** Runs the web template's tokens.test.ts, as it is, on the given values; what it found wrong, or ''. */
function tokensTest(t, css, tokens) {
  const root = scratch(t);
  const folder = path.join(SKILL, 'templates/web/files/src/tokens');
  const template = fs.readFileSync(path.join(folder, 'tokens.test.ts.tmpl'), 'utf8');
  const text = template
    .replace("'vitest'", "'./runner.ts'")
    .replace("'./tokens'", "'./tokens.ts'")
    .replace("'./tokens.css?raw'", "'./css.ts'");
  write(root, 'tokens.test.ts', text);
  const own = (name) => fs.readFileSync(path.join(folder, name), 'utf8');
  write(root, 'css.ts', `export default ${JSON.stringify(css ?? own('tokens.css.tmpl'))};\n`);
  write(
    root,
    'tokens.ts',
    tokens ? `export const tokens = ${JSON.stringify(tokens)};\n` : own('tokens.ts.tmpl'),
  );
  write(
    root,
    'runner.ts',
    `import assert from 'node:assert/strict';
export const test = (_name: string, run: () => void) => run();
export const expect = (got: unknown, what: string) => ({
  toBeDefined: () => assert.notEqual(got, undefined, \`\${what} is not declared\`),
  toBe: (wanted: unknown) => assert.equal(got, wanted, \`\${what}: \${got} is not \${wanted}\`),
});
`,
  );
  const result = spawnSync(process.execPath, ['tokens.test.ts'], { cwd: root, encoding: 'utf8' });
  if (result.status === 0) return '';
  return /AssertionError.*: (--.*)/.exec(result.stderr)?.[1] ?? result.stderr;
}

test("the web template's tokens test follows references and compares the base values only (#232)", (t) => {
  const css = `@import '/fonts/fonts.css';
/* a note; with { signs } and it's one quote */
:root {
  --color-blue: #1144cc;
  --color-accent: var(--color-blue);
  --color-link: var( --color-accent );
  --color-edge: var(--color-none, var(--color-link));
  --color-soft: color-mix(in srgb, var(--color-link) 20%, white);
  --color-loop: var(--color-loop);
  --space-8: 8px;
  --space-gap: var(--space-8);
  --type-body-font-family: "Made Up";
  --type-lead-font-family:
    'Made Up', system-ui,
    sans-serif;
}
:root[data-theme='dark'] {
  --color-blue: #88aaff;
  --color-accent: #99bbff;
}
@media (prefers-color-scheme: dark) {
  :root { --color-link: #aaccff }
}
@layer base { :root, [data-theme='light'] { --space-16: 16px } }
`;
  const color = {
    blue: '#1144cc',
    accent: '#1144cc',
    link: '#1144cc',
    edge: '#1144cc',
    soft: 'color-mix(in srgb, #1144cc 20%, white)',
    loop: 'var(--color-loop)',
  };
  const tokens = {
    color,
    space: { 8: 8, gap: 8, 16: 16 },
    type: {
      body: { fontFamily: 'Made Up' },
      lead: { fontFamily: "'Made Up', system-ui, sans-serif" },
    },
  };
  assert.equal(tokensTest(t, css, tokens), '');
  assert.equal(tokensTest(t), '', 'the placeholder values of the template itself');

  // A value that really differs still fails: the end of a reference, a theme's value, the unresolved text.
  const wrong = (change) => tokensTest(t, css, { color: { ...color, ...change } });
  assert.equal(wrong({ link: '#1144cd' }), '--color-link: #1144cc is not #1144cd');
  assert.equal(wrong({ blue: '#88aaff' }), '--color-blue: #1144cc is not #88aaff');
  assert.match(wrong({ accent: 'var(--color-blue)' }), /^--color-accent: #1144cc is not var/);
  assert.equal(wrong({ missing: '#000000' }), '--color-missing is not declared');
  const dark = "[data-theme='dark'] { --color-only-dark: #000000; }";
  assert.equal(
    tokensTest(t, dark, { color: { onlyDark: '#000000' } }),
    '--color-only-dark is not declared',
  );
});

test('init without a template makes the documents and the checker for any code project', (t) => {
  const root = repo(path.join(scratch(t), 'rain-stats'));
  write(root, 'pyproject.toml', '[project]\nname = "rain-stats"\n');
  write(root, 'src/rain_stats/__init__.py', '');
  write(root, 'src/rain_stats/_internal/__init__.py', '"""private"""\n');
  write(root, 'src/rain_stats/_internal/parse_rows.py');
  write(root, 'tests/test_parse_rows.py');
  // Not empty: it only says what it would add.
  const listed = run(root, 'init', '.');
  assert.equal(listed.code, 0);
  assert.match(listed.out, /would add {2}AGENTS\.md/);
  assert.match(listed.out, /nothing was written/);
  assert.ok(!fs.existsSync(path.join(root, 'AGENTS.md')));

  const made = run(root, 'init', '.', '--add');
  assert.equal(made.code, 0, made.out + made.err);
  for (const file of [
    'AGENTS.md',
    'CLAUDE.md',
    'README.md',
    'SKILLS.md',
    'docs/SPEC.md',
    'docs/PLAN.md',
    'docs/adr/ADR-001-folder-structure.md',
    'structure.json',
    'scripts/check-structure.mjs',
    '.gitignore',
  ])
    assert.ok(fs.existsSync(path.join(root, file)), file);
  // No look, no web files, no template rules.
  for (const file of ['docs/DESIGN.md', 'package.json', 'scripts/check-structure.web.json'])
    assert.ok(!fs.existsSync(path.join(root, file)), file);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /DESIGN|npm/);

  const result = checker.checkStructure(root);
  assert.deepEqual(result.findings, []);
  // Python's own names are its convention: underscores, and a private package is no leftover.
  assert.deepEqual(result.assumed, [
    "part `.`: python (stated in structure.json); no template, so the general rules and the language's usual files",
  ]);
});

test('init writes a PRD only with --prd, and the working notes point to it only then', (t) => {
  const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
  const without = path.join(scratch(t), 'rain-stats');
  assert.equal(run(os.tmpdir(), 'init', without).code, 0);
  assert.ok(!fs.existsSync(path.join(without, 'docs/PRD.md')));
  assert.doesNotMatch(read(without, 'AGENTS.md'), /PRD|__PRD/);
  assert.match(read(without, 'AGENTS.md'), /\|---\|---\|\n\| How it behaves \|/);
  // A web tree is a code layout, not a product: it does not imply a PRD.
  const web = path.join(scratch(t), 'site');
  assert.equal(run(os.tmpdir(), 'init', web, '--template', 'web', '--offline').code, 0);
  assert.ok(!fs.existsSync(path.join(web, 'docs/PRD.md')));

  const product = path.join(scratch(t), 'field-notes');
  const made = run(os.tmpdir(), 'init', product, '--prd');
  assert.equal(made.code, 0, made.out + made.err);
  assert.match(made.out, /added {6}docs\/PRD\.md/);
  const prd = read(product, 'docs/PRD.md');
  assert.match(prd, /^# field-notes product requirements$/m);
  for (const heading of ['Why', 'Who, with what problem', 'Success', 'Not in scope'])
    assert.match(prd, new RegExp(`^## ${heading}$`, 'm'), heading);
  assert.ok(prd.includes('`docs/SPEC.md`'));
  const notes = read(product, 'AGENTS.md');
  assert.match(
    notes,
    /\| Why it exists, for whom, what success is, what it does not do \| `docs\/PRD\.md` \|/,
  );
  assert.match(notes, /\*\*Promise\.\*\*.*`docs\/PRD\.md` before SPEC/);
  assert.doesNotMatch(notes, /__[A-Z_]+__/);
  assert.deepEqual(checker.checkStructure(product).findings, []);
  // The check does not ask for one: the project without it passes the same way.
  assert.deepEqual(checker.checkStructure(without).findings, []);
});

test('init never overwrites: a file that is there stays, and is named as in the way', (t) => {
  const root = path.join(scratch(t), 'shop');
  write(root, 'README.md', '# mine\n');
  write(root, 'src/main.tsx', 'export const mine = true;\n');
  const before = run(os.tmpdir(), 'init', root, '--template', 'web', '--offline');
  assert.match(before.out, /init \(nothing written\)/);
  assert.match(before.out, /in the way README\.md/);
  assert.deepEqual(filesUnder(root), ['README.md', 'src/main.tsx']);

  const added = run(os.tmpdir(), 'init', root, '--template', 'web', '--offline', '--add');
  assert.equal(added.code, 1, 'something was in the way');
  assert.equal(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), '# mine\n');
  assert.equal(
    fs.readFileSync(path.join(root, 'src/main.tsx'), 'utf8'),
    'export const mine = true;\n',
  );
  assert.ok(fs.existsSync(path.join(root, 'src/tokens/tokens.ts')));
  // A second run has nothing to add and changes nothing.
  const again = run(os.tmpdir(), 'init', root, '--template', 'web', '--offline', '--add');
  assert.doesNotMatch(again.out, /added/);
  assert.match(again.out, /already there, the same: 27 file\(s\)/);

  assert.equal(run(os.tmpdir(), 'init', root, '--template', 'nope').code, 2);
});

// --- check

test('check catches what makes a web project untidy, each by its rule', (t) => {
  const root = webProject(t);
  write(root, 'notes.txt');
  write(root, 'fix-header.mjs');
  write(root, 'probe-fonts.mjs');
  write(root, '_tools/dump.mjs');
  write(root, 'public/fonts/Demo-Regular.woff2', FONT);
  write(root, 'src/assets/fonts/Demo-Regular.woff2', FONT);
  write(root, 'src/components/Card.tsx');
  write(root, 'src/components/Card.css', '.card {}\n');
  write(root, 'src/components/date-picker/index.ts');
  write(root, 'src/hooks/useToggle.ts');
  write(root, 'src/lib/Parse Date.ts');
  write(root, 'src/lib/logo.png', 'PNG');
  write(root, 'src/lib/orphan.test.ts');
  write(root, 'src/pages/Home copy.tsx');
  write(root, 'src/pages/legacy.js');
  write(root, 'css/site.css', 'body {}\n');
  write(root, 'model.3dm', '3DM');
  const found = rulesOf(root);
  for (const expected of [
    'root:notes.txt',
    'root:fix-header.mjs',
    'leftover:probe-fonts.mjs',
    'leftover:_tools/',
    'leftover:src/pages/Home copy.tsx',
    'duplicate:src/assets/fonts/Demo-Regular.woff2',
    'font:src/assets/fonts/Demo-Regular.woff2',
    'unit:src/components/Card.tsx',
    'unit:src/components/Card.css',
    'unit:src/components/date-picker/',
    'tree:src/hooks/',
    'tree:src/assets/',
    'tree:css/',
    'name:src/hooks/useToggle.ts',
    'name:src/lib/Parse Date.ts',
    'picture:src/lib/logo.png',
    'test:src/lib/orphan.test.ts',
    'kind:src/pages/legacy.js',
    'heavy:model.3dm',
    'status:notes.txt',
  ])
    assert.ok(found.includes(expected), `${expected}\n${found.join('\n')}`);
  // A font keeps its publisher's name: it is told once that it is in the wrong place.
  assert.ok(!found.some((f) => f.startsWith('name:') && f.includes('woff2')));

  const cli = run(root, 'check', '.');
  assert.equal(cli.code, 1);
  assert.match(
    cli.out,
    /error {3}root {6}fix-header\.mjs\n {8}A loose file at the root\. The root holds only its listed files\. It belongs at `scripts\/fix-header\.mjs`/,
  );
  const json = JSON.parse(run(root, 'check', '.', '--json').out);
  assert.ok(json.findings.length >= 20);
  assert.equal(run(root, 'check', path.join(root, 'nowhere')).code, 2);
});

test('check holds the rules about git, the scratch folder and the working notes', (t) => {
  const root = webProject(t);
  // Scratch work is invisible to the check while git ignores it.
  write(root, '.scratch/probe.mjs');
  write(root, 'node_modules/pkg/index.js');
  assert.deepEqual(rulesOf(root), []);

  fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n');
  git(root, 'add', '-f', '.scratch/probe.mjs', 'node_modules/pkg/index.js');
  const untidy = rulesOf(root);
  assert.equal(
    untidy.filter((f) => f === 'scratch:.scratch/').length,
    2,
    'not ignored, and tracked',
  );
  assert.ok(untidy.includes('built:node_modules/'));

  // Two files of working notes that can drift.
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Notes\n\nA second copy.\n');
  assert.ok(rulesOf(root).includes('document:CLAUDE.md'));
  fs.rmSync(path.join(root, 'AGENTS.md'));
  assert.ok(!rulesOf(root).includes('document:CLAUDE.md'), 'CLAUDE.md alone is one place');
});

test('a project states its exceptions with a reason, and its own tree', (t) => {
  const root = webProject(t);
  write(root, 'vercel.json', '{}\n');
  write(root, 'server/main.ts');
  assert.deepEqual(rulesOf(root), ['root:vercel.json', 'tree:server/']);

  const config = path.join(root, 'structure.json');
  const set = (value) => fs.writeFileSync(config, JSON.stringify(value));
  set({ version: 1, parts: [{ root: '.', template: 'web' }], allow: [{ path: 'vercel.json' }] });
  assert.ok(rulesOf(root).includes('config:structure.json'), 'no reason, no exception');
  set({
    version: 1,
    parts: [{ root: '.', template: 'web', rules: { rootFolders: ['server'] } }],
    allow: [{ path: 'vercel.json', why: 'the hosting settings' }],
  });
  assert.deepEqual(rulesOf(root), []);

  set({ version: 1, parts: [{ root: '.', template: 'unknown' }] });
  assert.ok(rulesOf(root).includes('config:structure.json'));
});

test('check works on a Python project and on a mixed one, and says what it assumed', (t) => {
  const root = scratch(t);
  write(root, 'README.md', '# mixed\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'web/package.json', JSON.stringify({ dependencies: { react: '1', vite: '1' } }));
  write(root, 'web/src/main.tsx');
  write(root, 'web/src/helper.ts');
  write(root, 'pipeline/pyproject.toml', '[project]\n');
  write(root, 'pipeline/uv.lock', 'lock\n');
  write(root, 'pipeline/src/rain_stats/__init__.py', '');
  write(root, 'pipeline/src/rain_stats/load_rows.py', 'rows = 1\n');
  write(root, 'pipeline/src/rain_stats/_internal/__init__.py', '"""private"""\n');
  write(root, 'pipeline/src/rain_stats/Helpers.py', 'h = 1\n');
  write(root, 'pipeline/tests/test_load_rows.py', 't = 1\n');
  write(root, 'pipeline/results.csv', 'day,mm\n');
  write(root, 'pipeline/Untitled.ipynb', '{}\n');
  write(root, 'pipeline/tools/CleanData.py', 'c = 1\n');
  write(root, 'pipeline/notebooks/first_look.ipynb', '{"cells": []}\n');

  const result = checker.checkStructure(root);
  assert.deepEqual(result.assumed, [
    'part `.`: no language found (detected); no template, so the general rules',
    "part `pipeline`: python (detected); no template, so the general rules and the language's usual files",
    'part `web`: the `web` template, node (detected from react and vite in package.json)',
    'no `structure.json`: write one to state the parts instead of having them detected',
  ]);
  assert.deepEqual(
    result.findings.map((f) => `${f.rule}:${f.path}`),
    [
      // Two parts, and neither says which language it is written in.
      'language:pipeline/',
      'language:web/',
      'leftover:pipeline/Untitled.ipynb',
      'name:pipeline/src/rain_stats/Helpers.py',
      'name:pipeline/tools/CleanData.py',
      'root:pipeline/results.csv',
      'tree:web/src/helper.ts',
    ],
  );
  const message = (rule) => result.findings.find((f) => f.rule === rule).message;
  assert.match(
    message('root'),
    /at the root of `pipeline`.*It belongs at `pipeline\/data\/results\.csv`/,
  );
  assert.match(message('name'), /Lowercase letters, digits and underscores, such as `helpers\.py`/);

  const made = checker.suggestPlace(result, 'pipeline/tools/CleanData.py');
  assert.equal(made.to, 'pipeline/scripts/clean_data.py');
});

test('a spare copy is told from a tool whose name ends the same way', () => {
  const has = (file) => ['docs/report.md', 'src/pkg/__init__.py'].includes(file);
  const why = (file) => checker.leftoverReason(file, has)?.why ?? null;
  assert.match(why('docs/report-backup.md'), /spare copy of `report\.md` beside it/);
  assert.equal(why('scripts/worktree-backup.mjs'), null);
  assert.equal(why('scripts/heavy_copy.js'), null);
  assert.match(why('docs/report (2).md'), /spare copy/);
  assert.match(why('src/Button copy.tsx'), /spare copy/);
  assert.match(why('analysis_final.py'), /spare copy/);
  assert.match(why('tmp/x.ts'), /one-off work/);
  assert.equal(why('src/pkg/_private.py'), null);
  assert.equal(why('templates/page.html'), null);
  assert.equal(why('tests/test_load.py'), null);
  assert.match(why('test2.py'), /one-off test/);
  assert.equal(why('.github/workflows/tmp.yml'), null);
  assert.equal(checker.kebab('fooBar_baz Qux'), 'foo-bar-baz-qux');
  assert.equal(checker.pascal('date-picker'), 'DatePicker');
  assert.equal(checker.fixedName('CleanData.py'), 'clean_data.py');
  assert.equal(checker.fixedName('메모.md'), null);
});

// --- plan and apply

function untidyWeb(t) {
  const root = webProject(t);
  write(root, 'notes.txt', 'ask about the header\n');
  write(root, 'deploy.sh', 'echo deploy\n');
  write(root, 'probe-fonts.mjs');
  write(root, '_tools/dump.mjs', 'dump\n');
  write(root, '_tools/check.mjs', 'check\n');
  write(root, 'public/fonts/Demo-Regular.woff2', FONT + 'regular');
  write(root, 'src/assets/fonts/Demo-Regular.woff2', FONT + 'regular');
  write(root, 'src/assets/fonts/Demo-Bold.woff2', FONT + 'bold');
  write(root, 'src/components/Card.tsx', 'export const Card = () => null;\n');
  write(root, 'src/components/Card.css', '.card {}\n');
  write(root, 'src/utils/formatDate.ts', 'export const formatDate = () => 1;\n');
  write(
    root,
    'src/lib/when.ts',
    "import { formatDate } from '../utils/formatDate';\nexport const when = formatDate();\n",
  );
  write(root, 'src/styles/colors.css', ':root { --brand: #123456; }\n');
  write(root, 'src/styles/layout.css', '.layout {}\n');
  write(root, 'src/styles/untracked.css', '.later {}\n');
  git(root, 'add', '-A', '--', '.', ':!src/styles/untracked.css');
  git(root, 'commit', '-q', '-m', 'mess');
  return root;
}

test('plan lists what would move, what is a leftover and what the person decides, and moves nothing', (t) => {
  const root = untidyWeb(t);
  const before = filesUnder(root);
  const made = run(root, 'plan', '.');
  assert.equal(made.code, 0, made.out + made.err);
  // Only the plan itself appeared, in the scratch folder, which ignores itself.
  assert.deepEqual(
    filesUnder(root).filter((file) => !before.includes(file)),
    ['.scratch/.gitignore', '.scratch/structure-plan.json', '.scratch/structure-plan.md'],
  );
  assert.equal(git(root, 'status', '--porcelain').trim(), '?? src/styles/untracked.css');

  const plan = JSON.parse(fs.readFileSync(path.join(root, '.scratch/structure-plan.json'), 'utf8'));
  assert.deepEqual(
    plan.moves.map((move) => `${move.from} -> ${move.to}`),
    [
      'deploy.sh -> scripts/deploy.sh',
      'src/assets/fonts/Demo-Bold.woff2 -> public/fonts/Demo-Bold.woff2',
      'src/components/Card.css -> src/components/card/Card.css',
      'src/components/Card.tsx -> src/components/card/Card.tsx',
      'src/styles/colors.css -> src/tokens/colors.css',
      'src/utils/formatDate.ts -> src/lib/format-date.ts',
    ],
  );
  assert.deepEqual(plan.moves.at(-1).mentionedIn, ['src/lib/when.ts']);
  assert.deepEqual(
    plan.deletes.map((row) => row.path),
    ['_tools/', 'notes.txt', 'probe-fonts.mjs', 'src/assets/fonts/Demo-Regular.woff2'],
  );
  assert.match(plan.deletes[0].why, /\(2 files\)/);
  assert.match(plan.deletes[3].why, /the same content as `public\/fonts\/Demo-Regular\.woff2`/);
  assert.deepEqual(
    plan.undecided.map((row) => row.path),
    ['src/styles/layout.css', 'src/styles/untracked.css'],
  );
  // No path of this PC in what may be shared.
  assert.doesNotMatch(JSON.stringify(plan), new RegExp(path.basename(path.dirname(root)), 'i'));
  const markdown = fs.readFileSync(path.join(root, '.scratch/structure-plan.md'), 'utf8');
  assert.match(markdown, /## Would move \(6\)/);
  assert.match(
    markdown,
    /\| `deploy\.sh` \| `scripts\/deploy\.sh` \| tools that are used again live in scripts \|/,
  );
  assert.match(markdown, /## Looks like a leftover: yours to delete \(4\)/);
});

test('apply moves exactly what the plan lists, with git mv, and deletes nothing', (t) => {
  const root = untidyWeb(t);
  run(root, 'plan', '.');
  const planFile = path.join(root, '.scratch/structure-plan.json');
  // The person takes one row out: that file stays.
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  plan.moves = plan.moves.filter((move) => move.from !== 'deploy.sh');
  fs.writeFileSync(planFile, JSON.stringify(plan));

  const dry = run(root, 'apply', planFile, '--dry-run');
  assert.match(
    dry.out,
    /would move src\/components\/Card\.tsx -> src\/components\/card\/Card\.tsx/,
  );
  assert.equal(git(root, 'status', '--porcelain').trim(), '?? src/styles/untracked.css');

  const applied = run(root, 'apply', planFile);
  assert.equal(applied.code, 0, applied.out + applied.err);
  assert.match(applied.out, /apply: 5 file\(s\) moved\. Nothing was deleted\./);
  assert.match(applied.out, /Still yours to delete:\n {2}_tools\//);
  // Renames in git's index, so the history follows and every move can be undone.
  assert.deepEqual(
    git(root, 'status', '--porcelain')
      .trim()
      .split('\n')
      .map((line) => line.trim())
      .sort(),
    [
      '?? src/styles/untracked.css',
      'R  src/assets/fonts/Demo-Bold.woff2 -> public/fonts/Demo-Bold.woff2',
      'R  src/components/Card.css -> src/components/card/Card.css',
      'R  src/components/Card.tsx -> src/components/card/Card.tsx',
      'R  src/styles/colors.css -> src/tokens/colors.css',
      'R  src/utils/formatDate.ts -> src/lib/format-date.ts',
    ],
  );
  // The row taken out, the leftovers and the duplicate are all still there.
  for (const kept of [
    'deploy.sh',
    'notes.txt',
    'probe-fonts.mjs',
    '_tools/dump.mjs',
    '_tools/check.mjs',
    'src/assets/fonts/Demo-Regular.woff2',
    'src/styles/layout.css',
  ])
    assert.ok(fs.existsSync(path.join(root, kept)), kept);
  assert.ok(!fs.existsSync(path.join(root, 'src/utils')), 'a folder the moves emptied is gone');
});

test('apply moves nothing when the plan no longer fits, and nothing outside a git repository', (t) => {
  const root = untidyWeb(t);
  run(root, 'plan', '.');
  const planFile = path.join(root, '.scratch/structure-plan.json');
  write(root, 'scripts/deploy.sh', 'another\n'); // the place got taken meanwhile
  const refused = run(root, 'apply', planFile);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /nothing was moved/);
  assert.match(refused.out, /deploy\.sh -> scripts\/deploy\.sh: the place is taken/);
  assert.ok(fs.existsSync(path.join(root, 'src/components/Card.tsx')));
  assert.equal(fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8'), 'another\n');

  // A plan cannot reach outside the project.
  fs.writeFileSync(
    planFile,
    JSON.stringify({ version: 1, moves: [{ from: 'deploy.sh', to: '../out.sh' }] }),
  );
  assert.match(run(root, 'apply', planFile).out, /a path that leaves the project/);
  assert.ok(fs.existsSync(path.join(root, 'deploy.sh')));

  const plain = scratch(t);
  write(plain, 'a.sh');
  write(
    plain,
    'plan.json',
    JSON.stringify({ version: 1, moves: [{ from: 'a.sh', to: 'scripts/a.sh' }] }),
  );
  const outside = run(plain, 'apply', 'plan.json');
  assert.equal(outside.code, 2);
  assert.match(outside.err, /not the top folder of a git repository/);
  assert.ok(fs.existsSync(path.join(plain, 'a.sh')));
});

// --- The review of 2026-12-10: kept names, errors in the plan, a web page without a build

test('a conventional name passes wherever it lies, and a licence stays with what it came with', (t) => {
  const root = webProject(t);
  fs.rmSync(path.join(root, 'public/fonts/.gitkeep'));
  fs.rmSync(path.join(root, 'src/lib/.gitkeep'));
  write(root, 'public/fonts/inter/Inter-Regular.woff2', FONT + 'inter');
  write(root, 'public/fonts/inter/LICENSE', 'Open Font License\n');
  write(root, 'public/fonts/inter/OFL.txt', 'Open Font License\n');
  write(root, 'public/fonts/inter/FONTLOG.txt', 'log\n');
  write(root, 'src/components/button/README.md', '# Button\n');
  write(root, 'src/components/NOTICE', 'notice\n');
  write(root, 'src/COPYING', 'copying\n');
  write(root, 'src/lib/License.txt', 'licence of a copied helper\n');
  write(root, 'CHANGELOG.md', '# Changelog\n');
  write(root, 'CONTRIBUTING.md', '# Contributing\n');
  write(root, 'LICENSE-MIT', 'MIT\n');
  write(root, 'LICENSES/OFL-1.1.txt', 'Open Font License 1.1\n');
  write(root, 'src/lib/LICENSES/Apache-2.0.txt', 'Apache\n');
  assert.deepEqual(rulesOf(root), []);

  // Only the listed names: any other name in capitals is still off the rule.
  write(root, 'src/lib/Licensing.ts', 'export const licensing = 1;\n');
  write(root, 'src/lib/GUIDE.txt', 'guide\n');
  assert.deepEqual(rulesOf(root), ['name:src/lib/GUIDE.txt', 'name:src/lib/Licensing.ts']);
  fs.rmSync(path.join(root, 'src/lib/Licensing.ts'));
  fs.rmSync(path.join(root, 'src/lib/GUIDE.txt'));

  // A vendored family outside the font place: its licence goes with the fonts, under its name.
  write(root, 'vendor/fonts/mono/Mono-Regular.woff2', FONT + 'mono');
  write(root, 'vendor/fonts/mono/LICENSE', 'Open Font License\n');
  write(root, 'vendor/fonts/LICENSES/OFL-1.1.txt', 'Open Font License 1.1\n');
  const result = checker.checkStructure(root);
  const place = (file) => checker.suggestPlace(result, file)?.to ?? null;
  assert.equal(
    place('vendor/fonts/mono/Mono-Regular.woff2'),
    'public/fonts/mono/Mono-Regular.woff2',
  );
  assert.equal(place('vendor/fonts/mono/LICENSE'), 'public/fonts/mono/LICENSE');
  assert.equal(place('vendor/fonts/LICENSES/OFL-1.1.txt'), 'public/fonts/LICENSES/OFL-1.1.txt');
  // Where the files beside it stay, it stays; at the root it is in its place.
  assert.equal(place('public/fonts/inter/LICENSE'), null);
  assert.equal(place('src/lib/License.txt'), null);
  assert.equal(place('CHANGELOG.md'), null);
  assert.equal(place('LICENSES/OFL-1.1.txt'), null);

  const plan = checker.checkStructure(root) && JSON.parse(planOf(root));
  const moves = plan.moves.map((move) => `${move.from} -> ${move.to}`);
  assert.ok(
    moves.includes('vendor/fonts/mono/LICENSE -> public/fonts/mono/LICENSE'),
    moves.join('\n'),
  );
  for (const move of plan.moves)
    assert.equal(
      path.posix.basename(move.to),
      path.posix.basename(move.from),
      'none of these is renamed',
    );
});

test('a template is judged by the name it gets where it is used, and by nothing looser', (t) => {
  const root = repo(path.join(scratch(t), 'tools'));
  write(root, 'README.md', '# Tools\n');
  write(root, 'AGENTS.md', '# Working notes\n');
  write(root, '.gitignore', '.scratch/\n');
  for (const file of [
    'kit/AGENTS.md.tmpl',
    'kit/docs/PLAN.md.tmpl',
    'kit/docs/adr/ADR-001-folders.md.tmpl',
    'kit/src/Button.tsx.tmpl',
    'kit/src/Button.css.tmpl',
    'kit/src/Button.test.tsx.tmpl',
    'kit/pipeline/load_rows.py.tmpl',
  ])
    write(root, file, `${file}\n`);
  assert.deepEqual(rulesOf(root), []);
  const wrong = [
    'kit/docs/adr/Folders.md.tmpl', // not a decision record's name
    'kit/src/Card.css.tmpl', // no component of that name beside it
    'kit/src/Format.ts.tmpl',
    'kit/src/fix_it.ts.tmpl',
  ];
  for (const file of wrong) write(root, file, `${file}\n`);
  // The component itself, not as a template, is judged by the part it lies in.
  write(root, 'kit/src/Live.tsx', 'export const live = 1;\n');
  assert.deepEqual(
    rulesOf(root).sort(),
    ['name:kit/src/Live.tsx', ...wrong.map((f) => `name:${f}`)].sort(),
  );
  assert.equal(checker.fixedName('fix_it.ts.tmpl'), 'fix-it.ts.tmpl');
  assert.equal(checker.fixedName('Load-Rows.py.tmpl'), 'load_rows.py.tmpl');
});

test('a .NET project file may have dots; its folders and its source may not', (t) => {
  const root = repo(path.join(scratch(t), 'viewer'));
  write(root, 'README.md', '# Viewer\n');
  write(root, 'AGENTS.md', '# Working notes\n');
  write(root, '.gitignore', '.scratch/\n');
  write(root, 'Company.Viewer.sln', 'Microsoft Visual Studio Solution File\n');
  write(root, 'src/Viewer/Company.Viewer.csproj', '<Project />\n');
  write(root, 'src/Viewer/Program.cs', 'class Program {}\n');
  assert.deepEqual(rulesOf(root), []);
  write(root, 'src/Viewer/Company_Viewer.Old.csproj', '<Project Sdk="x" />\n');
  write(root, 'src/Viewer/Main.Window.cs', 'class MainWindow {}\n');
  write(root, 'src/Viewer.Core/Core.csproj', '<Project Sdk="y" />\n');
  assert.deepEqual(rulesOf(root).sort(), [
    'name:src/Viewer.Core/',
    'name:src/Viewer/Company_Viewer.Old.csproj',
    'name:src/Viewer/Main.Window.cs',
  ]);
});

test("a font's licence named after the font passes beside that font, and moves with it", (t) => {
  const root = webProject(t);
  write(root, 'vendor/fonts/Inter-Regular.woff2', FONT + 'inter');
  write(root, 'vendor/fonts/Inter-OFL.txt', 'Open Font License, the Inter family\n');
  write(root, 'vendor/fonts/MonoVariable.woff2', FONT + 'mono');
  write(root, 'vendor/fonts/MonoVariable-OFL.txt', 'Open Font License, the Mono family\n');
  const named = () => rulesOf(root).filter((finding) => finding.startsWith('name:'));
  assert.deepEqual(named(), []);
  const result = checker.checkStructure(root);
  assert.equal(
    checker.suggestPlace(result, 'vendor/fonts/Inter-OFL.txt')?.to,
    'public/fonts/Inter-OFL.txt',
  );
  // Of no font beside it, or no licence: a name like any other.
  write(root, 'vendor/fonts/Serif-OFL.txt', 'Open Font License, another family\n');
  write(root, 'vendor/fonts/Inter-Usage.txt', 'how it is used\n');
  write(root, 'src/lib/Inter-OFL.txt', 'Open Font License, far from the font\n');
  assert.deepEqual(named(), [
    'name:src/lib/Inter-OFL.txt',
    'name:vendor/fonts/Inter-Usage.txt',
    'name:vendor/fonts/Serif-OFL.txt',
  ]);
});

/** The plan of a folder, as the JSON `plan` writes. */
function planOf(root) {
  const made = run(root, 'plan', '.');
  assert.equal(made.code, 0, made.out + made.err);
  return fs.readFileSync(path.join(root, '.scratch/structure-plan.json'), 'utf8');
}

/** Whether a row of the plan answers an error of the check. */
function answered(plan, finding) {
  const names = (file) =>
    finding.path
      .split(', ')
      .some((where) => where === file || (where.endsWith('/') && file.startsWith(where)));
  return (
    plan.undecided.some((row) => row.path === finding.path || names(row.path)) ||
    plan.moves.some((move) => names(move.from)) ||
    plan.deletes.some(
      (row) => names(row.path) || finding.path.startsWith(row.path) || row.path === finding.path,
    )
  );
}

/** A web page without a build: flat components, fonts with their licences in two folders. */
function pageWithoutBuild(t) {
  const root = repo(path.join(scratch(t), 'tea-shop'));
  write(root, 'README.md', '# Tea shop page\n');
  write(root, 'AGENTS.md', '# Working notes\n');
  write(root, '.gitignore', '.scratch/\n');
  write(
    root,
    'index.html',
    '<link rel="stylesheet" href="styles.css">\n<link rel="stylesheet" href="components/tokens.css">\n<script type="module" src="app.js"></script>\n',
  );
  write(root, 'styles.css', 'body { margin: 0; }\n');
  write(root, 'app.js', "import './components/button.js';\nimport './components/ui/card.js';\n");
  write(root, 'components/tokens.css', ':root { --ink: #111111; }\n');
  write(root, 'components/button.css', '.button { padding: 8px; }\n');
  write(root, 'components/button.js', 'export const button = 1;\n');
  write(root, 'components/button.html', '<link rel="stylesheet" href="button.css">\n');
  write(root, 'components/ui/card.css', '.card { border: 0; }\n');
  write(root, 'components/ui/card.js', 'export const card = 1;\n');
  write(root, 'components/menu/menu.css', '.menu { display: flex; }\n');
  write(root, 'components/menu/menu.js', 'export const menu = 1;\n');
  write(root, 'components/tabs/index.js', 'export const tabs = 1;\n');
  write(root, 'components/forms/field.css', '.field { display: block; }\n');
  write(root, 'components/forms/select.css', '.select { display: block; }\n');
  write(
    root,
    'components/ui/fonts/fonts.css',
    "@font-face { src: url('inter/Inter-Regular.woff2'); }\n@font-face { src: url('../../../assets/fonts/mono/Mono-Regular.woff2'); }\n",
  );
  write(root, 'components/ui/fonts/inter/Inter-Regular.woff2', FONT + 'regular');
  write(root, 'components/ui/fonts/inter/Inter-Bold.woff2', FONT + 'bold');
  write(root, 'components/ui/fonts/inter/LICENSE', 'Open Font License, the Inter family\n');
  write(root, 'assets/fonts/mono/Mono-Regular.woff2', FONT + 'mono');
  write(root, 'assets/fonts/mono/OFL.txt', 'Open Font License, the Mono family\n');
  write(root, 'LICENSES/MIT.txt', 'MIT License\n');
  write(root, 'CHANGELOG.md', '# Changelog\n');
  commit(root, 'page');
  return root;
}

test('a web page without a build is told as one, and every error of the check is in the plan', (t) => {
  const root = pageWithoutBuild(t);
  const result = checker.checkStructure(root);
  assert.deepEqual(result.assumed, [
    'part `.`: no language found (detected); no template, so the general rules',
    'part `.`: looks like a `web` part without a build (it holds .html with .css or .js files and no package.json). The general rules have no place for its code. To have `plan` propose the move into the `web` template\'s tree, state the template: add { "root": ".", "template": "web" } to `parts` in `structure.json`',
    'no `structure.json`: write one to state the parts instead of having them detected',
  ]);
  // The licences, the changelog and the licence folder draw nothing; a `fonts` folder with a
  // folder per family is one place, and two such folders are two.
  assert.deepEqual(
    result.findings.map((f) => `${f.rule}:${f.path}`),
    [
      'font:assets/fonts/, components/ui/fonts/',
      'root:app.js',
      'root:index.html',
      'root:styles.css',
    ],
  );
  assert.match(result.findings[1].message, /looks like a `web` part.*not a tool/);

  // Nothing can be moved by the general rules, and nothing is silently dropped: the page's own
  // code is not sent to `scripts/`, and the fonts' error comes with its choices.
  const plan = JSON.parse(planOf(root));
  assert.deepEqual(plan.moves, []);
  assert.deepEqual(
    plan.undecided.map((row) => row.path),
    ['app.js', 'assets/fonts/, components/ui/fonts/', 'index.html', 'styles.css'],
  );
  const fonts = plan.undecided[1];
  assert.equal(fonts.why, 'Fonts in more than one folder. Fonts live in one place.');
  assert.match(
    fonts.choices,
    /Choose the folder that keeps the fonts: `assets\/fonts\/` \(1 font\) or `components\/ui\/fonts\/` \(2 fonts\)\. .*each with the licence beside it.*change the files that name them: `components\/ui\/fonts\/fonts\.css`\./,
  );
  assert.match(plan.undecided[0].choices, /State the `web` template in `structure\.json`/);
  for (const finding of result.findings) assert.ok(answered(plan, finding), finding.path);
  const markdown = fs.readFileSync(path.join(root, '.scratch/structure-plan.md'), 'utf8');
  assert.match(
    markdown,
    /## Yours to decide \(4\)\n\n\| Path \| What the check says \| Your choices \|/,
  );
  assert.equal(git(root, 'status', '--porcelain').trim(), '', 'nothing moved');
});

test('with the web template stated, plan proposes the move of a page without a build into its tree', (t) => {
  const root = pageWithoutBuild(t);
  write(
    root,
    'structure.json',
    JSON.stringify({ version: 1, parts: [{ root: '.', template: 'web' }] }) + '\n',
  );
  commit(root, 'state the template');
  const result = checker.checkStructure(root);
  assert.deepEqual(result.assumed, ['part `.`: the `web` template (stated in structure.json)']);
  const plan = JSON.parse(planOf(root));
  assert.deepEqual(
    plan.moves.map((move) => `${move.from} -> ${move.to}`),
    [
      'assets/fonts/mono/Mono-Regular.woff2 -> public/fonts/mono/Mono-Regular.woff2',
      'assets/fonts/mono/OFL.txt -> public/fonts/mono/OFL.txt',
      'components/button.css -> src/components/button/button.css',
      'components/button.html -> src/components/button/button.html',
      'components/button.js -> src/components/button/button.js',
      'components/menu/menu.css -> src/components/menu/menu.css',
      'components/menu/menu.js -> src/components/menu/menu.js',
      'components/tokens.css -> src/tokens/tokens.css',
      'components/ui/card.css -> src/components/card/card.css',
      'components/ui/card.js -> src/components/card/card.js',
      'components/ui/fonts/fonts.css -> src/tokens/fonts.css',
      'components/ui/fonts/inter/Inter-Bold.woff2 -> public/fonts/inter/Inter-Bold.woff2',
      'components/ui/fonts/inter/Inter-Regular.woff2 -> public/fonts/inter/Inter-Regular.woff2',
      'components/ui/fonts/inter/LICENSE -> public/fonts/inter/LICENSE',
    ],
  );
  // The files that name a moved file, by its whole name or as an import writes it.
  const named = Object.fromEntries(plan.moves.map((move) => [move.from, move.mentionedIn]));
  assert.deepEqual(named['components/button.js'], ['app.js']);
  assert.deepEqual(named['components/button.css'], ['components/button.html']);
  assert.deepEqual(named['components/tokens.css'], ['index.html']);
  assert.deepEqual(named['components/ui/fonts/inter/Inter-Regular.woff2'], [
    'components/ui/fonts/fonts.css',
  ]);
  // A move places a file; it does not make a component of it. The plan says so.
  assert.equal(plan.notes.length, 1);
  assert.match(
    plan.notes[0],
    /3 folders under `src\/components\/` will still lack their own file \(such as `src\/components\/button\/Button\.tsx`\)/,
  );

  // A guess is proposed, not moved; the page's own code is not a tool for `scripts/`.
  const rows = Object.fromEntries(plan.undecided.map((row) => [row.path, row]));
  assert.deepEqual(Object.keys(rows), [
    'app.js',
    'components/forms/field.css',
    'components/forms/select.css',
    'components/tabs/index.js',
    'styles.css',
  ]);
  assert.equal(rows['components/forms/field.css'].proposed, 'src/components/field/field.css');
  assert.match(rows['components/forms/field.css'].why, /`forms\/` holds several of them/);
  assert.equal(rows['components/tabs/index.js'].proposed, 'src/components/tabs/index.js');
  assert.match(rows['components/tabs/index.js'].why, /no file in `tabs\/` is named after it/);
  assert.match(rows['app.js'].why, /the page's own code, not a tool/);
  assert.match(rows['app.js'].choices, /the entry, a page, a component or a helper/);
  for (const finding of result.findings.filter((f) => f.level === 'error'))
    assert.ok(answered(plan, finding), `${finding.rule}:${finding.path}`);
  const markdown = fs.readFileSync(path.join(root, '.scratch/structure-plan.md'), 'utf8');
  assert.match(
    markdown,
    /Proposed: `src\/components\/field\/field\.css`\. Take the proposed place/,
  );

  // Applied: the licences went with their fonts under their own names, and what is left is
  // what the plan said was the person's.
  const applied = run(root, 'apply', '.scratch/structure-plan.json');
  assert.equal(applied.code, 0, applied.out + applied.err);
  assert.match(applied.out, /apply: 14 file\(s\) moved\. Nothing was deleted\./);
  for (const kept of [
    'public/fonts/inter/LICENSE',
    'public/fonts/mono/OFL.txt',
    'LICENSES/MIT.txt',
  ])
    assert.ok(fs.existsSync(path.join(root, kept)), kept);
  const after = rulesOf(root);
  assert.deepEqual(
    after.filter((f) => /^(font|name|duplicate|leftover):/.test(f)),
    [],
  );
  for (const expected of [
    'root:app.js',
    'root:styles.css',
    'tree:components/',
    'unit:src/components/button/',
    'unit:src/components/card/',
    'unit:src/components/menu/',
  ])
    assert.ok(after.includes(expected), `${expected}\n${after.join('\n')}`);
});

test("an error that no move settles is the person's to decide, with the choices", (t) => {
  const root = untidyWeb(t);
  write(root, 'model.3dm', '3DM');
  write(root, 'src/lib/orphan.test.ts', 'export {};\n');
  write(root, 'src/components/date-picker/index.ts', 'export {};\n');
  write(root, 'src/lib/메모.ts', 'export {};\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\ndist/\n');
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Notes\n\nA second copy.\n');
  const result = checker.checkStructure(root);
  const plan = JSON.parse(planOf(root));
  const errors = result.findings.filter((f) => f.level === 'error');
  for (const rule of ['heavy', 'test', 'unit', 'name', 'scratch', 'document', 'tree', 'font'])
    assert.ok(
      errors.some((f) => f.rule === rule),
      rule,
    );
  for (const finding of errors)
    assert.ok(answered(plan, finding), `${finding.rule}:${finding.path}`);
  // A file with two errors has a row for each.
  const choices = Object.fromEntries(
    [...new Set(plan.undecided.map((row) => row.path))].map((where) => [
      where,
      plan.undecided
        .filter((row) => row.path === where)
        .map((row) => row.choices)
        .join('\n'),
    ]),
  );
  assert.match(choices['model.3dm'], /Add it to `\.gitignore` and take it out of git/);
  assert.match(choices['.scratch/'], /Add the scratch folder to `\.gitignore`/);
  assert.match(choices['CLAUDE.md'], /make `CLAUDE\.md` the one line `@AGENTS\.md`/);
  assert.match(choices['src/lib/orphan.test.ts'], /beside the file it tests or under `tests\/`/);
  assert.match(choices['src/components/date-picker/'], /Add the folder's own file/);
  assert.match(choices['src/lib/메모.ts'], /Rename it by hand/);
  for (const row of plan.undecided) assert.ok(row.choices, row.path);
});

// --- Data

test('received data keeps the name it came with; settings and source do not', (t) => {
  const root = scratch(t);
  write(root, 'README.md', '# rain\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'pyproject.toml', '[project]\nname = "rain"\n');
  write(root, 'src/rain/__init__.py', '');
  // By an ending only data has, wherever it lies.
  write(root, 'exports/Monthly Totals (v2).xlsx', 'xlsx');
  write(root, 'maps/Parcels_2024.shp', 'shp');
  write(root, 'maps/Parcels_2024.shp.xml', '<metadata/>\n');
  write(root, 'maps/Parcels_2024.dbf', 'dbf');
  write(root, 'maps/Boundary Lines.geojson', '{}\n');
  // In a data folder: everything that is not source code, with the folders it came in.
  write(root, 'data/Station List.json', '[]\n');
  write(root, 'data/2024 Survey/Field Notes_final.txt', 'received\n');
  write(root, 'data/2024 Survey/old/Readings.csv', 'day,mm\n');
  write(root, 'data/2024 Survey/Codebook v2.pdf', 'PDF');
  write(root, 'data/측량 결과.csv', 'day,mm\n');
  write(root, 'src/rain/data/Lookup Table.json', '{}\n');
  assert.deepEqual(rulesOf(root), []);

  // Source code follows the rule also in a data folder, and settings outside one do too.
  write(root, 'data/Load Rows.py', 'rows = 1\n');
  write(root, 'src/rain/Settings File.json', '{}\n');
  // A loose data file is sent to the data folder under its own name.
  write(root, 'Rain Totals 2024.csv', 'day,mm\n');
  // A data folder inside a folder for one-off work is still a leftover.
  write(root, 'tmp/data/Rows.csv', 'day,mm\n');
  const result = checker.checkStructure(root);
  assert.deepEqual(
    result.findings.map((f) => `${f.rule}:${f.path}`),
    [
      'leftover:tmp/',
      'name:data/Load Rows.py',
      'name:src/rain/Settings File.json',
      'root:Rain Totals 2024.csv',
    ],
  );
  assert.match(result.findings[3].message, /It belongs at `data\/Rain Totals 2024\.csv`/);

  // A part states its own data folders.
  write(
    root,
    'structure.json',
    JSON.stringify({ version: 1, parts: [{ root: '.', rules: { dataFolders: ['received'] } }] }),
  );
  write(root, 'received/Site Plan Notes.txt', 'received\n');
  write(root, 'other/Site Plan Notes.txt', 'not data\n');
  const stated = rulesOf(root);
  assert.ok(!stated.includes('name:received/Site Plan Notes.txt'));
  assert.ok(stated.includes('name:other/Site Plan Notes.txt'));
});

// --- Languages and several parts (#130)

/** A project of four parts laid out as `structure.md` says, with each part's language stated. */
function fourParts(t) {
  const root = scratch(t);
  write(root, 'README.md', '# site study\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'contracts/site.schema.json', '{ "type": "object" }\n');
  write(root, 'web/package.json', JSON.stringify({ dependencies: { react: '1', vite: '1' } }));
  write(root, 'web/index.html', '<div id="root"></div>\n');
  write(root, 'web/src/main.tsx');
  write(root, 'web/src/lib/site.ts');
  write(root, 'core/Cargo.toml', '[package]\nname = "core"\n');
  write(root, 'core/Cargo.lock', 'version = 4\n');
  write(root, 'core/rust-toolchain.toml', '[toolchain]\n');
  write(root, 'core/src/lib.rs', 'pub mod sun_path;\n');
  write(root, 'core/src/sun_path.rs', 'pub fn hours() {}\n');
  write(root, 'core/tests/whole_site.rs', 'fn whole() {}\n');
  write(root, 'core/benches/hours.rs', 'fn bench() {}\n');
  write(root, 'pipeline/pyproject.toml', '[project]\nname = "parcels"\n');
  write(root, 'pipeline/uv.lock', 'lock\n');
  write(root, 'pipeline/src/parcels/__init__.py', '');
  write(root, 'pipeline/src/parcels/load_rows.py', 'rows = 1\n');
  write(root, 'pipeline/tests/test_load_rows.py', 't = 1\n');
  write(root, 'plugins/rhino/SiteTools.sln', 'solution\n');
  write(root, 'plugins/rhino/src/SiteTools/SiteTools.csproj', '<Project />\n');
  write(root, 'plugins/rhino/src/SiteTools/Commands/DrawSite.cs', 'class DrawSite {}\n');
  write(root, 'plugins/rhino/tests/SiteToolsTests/SiteToolsTests.csproj', '<Project Sdk="x" />\n');
  write(root, 'plugins/rhino/tests/SiteToolsTests/DrawSiteTests.cs', 'class DrawSiteTests {}\n');
  const parts = {
    web: { root: 'web', template: 'web', check: 'npm run check' },
    core: { root: 'core', language: 'rust', check: ['cargo clippy', 'cargo test'] },
    pipeline: {
      root: 'pipeline',
      language: 'python',
      why: 'geopandas: reads the parcel shapefiles and reprojects them',
      check: 'uv run pytest',
    },
    plugin: { root: 'plugins/rhino', language: 'csharp', check: 'dotnet test' },
  };
  const state = (change = {}) => {
    const stated = Object.entries({ ...parts, ...change }).map(([, part]) => part);
    write(root, 'structure.json', JSON.stringify({ version: 1, parts: stated.filter(Boolean) }));
    return checker.checkStructure(root).findings;
  };
  return { root, parts, state };
}

test('a project of several parts in four languages passes when each part states its language', (t) => {
  const { root, state } = fourParts(t);
  assert.deepEqual(state(), []);
  assert.deepEqual(checker.checkStructure(root).assumed, [
    'part `web`: the `web` template, node (stated in structure.json)',
    "part `core`: rust (stated in structure.json); no template, so the general rules and the language's usual files",
    "part `pipeline`: python (stated in structure.json); no template, so the general rules and the language's usual files",
    "part `plugins/rhino`: dotnet (stated in structure.json); no template, so the general rules and the language's usual files",
  ]);

  // Without the file the parts are found by their markers, and found is not recorded.
  fs.rmSync(path.join(root, 'structure.json'));
  const detected = checker.checkStructure(root);
  assert.deepEqual(
    detected.assumed.filter((line) => line.startsWith('part')).map((line) => line.split(':')[0]),
    ['part `.`', 'part `core`', 'part `pipeline`', 'part `plugins/rhino`', 'part `web`'],
  );
  assert.deepEqual(
    detected.findings.map((f) => `${f.level}:${f.rule}:${f.path}`),
    [
      'error:language:core/',
      'error:language:pipeline/',
      'error:language:plugins/rhino/',
      'error:language:web/',
    ],
  );
  assert.match(
    detected.findings[0].message,
    /only found rust by a marker file.*"language": "rust"/,
  );
  assert.match(detected.findings[2].message, /"language": "csharp"/);
  assert.match(detected.findings[3].message, /add "template": "web"/);
  // Every one of them is a row of the plan, with what to do about it.
  const row = makeRows(root).find((r) => r.path === 'pipeline/');
  assert.match(row.choices, /`why` where that table asks for it/);
});

/** The rows of a plan that the person decides, without writing the plan into the folder. */
function makeRows(root) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'code-manager-plan-'));
  try {
    const made = run(root, 'plan', '.', '--out', out);
    assert.equal(made.code, 0, made.out + made.err);
    return JSON.parse(fs.readFileSync(path.join(out, 'structure-plan.json'), 'utf8')).undecided;
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

test('a language is recorded with what requires it, and the record cannot contradict the files', (t) => {
  const { parts, state } = fourParts(t);
  const only = (findings) => findings.map((f) => `${f.level}:${f.rule}:${f.path}`);
  const said = (findings) => findings.map((f) => f.message).join('\n');

  // Not recorded: stated as a part, but with no language.
  const unstated = state({ core: { root: 'core', check: 'cargo test' } });
  assert.deepEqual(only(unstated), ['error:language:core/']);
  assert.match(said(unstated), /The language of this part is not recorded/);

  // Python and C++ name what requires them; rust, csharp and a screen need no reason.
  const bare = state({ pipeline: { ...parts.pipeline, why: ' ' } });
  assert.deepEqual(only(bare), ['error:language:pipeline/']);
  assert.match(
    said(bare),
    /`python` without its reason\. Python is chosen only where something requires it.*the library.*the host.*the study/,
  );
  const linked = state({ core: { root: 'core', language: 'cpp', check: 'ctest' } });
  assert.match(said(linked), /`cpp` without its reason\. C\+\+ is chosen only to link/);
  assert.deepEqual(
    state({
      core: { root: 'core', language: 'cpp', why: 'links the vendor solver SDK', check: 'ctest' },
    }),
    [],
  );
  // A language the table does not name is the user's choice, with its record.
  assert.match(
    said(state({ core: { root: 'core', language: 'Go', check: 'go test' } })),
    /`go` without its reason\. A language the table does not give/,
  );

  // The record against the files: Python written down where only Cargo.toml lies.
  const wrong = state({
    core: { root: 'core', language: 'python', why: 'numpy', check: 'pytest' },
  });
  assert.deepEqual(only(wrong), ['error:language:core/']);
  assert.match(said(wrong), /Recorded as `python`, but the part holds the marker file of rust/);

  // A part the root command would skip is said, as a warning.
  assert.deepEqual(only(state({ core: { root: 'core', language: 'rust' } })), [
    'warning:check:core/',
  ]);
  // What is stated is text.
  assert.deepEqual(only(state({ core: { root: 'core', language: 5, check: [''] } })), [
    'error:config:structure.json',
    'error:language:core/',
    'warning:check:core/',
  ]);
});

test('TypeScript outside the browser asks for its reason, and an older server does not fail', (t) => {
  const { root, state } = fourParts(t);
  write(root, 'server/package.json', '{}\n');
  write(root, 'server/src/main.ts');
  const server = { root: 'server', language: 'typescript', check: 'npm test' };
  const only = (findings) => findings.map((f) => `${f.level}:${f.rule}:${f.path}`);

  const bare = state({ server });
  assert.deepEqual(only(bare), ['warning:language:server/']);
  assert.match(bare[0].message, /is Rust unless a host or a library requires TypeScript/);
  assert.match(bare[0].message, /A part from before 2026-12-26 is not rewritten/);
  assert.equal(run(root, 'check', '.').code, 0);
  assert.deepEqual(state({ server: { ...server, why: 'the host runs only JavaScript' } }), []);

  // A part with a screen is the browser's, with or without the template.
  write(root, 'server/src/page.tsx');
  assert.deepEqual(state({ server }), []);
});

test('one part alone needs no record, but Python is never without its reason', (t) => {
  const root = scratch(t);
  write(root, 'README.md', '# rain\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'pyproject.toml', '[project]\nname = "rain"\n');
  write(root, 'src/rain/__init__.py', '');
  const state = (part) => {
    write(root, 'structure.json', JSON.stringify({ version: 1, parts: [part] }));
    return rulesOf(root);
  };
  assert.deepEqual(rulesOf(root), [], 'detected');
  assert.deepEqual(state({ root: '.' }), [], 'stated without a language');
  assert.deepEqual(state({ root: '.', language: 'python' }), ['language:structure.json']);
  assert.deepEqual(state({ root: '.', language: 'python', why: 'one study of rainfall' }), []);
});

test("a workspace's crates and a solution's projects are not parts of their own", (t) => {
  const root = scratch(t);
  write(root, 'README.md', '# solver\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'Cargo.toml', '[workspace]\n');
  write(root, 'crates/solver/Cargo.toml', '[package]\nname = "solver"\n');
  write(root, 'crates/solver/src/lib.rs', 'pub fn solve() {}\n');
  write(root, 'desktop/Viewer.sln', 'solution\n');
  write(root, 'desktop/Viewer/Viewer.csproj', '<Project />\n');
  write(root, 'desktop/Viewer/MainWindow.cs', 'class MainWindow {}\n');
  const result = checker.checkStructure(root);
  assert.deepEqual(
    result.assumed.filter((line) => line.startsWith('part')),
    [
      "part `.`: rust (detected); no template, so the general rules and the language's usual files",
      "part `desktop`: dotnet (detected); no template, so the general rules and the language's usual files",
    ],
  );
  // Two parts in two languages, neither recorded.
  assert.deepEqual(
    result.findings.map((f) => `${f.rule}:${f.path}`),
    ['language:desktop/', 'language:structure.json'],
  );
});

test("check --all runs every part's own checks in its folder, to the end", (t) => {
  const root = scratch(t);
  write(root, 'README.md', '# site study\n');
  write(root, 'AGENTS.md', '# notes\n');
  write(root, 'core/Cargo.toml', '[package]\nname = "core"\n');
  write(
    root,
    'core/scripts/say-folder.mjs',
    "console.log('in ' + process.cwd().split(/[\\\\/]/).pop());\n",
  );
  write(root, 'web/package.json', '{}\n');
  write(root, 'web/src/main.tsx');
  write(root, 'web/scripts/pass.mjs', 'process.exit(0);\n');
  write(root, 'web/scripts/stop.mjs', "console.error('types are wrong');\nprocess.exit(3);\n");
  const state = (webCheck) =>
    write(
      root,
      'structure.json',
      JSON.stringify({
        version: 1,
        parts: [
          { root: 'web', language: 'typescript', check: webCheck },
          { root: 'core', language: 'rust', check: 'node scripts/say-folder.mjs' },
        ],
      }),
    );
  state(['node scripts/stop.mjs', 'node scripts/pass.mjs']);

  // Without --all only the structure rules run.
  const plain = run(root, 'check', '.');
  assert.equal(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /parts:/);

  const failing = run(root, 'check', '.', '--all');
  assert.equal(failing.code, 1, failing.out);
  assert.match(failing.out, /structure: 0 errors, 0 warnings/);
  assert.match(failing.out, /passed {2}part `core`: node scripts\/say-folder\.mjs\nin core/);
  assert.match(failing.out, /FAILED {2}part `web`: node scripts\/stop\.mjs\ntypes are wrong/);
  // A check that failed does not stop the ones after it.
  assert.match(failing.out, /passed {2}part `web`: node scripts\/pass\.mjs/);
  assert.match(
    failing.out,
    /parts: 3 checks run, 1 failed\n {2}part `web`: node scripts\/stop\.mjs/,
  );

  state('node scripts/pass.mjs');
  const passing = run(root, 'check', '.', '--all');
  assert.equal(passing.code, 0, passing.out);
  assert.match(passing.out, /parts: 2 checks run, 0 failed/);
  assert.equal(run(root, 'check', '.', '--all', '--json').code, 2);
});

test('code the product runs is not a tool: source that imports from scripts is reported', (t) => {
  const root = webProject(t);
  fs.rmSync(path.join(root, 'src/lib/.gitkeep'));
  write(root, 'scripts/build-rows.mjs', 'export const rows = [];\n');
  write(root, 'scripts/convert-icons.mjs', 'export const convert = () => 1;\n');
  write(root, 'src/lib/scripts/helper.ts', 'export const helper = 1;\n');
  write(
    root,
    'src/lib/rows.ts',
    "import { rows } from '../../scripts/build-rows.mjs';\nimport { helper } from './scripts/helper';\nexport const all = [rows, helper];\n",
  );
  // A test of a tool may import the tool.
  write(root, 'tests/convert-icons.test.ts', "import '../scripts/convert-icons.mjs';\n");
  const result = checker.checkStructure(root);
  assert.deepEqual(
    result.findings.map((f) => `${f.level}:${f.rule}:${f.path}`),
    ['error:scripts:scripts/build-rows.mjs'],
  );
  assert.match(
    result.findings[0].message,
    /Imported by `src\/lib\/rows\.ts`, so the product runs it/,
  );
  const row = makeRows(root).find((r) => r.path === 'scripts/build-rows.mjs');
  assert.match(row.choices, /into a part of its own when it is a server, a program or a library/);

  // Python names it by its module.
  const py = scratch(t);
  write(py, 'README.md', '# rain\n');
  write(py, 'AGENTS.md', '# notes\n');
  write(py, 'pyproject.toml', '[project]\nname = "rain"\n');
  write(py, 'src/rain/__init__.py', '');
  write(py, 'src/rain/report.py', 'from scripts.load_rows import load\n');
  write(py, 'scripts/load_rows.py', 'def load():\n    return []\n');
  write(py, 'scripts/plot_once.py', 'import scripts.load_rows\n');
  assert.deepEqual(rulesOf(py), ['scripts:scripts/load_rows.py']);
});

// --- design-system (the web template's command)

function designSystem(t) {
  const source = repo(path.join(scratch(t), 'design-system'));
  write(source, 'styles/tokens.css', ':root {\n  --color-text: #202020;\n}\n');
  write(
    source,
    'styles/tokens.ts',
    "export const tokens = { color: { text: '#202020' } } as const;\n",
  );
  write(source, 'ui/Button/Button.tsx', 'export const Button = () => null;\n');
  write(source, 'ui/Button/Button.css', '.button { color: var(--color-text); }\n');
  write(source, 'ui/Card/Card.tsx', 'export const Card = () => null;\n');
  write(source, 'assets/fonts/Demo-Regular.woff2', FONT + 'regular');
  write(source, 'node_modules/pkg/index.js');
  write(
    source,
    'design-system.map.json',
    JSON.stringify({
      tokens: { 'styles/tokens.css': 'tokens.css', 'styles/tokens.ts': '.' },
      components: { 'ui/Button': 'button', 'ui/Card': 'card' },
      fonts: { 'assets/fonts': '.' },
    }),
  );
  write(source, '.gitignore', 'node_modules/\n');
  commit(source, 'design system 1');
  return source;
}

test('design-system add brings tokens, components and fonts by the mapping and records them', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  // The source's layout is never guessed.
  fs.renameSync(path.join(source, 'design-system.map.json'), path.join(source, 'map.json'));
  const guess = run(root, 'design-system', 'add', source);
  assert.equal(guess.code, 2);
  assert.match(guess.err, /No mapping file\. The source's layout is not guessed/);
  assert.match(guess.err, /The source holds: .*styles, ui/);

  git(source, 'remote', 'add', 'origin', 'https://example.invalid/someone/design-system.git');
  const added = run(root, 'design-system', 'add', source, '--map', path.join(source, 'map.json'));
  assert.equal(added.code, 0, added.out + added.err);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  // The scaffold's placeholders gave way; nothing of the source's node_modules came along.
  assert.equal(read('src/tokens/tokens.css'), ':root {\n  --color-text: #202020;\n}\n');
  assert.equal(read('src/components/button/Button.tsx'), 'export const Button = () => null;\n');
  assert.equal(read('src/components/card/Card.tsx'), 'export const Card = () => null;\n');
  assert.equal(read('public/fonts/Demo-Regular.woff2'), FONT + 'regular');
  assert.match(added.out, /replaced the scaffold's placeholder \(4\)/);
  assert.match(added.out, /docs\/DESIGN\.md still says "Design system: not set"/);

  const manifest = JSON.parse(read('design-system.json'));
  assert.deepEqual(Object.keys(manifest.files), [
    'public/fonts/Demo-Regular.woff2',
    'src/components/button/Button.css',
    'src/components/button/Button.tsx',
    'src/components/card/Card.tsx',
    'src/tokens/tokens.css',
    'src/tokens/tokens.ts',
  ]);
  assert.equal(manifest.files['src/tokens/tokens.ts'].from, 'styles/tokens.ts');
  assert.match(manifest.files['src/tokens/tokens.ts'].sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.source.commit, git(source, 'rev-parse', 'HEAD').trim());
  // The source's address holds an account name: it is not recorded (#196).
  assert.ok(!('remote' in manifest.source));
  assert.doesNotMatch(read('design-system.json'), /someone|example\.invalid/);
  // Where the source is on this PC stays out of the repository.
  assert.doesNotMatch(
    read('design-system.json'),
    new RegExp(path.basename(path.dirname(source)), 'i'),
  );
  assert.equal(
    path.resolve(git(root, 'config', '--get', 'code-manager.designSystem').trim()),
    source,
  );
  // The structure still holds with the design system in: the empty placeholder of the fonts
  // folder gave way, and a brought component without a test is the source's to test.
  assert.match(
    added.out,
    /removed the scaffold's empty placeholder \(1\):\n {2}public\/fonts\/\.gitkeep/,
  );
  assert.deepEqual(rulesOf(root), []);
  assert.equal(run(root, 'design-system', 'add', source).code, 1, 'a second add is an update');
});

test('design-system add leaves a file of the project that is in the way', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  write(root, 'src/tokens/tokens.css', ':root { --mine: 1; }\n');
  const added = run(root, 'design-system', 'add', source);
  assert.equal(added.code, 1);
  assert.match(
    added.out,
    /in the way: the project has its own file there, which stays; not brought, not recorded \(1\):\n {2}src\/tokens\/tokens\.css/,
  );
  assert.equal(
    fs.readFileSync(path.join(root, 'src/tokens/tokens.css'), 'utf8'),
    ':root { --mine: 1; }\n',
  );
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'design-system.json'), 'utf8'));
  assert.ok(!('src/tokens/tokens.css' in manifest.files));
});

test('design-system update brings only what the project has not changed, and lists the rest', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

  // The project changes one file; the source changes that one and two others, adds one, drops one.
  write(root, 'src/components/button/Button.css', '.button { color: red; }\n');
  write(root, 'src/tokens/tokens.ts', 'export const tokens = {} as const;\n');
  write(source, 'ui/Button/Button.css', '.button { color: var(--color-text); padding: 0; }\n');
  write(source, 'ui/Button/Button.tsx', 'export const Button = () => 2;\n');
  write(source, 'styles/tokens.css', ':root {\n  --color-text: #101010;\n}\n');
  write(source, 'ui/Button/Button.test.tsx', 'export {};\n');
  fs.rmSync(path.join(source, 'ui/Card/Card.tsx'));
  commit(source, 'design system 2');

  const dry = run(root, 'design-system', 'update', '--dry-run');
  assert.match(dry.out, /nothing written/);
  assert.equal(read('src/tokens/tokens.css'), ':root {\n  --color-text: #202020;\n}\n');

  const updated = run(root, 'design-system', 'update');
  assert.equal(updated.code, 0, updated.out + updated.err);
  assert.match(
    updated.out,
    /updated \(2\):\n {2}src\/components\/button\/Button\.tsx\n {2}src\/tokens\/tokens\.css/,
  );
  assert.match(
    updated.out,
    /changed in this project AND in the source, left as they are: bring these by hand \(1\):\n {2}src\/components\/button\/Button\.css/,
  );
  assert.match(
    updated.out,
    /gone from the source, kept here \(1\):\n {2}src\/components\/card\/Card\.tsx/,
  );
  // The scaffold's own test stands where the source now has one: it is the project's file.
  assert.match(
    updated.out,
    /in the way: new in the source, but the project has its own file there \(1\):\n {2}src\/components\/button\/Button\.test\.tsx/,
  );
  assert.equal(read('src/tokens/tokens.css'), ':root {\n  --color-text: #101010;\n}\n');
  assert.equal(read('src/components/button/Button.tsx'), 'export const Button = () => 2;\n');
  assert.equal(read('src/components/button/Button.css'), '.button { color: red; }\n');
  assert.ok(fs.existsSync(path.join(root, 'src/components/card/Card.tsx')), 'never deleted');
  assert.equal(
    JSON.parse(read('design-system.json')).source.commit,
    git(source, 'rev-parse', 'HEAD').trim(),
  );

  assert.match(
    updated.out,
    /changed in this project, left as they are \(the source did not change them\) \(1\):\n {2}src\/tokens\/tokens\.ts/,
  );
  assert.equal(read('src/tokens/tokens.ts'), 'export const tokens = {} as const;\n');

  // A second update has nothing to bring, and the changed files are still listed.
  const again = run(root, 'design-system', 'update');
  assert.doesNotMatch(again.out, /^updated/m);
  assert.match(again.out, /bring these by hand \(1\):\n {2}src\/components\/button\/Button\.css/);

  // On a PC that does not know where the source is, it asks instead of guessing.
  git(root, 'config', '--unset', 'code-manager.designSystem');
  const lost = run(root, 'design-system', 'update');
  assert.equal(lost.code, 2);
  assert.match(lost.err, /Say it with --from <folder>/);
  assert.equal(run(root, 'design-system', 'update', '--from', source).code, 0);
});

test('design-system update drops the address an older version recorded, and asks without it', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  git(source, 'remote', 'add', 'origin', 'https://example.invalid/someone/design-system.git');
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  const file = path.join(root, 'design-system.json');
  const manifest = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  // A manifest as an older version wrote it, with the source's address.
  const old = manifest();
  old.source = { remote: 'https://example.invalid/someone/design-system.git', ...old.source };
  fs.writeFileSync(file, JSON.stringify(old, null, 2) + '\n');

  // A PC that does not know where the checkout is gets told how to say it, without the address.
  git(root, 'config', '--unset', 'code-manager.designSystem');
  const lost = run(root, 'design-system', 'update');
  assert.equal(lost.code, 2);
  assert.match(lost.err, /git config code-manager\.designSystem is not set/);
  assert.match(lost.err, /Say it with --from <folder>/);
  assert.match(lost.err, new RegExp(`has commit ${old.source.commit.slice(0, 12)}`));
  assert.doesNotMatch(lost.err, /someone|example\.invalid/);
  const moved = run(root, 'design-system', 'update', '--from', path.join(source, 'nowhere'));
  assert.equal(moved.code, 2);
  assert.match(moved.err, /nowhere is not there\)\. Say it with --from <folder>/);

  // A dry run writes nothing; the next update writes the source without the address.
  assert.equal(run(root, 'design-system', 'update', '--from', source, '--dry-run').code, 0);
  assert.equal(manifest().source.remote, 'https://example.invalid/someone/design-system.git');
  const updated = run(root, 'design-system', 'update', '--from', source);
  assert.equal(updated.code, 0, updated.out + updated.err);
  assert.deepEqual(manifest().source, { commit: git(source, 'rev-parse', 'HEAD').trim() });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /someone|example\.invalid/);
});

test('design-system update --remove-gone deletes only the unchanged files the source no longer has', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const exists = (file) => fs.existsSync(path.join(root, file));
  const recorded = () => Object.keys(JSON.parse(read('design-system.json')).files);

  // The source deletes a file the project left alone and one the project changed, and drops the
  // fonts from its mapping.
  write(root, 'src/components/button/Button.css', '.button { color: red; }\n');
  fs.rmSync(path.join(source, 'ui/Card/Card.tsx'));
  fs.rmSync(path.join(source, 'ui/Button/Button.css'));
  write(
    source,
    'design-system.map.json',
    JSON.stringify({
      tokens: { 'styles/tokens.css': 'tokens.css', 'styles/tokens.ts': '.' },
      components: { 'ui/Button': 'button', 'ui/Card': 'card' },
    }),
  );
  commit(source, 'design system 2');

  // Without the option nothing goes, and the output says how.
  const kept = run(root, 'design-system', 'update');
  assert.equal(kept.code, 0, kept.out + kept.err);
  assert.match(
    kept.out,
    /gone from the source, kept here \(3\):\n {2}public\/fonts\/Demo-Regular\.woff2\n {2}src\/components\/button\/Button\.css\n {2}src\/components\/card\/Card\.tsx\nhint: to delete the ones this project has not changed, run again with --remove-gone/,
  );
  assert.ok(exists('src/components/card/Card.tsx') && exists('public/fonts/Demo-Regular.woff2'));

  // A dry run lists and touches nothing, not even the backup.
  const dry = run(root, 'design-system', 'update', '--remove-gone', '--dry-run');
  assert.match(
    dry.out,
    /would remove: gone from the source, unchanged here, backed up first to \.scratch\/design-system-backup\/[^/]+\/ \(2\):\n {2}public\/fonts\/Demo-Regular\.woff2\n {2}src\/components\/card\/Card\.tsx/,
  );
  assert.ok(exists('src/components/card/Card.tsx'));
  assert.ok(!exists('.scratch'));
  assert.ok(recorded().includes('src/components/card/Card.tsx'));

  const removed = run(root, 'design-system', 'update', '--remove-gone');
  assert.equal(removed.code, 0, removed.out + removed.err);
  const backup = removed.out.match(/backed up first to (\S+)\/ \(2\)/)[1];
  assert.equal(read(`${backup}/src/components/card/Card.tsx`), 'export const Card = () => null;\n');
  assert.equal(read(`${backup}/public/fonts/Demo-Regular.woff2`), FONT + 'regular');
  assert.ok(!exists('src/components/card'), 'the folder it left empty goes');
  assert.ok(!exists('public/fonts/Demo-Regular.woff2'));
  assert.ok(exists('public/fonts'), 'a place of the mapping stays');
  // The changed one stays, recorded and listed.
  assert.equal(read('src/components/button/Button.css'), '.button { color: red; }\n');
  assert.deepEqual(recorded(), [
    'src/components/button/Button.css',
    'src/components/button/Button.tsx',
    'src/tokens/tokens.css',
    'src/tokens/tokens.ts',
  ]);
  assert.match(
    removed.out,
    /gone from the source, kept here \(1\):\n {2}src\/components\/button\/Button\.css\n(?!hint)/,
  );
  assert.deepEqual(rulesOf(root), []);
});

test('design-system update --taken records a file merged by hand, and only in the version listed', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  const css = 'src/components/button/Button.css';
  const tsx = 'src/components/button/Button.tsx';
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const recorded = () => JSON.parse(read('design-system.json')).files;
  const update = (...args) => run(root, 'design-system', 'update', ...args);
  const both =
    /in this project AND in the source, left as they are: bring these by hand \(1\):\n {2}/;
  const here = /left as they are \(the source did not change them\) \(1\):\n {2}/;
  const listed = (result, heading, file) =>
    assert.match(result.out, new RegExp(heading.source + file.replaceAll('.', '\\.')));

  write(root, css, '.button { color: red; }\n');
  write(source, 'ui/Button/Button.css', '.button { padding: 0; }\n');
  commit(source, 'design system 2');
  const first = update();
  listed(first, both, css);
  assert.match(first.out, /Button\.css\nhint: after merging one by hand, run again with --taken/);
  const merged = '.button { color: red; padding: 0; }\n';
  write(root, css, merged);

  // A dry run says what it would record and writes nothing.
  const before = read('design-system.json');
  const dry = update('--taken', css, '--dry-run');
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.match(dry.out, /would record as merged by hand/);
  assert.equal(read('design-system.json'), before);

  // A name that is not changed on both sides records nothing.
  write(root, 'src/tokens/tokens.ts', 'export const tokens = {} as const;\n');
  const wrong = ['src/components/button/Buton.css', tsx, 'src/tokens/tokens.ts', 'src/main.tsx'];
  const refused = update(...wrong.flatMap((name) => ['--taken', name]));
  assert.equal(refused.code, 1);
  assert.ok(
    refused.out.includes(
      `did not find it changed in this project AND in the source (4):\n  ${wrong.join('\n  ')}\n`,
    ),
    refused.out,
  );
  assert.equal(read('design-system.json'), before);
  assert.equal(update('--taken', '--dry-run').code, 2);

  // The source has a newer version than the one listed, first uncommitted, then committed: told,
  // not recorded. The other files are brought as always.
  write(source, 'ui/Button/Button.css', '.button { padding: 0; margin: 0; }\n');
  const uncommitted = update('--taken', css);
  assert.equal(uncommitted.code, 1);
  assert.match(uncommitted.out, /or has not committed it/);
  write(source, 'ui/Button/Button.tsx', 'export const Button = () => 2;\n');
  const seen = git(source, 'rev-parse', 'HEAD').trim().slice(0, 12);
  commit(source, 'design system 3');
  const base = recorded()[css];
  const newer = update('--taken', css);
  assert.equal(newer.code, 1);
  listed(newer, both, css);
  assert.ok(newer.out.includes(`${css} (git diff ${seen} -- ui/Button/Button.css)`), newer.out);
  assert.deepEqual(recorded()[css], base);
  assert.equal(read(tsx), 'export const Button = () => 2;\n');

  // That run listed the newer version, so it can be recorded now. The file itself stays.
  const taken = update('--taken', `./${css}`);
  assert.equal(taken.code, 0, taken.out + taken.err);
  const now = git(source, 'rev-parse', 'HEAD').trim().slice(0, 12);
  assert.ok(taken.out.includes(`version of commit ${now}, left as they are (1):\n  ${css}\n`));
  assert.equal(read(css), merged);
  assert.equal(recorded()[css].sha256, checker.hashFile(path.join(source, 'ui/Button/Button.css')));

  // From here it is this project's change only, until the source changes it again.
  write(root, 'src/tokens/tokens.ts', fs.readFileSync(path.join(source, 'styles/tokens.ts')));
  const after = update();
  listed(after, here, css);
  assert.doesNotMatch(after.out, both);
  write(source, 'ui/Button/Button.css', '.button { padding: 1px; }\n');
  commit(source, 'design system 4');
  listed(update(), both, css);

  // Without a recorded commit nothing says which version was listed: it stops before writing.
  const manifest = JSON.parse(read('design-system.json'));
  write(root, 'design-system.json', JSON.stringify({ ...manifest, source: { commit: null } }));
  const unknown = update('--taken', css);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /--taken needs the source's commit in design-system\.json/);
});

/** A made-up design system that ships only values at first; its React components come later. */
function valuesFirstDesignSystem(t) {
  const source = repo(path.join(scratch(t), 'design-system'));
  write(source, 'src/tokens/tokens.css', ':root {\n  --color-text: #202020;\n}\n');
  write(source, 'design-system.map.json', JSON.stringify({ tokens: { 'src/tokens': '.' } }));
  commit(source, 'values');
  return source;
}

/** The source maps a `components` lane in the layout `src/components/<name>/<Pascal>.tsx`. */
function addComponentsLane(source) {
  write(source, 'src/components/badge/Badge.tsx', 'export const Badge = () => "ds";\n');
  write(source, 'src/components/card/Card.tsx', 'export const Card = () => "ds";\n');
  write(
    source,
    'design-system.map.json',
    JSON.stringify({
      tokens: { 'src/tokens': '.' },
      components: { 'src/components/badge': 'badge', 'src/components/card': 'card' },
    }),
  );
  commit(source, 'components');
}

test('design-system update reads the source mapping as it is now and brings a new lane', (t) => {
  const root = webProject(t);
  const source = valuesFirstDesignSystem(t);
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  addComponentsLane(source);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

  const dry = run(root, 'design-system', 'update', '--dry-run');
  assert.match(
    dry.out,
    /new in the mapping since the last time \(2\):\n {2}components: src\/components\/badge -> src\/components\/badge\n {2}components: src\/components\/card -> src\/components\/card/,
  );
  assert.ok(!fs.existsSync(path.join(root, 'src/components/badge')), 'a dry run writes nothing');
  assert.equal(JSON.parse(read('design-system.json')).map.components, undefined);

  const updated = run(root, 'design-system', 'update');
  assert.equal(updated.code, 0, updated.out + updated.err);
  assert.match(updated.out, /by its design-system\.map\.json/);
  assert.match(
    updated.out,
    /added \(new in the source\) \(2\):\n {2}src\/components\/badge\/Badge\.tsx\n {2}src\/components\/card\/Card\.tsx/,
  );
  assert.equal(read('src/components/card/Card.tsx'), 'export const Card = () => "ds";\n');
  const manifest = JSON.parse(read('design-system.json'));
  assert.deepEqual(manifest.map.components, {
    'src/components/badge': 'badge',
    'src/components/card': 'card',
  });
  assert.ok('src/components/badge/Badge.tsx' in manifest.files);
  assert.match(read('.prettierignore'), /^src\/components\/card\/$/m);
  assert.doesNotMatch(run(root, 'design-system', 'update').out, /new in the mapping/);

  // Without a mapping in the source, the one recorded last time is used.
  fs.rmSync(path.join(source, 'design-system.map.json'));
  commit(source, 'no map');
  const recorded = run(root, 'design-system', 'update');
  assert.equal(recorded.code, 0, recorded.out + recorded.err);
  assert.match(recorded.out, /by the mapping recorded at `add` \(the source has no/);
  assert.doesNotMatch(recorded.out, /gone from the source/);
});

/** A project that took one badge out of everything the source maps, and the source moved on. */
function projectWithSelection(t) {
  const root = webProject(t);
  const source = valuesFirstDesignSystem(t);
  addComponentsLane(source);
  const chosen = path.join(scratch(t), 'chosen.json');
  const choose = (map) => fs.writeFileSync(chosen, JSON.stringify(map));
  choose({ components: { 'src/components/badge/Badge.tsx': 'badge/Badge.tsx' } });
  const added = run(root, 'design-system', 'add', source, '--map', chosen);
  assert.equal(added.code, 0, added.out + added.err);
  // A part mapped later, and a change in the one the project has.
  write(source, 'src/components/chip/Chip.tsx', 'export const Chip = () => "ds";\n');
  write(source, 'src/components/badge/Badge.tsx', 'export const Badge = () => "ds 2";\n');
  const map = JSON.parse(fs.readFileSync(path.join(source, 'design-system.map.json'), 'utf8'));
  map.components['src/components/chip'] = 'chip';
  write(source, 'design-system.map.json', JSON.stringify(map));
  commit(source, 'chip');
  const file = path.join(root, 'design-system.json');
  return {
    root,
    source,
    chosen,
    choose,
    record: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    /** Writes the record as it was before it said whose mapping it is, at a commit of choice. */
    makeOlder(commitOf = (now) => now) {
      const { ownMap: _, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
      older.source.commit = commitOf(older.source.commit);
      fs.writeFileSync(file, JSON.stringify(older, null, 2) + '\n');
    },
  };
}

const KEPT = /^kept this project's own selection, so nothing outside it comes in; --map <file> /m;
const BADGE = 'src/components/badge/Badge.tsx';

test('design-system update keeps to the files a project chose with add --map', (t) => {
  const { root, record } = projectWithSelection(t);
  assert.equal(record().ownMap, true);
  const { map } = record();

  const dry = run(root, 'design-system', 'update', '--dry-run');
  assert.equal(dry.code, 0, dry.out + dry.err);
  assert.match(dry.out, KEPT);
  assert.doesNotMatch(dry.out, /new in the mapping|added|dropped|gone from|not certain/);

  const updated = run(root, 'design-system', 'update');
  assert.match(updated.out, KEPT);
  assert.match(updated.out, /updated \(1\):\n {2}src\/components\/badge\/Badge\.tsx/);
  assert.deepEqual(Object.keys(record().files), [BADGE]);
  assert.deepEqual(record().map, map);
  assert.equal(record().ownMap, true);
  assert.ok(!fs.existsSync(path.join(root, 'src/components/chip')));
});

test('design-system update --map changes what a project chose, and back to everything', (t) => {
  const { root, source, chosen, choose, record } = projectWithSelection(t);
  const everything = path.join(source, 'design-system.map.json');

  // A mapping that names nothing real changes nothing.
  choose({ components: { 'src/components/none': 'none' } });
  const wrong = run(root, 'design-system', 'update', '--map', chosen);
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /names what the source does not have: src\/components\/none/);
  const missing = run(root, 'design-system', 'update', '--map', chosen + '.none');
  assert.equal(missing.code, 2);
  assert.match(missing.err, /no mapping file/);
  assert.deepEqual(Object.keys(record().files), [BADGE]);

  // Another choice: one part more, and it is kept from then on.
  choose({ components: { 'src/components/badge': 'badge', 'src/components/card': 'card' } });
  const wider = run(root, 'design-system', 'update', '--map', chosen);
  assert.equal(wider.code, 0, wider.out + wider.err);
  assert.match(wider.out, /by the mapping given with --map/);
  assert.match(
    wider.out,
    /added \(new in the source\) \(1\):\n {2}src\/components\/card\/Card\.tsx/,
  );
  assert.equal(record().ownMap, true);
  assert.match(run(root, 'design-system', 'update').out, KEPT);
  assert.deepEqual(Object.keys(record().files), [BADGE, 'src/components/card/Card.tsx']);

  // The source's own mapping: everything, and what it maps later too.
  const all = run(root, 'design-system', 'update', '--map', everything);
  assert.equal(all.code, 0, all.out + all.err);
  assert.equal(record().ownMap, false);
  assert.ok('src/components/chip/Chip.tsx' in record().files);
  write(source, 'src/lib/layout/layout.ts', 'export const layout = 1;\n');
  const map = JSON.parse(fs.readFileSync(everything, 'utf8'));
  write(source, 'design-system.map.json', JSON.stringify({ ...map, lib: { 'src/lib': '.' } }));
  commit(source, 'layout');
  const later = run(root, 'design-system', 'update');
  assert.doesNotMatch(later.out, KEPT);
  assert.ok('src/lib/layout/layout.ts' in record().files);

  // A project that took everything may choose later. What it leaves out stays until it is removed.
  choose({ components: { 'src/components/badge': 'badge' } });
  const fewer = run(root, 'design-system', 'update', '--map', chosen, '--remove-gone');
  assert.equal(fewer.code, 0, fewer.out + fewer.err);
  assert.equal(record().ownMap, true);
  assert.deepEqual(Object.keys(record().files), [BADGE]);
  assert.match(run(root, 'design-system', 'update').out, KEPT);
});

test('design-system update finds out whether an older record is a choice of the project', (t) => {
  // It leaves out part of what the source mapped at the recorded commit: a choice.
  const chose = projectWithSelection(t);
  chose.makeOlder();
  const kept = run(chose.root, 'design-system', 'update');
  assert.equal(kept.code, 0, kept.out + kept.err);
  assert.match(kept.out, KEPT);
  assert.doesNotMatch(kept.out, /not certain/);
  assert.deepEqual(Object.keys(chose.record().files), [BADGE]);
  assert.equal(chose.record().ownMap, true, 'written down for the next time');

  // The commit is not in this checkout: the choice is kept, and the doubt is said.
  const lost = projectWithSelection(t);
  lost.makeOlder(() => '0'.repeat(40));
  const doubt = run(lost.root, 'design-system', 'update');
  assert.equal(doubt.code, 0, doubt.out + doubt.err);
  assert.match(doubt.out, /^not certain that this project chose its files/m);
  assert.match(doubt.out, KEPT);
  assert.deepEqual(Object.keys(lost.record().files), [BADGE]);

  // It took everything there was at that commit, and the Design System program added a part since:
  // an entry more is no choice, so what the source maps now comes in.
  const all = projectWithSelection(t);
  fs.rmSync(path.join(all.root, 'design-system.json'));
  const source = all.source;
  git(source, 'checkout', '-q', 'HEAD~1');
  assert.equal(run(all.root, 'design-system', 'add', source, '--replace', BADGE).code, 0);
  assert.equal(all.record().ownMap, false);
  git(source, 'checkout', '-q', 'main');
  all.makeOlder();
  const more = all.record();
  more.map.components['src/components/later'] = 'later';
  write(all.root, 'design-system.json', JSON.stringify(more));
  const followed = run(all.root, 'design-system', 'update');
  assert.equal(followed.code, 0, followed.out + followed.err);
  assert.doesNotMatch(followed.out, KEPT);
  assert.ok('src/components/chip/Chip.tsx' in all.record().files);
  assert.equal(all.record().ownMap, false);
});

test('design-system --replace swaps a stand-in in the way for the source file, backed up first', (t) => {
  const root = webProject(t);
  const source = valuesFirstDesignSystem(t);
  assert.equal(run(root, 'design-system', 'add', source).code, 0);
  // The project's stand-in, made under the design system's naming rule, with a file of its own.
  write(root, 'src/components/card/Card.tsx', 'export const Card = () => "stand-in";\n');
  write(root, 'src/components/card/Card.css', '.card { color: red; }\n');
  write(root, 'src/components/card/Card.test.tsx', 'export {};\n');
  commit(root, 'stand-in');
  addComponentsLane(source);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const standIn = 'export const Card = () => "stand-in";\n';

  // Without the option it stays, unrecorded, and the output says how to swap it.
  const left = run(root, 'design-system', 'update');
  assert.equal(left.code, 0, left.out + left.err);
  assert.match(
    left.out,
    /in the way: new in the source, but the project has its own file there \(1\):\n {2}src\/components\/card\/Card\.tsx\nhint: to take the source's instead, run again with --replace/,
  );
  assert.equal(read('src/components/card/Card.tsx'), standIn);
  assert.ok(!('src/components/card/Card.tsx' in JSON.parse(read('design-system.json')).files));

  // A dry run shows the swap and writes nothing, not even the backup.
  const dry = run(root, 'design-system', 'update', '--dry-run', '--replace', 'src/components/**');
  assert.match(
    dry.out,
    /would replace the project's own file, backed up first to \.scratch\/design-system-backup\/[^/]+\/ \(1\):\n {2}src\/components\/card\/Card\.tsx/,
  );
  assert.equal(read('src/components/card/Card.tsx'), standIn);
  assert.ok(!fs.existsSync(path.join(root, '.scratch')));

  const swapped = run(
    root,
    'design-system',
    'update',
    '--replace',
    'src/components/**',
    '--replace',
    'src/pages/Nothing.tsx',
  );
  assert.equal(swapped.code, 0, swapped.out + swapped.err);
  const backup = swapped.out.match(/backed up first to (\S+)\/ \(1\)/)[1];
  assert.equal(read(`${backup}/src/components/card/Card.tsx`), standIn);
  assert.equal(read('src/components/card/Card.tsx'), 'export const Card = () => "ds";\n');
  assert.equal(read('src/components/card/Card.css'), '.card { color: red; }\n', 'never touched');
  assert.match(
    swapped.out,
    /--replace took no file in the way \(1\):\n {2}src\/pages\/Nothing\.tsx/,
  );
  assert.equal(
    JSON.parse(read('design-system.json')).files['src/components/card/Card.tsx'].from,
    'src/components/card/Card.tsx',
  );
  // The backup is scratch: git ignores it and the structure check passes.
  assert.equal(git(root, 'status', '--porcelain', '--', '.scratch'), '');
  assert.deepEqual(rulesOf(root), []);

  // A recorded file the project changed is not replaced by it: it stays a hand job.
  write(root, 'src/components/card/Card.tsx', 'export const Card = () => "mine";\n');
  const changed = run(root, 'design-system', 'update', '--replace', 'src/components/card');
  assert.match(changed.out, /changed in this project, left as they are/);
  assert.match(changed.out, /--replace took no file in the way/);
  assert.equal(read('src/components/card/Card.tsx'), 'export const Card = () => "mine";\n');
});

test('design-system add --replace takes the source file over a file of the project', (t) => {
  const root = webProject(t);
  const source = designSystem(t);
  write(root, 'src/tokens/tokens.css', ':root { --mine: 1; }\n');
  const added = run(root, 'design-system', 'add', source, '--replace', 'src/tokens/tokens.css');
  assert.equal(added.code, 0, added.out + added.err);
  const backup = added.out.match(/backed up first to (\S+)\/ \(1\)/)[1];
  assert.equal(
    fs.readFileSync(path.join(root, backup, 'src/tokens/tokens.css'), 'utf8'),
    ':root { --mine: 1; }\n',
  );
  assert.equal(
    fs.readFileSync(path.join(root, 'src/tokens/tokens.css'), 'utf8'),
    ':root {\n  --color-text: #202020;\n}\n',
  );
});

/**
 * A made-up design system laid out like a real one: values, a React component, layout modules
 * that import the values by a relative path, fonts, a picture and a browser build. Several of its
 * files break the web template's rules about a file's form, as a source with rules of its own may.
 */
function fullDesignSystem(t) {
  const source = repo(path.join(scratch(t), 'design-system'));
  write(source, 'src/tokens/tokens.css', ':root {\n  --color-text: #202020;\n}\n');
  write(source, 'src/tokens/ui/ui.tokens.css', ':root {\n  --space-1: 4px;\n}\n');
  write(source, 'src/tokens/tokens.ts', "export const tokens = { text: '#202020' } as const;\n");
  write(source, 'src/components/badge/Badge.tsx', 'export const Badge = () => null;\n');
  // Modules without a screen: no `<Name>.tsx`, a name in capitals, plain JavaScript, a test with
  // no file of its name beside it, and code Prettier would write otherwise.
  write(
    source,
    'src/lib/layout/layout.ts',
    "import { tokens } from '../../tokens/tokens';\nexport const ink = tokens.text;\n",
  );
  write(source, 'src/lib/layout/Parts.A3.css', '.sheet { width: 420mm; }\n');
  write(source, 'src/lib/layout/overlay.js', 'export const overlay = 1;\n');
  write(source, 'src/lib/layout/topics/look.test.ts', 'export {};\n');
  write(source, 'src/lib/templates/cover.ts', 'export const cover   =   {slots:["title"]}\n');
  write(source, 'public/fonts/inter/Inter-Regular.woff2', FONT + 'regular');
  write(source, 'public/fonts/inter/LICENSE', 'Open Font License, the Inter family\n');
  write(source, 'public/images/brand/mark-ink.png', 'PNG-BYTES-'.repeat(12));
  write(source, 'public/lib/design-system.js', 'window.Layout = {};\n');
  write(
    source,
    'design-system.map.json',
    JSON.stringify({
      tokens: {
        'src/tokens/tokens.css': 'tokens.css',
        'src/tokens/tokens.ts': 'tokens.ts',
        'src/tokens/ui': 'ui',
      },
      components: { 'src/components/badge': 'badge' },
      lib: { 'src/lib/layout': 'layout', 'src/lib/templates': 'templates' },
      fonts: { 'public/fonts': '.' },
      images: { 'public/images/brand': 'brand' },
      public: { 'public/lib': 'lib' },
    }),
  );
  commit(source, 'design system 1');
  return source;
}

test('design-system add takes modules, pictures and served files, and the web check passes on them', (t) => {
  const root = webProject(t);
  write(root, '.prettierignore', 'coverage/\n');
  commit(root, 'own ignore line');
  const source = fullDesignSystem(t);
  const added = run(root, 'design-system', 'add', source);
  assert.equal(added.code, 0, added.out + added.err);
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  // Each kind lands in its own place; the modules keep the path their imports count on.
  for (const file of [
    'src/lib/layout/layout.ts',
    'src/lib/templates/cover.ts',
    'src/tokens/ui/ui.tokens.css',
    'public/images/brand/mark-ink.png',
    'public/lib/design-system.js',
    'public/fonts/inter/LICENSE',
  ])
    assert.ok(fs.existsSync(path.join(root, file)), file);
  assert.equal(Object.keys(JSON.parse(read('design-system.json')).files).length, 13);
  assert.match(added.out, /removed the scaffold's empty placeholder \(2\)/);
  assert.ok(!fs.existsSync(path.join(root, 'src/lib/.gitkeep')));

  // The places the mapping fills are kept out of Prettier, beside the project's own lines.
  const ignore = read('.prettierignore');
  assert.equal(
    ignore,
    'coverage/\n\n# design-system: brought by `code-manager design-system`, formatted where they come from\n' +
      [
        'public/fonts/',
        'public/images/brand/',
        'public/lib/',
        'src/components/badge/',
        'src/lib/layout/',
        'src/lib/templates/',
        'src/tokens/tokens.css',
        'src/tokens/tokens.ts',
        'src/tokens/ui/',
      ].join('\n') +
      '\n# end design-system\n',
  );

  // The check passes with the brought files in, and says why they are left alone.
  const result = checker.checkStructure(root);
  assert.deepEqual(
    result.findings.map((f) => `${f.rule}:${f.path}`),
    [],
  );
  assert.match(result.notes.join('\n'), /13 file\(s\) brought by a design system/);
  // The same faults in the project's own files are still found.
  write(root, 'src/lib/layout/Extra.A3.css', '.extra { width: 1mm; }\n');
  write(root, 'src/components/chart/chart.ts', 'export const chart = 1;\n');
  write(root, 'src/lib/helper.js', 'export const helper = 1;\n');
  assert.deepEqual(rulesOf(root), [
    'name:src/lib/layout/Extra.A3.css',
    'unit:src/components/chart/',
    'kind:src/lib/helper.js',
  ]);
  // `plan` never moves a brought file: `update` finds it only where the mapping put it.
  const plan = JSON.parse(planOf(root));
  assert.ok(
    [...plan.moves.map((m) => m.from), ...plan.undecided.map((r) => r.path)].every(
      (where) =>
        !where.startsWith('src/lib/layout/layout') && !where.startsWith('src/lib/templates'),
    ),
  );

  // Prettier, run as the template's `format:check` runs it, passes over the unformatted module.
  const prettier = path.join(
    SKILL,
    '..',
    '..',
    '..',
    '..',
    'node_modules',
    'prettier',
    'bin',
    'prettier.cjs',
  );
  fs.rmSync(path.join(root, 'src/lib/layout/Extra.A3.css'));
  fs.rmSync(path.join(root, 'src/lib/helper.js'));
  fs.rmSync(path.join(root, 'src/components/chart'), { recursive: true });
  const format = spawnSync(
    process.execPath,
    [prettier, '--check', '{src,tests,scripts}/**/*.{ts,tsx,css,mjs,json}', '*.{json,ts,html}'],
    // Without Node's cache, which Prettier leaves in the temp folder.
    { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' } },
  );
  assert.equal(format.status, 0, format.stdout + format.stderr);

  // `update` keeps the block one block, and the project's own line stays.
  write(
    source,
    'src/lib/layout/layout.ts',
    "import { tokens } from '../../tokens/tokens';\nexport const ink = tokens.text + '';\n",
  );
  commit(source, 'design system 2');
  assert.equal(run(root, 'design-system', 'update').code, 0);
  assert.equal(read('.prettierignore'), ignore);
});

test('a project without a template may keep design-system.json at its root', (t) => {
  const root = path.join(scratch(t), 'tool');
  assert.equal(run(os.tmpdir(), 'init', root, '--offline').code, 0);
  write(root, 'design-system.json', '{ "version": 1, "files": {} }\n');
  assert.deepEqual(rulesOf(root), []);
});

test("a design system's own repository may keep its design-system.map.json at its root", (t) => {
  const root = path.join(scratch(t), 'design-system');
  assert.equal(run(os.tmpdir(), 'init', root, '--offline').code, 0);
  write(root, 'design-system.map.json', '{ "tokens": ["tokens"] }\n');
  assert.deepEqual(rulesOf(root), []);
});

// --- page (the template for a page without a build)

test('init --template page makes a page that opens without a build, and its check passes', (t) => {
  const root = repo(path.join(scratch(t), 'deck'));
  const made = run(os.tmpdir(), 'init', root, '--template', 'page', '--add');
  assert.equal(made.code, 0, made.out + made.err);
  for (const file of ['index.html', 'page.css', 'page.js', 'content/content.js', 'fonts/.gitkeep'])
    assert.ok(fs.existsSync(path.join(root, file)), file);
  assert.ok(!fs.existsSync(path.join(root, 'package.json')), 'no build, no packages');
  const result = checker.checkStructure(root);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.assumed, ['part `.`: the `page` template (stated in structure.json)']);
  assert.equal(result.parts.find((part) => part.root === '.').language, 'html');
  // Its own code beside the page is at home; a folder outside the tree is not.
  write(root, 'theme.css', ':root {}\n');
  write(root, 'assets/logo.svg', '<svg/>\n');
  assert.deepEqual(rulesOf(root), ['tree:assets/']);
});

// --- The skill's own files

test('the skill ships its tool, its rules and its templates, and its documents match the code', () => {
  const real = setupContent();
  const base = 'claude/skills/code-manager/';
  for (const file of [
    'SKILL.md',
    'references/structure.md',
    'references/documents.md',
    'references/ai-access.md',
    'references/design-system.md',
    'references/stages.md',
    'scripts/code-manager.mjs',
    'scripts/check-structure.mjs',
    'templates/web/rules.json',
    'templates/web/design-system.mjs',
    'templates/web/files/package.json.tmpl',
    'templates/page/rules.json',
    'templates/page/files/index.html.tmpl',
    'templates/general/files/AGENTS.md.tmpl',
    'templates/general/files/CLAUDE.md.tmpl',
  ])
    assert.ok(real.has(base + file), file);
  // A template is stored under names no tool takes for a live file of this repository.
  for (const file of real.keys())
    if (file.startsWith(base + 'templates/') && file.includes('/files/'))
      assert.match(file, /\.tmpl$/, file);

  const structure = real.get(base + 'references/structure.md');
  for (const name of [
    checker.SCRATCH,
    checker.CONFIG,
    ...checker.ROOT_FILES,
    ...checker.ROOT_FOLDERS,
  ])
    assert.ok(structure.includes('`' + name), `structure.md does not name ${name}`);
  for (const name of [
    ...checker.CONVENTIONAL_NAMES,
    checker.LICENCE_FOLDER,
    ...checker.DATA_ENDINGS,
    checker.DATA_FOLDER,
  ])
    assert.ok(structure.includes('`' + name + '`'), `structure.md does not name ${name}`);
  // The licences are of the conventional names, and the documents call none of them by another list.
  for (const name of checker.LICENCE_NAMES)
    assert.ok(checker.CONVENTIONAL_NAMES.includes(name), name);
  for (const language of Object.values(checker.LANGUAGES))
    for (const name of language.rootFiles) assert.ok(structure.includes('`' + name + '`'), name);
  const web = JSON.parse(real.get(base + 'templates/web/rules.json'));
  for (const name of [...web.rootFiles, ...web.rootFolders, ...web.folders.src.folders])
    assert.ok(structure.includes('`' + name), `structure.md does not name ${name}`);
  assert.match(structure, /^## General rules$/m);
  assert.match(structure, /^## Template: web$/m);
  assert.match(structure, /^## Template: page$/m);
  const page = JSON.parse(real.get(base + 'templates/page/rules.json'));
  assert.equal(page.language, 'html');
  for (const name of [...page.rootFiles, ...page.rootFolders])
    assert.ok(structure.includes('`' + name), `structure.md does not name ${name}`);

  // The languages: the table is in languages.md, the record's keys and the rule in structure.md.
  assert.ok(real.has(base + 'references/languages.md'));
  const languages = real.get(base + 'references/languages.md');
  for (const name of [...checker.LANGUAGES_BY_KIND, 'python', 'cpp']) {
    assert.ok(name in checker.PART_LANGUAGES, name);
    assert.ok(structure.includes('`' + name + '`'), `structure.md does not name ${name}`);
  }
  assert.equal(web.language, 'typescript');
  for (const row of [
    '| TypeScript',
    '| Rust |',
    '| C# |',
    '| Python |',
    '| C++, that layer only |',
    '| HTML, CSS and plain JavaScript (`html`), the `page` template |',
  ])
    assert.ok(languages.includes(row), `languages.md has no row ${row}`);
  // Python is the row that needs a reason, and there is no gate of measuring first.
  assert.match(languages, /^### When Python$/m);
  // Rust is the default outside the browser; TypeScript there needs its reason (#415).
  assert.match(
    languages,
    /^\| What runs on its own, outside a browser .*\| Rust \| memory \(user, 2026-12-26\)/m,
  );
  assert.match(languages, /^### When TypeScript outside the browser$/m);
  assert.doesNotMatch(languages, /budget|measure/i);
  assert.match(languages, /^## What was checked$/m);
  for (const key of ['`parts[].language`', '`parts[].why`', '`parts[].check`', '`contracts/`'])
    assert.ok(structure.includes(key), key);
  assert.match(structure, /^### Three kinds of code \(`scripts`\)$/m);
  // The three further templates are described and not built.
  for (const name of ['python', 'rust', 'csharp']) {
    assert.match(structure, new RegExp(`^### ${name} \\(not built\\)$`, 'm'));
    assert.ok(![...real.keys()].some((file) => file.startsWith(`${base}templates/${name}/`)), name);
  }

  const skill = real.get(base + 'SKILL.md');
  assert.match(skill, /^---\nname: code-manager\ndescription: [A-Z][a-z]+s /);
  for (const phrase of [
    '웹 프로젝트 시작해줘',
    '프로젝트 틀 잡아줘',
    '폴더 정리해줘',
    '폴더 구조 점검',
    '문서 틀 만들어줘',
    '코드 정리',
  ])
    assert.ok(skill.includes(phrase), phrase);
  for (const command of [
    'init',
    'deps',
    'check',
    'plan',
    'apply',
    'design-system add',
    'design-system update',
  ])
    assert.match(skill, new RegExp('`' + command + '[ `]'), command);
  for (const other of ['paseo-workflow', 'figma-to-html', 'ui-review', 'media-to-web'])
    assert.ok(skill.includes('`' + other + '`'), other);
  assert.match(skill, /never invents a look/i);
  assert.match(skill, /never deletes/i);
  assert.ok(skill.includes('`references/languages.md`'));
  assert.ok(skill.includes('`references/ai-access.md`'));
  assert.ok(skill.includes('`references/design-system.md`'));
  // The stages of app-level work: one page, pointed at by the skill and the documents page.
  assert.ok(skill.includes('`references/stages.md`'));
  const stages = real.get(base + 'references/stages.md');
  assert.ok(real.get(base + 'references/documents.md').includes('`stages.md`'));
  for (const stage of ['1. Promise', '2. Behaviour', '3. Order', '4. Screens', '5. Features'])
    assert.ok(stages.includes('| ' + stage + ' |'), stage);
  for (const other of ['figma-to-html', 'html-to-figma', 'link-figma-and-html'])
    assert.ok(stages.includes('`' + other + '`'), other);
  assert.match(stages, /AI self-review \(default\)/);
  assert.match(stages, /User gate per stage/);
  assert.match(skill, /\*\*Which language, before the first file\.\*\*/);
  assert.match(skill, /`--all`/);

  const documents = real.get(base + 'references/documents.md');
  for (const name of [
    'CLAUDE.md',
    'AGENTS.md',
    'README.md',
    'docs/PRD.md',
    'docs/SPEC.md',
    'docs/DESIGN.md',
    'docs/PLAN.md',
    'docs/adr/ADR-NNN-title.md',
    'SKILLS.md',
    'paseo.json',
    '.worktreeinclude',
    '.mcp.json',
    '.gitignore',
    'structure.json',
  ])
    assert.ok(documents.includes('`' + name + '`'), name);

  // The global rules point at the skill and keep their two lines.
  const rules = real.get('claude/CLAUDE.md');
  const folders = rules.split('## Project folders and code\n')[1].split('\n## ')[0];
  assert.match(folders, /`code-manager` skill/);
  assert.match(folders, /stay out of git through `\.gitignore`/);
  assert.match(folders, /Never move, rename, or delete the user's files without approval/);
  assert.doesNotMatch(folders, /no fixed template/);
  // The language of new code is the skill's table, in one line that copies none of it.
  assert.match(
    folders,
    /^- The language of new code is chosen by that skill's table .*Never by habit\.$/m,
  );
  assert.doesNotMatch(folders, /Rust|Python|TypeScript/);
});
