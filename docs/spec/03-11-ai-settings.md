### 3.11 AI work settings (#30)

The rules, settings and skills for working with Claude Code, Codex CLI and Paseo, applied from the 설치 tab on Windows and macOS. They were the user's own settings repository (copied at its commit `c654bf9`, user 2026-11-26), and now live in this repository, so they are versioned, tested and shipped with the app and apply offline.

**Content**, in `setup-content/`, bundled into the engine at build time:

| File | Goes to | How |
|---|---|---|
| `claude/CLAUDE.md` | `~/.claude/CLAUDE.md`; also `~/.codex/AGENTS.md` when Codex CLI is installed | the whole file, keeping AccountSwitch's own blocks (below) |
| `claude/settings.json` | `~/.claude/settings.json` | key by key (below) |
| `claude/skills/<name>/…` | `~/.claude/skills/<name>/`; also `~/.agents/skills/<name>/` when Codex CLI is installed | folder by folder (below) |
| `paseo/config.json` | Paseo's daemon config | key by key, through Paseo's own CLI (below) |
| `paseo/plugins/accountswitch-archive-merged/…` | `accountswitch/accountswitch-archive-merged/` beside Paseo's `config.json` | the files, then registered as a plugin through Paseo's own CLI (below) |

The skills (#70; the eleven after the first three were published for anyone, user 2026-12-07; `calendar-in-project` added by #106; `figma-to-html` and `html-to-figma` added by #72; `code-manager` added by #125; `rhino-to-render` added by #136; `site-to-rhino` added by #135; `secret-store` added by #151; `app-icons` added by #188; `law-db` added by #159; `app-control` introduced by #244 and renamed by #307; `design-system` added by #237; `photo-to-rhino` and `photo-to-object` added by #274; `account-switch` added by #361; `control-tower` added by #457). What each skill does and how lives only in its own `SKILL.md`; this list names them:

- [`paseo-workflow`](../../setup-content/claude/skills/paseo-workflow/SKILL.md): runs a project the Paseo way, one coordinator tab in the main checkout and one worktree workspace per task.
- [`control-tower`](../../setup-content/claude/skills/control-tower/SKILL.md): looks after all projects and computers from one chat and answers with one board; its files stay in a private folder outside every repository.
- [`progress-report`](../../setup-content/claude/skills/progress-report/SKILL.md): reports the user's progress as tables only.
- [`ui-review`](../../setup-content/claude/skills/ui-review/SKILL.md): reviews a product's screens and reports at most 10 findings, each with a marked screenshot.
- [`figma-to-pdf`](../../setup-content/claude/skills/figma-to-pdf/SKILL.md): exports the frames of a Figma page as one full-quality PDF in page order.
- [`compress-pdf`](../../setup-content/claude/skills/compress-pdf/SKILL.md): makes a PDF lighter without blurring it when zoomed.
- [`print-check`](../../setup-content/claude/skills/print-check/SKILL.md): checks a Figma document and its PDF before printing and writes a review page.
- [`talk-to-figma`](../../setup-content/claude/skills/talk-to-figma/SKILL.md): turns a spoken review and its marked-up material into notes above Figma pages.
- [`prompt-in-figma`](../../setup-content/claude/skills/prompt-in-figma/SKILL.md): works from the notes people leave above Figma pages and answers each in place.
- [`dwg-to-figma`](../../setup-content/claude/skills/dwg-to-figma/SKILL.md): plots a CAD team's drawings into the drawing boxes of a Figma document.
- [`link-to-figma`](../../setup-content/claude/skills/link-to-figma/SKILL.md): relinks pictures and PDF drawings uploaded under fixed names into a Figma document.
- [`link-figma-and-html`](../../setup-content/claude/skills/link-figma-and-html/SKILL.md): keeps one document in step as Figma frames and an HTML page.
- [`media-to-web`](../../setup-content/claude/skills/media-to-web/SKILL.md): makes a web page's pictures and videos light so it loads fast.
- [`code-to-kakao`](../../setup-content/claude/skills/code-to-kakao/SKILL.md): turns what changed in a git repository into a short Korean KakaoTalk note.
- [`output-to-server`](../../setup-content/claude/skills/output-to-server/SKILL.md): uploads a project's changed result files to a shared file server with dated names and no overwrite.
- [`figma-to-html`](../../setup-content/claude/skills/figma-to-html/SKILL.md): builds HTML+CSS or TypeScript components from Figma frames after checking the Figma side, and checks the built page in a browser.
- [`html-to-figma`](../../setup-content/claude/skills/html-to-figma/SKILL.md): puts all screens of an app, or a folder of HTML pages, on the Figma canvas as the browser draws them, by area, and later only what changed; what people change there comes back as a list, and what the user picks goes into the code (#376); a build with a `figma-map.json` gets role-named layers, alt text and prototype links.
- [`code-manager`](../../setup-content/claude/skills/code-manager/SKILL.md): sets up and keeps the folder tree, documents and language choice of any code project, and checks its structure.
- [`rhino-to-render`](../../setup-content/claude/skills/rhino-to-render/SKILL.md): turns the named views of a Rhino model into photographic stills through Blender and one image-generator pass.
- [`rhino-to-dwg`](../../setup-content/claude/skills/rhino-to-dwg/SKILL.md): checks the whole set before writing the main DWG and its X files. The [sheet list](../../setup-content/claude/skills/rhino-to-dwg/references/sheet-list.md) includes detail callouts and material patterns from the CAD records. Each file carries the blocks it uses, each plan cell can have its own site coordinates, and the delivery notes identify the records by hash.
- [`rhino-to-sketchup`](../../setup-content/claude/skills/rhino-to-sketchup/SKILL.md): hands a Rhino model to a partner office as a SketchUp file with components, named groups, tags and saved scenes.
- [`site-to-rhino`](../../setup-content/claude/skills/site-to-rhino/SKILL.md): brings a Korean site from the national map data into Rhino 8 and Grasshopper.
- [`photo-to-rhino`](../../setup-content/claude/skills/photo-to-rhino/SKILL.md): turns the plain masses around a site into detailed fronts and street things read from photographs, in Rhino 8.
- [`photo-to-object`](../../setup-content/claude/skills/photo-to-object/SKILL.md): models furniture and equipment as Rhino 8 blocks from photographs or a drawing with known sizes.
- [`secret-store`](../../setup-content/claude/skills/secret-store/SKILL.md): reads a key or site login from AccountSwitch's 키 tab without printing it (8.4).
- [`account-switch`](../../setup-content/claude/skills/account-switch/SKILL.md): lists the accounts, switches them, sets auto switch and starts a sign-in from a terminal, only when the user asks (2.6, ADR-042).
- [`law-db`](../../setup-content/claude/skills/law-db/SKILL.md): keeps Korean laws and ordinances from the 법제처 Open API on the PC and looks up an article on a date.
- [`calendar-in-project`](../../setup-content/claude/skills/calendar-in-project/SKILL.md): puts events into Google Calendar and reads it through the Claude account's calendar connector.
- [`app-control`](../../setup-content/claude/skills/app-control/SKILL.md) (#307, #313): prefer the Windows sender and per-instance local pipe (3.3, ADR-038, [contract](../../contracts/control.json)). Submit one step with grouped undo. Successful replies above 64 KiB return a path. In the absence of a listener, use the existing RhinoCode, ZWCAD COM inspection or Blender socket commands. Never replay a submitted step after failure. The Blender socket requires an existing add-on and is unavailable after cleanup. Keep MCP for Design System. When encountered, remove rhino, cordyceps, blender and zwcad registrations from the project's .mcp.json and .codex/config.toml in that project's own commit. Skill updates do not register listeners or MCP.
- [`design-system`](../../setup-content/claude/skills/design-system/SKILL.md): sees and changes a web project's design system through the office's Design System program.
- [`knowthings`](../../setup-content/claude/skills/knowthings/SKILL.md) (#331): searches office documents with read-only tools and cites verified sources.
- [`project-manager`](../../setup-content/claude/skills/project-manager/SKILL.md) (#324): manages team tasks and turns submitted material into one saved proposal of comments, tasks and meeting notes, which the person approves on the service's own page; the AI cannot approve it (#380). [Connection](../../setup-content/claude/skills/project-manager/references/connect.md) is per project.
- [`app-icons`](../../setup-content/claude/skills/app-icons/SKILL.md): turns one logo SVG into a desktop program's whole icon set.

**How far the skills have been tried.** The Figma side of `print-check`, `link-to-figma`, `dwg-to-figma`, `link-figma-and-html`, `talk-to-figma` and `prompt-in-figma` has not run on a real Figma file from this repository's copies (**verify**, #70). `rhino-to-render` ran on an invented small model up to the enlargement and the grade; its image-generator step has not. `site-to-rhino` ran on invented map data in a windowless Rhino and in Blender (both skills' Blender checks passed again on 5.3.1, 2026-12-14, #26); its terrain and picture have not on a live Grasshopper canvas. `rhino-to-dwg` ran on a made-up office and house and on one real set with the office's template; ZWCAD has not opened its files (**verify**, #302). `photo-to-rhino` ran on a made-up street in a windowless Rhino and its colours in Blender; it has not on a real street. `photo-to-object` ran on made-up objects in a made-up room, in both programs; it has not on a real object. `law-db` ran against the real 법제처 with one act and its decree (fetch, article lookup, search, delegation, one 별표, the check for newer versions, 2026-12-14); ordinances, administrative rules and imported notices only against invented answers (**verify**, #159). `app-icons`' `.icns` was read back by macOS; its icons have not been seen on Windows (**verify**, #188). `calendar-in-project` has not run against a real calendar (**verify**, #106). `account-switch` ran against the app server with stand-in CLIs and invented accounts, its sign-in in real terminals on macOS and Windows 11; not yet with a real account or from a phone (**verify**, #361). `control-tower`'s board script ran on Node 22.0 and 26 with invented rows; the installed skill has not run in a chat (**verify**, #457). A skill's own SKILL.md holds the detail; change both when that changes.

**What a skill may hold.** Every file of a skill is UTF-8 text, because the loader reads text only; so a skill ships no binary, and a script that needs a package fetches it when it runs (`uv run --with` for Python, npm into a per-user cache for `app-icons`' renderer), and nothing is added to the setup manifest (3.3) for it. A skill keeps its project values out of its folder (in the project's `SKILLS.md`), since the folder is replaced as a whole (below). Where a skill's script needs a program (Node, `uv`, Rhino 8, Blender, Codex CLI), its `SKILL.md` says so; the item still depends on nothing.
The first 115 characters of each shipped skill's `description` state its purpose and include at least two Korean words from common trigger phrases, since Claude Code may truncate the rest.

- `paseo-workflow` carries `scripts/worktree-backup.mjs`, which a project's `paseo.json` calls by its installed path, `~/.claude/skills/paseo-workflow/scripts/worktree-backup.mjs`, before Paseo deletes a worktree (#75, ADR-014, ADR-025; what it copies and deletes is the skill's section 3). Its `references/several-computers.md` holds the rules for handing a task to another computer (#349, ADR-041).
- The skills' scripts are tested by this repository's `npm test` (`tests/worktree-backup.test.mjs`, `tests/code-manager.test.mjs`, `tests/app-icons.test.mjs`, `tests/control-tower.test.mjs`, `tests/law-db.test.mjs`, `tests/app-control.test.mjs`, `tests/secret-store*.test.mjs`, `tests/question-news*.test.mjs`, `tests/clone-hint.test.mjs`, `tests/account-command.test.mjs`; `tests/skill-copies.test.mjs` for what two skills hold a copy of), and `law-db`'s TypeScript is type-checked by `npm run typecheck`. `app-icons`' renderer is also a devDependency of the same version, so its test runs offline.
- Design System (ADR-033) and 알것 are installed separately from the wizard and connected per project through `app-control`.

**Calendar and the setup wizard.**

- `calendar-in-project` (#106, ADR-023) is text only: no script, no setup item and no credential. The 설치 tab gets no item, because there is nothing the wizard could register without a credential. The connector belongs to a Claude account, so after a switch in AccountSwitch a new session sees that account's connector, or none; a switch itself is unchanged and nothing of 2. is touched.
- The calendar skill keeps project details at the repository's root (`CALENDAR.md`), which only the skill reads; the shipped global rules hold one pointer to the skill.

**Browser** (user, 2026-12-14, #200, ADR-031; before it 2026-12-10, #90). The shipped global rules ([`setup-content/claude/CLAUDE.md`](../../setup-content/claude/CLAUDE.md), section Browser) make ego lite, through its `ego-browser` skill, the browser for AI work, with Paseo's browser as the fallback; the rules themselves, and the fallback's known limits, live there, and the reasons in ADR-031. ego lite is installed by the 설치 tab (3.3, `ego-lite`). Paseo's documentation now turns Paseo's tools on with `daemon.tools.enabled` and `daemon.tools.groups.browser`, while the content sets `daemon.browserTools.enabled` (measured with Paseo 0.17.4, where the tools are there); **verify** against a newer Paseo which key it reads (#90).

The content has no placeholder: the files are written as they are (user, 2026-12-10, #83, ADR-017). No branch prefix is asked for, saved or written by AccountSwitch. A prefix belongs to a project: the `paseo-workflow` skill asks for it once when a project is set up the Paseo way, offering the repository's name first, and writes it into that project's `CLAUDE.md` and `paseo.json`; a project that was never set up uses its repository's name. The content holds no personal, firm, client or project name, path or address (public repository).

**Item.** `ai-settings`, the one item of a new optional group `ai` ("AI 작업 설정", "Claude Code·Codex CLI·Paseo로 일하는 규칙과 스킬을 넣습니다."), on `win32` and `darwin`. It depends on nothing: each part that needs a program says so in its row and is skipped without it.

**Screen: one press, nothing to choose** (user, 2026-12-10, #114, ADR-024). These are settings for the whole PC, so there is one way to apply them and no step before the press. The row is an ordinary row of the checklist: while something is left to write it has the usual **설치** at its right, and one press starts the run. There is no panel, no 방식, no plan to confirm, no switch to keep a row and no second button. The one switch under it, for waiting questions (below), is no part of applying them.

**One way to apply** (user, 2026-12-10). The two modes, 채워 넣기 and 바꾸기, and switching single rows to 내 것 유지 are gone. What replaces them differs by kind of target, and nothing is asked:

- **Rule files and shipped skills: the shipped version always wins, with a backup.** Their source is this repository: a change belongs here and reaches PCs by a release. So a rule file, or a skill whose name is one of the shipped skills, that differs from the content is replaced, whoever changed it (the user, or any session), and whether or not AccountSwitch wrote it. What was found is backed up first, and the row says which targets were found changed, that they were backed up, where, and that they were replaced. A local edit never leaves a PC on old rules without anyone noticing.
- **A skill AccountSwitch does not ship is never touched.** Only the folders named like a shipped skill are planned. Any other folder under `~/.claude/skills/` or `~/.agents/skills/` (the user's own skill, another tool's) is not read, not listed, not backed up and not written.
- **The two settings files are filled in.** `settings.json` and Paseo's config get only the keys they lack; a value that is set is never overwritten. The exceptions are retired keys and obsolete per-model windows (`settings.json` below).

The plan has one row per target, made when the row is checked and again at the press, before anything is written:

| Action | Meaning |
|---|---|
| 추가 | not there; written |
| 같음 | already as the content says; nothing written |
| 채워 넣기 | there (`settings.json`, Paseo's config); the missing keys are added, retired values and obsolete per-model windows are removed, and every other value that is there stays |
| 새 버전 | a rule file or skill AccountSwitch wrote earlier, not changed since, and the content has changed; replaced, the old one backed up |
| 바꾸기 (백업하고 바꾸기) | a rule file or shipped-name skill that AccountSwitch did not write, or that was changed since it did; replaced by the shipped version, what was found backed up |
| 건너뜀 | the program that part needs is missing, or its file cannot be read |

**What the row says** (plain Korean, from the engine; `planSummary` and `resultSummary` in `src/core/setup/ai-settings-text.ts`):

- **Before the press**, as the check's `message`: what a press would do, counted by action, then the targets found changed, by name, since that is the one thing a user may want to know first. "새로 넣기 12개 · 새 버전 2개. 고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 paseo-workflow)는 백업한 뒤 새 버전으로 바꿉니다." Only the targets found changed are named, up to three names and then "외 N개" (user, 2026-12-14, #217). That replaced files are first copied to `~/.claude/backups/` is the line's tooltip, the result's `detail`. It is a line to read, not a step: nothing waits for it.
- **Its parts**, at most six lines instead of one per skill: 전체 규칙, Codex CLI 규칙, Claude 설정, 스킬, Codex CLI 스킬, Paseo 설정, each 됨 or 아직 안 됨 (a check or an empty ring, DESIGN 5.9), a part of several rows with its count ("스킬 17개 중 2개 남음"). A part whose program is missing is left out. The Paseo plugin counts under Paseo 설정.
- **What the Paseo plugin does**, as one more sentence of the first and the third line while that row is to be added or was just added, because it archives workspaces by itself: "Paseo 플러그인은 병합이 끝난 작업 탭을 백업한 뒤 자동으로 정리합니다." It goes on with "Paseo의 플러그인 기능도 켭니다." when that switch is unset and the run turns it on, or with "Paseo의 플러그인 기능이 꺼져 있어서, 직접 켤 때까지는 정리하지 않습니다." when it is off.
- **After the run**, as the item's `done` line, which stays on the row until the next run (3.2): what was put in by the same words, with the names of the new versions, which targets were found changed and were backed up and replaced ("고쳐져 있거나 따로 있던 2개(전체 규칙, 스킬 paseo-workflow)는 백업한 뒤 새 버전으로 바꿨습니다."), and where the backup is ("백업은 ~/.claude/backups/accountswitch-ai-settings-20261210-153000 에 있습니다."). The log holds one line per target.
- **Installed**, with nothing left: a plain installed row with no line. It still never folds (3.2).

What was written is kept in the data folder, `ai-settings.json`: `{ "version": 1, "written": { "<target>": "<sha256>" } }`. What a press applies is no choice to remember. The other keys belong to the hooks below, and every write of the file keeps them: `newsMade` to waiting questions, `lowUsageNotice`, only ever `false`, to the notice about a short account, and `cloneHint`, only ever `true`, to the line after a clone. Pressing 설치 starts an ordinary run of `ai-settings` (3.4), so it is logged, one run at a time, and needs a press like every install. 전체 설치 and auto mode's 다음 run the item too, as the last of their run (3.2, ADR-032); it is planned, backed up and reported the same way there.

**A PC that saved choices before #114** has `"mode"` and `"keep"` in that file. Neither is read, whatever its value: a row once kept by hand is planned like any other row (so it shows as left to do, and the row names it before the press), and both are gone the next time the file is written. Covered by tests of the parser, of a run and of the check (`tests/ai-settings.test.mjs`, `tests/server.test.mjs`).

**A PC that applied the settings before #83** has a `branchPrefix` in that file, and that prefix written into its rule files and its copy of the `paseo-workflow` skill. The saved `branchPrefix` is ignored when the file is read and is gone the next time the file is written. The files need no special case: what AccountSwitch wrote and the user has not changed is 새 버전 (below), so applying again replaces the old text with the content's; a copy that was changed is backed up and replaced like any other.

**`CLAUDE.md` and `AGENTS.md` are AccountSwitch's whole** (user, 2026-11-26): one global rule file without duplicate rules, with the old one kept in the backup. Merging by section could not do that: the user's `## 언어` and the content's `## Language` are the same rule under two names.
- The file written is the content, then AccountSwitch's own marked blocks from the file it replaces, in their order, so replacing the file never undoes another item. None is written today. The retired Rhino note of 3.8 (between `<!-- accountswitch:start -->` and `<!-- accountswitch:end -->`, the marker without a name) is not carried over: a file that still holds it differs from what would be written, so the next run is 새 버전 and removes it (#288).
- A file AccountSwitch did not write is 바꾸기: it is replaced, and the old one is in the backup.
- A file AccountSwitch wrote is compared through its SHA-256, which is recorded in `written`. The hash is taken without AccountSwitch's marked blocks, so a block added or removed by another item (the old Rhino note) is no change by the user.
  - Same hash: the user has not changed the file. It is 같음 when it equals the content and 새 버전 otherwise.
  - Different hash: it was changed since. It is 바꾸기, like a skill: backed up and replaced, and named on the row.
- The same UTF-8 round-trip rule as 3.8 holds. A file that would not survive it is left alone, and its row says so.

**`settings.json`.** Read as JSON; a file that does not parse, or is not clean UTF-8 by the rule above, is 건너뜀, never overwritten. Objects merge key by key, and anything else (strings, numbers, booleans, arrays) is one value.
- Each key the file lacks is added.
- The hooks of the notice about a short account and of the line after a clone are added beside the user's own hooks (below).
- A key that is there keeps its value, whatever the content says.
- Keys the content does not name stay, so the user's permissions, hooks and plugins remain.
- **Retired keys** (#288, user 2026-12-15): a key an earlier content shipped and this one dropped is removed when it still holds exactly the value that was shipped, and the row lists it as removed ("advisorModel 빼기"). A value the user set otherwise stays. The list, with each shipped value, is `RETIRED_SETTINGS` in `src/core/setup/ai-settings.ts`: `advisorModel: "opus"` (the advisor, a second model reviewing the work, is off when the key is unset) and `skipWorkflowUsageWarning: true` (the warning before a workflow's token use comes back).
- The content sets `autoCompactWindow` to 300000 (#288): Claude Code compacts a conversation once it reaches 300,000 tokens, since rereading a long conversation on every turn was most of the measured use (Claude Code settings: a token count of at least 100000).
- After merging, only when the top-level `autoCompactWindow` is 300000, remove each `modelSettings.<model>.autoCompactWindow` equal to the number 1000000 (#330). Drop a model only if this leaves it empty. Keep all other keys and values, including `"auto"`. These removals alone make the row pending and use the usual backup. A second run has nothing to change.
- The content sets `syncClaudeAiPlugins` to false (#288, user 2026-12-15): Claude Code no longer loads the plugins enabled on the claude.ai account, which added unrelated plugins to every session. The skills synced from claude.ai (`syncClaudeAiSkills`) are left as they are. Like any key, a value the user already set stays.

The write keeps the file's indentation (two spaces when unknown), its line ends and a byte order mark, and replaces it in one step.

**Skills.** A skill folder written by AccountSwitch carries `.accountswitch-managed.json`: `{ "version": 1, "files": { "<relative path>": "<sha256 of what was written>" } }`. A folder:
- missing: 추가.
- with that file, and every listed file still hashing to its value: written by us and not changed since. 같음 when it equals the content and holds no old file of ours (below), otherwise 새 버전.
- otherwise (a folder of a shipped skill's name that AccountSwitch did not write, or one changed since): 바꾸기, the whole folder backed up first.

A folder whose name is not a shipped skill's is never a row (above).

Writing replaces the folder's files with the content's, removes our old files, and rewrites the manifest.

**Renamed skills (#307).** A valid former installation makes even the first installation under the new name 새 버전. Back up both folders. After installing the replacement, apply the same manifest and hash rule below to the former skill folder in each destination. Remove the old manifest and empty directories when clean. Preserve user files and changed files.

**Old files of ours (#261).** A file the content no longer has (deleted or renamed here) is removed when AccountSwitch wrote it and nobody changed it since. It counts as ours only when its path and its current SHA-256 are both known:
- from the folder's manifest, which names what the version before wrote; or
- from `retiredFiles` in `setup-manifest/check.jsonc`, the files that left the skills up to 0.3.30, with every hash they ever had. Those versions left the file and rewrote the manifest without it, so the manifest no longer tells. The list is closed: later versions remove such a file while the manifest still names it.

It is removed after the folder's backup, from `~/.claude/skills` and `~/.agents/skills` alike, and its hash is read again just before. A folder this leaves empty goes too, never the skill's own folder. Every other file stays: one the user made, and an old one of ours that was changed. Paths are compared without case, so a rename that only changes case never removes the new file. A folder that only has such a file left to remove is 새 버전, in the row's usual words; the log names each removed file. For a withdrawn skill (#346, ADR-040), both the app and developer command use the former-folder cleanup without a replacement. Check both destinations even if Codex CLI is no longer installed. Offer 새 버전 while a valid installation manifest remains, even if the user edited every file. Retire the manifest after cleanup even when changed or user files remain, so they alone never prompt again.

**Paseo.** Only when the desktop app's bundled CLI is there; otherwise 건너뜀.
- On Windows it is `…\Paseo\resources\bin\paseo.cmd` under `%ProgramFiles%` or `%LOCALAPPDATA%\Programs`. It is run as what that file runs: `Paseo.exe` with `ELECTRON_RUN_AS_NODE=1` and the CLI script. A `.cmd` cannot take a JSON argument safely (measured: the quotes break).
- On macOS it is `/Applications/Paseo.app/Contents/Resources/bin/paseo`, or the same under `~/Applications`.

`paseo daemon config get --json` reads what is configured, from its `value`. Then, for each leaf of `paseo/config.json` (an array counts as one leaf):
- a path that is not set gets `paseo daemon config set <path> <JSON value>`;
- a path that is set keeps its value.

A map with names for keys, `agents.providers`, is different (measured: "Unknown configuration path … Replace its containing object with JSON for dynamic keys"). Its current value is merged with the content's, as `settings.json` is, and it is set whole, so the user's other providers stay.

Then `paseo reload`. Paseo's own command is used because Paseo rewrites its file while it runs. The phone relay is on in the content (`daemon.relay.enabled: true`, user 2026-12-10, #131; it replaces the off of 2026-11-26). It follows the same rule as every leaf: only an unset relay is turned on. A PC where it is already set to off, by the user or by an earlier AccountSwitch version that put the old off there, stays off; AccountSwitch never flips a set value. The user turns it on in Paseo itself, with Paseo's own setting or `paseo daemon config set daemon.relay.enabled true`. `pluginsEnabled: true` is Paseo's 설정 → Plugins → Enable plugins (#44). Without it Paseo's built-in `worktree-include` plugin does not run, and that plugin is what copies the gitignored files a project lists in `.worktreeinclude` into a new worktree (measured with Paseo 0.17.4, 2026-11-26: on, a new worktree got the listed `.env`). It follows the same rule: unset is turned on, and a `false` the user chose stays. "종료 후에도 데몬 계속 실행" is a desktop-app setting, not part of this config: the `paseo-settings` item of 3.3.

**Idle agents are left to Paseo** (#418, ADR-051). Paseo ends the process of an agent that has rested for an hour and waits for nothing, and keeps its tab and conversation; the next message starts it again. That is `agents.idleRuntimeCleanup`, on by default, so the content does not name it, and a `false` the user chose stays. AccountSwitch does not archive an agent for being idle.

**Paseo plugin: archives merged task workspaces** (#375, ADR-046). `paseo/plugins/accountswitch-archive-merged/` runs in Paseo's daemon and archives a task's workspace after its pull request was merged, so the coordinator does not have to. Paseo's own switch for this, `daemon.autoArchiveAfterMerge`, is not in the content and is never set.

It asks Paseo for an ordinary archive, never a forced one, only when all of this holds:
- the workspace is a worktree Paseo made, and Paseo has not taken it from a fork's pull request;
- the plugin saw the pull request open and then merged, so a workspace that was already merged when the plugin started, or that was taken back out of the archive, stays;
- the `paseo.json` in that worktree has a `worktree.teardown` that runs `worktree-backup`;
- no agent there is running, waiting or failed, nothing is uncommitted, and the worktree's last commit is the last commit of the pull request.

Anything it cannot read counts as no. It looks again at every change Paseo reports for the workspace, so one that was refused goes once the reason is gone. Hidden (background) workspaces are followed too (#432); for that the plugin subscribes to one agent of each (ADR-046 says why). When the folder stays behind because the backup failed, it sends a Paseo notification that names the folder. When it is off, missing or has crashed, nothing is archived.

Its row, `paseo-plugin`, is planned from `plugins.accountswitch-archive-merged` in the config already read:
- not registered: 추가. The files are written and `paseo plugin install <folder>` registers it. When that fails, usually because Paseo is closed, the entry is added to the config's `plugins` map as the user's other plugins are kept, and Paseo starts it the next time it opens. A Paseo older than the plugin's `requirements` refuses to start it and nothing is archived.
- registered from our folder with other files: 새 버전. The old files are backed up, the new ones written, then `paseo plugin reload`.
- registered from another folder: 건너뜀.
- switched off by the user in Paseo: its files are still kept up to date, and it is never switched on again. That is how a user keeps it off; one removed in Paseo's settings is offered again, like a skill that was deleted.

It is never marked as required (`paseo plugin require`): Paseo does not start without a required plugin. `pluginsEnabled` follows the rule above, so a `false` the user chose stays, and the row's line says what that means.

**Routes.** Applying has none of its own (#114). The row's lines come with the check (`POST /api/v1/setup/check`, the item's `message` and `parts`), and the press is `POST /api/v1/setup/run { items: ['ai-settings'], mode }`, `mode` being the screen's own, so applying the settings does not change how the 설치 tab opens next time. `GET` and `PUT /api/v1/setup/ai-settings`, which served the panel its plan and saved its choices, are gone and answer 404 like any unknown path. The plan with what it would write never leaves the engine.

**Waiting questions, a switch that is off** (#374, ADR-045). When Claude Code asks the user a choice question (`AskUserQuestion`), project-manager shows that a question waits in that repository, and the entry closes once the question is answered or dismissed. Claude Code's hooks run a script of the `project-manager` skill, so no agent thinks of it and no tokens are used.

- **The switch** is a checkbox under the AI 작업 설정 row, "질문이 기다리면 project-manager에 알리기", on Windows and macOS. Only the user's press turns it on, and it starts no install. Beside it a "?" says what is sent and that the 키 tab needs a key from project-manager under the name `PROJECT_MANAGER_NEWS` (8.); without the key nothing is sent.
- **On** adds one handler to each of these events in `~/.claude/settings.json`, all running `node` with the installed `project-manager/scripts/news.mjs` as the one argument and no shell:

  | Event | Matcher | Runs | Says |
  |---|---|---|---|
  | `PreToolUse` | `AskUserQuestion` | in the background (`async`) | a question waits, and one of the same session that was still open does not any more |
  | `PostToolUse` | `AskUserQuestion` | in the background | it was answered |
  | `Stop` | | in the background | the turn went on without an answer: a host such as Paseo refuses a dismissed question, and nothing else fires |
  | `Interrupt` | | Claude Code waits for it | dismissed with Esc. The event has no `async` |
  | `SessionEnd` | | Claude Code waits for it | the session closed over its question |

- **Off** removes exactly the handlers whose argument is that script's path, and the lists and the `hooks` object that turning on had to make (`newsMade` in `ai-settings.json`), once they are empty. Every other value of the file, the user's own hooks on the same events included, keeps its place.
- **The state shown is the file's**: on when a handler of ours is in it. So a file changed by hand, or by another program, is never shown wrong.
- **It cannot be turned on**, and says why, while the skill's script is not installed (AI 작업 설정 comes first), while Claude Code is older than 2.1.335 (an older one does not know `Interrupt` and opens a dialog at its start about a name it does not know), and during a run. A `settings.json` that is not JSON or not clean UTF-8, or whose `hooks` have another form, is left alone.
- **Writing** is as above: a backup first (`accountswitch-question-news-…`), the form of the file as in `settings.json` above, one step. A running Claude Code may write the file at the same moment, so it is read again just before the write; when it changed, the change is worked out again, three times at most.
- **Routes**: `GET /api/v1/setup/question-news` answers `{ on }`, and `PUT` with `{ on }` sets it and answers the same, or a code: `HOOKS_NOT_INSTALLED`, `QUESTION_NEWS_CLAUDE_OLD`, `HOOKS_SETTINGS_UNREADABLE`, `HOOKS_SETTINGS_BUSY`, `SETUP_RUN_ACTIVE`. The code is `src/core/setup/hook-switch.ts` and `own-hooks.ts`.

**What the script sends.** It always ends with 0 and prints nothing. The hook notes the open question of its session, hands the rest to a process of its own and ends, so a session never waits for the network. It ends itself after 4 seconds, whatever it waits for: Claude Code gives the two events it waits for 5. That process ends itself after 60 seconds, with everything it started, and:

- finds the repository from `git remote get-url origin` in the session's folder, as `owner/name` without case, from the https and ssh forms; a user name in the address is dropped. Worktrees give the same. No such address: nothing leaves the PC.
- reads `PROJECT_MANAGER_NEWS` through the `secret-store` skill: `https://<host>/#news_<43 characters>`. The part after `#` goes to that host as `Authorization: Bearer`, and nowhere else. The address is taken from nowhere but there.
- asks `GET /api/news_projects` which repositories the receiver knows (`{ "projects": [{ "repository", "project" }] }`), and keeps the answer an hour. A repository not in it: nothing more is sent.
- posts to `/api/send_news`: `version` 1, `kind` (`asked` or `settled`), `id` (`question:<session>:<tool call id>`), `project` from the list, `session` (a hash, never Claude's own id), `sentAt`, and with `asked` the `questions`, each only its `header`: Claude's title of a word or two, without mail addresses, 40 characters at most. The question's text, its choices and the answer are never sent.
- waits 5 seconds for each answer, tries nothing twice, follows no redirect and drops anything but a 2xx. After a 401 or 403 it sends nothing until the key in the 키 tab changes.

The open questions, the list and a refused key's hash are in `question-news/` of the data folder. A note older than a day is deleted.

**An account that runs short, said in the chat** (#388, user 2026-12-26, ADR-048). When the Claude account in use on a computer is at 90 % or more of its 5-hour or 7-day limit, the AI ends its next answer in a chat on that computer with one line: the computer, the account, how much of which limit is used, when it refills, which other Claude accounts have room, and the question which one to switch to. The user names one, and the AI switches with the `account-switch` skill (2.6). Nothing is ever switched by the notice. The line, with invented names:

> 계정 알림: OFFICE-PC에서 쓰는 Claude 계정(회사 계정)은 7일 한도의 91%를 썼고 내일 오후 6:00에 다시 채워집니다. 여유가 있는 계정: 개인 계정(20% 사용). 어느 계정으로 바꿀까요?

With numbers older than ten minutes it says so: "…은 30분 전 기준으로 7일 한도의 91%를 썼고 …", "개인 계정(3시간 전 20% 사용)".

- **How.** The app keeps `low-usage/account.json` in the data folder while that account runs short and the notice is on, and takes it away otherwise (`src/core/accounts/low-usage.ts`). A `UserPromptSubmit` hook in `~/.claude/settings.json` runs `node` with the skill's `scripts/low-usage.mjs`, without a shell. It leaves an empty file `low-usage/prompt` as the sign that somebody prompted (and makes the folder when it is the first to need it, so a computer without the hook has none), reads `account.json` and asks nobody; what it prints is context for the AI. The file holds the names of accounts, percentages, times and the app's process number: no token and no mail address of a sign-in. A mail address inside a name the user gave is masked before it is said, as in 2.6.
- **Which numbers.** Those the app read last, for whatever reason. With the window closed and auto switch off a prompt is the reason: the app sees the sign within a minute and reads the account in use as 2.3 allows, only while our hook is in `settings.json`, and the notice comes with the next prompt. Numbers of the account in use older than an hour, or of a limit that has refilled, say nothing. Nor does the file of an app that has ended.
- **Another account has room** when it is signed in, its sign-in has not ended and it is under 80 % by its last numbers, however old: a prompt never has it read anew, and the switch does (2.6). A limit that has refilled since does not count; when nothing else is left of the numbers, the line says "한도가 다시 채워짐" in place of a percentage. An account whose use the app has not read since it started is named apart, "사용량을 모르는 계정: 예비.", signed in or not. With neither kind, the line says that no other account is known to have room and asks nothing.
- **Once per account, limit and refill on that computer**, not once per chat. A note beside the file says which chat was given the line. Two prompts at the same moment: one makes the note, the other says nothing. Refill times up to an hour apart are the same refill, because the service gives them slightly different each time.
- **Not lost.** It counts as told once the line stands in an answer of that chat, which the hook looks up in the chat's transcript. Until then the same chat is given it again at its next prompt, and another chat when the first has been quiet for 15 minutes, or for one minute when it keeps no transcript; three times at most. So a turn cut short, or a program that wanted plain JSON, does not use it up.
- **A chat another agent started** is told the same, with one more sentence that asks that agent to pass the line on to the user word for word. A subagent inside a chat gets nothing; the chat itself does.
- **Auto switch on** (2.2): silent while auto switch sees to it. The notice comes only when the account is at its threshold too and no account has room by its rule, or when its last try to switch failed.
- **It never holds up or breaks a chat.** Anything missing or unexpected: no output and exit code 0. It ends itself after two seconds, and Claude Code after five.
- **Comes with AI 작업 설정, and stays off once turned off.** A press adds the hook when Node is there, unless it is there already or the user turned it off. A second checkbox under the row, above that for waiting questions, "쓰는 계정이 부족해지면 채팅에서 알리기", takes it out and puts it back. Off is kept as `lowUsageNotice: false`, so no later press adds it. A hook taken out of the file by hand is added again, like every missing key. State shown, writing, backups (`accountswitch-low-usage-notice-…`) and what off removes are as for waiting questions.
- **Routes**: `GET` and `PUT /api/v1/setup/low-usage-notice`, as for waiting questions, with `HOOKS_NODE_MISSING` when there is no Node to run it.
- Claude Code and Claude accounts only: why Codex CLI is left out is in ADR-048.

**A line after a clone in a workspace without a project** (#414, user 2026-12-26, ADR-050). The rules say that work on a repository runs in that repository's own Paseo project. An agent that clones into a workspace without a project is told so in one line. Nothing is refused: the clone has run by then, and one made only to look is fine.

- **How.** Two `PostToolUse` handlers in `~/.claude/settings.json`, for `Bash` with `if` `Bash(* clone *)` and for `PowerShell` with `PowerShell(* clone *)`, run `node` with the `paseo-workflow` skill's `scripts/clone-hint.mjs`, without a shell and in the background (`async`), so no command waits for them. Claude Code gives the agent the line with the result of a later command, or with the next prompt.
- **When it speaks.** The session's folder is inside `workspaces/<name>` of `PASEO_HOME` (else `~/.paseo`), and a `.git` was made while the command ran, in that workspace's folder, in the session's folder, or in a folder directly inside one of the two. Of the command it only looks whether it says `clone`, never where to. So a clone made from there to another place, one that failed, and every clone anywhere else say nothing.
- **It never decides.** The answer holds only `additionalContext`, which neither approves nor blocks. Anything missing or unexpected: no output and exit code 0. Without Node the hook is not added.
- **Comes with AI 작업 설정, once.** A press adds it when Node is there and notes `cloneHint: true` in `ai-settings.json`. After that the file is the user's: a hook taken out of it stays out. There is no switch.
- Claude Code only, as the notice above.

**Bundling.** `setup-content/` is read from disk when the engine runs from source, and from the engine's SEA assets (`setup-content/<path>`, next to `ui/<path>`, `scripts/build-exe.mjs`) when packaged. Its files are listed at build time, so adding a skill needs no code change.

**Backup.** Before a file is first written in a run, it is copied to `~/.claude/backups/accountswitch-ai-settings-<YYYYMMDD-HHMMSS>/`, under `claude/…`, `codex/…`, `agents/…` or `paseo/…`. A skill folder is copied whole before it is replaced. A failed backup writes nothing for that target, and the run reports it.

**Old backups (#410).** Every backup folder of the app in `~/.claude/backups/` is named `accountswitch-<kind>-<YYYYMMDD-HHMMSS>`; the kinds are `ai-settings` (a press and `npm run dev:ai-sync`), `question-news`, `low-usage-notice` and `mcp` (3.7). When a run, or a press of a switch, has succeeded and its own backup is there, the older ones of the same kind go, except the very first, which holds the user's own files from before the app touched them, and the newest three, the new one among them. Only a folder directly in that place whose whole name has that form is removed: a link is neither followed nor removed, and everything else there stays. A run that failed or backed up nothing removes nothing. A folder that cannot be removed does not fail the run; the next one tries again.

**Check.** `installed` when no row is left to write: each is 같음 or 건너뜀. Otherwise `missing`. Either way it carries the line and the parts of "What the row says". Read only, like every check.

**macOS.** `ai-settings` applies there as on Windows. The programs of the 설치 tab on macOS are in 3.12.

**Developer command (#180).** `npm run dev:ai-sync` (`scripts/dev-ai-sync.mjs`) applies this checkout's `setup-content/claude/` to the PC it runs on without a release. It builds the Rust engine, which takes that folder in, and starts it with `--dev-ai-sync` (`src/engine/src/setup/install/developer_sync.rs`): the plan and the writer are those of the press, so the app then shows those rows as 같음. It prints every row with its action and writes only the rule-file and skill rows (`rules:*`, `skill:*`, `agents-skill:*`) that are 새로 넣기 or 새 버전. A 바꾸기 row is listed and left alone unless `--replace` is given, and then it is backed up first, exactly as the press does. `settings`, `paseo` and `paseo-plugin` are listed as out of scope and never written; Paseo's CLI is not run. `--dry-run` prints only. It starts no server, the installed app may stay open, and it takes no lock: it reads and writes `ai-settings.json` in that app's data folder, reading it again just before its one atomic write, and leaves the setup log alone. Only a build for developers has the option, not a release. The build has a folder of its own (`.build/ai-sync-target`): the first takes well under a minute, and later runs about a second when nothing changed. It runs no install and touches no credential. 3.2's "installs only after a press" is about the app; this is a tool a developer, or the coordinator after a merge, runs by hand.
