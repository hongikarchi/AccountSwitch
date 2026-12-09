---
name: link-figma-and-html
description: Link Figma and HTML. Keeps one document in two media, Figma frames for print and an HTML page for the screen, with a switch that says which side leads now. While Figma leads, an edit goes straight into the named Figma layers in one use_figma call and is written to a change log; the HTML follows later at a catch-up that lists the open rows by frame and marks them done. While HTML leads, Figma edits are read and compared with the last record, the source is changed, the page is rebuilt by the project's own build and the frames are exported and checked. The skill holds the switch, the change log, the edit and read scripts for Figma and the comparison; each project supplies its config and, for a full two-way sync, its HTML build and element-to-layer map. Use when a document lives both in Figma and as HTML, or for 피그마 반영, 피그마에만, 피그마 우선, 웹은 나중에, 웹 따라잡기, 피그마에서 가져오기, HTML과 맞추기.
---

# Link Figma and HTML

One document in two media: Figma frames (print) and an HTML page (screen). The skill keeps track of which side leads, what changed in Figma, and what the HTML still has to follow.

The tool is one file, `scripts/figma_link.py`. Run it as

```
uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/figma_link.py" <cmd> --config <project config> [options]
```

With no command it prints the commands. Each `.js` it writes is pasted as it is into the Figma MCP tool `use_figma`. Load the `figma-use` skill before every `use_figma` call.

## What the project provides

- A config (copy `examples/config.yaml`): the Figma file key and page, the documents, `state_dir` for the state files (in git) and `out_dir` for the scripts and reads (out of git). Paths are relative to the config. Nothing is written into the skill folder.
- For a full two-way sync, the HTML side: a build command, stable ids on HTML elements, a map from ids to Figma layers, an export of frames to compare. What these are and what the source project did: `references/html-side.md`.

File formats (switch, change log, snapshot, frames made only in Figma): `references/formats.md`. The full procedure: `references/procedure.md`.

## The switch

`<state_dir>/lead.yaml` holds `lead: figma` or `lead: html`, `since` and a reason. Read it first with `lead`. Only the user changes it (`lead --set html --reason "..."`).

## One edit while Figma leads

1. `edit --doc D --frames 04` writes `edit.js` for the frames the edit touches. Frames are found by the first word of their name (or the whole name, `frame_key: name`).
2. Write the change at `EDIT HERE`: `setText(L('04', 'layer name'), 'new text')` for words; set `x`, `y`, sizes or fills directly for layout.
3. Run it with `use_figma`. One call makes the change and returns a compact read of those frames. Save the return as `<out_dir>/D/read.json`.
4. `record --doc D` (add `--layout "what moved"` for a layout or picture change; without it a moved layout is only pointed out). Text changes go into `changes.jsonl` with `html: todo`; the snapshot takes the new state. The same read is not recorded twice.
5. Check the frame by picture (`get_screenshot`).

No HTML build, no export, no frame rebuild. A change made by hand in Figma goes in with `log --doc D --frame "04 ..." --layer ... --kind text|layout|picture|frame --old ... --new ... --note ...`. The time of a row is read from the clock.

## One edit while HTML leads

1. `read --doc D`, run `read.js`, save `read.json`, `pull`: what changed in Figma since the last record. `pull` sees Figma's side only; finding a text changed in both Figma and the source needs the project's map (`references/html-side.md`). When both changed, ask the user which wins. Layout and picture changes are listed for the user.
2. Change the source, run the project's build, look at the changed screens.
3. Export to Figma with the project's HTML side; rebuild only frames whose layers changed and that have no Figma edits.
4. `read`, run it, `record --baseline`, and check the frames by picture.

## The catch-up

When the HTML is to follow Figma:

1. `catchup --doc D`: the open rows grouped by frame, each with its line number.
2. `read`, run it, `pull`, then `record`: anything changed in Figma that was not logged becomes rows too.
3. Apply the rows in the source (or ask the user which ones the HTML takes), build, export, check.
4. `done 12,13,17`, or `done --doc D --frame "04 ..."`.

## The HTML is for publishing

The HTML side exists to go on the web, so its media are made light before a build is published: pictures as WebP in a small and a large version, videos as a poster, a short preview and a full version, loaded small first and large only when opened. That is the `media-to-web` skill; run it on the page's originals whenever a picture or video of the page changes, and have the build take file names and sizes from its `manifest.json`. A picture swapped in Figma (a `picture` row in the change log) is not done on the HTML side until its web versions are made.

## Working in the shared file

- One page at a time, and only what the request names.
- Read a node again right before changing it. One place can hold two frames; the scripts use the visible one and list the others in `dups`.
- The user's notes, red marks and sketches are never deleted or moved. Working from notes on the canvas is the `prompt-in-figma` skill.
- Layers we made and replaced are deleted, not hidden. Layers a person made are changed only as far as asked.
- Check by picture, not by the script's return; enlarge small type in a scratch frame and remove it in the same step.
- A heavy page (thousands of vectors) is changed one per call, in slices that can be run again.

## What is not covered

Building frames from the HTML page, exporting source changes to Figma, and writing Figma's words back into the source. These depend on how a project builds its page; `references/html-side.md` says what the project has to supply.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Write state files or outputs into the skill folder.
- Rebuild a frame people arranged by hand unless the user names it.
- Pick a side when a text changed in both; ask.
- Edit the generated head of `edit.js` or `read.js`; change the config or the tool and write it again.
- Pipe code to `python -`. Bash heredocs with Korean text fail: write a file and run it with `PYTHONIOENCODING=utf-8 python -X utf8 <file>`.
