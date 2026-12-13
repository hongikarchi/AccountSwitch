// Sets up, checks and tidies the folders and documents of a code project.
//
// The rules are in `references/structure.md` and `references/documents.md` of the `code-manager`
// skill; `check-structure.mjs` beside this file is their code. This file is the commands around
// it. It needs only Node 22 or newer and git; `init` with a template that names packages also
// needs npm and the network once.
//
//   node code-manager.mjs init <folder> [--template <name>] [--lang <code>] [--name <name>]
//                                       [--prd] [--add] [--offline] [--dry-run]
//       The document set, `structure.json`, the scratch folder's ignore line and the checker;
//       with --template also that template's tree (`web`); with --prd also `docs/PRD.md`, for a
//       product people use. Never overwrites a file. In a folder that is not empty it only lists
//       what it would add and what is in the way; --add then adds the missing files. --offline leaves the package versions unchosen.
//   node code-manager.mjs deps <folder> [--template <name>]
//       Chooses the newest versions of the template's packages now and writes the lockfile.
//   node code-manager.mjs check <folder> [--json] [--all]
//       The structure rules. Exit code 1 on an error. --all then runs every part's own checks
//       (the commands its entry in `structure.json` states under `check`).
//   node code-manager.mjs plan <folder> [--out <folder>]
//       What would move where, what looks like a leftover, what the person must decide, as
//       `structure-plan.md` and `structure-plan.json` (default: the project's scratch folder).
//       It moves nothing.
//   node code-manager.mjs apply <plan.json> [--root <folder>] [--dry-run]
//       Moves, with `git mv`, exactly the `moves` of the plan. Never deletes, never overwrites.
//   node code-manager.mjs <a template's command> ...
//       `design-system add|update` belongs to the `web` template (templates/web/).
//
// Exit codes: 0 done. 1 something is wrong or in the way. 2 it could not run as asked.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CONFIG,
  SCRATCH,
  checkStructure,
  fixedName,
  hashFile,
  isGitRoot,
  kebab,
  leftoverOf,
  pascal,
  runCheck,
  suggestPlace,
} from './check-structure.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.join(HERE, '..', 'templates');
const GENERAL = 'general';
const CHECKER = 'check-structure.mjs';

export class Stop extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** `--flag` and `--name value` arguments; anything else is positional (`_`). */
export function parse(argv, { flags = [], values = [] }) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) args._.push(arg);
    else if (flags.includes(arg.slice(2))) args[arg.slice(2)] = true;
    else if (values.includes(arg.slice(2))) {
      if (argv[i + 1] === undefined) throw new Stop(2, `${arg} needs a value`);
      args[arg.slice(2)] = argv[(i += 1)];
    } else throw new Stop(2, `unknown argument: ${arg}`);
  }
  return args;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const posix = (file) => file.split(path.sep).join('/');

