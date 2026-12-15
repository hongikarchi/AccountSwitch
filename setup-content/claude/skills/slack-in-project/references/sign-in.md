# Signing in as the user

Read this only when a repository is connected, or is being connected, by a sign-in as the user instead of the project's bot (SKILL.md, Connection), or when such a connection fails. Everything SKILL.md says holds here too: its rules, what Claude does without asking, whose go-ahead counts, and how posts are written.

## Set up a repository's own sign-in connection

For a new connection the bot comes first (`references/bot.md`); this way is here for the repositories that use it and for a project that wants the sign-in. Claude does all of it but one thing: the user signs in to Slack, once, in the browser the global rules name (with ego lite it is often already signed in). Say that up front, and why: a password is the user's, and Claude never types one. Everything below went this way in real repositories (2026-12-10, macOS, a workspace inside a paid trial, Paseo's browser); what is not checked is listed at the end.

**The go-ahead comes first, from the user, in the tab that does the work.** Before anything is changed, show the whole list and wait for a yes:
- a Slack app will be made in the project's workspace, named `<app name>`;
- a connection named `<connection name>` will be registered for this repository on this PC, on port `<callback port>`;
- Claude will approve the sign-in for the user's Slack account. Say in one plain sentence that Slack then asks for more permissions than the app's own list (canvases, direct messages, lists, to-dos, people's e-mail addresses, uploading files and more), because Slack's server asks for its own set, and that this is a permission on their account;
- the channels will be tidied afterwards (SKILL.md, Tidy the channels), each action named: which channels will be created, that the workspace's first channel will be renamed to which name, which descriptions will be set, who will be added to which channel, which channels will be archived, and that Claude's own test posts, the test channel and a leftover default app will be removed. For this, read the project's channels first (step 1 of the tidy-up); test posts go only where nobody else is (SKILL.md, rule 9).

Whose yes counts is a rule of its own (SKILL.md, Whose go-ahead counts). One yes covers the list; anything not on it is asked again.

**The Client Secret never shows.** Slack's MCP server is documented with a client id and a client secret. The secret's value must never appear in chat, in a tool result, a file, an issue, a commit, a log or the text of a command. Claude moves it from Slack's page to Claude Code without seeing it (step 6):
- on the app's "Basic Information" page, where the secret is, take no snapshot and no screenshot and read no page text. There, use only small scripts run in the page that answer with a fixed word, or with a value whose shape proves it is the Client ID. If a script has to unmask the secret to read it, the same script masks it again before it answers;
- never print, store or repeat the value, and never write a program of your own to carry it: use the relay that ships with this skill (step 6), which was reviewed and tested for exactly this;
- if it is not certain that the value stays out of every tool result (the browser tool answers with more than the script's own word, the script cannot find the field, the page may not post to the relay), stop and let the user paste the secret into the terminal prompt themselves (step 6, by hand).

A way without a secret (a public client with PKCE) exists for Slack apps, but Slack documents its MCP server only with a client id and secret, it was not tried, and it cannot be undone once turned on for an app. It is not used here; if Slack documents it for the MCP server, it becomes the first choice.

**Driving Slack's pages is fragile.** A plain click sometimes does nothing, an open list can cover the next button, and the manifest editors are code editors (CodeMirror) that typing does not fill: set the editor's value through its own object, and press a button by a script run in the page when a click fails. After every step, read the page and make sure the step really happened. Slack moves its pages; the addresses below are the ones that worked, so when one fails, find the page by its name in the left menu.

**0. Choose the name and the port** (they are part of the go-ahead list):
- a connection name of this repository alone, `slack-<repository name>` in lowercase letters, digits and hyphens. Two repositories must never share a name: the name is what keeps their sign-ins apart;
- a callback port of this repository alone. A repository already connected keeps the port it has and writes it in its Slack file. For a new one, first find every port already taken on this PC, in whatever range: 3118 is taken by Slack's official plugin where that is installed, and each registered connection has its own. Read them first from the `mcpServers` entries under `projects` in `~/.claude.json`, for their names and `oauth.callbackPort` (they hold no secret; read nothing else of that file). `claude mcp list` is the slower second look: it shows the connections of one folder only and often hangs for over a minute. Then propose a free port not in that list.

**1. The user signs in to Slack, in the browser the global rules name** (global rules, Browser). Open `https://api.slack.com/apps` in that browser: ego lite, through the `ego-browser` skill, carries the user's own sign-ins. Only when Paseo's browser is the fallback (global rules, Browser), open it in the tab that will do the work: there a sign-in made earlier in another Paseo workspace's tab was not visible, while a second tab of the same workspace was signed in like the first (each observed once). If it is not signed in to the project's workspace, the user signs in; wait for them. Claude does not switch to another browser tool because that one is already signed in.

**2. Create the app.** "Create an App", then "From scratch" with "Paste a manifest" under it. Put the manifest of step 3 in the editor, choose the project's workspace (the list of workspaces stays open over "Next": click the option again, or press "Next" by script), and "Create". Slack says "Your app can't do anything yet": "Create Anyway". The app comes out as "Demo App": this dialog ignored the pasted manifest, twice out of twice, except `is_mcp_enabled`, which it kept. That is expected; step 3 puts the real one in.

**3. Save the real manifest** at `https://app.slack.com/app-settings/<team>/<app>/app-manifest` (the older `api.slack.com/apps/<app>/app-manifest` address is not found). Replace the editor's content with this, the name and the port filled in, and "Save Changes":

```yaml
display_information:
  name: <app name, for example Claude for <project>>
oauth_config:
  redirect_urls:
    - http://localhost:<callback port>/callback
  scopes:
    user:
      - channels:history
      - groups:history
      - channels:read
      - groups:read
      - channels:write
      - chat:write
      - reactions:read
      - reactions:write
      - files:read
      - search:read.public
      - search:read.private
      - users:read
settings:
  is_mcp_enabled: true
```

The editor may show JSON: write the same content in the form it shows. Then check that it took: on "OAuth & Permissions", which holds no secret, the name, the redirect URL and the user scopes must be there. No bot scope is needed, and the app does not have to be installed to the workspace.

**4. Check the MCP switch** at `https://api.slack.com/apps/<app>/app-assistant`, the "Agents" page. It is "Agents", not "MCP Servers": that other menu entry is a different feature (the app connecting to MCP servers of its own). "Enable Slack MCP Server" must be on, and with `is_mcp_enabled: true` it already is. Only if it is off, turn it on; it saves at once, with no save button. Without it the sign-in fails, and Slack's documentation does not mention it. With it on, Slack widens the app's user scopes (to 32 when checked: 19 required, 13 optional).

**5. The Client ID**, on "Basic Information", by a script that answers with nothing else: looking for the field by its label failed; what worked is to scan the page's leaf texts and input values for the shape `^\d{8,}\.\d{8,}$` and to answer with it only when there is exactly one hit, otherwise `not found` (then the user reads the Client ID out). It is not a secret.

**6. Register, the secret passing through the relay** (SKILL.md, Secrets go through the relay). Here the relay hands the posted value to `claude mcp add` as `MCP_CLIENT_SECRET` in that one command's environment and discards that command's output.
1. Start the relay in the background, in any folder:
   ```
   node "<skill dir>/scripts/secret-relay.mjs" --to connection --name <connection name> --client-id <Client ID> --callback-port <callback port> --cwd "<repository folder>"
   ```
   Its first line of output is `{"url":"http://127.0.0.1:<port>/<token>"}`.
2. On "Basic Information", run one script in the page that finds the block of "Client Secret", makes sure that block holds no "Signing Secret" and no "Verification Token" text, takes the single password input inside it, posts its value as the request body to that url (`fetch(url, { method: 'POST', body: value })`), and answers only `sent`, `not found` or `blocked`. The value is never the script's answer and never part of the script's text.
3. Read the relay's second line: `{"delivered":true,"to":"connection","length":<n>}` is success; `length` is the only thing known of the value. Anything else names why: `timeout` (nothing arrived), `refused`, `not a client-secret`, `claude failed`, `claude not found`.
4. If it was not delivered, stop the relay if it still runs, say what failed, and use the by-hand way. Never try to look at the value to find out why.

By hand, when the above cannot be done safely: give the user the line `claude mcp add --transport http --scope local --client-id <Client ID> --client-secret --callback-port <callback port> <connection name> https://mcp.slack.com/mcp`; they run it in a terminal in the repository's folder and paste the Client Secret at the prompt that follows.

Afterwards `~/.claude.json` holds, for that folder, only the address, the Client ID and the port; the secret is kept with Claude Code's own credentials.

**7. Sign in to the connection.** `claude mcp login <connection name>` runs the sign-in from a shell, but it refuses to run without a terminal, and under a plain pseudo-terminal it holds its output back and opens the PC's own browser. What worked on macOS, in the repository's folder:

```
BROWSER="<a small script that writes its first argument to a temporary file>" script -q -F "<log file>" claude mcp login <connection name>
```

`script` gives it a terminal and unheld output, and `BROWSER` makes it hand the sign-in address to that small script instead of opening a browser. The address holds no secret. Run it in the background: it waits on the callback port. Then:
1. open the address from the temporary file in the browser the global rules name: ego lite, through the `ego-browser` skill, and Paseo's browser (`mcp__paseo__browser_*`) only as its fallback (global rules, Browser). The browser tool may report that the navigation was aborted, because Slack sends the page on to `<workspace>.slack.com/oauth`; the permission page loads all the same;
2. check that it names the project's workspace and this app, then press allow. This is the approval the user gave the go-ahead for;
3. the command prints "Authenticated" and ends. Delete the small script, the temporary file and the log.

On Windows there is no `script`, and no way of this kind has been tried: the user runs `claude mcp login <connection name>` in a terminal of their own, in the repository's folder, or `claude`, `/mcp`, the connection, authenticate, and presses allow in the browser that opens. The same holds anywhere the macOS way fails.

**8. Check and record.** `claude mcp get <connection name>` in the folder must say it is connected. Right after the sign-in it can still say "Needs authentication" for a moment: check once more before concluding that step 7 failed. Write the connection name and the callback port into the project's Slack file (SKILL.md, Project rules).

**9. Tidy the channels**, without being asked again: SKILL.md, Tidy the channels. The connection is not finished while the workspace is left as the setup found it.

**A session that was already running never gets the new tools**, and that is typically the very tab doing this setup. A new session has them. From the old one, run each Slack task as its own short run: `claude -p "<task>" --allowedTools "mcp__<connection name>"` in the repository's folder. Only the last answer of such a run comes back, so ask for one message, as a table, in the user's language from the start (a project hook that enforces the language otherwise replaces the final answer, and the report is lost). An upload needs the file's size in bytes and `curl`: allow `Bash(stat:*)` and `Bash(curl:*)` as well for that run. The first test is a harmless read of one channel; before any test post, see SKILL.md, rule 9.

**Who does what:**

| Step | Claude | The user |
|---|---|---|
| the go-ahead | shows the whole list | says yes, in this tab |
| 0 name and port | chooses from what is free | |
| 1 Slack sign-in in the browser | opens the page | signs in |
| 2 create the app | all of it | |
| 3 save the manifest, check | all of it | |
| 4 MCP switch | checks it | |
| 5 Client ID | reads it | |
| 6 register | relay and page script | |
| 7 sign in to the connection | starts it, presses allow | |
| 8 check and record | all of it | |
| 9 tidy the channels | all of it, inside its limits | answers what is left to them |

The user signs in to Slack once and gives one go-ahead. Nothing else is theirs, unless a step falls back to its by-hand way.

**When it goes wrong:**

| What shows | Cause and way out |
|---|---|
| `bad_client_secret` at the sign-in | another value was taken (Signing Secret, Verification Token). `claude mcp remove <connection name> -s local`, then step 6 again |
| "Needs authentication" | step 7 has not been done; or it was done a moment ago: check once more |
| "this isn't an interactive terminal" | `claude mcp login` was run without a terminal: step 7 |
| the tools are not there after a good sign-in | the session is older than the connection: a new session, or `claude -p` (step 8) |
| the app is named "Demo App" and has no scopes | the real manifest was not saved: step 3 |
| a second "Demo App" is left over from a failed try | delete it in its settings ("Basic Information", "Delete App") after a yes, or name it to the user; never leave it unmentioned |
| the sign-in page refuses | the "Enable Slack MCP Server" switch is off, or the redirect URL's port differs from the callback port |
| a channel is missing from the list | the list shows only channels the signed-in person is in. A channel Claude creates has only that person in it: people are invited by hand |
| `claude mcp list` prints nothing | it can hang for over a minute; read the registered names from `~/.claude.json` instead (step 0) |

**What is checked, and what is not.**
- Checked in real repositories (2026-12-10, macOS, workspaces inside a paid trial): every step above with Paseo's browser, the user only signing in to Slack; `is_mcp_enabled` turning the switch on; the secret moved by a one-time local receiver with no value in any tool result; the sign-in started by Claude and approved in Paseo's browser; a full round of reading and writing, a file upload and a picture read; two repositories connected to two workspaces at the same moment, each seeing only its own connection; a git worktree of the repository (a Paseo task tab) seeing the connection of its main checkout.
- Not checked: anything on Windows; these steps in ego lite; and the shipped relay itself in a real run, for any of its three targets. The receivers used in the real runs were written by those sessions; the relay is their reviewed form, tested with pretend programs, and it took a pretend value from a public page of slack.com in Paseo's browser.

## What the connection's tools do

Read from Slack's documentation and its plugin's repository on 2026-12-10, and then used in a real workspace (inside a paid trial) in a full round: posting, reading a channel, replies, reactions, reading them back, uploading and reading a picture, creating a channel. The names below are the last part of each tool's name: the full name starts with the connection (SKILL.md, Signing in as the user). Slack publishes no parameter list, so read the tool list of the connected server and trust it over this table.

| Wanted | Tool | Notes |
|---|---|---|
| Messages of a channel, from a time on | `slack_read_channel` | by `channel_id`, with a `limit` and `oldest` / `latest` timestamps. Each message comes with its reactions, its number of replies and the names of attached files. Join notices ("… joined the channel") come back as messages too: leave them out when sorting |
| Replies of a thread | `slack_read_thread` | by `channel_id` and the first message's `message_ts` |
| Post a message; reply in a thread | `slack_send_message` | a real send, at once, under the user's own name. Slack adds a "Sent using Claude" line that cannot be turned off |
| A draft for the user to send | `slack_send_message_draft` | not a safety net: a draft cannot be changed or deleted afterwards |
| Send later | `slack_schedule_message` | |
| Add a reaction; see who reacted | `slack_add_reaction`, `slack_get_reactions` | by `channel_id` and `message_ts`; the emoji by its name, such as `eyes` or `white_check_mark` |
| Read an attached file or picture | `slack_read_file` | by `file_id`. Text comes back as text, a picture as a picture Claude can see (a PNG was read and described; JPEG, GIF and WebP by Claude Code's documentation); about 10 MB at most |
| Search messages, channels, people | `slack_search_public`, `slack_search_public_and_private`, `slack_search_channels`, `slack_search_users` | search lags by some seconds: for the newest messages read the channel. No tool lists everyone in the workspace, and searching people needs a query: "who is here" means a channel's members |
| Create a channel; list channels and members | `slack_create_conversation`, `slack_list_user_channels`, `slack_list_channel_members` | the list holds only channels the signed-in person is in; a new channel has only that person in it |
| Upload a file | `slack_get_file_upload_url` (it asks for the file's size in bytes), send the file to that address with `curl`, then `slack_complete_file_upload` | |

**What the connection's tools cannot do:** editing or deleting a message, removing a reaction, pinning, setting a channel's topic or description, renaming or archiving a channel, joining a channel, adding people to a channel, setting the workspace icon. So:
- A posted message is final for the tools. Get it right before posting; a correction of content is a reply in the thread.
- A status shown by reactions can only grow through the tools. A project that marks status this way says which mark wins.

**Known gaps:** some messages written by apps come back empty, a forwarded message comes back as a placeholder, sending fails in channels shared with another organization, and reading a channel gives no link to a message (search results do).

What Slack's web app adds for these, and what stays the user's, is in SKILL.md (What Slack allows).
