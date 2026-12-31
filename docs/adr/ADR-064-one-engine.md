# ADR-064 One engine: the Node engine is gone

Status: accepted, 2026-12-31 (#443, part of #389). Supersedes what ADR-060 says of the choice between two engines and of comparing them. How the one engine is started and given up: SPEC 2.7.

## Context

Since 0.3.53 the Rust engine does everything (ADR-062), and the Node engine came along only as the way back (ADR-060). It cost a program of 100 MB in each installed copy on Windows, every change of accounts, connections, keys and setup made twice, and every test of them run twice. What it was good for, a fault of the Rust engine that shows only on some computers, is worth that only until the Rust engine has been in use for a while.

## Decision

- **The Node engine goes with everything that was only for two**: `src/core/`, `src/server/`, the choice in both window programs, the comparison scripts with the two options of the Rust engine that they asked, and the building of a program out of Node. Paths below these two folders in earlier decisions are of the Node engine, last in v0.3.54.
- **An engine that does not run is given up, with words that help.** There is nothing to fall back to, so the window says what a person can do: open the app again, then install it anew. When the engine itself says why it does not start, only that is shown, because a new install would not mend a damaged list of accounts.
- **The rest of ADR-060's rule stays**: one that never gave its address is not started again, one that ends later three times; 30 seconds to give an address, then it is ended as at a quit; never two at once.
- **A fixed version still arrives.** The window program looks for updates and installs them (SPEC 2.4), and needs no engine for it.
- **`use-earlier-engine` stays where it is.** Nothing reads it, so whoever had chosen the earlier engine starts with the Rust one. To take the file away would need code on both systems for one empty file that two versions could write, and what is in the data folder is the user's.
- **Nothing cleans up the old program.** An update replaces the whole folder of the app on Windows and the whole app on a Mac, after the engine has ended.
- **The records of the tests are what holds the engine to the files of earlier versions.** Both engines gave and wrote the same for them (`tests/recorded/`, PLAN 2) before one was deleted. The files as the Node engine wrote them stay in the tests: a store of keys sealed the old way, and a data folder without `signed-out.json`.

## Consequences

- `npm start` and `npm test` build the engine first, so both need Rust.
- A computer whose virus scanner takes the engine away no longer has a working app. The window says so, with the system's reason.
- To go back to a version with the Node engine means to install 0.3.54 by hand, and that lasts only until the app is next quit: an installed copy looks for the newest version again and puts it in when it ends (SPEC 2.4). Only the Portable zip on Windows stays as it is. The data is the same for both. So the way out of a fault is a fixed version, not the earlier one.

## Rejected

- **Keeping the Node engine in the repository, but not in the app.** Code that nobody runs is wrong before it is needed, and git has it.
- **Fetching the last version with two engines when the engine does not start.** The app would then install something older than what was tested, and it would update itself away again within hours.