function walk(folder, base = '') {
  return fs.readdirSync(path.join(folder, base), { withFileTypes: true }).flatMap((entry) => {
    const relative = base ? `${base}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(folder, relative) : [relative];
  });
}

// --- Templates

function templateNames() {
  return fs
    .readdirSync(TEMPLATES)
    .filter((name) => fs.existsSync(path.join(TEMPLATES, name, 'rules.json')))
    .sort();
}

function readTemplate(name) {
  const file = path.join(TEMPLATES, name, 'rules.json');
  if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file))
    throw new Stop(
      2,
      `no template named \`${name}\`. There ${templateNames().length === 1 ? 'is' : 'are'}: ${templateNames().join(', ')}`,
    );
  return readJson(file);
}

// --- init

const PRD = 'docs/PRD.md';

/** The files `init` would write, by their path in the project. */
function scaffold({ template, name, lang, prd = false }) {
  const rules = template ? readTemplate(template) : null;
  const notes = rules?.init?.notes ?? {};
  const structureCheck = `\`node scripts/${CHECKER}\``;
  const values = {
    __PROJECT_NAME__: name,
    __PACKAGE_NAME__: kebab(name) || 'project',
    __DATE__: new Date().toISOString().slice(0, 10),
    __LANG__: lang,
    __IGNORED__: (notes.ignored ?? []).join('\n'),
    __READ_ROWS__: (notes.read ?? []).join('\n'),
    __RULES__: (notes.rules ?? []).join('\n'),
    __ENVIRONMENT__:
      notes.environment ??
      'Not described yet. Say what must be installed and how the project is run.',
    __CHECK__: notes.checkStructure ?? structureCheck,
    __CHECK_ALL__: notes.checkAll ?? structureCheck,
    __SKILL_VALUES__: notes.skillValues ?? '',
    __PRD_ROW__: prd
      ? '| Why it exists, for whom, what success is, what it does not do | `docs/PRD.md` |'
      : '',
    __PRD_RULE__: prd
      ? '- **Promise.** A change of who the product is for, why it exists, what success is or what it does not do updates `docs/PRD.md` before SPEC and code. Behaviour stays in SPEC; neither repeats the other.'
      : '',
    __TEMPLATE_CLAUSE__: template ? `, with the tree of its \`${template}\` template` : '',
  };
  const fill = (text) =>
    text
      .split('\n')
      // A line that held only a value that is empty goes away with it.
      .filter((line) => !(line.trim() in values && values[line.trim()] === ''))
      .join('\n')
      .replace(/__[A-Z_]+__/g, (key) => values[key] ?? key);

  const files = new Map();
  for (const source of [GENERAL, template].filter(Boolean)) {
    const folder = path.join(TEMPLATES, source, 'files');
    const all = fs.existsSync(folder) ? walk(folder).filter((file) => file.endsWith('.tmpl')) : [];
    for (const file of all) {
      // `README.ko.md.tmpl` is the README for --lang ko; without one for the language, the plain one.
      const other = /^(.*)\.([a-z]{2})\.md\.tmpl$/.exec(file);
      if (other && other[2] !== lang) continue;
      const inLang = file.replace(/\.md\.tmpl$/, `.${lang}.md.tmpl`);
      if (!other && inLang !== file && all.includes(inLang)) continue;
      const dest = other ? `${other[1]}.md` : file.replace(/\.tmpl$/, '');
      // PRD only for a product people use, and only when asked (references/documents.md).
      if (dest === PRD && !prd) continue;
      files.set(dest, fill(fs.readFileSync(path.join(folder, file), 'utf8')));
    }
  }
  files.set(
    CONFIG,
    JSON.stringify(
      { version: 1, parts: [template ? { root: '.', template } : { root: '.' }], allow: [] },
      null,
      2,
    ) + '\n',
  );
  files.set(`scripts/${CHECKER}`, fs.readFileSync(path.join(HERE, CHECKER), 'utf8'));
  if (template)
    files.set(
      `scripts/check-structure.${template}.json`,
      fs.readFileSync(path.join(TEMPLATES, template, 'rules.json'), 'utf8'),
    );
  for (const folder of rules?.init?.emptyFolders ?? []) files.set(`${folder}/.gitkeep`, '');
  return { files, rules };
}

function init(argv) {
  const args = parse(argv, {
    flags: ['add', 'offline', 'dry-run', 'prd'],
    values: ['template', 'lang', 'name'],
  });
  if (args._.length !== 1) throw new Stop(2, 'init needs one folder');
  const target = path.resolve(args._[0]);
  const lang = args.lang ?? 'en';
  if (!/^[a-z]{2}$/.test(lang)) throw new Stop(2, '--lang takes a two-letter code, such as ko');
  const { files, rules } = scaffold({
    template: args.template ?? null,
    name: args.name ?? path.basename(target),
    lang,
    prd: Boolean(args.prd),
  });

  const present = fs.existsSync(target) ? fs.readdirSync(target).filter((n) => n !== '.git') : [];
  const rows = [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dest, text]) => {
      const full = path.join(target, dest);
      if (!fs.existsSync(full)) return { dest, text, state: 'add' };
      return { dest, text, state: fs.readFileSync(full, 'utf8') === text ? 'same' : 'in the way' };
    });
  const of = (state) => rows.filter((row) => row.state === state);
  const writes = !args['dry-run'] && (present.length === 0 || args.add);

  console.log(`${writes ? 'init' : 'init (nothing written)'}: ${target}`);
  console.log(
    `  template: ${args.template ?? 'none (documents, structure.json and the checker only)'}`,
  );
  console.log(`  PRD: ${args.prd ? PRD : 'none (--prd adds it, for a product people use)'}`);
  for (const row of of('add')) console.log(`  ${writes ? 'added     ' : 'would add '} ${row.dest}`);
  for (const row of of('in the way'))
    console.log(`  in the way ${row.dest} (it exists with other content and stays as it is)`);
  if (of('same').length) console.log(`  already there, the same: ${of('same').length} file(s)`);
  if (!writes) {
    if (!args['dry-run'])
      console.log(
        'The folder is not empty, so nothing was written. Run again with --add to add the missing files.',
      );
    return 0;
  }

  for (const row of of('add')) {
    const full = path.join(target, row.dest);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, row.text, { flag: 'wx' }); // `wx`: never over a file that appeared meanwhile
  }

  const packages = rules?.init?.packages;
  const wrotePackage = of('add').some((row) => row.dest === 'package.json');
  if (packages && wrotePackage && !args.offline) chooseVersions(target, packages);
  else if (packages && wrotePackage)
    console.log(
      `  versions not chosen (--offline). When online: node code-manager.mjs deps "${args._[0]}"`,
    );
  else if (packages)
    console.log('  package.json was already there: its packages and scripts were not touched.');

  console.log(
    'Next: `git init` when it is not a repository yet, then the install command of the README.',
  );
  return of('in the way').length ? 1 : 0;
}

