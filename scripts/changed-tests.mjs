// `npm run test:changed`: runs the tests that the files changed since origin/main can break, on the
// Rust engine too when a change can reach it (docs/PLAN.md section 1). Whatever it is unsure of runs
// everything. `--list` only prints the choice; what follows goes to `node --test`.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** A change of these can break any test. */
const SHARED =
  /^(package(-lock)?\.json|tsconfig.*\.json|scripts\/changed-tests\.mjs|tests\/helpers\/engine\/.*)$/;
/** Nothing runs these. A test that reads one of them names it, and is then chosen for that. */
const NOT_RUN =
  /^(docs\/|setup-manifest\/README\.md$|assets\/|contracts\/|\.github\/|\.claude\/|src\/(ui|desktop|control)\/|scripts\/|vite\.config\.ts$|[^/]*\.md$|LICENSE$|\.[^/]+$|(paseo|structure)\.json$)/;
/** The tests that look at all of `setup-content/`. */
const CONTENT = /^(ai-settings|skill-copies|skills-no-pycache|hook-switch|setup-paseo)\./;
/**
 * The parts of the engine: their files, and which of the tests that start an engine ask them. Such a
 * test that no part names runs for a change of any part.
 */
const PARTS = {
  accounts: {
    files: /^src\/(core|engine\/src)\/accounts\//,
    tests:
      /^(account|auto-switch|default-login|low-usage|quit-during|sign-in-again|signed-out|switch-int|token-refresh|compare-engines)/,
  },
  connections: {
    files: /^src\/(core|engine\/src)\/connections\//,
    tests: /^(connection-|deploy-login|github-login|secret-store-deploy)/,
  },
  keys: {
    files: /^src\/(core\/secret-store\.ts$|engine\/src\/keys\/)/,
    tests: /^(secret-store|compare-engines)/,
  },
  launcher: {
    files:
      /^src\/(core\/launcher\/|server\/launcher-routes\.ts$|engine\/src\/(launcher|paseo)\.rs$)/,
    tests: /^launcher/,
  },
  setup: {
    files: /^src\/(core\/setup\/|server\/setup-routes\.ts$|engine\/src\/setup\/)/,
    tests: /^setup-/,
  },
};
const isFact = (file) => /^setup-manifest\/.+\.(jsonc|ps1|py)$/.test(file);
/**
 * A fact of the setup is to the tests what gives it out: the catalog, or whatever uses the others. A
 * record is the test that compares with it.
 */
const asCode = (file) =>
  isFact(file)
    ? `src/core/${/\/(catalog|pins)\.jsonc$/.test(file) ? 'setup/manifest' : 'setup-manifest'}.ts`
    : file.replace(/^tests\/recorded\/(.+)\.snapshot$/, 'tests/$1.test.mjs');
const partOf = (file) => Object.keys(PARTS).find((name) => PARTS[name].files.test(file));
/** They put the parts together, so what they use says nothing about a part. */
const WIRING = /^src\/(server\/[^/]+\.ts|core\/cli\.ts|engine\/src\/(main|routes|server)\.rs)$/;

const START_ENGINE = 'tests/helpers/engine/start-engine.mjs';
const RECORDED = 'tests/helpers/engine/recorded.mjs';
/** The tests' own reader of the facts. */
const FACTS = 'tests/helpers/setup-facts.mjs';
const text = (file) => readFileSync(root + file, 'utf8');
const listed = (folder) =>
  readdirSync(root + folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      posix.relative(
        root.replaceAll('\\', '/'),
        `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/'),
      ),
    );

/** Their files are made up, or examples, and named like the ones here. */
const MADE_UP = /^tests\/(code-manager|changed-tests)\./;
const known = new Map();
/** The files and folders that `file` names: what it imports, starts or reads. */
function named(file) {
  if (known.has(file)) return known.get(file);
  const found = new Set();
  known.set(file, found);
  if (!/\.(ts|tsx|mjs|js)$/.test(file)) return found;
  const inTests = /^(tests|scripts)\//.test(file) && !MADE_UP.test(file);
  for (const [, , name] of text(file).matchAll(/(['"`])([\w@./ -]+)\1/g)) {
    const places = [posix.join(posix.dirname(file), name)];
    if (inTests) places.push(posix.normalize(name));
    if (inTests && name.startsWith('claude/skills/')) places.push('setup-content/' + name);
    for (const place of places) {
      if (place.startsWith('..') || !existsSync(root + place)) continue;
      // A skill's scripts read what lies beside them.
      const skill = /^setup-content\/claude\/skills\/[^/]+\//.exec(place)?.[0];
      if (statSync(root + place).isFile()) found.add(place);
      // `src` or `docs` alone is a word more often than a folder.
      else if (inTests && /\w\/\w/.test(place)) found.add(posix.join(place, '/'));
      if (skill && file.startsWith('tests/')) found.add(skill);
    }
  }
  return found;
}

