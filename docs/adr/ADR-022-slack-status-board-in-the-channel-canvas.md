# ADR-022 Slack: a channel's canvas as a status board, kept by the bot

Status: **withdrawn, 2026-12-10** (user; see Withdrawn, at the end). The board is not shipped: no command, no scope, no text in the skill. The rest of this record is kept as it was decided, for the reasons. Accepted earlier the same day (#105, SPEC 3.11). Follows ADR-021. The user decided that a board is wanted, that it holds no "how to use this channel" page, and that forms are dropped; the choices marked "agent" below were made by the agent as the conservative option and are reported to the user. Nothing here has run in a real workspace yet.

## Context

- Threads scroll away. What is open in a channel, what waits on a person and what is undecided cannot be seen at a glance.
- A canvas is a document attached to a channel. Read on 2026-12-10 from Slack's developer documentation:
  - with the bot scopes `canvases:write` and `canvases:read` a bot creates a channel's canvas (`conversations.canvases.create`), or a canvas shown as a tab of a channel (`canvases.create` with `channel_id`), edits it (`canvases.edit`) and reads its whole text as markdown (`canvases.getContent`, checklists with their ticks);
  - an edit takes exactly one operation per call. Sections are addressed by ids from `canvases.sections.lookup`, which answers ids only, without text or order. What the id of a heading covers (the heading line, or the heading with what follows) is not stated;
  - the markdown takes headings, lists, checklists, links, emoji by name and mentions of people and channels;
  - the method reference speaks of free teams ("Free teams are limited to one canvas tab per channel"; `channel_id` "is a required field for free teams"), with errors of their own for what a plan refuses. Slack's help centre lists canvases under paid plans. The two do not agree;
  - the notice about channel canvases moving to tabs was not found in the developer changelog; the reference already says a canvas is "tabbed in" a channel.
- Workflow Builder, and with it forms, is a paid feature (Slack's help centre).

## Decision

- **One board per channel that the project names**, in that channel's canvas. A project that wants none says so in its Slack file and none is made. The file also holds each board's canvas id.
- **Three sections and nothing else** (user): open topics, things for people to do as a checklist, things to decide. In the default wording of posts, under headings in the project's language.
- **Rewritten only when asked**: a sort or a tidy of that channel, or "현황판 갱신". Never on every use of Slack and never in the background, which is the skill's cost rule.
- **People's own parts stay** (agent). The bot rewrites only its own sections, found by their headings. A ticked box is done and never unticked; a line a person added or changed inside a bot section is kept and named in the report; anything outside the sections is never changed.
- **The tool merges the text itself and replaces the whole canvas in one call** (agent). It reads the text, replaces the sections named by the headings of its input, adds missing ones at the end, and sends everything else as it was read. Two guards: it refuses to write when the text changed since the caller read it (a hash, `--seen`), and after writing it reads back and says whether the parts outside its sections are unchanged.
- **Finding before making.** `board-create` answers a canvas that is already there and never makes a second one. It tries the channel canvas first and, only when the plan refuses that, one canvas as a tab.
- **Two more bot scopes**, in the manifest for every new bot. A bot installed earlier gets them once, after one go-ahead in that repository, by the reinstall steps that ran in a real workspace.
- **When the workspace refuses, the skill stops** and tells the user. No substitute (a pinned post, a file) is made without asking.
- **No forms, no workflow.** The bot writing every topic post in one shape stands in for a standard opening (ADR-021's wording rules).

## Rejected

- **Editing section by section** (look up a heading, replace or delete what follows). It cannot be written from the documentation: the lookup gives no order and no text, and what a heading's id covers is unknown. It would also cost two calls per line.
- **Replacing the whole canvas with the bot's text alone.** It would delete what people wrote.
- **A pinned post or a file as the board.** A post cannot hold a checklist people tick, and a file is not where people look. Offered only if canvases turn out to be unavailable, and then as the user's decision.
- **Updating the board after every post.** Against the cost rule, and it would race with people editing.

## Consequences

- A board is as current as the last sort, tidy or "현황판 갱신". It does not follow the channel by itself.
- Sending the whole text back relies on Slack returning what people wrote in the form it accepts. Where it does not (a kind of content markdown cannot carry), the tool says so after the write and the skill stops updating that board until the user decides; it cannot prevent the first such loss.
- An edit a person makes between the bot's read and its write is not lost: the write is refused and the bot reads again.
- The bot may now create, read and edit canvases in the channels it is in. A leaked token reaches those canvases as well.
- Whether a free workspace has this at all is decided by the first real run.

## Withdrawn (2026-12-10)

The user took the board out of the release before it shipped.

- **Creating a canvas is a paid feature.** In the first real test (two workspaces on the free plan, both inside the trial of a paid plan that Slack gives a new workspace) the board could be made, and Slack showed this notice on the channel's canvas tab: "캔버스 직접 만들기는 유료 기능이며, <날짜>까지 무료 평가판을 통해 사용할 수 있습니다." So it worked only because of the trial. Slack's help centre agrees: "When you downgrade, the canvases in your workspace will be converted to read-only and you won't be able to create new ones."
- A feature of the skill must work on the free plan the projects are on, and what happens to a board when the trial ends was not known.
- The same test found two faults in the merge: the canvas's title comes back as the first `# ` line of its text and was sent again as body (the title stood twice), and for that reason the first update of a new board reported that people's parts had changed. They were not fixed, since the code was removed.
- **What was removed:** the four `board-…` commands of `slack-bot.mjs` and their tests, `references/board.md`, the scopes `canvases:write` and `canvases:read` in the manifest, and every mention in the skill, SPEC 3.11 and README. `references/bot.md` says how a project that added the two scopes during the test takes them out again, and that a board already made is deleted only with the user's go-ahead.
- **No replacement** (user): no pinned post and no file as a board. Open topics are read from the channel when the user asks for a sort.
