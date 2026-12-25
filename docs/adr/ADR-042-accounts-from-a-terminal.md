# ADR-042 Accounts from a terminal, for the same user of the same computer

Status: accepted, 2026-12-25 (#361, SPEC 2.6). Adds to ADR-026, whose `secret.mjs` already reaches the running app this way.

## Context

The accounts can only be seen and switched in the app's window. Somebody who works on a computer from a phone, or through an agent, cannot reach that window. The app's server already does all of it for the page, on `127.0.0.1`, for whoever has the random token of that start. It leaves the address and the token in `launch.json` in the data folder, for a second start and for `secret.mjs`.

A command that uses that file has two things to prove: the app has to know that the caller is its user, and the command has to know that what answers is the app. The second matters as much: the command hands over the token, and the person types a sign-in code into it and opens an address it shows.

## Decision

- **A script in a shipped skill**, `account-switch`, with Node's built-ins only, calling the endpoints the page calls. The endpoints are unchanged, so installed copies answer it already.
- **The caller is proven by reading `launch.json`.** Its token is new at each start. The proof rests on who may read the file. On macOS its mode, 0600, lets only its owner read it. On Windows the mode does nothing: who may read it is whatever the permissions inherited from the user's profile folder say, and that is at least the system itself and administrators.
- **The app is proven by its process.** `launch.json` names the process that listens. On every connection the command first connects, then asks the system whether that process is this user's (signal 0) and is the one that listens on `127.0.0.1` at that port (`lsof` on macOS, `netstat` on Windows), and only then sends the first byte. The app writes the file after it has started listening and keeps listening, so a connection made after reading the file, with the listener confirmed afterwards, ends at the app.
- **The connection goes nowhere else.** The address must be exactly `http://127.0.0.1:<port>/#<token>`. The connection is a plain socket to `127.0.0.1`, through an agent of the command's own.
- **A sign-in needs a terminal on both sides**, input and output. The command refuses before it starts anything otherwise.

## What each case comes to

| Case | macOS | Windows |
|---|---|---|
| Another user reads `launch.json` | refused by the file's mode | up to the permissions inherited from the user's profile folder |
| Another user connects to the port | reaches the server, has no token or cookie: refused | the same |
| A web page (another site, DNS rebinding) | the server refuses another `Host`, another `Origin` and a missing cookie, and no page can read the file | the same |
| The file is stale after a crash and the process is gone, or its number now belongs to another user | signal 0 fails: nothing is sent | the same |
| Its number belongs to another process of this user | that process does not listen on the port: nothing is sent | the same |
| Another program or user listens on the port | the named process does not hold it: nothing is sent | the same. Another user cannot bind an address and port that is in use, even with `SO_REUSEADDR` ([Microsoft](https://learn.microsoft.com/en-us/windows/win32/winsock/using-so-reuseaddr-and-so-exclusiveaddruse)) |
| The file names another host, `localhost`, or `https` | refused before connecting | the same |
| The answer is a redirect | not followed: an answer the command cannot read | the same |
| `HTTP_PROXY`, also with `NODE_USE_ENV_PROXY=1` | not used: Node gives the variables to its global agent and `fetch`, not to an agent made without them | the same |

## What it does not protect against

- **Any program that runs as this user.** It can read the file and call the server as the command does; it can also read the CLIs' own logins. The file proves the user, not that a person asked. That an agent acts only when the user asked is the skill's rule, not a lock.
- **An administrator or root**, who can read every file and stand in for every process. Run with such rights, the command's check of the owner also passes for another user's process.
- **Somebody at the unlocked terminal**, or who reads the screen: Codex's one-time code is shown, and Claude's address.
- **`ACCOUNTSWITCH_DATA`** naming a folder somebody else can write. The app follows the same variable.
- A command ended by force (`kill -9`) cannot cancel its sign-in; the app ends it after ten minutes.
- The app cancels by service, not by sign-in, and it takes a code by service too. The command looks the sign-in's id up right before either; the moment in between stays. Another sign-in started in that moment would be cancelled, or would get the code.

## Consequences

- The check costs a run of `lsof` or `netstat` per connection. The command keeps one connection, so that is usually once.
- When the system's program is missing or blocked, the command refuses. It never goes on unchecked.
- A change to these endpoints has to keep installed skills working: the skill and the app are updated separately (3.11).
- Other programs read `list --json`, so its keys (SPEC 2.6) change only by adding, or with a new `version`.

## Rejected

- **A mode of `AccountSwitch-engine`**: a second program that has to find and prove the running one all the same, reached only by its install path, and usable only after a release.
- **The server proving itself** by answering a challenge with a key made from the token. It would need no system program, and it would hold where `netstat` is blocked. But it changes the server, no installed copy could answer, and an app that cannot answer looks like an impostor.
- **A named pipe or Unix socket** with the system's own check of the user: a second way into the same API, for the same proof.
- **Asking for a confirmation in the app** for each command: the window is what the person cannot reach.
- **Codes as an argument or through a pipe**: they would stay in shell histories, process lists and agents' records.
