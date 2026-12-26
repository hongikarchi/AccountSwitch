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
    { "root": "web", "template": "web", "check": "npm run check" },
    { "root": "core", "language": "rust", "check": ["cargo clippy -- -D warnings", "cargo test"] },
    {
      "root": "pipeline",
      "language": "python",
      "why": "geopandas: reads the parcel shapefiles and reprojects them",
      "check": ["uv run ruff check", "uv run pytest"],
      "rules": { "rootFolders": ["notebooks", "data"] }
    },
    { "root": "plugins/rhino", "language": "csharp", "check": "dotnet test" }
  ],
  "allow": [{ "path": "vercel.json", "why": "the hosting settings" }]
}
```

| Key | Meaning |
|---|---|
| `parts[].root` | the part's folder, from the project's root |
| `parts[].template` | the template whose tree the part follows; left out, only the general rules and the language's usual files apply |
| `parts[].language` | the language the part is written in, chosen by `languages.md`: `typescript`, `python`, `rust`, `csharp`, `cpp`, `html` (a page without a build), or another name in lowercase. A template states it for its part (`web`: `typescript`, `page`: `html`) |
| `parts[].why` | what requires that language, by name, in one line: for `python` the library, the host or the study; for `cpp` the library it links; for `typescript` outside the browser the host or the library, or that the part is older than the rule (Several parts); for a language the table does not give, the decision record. Not needed for `rust`, `csharp`, `html` and a screen in `typescript`, which the table gives by the kind of work |
| `parts[].check` | the command that runs the part's own checks, or a list of them, run in the part's folder (Several parts) |
| `parts[].rules` | the part's own additions, with the keys of a template's rules file (below) |
| `allow[]` | an exception: a file or a folder that is exempt from every rule. It needs its `why`; one without a reason is an error (`config`) |

What the checker **finds** of a part's language comes from a marker file at its root (table under Root); what is **recorded** is `language`. A language the checker has no marker for adds its root files through `parts[].rules.rootFiles`.

Without `structure.json` the checker detects: the root is a part, and so is every folder up to two levels down that holds a language's marker; a template is taken when its packages are in the part's `package.json`. A Rust workspace's crates and a .NET solution's projects are of the part that holds them, not parts of their own. The first lines of its output say what it assumed, part by part. Write the file to state it instead.

A part without a language's marker can still be of a kind a template knows by its files: a web page without a build holds `.html` with `.css` or `.js` files and no `package.json`. The general rules have no place for such a part's code, so the checker says that it looks like that template's part and that stating the template in `structure.json` makes `plan` propose the move into the template's tree. It never takes the template on its own.

### Three kinds of code (`scripts`)

| Kind | What it is | Where it lies |
|---|---|---|
| Front | what the product runs for its users in the browser | a part |
| Back | what the product runs on a server, or as a program or a library: a server, a computation core, a pipeline, a plugin | a part of its own: its own folder, its own language (`languages.md`) |
| Tool | what a person or an agent runs by hand now and then: build, convert, import | `scripts/` of the part it serves; `scripts/` at the root when it serves the whole repository |

Back code never lies in `scripts/`, however small it starts: a server begun as `scripts/server.mjs` stays there. The test is who runs it: the product, or a person.

The checker reports the one sign of it that can be told dependably (`scripts`, an error): source under a part's `src/` that imports a file from a `scripts/` folder, which means the product runs that file. A server or a scheduled job that is merely started from `scripts/` cannot be told from a tool by its files; that stays this rule, kept by whoever writes the file.

### Several parts (`language`, `check`)

One part alone lies at the project's root. A project with more than one part is laid out like this:

```
<project root>
  AGENTS.md, CLAUDE.md, README.md, docs/     one set of documents for the whole project
  structure.json                             the parts, their languages and their checks
  scripts/                                   the checker, and tools for the whole repository
  contracts/                                 what crosses between parts, written once
  web/                                       the screen (TypeScript, the web template)
  server/                                    the thin server of a web program (Rust)
  core/                                      computation and long-lived logic (Rust)
  pipeline/                                  what requires Python: a library, a study
  plugins/<host>/                            one folder per host: plugins/rhino/, plugins/zwcad/