/** Everything a test reaches. The engine it starts is left to PARTS. */
function reached(test) {
  const all = new Set([test]);
  for (const file of all)
    if (file !== START_ENGINE && !file.endsWith('/')) for (const next of named(file)) all.add(next);
  return all;
}

const engineSource = [...listed('src/core'), ...listed('src/server'), ...listed('src/engine/src')];
/** The parts that `file` is in or that use it, or undefined when it is in none itself. */
function partsWith(file) {
  if (!partOf(file)) return undefined;
  const users = new Set([file]);
  for (const used of users) {
    // Rust names a module, the others a file.
    const module = /^src\/engine\/src\/(\w+)/.exec(used)?.[1];
    for (const user of engineSource) {
      if (WIRING.test(user) && !partOf(user)) continue;
      const uses = module
        ? user.endsWith('.rs') && new RegExp(`\\b${module}::`).test(text(user))
        : named(user).has(used);
      if (uses) users.add(user);
    }
  }
  const parts = [...users].map(partOf);
  return parts.includes(undefined) ? undefined : new Set(parts);
}

/** `{ node, rust, why }`: the test files to run on each engine, for these changed files. */
export function testsFor(changed) {
  const tests = readdirSync(root + 'tests')
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => 'tests/' + name);
  const engineTests = tests.filter((file) => text(file).includes('engineTests('));
  const reach = new Map(tests.map((file) => [file, reached(file)]));
  const node = new Set();
  const rust = new Set();
  const why = new Map();
  for (const name of changed) {
    const file = asCode(name);
    const chosen = new Set();
    const add = (list) => list.forEach((test) => chosen.add(test));
    const parted = /^src\/(core|server|engine)\//.test(file);
    let sure = parted || NOT_RUN.test(file);
    add(
      tests.filter((test) =>
        [...reach.get(test)].some((to) => to === file || (to.endsWith('/') && file.startsWith(to))),
      ),
    );
    if (parted) {
      const parts = partsWith(file);
      const asks = engineTests.filter((test) => {
        const name = posix.basename(test);
        const of = Object.keys(PARTS).filter((part) => PARTS[part].tests.test(name));
        return !parts || !of.length || of.some((part) => parts.has(part));
      });
      const isRust = file.startsWith('src/engine/');
      if (!isRust) add(asks);
      // The Rust engine has the same facts of the setup, and goes on with what the Node engine wrote.
      const both = isRust || !parts || parts.has('setup');
      for (const test of asks) if (both || reach.get(test).has(RECORDED)) rust.add(test);
    }
    if (isFact(name))
      for (const test of tests.filter((test) => reach.get(test).has(FACTS))) {
        chosen.add(test);
        if (engineTests.includes(test)) rust.add(test);
      }
    if (file.startsWith('setup-content/')) {
      add(tests.filter((test) => CONTENT.test(posix.basename(test))));
      sure = true;
    }
    if (tests.includes(file)) {
      sure = true;
      if (engineTests.includes(file)) rust.add(file);
    }
    if (/^tests\/helpers\//.test(file) && chosen.size) {
      sure = true;
      engineTests.filter((test) => chosen.has(test)).forEach((test) => rust.add(test));
    }
    // A test that is gone.
    if (/^tests\/[^/]+\.test\.mjs$/.test(file)) sure = true;
    if (SHARED.test(file) || !sure) {
      add(tests);
      engineTests.forEach((test) => rust.add(test));
    }
    chosen.forEach((test) => node.add(test));
    why.set(name, chosen.size === tests.length ? 'all' : chosen.size);
  }
  return { node: [...node].sort(), rust: [...rust].sort(), why };
}

function changedFiles() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('merge-base', 'origin/main', 'HEAD').trim();
  const lines =
    git('diff', '--name-only', '--no-renames', '-z', base) +
    git('ls-files', '--others', '--exclude-standard', '-z');
  return [...new Set(lines.split('\0').filter(Boolean))];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = process.argv.slice(2);
  const { node, rust, why } = testsFor(changedFiles());
  for (const [file, count] of why) console.log(`${String(count).padStart(4)}  ${file}`);
  console.log(`\n${node.length} test files\n${node.join('\n')}`);
  if (rust.length)
    console.log(`\n${rust.length} of them on the Rust engine too\n${rust.join('\n')}`);
  if (options.includes('--list')) process.exit();
  const run = (args) =>
    spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }).status ?? 1;
  const failed =
    (node.length && run(['--test', ...options, ...node])) ||
    (rust.length && run(['scripts/check-rust-engine.mjs', ...options, ...rust]));
  process.exit(failed || 0);
}
