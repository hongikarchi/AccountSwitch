# Structure rules

Where the folders and files of a code project go and what they are called. The general rules hold for every code project; a template adds a fixed tree for one kind of project. `scripts/check-structure.mjs` is these rules as code and names each finding by the rule's word in brackets below. This file is the one place for the rules: other files point here.

## General rules

### Parts and `structure.json`

A project is one or more **parts**: a folder with one kind of code in it. Most projects are one part, the root. A web app with a Python pipeline beside it is two.

`structure.json` at the project's root states them:

```json
{
  "version": 1,
  "parts": [
    { "root": ".", "template": "web" },
    { "root": "pipeline", "rules": { "rootFolders": ["notebooks", "data"] } }
  ],
  "allow": [{ "path": "vercel.json", "why": "the hosting settings" }]
}
```

| Key | Meaning |
|---|---|
| `parts[].root` | the part's folder, from the project's root |
| `parts[].template` | the template whose tree the part follows; left out, only the general rules and the language's usual files apply |
| `parts[].rules` | the part's own additions, with the keys of a template's rules file (below) |
| `allow[]` | an exception: a file or a folder that is exempt from every rule. It needs its `why`; one without a reason is an error (`config`) |

A part's **language** is read from a marker file at its root (table under Root). A language the checker does not know adds its root files through `parts[].rules.rootFiles`.

Without `structure.json` the checker detects: the root is a part, and so is every folder up to two levels down that holds a language's marker; a template is taken when its packages are in the part's `package.json`. The first lines of its output say what it assumed, part by part. Write the file to state it instead.

A part without a language's marker can still be of a kind a template knows by its files: a web page without a build holds `.html` with `.css` or `.js` files and no `package.json`. The general rules have no place for such a part's code, so the checker says that it looks like that template's part and that stating the template in `structure.json` makes `plan` propose the move into the template's tree. It never takes the template on its own.

### Root (`root`, `tree`)

Only these files lie at the root of a part. Everything else there is a loose file.