```

The two usual divisions:

| Project | Parts | The data shapes | Who owns the contract |
|---|---|---|---|
| A web program with a server | `web/` (the screen: TypeScript) and `server/` (sign-in, records, calls to other services: Rust) | `contracts/`, as OpenAPI | the server: it answers, the screen follows |
| A computation core with an analysis pipeline | `core/` (Rust: the computation, as a library with a command) and `pipeline/` (Python: the study that uses it, with its notebooks and data) | `contracts/`, as JSON Schema of the files the core reads and writes | the core |

In a web program that also computes the server stays thin and calls a core; where the core lies is in `languages.md`, Which language.

| Rule | Exactly |
|---|---|
| Where a part lives | a plain folder at the root, named for what the part is (`web`, `server`, `core`) or does (`pipeline`, `analysis`), never for its language. Plugins lie one level down, `plugins/<host>/`. No wrapping folder (`packages/`, `apps/`): no tool spans the languages, so it would say nothing |
| The root holds no code | only the documents, `structure.json`, `scripts/`, `contracts/`, `.gitignore` and the dot folders. No language's manifest lies there: it would make the root a part |
| A project that grows a second part | the new part gets its folder. Whether the first moves from the root into a folder of its own is the user's decision, since the move changes paths in CI and hosting; until then the root is that part (`"root": "."`) |
| The contract | `contracts/` lies in no part's folder: every part reads it and none copies it. The part that answers owns it, and what form it takes is in `languages.md`, How the languages meet |
| A part keeps its own | manifest, lockfile, source, tests and commands, by its language's usual layout or its template. It builds and is tested alone, from its own folder. Documents are the project's: a part has a `README.md` only for what is its own, such as how to run it alone |
| A part's checks | `check` in its entry of `structure.json`. For a part whose manifest holds commands it is one pointer (`npm run check`); for one whose manifest has no place for them (Python, Rust, .NET) the commands themselves, and this is then their one home |
| One command for everything | `node scripts/check-structure.mjs --all` at the root: the structure rules, then every part's `check`, each run in the part's folder to the end, so that one run shows everything. Exit code 1 when a rule or a check fails. CI runs the same command. A part's own `check` does not run the structure rules again |

What the checker holds, each an error (`language`): a warning does not fail the check, and a choice nobody has to write down is the silent default the table of `languages.md` is there to stop. The fix is one line.

- In a project with more than one part, a part with code whose language is not recorded. Found by a marker is not recorded.
- A language other than `typescript`, `rust`, `csharp` and `html` without its `why`, in any project. The checker can tell that a reason is there, not that it is a good one: whether it names a library, a host or a study is read by the person who reviews the change.
- A recorded language that the part's marker files contradict (`rust` on a part that holds only `pyproject.toml`).

Only a warning: `typescript` without its `why` on a part with no template and no file of a screen (`.html`, `.tsx`, `.jsx`, `.vue`, `.svelte`). Servers written before Rust became the default (2026-12-26) stay as they are; their `why` says that.

A part with code and no `check`, in a project that states more than one part, draws a warning (`check`): the root command then runs none of its tests.

### Root (`root`, `tree`)

Only these files lie at the root of a part. Everything else there is a loose file.

| From | Files |
|---|---|
| every project | `README.md`, `CLAUDE.md`, `AGENTS.md`, `SKILLS.md`, `CALENDAR.md`, `LICENSE`, `paseo.json`, `structure.json`, `design-system.json` (what `design-system add` brought), `design-system.map.json` (in a design system's own repository: what goes where when it is brought in), `.gitignore`, `.gitattributes`, `.worktreeinclude`, `.mcp.json`, `.editorconfig`, `.env.example` |
| Node (marker `package.json`) | `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `tsconfig.json` and `tsconfig.<name>.json`, `<tool>.config.js` (also `.cjs`, `.mjs`, `.ts`), `.npmrc`, `.nvmrc`, `.node-version`, `.prettierrc.json`, `.prettierignore` |
| Python (marker `pyproject.toml`, `setup.py` or `requirements.txt`) | `pyproject.toml`, `uv.lock`, `poetry.lock`, `requirements.txt` and `requirements-<name>.txt`, `setup.py`, `setup.cfg`, `conftest.py`, `noxfile.py`, `tox.ini`, `pytest.ini`, `MANIFEST.in`, `.python-version` |
| Rust (marker `Cargo.toml`) | `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `rustfmt.toml`, `clippy.toml`, `build.rs` |
| .NET (marker: a solution or a project file, `<Name>.sln`, `<Name>.slnx`, `<Name>.csproj`) | the marker files, `Directory.Build.props`, `Directory.Build.targets`, `Directory.Packages.props`, `global.json`, `nuget.config` (also `NuGet.Config`) |
| the part's template | its own list (below) |
| a conventional name | any file of the list under Names: `LICENSE`, `CHANGELOG.md`, `CONTRIBUTING.md` |

Folders: `src`, `scripts`, `tests`, `docs`, `contracts`, `LICENSES`, `.github`, `.claude` and `.codex` belong to every project. A template fixes the rest of the tree, and a folder outside it is an error. Without a template other folders are the project's own (`notebooks`, `data`), unless their name marks a leftover.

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
| the listed root files | as listed. A file a language's tools name keeps that name below the root too (a workspace crate's `Cargo.toml`) |
| source in a language that names with underscores (`.py`, `.pyi`, `.ipynb`, `.rs`, `.rb`, `.go`, `.c`, `.h`, `.cpp`, `.hpp`, `.sql`, `.r`, `.rmd`) | lowercase, digits and underscores (`load_rows.py`, `__init__.py`); so are the folders on the way to it |
| source in a language that names with capitals (`.cs`, `.java`, `.kt`, `.swift`, `.vb`, `.fs`), and a .NET project or solution file (`.csproj`, `.sln`, `.slnx`) | letters and digits; so are the folders on the way to it. A project or solution file may also have dots between its parts, as .NET names it after its namespace (`Company.Product.csproj`); a folder or a source file may not |
| a file known by a conventional name | one of `README`, `LICENSE`, `LICENCE`, `UNLICENSE`, `COPYING`, `COPYRIGHT`, `NOTICE`, `PATENTS`, `OFL`, `UFL`, `FONTLOG`, `THIRD_PARTY_NOTICES`, `AUTHORS`, `CONTRIBUTORS`, `MAINTAINERS`, `CREDITS`, `CODEOWNERS`, `CHANGELOG`, `CHANGES`, `HISTORY`, `CONTRIBUTING`, `CODE_OF_CONDUCT`, `SECURITY`, `SUPPORT`, in capitals, alone or with more after a `-`, `_` or `.` (`LICENSE`, `LICENSE-MIT`, `OFL.txt`, `CHANGELOG.md`). It passes wherever it lies, also at a part's root. The licences among them (`LICENSE` to `UFL` in the list) also pass in any other case when they are text: no ending, `.md`, `.txt` or `.rst` (`License.txt`) |
| a folder of licence texts | `LICENSES` (also `LICENCES`, `LICENSE`, in any case), wherever it lies; the files and folders in it keep their names (`OFL-1.1.txt`) |
| a font | the name its publisher gave it. A licence named after it, as text beside it, keeps that name too and moves with the font: `Inter-OFL.txt` with `Inter.woff2` or `Inter-Regular.woff2` in the same folder |
| a template for another project (`<name>.tmpl`) | judged by its name without `.tmpl`, as if it lay where it will be used: `AGENTS.md.tmpl`, `docs/adr/ADR-001-title.md.tmpl` under any folder, `Button.tsx.tmpl` and the files named after it beside it. Not a way around the rule: `fix_it.ts.tmpl` is as wrong as `fix_it.ts` |
| data | the name it came with: received data is not renamed. Data is a file with an ending only data has (`.csv`, `.tsv`, `.xlsx`, `.xls`, `.ods`, `.parquet`, `.feather`, `.arrow`, `.jsonl`, `.ndjson`, `.geojson`, `.shp`, `.shx`, `.dbf`, `.prj`, `.cpg`, `.sbn`, `.sbx`, `.qpj`, `.gpkg`, `.kml`, `.kmz`, `.gpx`, `.sqlite`, `.nc`, `.h5`, `.hdf5`, and a shapefile's `.shp.xml`), wherever it lies; and any file in a data folder that is not source code (`.json`, `.xml`, `.txt`, `.pdf`), with the folders it came in. A data folder is a folder named `data` at any depth, or one the part states under `rules.dataFolders`. Outside a data folder a `.json` or `.yaml` file is settings or source and follows the rule; source code follows it everywhere. A file in a data folder is not taken for a leftover by its name either |
| a picture for a denser screen | the density at the end: `logo@2x.png` |
| what a tool names itself | not checked: everything under a folder that starts with a dot (`.github`, `.claude`), and `__snapshots__` |
| a template's own | below |

A file with a conventional name is never renamed and never moved on its own: `plan` sends it where the files it lies with go (a font family's `LICENSE` goes with the fonts), and leaves it when they stay or go different ways. A folder of licence texts moves as one, with the folder it lies in.

### Scripts

`scripts/` holds only tools that are used again, each named for what it does (`build-icons.mjs`, not `fix2.mjs`). A script written to look at something once is scratch work. Code the product runs is not a tool and never lies here (Three kinds of code).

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
    tokens/                     colour, type and spacing values, the one place: tokens.css, and tokens.ts,
                                which repeats its `:root` values for code (tokens.test.ts compares them):
                                px as a number, `var(--…)` as what it comes to, no theme's value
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
| Root files | the general and Node lists, and `index.html`, `vite.config.ts` |
| Components (`unit`) | nothing lies directly in `src/components`; a folder `date-picker` holds `DatePicker.tsx` (error without it) and `DatePicker.test.tsx` (warning without it) |
| Names | a React component file is named after its component in capitals (`Button.tsx`, `Home.tsx`), under `src` only, and so are the files that belong to it and lie beside it (`Button.css`, `Button.test.tsx`). Everything else follows the general rule (`use-toggle.ts`) |
| Tests | a component's and a helper's test beside it; tests of a whole screen in `tests/`, named for the screen (`home.test.tsx`) |
| Fonts and pictures (`font`, `picture`) | fonts only in `public/fonts`; no picture or video under `src` |
| TypeScript (`kind`, warning) | no `.js`, `.jsx`, `.cjs`, `.mjs` under `src` |
| Brought files | the files `design-system.json` records are the design system's: the rules about a file's form (`name`, `unit`, `test`, `kind`, `leftover`) leave them alone, `plan` does not move them, and `.prettierignore` keeps Prettier off them (SKILL.md, Design system). Where they lie (`tree`, `font`, `picture`, `heavy`) is checked as for any file |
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

## Template: page

A page without a build: a deck or a document page that opens from disk by a double-click and is sent as one packed HTML file. HTML, CSS and plain JavaScript; no `package.json`. Rules file: `templates/page/rules.json`. When the page needs packages, types or a build, it is a `web` part instead.

```
<part root>
  index.html                    the page
  page.css, page.js             the page's own styles and code, beside it (any lowercase name)
  content/                      the text and data it shows (content.js, .json)
  fonts/                        every font, and only here, with its licence
  media/                        pictures and videos: what media-to-web makes
  lib/                          a design system's browser build and its CSS, as they come
  scripts/  tests/  docs/       as in the general rules
