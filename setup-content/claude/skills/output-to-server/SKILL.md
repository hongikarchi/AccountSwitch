---
name: output-to-server
description: Output to Server. Uploads a project's changed result files (models, drawings, PDFs, renders, HTML pages, spreadsheets) to a shared file server, as a table in the project says, with dated names (YYMMDD_), no overwrite, earlier versions moved into an old folder, and a record of every upload. scripts/upload.py lists first and copies only on `go`. Use when the user asks 서버에 올려, NAS 업로드, 결과물 올리기, 회사 서버에 저장, or to put results on a shared folder or file server.
---

# Output to Server

Copies result files from a project to a file server (a shared network folder) by a table of what goes where.
Nothing is overwritten, and only the project's own generated files are ever moved.

## The table

One YAML file in the project (not in this skill folder). Start from `examples/server.yaml`, which lists every key. It holds:

- the server root, kept out of git: in `server.local.yaml` beside the table, in an environment variable named by `root_env`, or given as `--root`;
- `base` (where source paths start) and `state` (the upload record, inside the project and out of git);
- `items`: each a source path or glob, a destination folder, the name after `YYMMDD_`, and options (`old`, `person`, `once`, `date: file`, `readme`);
- `keep`: server files that never move, and `locks`: lock-file patterns that mean a file is open in a program.

A deck or a document page made as HTML goes up as its one packed HTML file: the item names that file, never the page's folder, which holds the design system's files and a hundred and more fonts.

If the project has no table, look in its CLAUDE.md for where results go, write the table with the user, and confirm each destination folder before the first upload.

## Run

```
uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/upload.py" --config <table>
uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/upload.py" --config <table> go
uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/upload.py" --config <table> go <id or path part> ...
```

1. **List.** Run it bare. It prints each file that is new or changed since its last upload, its destination folder and server name, new folders, what would move to `old`, and what is skipped (open in a program, `once` already there). It copies nothing.
2. **Ask.** Show the list and the destination to the user in plain words. If it says nothing to upload, say so in one line.
3. **Copy, on the user's word only.** Run `go` (or `go <id>` for part of the list). Each file is copied as `.partial`, checked by size and sha256, then renamed. Earlier versions move to `old` only after the new file is up and checked.
4. **README.** When the run prints a README to update, read that README on the server first and add or correct one plain line per new kind of file, in the README's own language and form.
5. **Report.** What went where, what moved to `old`, and what was left in place and why (a file open in a program: ask the user to close it and run again).

## Names

- `YYMMDD_<name><ext>`, the upload day; with `date: file`, the day the file was last saved.
- A second upload on one day takes `_b`, then `_c`, so a name is never reused.
- A `person` copy (`YYMMDD_<name>_edit`) is the one people edit on the server; it never moves.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Overwrite a file on the server. The script stops instead.
- Move, rename or delete files the table does not name as earlier versions of its own items, or files matching `keep`, or people's copies, or files open in a program.
- Reorganise the server's folders, or tidy other people's folders. Name what looks wrong to the user instead.
- Upload working files (scene files, logs, caches, frames, scratch) unless the table lists them.
- Upload fees, contracts or files the project keeps private, even if a glob would catch them.
- Write a server path into a tracked file.