| From | Files |
|---|---|
| every project | `README.md`, `CLAUDE.md`, `AGENTS.md`, `SKILLS.md`, `SLACK.md`, `CALENDAR.md`, `LICENSE`, `paseo.json`, `structure.json`, `.gitignore`, `.gitattributes`, `.worktreeinclude`, `.editorconfig`, `.env.example` |
| Node (marker `package.json`) | `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `tsconfig.json` and `tsconfig.<name>.json`, `<tool>.config.js` (also `.cjs`, `.mjs`, `.ts`), `.npmrc`, `.nvmrc`, `.node-version`, `.prettierrc.json`, `.prettierignore` |
| Python (marker `pyproject.toml`, `setup.py` or `requirements.txt`) | `pyproject.toml`, `uv.lock`, `poetry.lock`, `requirements.txt` and `requirements-<name>.txt`, `setup.py`, `setup.cfg`, `conftest.py`, `noxfile.py`, `tox.ini`, `pytest.ini`, `MANIFEST.in`, `.python-version` |
| the part's template | its own list (below) |
| a conventional name | any file of the list under Names: `LICENSE`, `CHANGELOG.md`, `CONTRIBUTING.md` |

Folders: `src`, `scripts`, `tests`, `docs`, `LICENSES`, `.github` and `.claude` belong to every project. A template fixes the rest of the tree, and a folder outside it is an error. Without a template other folders are the project's own (`notebooks`, `data`), unless their name marks a leftover.

### Scratch folder (`scratch`)

Throwaway work goes into `.scratch/` at the project's root: probes, one-off scripts, notes, downloaded samples, a plan made by `plan`. Git ignores it (`.scratch/` in `.gitignore`), nothing in it is ever tracked, and it is emptied when the task ends. A probe that turns out to be worth keeping moves to `scripts/` under a name that says what it does.

### One file, one place (`duplicate`, `font`)

- A duplicate is the same bytes at two paths. Files under 100 bytes are not compared: a one-line file can equal another by chance.
- Keep one and make every user point at it. A copy "to be safe" is what git is for.
- Fonts live in one folder. A template names it; without one, fonts in two folders are an error. A `fonts` folder with one folder per family inside is one folder.

### Names (`name`)

A file or folder name is lowercase letters, digits and hyphens, with dots between its parts (`format-date.ts`, `button.test.ts`, `vite.config.ts`), and says what the file does. The exceptions, each exact:

| What | Its name |
|---|---|
| a document that tools and people look for by name | a `.md` name in capitals, digits and `_`: `README.md`, `CLAUDE.md`, `AGENTS.md`, `SKILL.md` |
| a decision record | `docs/adr/ADR-NNN-title.md`: three digits, the title in lowercase and hyphens. Nothing else lies in `docs/adr/` |
| the listed root files | as listed |
| source in a language that names with underscores (`.py`, `.pyi`, `.ipynb`, `.rs`, `.rb`, `.go`, `.c`, `.h`, `.cpp`, `.hpp`, `.sql`, `.r`, `.rmd`) | lowercase, digits and underscores (`load_rows.py`, `__init__.py`); so are the folders on the way to it |
| source in a language that names with capitals (`.cs`, `.java`, `.kt`, `.swift`, `.vb`, `.fs`) | letters and digits; so are the folders on the way to it |
| a file known by a conventional name | one of `README`, `LICENSE`, `LICENCE`, `UNLICENSE`, `COPYING`, `COPYRIGHT`, `NOTICE`, `PATENTS`, `OFL`, `UFL`, `FONTLOG`, `THIRD_PARTY_NOTICES`, `AUTHORS`, `CONTRIBUTORS`, `MAINTAINERS`, `CREDITS`, `CODEOWNERS`, `CHANGELOG`, `CHANGES`, `HISTORY`, `CONTRIBUTING`, `CODE_OF_CONDUCT`, `SECURITY`, `SUPPORT`, in capitals, alone or with more after a `-`, `_` or `.` (`LICENSE`, `LICENSE-MIT`, `OFL.txt`, `CHANGELOG.md`). It passes wherever it lies, also at a part's root. The licences among them (`LICENSE` to `UFL` in the list) also pass in any other case when they are text: no ending, `.md`, `.txt` or `.rst` (`License.txt`) |
| a folder of licence texts | `LICENSES` (also `LICENCES`, `LICENSE`, in any case), wherever it lies; the files and folders in it keep their names (`OFL-1.1.txt`) |
| a font | the name its publisher gave it |
| data | the name it came with: received data is not renamed. Data is a file with an ending only data has (`.csv`, `.tsv`, `.xlsx`, `.xls`, `.ods`, `.parquet`, `.feather`, `.arrow`, `.jsonl`, `.ndjson`, `.geojson`, `.shp`, `.shx`, `.dbf`, `.prj`, `.cpg`, `.sbn`, `.sbx`, `.qpj`, `.gpkg`, `.kml`, `.kmz`, `.gpx`, `.sqlite`, `.nc`, `.h5`, `.hdf5`, and a shapefile's `.shp.xml`), wherever it lies; and any file in a data folder that is not source code (`.json`, `.xml`, `.txt`, `.pdf`), with the folders it came in. A data folder is a folder named `data` at any depth, or one the part states under `rules.dataFolders`. Outside a data folder a `.json` or `.yaml` file is settings or source and follows the rule; source code follows it everywhere. A file in a data folder is not taken for a leftover by its name either |
| a picture for a denser screen | the density at the end: `logo@2x.png` |
| what a tool names itself | not checked: everything under a folder that starts with a dot (`.github`, `.claude`), and `__snapshots__` |
| a template's own | below |

A file with a conventional name is never renamed and never moved on its own: `plan` sends it where the files it lies with go (a font family's `LICENSE` goes with the fonts), and leaves it when they stay or go different ways. A folder of licence texts moves as one, with the folder it lies in.

### Scripts

`scripts/` holds only tools that are used again, each named for what it does (`build-icons.mjs`, not `fix2.mjs`). A script written to look at something once is scratch work.

### Tests (`test`)

A test lies beside the file it tests, under the same name (`format-date.test.ts` beside `format-date.ts`, `test_load.py` or `load_test.py` beside `load.py`), or anywhere under the part's `tests/` folder. A test file is `<name>.test.<ext>` or `<name>.spec.<ext>` for JavaScript and TypeScript, `test_<name>.py` or `<name>_test.py`, and `<name>_test.go`. A template says which of the two places it uses for what.

### Heavy and built (`heavy`, `built`)

- Heavy outputs stay on disk and out of git, through `.gitignore`: any file over 10 MB, and models, drawings, design files and archives whatever their size (`.3dm`, `.3dmbak`, `.dwg`, `.rvt`, `.skp`, `.blend`, `.psd`, `.psb`, `.ai`, `.indd`, `.zip`, `.7z`, `.rar`).
- What an install or a build makes again is never tracked: `node_modules`, `.venv`, `venv`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.ipynb_checkpoints`, `<name>.egg-info`.