```

| Rule | Exactly |
|---|---|
| Tree (`tree`) | at the part's root only `content`, `fonts`, `media`, `lib` and the general folders |
| Root files | the general list, `index.html`, and `.css` and `.js` files named by the general rule |
| Fonts (`font`) | only in `fonts/`; the files keep their publisher's names, and so do those in `lib/` |
| Look | as in `web`: `docs/DESIGN.md` says `Design system: not set` until one is linked, and the checker repeats that line as a note |

## Adding a template

A template is a folder `templates/<name>/` with a rules file and the files to scaffold; the core (`scripts/`) is not touched.

| In the folder | What |
|---|---|
| `rules.json` | the template's rules, with the keys below |
| `files/` | what `init --template <name>` writes, each stored as `<path>.tmpl` so that no tool takes a template for a live file. A file here replaces the general one of the same path (`templates/general/files/`) |
| a command file | optional: a command of its own, named in `commands` (web: `design-system.mjs`) |

| Key of `rules.json` | Meaning |
|---|---|
| `language` | the language a part of this template is written in, under its name in `structure.json` (`web`: `typescript`) |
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

## Templates that are not built

Three templates are decided and **not built**: each is made when a first real project needs it (user, 2026-12-10), `python` first. Until then such a part is laid out by hand as below and is checked by the general rules and its language's root files; `init` writes none of it. The tools named are the plan, and are confirmed when the template is built.

### python (not built)

```
<part root>
  pyproject.toml, uv.lock, .python-version
  src/<package_name>/         the code, as one importable package
  tests/                      test_<name>.py
  scripts/                    tools that are used again
  notebooks/  data/           a study only; heavy data stays out of git
