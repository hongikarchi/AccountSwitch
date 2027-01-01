# ADR-061 The checks of the setup are in the Rust engine

Status: accepted, 2026-12-31 (#443, part of #389). Amended ADR-059, whose Node process kept only what installs or writes. Since ADR-062 there is no such process: who writes `setup-state.json` is said there, and what `https::ask_once` did is a part of the downloads. The Node engine and the comparison with it are gone since ADR-064. Where the facts come from is in ADR-063: there is no `setup-facts.mjs` any more.

## Context

The 설치 tab checks when it is opened and after a press. With ADR-059 each check starts two processes of Node: the setup process, which stays for a minute, and in it the one that checks. The user decided that everything goes to Rust (#443). Installing is a later step, so for a while Rust checks and Node installs.

## Decision

- **The Rust engine runs a check itself**, in threads (`src/engine/src/setup/check/`), without a process of its own. ADR-053 made one because V8 keeps the memory a check took. Rust gives it back, and a check inside the engine needs no protocol, and has the lock of SPEC 3.7 and PATH at hand. Installing will need the same checks in the engine too.
- **The rules stay those of `src/core/setup/`**: what is looked at, in which order, with which limits, and every text the page shows. As long as both engines are there, a change of a check is made in both.
- **`AccountSwitch-engine --setup-check`** runs one check, prints `{"report": …}` and ends. It is for comparing the two engines on a computer (`scripts/compare-checks.mjs`), and what the tests start. It asks nobody for the lock of SPEC 3.7, so it is not for use while an account is switched: the script gives Claude Code a copy to write to.

### Who writes `setup-state.json`

A check that is written down (점검만) and an install run both write the file, and each keeps what the other wrote: they read, add and replace. Two processes at once could lose an item.

- **While the Node process is there it is the only writer.** The engine gives it the finished check as one more question (`KEEP`), and it writes between two items of a run. With it comes the PATH that the check found, also when nothing is to be written.
- **Otherwise the engine writes**, and holds what a process would be started under, so none can begin meanwhile. A process that ends before it answered is gone for good, and the engine writes then.
- **The last check belongs to the engine**, and the process does not know it.

A lock file was the other way. It would have to outlive a crash of either side, and Node's part goes with the installs anyway.

### Newer versions and the log

The page asks for newer versions (SPEC 3.13) right after every check, so with that question at Node its process would still start each time. It only reads, so the engine answers it (`check/updates.rs`), and with it `GET /setup/log`.

- **A redirect is followed by hand, with the host list at every step**, as Node does it. `https::ask` follows the redirects of a GET itself, wherever they lead, and stays as it is: the logins and the usage are asked through it. Beside it `https::ask_once` gives a redirect back as the answer, by the same proxy, certificates and time limit. The list is the one of `install-download.ts`: it holds patterns and not functions, so that `setup-facts.mjs` can give it to Rust. When this was decided none of the addresses redirected.
- **A lookup that failed is a line in the log**, which both write by adding whole lines. The engine only writes texts of its own there, so it needs nothing that takes secrets out. The day in the file's name is the local one, which the standard library does not know: `native.rs` asks the system.

### One place for each fact

`scripts/setup-facts.mjs` (ADR-059) gives Rust more of the TypeScript when it is built: beside the catalog also the script that reads the registry, the forms of the connections that earlier versions wrote, the hooks, how publishers name their installers, and the AI work settings. Of a skill's files a check only tells whether they are the same, so the engine holds their SHA-256 and not their text; the rules and the two settings files are there as text. Nothing is copied by hand. Building the engine again after a change of `setup-content/` is seen to by `build.rs`.

### Regular expressions

The manifest finds versions with regular expressions, so Rust needs them as well: `regex-lite`, the small one of the two crates of the Rust project. It knows only ASCII for `\d`, `\w` and `\s`, as JavaScript does for the first two; what it is asked for here has nothing else.

### The same cases for both engines

The tests of the checks give a computer made of functions (`exists`, `readFile`, `run`, …). `tests/helpers/engine/checks.mjs` gives the same functions to the Rust engine: it listens on a port of this computer, starts the engine with `--setup-check`, and answers what the engine would ask the computer. Only a build with the feature `stand-ins` asks (ADR-052). So there is one list of cases, and `npm run test:rust` runs it a second time.

## Rejected

- **A process of its own for a check in Rust, with the lines of ADR-053.** Both sides of the protocol again, for memory that Rust gives back anyway.
- **Asking the Node process for what a check needs.** Then Node would start for every check, which is what this ends.
- **The texts of the skills in the engine.** 3.8 MB more in the program, to compare them.
- **The whole `regex` crate.** It is made for speed and all of Unicode, and adds about a megabyte.
