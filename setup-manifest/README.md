# The facts of the setup

What the 설치 tab shows, looks for and installs (SPEC 3.3, ADR-063). The engines read these files, and nothing else states what they say. The Rust engine takes them in when it is built (`src/engine/build.rs`), the Node engine when it starts (`src/core/setup-manifest.ts`).

| File             | What it says                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pins.jsonc`     | the pinned versions, and the hashes of their installers                                                                                                   |
| `catalog.jsonc`  | the groups and items of the 설치 tab: texts, checks, steps, updates, and `mac` for what a Mac has otherwise                                               |
| `check.jsonc`    | what the checks look for beside that, how publishers name their installers, the hosts that downloads may come from, and what earlier versions left behind |
| `install.jsonc`  | what installs and updates need beside their steps                                                                                                         |
| `switches.jsonc` | the hooks that the app puts into Claude Code's settings                                                                                                   |
| `values.jsonc`   | what more than one place of these files needs, under a name                                                                                               |
| `scripts/`       | the scripts that the engines hand to PowerShell and Python                                                                                                |

Which kinds of checks and steps there are, and what each field of them means, is in `src/ui/setup/setup-types.ts`.

## How they are written

- **JSON with comments.** A comment is a whole line that starts with `//`; behind a value there is none.
- **A name in braces is filled in**: `{pins.python}`, `{git.user}` and `{scripts/snapshot.ps1}`. A text that is nothing but a name becomes the value, whatever that is; in a list, the entries of a value that is a list take its place. A name that is not there fails the build, so a text has no other use for braces.
- **`%NAME%` and `<file>` stay**: a variable of the user's computer, and the file that a step downloaded. The engine fills them in when it runs.
- **A `.ps1` file becomes one line**: the lines are put together without their indentation, and those that start with `#` are left out. So every statement ends with `;`, and a line breaks only where no space is needed.

After a change: SPEC 3.3 says the same, `npm run format`, and `npm run test:changed`.
