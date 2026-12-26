# ADR-043 Whose the data folder is, and how the running app is found

Status: accepted, 2026-12-25 (#364, SPEC 2.5, 8.4).

## Context

The data folder holds the accounts' folders and `launch.json`, the address and process of the running app. A second start and `secret.mjs` read that file, which also stays after a crash. This record says for whom the folder is and how the two find the app.

## Decision

- **The data folder is for the user, the system and administrators.** The server sets that at its start (`src/server/folder-access.ts`): on Windows with `icacls`, by SID because the names are translated; on macOS with the folder's mode. Whatever is made in the folder later follows it.
- **The user first, what is inside next, the folder last, and what is inside once more**, for a file made in the meantime. The user gets an entry of their own on the folder before anything is taken away, so a folder that somebody else owns stays usable at every step, and two starts at once do not undo each other. Nothing is put back after a failure. A start that was cut off leaves the folder open, so the next one does it again.
- **Later starts only look**, at the folder and at `profiles`: a file moved in on the same disk keeps the permissions it had.
- **The app does not wait for all of it.** `launch.json` is written after the wait, and a second start in that time would not find the app, so the wait is short (three seconds). One `icacls` may take ten minutes: a slow computer finishes behind the running app instead of beginning again at each start.
- **`webview` keeps what WebView2 set.** Its sandbox needs its own entries on some of its folders.
- **Never outside the folder.** `icacls /T` goes through a link and changes what is there, so a folder with a link in it is done entry by entry, without the links. In a folder of the user's own choice (`ACCOUNTSWITCH_DATA`, or the usual one replaced by a link) that already holds something, only `profiles` and `launch.json` are the app's.
- **The app is known by its process.** `launch.json` names the process and the port; the system says which process listens there. `src/server/running-app.ts` asks for a second start, and `secret.mjs` with its own copy, because a skill is installed as a folder that cannot share a file with the app. `account.mjs` has the same copy; `tests/skill-copies.test.mjs` fails when the two differ.
- **`secret.mjs` asks after it has connected and before it sends**, so that the process it asked about is the one at the other end. It uses `node:http` with an agent of its own: a plain connection to `127.0.0.1`, with a moment to ask in between.
- **A second start that gets no answer from the system** connects to the port: refused means that no app runs there, so it starts. When something answers it stops. Two servers on one data folder would both renew its logins, and a login renewed by one ends the other's.

## Consequences

- The first start after the update does the whole folder once; later ones run a few short system programs at the same time.
- A switch does not carry permissions: a login put into `~/.claude` or `~/.codex` has that folder's, one put back has the data folder's.
- Something outside `profiles` that could not be set the first time, also because that start was cut off at its very end, or is given entries of its own later, keeps them. In `profiles` it is tried again at each start and named on the error output.
- An entry for an account that Windows no longer knows cannot be taken out of the folder with `icacls`. The others go, and each start does the folder again and names it.
- While `icacls` has a file open, Windows does not let it be replaced. The save of a login is tried again for about a second (SPEC 2.1), because a renewed login that is not saved is lost.
- A chosen folder that is empty at the first start is the app's as a whole at that start; the window program puts its own files there first, so with it only `profiles` and `launch.json` are set.
- When a folder in `profiles` has a link in it, later starts look at the data folder only.
- A file with a second name outside the data folder (a hard link) is one file with one set of permissions, so the other name gets them too.
- A file moved out of the data folder on the same disk keeps the data folder's permissions.

## Rejected

- Setting them in the installer or the window program: neither runs for a start from source, and the server is the one that makes the folder.
- `icacls /restore`, which needs an administrator, and `/reset /T` on the whole folder, which follows links and removes what WebView2 set.
- A new answer of the server that proves it is the app: the system already knows which process listens, also for a copy of the app installed earlier.