### Leftovers (`leftover`, `status`)

Named so that the checker takes them for one-off work or a spare copy:

| What | Names |
|---|---|
| a folder | one that starts with `_` (unless it is a Python package), and `tmp`, `temp`, `scratch`, `old`, `backup`, `backups`, `bak`, `archive`, `junk`, `wip`, `probe`, `probes` |
| a probe | a name that starts with `tmp`, `temp`, `probe`, `scratch`, `try`, `untitled`, `foo`, `asdf`, `junk` or `wip` as a word; outside `src` and `tests`, also `test`, `test2`, `test-<name>` |
| a spare copy | a name that ends in `-old`, `-bak`, `-orig`, `-final` (also with `_` or a space, or a number after it), ` copy`, ` (2)`; one that ends in `-copy` or `-backup` when the file it copies lies beside it; the endings `.bak`, `.orig`, `.old`, `.tmp`, `.log`, `.swp`, `~` |
| a task or status list (warning) | `todo`, `status`, `progress`, `note`, `notes`, `memo`, `handoff` as `.md` or `.txt` |

A real tool that is caught by its name gets a name that says what it does, or an `allow` entry with the reason.

### Documents (`document`)

Which documents a project keeps and what goes into each is `documents.md`. The checker holds two of its rules: a `README.md` and working notes exist (warning), and `AGENTS.md` and `CLAUDE.md` are never two copies.

## Template: web

A web app: Vite, React and TypeScript in strict mode. Rules file: `templates/web/rules.json`.

```
<part root>
  index.html, vite.config.ts, tsconfig.json, package.json   and the general root files
  design-system.json            only when a design system was brought in
  src/
    main.tsx                    the entry; App.tsx (with App.css, App.test.tsx) when there is one
    tokens/                     colour, type and spacing values, the one place: tokens.css, tokens.ts
    components/<component-name>/  one folder per component: <ComponentName>.tsx, its styles, its test
    pages/                      one file per page, with its styles beside it
    lib/                        code without a screen of its own: helpers, data, calls to a server
  public/                       served as it is
    fonts/                      every font, and only here
    images/                     pictures and videos; media/ is what media-to-web makes
  scripts/  tests/  docs/       as in the general rules
```

| Rule | Exactly |
|---|---|
| Tree (`tree`) | at the part's root only `src`, `public`, `scripts`, `tests`, `docs` (and the dot folders); in `src` only `tokens`, `components`, `pages`, `lib` and the files `main.tsx`, `App.tsx`, `App.css`, `App.test.tsx` |
| Root files | the general and Node lists, and `index.html`, `vite.config.ts`, `design-system.json` |
| Components (`unit`) | nothing lies directly in `src/components`; a folder `date-picker` holds `DatePicker.tsx` (error without it) and `DatePicker.test.tsx` (warning without it) |
| Names | a React component file is named after its component in capitals (`Button.tsx`, `Home.tsx`), under `src` only, and so are the files that belong to it and lie beside it (`Button.css`, `Button.test.tsx`). Everything else follows the general rule (`use-toggle.ts`) |
| Tests | a component's and a helper's test beside it; tests of a whole screen in `tests/`, named for the screen (`home.test.tsx`) |
| Fonts and pictures (`font`, `picture`) | fonts only in `public/fonts`; no picture or video under `src` |
| TypeScript (`kind`, warning) | no `.js`, `.jsx`, `.cjs`, `.mjs` under `src` |
| Look | the template invents none: `src/tokens` starts with neutral placeholder values, `src/components` with one bare button, and `docs/DESIGN.md` says `Design system: not set`. Screens beyond a skeleton wait for the design system. The checker repeats that line as a note while it stands |

