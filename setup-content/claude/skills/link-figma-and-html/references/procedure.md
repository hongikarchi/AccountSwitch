# Procedure

The tool is `scripts/figma_link.py`. Every command below runs as

```
uv run --no-project --with pyyaml python -X utf8 "<skill dir>/scripts/figma_link.py" <cmd> --config <project config> [options]
```

Each `.js` it writes is run with the Figma MCP tool `use_figma` on the project's file, pasted as it is. Load the `figma-use` skill before every `use_figma` call, and open a session on the file (`create_session`) first. Never edit the generated head of a script; fix the tool or the config and write it again.

## The switch

`<state_dir>/lead.yaml` says which side leads now: `lead: figma` or `lead: html`, with `since` and a reason. Read it before any edit (`lead`). Changing it is the user's decision; `lead --set html --reason "..."` writes it with today's date.

| Lead | Where an edit goes | When the other side follows |
|---|---|---|
| `figma` | straight into the Figma frames, one call per edit, logged | the HTML follows at the catch-up |
| `html` | into the source; the page is rebuilt and the frames are exported | at once, in the same run |

## One edit while Figma leads

1. `edit --doc D --frames 04` (the frames the edit touches). It writes `<out_dir>/D/edit.js`: the frames found by key, the helpers `F['04']`, `L('04', 'layer name')`, `setText(node, text)`, an `EDIT HERE` place, and a compact read after it.
2. Write the change at `EDIT HERE`: `setText` for words; `x`, `y`, `resize`, fills directly for layout.
3. Run `edit.js` with `use_figma`. One call changes the layers and returns the read. Save the return as `<out_dir>/D/read.json`.
4. `record --doc D`, with `--layout "what moved"` when the edit moved layers or changed pictures. Each text change becomes a row with `html: todo`; the snapshot takes the new state. A layout row is written only with `--layout`: a text edit inside a group or an auto-layout frame also changes the frame's layout hash, so without a note `record` only names the frames whose layout moved. The same read is refused a second time.
5. Look at the frame with `get_screenshot` before reporting.

No HTML build, no export, no frame rebuild. A frame people arranged by hand is never rebuilt from the HTML unless the user names it.

A change made in Figma without `edit.js` (by hand, or with a plain `use_figma` script) is logged with `log --doc D --frame "04 Site plan" --layer lead --kind text --old "..." --new "..." --note "..."`. `kind` is `text`, `layout`, `picture` or `frame`.

`edit.js` keeps every text of the named frames from before the edit and returns what the call changed (`edited`), so the edit is logged even on a frame read for the first time. Apart from that, the first time a frame is read `record` takes it as it is and writes no rows. To take frames as they are on purpose (after a rebuild, or when starting on a document), run `read --frames ...`, run `read.js`, then `record --baseline`.

Measured on the source project: one text edit in the HTML-first order took 3 Figma calls, a build and an export, 3 to 5 minutes; Figma first took 1 call of about 3,400 characters and about 30 seconds.

## One edit while HTML leads

This needs the project's HTML side (`html-side.md`). The order:

1. Import first: `read`, run `read.js`, `pull`. Text changed in Figma goes into the source. `pull` sees only Figma's side; to find a text that also changed in the source since the last export, the project's map has to hold each layer's source key and exported text (`html-side.md`). When a text changed on both sides, stop and ask the user which wins. Layout and picture changes made in Figma are listed to the user, not applied; the user says whether the HTML follows.
2. Make the change in the source.
3. Build the page (the project's build command) and look at the changed screens in a browser.
4. Export to Figma: update text layers in place; rebuild only frames whose layers changed in the source and that have no edits in Figma.
5. `read`, run it, `record --baseline`, so the next import compares with what was just exported. Check the frames by picture.

## The catch-up

When the user sets `lead: html` again, or asks for the HTML to follow:

1. `catchup --doc D`: the open rows, grouped by frame, each with its line number in `changes.jsonl`. It also counts frames listed in `native.yaml` (frames made directly in Figma with no HTML page).
2. `read` (all frames of the snapshot), run it, `pull`, then `record`: text changed in Figma since the last record that was not logged becomes rows with line numbers, so `done` can close them.
3. Apply the open rows in the source, or ask the user which ones the HTML takes. Make HTML pages for the native frames the user wants on screen.
4. Build, look at the changed screens, export as in "One edit while HTML leads": with the source caught up, nothing should need a rebuild.
5. `done 12,13,17` (line numbers from step 1), or `done --doc D --frame "04 Site plan"` for all open rows of a frame.

## Working in the shared file

Other people edit the same file while we do.

- One page at a time, and only what the request names. A change over many pages at once is made only when the user asks for it in those words.
- Read a node again right before changing it. Ids, places and even the frame of a page change under us; one place can hold two frames (use the visible one; `edit.js` and `read.js` list such places in `dups`).
- The user's notes, red marks and sketches on the canvas are theirs: never deleted or moved. A note on a page is answered in place: strike the user's text and add a line `-> what was done`. Working from notes on the canvas is the `prompt-in-figma` skill.
- Layers we made and replaced are deleted, not hidden. Layers a person made are changed only as far as asked: when asked to draw something, add it on top and leave their lines.
- Check by picture, not by the script's return. `get_screenshot` does not enlarge: for small type and thin lines copy the part into a scratch frame off the canvas, `rescale(4)`, take the picture, and remove the frame in the same step.
- A heavy page (a CAD plot of many thousand vectors) is changed one per call; bulk changes go in slices that can be run again. A call that passes Figma's time limit keeps nothing; a call stopped midway may have written a part, so read the state before going on.
- Every change goes into the log, with the time read from the clock, never guessed.
