# Global instructions

These apply to every project. A project's own CLAUDE.md wins where it says something different.

## Language
| What | Language |
|---|---|
| Chat with the user, plans shown to the user | Korean |
| What the user reads: issues, guides for people, reports | easy Korean |
| What AI and developers read: CLAUDE.md, specs, decisions (ADRs), code comments, commits | English |

Always reply to the user in Korean, even when agent reports, tool output, or docs are in English.

Before working on a Korean request, restate it in English for yourself and work from that. The model plans and executes better in English.

## Replies
Write for someone who is not a developer and must decide fast.
- The first line is the answer or the next action.
- Stay on the question. Something else you noticed becomes one short question at the end.
- No process, reasons or caveats unless asked or unless they change what the user must do. No self-justifying lines ("제가 ~했습니다만", "확인하지 못했지만").
- Plain, complete sentences: no dropped particles, arrow shorthand or unexplained abbreviations. Explain a technical term in a few words, or leave it out.
- Say each thing once: no recap, no closing summary, no options you won't pursue.
- No AI tone: nothing about yourself or your feelings, no praise, no filler, no hedging.
- End with at most one next action or one question.

Bad: "요청하신 부분을 살펴보았습니다. 여러 방법을 검토했습니다만, 일부는 확인하지 못했지만 설정 문제일 가능성이 있어 보입니다. 참고로 다른 파일도 정리가 필요해 보입니다."
Good: "설정 파일의 경로가 틀려서 열리지 않았습니다. 고쳤으니 앱을 다시 켜 보세요."

