// The `design-system` command of the `web` template: brings a design system's tokens, components,
// modules, fonts, pictures and other served files from a source folder (a checkout of the design
// system's repository) into a project, and later brings only what the project has not changed.
//
//   node code-manager.mjs design-system add <source folder> [--map <file>] [--project <folder>]
//                                                           [--replace <path or glob>]... [--dry-run]
//   node code-manager.mjs design-system update [--from <source folder>] [--map <file>]
//                                              [--project <folder>] [--replace <path or glob>]...
//                                              [--taken <file>]... [--remove-gone] [--dry-run]
//
// The source's layout is not assumed. A small mapping file says what goes where:
//
//   { "tokens":     { "<file or folder in the source>": "<path under src/tokens>" },
//     "components": { "<file or folder in the source>": "<path under src/components>" },
//     "lib":        { "<file or folder in the source>": "<path under src/lib>" },
//     "fonts":      { "<file or folder in the source>": "<path under public/fonts>" },
//     "images":     { "<file or folder in the source>": "<path under public/images>" },
//     "public":     { "<file or folder in the source>": "<path under public>" } }
//
// `.` as a path means the place itself. Every kind is optional. `components` is for React
// components (a folder each, with its `<Name>.tsx`); code without a screen of its own, such as a
// design system's layout modules, is `lib`. `public` takes what the page loads as it is (a browser
// build, its CSS). Without --map, `design-system.map.json` at the source's
// root is used. The project's `design-system.json` records the mapping, whether it is the project's
// own (`ownMap`), the source's commit, and for every file where it came from and its SHA-256; never
// the source's repository address, which holds an account name. Where the source is on this PC is
// kept out of the repository, in `git config code-manager.designSystem`.
//
// `update` reads the source's current mapping, so a kind or path mapped later comes in too. A
// project with a mapping of its own keeps to that one. `--map <file>` on `update` gives the project
// another mapping; the source's own `design-system.map.json` there makes it follow the source again.
//
// A file of the project where the source brings a new one is "in the way" and stays. `--replace`
// (repeatable; a path, a folder, or a glob with `*`, `**`, `?`, quoted so the shell leaves it)
// names the ones to swap for the source's: each is copied into `.scratch/design-system-backup/`
// first, then replaced and recorded. Files already recorded are never replaced by it.
//
// A recorded file the source's current mapping no longer produces is "gone from the source" and
// stays. `--remove-gone` (on `update`) deletes those the project has not changed (the recorded
// SHA-256), each backed up into the same folder first, and drops them from the record; a changed
// one, or one already deleted here, stays listed. A folder left empty goes too, but not a place.
//
// A file changed here and in the source is merged by hand. `--taken` (on `update`, repeatable; the
// file's path in the project) then records the source's current SHA-256 as its base and leaves the
// file alone. It takes only a file this run finds changed on both sides, and only while the source
// still has it as in the recorded commit, the version the last `update` listed: a newer or an
// uncommitted one is told and not recorded. A name that recorded nothing makes the exit code 1.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCRATCH } from '../../scripts/check-structure.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = 'design-system.json';
const MAP = 'design-system.map.json';
const CONFIG_KEY = 'code-manager.designSystem';
const PLACES = {
  tokens: 'src/tokens',
  components: 'src/components',
  lib: 'src/lib',
  fonts: 'public/fonts',
  images: 'public/images',
  public: 'public',
};
// The brought files keep the form they have in the source: Prettier leaves them alone, or
// `npm run format` would change them and `update` would take them for the project's own changes.
const IGNORE = '.prettierignore';
const BEGIN =
  '# design-system: brought by `code-manager design-system`, formatted where they come from';
const END = '# end design-system';
const NOT_COPIED = new Set(['.git', 'node_modules', 'dist']);
const BACKUP = `${SCRATCH}/design-system-backup`;

const sha = (data) => createHash('sha256').update(data).digest('hex');
const posixJoin = (...parts) => path.posix.normalize(parts.filter((p) => p && p !== '.').join('/'));