/**
 * The newest version of each package at this moment, written exactly into package.json with a
 * lockfile. Nothing is installed: `npm install` does that from the lockfile.
 */
function chooseVersions(target, packages) {
  const file = path.join(target, 'package.json');
  if (!fs.existsSync(file)) throw new Stop(1, `no package.json in ${target}`);
  for (const [kind, flag] of [
    ['prod', '--save-prod'],
    ['dev', '--save-dev'],
  ]) {
    const pkg = readJson(file);
    const have = { ...pkg.dependencies, ...pkg.devDependencies };
    const missing = (packages[kind] ?? []).filter((name) => !(name in have));
    if (missing.some((name) => !/^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9.-]*$/.test(name)))
      throw new Stop(1, 'a package name of the template is not a plain npm name');
    if (missing.length === 0) continue;
    const run = spawnSync(
      `npm install --package-lock-only --save-exact ${flag} --no-audit --no-fund ${missing.join(' ')}`,
      { cwd: target, shell: true, encoding: 'utf8' },
    );
    if (run.status !== 0)
      throw new Stop(
        1,
        `npm could not choose versions for: ${missing.join(', ')}. package.json is as it was before this step. npm said:\n${(run.stderr || run.stdout || '').trim().split('\n').slice(-12).join('\n')}`,
      );
  }
  const pkg = readJson(file);
  const chosen = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
    .map(([name, version]) => `${name} ${version}`)
    .join(', ');
  console.log(`  versions chosen now, newest of each, written exactly with a lockfile: ${chosen}`);
}

function deps(argv) {
  const args = parse(argv, { values: ['template'] });
  if (args._.length !== 1) throw new Stop(2, 'deps needs one folder');
  const target = path.resolve(args._[0]);
  const config = fs.existsSync(path.join(target, CONFIG))
    ? readJson(path.join(target, CONFIG))
    : null;
  const template = args.template ?? config?.parts?.find((part) => part.template)?.template;
  if (!template) throw new Stop(2, `no template is stated in ${CONFIG}: say which with --template`);
  const packages = readTemplate(template).init?.packages;
  if (!packages) throw new Stop(1, `the template \`${template}\` names no packages`);
  chooseVersions(target, packages);
  return 0;
}

// --- plan

const TEXT_EXT = new Set(
  '.ts .tsx .js .jsx .mjs .cjs .css .scss .html .md .json .py .toml .yml .yaml'.split(' '),
);
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.py']);
const FONT_FILE = /\.(woff2?|ttf|otf|eot)$/i;

