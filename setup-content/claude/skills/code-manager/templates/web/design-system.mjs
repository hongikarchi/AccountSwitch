// The `design-system` command of the `web` template: brings a design system's tokens, components,
// modules, fonts, pictures and other served files from a source folder (a checkout of the design
// system's repository) into a project, and later brings only what the project has not changed.
//
//   node code-manager.mjs design-system add <source folder> [--map <file>] [--project <folder>]
//                                                           [--dry-run]
//   node code-manager.mjs design-system update [--from <source folder>] [--project <folder>]
//                                              [--dry-run]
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
// root is used. The project's `design-system.json` records the mapping, the source's remote and
// commit, and for every file where it came from and its SHA-256. Where the source is on this PC
// is kept out of the repository, in `git config code-manager.designSystem`.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** Where the source comes from, without a personal path and without a sign-in in the address. */
function sourceInfo(source) {
  const remote = git(source, 'remote', 'get-url', 'origin');
  return {
    remote: remote ? remote.replace(/\/\/[^/@]+@/, '//') : null,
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
  const files = Object.fromEntries(
    Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b)),
  );
  fs.writeFileSync(
    path.join(project, MANIFEST),
    JSON.stringify({ ...manifest, files }, null, 2) + '\n',
  );
}

function show(title, list) {
  if (!list.length) return;
  console.log(`${title} (${list.length}):`);
  for (const item of list) console.log(`  ${item}`);
}

function designLine(project) {
  const file = path.join(project, 'docs', 'DESIGN.md');
  if (fs.existsSync(file) && /^Design system: not set\b/m.test(fs.readFileSync(file, 'utf8')))
    console.log(
      'docs/DESIGN.md still says "Design system: not set": replace that line with where the design system comes from.',
    );
}

function add(argv, { Stop, parse }) {
  const args = parse(argv, { flags: ['dry-run'], values: ['map', 'project'] });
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
  const { pairs, gone, filled } = expand(source, map);
  if (gone.length)
    throw new Stop(1, `the mapping names what the source does not have: ${gone.join(', ')}`);
  if (!pairs.length) throw new Stop(1, 'the mapping names no file');

  const manifest = { version: 1, source: sourceInfo(source), map, files: {} };
  const added = [];
  const replaced = [];
  const same = [];
  const inTheWay = [];
  const written = [];
  for (const { from, to } of pairs) {
    const data = fs.readFileSync(path.join(source, from));
    const dest = path.join(project, to);
    const there = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
    if (there && !there.equals(data) && !isPlaceholder(to, there)) {
      inTheWay.push(to);
      continue;
    }
    (there ? (there.equals(data) ? same : replaced) : added).push(to);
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
  show(
    'in the way: the project has its own file there, which stays; not brought, not recorded',
    inTheWay,
  );
  show("removed the scaffold's empty placeholder", dropped);
  if (ignored)
    console.log(`${IGNORE}: the places the mapping fills, so Prettier leaves their form`);
  if (!args['dry-run']) designLine(project);
  return inTheWay.length ? 1 : 0;
}

function update(argv, { Stop, parse }) {
  const args = parse(argv, { flags: ['dry-run'], values: ['from', 'project'] });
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
      `Where the design system's checkout is on this PC is not known${source ? ` (${source} is not there)` : ''}. Say it with --from <folder>.${manifest.source?.remote ? ` It comes from ${manifest.source.remote}.` : ''}`,
    );
  const { pairs, gone, filled } = expand(source, checkMap(manifest.map, Stop));
  const written = [];

  const lists = {
    updated: [],
    added: [],
    same: [],
    changedHere: [],
    changedBoth: [],
    deletedHere: [],
    inTheWay: [],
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
      } else lists.inTheWay.push(to);
    } else if (!there) lists.deletedHere.push(to);
    else if (sha(there) !== recorded.sha256)
      (hash === recorded.sha256 ? lists.changedHere : lists.changedBoth).push(to);
    else if (hash === recorded.sha256) lists.same.push(to);
    else {
      write();
      lists.updated.push(to);
    }
  }
  for (const to of Object.keys(manifest.files))
    if (!inSource.has(to)) lists.goneFromSource.push(to);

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
  console.log(
    `design-system update${args['dry-run'] ? ' (nothing written)' : ''}: ${pairs.length} file(s) in the source`,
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
  show('deleted in this project, not brought back', lists.deletedHere);
  show('in the way: new in the source, but the project has its own file there', lists.inTheWay);
  show('gone from the source, kept here', lists.goneFromSource);
  show("removed the scaffold's empty placeholder", dropped);
  if (ignored)
    console.log(`${IGNORE}: the places the mapping fills, so Prettier leaves their form`);
  return 0;
}

export function run(argv, helpers) {
  const [sub, ...rest] = argv;
  if (sub === 'add') return add(rest, helpers);
  if (sub === 'update') return update(rest, helpers);
  throw new helpers.Stop(2, 'design-system needs `add <source folder>` or `update`');
}
