# AccountSwitch specification

What the app does. Values marked **verify** are believed correct but must be confirmed during implementation; replace the mark with the measured fact.

This file is the index: the text is in `docs/spec/`, one file per chapter, and one per section for chapter 3 (the setup wizard). Section numbers never change, since code, decisions and issues cite them ("SPEC 3.3"): find the number here and read that file only. A change of behavior goes into the file of its section; a new section takes the next free number, a file or a place in its chapter's file, and a row here.

| SPEC | What | File |
|---|---|---|
| 1 | Scope | [01-scope.md](spec/01-scope.md) |
| 2, 2.1 to 2.7 | Behavior that must not change: Accounts and the switch; Auto switch; Usage; Install, update, removal; Programs, server and settings; Accounts from a terminal (#361); Sending the use to one's own page (#362) | [02-unchanged-behavior.md](spec/02-unchanged-behavior.md) |
| 3.1 | Entry and navigation | [03-01-entry-and-navigation.md](spec/03-01-entry-and-navigation.md) |
| 3.2 | Modes | [03-02-modes.md](spec/03-02-modes.md) |
| 3.3 | Item catalog (setup manifest) | [03-03-item-catalog.md](spec/03-03-item-catalog.md) |
| 3.4 | Engine | [03-04-engine.md](spec/03-04-engine.md) |
| 3.5 | PATH and environment | [03-05-path-and-environment.md](spec/03-05-path-and-environment.md) |
| 3.6 | Elevation | [03-06-elevation.md](spec/03-06-elevation.md) |
| 3.7 | Writes to the Claude config | [03-07-claude-config-writes.md](spec/03-07-claude-config-writes.md) |
| 3.8 | Rhino settings (accepted 2026-11-06) | [03-08-rhino-settings.md](spec/03-08-rhino-settings.md) |
| 3.9 | `setup-state.json` | [03-09-setup-state.md](spec/03-09-setup-state.md) |
| 3.10 | A Claude Code update that stopped midway (#22) | [03-10-stopped-claude-update.md](spec/03-10-stopped-claude-update.md) |
| 3.11 | AI work settings (#30) | [03-11-ai-settings.md](spec/03-11-ai-settings.md) |
| 3.12 | Programs on macOS (#31) | [03-12-macos-programs.md](spec/03-12-macos-programs.md) |
| 3.13 | Updates of installed programs (#27) | [03-13-updates.md](spec/03-13-updates.md) |
| 4, 4.1 | Launcher: Paseo 열기 (#45) | [04-launcher.md](spec/04-launcher.md) |
| 5 | Redesign | [05-redesign.md](spec/05-redesign.md) |
| 6 | Logo and icons | [06-logo-and-icons.md](spec/06-logo-and-icons.md) |
| 7 | Release 0.3.0 | [07-release.md](spec/07-release.md) |
| 8, 8.1 to 8.7 | Keys and site logins (#151, #152): Entries; The file; Engine; Reading, for skills; Screen; GitHub 연결 (#165); Cloudflare 연결 and Vercel 연결 (#169, #170) | [08-keys-and-site-logins.md](spec/08-keys-and-site-logins.md) |