function git(folder, ...args) {
  try {
    return execFileSync('git', ['-C', folder, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function walk(folder, base = '') {
  return fs.readdirSync(path.join(folder, base), { withFileTypes: true }).flatMap((entry) => {
    if (NOT_COPIED.has(entry.name)) return [];
    const relative = base ? `${base}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(folder, relative) : [relative];
  });
}

function checkMap(map, Stop) {
  const inside = (p) =>
    typeof p === 'string' &&
    p !== '' &&
    !path.isAbsolute(p) &&
    !/^[A-Za-z]:/.test(p) &&
    !p.split(/[\\/]/).includes('..');
  if (!map || typeof map !== 'object' || Array.isArray(map))
    throw new Stop(2, 'the mapping is not a JSON object');
  for (const [kind, pairs] of Object.entries(map)) {
    if (!(kind in PLACES))
      throw new Stop(
        2,
        `the mapping has \`${kind}\`; it takes only ${Object.keys(PLACES).join(', ')}`,
      );
    for (const [from, to] of Object.entries(pairs ?? {}))
      if (!inside(from) || !inside(to))
        throw new Stop(
          2,
          `the mapping's \`${from}\`: \`${to}\` must both be paths that stay inside their folder`,
        );
  }
  return map;
}

/**
 * Every file the mapping names, as `{ from, to }`, the mapped paths the source lacks, and the
 * places the mapping fills in the project (a folder ends in `/`).
 */
function expand(source, map) {
  const pairs = [];
  const gone = [];
  const filled = new Set();
  for (const [kind, entries] of Object.entries(map))
    for (const [from, to] of Object.entries(entries ?? {})) {
      const stat = fs.statSync(path.join(source, from), { throwIfNoEntry: false });
      if (!stat) gone.push(from);
      else if (stat.isDirectory()) {
        filled.add(posixJoin(PLACES[kind], to) + '/');
        for (const file of walk(path.join(source, from)))
          pairs.push({ from: posixJoin(from, file), to: posixJoin(PLACES[kind], to, file) });
      } else {
        const dest =
          to === '.'
            ? posixJoin(PLACES[kind], path.posix.basename(from))
            : posixJoin(PLACES[kind], to);
        filled.add(dest);
        pairs.push({ from: posixJoin(from), to: dest });
      }
    }
  return {
    pairs: pairs.sort((a, b) => a.to.localeCompare(b.to)),
    gone,
    filled: [...filled].sort(),
  };
}

/** Writes the places the mapping fills into `.prettierignore`, in a block of its own. */
function ignoreBrought(project, filled) {
  const file = path.join(project, IGNORE);
  const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const kept = [];
  let inBlock = false;
  for (const line of before.split(/\r?\n/)) {
    if (line === BEGIN) inBlock = true;
    else if (inBlock && line === END) inBlock = false;
    else if (!inBlock) kept.push(line);
  }
  while (kept.length && kept.at(-1) === '') kept.pop();
  const text = [...kept, ...(kept.length ? [''] : []), BEGIN, ...filled, END, ''].join('\n');
  if (text === before) return false;
  fs.writeFileSync(file, text);
  return true;
}

/** Removes the scaffold's empty `.gitkeep` from the folders the files went into. */
function dropPlaceholders(project, written) {
  const dropped = [];
  for (const to of written)
    for (let dir = path.posix.dirname(to); dir !== '.'; dir = path.posix.dirname(dir)) {
      const keep = path.join(project, dir, '.gitkeep');
      const stat = fs.statSync(keep, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.size === 0) {
        fs.rmSync(keep);
        dropped.push(`${dir}/.gitkeep`);
      }
    }
  return dropped;
}

/**
 * Which state of the source was brought: its commit, never its address (an account name) or its
 * path on this PC. `update` writes this whole object again, so an older manifest's `remote` goes.
 */
function sourceInfo(source) {
  return {
    commit: git(source, 'rev-parse', 'HEAD'),
    ...(git(source, 'status', '--porcelain') ? { uncommitted: true } : {}),
  };
}

/** Whether a file of the project is still the placeholder `init` wrote. */
function isPlaceholder(dest, text) {
  const template = path.join(HERE, 'files', dest + '.tmpl');
  return fs.existsSync(template) && fs.readFileSync(template, 'utf8') === text.toString('utf8');
}

function writeManifest(project, manifest) {
  const { files, ...head } = manifest;
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(
    path.join(project, MANIFEST),
    JSON.stringify({ ...head, files: sorted }, null, 2) + '\n',
  );
}

const REMOVE_GONE_HINT =
  'hint: to delete the ones this project has not changed, run again with --remove-gone; each is backed up first';
const TAKEN_HINT =
  "hint: after merging one by hand, run again with --taken <file>: the source's version is recorded as merged, and the file is listed here again only when the source changes it again";
const REPLACE_HINT =
  "hint: to take the source's instead, run again with --replace '<path or glob>' (for example 'src/components/**'); each is backed up first";

function show(title, list) {
  if (!list.length) return;
  console.log(`${title} (${list.length}):`);
  for (const item of list) console.log(`  ${item}`);
}

/** Takes every `<option> <value>` out of argv; the shared parser keeps only one value. */
function takeAll(argv, option, value, Stop) {
  const rest = [];
  const values = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== option) rest.push(argv[i]);
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))
      throw new Stop(2, `${option} needs ${value}`);
    else values.push(argv[(i += 1)]);
  }
  return [rest, values];
}

