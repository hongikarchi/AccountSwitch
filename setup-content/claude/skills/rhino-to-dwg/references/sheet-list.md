# The list of a sheet

One file a sheet, `<number>.json`, UTF-8: `{"id": "01", "title": "<the sheet's title>", "items": [...]}`. The project's drawing scripts write it, best from the same calls that draw its PDF, so that both say the same. `scripts/make_example.py` (`lists`) has a small complete set.

All places are paper millimetres from the sheet's upper left corner, y down. Lines go in whole: a dashed line as one line with `dash`, never as strokes. A word goes in as a word, a mark as one entry, never as its lines.

Every entry has `kind`, `layer` (the group of the sheet, which `groups` of the project's file may give one layer) and `part` (what of the building it shows, `""` where it is nothing; `elements` of the project's file gives its office layer).

## Lines

| `kind`   | Fields                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `path`   | `d`: straight pieces only (`M`, `L`, `Z`, absolute); `pen`: the pen's name or null; `fill`: `none`, `#000`, or a grey            |
| `lines`  | `rows`: open polylines, each a list of points; `pen`; `dash`: null or any pattern (the linetype comes from the part)             |
| `circle` | `x`, `y`, `r`, `pen`, `fill`                                                                                                     |
| `arc`    | `c`: the centre; `r`; `a0`, `a1`: degrees counter-clockwise from the right; `pen`; `dash`                                        |
| `group`  | `hint`: what it is (`stool`), the block's name; `items`: its lines. One object: a piece of furniture, a machine, a plant, a door |

- Black areas become outlines, greys become solid hatches. A part of a family that is drawn outside a group is joined with what touches it and still becomes a block.
- Names of parts the scripts know: `axis` and `axis-tail` (lines that end at a bubble), `dim-in` (on a `dim`: an inner dimension), `paper` (a line between the views of a sheet, for the main file alone), `key` (a group: the key map, for the main file alone).

## Words and marks

| `kind`         | Fields                                                                                                                                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`         | `x`, `y` (baseline), `s`, `size` (height of a capital), `anchor`: `start`, `middle`, `end`; `rot`: clockwise degrees                                                                                                                                                                                                                                     |
| `bubble`       | `x`, `y`, `r`, `s`                                                                                                                                                                                                                                                                                                                                       |
| `dim`          | `axis`: `x` or `y`; `a`, `b`: the two ends along it; `at`: the line's place across it; `ext`: how far the witness lines run toward the drawing, signed; `mid`: where the figure stands; `ends`: the two places in the model, mm; `said`: the same as the figure counts them; `s`: the figure. The run stops when the object would measure something else |
| `room`         | `x`, `y` (middle), `s`, `sub`: its area or null                                                                                                                                                                                                                                                                                                          |
| `level`        | on a plan: `x`, `y`, `up`, `down`                                                                                                                                                                                                                                                                                                                        |
| `level-mark`   | on a section or elevation: `x`, `y` (the point on the level line), `name`, `h`, `one`: null for two words, `over` or `under` for both in one                                                                                                                                                                                                             |
| `section-mark` | `x`, `y`, `name`, `sheet`, `look`: `up`, `left`, `down`, `right`; `size`: 1                                                                                                                                                                                                                                                                              |
| `entrance`     | `x`, `y`, `name`, `deg`: the turn, clockwise; `main`: true or false; `note`: null or `[word, x, y]`, where a side entrance's name stands                                                                                                                                                                                                                 |
| `north`        | `x`, `y`, `r`, `vec`: the direction of north on the paper, y down                                                                                                                                                                                                                                                                                        |
| `leader`       | `pts`: from the thing to the shelf's end; `s`: the words, lines divided by `\n`; `side`: `start` (words to the right) or `end`; `head`: `arrow` or `dot`                                                                                                                                                                                                 |
| `title`        | `x`, `y` (the line's left end), `no`, `name`, `scale` (`1/100`)                                                                                                                                                                                                                                                                                          |
| `view`         | a drawing's place on a sheet that holds several, or on a detail sheet: `at`: its upper left corner on the paper; `size`; `u0`, `v1`: the model point there; `k`: the scale's number. A sheet with one drawing at 1/100 needs none                                                                                                                        |

With `site_axes`, each plan cell takes its coordinate system name from the view's `name`, falling back to the title in that cell and then the sheet title. Names must be unique within the file.

## Detail callouts and materials

Both use `area`, an ordered polygon of paper points `[[x, y], ...]` with at least three corners. The writer closes it. Give the whole entry in one view. Its drawing scale is the denominator `k`, even where `annotation_scale` changes the notes.

- `callout` takes `x`, `y` at the mark's centre, strings `top` and `ref` for the two attributes, and `leader`, the points from the outline to the edge of the mark, bends included. Each segment is a LINE without an arrow. The area uses the template linetype nearest the drawing scale among the record's `lines.area.scales`.
- `hatch` takes `material`, a key of the material record's `patterns`. Exactly one inclusive min/max band must cover the scale. All its hatches share the polygon and use the material layer. A pattern's scale is multiplied by `k / standard.patternScale.base`. An empty hatch list draws the outline only. When the band also names `BATTING`, supply `line` as two endpoints along the insulation for that additional line. Keep grey areas as ordinary paths with `fill`.
