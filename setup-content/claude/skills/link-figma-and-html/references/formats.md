# File formats

All files below live in the project, next to its config (`state_dir` and `out_dir` are relative to the config file). None of them goes into the skill folder; the tool refuses a config whose folders point there.

| File | Where | In git | What it holds |
|---|---|---|---|
| config | the project, passed with `--config` (or `figma-link.yaml` in the working folder) | yes | file key, pages, documents, folders; `examples/config.yaml` |
| `lead.yaml` | `state_dir` | yes | the switch; `examples/lead.yaml` |
| `changes.jsonl` | `state_dir` | yes | the change log, one JSON object a line; `examples/changes.jsonl` |
| `native.yaml` | `state_dir`, optional | yes | frames made directly in Figma with no HTML page |
| `<doc>.snapshot.json` | `state_dir` | yes | the last record of each frame's text layers and layout hash |
| `edit.js`, `read.js`, `read.json` | `out_dir/<doc>/` | no | scripts for `use_figma` and the saved return |

## lead.yaml

```yaml
lead: figma          # figma or html
since: 2026-01-15
reason: "..."
```

A file that says `lead: web` (the older name) is read as `html`.

## changes.jsonl

One row per change:

| Field | Value |
|---|---|
| `t` | time of the row, from the clock, `YYYY-MM-DDTHH:MM:SS` |
| `doc` | the document, as named in the config |
| `frame` | the frame's full name in Figma |
| `layer` | the layer's name, or null for a frame-wide change |
| `kind` | `text`, `layout`, `picture` or `frame` |
| `old`, `new` | the text before and after (null where it does not apply: a new layer has `old: null`, a removed one `new: null`) |
| `key` | where the text lives in the HTML source, when the project knows it; else null |
| `html` | `todo` while the HTML still has to follow, `done` once applied, `no` when the user left it out |
| `note` | what moved, or why |
| `at` | only in rows of `html-to-figma`, which keeps the changes people make on its uploaded screens in this log: the layer, the screen and the property (its `references/changes-back.md`) |

The field was called `web` in the tool this skill came from. The skill writes `html`; rows that still carry `web` are read as `html`, and `done` marks them in the field they have.

## native.yaml

```yaml
report:                  # the document
  - page: Pages          # the Figma page
    frames:
      - {name: "12 Section"}
```

`catchup` counts these frames. The skill does not read their contents.

## <doc>.snapshot.json

Written by `record`; do not edit by hand.

```json
{"doc": "report", "recorded": "2026-01-15T10:42:09",
 "frames": {"04": {"name": "04 Site plan", "id": "<node id>", "layout": "1x3k9q",
                   "texts": {"<node id>": {"name": "lead", "text": "The site faces south and east."}}}}}
```

Text layers are keyed by node id, since hand-made frames often repeat layer names. A layer that is deleted and drawn again gets a new id: it shows as one removed and one new layer. The layout hash covers the frame's direct children: kind, place, size (text by place only, so new words do not count as layout), picture hashes and visibility.

`last_read` is a hash of the last read recorded, so the same read is not recorded twice.

The read returned by the scripts holds `frames` (key, name, id), `changed`, `added` and `removed` text layers compared with the snapshot, `layout` (a hash per frame), `missingFrames`, `dups` (places with more than one frame), and from `edit.js` also `edited`: `[frame key, id, layer name, text before the call, text after]` for each text layer the call changed. Save the object `use_figma` returns as it is; a wrapper `{"result": {...}}` is also read.

`read.js` and `edit.js` carry a hash of each recorded text (FNV-1a over UTF-16 code units, base 36, the same in Python and in the script), so Figma returns only text layers that differ, are new or are gone. This keeps the return small on heavy pages.
