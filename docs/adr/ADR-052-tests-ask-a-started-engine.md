# ADR-052 The tests ask a started engine, and only the tests can hand it a stand-in

Status: accepted, 2026-12-27 (#421, part 1 of #389). What it says of the Node engine is history: ADR-064.

## Context

The engine is to move from Node to Rust part by part (#389), and each part has to show that the app behaves as before. The tests that ask over HTTP ran the server inside the test and handed it functions: a `fetch`, a program runner, a pretend PC. An engine in another language can take none of these.

A stand-in for an address is also a danger. An engine that sends logins to an address from its environment would send them wherever another program of the user points it.

## Decision

- **A test starts a process** and talks to it over HTTP, as the PC program does: the start line, the session, the end of its input. What a test replaces is described in one environment variable, as data: programs, addresses, a pretend PC.
- **The product never reads that variable.** For the Node engine the reader is a file of the tests, `tests/helpers/engine/node-engine.mjs`. It starts the product's own `src/server/main.ts` and takes the place of its import of `server.ts`, and of the one that sets the rights of the data folder, which runs only for a test that looks at them (`tests/folder-access.test.mjs`, #426). Nothing under `src/` changed for it, and the installed engine is bundled from `src/server/main.ts` alone.
- **The Rust engine reads it only in the build of the tests.** Its reader, `src/engine/src/stand_ins.rs` (#424), is behind the cargo feature `stand-ins`, which only `npm run test:rust` turns on. The test below looks at a build without it.
- `tests/engine-start.test.mjs` holds both: the product's own start with a stand-in address set still goes to the real one (where the test refuses the connection), and what is built has no trace of the setting.
- **Tests that ask a class or a function stay as they are.** They do not speak HTTP; their expectations move with the part they test.

## Consequences

- Starting an engine takes a good half second on Windows, most of it Node. `tests/server-routes.test.mjs` and most of `tests/account-command.test.mjs` share one; the others need a fresh data folder.
- The tests no longer reach into the engine's memory. Where one looked at an abort signal or a list of calls, the stand-in writes it to a file.

## Rejected

- **A switch in the product for tests**, also one that needs a second variable or a debug build of the same entry: it would be one mistake away from an installed engine.
- **Real stand-in programs for `winget`, PowerShell and the rest of the pretend PC.** The install tests would check scripts of ours that imitate them, and need Windows. The pretend PC stays in the Node engine under test; what replaces it for Rust is decided with the setup part.