// Errors a move can settle. Every other error stays the person's whatever moves.
const MOVABLE = new Set(['root', 'tree', 'font', 'picture', 'unit', 'name', 'test']);
// What the person can do about an error that no move settles.
const CHOICES = {
  root: 'Give it a place by what it is (a tool: `scripts/`, a document: `docs/`, source: the source folder), delete it, or state it in `structure.json`: under `rules.rootFiles` of its part, or under `allow` with the reason.',
  tree: 'Move it into a folder of the tree, delete it, or state its folder in `structure.json`: under `rules.rootFolders` of its part, or under `allow` with the reason.',
  font: 'Move it to the one folder for fonts, with the licence beside it, and change the files that name it.',
  picture: 'Move it to where pictures live, or state its folder under `allow` with the reason.',
  unit: "Add the folder's own file, or move its files to where they belong.",
  name: 'Rename it by hand: the rule cannot make a name from this one.',
  test: 'Move it beside the file it tests or under `tests/`, or delete it when what it tested is gone.',
  heavy:
    'Add it to `.gitignore` and take it out of git (`git rm --cached`), so that it stays on disk only; or delete it.',
  scratch:
    'Add the scratch folder to `.gitignore`, and take its tracked files out of git (`git rm -r --cached`).',
  built: 'Add it to `.gitignore` and take it out of git (`git rm -r --cached`).',
  config: 'Correct `structure.json`.',
  language:
    "State the part's language in `structure.json`, chosen by the table of the skill's `references/languages.md`: `language` in the part's entry under `parts`, and `why` wherever the language is not typescript, rust or csharp (Python: the library, host or study that requires it).",
  scripts:
    "Move the code the product runs out of `scripts/`, by hand: into the part's source, or into a part of its own when it is a server, a program or a library. Then change the imports that named it.",
  document:
    'Keep the notes in `AGENTS.md` and make `CLAUDE.md` the one line `@AGENTS.md`; or keep only one of the two files.',
};
const PROPOSED =
  'Take the proposed place (add the row as `{ "from", "to" }` to `moves` in `structure-plan.json`), choose another place, or state the folder in `structure.json`.';

