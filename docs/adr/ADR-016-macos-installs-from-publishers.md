# ADR-016 macOS installs come straight from each publisher, into the user's own folders

Status: accepted, 2026-12-10 (#31, SPEC 3.12). Follows ADR-002.

## Context

- The 설치 tab on macOS had only the AI work settings. The Windows items use winget, the registry and Windows paths, so none of them ran there.
- On Windows the first choice is winget, a package manager that ships with the system. macOS ships none. Homebrew is the usual one, but it is a third party to every program here, it needs its own install (with a password on a fresh Mac), and it would put a second party between the user and each publisher.
- An app opened from Finder does not get the shell's PATH, and macOS has no registry to read the user's PATH from.
- Supported Macs: Apple silicon, macOS 13 or newer.

## Decision

- **No Homebrew** (user, 2026-12-10). Each program comes from its publisher's own host, under the rules ADR-002 and SPEC 3.3 already set: the SHA-256 the publisher states is checked before anything of a download is used, the host list is enforced on every redirect, and the newest release installs by default.
- **User scope, no password.** Programs go to `~/.local/bin`, Node to `~/.local/node`, Paseo to `~/Applications`. Nothing is written outside the home folder.
- **A program that is already there stays**, wherever it came from, Homebrew included. The check looks on PATH before the wizard's own folders.
- Per item:

  | Item | Way | Why this way |
  |---|---|---|
  | Git | `xcode-select --install`, then the user presses 설치 in Apple's window | Git has no installer of its own for macOS; Apple's Command Line Tools carry it. `/usr/bin/git` is a stub until then, and running it opens that window, so the check asks `xcode-select -p` first and never runs the stub. |
  | GitHub CLI | the release zip of cli/cli | The other asset, a `.pkg`, installs for all users and asks for a password. |
  | Node.js | the LTS tarball from nodejs.org, whole, as `~/.local/node` | The `.pkg` asks for a password. Kept whole so npm sits where Node expects it. |
  | uv | its install script, with `UV_NO_MODIFY_PATH=1` | As on Windows. The flag leaves the shell profile to one writer. |
  | Python 3.13 | `uv python install 3.13` | python.org has only a `.pkg` that asks for a password. Only `python3.13` is added; `python3` keeps meaning what it meant. |
  | Python packages | `uv pip install --python <python3.13> --break-system-packages` | A Python managed by uv or Homebrew refuses a plain `pip install` (PEP 668) and may have no pip. The check asks the interpreter (`importlib.metadata`) so it needs no pip either. |
  | Claude Code | `claude.ai/install.sh`, inside the account lock | As on Windows. |
  | Codex CLI | `npm install -g --prefix ~/.local` | The prefix of a Node from a `.pkg` is `/usr/local`, which asks for a password. |
  | Paseo | the release disk image; `Paseo.app` copied to `~/Applications` | `/Applications` cannot be written by a standard account. |

- **The engine's PATH** is the PATH it started with (the login shell's, given by the Mac window) followed by the install folders it lacks, set in memory before every check and after every install. No shell is started for it: a shell's start-up files are slow, print, and are the user's.
- **New terminals** find the folders through one marked block in the shell profile (`~/.zshrc`, or the file bash reads). Only the wizard writes it; a folder already on the login PATH is not added; the folders are appended to `$PATH`, not put in front. The edit follows the file rules of SPEC 3.8.
- **One catalog.** A macOS item shares its id, label and group with the Windows item and carries its own check, install and dependencies (`mac` in the manifest), so the page, the runner and 전체 설치 need no macOS code.
- **Quitting during a run** asks first in the Mac window too, through the same `setup-running` marker.

## Consequences

- A fresh Mac is set up with no password and no package manager. The one thing the wizard cannot finish is Git: the user presses 설치 in Apple's window and waits for it.
- Nothing installed here updates itself through the wizard (as on Windows, #27). uv, Claude Code and Paseo update themselves; Node and gh stay at the installed release.
- Appending to `$PATH` means an older program of the same name earlier on PATH keeps winning. The check then reports 버전 다름, which is the truth for the terminal as well.
- A Codex CLI installed here lives under `~/.local`, not under the prefix of the Node that runs it. A later `npm install -g @openai/codex` by hand goes to that Node's prefix and makes a second copy.
- `pyproj` and `rhino3dm` have Apple silicon wheels for macOS 14 or newer only, so two package items can fail on macOS 13.
- The Rhino and Blender groups are not part of this decision. They stay Windows-only until they are measured on a Mac that has both; the manifest leaves room for their `mac` entries.
- Not yet run for real: every step has run against fakes only, and the read-only checks on one development Mac. The first real install run is the user's (PLAN §2).
