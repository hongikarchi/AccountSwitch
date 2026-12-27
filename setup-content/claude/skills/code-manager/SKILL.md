---
name: code-manager
description: Sets up and maintains code project folders and documents. 웹 프로젝트 시작해줘, 프로젝트 틀 잡아줘. For web, Rust, Python, C# or mixed projects, chooses each part's language, scaffolds from a template, checks the structure rules, tidies only as approved, and brings a design system into a web project. Use when starting a project, before a pull request, or when a repository has grown untidy. 폴더 정리해줘, 폴더 구조 점검, 문서 틀 만들어줘, 코드 정리.
---

# Code Manager

Projects whose folders are made up as the work goes end with loose files at the root, leftover probes and the same file in two places. This skill gives every code project the same rules, a tool that checks them, and a template to start from.

| Need | Read |
|---|---|
| Where folders and files go, what they are called | `references/structure.md`: the general rules, then one section per template |
| Which documents a project keeps, what goes into each | `references/documents.md` |
| How app-level work runs in stages (promise, behaviour, order, screens, features) and who checks each | `references/stages.md` |
| Which language a part is written in, how the choice is recorded, how parts in different languages meet | `references/languages.md` |
| How a program the office builds lets Claude control it: API, MCP, skill, CLI | `references/ai-access.md` |

The general rules in brief: a git-ignored `.scratch/` for throwaway files, a fixed list of files at the root, no file in two places, names in lowercase and hyphens with each language's own exceptions, `scripts/` only for tools used again, tests beside the code or under `tests/`, heavy outputs out of git. The document set of an AI-run project: working notes read by Claude Code and Codex from one file, README, SPEC, DESIGN, PLAN, ADRs, SKILLS, and a PRD for a product people use.

The tool is `scripts/code-manager.mjs` in this skill folder (Node 22 or newer and git; nothing to install). `<skill dir>` is the folder holding this file:

```
node "<skill dir>/scripts/code-manager.mjs" <command> ...
```

| Command | What it does |
|---|---|
| `init <folder>` | writes the document set, `structure.json`, the scratch folder's ignore line and the checker. With `--template web` also the web tree. `--prd` also `docs/PRD.md`, for a product people use; `--lang ko` for a Korean README; `--name` when the folder's name is not the project's |
| `deps <folder>` | chooses the package versions for a project made with `--offline` |
| `check <folder>` | the structure rules; exit code 1 on an error. `--json` for a program; `--all` then runs every part's own checks |
| `plan <folder>` | for an untidy repository: what would move where, what looks like a leftover, what the person must decide. It moves nothing |
| `apply <plan.json>` | moves exactly the plan's `moves`, with `git mv` |
| `design-system add <source folder>` | web template: brings a design system's tokens, components, modules, fonts and pictures into the project |
| `design-system update` | web template: brings what changed in the source and what its mapping added since, only into files the project has not changed; `--replace` swaps chosen files of the project that are in the way; `--taken` records a file merged by hand; `--remove-gone` deletes the unchanged files the source no longer has |

## Starting a project, or a part of one