/** What would move where, what looks like a leftover and what the person decides. Reads only. */
export function makePlan(root) {
  const result = checkStructure(root);
  // A file a design system brought stays where its mapping put it: `design-system update` finds it
  // there and nowhere else.
  const brought = new Set(result.brought);
  const files = result.files.filter((file) => !brought.has(file));
  const moves = [];
  const deletes = [];
  const undecided = [];

  // Which files name a file: their imports and links need a look after it moves.
  const texts = files
    .filter((file) => TEXT_EXT.has(path.posix.extname(file).toLowerCase()))
    .filter((file) => fs.statSync(path.join(root, file)).size < 512 * 1024)
    .map((file) => [file, fs.readFileSync(path.join(root, file), 'utf8')]);
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const few = (list) =>
    list.slice(0, 5).concat(list.length > 5 ? [`and ${list.length - 5} more`] : []);
  const namedIn = (...named) => {
    const tests = named.flatMap((file) => {
      const base = path.posix.basename(file);
      const e = path.posix.extname(base).toLowerCase();
      const stem = base.slice(0, base.length - e.length);
      // The whole name (`button.css`), or a code file's name as an import writes it (`./button`).
      const whole = new RegExp(`(^|[^A-Za-z0-9_.-])${literal(base)}(?![A-Za-z0-9_-])`, 'm');
      const bare =
        CODE_EXT.has(e) && stem.length >= 3 && stem !== 'index' && stem !== 'main'
          ? new RegExp(`[/'"\`]${literal(stem)}['"\`]`)
          : null;
      return bare ? [whole, bare] : [whole];
    });
    return texts
      .filter(([file, text]) => !named.includes(file) && tests.some((re) => re.test(text)))
      .map(([file]) => file);
  };

  const leftover = new Map();
  for (const file of files) {
    const reason = leftoverOf(result, file);
    if (reason) leftover.set(file, reason);
  }
  // Of the files with one content, the one that is already in its place stays.
  const copyOf = new Map();
  for (const group of result.duplicates) {
    const live = group.filter((file) => !leftover.has(file));
    const keeper =
      group.find((file) => brought.has(file)) ??
      live.find((file) => !suggestPlace(result, file)) ??
      live[0] ??
      group[0];
    for (const file of group) if (file !== keeper) copyOf.set(file, keeper);
  }
  // Folders and files whose name is off the rule, with the name they would get.
  const renamed = new Map();
  for (const finding of result.findings) {
    if (finding.rule !== 'name') continue;
    const where = finding.path.replace(/\/$/, '');
    const name = path.posix.basename(where);
    const fixed = finding.path.endsWith('/') ? kebab(name) : fixedName(name);
    if (fixed && fixed !== name) renamed.set(where, fixed);
  }
  const rename = (file) => {
    const parts = file.split('/');
    return parts
      .map((part, index) => renamed.get(parts.slice(0, index + 1).join('/')) ?? part)
      .join('/');
  };

  const statusFiles = new Set(
    result.findings.filter((f) => f.rule === 'status').map((f) => f.path),
  );
  const gone = (file) => leftover.has(file) || copyOf.has(file) || statusFiles.has(file);
  const seenLeftover = new Set();
  for (const file of files) {
    if (leftover.has(file)) {
      const { key, why } = leftover.get(file);
      if (seenLeftover.has(key)) continue;
      seenLeftover.add(key);
      const count = [...leftover.values()].filter((other) => other.key === key).length;
      deletes.push({
        path: key,
        why: `looks like a leftover: ${why}${key.endsWith('/') ? ` (${count} file${count === 1 ? '' : 's'})` : ''}`,
      });
      continue;
    }
    if (copyOf.has(file)) {
      deletes.push({ path: file, why: `the same content as \`${copyOf.get(file)}\`` });
      continue;
    }
    if (statusFiles.has(file)) {
      deletes.push({
        path: file,
        why: 'looks like a task or status list: tasks belong to the issue tracker; delete it when it is only that',
      });
      continue;
    }
    const place = suggestPlace(result, file);
    // A place that is a guess is proposed to the person, never moved.
    if (place?.unsure) {
      const mentions = namedIn(file);
      undecided.push({
        path: file,
        why: `Not certain: ${place.unsure}.`,
        proposed: place.to,
        ...(mentions.length ? { mentionedIn: few(mentions) } : {}),
        choices: PROPOSED,
      });
      continue;
    }
    const to = place ? place.to : rename(file);
    if (to !== file)
      moves.push({ from: file, to, why: place ? place.why : 'the name follows the naming rule' });
  }

  // A place that is taken, or wanted twice, is the person's to decide.
  const leaving = new Set(moves.map((move) => move.from.toLowerCase()));
  const wanted = new Map();
  for (const move of moves)
    wanted.set(move.to.toLowerCase(), (wanted.get(move.to.toLowerCase()) ?? 0) + 1);
  const taken = new Set(result.all.map((file) => file.toLowerCase()));
  const kept = [];
  for (const move of moves) {
    const key = move.to.toLowerCase();
    const sameFile = key === move.from.toLowerCase();
    const others = moves.filter((m) => m !== move && m.to.toLowerCase() === key);
    if (wanted.get(key) > 1)
      undecided.push({
        path: move.from,
        why: `Two files want the place \`${move.to}\`: this one and ${others.map((m) => `\`${m.from}\``).join(', ')}.`,
        choices:
          'Decide which file takes the place; give the other another name or folder, or delete it when it is the same thing.',
      });
    else if (taken.has(key) && !leaving.has(key) && !sameFile)
      undecided.push({
        path: move.from,
        why: `Its place \`${move.to}\` is taken by another file.`,
        choices: 'Compare the two: keep one, or give this one another name; then move it by hand.',
      });
    else kept.push(move);
  }
  for (const move of kept) {
    const mentions = namedIn(move.from);
    if (mentions.length) move.mentionedIn = few(mentions);
  }

  // Every error of the check that no row above settles is the person's to decide: none vanishes.
  const moved = new Set(kept.map((move) => move.from));
  const listed = new Set(undecided.map((row) => row.path));
  const names = (finding, file) =>
    finding.path
      .split(', ')
      .some((where) => where === file || (where.endsWith('/') && file.startsWith(where)));
  for (const finding of result.findings) {
    if (finding.level !== 'error' || finding.rule === 'leftover' || finding.rule === 'duplicate')
      continue; // leftovers and duplicates are the rows of "yours to delete"
    const named = files.filter((file) => names(finding, file));
    const settled = (file) =>
      gone(file) || (MOVABLE.has(finding.rule) && (moved.has(file) || listed.has(file)));
    const left = named.filter((file) => !settled(file));
    if (named.length && !left.length) continue;
    const several = finding.path.includes(', ');
    const asOne = !named.length || several || finding.path.endsWith('/');
    let choices = finding.choices ?? CHOICES[finding.rule] ?? 'Decide what to do about it.';
    if (finding.rule === 'font' && several) {
      // Fonts in several folders: which one keeps them, and who names the ones that move.
      const fonts = named.filter((file) => FONT_FILE.test(file));
      const folders = finding.path.split(', ').map((folder) => {
        const count = fonts.filter((file) => file.startsWith(folder)).length;
        return `\`${folder}\` (${count} font${count === 1 ? '' : 's'})`;
      });
      const mentions = namedIn(...fonts);
      choices = `Choose the folder that keeps the fonts: ${folders.join(' or ')}. Move the other folders' fonts there, each with the licence beside it, then change the files that name them: ${
        mentions.length
          ? few(mentions)
              .map((file) => `\`${file}\``)
              .join(', ')
          : 'none found'
      }.`;
    }
    const rows =
      asOne && finding.rule !== 'tree' && finding.rule !== 'name' ? [finding.path] : left;
    for (const where of rows)
      if (!undecided.some((row) => row.path === where && row.why === finding.message))
        undecided.push({ path: where, why: finding.message, choices });
  }

  // What the moves leave undone, said before anyone applies them.
  const notes = [];
  const after = new Set([...files.filter((file) => !moved.has(file)), ...kept.map((m) => m.to)]);
  for (const part of result.parts)
    for (const [folder, unit] of Object.entries(part.rules.units)) {
      const base = part.at(folder) + '/';
      const lacking = new Set();
      for (const move of kept) {
        const rest = move.to.startsWith(base) ? move.to.slice(base.length).split('/') : [];
        if (rest.length < 2) continue;
        const own =
          base +
          rest[0] +
          '/' +
          unit.main.replace('{Pascal}', pascal(rest[0])).replace('{kebab}', rest[0]);
        if (!after.has(own)) lacking.add(own);
      }
      if (lacking.size)
        notes.push(
          `After these moves ${lacking.size} folder${lacking.size === 1 ? '' : 's'} under \`${base}\` will still lack ${lacking.size === 1 ? 'its' : 'their'} own file (such as \`${[...lacking].sort()[0]}\`). The moves put files in their place; they do not convert them.`,
        );
    }

  undecided.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, assumed: result.assumed, moves: kept, notes, deletes, undecided };
}

