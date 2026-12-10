# Files of a run

## The map, as this tool reads it

The format of `figma-map.json` is fixed by the build (rules section 8; schema: `../../figma-to-html/references/figma-map.schema.json`). This tool reads version 1 and keeps every key it does not know. Three readings are this tool's own:

- **A box** is `[x, y, width, height]` in px from the top-left of the page at that width, which is the frame's own corner on the canvas. When a page has boxes at a width, an element with no box there is not shown at that width (a menu item hidden on a phone) and no layer is looked for. When a page has no box at all at a width, nothing was measured: layers are found by name and words only.
- **`node`** is the element's layer in the page's widest frame (`pc`, else `pad`, else `phone`).
- **`frames`** holds frames a person drew, or the frames of a page that began in code. A `(derived)` frame is never written there, because Figma to HTML treats a frame at a width as a drawing that wins over derivation (rules section 6).

`record` writes only into empty places unless `--replace` is given.

## The run folder (`--out`)

| File | Written by | Holds |
|---|---|---|
| `<page>@<width>.html` | `prepare` | the self-contained document for one width |
| `prepare.json` | `prepare` | per document: bytes, pictures and fonts inlined, files not found or on other hosts, notes, and per element its tag, words, picture file and (with `--browser`) measured box |
| `uploads.json` | `uploaded` | per page and width the id of the frame Figma made, and `derived` when overruled |
| `read.js`, `read.from<N>.js` | `read-js` | the read script |
| `before.json`, `after.json` | the agent | the saved returns of `read.js` |
| `plan.json`, `name.js` (`name.1.js` …) | `name-js` | the frames with their names, one job per layer found (how it was found, the box expected), and what was not found |
| `verify/review.html`, `verify/result.json` | `verify` | the review page; the findings and what `record` may write |

## The read

`read.js` returns one object:

- `tops`: every top-level layer of the map's page: `id`, `name`, `type`, `box` on the canvas, `count` of layers inside, and a `hash` over the whole subtree (ids, names, kinds, boxes, text, picture hashes, prototype links, annotations). `verify` compares these before and after, so a change to anything a person made shows.
- `frames`: the uploaded frames: `id`, `name`, `page`, `top` (a top-level layer), `box`, `count`.
- `layers`: every layer of those frames: `frame`, `id`, `parent`, `name`, `type`, `box` relative to the frame, and when they apply `visible: false`, `opacity`, `text` (first 200 characters), `images` (hashes of image fills), `reactions` (`[trigger, action, address or target id, navigation]`), `annotations` (labels), `layout`.
- `next`: where to continue when the return reached the size limit; `total`: how many layers there are.

These are the fields of rules section 5 that naming and its check need. The read is not the preflight: fills bound to variables, text styles and the rules F1 to F11 are read and applied by Figma to HTML's own preflight.

## The example and its fixtures

`examples/site` is a made-up page (two pages, one picture, three links) with its map; its boxes were measured with `prepare --browser --fill-boxes`. `examples/fixtures` is made up as well: `canvas.json` is a canvas as an importer might leave it, and `before.json`, `named.json` and `after.json` are the returns of `read.js` and `name.js` run on it by the test stand-in (`scripts/tests/fake_figma.mjs`). None of it was read from a real Figma file.