1. **Which language, before the first file.** Say what the part does, take its row of the table in `references/languages.md`, and tell the user in one line ("this part computes the daylight hours: Rust"). Never the language used last, and never one because it is quick: Python, and TypeScript outside the browser, need one of their reasons, by name. Write the choice into the part's entry in `structure.json` (`language`, and `why` where the table asks for it). A choice off the table is the user's, with a decision record. Every later part repeats this step.
2. **Which parts.** Code the product runs on a server, or as a program or a library, is a part of its own in its own folder, never a file in `scripts/` (`references/structure.md`, Three kinds of code and Several parts). `init` makes the first part at the root; a further part is laid out by hand in its folder and added to `structure.json`.
3. **Which template.** `web` for a web app (React is the default; TypeScript is strict). `page` for a page without a build that is opened from disk or sent as one packed HTML file: a deck, a document page. `web` holds the screen only: a server beside it is a part of its own, in the language of the table, laid out by hand as `references/structure.md` says (for Rust: "rust (not built)"). No template for any other code project: it gets the documents, `structure.json` and the checker, and follows its language's usual layout under the general rules. The `python`, `rust` and `csharp` templates are decided and not built: `references/structure.md` says what each will hold, to be followed by hand.
4. **Run `init`** on a new or empty folder, with `--prd` when the project is a product people use (a tool, an app, a service; ask the user when unsure). It never overwrites: in a folder that is not empty it only lists what it would add and what is in the way, and `--add` then adds the missing files. A file that is in the way stays as it is; merge by hand what it lacks (a script in `package.json`, a line in `.gitignore`) and say so.
5. **Versions are chosen at that moment, not frozen in this skill.** For the web template `init` asks npm for the newest version of each package, writes them exactly into `package.json` and writes the lockfile; nothing is installed. If the newest versions do not fit each other, npm says so and `init` reports it: `package.json` then has no packages, and the user decides which one to hold back. Updating later is the project's own, deliberate step.
6. `git init` when it is no repository yet, then the install command of the README (`npm install`), then the project's checks: `npm run check` runs types, tests, format and structure. With several parts the one command is `node scripts/check-structure.mjs --all`.
7. Fill what the documents say is not written yet: the first line of `AGENTS.md` and of the README. Branches, issues, `paseo.json` and `.worktreeinclude` are the `paseo-workflow` skill's setup, not this one's.
8. **A product people use is then built in stages** (`references/stages.md`): promise, behaviour, order, screens, features. Ask the user once which way it runs, AI self-review (the default) or a user gate per stage, and write the answer into the working notes. Ask at the same time whether a design system is set.

**The skill never invents a look.** The web template starts with neutral placeholder values in `src/tokens`, one bare button, and `docs/DESIGN.md` saying `Design system: not set`. While that line stands, build no screen beyond a skeleton, and choose no colour, typeface or spacing. The design system comes in through `design-system add`, or through `figma-to-html`'s `tokens` command; then replace the line with the design system's name, not its repository address.

## Checking

`check` before every pull request, and in CI. A project made by `init` has its own copy, `scripts/check-structure.mjs` (with `check-structure.<template>.json` beside it), so `npm run check:structure`, or `node scripts/check-structure.mjs` in a project without npm, works on any PC without this skill.

- A `language` error means a part's language is not written down, or is Python or C++ without what requires it. Do not write a reason to make the error go away: go through step 1 of Starting a project, and ask the user when no row fits. As a warning it means TypeScript outside the browser without its reason: the same step for a new part; a part from before 2026-12-26 is not rewritten, and its `why` says that it is older.
- A `scripts` error means the product imports a file from `scripts/`: that file is not a tool. Move it into the part's source or into a part of its own.
- The first lines say which parts it found and whether that was stated in `structure.json` or detected. When it detected wrongly, write `structure.json` (`references/structure.md`, Parts).
- A part with no build can still be web: `.html` with `.css` or `.js` files and no `package.json`. The first lines then say that it looks like a `web` part. Ask the user whether it is to follow the web template, or to stay without a build under the `page` template (a deck, a document page); state the answer in `structure.json` and run `plan` again, which then proposes the move into that template's tree.
- Fix an error by moving, renaming or deleting. An exception goes into `structure.json` under `allow` with its reason, and only when the user agrees: an exception is the user's decision.
- When this skill's checker is newer than the project's copy, replace the copy and the rules file beside it together, in a change of its own.

## Tidying an untidy repository