function planMarkdown(plan) {
  const cell = (text) => String(text).replaceAll('|', '\\|').replace(/\s+/g, ' ');
  const lines = [
    '# Structure plan',
    '',
    'Nothing has been moved. `apply` moves exactly the rows of "Would move", with `git mv`; take a row out of `structure-plan.json` to leave that file where it is. Nothing is ever deleted by the tool. Every error of `check` is in one of the three lists.',
    '',
    ...plan.assumed.map((line) => `- ${line}`),
    '',
    `## Would move (${plan.moves.length})`,
    '',
  ];
  if (plan.moves.length) {
    lines.push('| From | To | Why | Named in |', '|---|---|---|---|');
    for (const move of plan.moves)
      lines.push(
        `| \`${cell(move.from)}\` | \`${cell(move.to)}\` | ${cell(move.why)} | ${cell((move.mentionedIn ?? []).join(', '))} |`,
      );
    if (plan.notes?.length) lines.push('', ...plan.notes);
  } else lines.push('Nothing.');
  lines.push('', `## Looks like a leftover: yours to delete (${plan.deletes.length})`, '');
  if (plan.deletes.length) {
    lines.push('| Path | Why |', '|---|---|');
    for (const row of plan.deletes) lines.push(`| \`${cell(row.path)}\` | ${cell(row.why)} |`);
  } else lines.push('Nothing.');
  lines.push('', `## Yours to decide (${plan.undecided.length})`, '');
  if (plan.undecided.length) {
    lines.push('| Path | What the check says | Your choices |', '|---|---|---|');
    for (const row of plan.undecided) {
      const proposed = row.proposed
        ? `Proposed: \`${row.proposed}\`${row.mentionedIn ? ` (named in ${row.mentionedIn.join(', ')})` : ''}. `
        : '';
      lines.push(
        `| \`${cell(row.path)}\` | ${cell(row.why)} | ${cell(proposed + (row.choices ?? ''))} |`,
      );
    }
  } else lines.push('Nothing.');
  return lines.join('\n') + '\n';
}

function plan(argv) {
  const args = parse(argv, { values: ['out'] });
  if (args._.length !== 1) throw new Stop(2, 'plan needs one folder');
  const root = path.resolve(args._[0]);
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory())
    throw new Stop(2, `not a folder: ${root}`);
  const made = makePlan(root);
  const out = path.resolve(args.out ?? path.join(root, SCRATCH));
  fs.mkdirSync(out, { recursive: true });
  // The scratch folder ignores itself where the project's .gitignore does not name it yet.
  const ignore = path.join(out, '.gitignore');
  if (!args.out && !fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const markdown = planMarkdown(made);
  fs.writeFileSync(path.join(out, 'structure-plan.md'), markdown);
  fs.writeFileSync(path.join(out, 'structure-plan.json'), JSON.stringify(made, null, 2) + '\n');
  console.log(markdown);
  console.log(
    `Written to ${path.join(out, 'structure-plan.md')} and structure-plan.json. Nothing was moved.`,
  );
  return 0;
}

