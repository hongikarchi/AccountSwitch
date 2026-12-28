# ADR-056 The accounts in the Rust engine: threads, the end, and logins that cannot be reached

Status: accepted, 2026-12-28 (#441, part of #389). What the accounts do: SPEC 2 and 3.7, unchanged. What the parts share: ADR-055.

## Context

Today's engine runs on one thread: whatever it does between two waits, nothing else sees half done. Most of what protects a login rests on that without saying so. The Rust engine answers each question on a thread of its own. A refresh token works once, so an answer that is lost, or a token that is sent twice, signs an account out.

## Decision

- **One state behind one lock.** It is held for exactly what today's engine does in one go, writing files included, and never while a program or a service is waited for (Apple's `security` is the one exception, as today) or another part is asked. The order is `login_lock`, then the notice about a short account, then the state.
- **Claude Code's own locks are touched by a thread of their own**, every 3 seconds as today, so they stay fresh while a slow service is waited for. They are given back before the state is, or an engine that ended in between would leave them behind.
- **After the word to end nothing begins that must not be cut off.** A renewal or a switch that runs is waited for, a sign-in is stopped. A switch, a sign-in or a change of the list that comes later is refused.
- **A renewal that is answered while the engine ends is first written to its `refresh-rescue-*` file**, then to its place, and the file is taken away again. A login file that another program holds is tried for a second, and the 9 seconds may be over before.
- **A folder that cannot be reached is not an empty one.** Rust calls a network folder that is away "not found", and `existsSync` of today's engine says of every error that nothing is there. Taken for "not signed in", or for "no accounts yet", the next save would write over what comes back. `whole_file::is_there` tells the two apart; a login is then `DEFAULT_LOGIN_UNREADABLE`, and an engine whose list cannot be reached does not start.
- **Texts and times as JavaScript has them** (`javascript.rs`): the form of a date, what `trim` takes away, how a text is counted. The limits of `zod` count an emoji as one character, `text.length` as two; today's engine uses both.
- **Two crates**: `sha2` for the name of an account's keychain item, `unicode-normalization` because Claude Code normalizes the folder's path before that. Neither has C code.

## What differs from today's engine

The answers and the files of both are compared by `tests/accounts-engines.test.mjs`, and the other tests of the accounts run on both. What is left:

| What | Today's engine | The Rust engine |
|---|---|---|
| A login file, the list, or Codex's `config.toml` cannot be reached | counts as not there | an error, and nothing is written |
| `profiles.json` or `usage-settings.json` is a link | puts a file in its place | refuses to save (ADR-055) |
| Another program holds one of these two | refuses at once | tries for a second (ADR-055) |
| A login file nested deeper than 127 levels | goes through | `DEFAULT_LOGIN_UNREADABLE`; nothing is written |
| A switch, a sign-in or a change that comes while the engine ends | is begun, and may be cut off | is refused (409, `ENGINE_ENDS`) |
| The engine is ended by force during a sign-in, on Windows | the CLI ends with it | the CLI goes on; #442 decides for all parts |
| A service answers a renewal with a redirect | sends the refresh token on | an error (ADR-055) |
| `error` in the usage of an account whose answer cannot be read | the text of the reader | `INVALID_RESPONSE` |
| A time in an answer without its zone, or in neither of the two forms below | in the zone of the computer, or whatever `Date` takes | in UTC, or the answer counts as unreadable |
| A service that was asked too often says so, and its answer breaks off | waits as long as it was told | asks again as after any other error |
| A sign-in is over its 10 minutes and its CLI does not end at once | `stopping` | `running`, for 6 seconds at most |
| The data folder is reached through a link, on macOS | names the keychain items of `original-*` and `set-aside-*` after the link | after the folder itself, as those of the accounts |
| A question with half a character (`\ud83d` alone) | is taken | is refused (400) |

## Consequences

- Until #442 a change of the accounts is made in both engines; the comparison fails otherwise.
- Two engines on one data folder: a second start takes the one that runs, whichever engine it is. When both begin in the same moment, Claude Code's locks let one of them renew. Codex CLI has no lock, so both could renew the same Codex login, as two of today's engines could.

## Rejected

- **One thread for all accounts, fed by a queue.** It would be today's order for nothing, but every wait for a CLI (up to 10 seconds) or a service would hold up the page, or need the same care as threads do.
- **A lock of our own for Codex.** Codex CLI does not know it, and it would be new behaviour; the login in use is left to Codex as before.
- **A crate for dates.** The services send two forms, ISO 8601 and that of an HTTP header; reading them is 60 lines.
