# AI access

How a program the office builds lets Claude control it. One rule for every program, so that names, structure and sign-in do not differ from project to project (user, 2026-12-14).

## The four ways in

| Way in | Rule |
|---|---|
| API | Every feature of the program is reached through one API. The program's own screen uses it too, so nothing a person can do is out of the API's reach |
| MCP | Claude's way in. A thin wrapper of the API: one tool per API operation, calling the API and nothing else. No feature exists only in MCP |
| Skill | One per program, shipped with the other skills through AccountSwitch's `setup-content`. Tells Claude when to use which MCP tool, in what order, and what to say before a change |
| CLI | Only when a person or a script needs the program from a terminal. Then it is another client of the same API, with no feature of its own |

A plugin inside a host program (Rhino, Blender) follows the same rows: its API is what the plugin exposes, and its MCP wraps that.

## Connection and sign-in

| Where the program runs | Transport | Sign-in |
|---|---|---|
| On this PC, started by Claude for the session | stdio: Claude Code or Codex starts the MCP server as a child process | none of its own. A key the program needs comes from the environment, read through the `secret-store` skill, never written into the server's arguments or a file in git |
| On this PC, already running (a desktop app, a plugin inside a host) | Streamable HTTP on `127.0.0.1` only, on a fixed port, recorded in the project's ADR (below) | none. The server binds to `127.0.0.1`, never to all addresses, and refuses a request whose `Origin` header is not its own |
| On a server | Streamable HTTP over `https` | OAuth 2.1, with the same accounts as the program's screen. Each person signs in as themselves, and Claude acts with that person's rights. No shared key in anyone's settings |

- HTTP with SSE, the older transport, is not used.
- A program is registered under the same name for both Claude Code and Codex, in the projects that use it: the project's committed `.mcp.json` and `.codex/config.toml`, with no personal path in them. A server in user scope starts in every conversation of every project and costs memory there. Rhino, Grasshopper, Blender, ZWCAD and Design System are added with the `mcp-in-project` skill.
- Registering writes `~/.claude.json`. Where AccountSwitch does it, it runs under AccountSwitch's lock (its SPEC 3.7).

## Names

- **The server** is named after the program, lowercase with hyphens, as a file name is (`structure.md`, Names).
- **A tool** is named `verb_object` in English, lowercase with underscores: `list_drawings`, `get_drawing`, `update_drawing`. It does not repeat the program's name; Claude Code already shows it as `mcp__<server>__<tool>`.
- **The same verbs in every program:** `list`, `get`, `search`, `create`, `update`, `delete`. A tool and the API operation it wraps have the same name.
- A tool's description says what it reads or changes, in one or two sentences, and which tool to call before it if any.

## Before a change

- Whether Claude stops for a yes before a tool call is the person's own permission mode in Claude Code or Codex (ask, auto, bypass). A program never overrides the mode the person chose (user, 2026-12-14).
- A tool that only reads is marked `readOnlyHint: true`; a tool that writes, deletes or overwrites is marked `destructiveHint: true`. Clients and their auto mode use these marks.
- The program's skill makes Claude say in one line what will change before it changes something.
- A `dry_run` that returns what would change without changing it may exist where a program needs it; it is not required.

## Where a project records its choice

| What | Where |
|---|---|
| That the project follows this page, and its choices: which ways in it has, the transport, the server's name, the port | an ADR that points to this page instead of repeating it |
| The API's operations and the MCP tools that wrap them | SPEC |
| Anything of this | never in PRD (`documents.md`, PRD and SPEC: the test) |

A project that departs from a rule here says so in its ADR, with the reason; the user decides it.

## What was checked

The MCP specification, version 2026-07-28, read 2026-12-14 (https://modelcontextprotocol.io/specification/latest): stdio and Streamable HTTP are its two transports and HTTP with SSE is deprecated; a local HTTP server should bind to `127.0.0.1` and must check `Origin`; authorization over HTTP follows OAuth 2.1, and a stdio server takes its credentials from the environment; tool names are 1 to 128 characters of `A-Z a-z 0-9 _ - .`, unique within a server; a person should be able to refuse any tool call, and clients treat tool annotations as untrusted. The connections AccountSwitch already registers follow the same split: stdio for Blender, HTTP on `127.0.0.1` for a Rhino plugin, HTTP with OAuth for Slack.
