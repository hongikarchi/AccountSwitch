# ADR-017 The branch prefix lives only in a project

Status: accepted, 2026-12-10 (#83, SPEC 3.11). Amends ADR-008 (the content has no placeholder any more), ADR-014 (no prefix is saved by AI 작업 설정) and ADR-015 (the setup tab shows no branch names).

## Context

- AI 작업 설정 asked for a branch prefix before it could be installed, saved it in `ai-settings.json`, and filled it into the global rules and the `paseo-workflow` skill through the placeholder `{{branchPrefix}}`.
- Since ADR-014 a prefix is chosen per project. The saved one was left with two small jobs: the name offered first for a new project, and the name used where a project names none.
- A prefix differs from project to project, so one per PC is the wrong place for it. And a person with no project yet had to decide a value they could not understand before they could install anything (user, 2026-12-10).

## Decision

- **AI 작업 설정 asks for nothing.** The panel has 방식 and 계획 only (both gone since ADR-024: the row has only 설치), and installs with nothing typed. The field, its validation, the saved value, the `prefix` query and body fields, and the placeholder are removed. The content is written exactly as it is in `setup-content/`.
- **The prefix is the project's** (user, 2026-12-10):

  | Project | Prefix |
  |---|---|
  | Being set up the Paseo way | Asked once. The repository's name is offered first, the user can type another, and for a project shared with other people the firm's name is offered too. Written in the project's `CLAUDE.md` and `paseo.json`, and not asked again |
  | Never set up | The repository's name, without asking |
  | Already names a prefix | That one. Nothing changes for it |
  | Changing it | Only those two files of that project. Branches that already exist keep their names |

  These rules are text in the shipped global rules and in the skill, which holds the details (how a repository's name is written as a prefix, when the firm's name is offered).
- **No migration step for a PC that applied the settings earlier.** Its rule files and skill copy hold the old prefix as plain text, and its `ai-settings.json` holds `branchPrefix`.
  - The files are covered by the existing rule (SPEC 3.11): what AccountSwitch wrote and the user has not changed is 새 버전 and is replaced whole, with a backup. A copy the user changed is 내 것 유지 under 채워 넣기 and 바꾸기 under 바꾸기, as before.
  - The saved `branchPrefix` is not read, and the next write of the file leaves it out. The file's `version` stays 1: an older engine reading a file without the field treats it as "no prefix saved", which is what it is.
- **The check no longer waits for a saved prefix.** Before the first save it plans with 채워 넣기, the default.

Dropped:

- Keeping the field as optional: one more thing to explain, for a value nothing would read.
- A suggestion saved per PC (the firm's name): the firm's name is offered at project setup from what is known there, the organization that owns the repository or what the user says.
- Rewriting the old prefix in place in installed files: the whole-file replace already does it, and a file the user edited must not be touched.

## Consequences

- A PC that applied the settings before this change shows AI 작업 설정 as not installed after the update, with 새 버전 rows, until the user presses 설치 again. That is how every content change arrives (ADR-008).
- Until then, its installed rules still name the old PC-wide prefix as the fallback for projects that name none. Projects that name a prefix are not affected either way.
- A project that was never set up now gets task branches named after its repository instead of after the PC's prefix. Branches made earlier keep their names.
- The engine and the page change together (they ship in one program), so the routes are changed in place: `PUT` refuses a body with `branchPrefix`.
