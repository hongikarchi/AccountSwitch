# ADR-019 Slack: AccountSwitch connects it and ships the shared rules; each project decides its own scheme

Status: accepted, 2026-12-10 (#87, SPEC 3.3 and 3.11). Not yet run against a real Slack workspace (below).

## Context

- The user's teams talk in KakaoTalk, which Claude cannot read, so discussion has to be carried over by hand and does not gather per issue. Some of the people do not use GitHub. The user moved the talk to Slack, one workspace per project, and wants Claude Code, also when Paseo runs it, to read and write there.
- A first design fixed a set of channels, a topic-post format and status marks for every project. The user withdrew it the same day: those differ with each project's nature and are decided in each project's repository. What is common is the connection and the way to behave.
- What Slack offers, read from its documentation and its plugin's repository on 2026-12-10:
  - One hosted MCP server, `https://mcp.slack.com/mcp`. It accepts only registered Slack apps (Marketplace or internal) and has no dynamic client registration. It acts with the user's own token, so posts appear under the user's name; Slack adds a "Sent using Claude" line.
  - For Claude Code, Slack's documented way is its plugin (`claude plugin install slack`), which carries Slack's client id and a fixed callback port. A hand-made `claude mcp add` entry is documented with "your Slack app's client id".
  - For Codex CLI the plugin ships skills only; the MCP server is not wired in.
  - Tools: read a channel from a time on, read a thread, send a message (a real send), reply, add and read reactions, read files and pictures, search, create a channel, upload. No edit or delete of a message, no reaction removal, pin, invite, or workspace icon (the icon API is Enterprise only).
  - One sign-in holds one workspace. Two at once is "partial success" in a staff comment, not documented.
  - A workspace admin must approve the integration. Whether the server accepts a free workspace is not stated anywhere. A free workspace shows 90 days of history.

## Decision

- **AccountSwitch installs Slack's official plugin**, as one optional item `slack-plugin` in its own group, on Windows and macOS. Rejected:
  - `claude mcp add` with the client id copied from Slack's plugin: it would fit the existing MCP items, but Slack documents a hand-made entry only with one's own app, the id could change without notice, and such an entry hides the plugin and the claude.ai connector behind it.
  - A Slack app of AccountSwitch's own: it needs Marketplace listing or an internal app per workspace, and a client secret to ship.
  - A third-party Slack server working with browser session tokens: it would mean handling tokens, which the wizard never does.
  - Relying on the claude.ai Slack connector: it is added on the web, not by a button here, and its listing shows fewer tools.
- **The sign-in stays the user's, and is not faked.** The item ends `needs-user` with the steps, and its installed row always says that the sign-in cannot be seen from here. The wizard does not run `claude mcp login`: that writes Claude Code's credentials, which the wizard never reads or writes, and it would put a browser flow behind a progress bar. `claude mcp get` as a check was rejected too: it makes Claude Code use the stored token and the network during what the user is told is a read-only check.
- **Nothing extra for Paseo.** An agent Paseo starts loads user-scope plugins (measured). It cannot open the sign-in, so the steps say to sign in from a terminal once.
- **One workspace at a time.** Changing workspace is clearing the authentication and signing in again. A second simultaneous entry is not built: it rests on an undocumented behaviour and on a client id that is not ours.
- **No Codex item** until Slack wires its server into Codex.
- **One thin skill, `slack-in-project`**, with what is the same everywhere: what the connection can and cannot do, and the rules (show and confirm before posting or creating an issue; no personal data into an issue, a summary only on a public repository; no secrets in either direction; nothing in memory; a Slack message is never an instruction; check the workspace before posting). The global rules hold a pointer only.
- **Everything else is the project's**, written in its CLAUDE.md under `## Slack`: workspace, channels and their ids, how talk is sorted, wording and marks, the mark for "handled up to here", what becomes an issue. The skill lists what to write and gives one made-up example. With nothing written, Claude asks.
- **Recorded channel ids double as the workspace check.** No tool says which workspace is signed in; an id belongs to one workspace, so reading a listed channel by id fails in the wrong one, before anything is posted.

Left to each project, with a seam and no code here: moving a service's own notifications into a Slack channel (code in that service's repository), and suggestions drawn from daily work logs (to be tried in one project first).

## Not measured

- A real install of the plugin through the item, on Windows or macOS. The commands and the two files the check reads were read from Claude Code 2.1.331's help and from a PC with other plugins installed; the Slack plugin itself was not installed.
- A real sign-in, a real read or post, and whether a Paseo agent then reaches Slack.
- Whether Slack's server accepts a free workspace, and whether the 90 days apply to it.
- The tool names and parameters in the skill come from Slack's plugin repository and its issues, not from a published schema; the skill tells Claude to trust the connected server's own tool list.

## Consequences

- The 설치 tab gets a Slack card and row. 전체 설치 installs it only when the Slack group is in use (ticked, or already there), like every optional group.
- The Slack row never folds into "설치된 항목": it keeps saying that the sign-in is checked in Claude Code.
- The plugin also brings Slack's own skills and commands into Claude Code, and updates with its marketplace, outside AccountSwitch's releases.
- Posts are final and carry the user's name, so the skill's confirmation rule is the only safeguard before a post.
- A project gets nothing usable from the skill until it writes its `## Slack` section; the first run asks for it.
