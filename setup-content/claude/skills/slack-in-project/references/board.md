# The status board: a channel's canvas, kept by the bot

Read this only when a board is being made or updated. When that happens, and what a project records about it, is in SKILL.md (The status board).

**Nothing in this file has run in a real workspace yet** (2026-12-10). It is built from Slack's developer documentation as read that day and from tests against a pretend Slack. What is not known is listed at the end; the first real run decides, and this paragraph is then replaced with what was seen.

## What a board is

One canvas of a project channel, with three sections that the bot keeps, each under its own heading:

```
## 열린 주제
- :eyes: [#120 예약 취소 버튼 - 찾기 쉬운 위치로](<address of the thread>)
- :question: [배송비 안내 문구](<address of the thread>)

## 직접 할 일
- [ ] 결제 대행사에 환불 수수료 문의
- [ ] 12/15 촬영 장소 예약

## 정해야 할 것
- 취소 확인 창 필요 여부
```

- **Open topics:** every topic post of the channel that is not done. Its status mark (the project's marks; `:eyes:` and `:question:` are the examples), its title as it stands in the thread (the issue number first when it has one), and a link to the thread: `<workspace address>/archives/<channel id>/p<the ts without its dot>`.
- **For people to do:** a checklist of what waits on a person, one line each.
- **To decide:** what is not decided yet, one line each.
- The wording is the default wording of posts (SKILL.md): terse, ending in a noun, no "~요", no filler. A section with nothing in it holds the one line `- 없음`.
- The headings are in the project's language. These three are the default; a project that names others in its Slack file gets those.
- **No page on how to use the channel, no greeting, no legend.** Only the three sections.

## The bot's sections, and everybody else's

The canvas belongs to the channel, and people may write in it. The rule is the same as for posts: what people wrote is theirs.

- **The bot rewrites only its own sections**, found by their headings. `board-update` sends every other part of the canvas back exactly as it was read, and refuses to write when the canvas changed since the read.
- **A box someone ticked is done.** The bot never unticks it. At the next update the ticked line is left out of the list, and the report names it as done.
- **A line someone added or changed inside one of the bot's sections is kept**: it goes to the end of that section as it is, and the report names it. It goes away only when the user says so.
- **Anything outside the three sections is never changed**: a title, a note, a section a person made.
- **When `board-update` answers `outside_unchanged: false`**, Slack did not give the other parts back as they were. Say so at once, show what differs (read the board again and compare it with what was read before), and do not update that board again until the user has decided.
- A heading of the bot's that stands twice in the canvas is nobody's to guess (`heading twice`): ask.

## Make or update a board

1. **Which channels.** The project's Slack file says which channels have a board (SKILL.md, Project rules). A channel it does not name gets none. When the file says nothing about boards at all, ask once, write the answer there, and go on.
2. **Find or make the canvas.** `board-create --channel <id> --title 현황판` answers the channel's canvas: the one that is there (`created: false`), or a new one. The bot must be in the channel. Write the canvas id into the project's Slack file the first time, so that later updates skip this step.
3. **Read it.** `board-read --canvas <id>` gives its text, the headings in it, and `seen`, a mark of that text. Note the boxes that are ticked and the lines in the bot's sections that the bot would not have written.
4. **Gather.** Read the channel (`read`, and `thread` for the topics that have replies): the same reading a sort or a tidy does, done once. Nothing outside that channel goes onto its board.
5. **Write the three sections** into a file, each under its `## ` heading and nothing else in the file, applying the rules above for ticked boxes and for people's lines.
6. **Update.** `board-update --canvas <id> --text-file <file> --seen <the mark from step 3>`, then delete the file. `changed since read`: someone edited the canvas meanwhile; go back to step 3.
7. **Report** in a few lines: what is now open, what was taken off as done, which lines of people were kept, and anything that could not be done.

A board's content is what the channel already shows, so an update the user asked for needs no preview. The first board of a channel is shown to the user after it is made.

## The permission

The board needs two more scopes for the bot: `canvases:write` and `canvases:read`. They are in the manifest of `references/bot.md`, so a bot set up from now on has them.

**A project whose bot was installed without them** adds them once, after one go-ahead from the user in that repository (SKILL.md, Whose go-ahead counts). The list to show: the bot will also be allowed to create, read and edit canvases; the app is installed again, Claude pressing allow; a board will be made in these channels. Then, with the steps of `references/bot.md` that ran in a real workspace:
1. on the app's "App Manifest" page add the two scopes to `oauth_config.scopes.bot`, save, reload and check;
2. "Reinstall to <workspace>" on the "Install App" page; on Slack's permission page the `scope` parameter must hold exactly the scopes that were there plus these two, and nothing else new; allow;
3. the page it lands on shows the token: no snapshot, no screenshot, no text read; leave it at once;
4. `whoami`. If it fails, the token changed with the reinstall: relay it again (`references/bot.md`, step 5);
5. `channels`, to see that the bot is still in its channels.

Without the scopes every board command answers `missing_scope` with `needed`; nothing else of the bot is affected.

## When it goes wrong

| The tool answers | Cause and way out |
|---|---|
| `missing_scope`, `needed: canvases:…` | the bot was installed before the board existed: The permission, above |
| `team_tier_cannot_create_channel_canvases`, `free_teams_cannot_create_standalone_canvases`, `canvas_tab_creation_failed` | the workspace's plan does not let the bot make this canvas. Stop, tell the user, and make no substitute (a pinned post, a file): that is a decision for the user |
| `free_team_canvas_tab_already_exists`, `channel_canvas_already_exists` with no canvas answered | a canvas is there that the bot cannot find. Ask the user to open the channel's canvas and read its id from its link (`F…`), then use that id |
| `canvas_not_found` | the id is wrong, or the bot may not see that canvas (it is not in the channel) |
| `canvas_editing_locked` | someone is editing right now: wait a few seconds and run the update again from the read |
| `changed since read` | someone edited the canvas between the read and the update: read again |
| `heading twice` | one of the bot's headings is in the canvas twice: ask the user which one is the board's |
| `not_in_channel`, `channel_not_found` | the bot is not in that channel: `join`, or a person invites it |

## What is not known yet

- **Whether a free workspace lets a bot make and edit a channel's canvas at all.** Slack's method reference speaks of free teams ("Free teams are limited to one canvas tab per channel", `channel_id` "is a required field for free teams"), while its help centre lists canvases under paid plans. `board-create` tries the channel canvas first and, when the plan refuses that, one canvas as a tab of the channel.
- Whether people in a free workspace can tick a box or edit the canvas themselves.
- Whether the canvas's text comes back from Slack exactly as it was sent (checklists, mentions, links). `board-update` checks the parts outside the bot's sections after every write and says so when they differ.
- How the tool finds a canvas that is a tab: the shape of a tab's data is not documented.
- How a link to a thread and a status mark show in a canvas.
- Slack's notice about channel canvases moving to tabs was not found in its developer changelog; its reference already speaks of a canvas being "tabbed in" a channel.
