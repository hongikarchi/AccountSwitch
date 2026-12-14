## 1. Scope

0.3.0 adds, on Windows:

| | Feature | Section |
|---|---|---|
| A | Setup wizard: check this PC, install what is missing, step by step | 3 |
| B | "Paseo 열기" and "터미널 열기": pick a folder, open it in Paseo or in `cmd` running the CLI | 4 |
| C | Black-and-white redesign of every screen, animated theme toggle | 5, `DESIGN.md` |
| D | Logo, app and tray icons | 6, `DESIGN.md` §8 |
| E | Ship the unreleased 0.2.2 fixes | 7 |
| F | 키: API keys and data-site logins for skills, encrypted per user (#151, #152, ADR-026); GitHub 연결 through gh's own sign-in (#165, ADR-027) | 8 |

macOS keeps the account features. Since #30 it also has the 설치 tab, with the items of the catalog that apply to `darwin`: the AI work settings (3.11) and, since #31, the base programs, Claude Code, Codex CLI and Paseo, installed the Mac way (3.12). The Rhino, Blender and ZWCAD groups are Windows-only. The launcher stays hidden there (`navigator.userAgent` contains `Mac OS X`, or the engine reports `platform !== 'win32'`). The redesign applies to both.

Out of 0.3.0: CAD (AutoCAD; ZWCAD came with #8, ADR-004), Claude plugins, skills, `settings.json` templates, GitHub CLI, browser extensions, VS Code. Skills, `settings.json` and rules came with #30 (3.11).