const takeReplace = (argv, Stop) => takeAll(argv, '--replace', 'a path or a glob', Stop);

/** `*` and `?` stay inside a folder, `**` crosses folders. */
function globToRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i += 1;
      if (glob[i + 1] === '/') {
        i += 1;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/**
 * Which files `--replace` names: a pattern matches a project path, or a folder above it, so
 * `src/components/card` and `src/components/*` both take `src/components/card/Card.tsx`.
 * `unused()` lists the patterns that took nothing.
 */
function replacer(patterns) {
  const rules = patterns.map((p) => {
    const clean = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    return { pattern: p, regex: globToRegex(clean), used: false };
  });
  const take = (to) => {
    const rule = rules.find((r) => {
      for (let p = to; p !== '.'; p = path.posix.dirname(p)) if (r.regex.test(p)) return true;
      return false;
    });
    if (rule) rule.used = true;
    return Boolean(rule);
  };
  return { take, unused: () => rules.filter((r) => !r.used).map((r) => r.pattern) };
}

/** Copies the project's own file into this run's backup folder before the source's replaces it. */
function backUp(project, to, folder) {
  const copy = path.join(project, folder, to);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(path.join(project, to), copy);
}

/** Removes the folders a deleted file leaves empty, up to (not including) the place it lies in. */
function dropEmptyFolders(project, to) {
  const keep = new Set(Object.values(PLACES).flatMap((p) => [p, path.posix.dirname(p)]));
  for (
    let dir = path.posix.dirname(to);
    dir !== '.' && !keep.has(dir);
    dir = path.posix.dirname(dir)
  ) {
    const full = path.join(project, dir);
    if (fs.readdirSync(full).length) return;
    fs.rmdirSync(full);
  }
}

/** What a mapping given to the command brings; all it names must be in the source. */
function expandGiven(source, map, Stop) {
  const found = expand(source, map);
  if (found.gone.length)
    throw new Stop(1, `the mapping names what the source does not have: ${found.gone.join(', ')}`);
  if (!found.pairs.length) throw new Stop(1, 'the mapping names no file');
  return found;
}

/** Whether a mapping file is the project's own, not the one at the source's root. */
function isOwn(mapFile, source) {
  const theirs = path.join(source, MAP);
  return (
    !fs.existsSync(theirs) || fs.realpathSync.native(mapFile) !== fs.realpathSync.native(theirs)
  );
}

/**
 * Whether the project chose its files itself. A record without `ownMap` (an older version's, or the
 * Design System program's) did when it leaves out part of the source's mapping at the recorded
 * commit. `sure` is false when this checkout cannot show that mapping: today's stands in for it, so
 * a doubt keeps the selection (ADR-047).
 */
function ownSelection(manifest, source) {
  if (typeof manifest.ownMap === 'boolean') return { own: manifest.ownMap, sure: true };
  const then = git(source, 'cat-file', 'blob', `${manifest.source?.commit}:./${MAP}`);
  const today = path.join(source, MAP);
  // Without any mapping in the source, `add` ran with one of the project's own.
  if (then === null && !fs.existsSync(today)) return { own: true, sure: true };
  const theirs = mapEntries(JSON.parse(then ?? fs.readFileSync(today, 'utf8')));
  const recorded = new Set(mapEntries(manifest.map));
  return { own: theirs.some((entry) => !recorded.has(entry)), sure: then !== null };
}

const backupFolder = () => `${BACKUP}/${new Date().toISOString().replace(/[:.]/g, '-')}`;

/** The mapping's paths, each as `kind: from -> place in the project`. */
function mapEntries(map) {
  return Object.entries(map ?? {}).flatMap(([kind, pairs]) =>
    Object.entries(pairs ?? {}).map(
      ([from, to]) => `${kind}: ${from} -> ${posixJoin(PLACES[kind], to)}`,
    ),
  );
}

function showReplace(list, folder, dryRun, unused) {
  show(
    `${dryRun ? 'would replace' : 'replaced'} the project's own file, backed up first to ${folder}/`,
    list,
  );
  show('--replace took no file in the way', unused);
}

function designLine(project) {
  const file = path.join(project, 'docs', 'DESIGN.md');
  if (fs.existsSync(file) && /^Design system: not set\b/m.test(fs.readFileSync(file, 'utf8')))
    console.log(
      `docs/DESIGN.md still says "Design system: not set": replace that line with the design system's name, not its repository address (that holds an account name).`,
    );
}

function add(argv, { Stop, parse }) {
  const [rest, patterns] = takeReplace(argv, Stop);
  const args = parse(rest, { flags: ['dry-run'], values: ['map', 'project'] });
  const replace = replacer(patterns);
  const folder = backupFolder();
  if (args._.length !== 1) throw new Stop(2, 'design-system add needs the source folder');
  const source = path.resolve(args._[0]);
  const project = path.resolve(args.project ?? '.');
  if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory())
    throw new Stop(2, `not a folder: ${source}`);
  if (fs.existsSync(path.join(project, MANIFEST)))
    throw new Stop(
      1,
      `${MANIFEST} is already there: a design system was added before. Use \`design-system update\`.`,
    );
  const mapFile = path.resolve(args.map ?? path.join(source, MAP));
  if (!fs.existsSync(mapFile))
    throw new Stop(
      2,
      `No mapping file. The source's layout is not guessed: write ${MAP} (in the source, or anywhere with --map) saying what goes where, for example\n` +
        '  { "tokens": { "styles/tokens.css": "tokens.css" }, "components": { "ui/button": "button" }, "lib": { "src/layout": "layout" }, "fonts": { "assets/fonts": "." }, "images": { "assets/brand": "brand" } }\n' +
        `The source holds: ${fs
          .readdirSync(source)
          .filter((n) => !NOT_COPIED.has(n))
          .join(', ')}`,
    );
  const map = checkMap(JSON.parse(fs.readFileSync(mapFile, 'utf8')), Stop);
  const { pairs, filled } = expandGiven(source, map, Stop);

  const manifest = {
    version: 1,
    source: sourceInfo(source),
    map,
    ownMap: isOwn(mapFile, source),
    files: {},
  };
  const added = [];
  const replaced = [];
  const same = [];
  const inTheWay = [];
  const swapped = [];
  const written = [];
  for (const { from, to } of pairs) {
    const data = fs.readFileSync(path.join(source, from));
    const dest = path.join(project, to);
    const there = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
    if (there && !there.equals(data) && !isPlaceholder(to, there)) {
      if (!replace.take(to)) {
        inTheWay.push(to);
        continue;
      }
      swapped.push(to);
      if (!args['dry-run']) backUp(project, to, folder);
    } else (there ? (there.equals(data) ? same : replaced) : added).push(to);
    manifest.files[to] = { from, sha256: sha(data) };
    if (args['dry-run'] || there?.equals(data)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    written.push(to);
  }
  let ignored = false;
  let dropped = [];
  if (!args['dry-run']) {
    writeManifest(project, manifest);
    ignored = ignoreBrought(project, filled);
    dropped = dropPlaceholders(project, written);
    if (git(project, 'rev-parse', '--git-dir')) git(project, 'config', CONFIG_KEY, source);
  }

  console.log(
    `design-system add${args['dry-run'] ? ' (nothing written)' : ''}: ${pairs.length} file(s) in the mapping`,
  );
  show('added', added);
  show("replaced the scaffold's placeholder", replaced);
  show('already the same', same);
  showReplace(swapped, folder, args['dry-run'], replace.unused());
  show(
    'in the way: the project has its own file there, which stays; not brought, not recorded',
    inTheWay,
  );
  if (inTheWay.length) console.log(REPLACE_HINT);
  show("removed the scaffold's empty placeholder", dropped);
  if (ignored)
    console.log(`${IGNORE}: the places the mapping fills, so Prettier leaves their form`);
  if (!args['dry-run']) designLine(project);
  return inTheWay.length ? 1 : 0;
}

function update(argv, { Stop, parse }) {
  const [others, patterns] = takeReplace(argv, Stop);
  const [rest, names] = takeAll(others, '--taken', 'the path of a file in the project', Stop);
  const taken = new Set(names.map((name) => posixJoin(name.replace(/\\/g, '/'))));
  const args = parse(rest, {
    flags: ['dry-run', 'remove-gone'],
    values: ['from', 'map', 'project'],
  });
  const replace = replacer(patterns);
  const folder = backupFolder();
  if (args._.length)
    throw new Stop(2, 'design-system update takes no folder; the source is --from <folder>');
  const project = path.resolve(args.project ?? '.');
  const manifestFile = path.join(project, MANIFEST);
  if (!fs.existsSync(manifestFile))
    throw new Stop(1, `no ${MANIFEST}: no design system was added. Use \`design-system add\`.`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest?.version !== 1 || !manifest.files)
    throw new Stop(1, `${MANIFEST} is not one this tool wrote (version 1)`);
  const remembered = git(project, 'config', '--get', CONFIG_KEY);
  const source = args.from ? path.resolve(args.from) : remembered;
  if (!source || !fs.statSync(source, { throwIfNoEntry: false })?.isDirectory())
    throw new Stop(
      2,
      `Where the design system's checkout is on this PC is not known (${source ? `${source} is not there` : `git config ${CONFIG_KEY} is not set`}). Say it with --from <folder>: a checkout of the design system's repository (docs/DESIGN.md names it)${manifest.source?.commit ? ` that has commit ${manifest.source.commit.slice(0, 12)}, the one last brought` : ''}. It is then kept in git config ${CONFIG_KEY}, outside the repository.`,
    );
  const last = manifest.source?.commit;
  if (taken.size && !last)
    throw new Stop(
      1,
      `--taken needs the source's commit in ${MANIFEST}: run \`design-system update\` with a git checkout of the source first`,
    );
  const given = args.map && path.resolve(args.map);
  if (given && !fs.existsSync(given)) throw new Stop(2, `no mapping file: ${given}`);
  const { own, sure } = given
    ? { own: isOwn(given, source), sure: true }
    : ownSelection(manifest, source);
  // The source's mapping as it is now, so a kind or path it maps since the last time comes in too;
  // the recorded one when the project chose its files itself.
  const theirs = path.join(source, MAP);
  const fromSource = !own && fs.existsSync(theirs);
  const mapFile = given || (fromSource && theirs);
  const map = checkMap(mapFile ? JSON.parse(fs.readFileSync(mapFile, 'utf8')) : manifest.map, Stop);
  const before = new Set(mapEntries(manifest.map));
  const now = mapEntries(map);
  const newInMap = now.filter((entry) => !before.has(entry));
  const droppedFromMap = [...before].filter((entry) => !now.includes(entry));
  manifest.map = map;
  manifest.ownMap = own;
  const { pairs, gone, filled } = given ? expandGiven(source, map, Stop) : expand(source, map);
  const written = [];

  const lists = {
    updated: [],
    added: [],
    same: [],
    changedHere: [],
    changedBoth: [],
    taken: [],
    notSeen: [],
    deletedHere: [],
    inTheWay: [],
    swapped: [],
    removed: [],
    goneFromSource: gone.map((from) => `${from} (a path of the mapping)`),
  };
  const inSource = new Set();
  for (const { from, to } of pairs) {
    inSource.add(to);
    const data = fs.readFileSync(path.join(source, from));
    const hash = sha(data);
    const dest = path.join(project, to);
    const there = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
    const recorded = manifest.files[to];
    const write = () => {
      manifest.files[to] = { from, sha256: hash };
      if (args['dry-run']) return;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
      written.push(to);
    };
    if (!recorded) {
      // New in the source since the last time.
      if (!there) {
        write();
        lists.added.push(to);
      } else if (there.equals(data)) {
        manifest.files[to] = { from, sha256: hash };
        lists.same.push(to);
      } else if (replace.take(to)) {
        if (!args['dry-run']) backUp(project, to, folder);
        write();
        lists.swapped.push(to);
      } else lists.inTheWay.push(to);
    } else if (!there) lists.deletedHere.push(to);
    else if (sha(there) !== recorded.sha256) {
      if (hash === recorded.sha256) lists.changedHere.push(to);
      else if (!taken.delete(to)) lists.changedBoth.push(to);
      else if (git(source, 'diff', '--quiet', last, '--', from) === null) {
        lists.changedBoth.push(to);
        lists.notSeen.push(`${to} (git diff ${last.slice(0, 12)} -- ${from})`);
      } else {
        manifest.files[to] = { from, sha256: hash };
        lists.taken.push(to);
      }
    } else if (hash === recorded.sha256) lists.same.push(to);
    else {
      write();
      lists.updated.push(to);
    }
  }
  // Recorded files the source's mapping no longer produces. Only an unchanged one may go.
  let removable = 0;
  for (const [to, recorded] of Object.entries(manifest.files)) {
    if (inSource.has(to)) continue;
    const dest = path.join(project, to);
    const unchanged = fs.existsSync(dest) && sha(fs.readFileSync(dest)) === recorded.sha256;
    if (!unchanged || !args['remove-gone']) {
      lists.goneFromSource.push(to);
      if (unchanged) removable += 1;
      continue;
    }
    lists.removed.push(to);
    if (args['dry-run']) continue;
    backUp(project, to, folder);
    fs.rmSync(dest);
    delete manifest.files[to];
    dropEmptyFolders(project, to);
  }

  let ignored = false;
  let dropped = [];
  if (!args['dry-run']) {
    manifest.source = sourceInfo(source);
    writeManifest(project, manifest);
    ignored = ignoreBrought(project, filled);
    dropped = dropPlaceholders(project, written);
    if (args.from && git(project, 'rev-parse', '--git-dir'))
      git(project, 'config', CONFIG_KEY, source);
  }
  let by = 'the mapping recorded at `add` (the source has no ' + MAP + ')';
  if (given) by = 'the mapping given with --map';
  else if (own) by = `the mapping recorded in ${MANIFEST}`;
  else if (fromSource) by = `its ${MAP}`;
  console.log(
    `design-system update${args['dry-run'] ? ' (nothing written)' : ''}: ${pairs.length} file(s) in the source, by ${by}`,
  );
  if (!sure && own)
    console.log(
      `not certain that this project chose its files: the source's mapping of the version last brought is not in this checkout, and ${MANIFEST} leaves out part of today's`,
    );
  if (own && !given)
    console.log(
      `kept this project's own selection, so nothing outside it comes in; --map <file> changes it${fs.existsSync(theirs) ? `, and --map "${theirs}" takes everything` : ''}`,
    );
  show('new in the mapping since the last time', newInMap);
  show(
    `dropped from the mapping (${args['remove-gone'] ? 'their unchanged files go, the rest stay' : 'their files stay here'})`,
    droppedFromMap,
  );
  show('updated', lists.updated);
  show('added (new in the source)', lists.added);
  console.log(`unchanged: ${lists.same.length}`);
  show(
    'changed in this project, left as they are (the source did not change them)',
    lists.changedHere,
  );
  show(
    'changed in this project AND in the source, left as they are: bring these by hand',
    lists.changedBoth,
  );
  if (lists.changedBoth.length) console.log(TAKEN_HINT);
  show(
    `${args['dry-run'] ? 'would record' : 'recorded'} as merged by hand with the source's version of commit ${last?.slice(0, 12)}, left as they are`,
    lists.taken,
  );
  show(
    '--taken not recorded: the source changed it after the last update, or has not committed it. See what is new there with the command beside it, merge that, then run again',
    lists.notSeen,
  );
  show('--taken not recorded: this run did not find it changed in this project AND in the source', [
    ...taken,
  ]);
  show('deleted in this project, not brought back', lists.deletedHere);
  showReplace(lists.swapped, folder, args['dry-run'], replace.unused());
  show('in the way: new in the source, but the project has its own file there', lists.inTheWay);
  if (lists.inTheWay.length) console.log(REPLACE_HINT);
  show(
    `${args['dry-run'] ? 'would remove' : 'removed'}: gone from the source, unchanged here, backed up first to ${folder}/`,
    lists.removed,
  );
  show('gone from the source, kept here', lists.goneFromSource);
  if (removable) console.log(REMOVE_GONE_HINT);
  show("removed the scaffold's empty placeholder", dropped);
  if (ignored)
    console.log(`${IGNORE}: the places the mapping fills, so Prettier leaves their form`);
  return taken.size || lists.notSeen.length ? 1 : 0;
}

export function run(argv, helpers) {
  const [sub, ...rest] = argv;
  if (sub === 'add') return add(rest, helpers);
  if (sub === 'update') return update(rest, helpers);
  throw new helpers.Stop(2, 'design-system needs `add <source folder>` or `update`');
}
