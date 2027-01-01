# ADR-063 The facts of the setup are files of their own

Status: accepted, 2026-12-31 (#443, part of #389). Replaces what ADR-059 and ADR-061 say of where the Rust engine takes these facts from. Its second reader, for the Node engine, is gone since ADR-064.

## Context

The catalog with its texts, the pinned versions and hashes, the PowerShell scripts, the allowed hosts and the lists of what earlier versions left behind were TypeScript of the Node engine. `build.rs` started Node to take them over. So the Rust engine could not be built without the engine that it replaces, and that one could not be deleted.

## Decision

- **`setup-manifest/` holds them**, beside `setup-content/`: the engine ships both and owns neither. Its README says which file says what. The files are cut as the engine asks for them, so `facts["check"]["downloads"]` is `downloads` in `check.jsonc`.
- **JSON with whole lines of comments (`.jsonc`).** Most of these facts have a reason that the next person needs, and the cleanup dates (PLAN 4) must stand beside what they are about. Taking such lines out is one line of code, and Prettier formats the files.
- **Scripts are files (`scripts/*.ps1`, `*.py`)**, which an editor colours and a person can read. They become the one line that PowerShell gets as its command.
- **`{name}` takes a value from `pins.jsonc` or `values.jsonc`**, so that a version, a folder or a list of arguments is written once. Nothing else: no conditions, no loops, no functions. An item is written out even when another looks like it. That makes the catalog longer than the TypeScript was, and each item can be read and changed alone.
- **Two small readers, no third copy.** `build.rs` fills the names in and puts the result into the engine, without Node; `src/core/setup-manifest.ts` does the same when the Node engine starts, and goes with it. What a check needs of `setup-content/` (the rules, the settings, the hashes of the files of each skill) `build.rs` works out itself.
- **The page has the types.** What it needs to know of the catalog and of the answers is in `src/ui/setup/setup-types.ts` and `src/ui/shared/providers.ts`. They were the Node engine's; that one now takes them from the page until it goes.

The change was shown to be none: the facts that the Rust engine got before and after are equal, value for value, for Windows, macOS and other systems. Only the patterns of the download hosts are written without the `\` before `/` that JavaScript puts there; they match the same.

The TypeScript compiler no longer checks the form of the catalog. The tests of the setup do: they read it (`tests/setup-manifest.test.mjs`), and check and install its items on a pretend computer.

## Rejected

- **Plain JSON without names**: a version or a folder would stand in up to a dozen places.
- **TOML or YAML**: a parser more for both engines, and the steps are lists within objects within lists, which TOML writes badly.
- **Rust source as the home**: the Node engine could not read it, and the facts would be some engine's code again.
- **Keeping the TypeScript as a data file only**: building the engine would need Node for good.