// --- apply

function apply(argv) {
  const args = parse(argv, { flags: ['dry-run'], values: ['root'] });
  if (args._.length !== 1) throw new Stop(2, 'apply needs the plan file (structure-plan.json)');
  const made = readJson(path.resolve(args._[0]));
  if (made?.version !== 1 || !Array.isArray(made.moves))
    throw new Stop(2, 'not a plan written by `plan` (version 1)');
  const root = path.resolve(args.root ?? '.');
  if (!isGitRoot(root))
    throw new Stop(
      2,
      `${root} is not the top folder of a git repository. apply moves with git mv, so that every move can be undone; run \`git init\` and commit first.`,
    );
  const git = (...rest) =>
    execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', ...rest], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const tracked = new Set(git('ls-files', '--cached', '-z').split('\0').filter(Boolean));

  const inside = (file) =>
    typeof file === 'string' &&
    file !== '' &&
    !path.isAbsolute(file) &&
    !file.split(/[\\/]/).includes('..');
  const problems = [];
  const targets = new Set();
  for (const move of made.moves) {
    if (!inside(move.from) || !inside(move.to)) {
      problems.push(`${move.from} -> ${move.to}: a path that leaves the project`);
      continue;
    }
    const sameFile = move.from.toLowerCase() === move.to.toLowerCase();
    if (!fs.statSync(path.join(root, move.from), { throwIfNoEntry: false })?.isFile())
      problems.push(`${move.from}: not there any more`);
    else if (fs.existsSync(path.join(root, move.to)) && !sameFile)
      problems.push(`${move.from} -> ${move.to}: the place is taken`);
    else if (targets.has(move.to.toLowerCase())) problems.push(`${move.to}: wanted by two moves`);
    targets.add(move.to.toLowerCase());
  }
  if (problems.length) {
    console.log('apply: nothing was moved. The plan does not fit the folder any more:');
    for (const problem of problems) console.log(`  ${problem}`);
    console.log('Make the plan again.');
    return 1;
  }

  for (const move of made.moves) {
    console.log(`  ${args['dry-run'] ? 'would move' : 'moved'} ${move.from} -> ${move.to}`);
    if (args['dry-run']) continue;
    fs.mkdirSync(path.dirname(path.join(root, move.to)), { recursive: true });
    if (tracked.has(move.from)) git('mv', '--', move.from, move.to);
    else fs.renameSync(path.join(root, move.from), path.join(root, move.to)); // git does not know the file
    // A folder that the move emptied goes; `rmdir` refuses a folder that still holds anything.
    for (let dir = path.dirname(move.from); dir !== '.'; dir = path.dirname(dir)) {
      try {
        fs.rmdirSync(path.join(root, dir));
      } catch {
        break;
      }
    }
  }
  console.log(
    `apply: ${made.moves.length} file(s) ${args['dry-run'] ? 'would be moved' : 'moved'}. Nothing was deleted.`,
  );
  if (made.deletes?.length) {
    console.log('Still yours to delete:');
    for (const row of made.deletes) console.log(`  ${row.path}`);
  }
  if (!args['dry-run'])
    console.log(
      "Imports and links that named the old places must be fixed now: run the project's checks, then `check`.",
    );
  return 0;
}

// --- A template's own commands

async function templateCommand(command, argv) {
  for (const name of templateNames()) {
    const file = readTemplate(name).commands?.[command];
    if (!file) continue;
    const module = await import(pathToFileURL(path.join(TEMPLATES, name, file)).href);
    return module.run(argv, { Stop, parse });
  }
  throw new Stop(2, `unknown command: ${command}. See the top of this file for the commands.`);
}

export async function main(argv) {
  const [command, ...rest] = argv;
  try {
    if (!command)
      throw new Stop(2, 'a command is needed: init, deps, check, plan, apply, design-system');
    if (command === 'init') return init(rest);
    if (command === 'deps') return deps(rest);
    if (command === 'check') return runCheck(rest);
    if (command === 'plan') return plan(rest);
    if (command === 'apply') return apply(rest);
    return await templateCommand(command, rest);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(error.message);
    return error.code;
  }
}

export { hashFile, posix, readJson, walk };

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href)
  process.exitCode = await main(process.argv.slice(2));
