---
name: design-system
description: Manages web design systems. 포인트 색 바꿔줘, 글자 크기 키워줘, 간격 바꿔줘, 모습 바꿔줘, 부품 추가해줘, 프리셋 적용해줘, 디자인 시스템 연결해줘, 코드에서 색 찾아줘. Connect a web project to Design System, inspect or change its colours, sizes, spacing and parts, apply a preset, turn scattered code values into shared values or export Figma variables.
---

# Design System

The program reads a project's design system from its folder and writes changes into its code. Its tools are the MCP server `design-system` (`mcp__design-system__<tool>`). In a connected project use them instead of editing the value files by hand: one call keeps the CSS, its `tokens.ts` and the records in step, and the user sees the change on the program's screen too.

## Before the first call

Call `list_projects`. When that does not work, look at the repository's `.mcp.json` (Claude) or `.codex/config.toml` (Codex):

| What you find | Do |
|---|---|
| The file names `design-system`, but the tools are missing or do not answer | check the tray first. Follow `app-control` under "When a program does not connect". If stopped, ask the user to start **Design System** and wait. Do not start it yourself, and do not edit the value files instead |
| The file does not name it | this agent is not connected. Ask the user whether this project uses the program. Yes: add `design-system` with the `app-control` skill. Follow step 3 of "Connect a project" for either connection method. No: this skill does not apply, and the project's own rules say how its look is changed |
| The program is not on this PC | it is installed from https://github.com/hongikarchi/design-system/releases/latest; the user does that |

Then, in the list:

- **The project is not there:** say which folder you will link, then `create_project` with its whole path. `part_required` lists the repository's web parts: ask which one when the task does not say. The list is the program's own; nothing in the folder changes.
- **`missing: true`:** the folder is gone. Tell the user; do not unlink it (`delete_project`) unless they ask.
- **You are in a worktree:** it is a folder of its own. Link and change the folder you work in, not the main checkout, and look at `branch` before a write.

## Which tool