1. `plan <folder>` writes `structure-plan.md` and `structure-plan.json` into the project's `.scratch/` and prints the table. Nothing is moved.
2. **Show the user the three lists** and wait for a yes: what would move where, what looks like a leftover, what is theirs to decide. Every error of `check` is in one of them. A row of "Yours to decide" says what the choices are, and carries a proposed place when the tool has a guess it will not act on; ask the user about each. Take out of the JSON's `moves` every row the user does not want, and add a proposed row as `{ "from", "to" }` only with their yes.
3. `apply .scratch/structure-plan.json` on a clean, committed repository. It moves only the listed files with `git mv`, so each move can be undone, and stops without moving anything when the plan no longer fits.
4. **It never deletes.** Leftovers and duplicates stay a list for the person; delete one only when the user says so for that file or folder.
5. Fix what the moves broke: imports and links that named the old places (the plan's "Named in" column says where to look), then the project's checks, then `check` again. What remains is listed with the rule's own words.

## Design system (web template)

- `design-system add <source folder>` copies from a checkout of the design system's repository. The source's layout is never guessed: a mapping file, `design-system.map.json` at the source's root or `--map <file>`, says which of its files and folders go where, by kind:

  | Kind | Goes under | For |
  |---|---|---|
  | `tokens` | `src/tokens` | the values: colour, type, spacing |
  | `components` | `src/components` | React components, a folder each with its `<Name>.tsx` |
  | `lib` | `src/lib` | code without a screen of its own: a design system's layout and template modules. Mapped to the same path as in the source, their imports of `src/tokens` still hold |
  | `fonts` | `public/fonts` | the fonts with their licences |
  | `images` | `public/images` | pictures: a logo, a mark |
  | `public` | `public` | what the page loads as it is: a browser build and its CSS |

  Without a mapping the tool stops and shows the source's top folders; write the mapping with the user, and keep it in the design system's repository.
- It replaces the scaffold's untouched placeholders (and the empty `.gitkeep` of a folder it fills), leaves any other file of the project that is in the way, and writes `design-system.json`: the mapping, whether it is the project's own (`ownMap`), the source's commit, and where each file came from with its hash. It never writes the source's repository address (it holds an account name); `update` drops one an older version wrote. Where the source is on this PC is kept in git's local config (`code-manager.designSystem`), not in the repository.
- The brought files are the design system's: `check` does not hold them to the rules about a file's form (names, a component's own `.tsx`, where a test lies, JavaScript under `src`), only to where they lie, and `plan` never moves them. The places the mapping fills are written into `.prettierignore`, in a block of its own, so that `npm run format` does not change them and `update` does not take them for the project's own changes.
- `design-system update`, in a project that took everything, reads the source's `design-system.map.json` as it is now (the mapping recorded at `add` only when the source has none), lists the paths new to or dropped from it, and records it: a kind the source maps later, such as its React components, comes in on the next update. It brings a file only when the project has not changed it since it came. It lists what the project changed (left alone), what changed on both sides (bring by hand), what is new and what is gone from the source (kept). `--from <folder>` on a PC that does not know the source yet.
- **A project that chose its files keeps its choice.** After `add --map <file>`, `update` stays with the mapping recorded in `design-system.json`: nothing outside it comes in, and one line says so. To change the choice, write the `map` of `design-system.json` with the change into a file in `.scratch/` and run `update --map <file>`, first with `--dry-run`. Files left outside a narrower one stay until `--remove-gone`. With the source's own `design-system.map.json` as that file, the project takes everything and follows the source again.
  - A brought file may begin to import one the choice lacks. The project's typecheck finds it; add that file to the choice.
  - Older records do not say whether the project chose; `update` finds it out by comparing (ADR-047 of AccountSwitch). When it says it is not certain, ask the user whether the project is to take everything.
- **Swapping the project's own files for the source's.** A file of the project where the source brings a new one, such as a stand-in component made under the design system's naming rule, is listed "in the way" and stays. Show that list to the user; for the ones they choose, run again with `--replace '<path or glob>'` (on `add` or `update`, repeatable; a file, a folder, or `*`, `**`, `?`; quote it so the shell does not expand it), first with `--dry-run`:

  ```
  node code-manager.mjs design-system update --replace 'src/components/**' --dry-run
  node code-manager.mjs design-system update --replace 'src/components/**'
  ```

  Each replaced file is copied first into `.scratch/design-system-backup/<time>/` under its own path (the output names the folder), then written and recorded. The project's other files beside it, such as its own test, stay. `--replace` never touches a file already recorded: one the project changed stays listed as changed, to bring by hand.
- **Recording a file merged by hand.** A file changed in the project and in the source is listed on every `update`, also after its merge, until the merge is recorded. So: run `update`, merge the listed file by hand, then name it with `--taken <file>` (its path in the project, no glob; repeatable), first with `--dry-run`:

  ```
  node code-manager.mjs design-system update --taken src/components/button/Button.css --dry-run
  node code-manager.mjs design-system update --taken src/components/button/Button.css
  ```

  Only the file's hash in `design-system.json` becomes that of the source's version; the file stays as it is. It is then listed as changed in this project only, and as changed on both sides again when the source changes it again. For every other file the run is a plain `update`: it brings what is new and lists the rest.
  - A name this run does not find changed on both sides (misspelled, not recorded, changed on one side only, gone from the source) is told, keeps its record, and makes the exit code 1.
  - So does a file the source changed after the last `update` that wrote, or has not committed: its newer part was never listed. The output names the `git diff` to run in the source. Merge that part too, then run again. Never run again without looking, because that run would record it.
- **Removing what the source no longer has.** A recorded file the source's current mapping no longer produces (deleted in the source, or under a path dropped from the mapping) is listed "gone from the source, kept here" and stays. `update --remove-gone` deletes those the project has not changed since they came, each copied first into the same backup folder, and drops them from `design-system.json`; a changed one, or one already deleted here, stays listed. Look first with `--dry-run`:

  ```
  node code-manager.mjs design-system update --remove-gone --dry-run
  node code-manager.mjs design-system update --remove-gone
  ```

  A folder left empty by it goes too, but never a place of the mapping itself such as `src/components`.

## With the other skills

| Skill | How they meet |
|---|---|
| `paseo-workflow` | sets up branches, issues, `paseo.json` and `.worktreeinclude`; this skill sets up folders and documents. For a new project: `init` first, then its setup. Its setup writes into the working notes, which are `AGENTS.md` here |
| `figma-to-html` | its TypeScript output lands in this tree: `tokens --out src/tokens`, one component folder per Figma component under `src/components`, pages in `src/pages`, `figma-map.json` and `media/` in `public/` |
| `media-to-web` | originals stay out of the repository's served folder; its output is `public/media/` |
| `ui-review` | reviews the built screens; it reads `docs/DESIGN.md` and `src/tokens` as the project's design rules |

## Gotchas

- The checker looks at what git tracks or would track. A file git ignores is invisible to it, which is what makes `.scratch/` free; outside a git repository it looks at every file.
- A leftover is told by its name, so a real tool called `probe.mjs` is caught. Give it a name that says what it does.
- `plan` proposes places from folder and file names. It does not read the code: a file in `utils` goes to `src/lib` whatever it holds. Read the table before showing it.
- Moving a component changes its imports. `apply` does not rewrite code.
- A move puts a file in its place; it does not convert it. A flat `components/card.css` and `card.js` go to `src/components/card/` under their own names, and the check then still asks for `Card.tsx`. The plan says how many such folders there will be.
- A licence, a readme or a changelog is never moved alone and never renamed, and received data keeps its name (`references/structure.md`, Names).
- `--all` runs each part's `check` through the PC's own shell, in the part's folder. Keep such a command plain (a program and its arguments), so that it runs the same on Windows and in CI. It needs every part's toolchain installed.
- The checker tells that a reason for Python is written, not that it is a good one. Read `why` when reviewing: it names a library, a host or a study.
- A project in another language keeps a Node script as its checker. It needs Node 22 on the PC and in CI, nothing else.
- Measured 2026-12-10 on Windows: `init --template web` with the versions chosen took about 6 seconds and `npm install` about 2 with a warm npm cache; types, tests, build, format and structure passed on the result. `check` and `plan` were run on a web project made untidy on purpose, on a small Python project, on a mixed one, and on a made-up web page without a build (with and without the template stated). Measured 2026-12-14 on macOS: `init --template web`, then `design-system add` of the office's design system with a mapping that uses `lib`, `images` and `public`, brought 289 files; the project's types, tests, format, structure and build all passed. Not run yet: a real untidy repository.

## Never

- Overwrite or delete a file of the user's. `init` adds, `apply` moves what was approved, and deleting is always the person's word.
- Move anything before the user has seen the plan.
- Invent a look, or build screens while the design system is not set.
- Add an exception to `structure.json` to make an error go away.
- Choose Python, or any language, by habit: the table decides, and the record says why.
- Write into this skill's folder.
