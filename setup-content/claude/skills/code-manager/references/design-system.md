# Bringing a design system into a web project

The `design-system add` and `design-system update` commands of `scripts/code-manager.mjs`, for a project made from the web template. Try every `--replace`, `--taken`, `--remove-gone` and `update --map` with `--dry-run` first.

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