| To | Call |
|---|---|
| see a project at a glance | `get_project`: check `preset.problem` before `preset.update`. For `preset.problem.code` = `preset_version_unknown`, say you cannot tell whether a newer version exists, never "up to date" |
| find the value behind a colour, a size or a gap | `list_values`, then follow `refs` to the value that holds the literal |
| change values | `update_value`, all changes of one request in one call; `theme` for a theme's own value |
| add a value | `create_value`; the name has its group's word in it (`--color-…`, `--space-…`) |
| remove a value or a part | `delete_value`, `delete_part` |
| see the parts and who uses them | `list_parts` |
| add a part from the preset | `list_presets`, `get_preset`, then `create_part`. A project without React takes the files as [`docs/ui.md`, "Taking one part"](https://github.com/hongikarchi/design-system/blob/main/docs/ui.md#taking-one-part) in the design-system repository says |
| bring the preset's newer version | `update_design_system`, when `get_project` says `preset.update`. Only selected files and their dependencies update. Tell each `needed_files` note (extra files and what needs them) as step 2 of "Every write takes two calls" says. What the project changed itself stays (`kept`): show it |
| give a project without a design system one | `create_design_system`, with the preset or empty |
| put a look on the project's page (dark, neobrutalism, …), or take it off | `update_look` with `look`: a look's name, or `default` for none. It sets one attribute in the root `index.html` and brings what the look needs. `get_project` says the look of now (`look`); `look_not_found` lists the names there are |
| say where a project's values and parts lie | `update_project_map`; it replaces the whole map, so begin from the one `get_project` gives |
| find colours and sizes written in the code | `list_code_values`, `list_code_parts`. An entry marked `in_script` was found in a script outside its styles, a guess by its form: list those apart and let the user choose |
| put the values into Figma | `get_figma_variables`, then write them with the Figma connection (below) |
| read a file of a change that the preview left out | `get_preview` with the `project` and `preview` ids: without `path` the files, with a folder the files in it, with a file its diff, a page at a time (`from` is the `next` of the page before) |
| see what was changed since the program opened | `list_activity` |

**Figma.** `get_figma_variables` writes nothing into Figma. A variable with an `alias` is written as a reference to the variable of that name, not as a copied value. Which Figma file it goes into: the project's notes, else ask the user.

## Scattered values in code

For `create_values_from_code` and `undo_write`, tell users on older versions to update Design System to 0.8.0 or later. Undoing `update_design_system` needs 0.11.0 or later. `update_look` needs 0.28.0 or later.

Start with `list_code_values` for usage counts (`use`), suggested `name` and similar entries (`near`). Prefer `create_values_from_code` over repeated `create_value` calls. One preview and one write add the chosen values, create the design system if missing and replace eligible uses in code.

- Pass the `project` id and a nonempty `values` array. Each item needs the entry's `kind` (`color`, `type` or `space`), exact `value`, `name` starting with `--` and `group`.
- Merging unequal values changes the look. Include in each item's optional `merge` array only the same-kind `near` value strings the user chose to merge. Tell `from_code.shifts` (before, after, name and use count) as step 2 below says.
- At the top level, `leave_out` optionally lists file paths to leave untouched. Pass `file` when a target value file must be chosen.

## Every write takes two calls

`create_project` and `delete_project` change only the program's own list. Every other write goes like this:

1. Call the tool with `dry_run: true`. Nothing is written.
2. **Show the result in the conversation before the next call.** The user does not see what a tool returns, and a longer text between two calls reaches them only as a summary. So keep this message tiny:
   - Up to about three changed lines: one short line (the file and the branch), then a `diff` block with only the `-` and `+` lines, without file header, `@@` or unchanged lines.
   - More than that, or any `needed_files` or `from_code.shifts`: one short sentence with the number of files or values, and that the whole diff is on Design System's 활동 screen.

   Everything else goes in the message after the write: the whole diff if it was not shown yet, `needed_files` or `from_code.shifts`, `also`, the `notes`, and the files with changes not yet committed. For a change that comes as a summary, give the counts in `total`, the files by name or folder, and what `left_out` says is missing. Read a left-out file with `get_preview` before the write when it is a changed file of the project's own, or when the user asks about it.
3. Call the same tool with the same input and the `preview` id. It writes exactly that change. A preview holds for 10 minutes.

The order is always preview, message, write, also when the tools are allowed in advance and nobody has to say yes. A write without that message before it is a mistake, and telling it afterwards does not mend it. The message is required, waiting is not: whether to wait for a yes is the user's permission mode, so without a question from it go on to the write in the same turn. When the diff shows more than was asked for, stop and ask.

After writing, say which files changed. The program does not commit: branch, commit and pull request follow the project's own rules. Use git to undo writes. Before confirming `delete_part`, flag any file git cannot restore.

Only `create_values_from_code`, `update_design_system` and `update_look` also support `undo_write`. Preview and write with the `project` id and `write` (the id of the written entry) to restore all its files. This works for 24 hours, at most until the program exits, and is refused if any file has changed since.

## When a call is refused

The answer has a `code`, a sentence, `list` (what the sentence names) and `next` (the tools to call).

| Code | Do |
|---|---|
| `preview_stale`, `preview_unknown` | make the preview again and show the new diff; it may differ from the one shown before |
| `in_use` | `delete_part` also counts pages loading the part by its built URL. Tell what uses it (`list`); change those first only if the user wants it |
| `no_layout` | the project has no design system yet: offer `create_values_from_code` for scattered values, `create_design_system` for a fresh start, or a map when its values already live in CSS elsewhere. Do not choose for the user |
| `older_version` | the part needs the preset's newer version: offer `update_design_system`, which is a change of its own |
| `file_required` | choose the file from `list` by what it holds; ask when it is not clear |
| `invalid_value` | fix the value (a size needs its unit, a colour must be one) |
| `page_by_hand` | nothing was written: the program cannot be sure of the page (`reason`). Tell the user what to write by hand: `data-theme="<look>"` on the `<html>` tag of the page, or where the template fills that tag in; for `no_page` say that there is no `index.html` at the root |
| `unreadable_file` | show the file and the line; mend it only when asked |
| `outside_project` | stop. Do not write that file another way |

Any other code: follow the sentence and `next`. Never get round a refusal by editing the file yourself.
