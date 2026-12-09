# When something does not fit

| What you see | Do |
|---|---|
| A frame name is missing or renamed | Do not guess by position. `frames` lists what the file holds; tell the user which name the file lacks. Change `cad_frame` only on their word. A file with no name texts at all can be read with `frames.name_from_text` (a name from a text inside each frame), never by the frames' order. |
| A building sits elsewhere in its frame, or a frame moved | Stop that row. It breaks every anchor of that frame: ask the team to restore it, or refit the anchors on the user's word (`fit` only suggests; shifts over about 30 m were wrong, so check by overlay). |
| Two terrains, or terrain off the roads | Two files have held the terrain at two places a few metres apart. Name the two files to the user. One terrain block, one place. |
| A dark mass | A solid ground hatch came through: add its layer to `layers_off`, or keep `solid_fills: "off"`. |
| Something of the team's sheet shares a layer with the drawing (a key plan, a far ridge) | The row's `drop_within`: rectangles in frame mm; a piece lying wholly inside one is not plotted. A later file may need the rectangle reset. |
| Lines too heavy or too faint | The row's `ctb` rule, a `treat` entry (`screen`, `lw`) or the style's pens, never the plot code. |
| Lines merge at a small scale | Style pens are set for one scale (`style_pen.ref_scale`); at a smaller scale they thin by ref / scale, never under `floor_mm`, and the SVG keeps strokes down to that floor. See `pens-per-scale.md`. |
| Dashed lines | `dashed: solid` plots them solid at the floor pen, in SVG groups named `dashed`; after placing, `figmajs dash` sets the dash pattern in Figma, so a dash reads the same on every page at any scale. `dashed: dash` keeps the CAD's own dashes. |
| A sheet without frames (a single unit plan) | `cad_frame: "(extents)"`: the drawing's extents stand for the frame, and `anchor_mm` counts from their lower-left corner. Usually in a side table (`defaults_from`). |
| A later file under a new name | Compare before placing: plot it to a new run. Rows whose drawing is unchanged are marked `unchanged` in the manifest and need not be placed. A file's name does not say what changed; sometimes only sheet frames moved. |
| A detail the CAD does not hold | Keep our drawing (`source: ours`, skipped by plot) and say what the team would have to draw. |
| The SVG is over Figma's limits | The tool writes a 300 dpi PNG instead (`figma_kind: png` in the manifest). Say so: zooming it in Figma lowers its dpi. |
| A clip turns black in Figma | A clip path in the PDF can come into Figma as black filled rectangles. Set `clip_frame: false` on rows whose window runs past the frame. |
| The window runs past the frame | The plot prints `WINDOW nn% OUTSIDE THE FRAME`; the manifest's `outside_frame` says how much. Check the anchor and the box size. |
| Our labels point at the wrong room | The plan changed. List the pages; move labels only when asked. |
| A heavy Figma page | A plan with its landscape is about 15,000 vectors. A `findAll` over several such frames fails, and a script that changes two such pages in one call passes Figma's time limit, after which nothing of that call is kept. Read direct children, one page per call, and for bulk changes work in time slices that can be run again (`figmajs` writes them so). Several calls in parallel are fine. |
| The page looks busy | Everything the team drew goes on the page. A page reads by tone, not by leaving lines out: the page's own building bright, the rest faint, planting and hatches faintest. Do not drop a layer to make a page cleaner; say what looks wrong and let the user decide. |
| Landscape shows inside a building | The landscape file is older than the building. Overlay the landscape, its own building lines and the newest walls, and ask the team to update it. |
| In Korean, the word for a CAD layer | Say 레이어, never 층: 층 reads as a floor. |