Where `plan` puts what it finds under another name: `components`, `ui` to `src/components`; `pages`, `views`, `screens`, `routes` to `src/pages`; `lib`, `utils`, `helpers`, `hooks`, `services`, `api`, `store`, `types` to `src/lib`; `assets`, `static`, `images`, `img` to `public`; `fonts` to `public/fonts`; a stylesheet named for values (`tokens`, `variables`, `colors`, `theme`, `typography`, `spacing`) to `src/tokens`. Any other stylesheet is the person's to place beside its component or page.

| What `plan` finds | Where it goes |
|---|---|
| a flat file in a components folder (`components/card.css`, `components/card.js`) | a folder of its own name, `src/components/card/`. It keeps its lowercase name unless a component file of that name (`.tsx`, `.jsx`) lies beside it; the folder then still lacks its `Card.tsx`, and the plan says so: the move places files, it does not convert them |
| a folder inside it that is another name for the same place (`components/ui/`) | passed through: `components/ui/card.css` goes to `src/components/card/` |
| a folder inside it with a file named after it (`card/card.css`) | one component: the folder moves as it is |
| any other folder inside it (`forms/` with several components, `card/` with only an `index.js`) | a guess: proposed under "Yours to decide", not moved |
| a font | `public/fonts`, keeping what follows its `fonts` folder (`fonts/inter/Inter.woff2` to `public/fonts/inter/Inter.woff2`), with the licence beside it |
| a picture in a components folder | `public/images` |
| the page's own code loose at the root (`.html`, `.css`, `.scss`, `.js`, `.jsx`, `.ts`, `.tsx`) | the person's to decide: it is not a tool for `scripts/`, and which of `src/main.tsx`, `src/pages`, `src/components` or `src/lib` it becomes cannot be told from its name |

## Adding a template

A template is a folder `templates/<name>/` with a rules file and the files to scaffold; the core (`scripts/`) is not touched.

| In the folder | What |
|---|---|
| `rules.json` | the template's rules, with the keys below |
| `files/` | what `init --template <name>` writes, each stored as `<path>.tmpl` so that no tool takes a template for a live file. A file here replaces the general one of the same path (`templates/general/files/`) |
| a command file | optional: a command of its own, named in `commands` (web: `design-system.mjs`) |

| Key of `rules.json` | Meaning |
|---|---|
| `detect.dependencies` | packages whose presence in `package.json` means this template, when nothing is stated |
| `detect.looksLike` | endings that make a part without a language's marker look like this template's (`all` of them and `any` of the others), with the words to `say` it. The checker then names the template; it does not apply it |
| `looseCode` | endings of the part's own code: such a file loose at the root is not proposed for `scripts/`, the `say` text tells the person where it can go, and `choices` is what the plan offers them |
| `rootFiles`, `rootFolders`, `rootPatterns` | additions to the root lists; `strictRoot: true` makes any other folder an error |
| `folders` | for a folder, the only folders and files allowed directly inside it |
| `units` | for a folder, one folder per unit, with the unit's own file and test (`{Pascal}`, `{kebab}`) |
| `naming.capitals`, `naming.asPublished` | where component files are named in capitals; folders whose files keep their publisher's name |
| `places`, `mediaOutside`, `loose` | the one place for fonts and for pictures; folders that hold no picture; where a loose file of an ending goes |
| `dataFolders` | folders, from the part's root, that hold data besides those named `data` |
| `discouraged` | kinds of file that draw a warning under a folder |
| `aliases`, `aliasRoots`, `sorted` | other projects' folder names and where their files belong, for `plan` |
| `notes` | a line of a document that the checker repeats while it stands |
| `init` | empty folders to hold, packages whose versions are chosen at creation, lines for the working notes and `.gitignore` |
| `commands` | the template's own commands |

`python` is the next template (`pyproject.toml`, `src/<package>/`, `scripts/`, `tests/`, `docs/`). It is not built; a Python project is checked by the general rules and Python's usual files until then.