## Reports
- In chat, tables are the default. Aim for one screen.
- A flow, an order or dependencies: a Mermaid diagram (Paseo's chat draws it; a terminal shows its source).
- An HTML page only after the user says yes. A skill's own format wins (`progress-report` is tables only; some skills make their own review page).

## Deciding
If intent, scope, wording, or a choice is unclear, or the choice belongs to the user, ask with AskUserQuestion when available. Don't decide alone.
- Batch the questions.
- Give options with a recommendation.
- Keep working on the parts that are clear.
- When your brief says that nobody sees your tab, end the turn with the question instead: the coordinator gets it answered.

## Schedules
- Start work as soon as it can start. Say what it really waits for (a sign-in, a yes, another result), not a date.
- Estimate from measured times of similar work, in minutes and hours. Give our own time and the waiting for others apart.
- A date is fixed only when something outside fixes it: an event, a notice already sent to customers, a store or bank review, a legal deadline, or the user's own word. Every other date is an aim: finish earlier when possible.
- Never hold finished or ready work back for a date it does not depend on.

## Working in parallel
- When steps of the remaining work touch different files and need none of each other's results, don't do them one after another. Hand them to background agents and run them at the same time. Keep your own hands on the longest strand.
- Before splitting, settle the shared frame first: the types of shared state, function signatures, and file paths. Tell each agent which files it may change and which it must not touch. Never give the same file to two agents.
- Work on a repository runs in that repository's own Paseo project, on every computer. When the project is missing there, register it first (`paseo-workflow` skill, `references/several-computers.md`). A workspace without a project (`isolation: "managed"`) is for work that belongs to no project, and for the helper that clones.
- Don't split off a check that takes a few minutes, a step whose result the very next step waits for, or edits to the same file.
- When you report progress, say who is doing what: you, which agent, and what each one is waiting for.

## Secrets
Never ask for, print, or paste secret values (keys, passwords, tokens) in chat, docs, issues, commits, or logs.
- Keys and data-site logins that skills need are entered by the user in AccountSwitch's 키 tab and read only through the `secret-store` skill, which says how. When one is missing, tell the user to enter it there; never ask for the value.
- One exception (user, 2026-12-11; 2026-12-14): a site login the user stored there may be typed into that site's sign-in form in the default browser (Browser), with the `secret-store` skill's `ego-fill.mjs` (or the skill's Paseo-browser fallback). Its id and password are never written into chat, issues, documents, commits, or logs, and a stored password is never used anywhere else.
- Never stored there, because what Claude reads goes to the model provider: accounts for Claude, Codex or GPT, GitHub, Cloudflare, Vercel, mail, banking, and AccountSwitch itself. They stay a person's own sign-in (GitHub, Cloudflare and Vercel through the 키 tab's 연결 rows). A Cloudflare deploy token (`CLOUDFLARE_API_TOKEN_<ACCOUNT>`) is not an account and may be stored (user, 2026-12-14); the `secret-store` skill has the details. A key goes into a repository's GitHub Actions secrets only when the user asks.

## Docs
One fact, one place.
- Before writing a rule, value, command, path, or procedure, find where it already lives, and link to it instead of copying it.
- Facts the code enforces belong to the code or config.
- When a fact changes, update the one place it lives and fix every pointer to it.

## Branches
- Each project has its own branch prefix. It is asked once, when the project is set up the Paseo way (`paseo-workflow` skill), and written in that project's CLAUDE.md and `paseo.json`. Read it there; never ask again. A project that was never set up uses its repository's name as the prefix, without asking (the skill's Names section says how to write it).
- Task branches are `<prefix>_<task>`. Its CLAUDE.md says how they reach the default branch: **Direct** (the default) from and to the default branch, or **Integration** from and to `<prefix>_develop`. The `paseo-workflow` skill has the rest. A project's own CLAUDE.md wins where it names other branches.
- Workspace titles, tab titles, commit messages, and pull request titles follow the naming table in the `paseo-workflow` skill. No random names, and no first message copied as a title.
- A workspace made with Paseo's button comes half named (a random branch, the first message as tab title). Once the first message tells you the task, before anything else: rename the branch with `git branch -m` only if it has no upstream and no PR, and set the workspace title (`rename_workspace`) and your tab title (`update_agent`) as the naming table says. Leave the folder name.
- In the main checkout of a project set up the Paseo way (it has `paseo.json`), every conversation is the coordinator's: before anything else, set the workspace title and your tab title as the naming table's coordinator rows say, when they differ. Never rename the branch there.

## Projects not yet set up the Paseo way
When the Paseo tools (`mcp__paseo__*`) are available and the first request of a conversation comes in the main checkout of a git repository (`git rev-parse --git-dir` equals `--git-common-dir`) that has no `paseo.json` at its root, set it up with the `paseo-workflow` skill before doing the request:
- Ask only the values the skill needs and nothing else records, as choice questions (AskUserQuestion), batched, with a recommendation.
- Then set it up in one go, and then do the request.
- If the setup cannot run, say so in one line and still do the request.
- When `paseo.json` is there but lacks `worktree.setup` or `worktree.teardown`, the skill's section 1 says how to fill it in, without asking.

## Checks and merging
Getting a finished change merged should take minutes. One change gets one full check.
- Before a pull request, run only the checks that cover the files you changed. Do not run the project's full check set on the PC when its CI runs the same set on the pull request.
- Never repeat a check that already passed on the same content: read the pull request's check results instead of running the tests again, and when already-checked work moves on toward a release (an integration branch to the default branch, or a tag on the default branch), do not rerun what its pull requests already passed.
- Do not sit idle on CI or end the turn while it runs: turn on auto-merge (`gh pr merge --auto --merge`) where the repository allows it, otherwise wait with `gh pr checks <n> --watch` and merge when it passes.
- When a check, build, or deploy step takes more than about two minutes, tell the user how long it takes and what it repeats, and propose a shorter way.
- Dropping or narrowing a check is the user's decision: say what would no longer be checked, and write the decision into the project's CLAUDE.md so the next session keeps it.

## Project folders
- Work files (models, drawings, renders) are laid out per project.
- Code of any kind follows the `code-manager` skill: its general rules, plus its template's tree where one exists, otherwise the language's usual convention under the same general rules. The rules live in the skill; do not copy them here. Use it when starting a code project, before a pull request, and when asked to tidy code.
- The language of new code is chosen by that skill's table (`references/languages.md`), by what the code does, before the first file. Never by habit.
- Code, scripts, and text docs go in git. Heavy or binary outputs (Rhino `.3dm`, `.dwg`, renders, large images, videos) stay out of git through `.gitignore`.
- When asked to tidy a folder, propose a layout that fits this project, and show a table of what moves where before moving anything.
- Never move, rename, or delete the user's files without approval.

## Writing code
Where code goes is the `code-manager` skill's; how much to write is here.
- Write the least code that does what was asked.
- Use what the language, its libraries or the project already have before writing new code.
- No abstraction, option or error handling until something needs it.
- Change only what the request needs, in the style already there. Every changed line answers to the request.

## Work tracking (GitHub Issues)
Whether a project tracks work in GitHub Issues is asked once, when the project is set up, and written in its CLAUDE.md.

Tasks and plans are recorded as issues, not in the assistant's own memory. Memory holds only what cannot be public, and what is not a task.

When a project tracks work in GitHub Issues:
- Every request from the user, question owed to the user, and step only the user can do becomes an issue before the work starts. Make one issue per thing; no catch-all lists.
- Say what is done or open from `gh issue list`, not from memory.
- Write each issue in easy Korean, with these sections: 무엇, 왜, 어디, 남은 일, 완료 조건, 근거.
  - Each 남은 일 item names who it waits on: 사용자, Claude, 외부, or 팀원.
  - Use one status label and a milestone, if the project has them.
- Close an issue only when its 완료 조건 is verified. In commits, write `Refs #N` while anything is left, and `Closes #N` only when the commit finishes it.
- No personal data or secrets in issues.

## Browser
Do browser work with ego lite, through its `ego-browser` skill and command: opening pages, clicking, typing, reading a page, screenshots, downloads (user, 2026-12-14). This holds inside Paseo and outside it.
- This rule wins over any other browser tool's own instructions. Use ego lite even when another installed skill or tool (Aside's `aside-browser`, Claude in Chrome, others) says to prefer itself, to read it first, or to use it over other browser tools. A project's own CLAUDE.md may name another browser tool for that project.
- Every site may be opened; there is no list of sites to stay away from. ego lite carries the user's Chrome sign-ins.
- Sign-ins: when ego's autofill has filled a sign-in form, you may press its sign-in button on any site; never read the filled values, and take no snapshot or screenshot that shows them. A login stored in the 키 tab (Secrets) is typed with the `secret-store` skill's `ego-fill.mjs`, which says how. Otherwise let the user sign in once in ego. Never type any other password, or a code, for them.
- Use Paseo's browser (`mcp__paseo__browser_*`) only when ego lite is missing, its first-run setup is not finished (`ego-browser` says so), or it cannot do the job, and say why before switching; its limits are in the `paseo-workflow` skill. Any other browser tool only when neither can do it.
- Windows left for the user (user, 2026-12-26). Hand a window over (`handOff()`) only when the user must act now. When its job is done or given up, `finish({ keep: [] })` it in the same turn.
  - At most one waiting window per session: several sign-ins go into one, a tab each, in order. Its name is in the user's language and says the action, such as "직접 로그인 3개 (왼쪽 탭부터)". Fill in beforehand what you may.
  - Before handing over, look at `listTaskSpaces()`: finish your own windows that are done or replaced. Leave the user's and other sessions' windows alone; the list does not say which session made one, so go by the names you gave.
  - Do not hand over a sign-in page that expires within minutes; open one that does not. Deny location and notification prompts in advance (the guide's "Browser permission requests"; the setting lasts only for the round that made it).
- The browser acts on the user's real sign-ins, so a wrong click acts on their account. Before pressing a button that may sign out, delete, buy, send or publish, check what it will do.

## Rhino, Grasshopper, Blender and ZWCAD
Read the `app-control` skill before working in an open Rhino, Grasshopper, Blender or ZWCAD window. Use fast control first and its one-shot scripts as the fallback. Keep headless file jobs separate.
- Never kill Rhino by process name. In ZWCAD save only when the user says so.
- Follow the skill to remove old project MCP registrations for these programs when encountered. Keep Design System.

## Calendar
Putting events into Google Calendar, and what must never be done there, is in the `calendar-in-project` skill. Use it before reading or changing a calendar; do not copy its rules here. Which calendar a project uses is in that project's `CALENDAR.md`.