```

- For a part that Python is required for (`languages.md`, When Python): its `why` is written before the template is used.

- Commands: `uv sync` installs; the checks are `uv run ruff check`, `uv run ruff format --check` and `uv run pytest`. Their settings are in `pyproject.toml`.
- Tests: under `tests/`, one `test_<name>.py` per module.

### rust (not built)

```
<part root>
  Cargo.toml, Cargo.lock      the lockfile is tracked
  src/lib.rs                  the code as a library; src/main.rs when it runs on its own: a server, a command
  tests/                      tests of the whole library from outside
  benches/                    timings, where speed is a requirement
  pyproject.toml              only when Python calls it (languages.md, bindings)
```

- Commands: `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`.
- Tests: a function's tests in the file it lies in (`#[cfg(test)]`), the library's under `tests/`.
- `target/` and `pkg/` are built: they go into `.gitignore`.

### csharp (not built)

```
<part root>                   plugins/<host>/
  <Name>.sln                  when there is more than one project
  src/<Name>/<Name>.csproj    the plugin, its code in folders named in capitals
  tests/<Name>Tests/<Name>Tests.csproj
```

- Commands: `dotnet build`, `dotnet test`, `dotnet format --verify-no-changes`.
- Tests: what needs no host lies in classes the test project reaches. What needs the host is tried in the host by hand, and PLAN says how.
- `bin/` and `obj/` are built: they go into `.gitignore`.
- Until the template is built the general name rule holds: no dot in a folder name (`RhinoToolsTests/`, not `RhinoTools.Tests/`; the project file alone may have dots), and a file the .NET tools name themselves against the rule (`Properties/launchSettings.json`) is stated under `allow`.
