# Files of a run

## The map, as this tool reads it

The format of `figma-map.json` is fixed by the build (rules section 8; schema: `../../figma-to-html/references/figma-map.schema.json`). This tool reads version 1 and keeps every key it does not know. How it reads seven things:

- **A box** is `[x, y, width, height]` from the top-left of the page at that width, which is the frame's own corner on the canvas. What a null box means is the build's rule (rules section 8): at a width where an element of the page has a box, an element without one is not shown there (a menu item hidden on a phone), and no layer is looked for; at a width where no element has a box, nothing was measured (a fixed document carries PC boxes only), and layers are found by the name they carry and by their words.
- **The page** is the map's entry, and its frame carries its role: `page:<name>@<width>` (rules section 2). No layer inside a frame is named `page:`; an element with the role `page` is skipped.
- **`node`** is the element's layer in the page's widest frame (`pc`, else `pad`, else `phone`).
- **`widths`** gives each width's px; a width set to `null` is one the project does not use, and `prepare` makes no document for it.
- **The frame's name** is `page:<page>@<width>` (rules section 2) unless the map says otherwise: `figma.frameName` is a template for every frame, with `{page}`, `{width}` (`phone`, `pad`, `pc`) and `{px}`, and a page's `frameNames` (`{"pc": "Shop / Home / Wide"}`) names that page's frames one by one and wins over the template. A derived frame adds ` (derived)` to either. Figma to HTML reads such frames through its config's `pages` list, which `name-js` prints.
- **A fixed document** is a page of `kind: document` with a `size` (a deck page, a sheet, rules section 4): one document at `pc`, `size` wide and high, whatever `widths` says. Its `anchor`, when several pages share one HTML file, is the id of the page's own element: only that one is shown.
- **`frames`** holds frames a person drew, or the frames of a page that began in code. A `(derived)` frame is never written there, because Figma to HTML treats a frame at a width as a drawing that wins over derivation (rules section 6).

`record` writes only into empty places unless `--replace` is given.

## The run folder (`--out`)

| File | Written by | Holds |
|---|---|---|
| `<page>@<width>.html` | `prepare` | the self-contained document for one width; each map element carries `aria-label="<role>:<name>"` (a picture also as `alt`), and with `--capture-script` the document loads Figma's capture script |
| `prepare.json` | `prepare` | per document: bytes, pictures and fonts inlined, the fonts it asks for (`fonts`) and, with `--browser`, those this PC lacks and what it drew instead (`fonts_here`), files not found or on other hosts, notes, `anchor` and `height` of a fixed document, and per element its tag, words, picture file, (with `--browser`) measured box, and `order`: `[parent id, place, count]` among the children of a parent that is a map element, which `name-js --by-order` reads |
| `fonts.js` | `fonts-js` | a script for `use_figma`: the families of `prepare.json`; its return: `missing` (families Figma lacks) and `have` (styles per family Figma has) |
| `<page>@<width>.svg` | `prepare --svg` | the SVG route: the document as the browser drew it. A map element is `<g id="<role>:<name>">` starting with an almost clear rectangle at its box (`area-<n>`), a picture of the map carries the role name itself (`<image>`, or a nested `<svg>` for an SVG picture), each text block is a group `tb {…}` holding one `<text>` per line, and the background's id may carry the pictures' corner radii (`background {"radii": {…}}`). What `text.js` reads from those names: `svg_page.block()` |
| `uploads.json` | `uploaded`, `upload` | per page and width the id of the frame Figma made, `derived` when overruled, and `"via": "svg"` for a frame of the SVG route |
| `text.js`, `text.<n>.js` | `text-js` | the SVG route: the ids of the uploaded frames and the script that joins the lines of each text block and sets its fonts; its return: `blocks`, `joined`, `fonts` (asked for → used), `missing`, `errors` |
| `read.js`, `read.from<N>.js` | `read-js` | the read script |
| `before.json`, `after.json` | the agent | the saved returns of `read.js` |
| `plan.json`, `name.js` (`name.1.js` …) | `name-js` | the frames with their names, one job per layer found (how it was found, the box expected), what was not found, and `tidy`: the names of the capture that are made plain (`was`, `name`, `why`) |
| `verify/review.html`, `verify/result.json` | `verify` | the review page; the findings and what `record` may write |

## The read

`read.js` returns one object:

- `tops`: every top-level layer of the map's page: `id`, `name`, `type`, `box` on the canvas, `count` of layers inside, and a `hash` over the whole subtree (ids, names, kinds, boxes, text, picture hashes, prototype links, annotations). `verify` compares these before and after, so a change to anything a person made shows.
- `frames`: the uploaded frames: `id`, `name`, `page`, `top` (a top-level layer), `box`, `count`.
- `layers`: every layer of those frames: `frame`, `id`, `parent`, `name`, `type`, `box` relative to the frame, and when they apply `visible: false`, `opacity`, `text` (first 200 characters), `missing` (the font's family, on a text layer whose font Figma does not have), `images` (hashes of image fills), `reactions` (`[trigger, action, address or target id, navigation]`), `annotations` (labels), `layout`.
- `next`: where to continue when the return reached the size limit; `total`: how many layers there are. A part is cut at 56,000 bytes (`--budget`); `use_figma` refuses a return over 64,000 bytes and then commits none of the run's edits (`figma-tools.md`).

These are the fields of rules section 5 that naming and its check need. The read is not the preflight: fills bound to variables, text styles and the rules F1 to F11 are read and applied by Figma to HTML's own preflight.

The two reads stay two for now. Figma to HTML's read (`../../figma-to-html/scripts/js/read_page.js`) holds more per layer, but not what this skill's check rests on: a hash of every other top-level layer of the page (nothing a person made changed), each frame's place on the canvas (frames over nothing), the font Figma lacks on a text layer, and a continuation when the return would pass 64,000 bytes. With those four in it, `verify` could read its file instead.

## The example and its fixtures

`examples/site` is a made-up site (two pages, one picture, five links) with its map; its boxes were measured with `prepare --browser --fill-boxes`.

`examples/fixtures` was read from a real Figma page on 2026-12-10, the first live run: the six documents of the example were captured onto a test page (`h2f-test`) that held one frame standing in for a person's drawing (`sketch by hand`), and the skill's own scripts were run there with `use_figma`. The result there: 56 layers named, 3 descriptions written, 11 links set, 18 names of the capture made plain, nothing skipped; `verify` passed with 20 things to look at (Figma has no Arial, so the menu's words are wider and it moved) and Figma to HTML's preflight found nothing to fix on the six frames.

| File | Holds |
|---|---|
| `uploads.json` | the frames Figma made, as `uploaded` recorded them |
| `before.json` | the return of `read.js` before naming |
| `named.json` | the return of `name.js` |
| `after.json` | the return of `read.js` after naming |
| `canvas.json` | the test page's layers before naming (ids, names, kinds, boxes on the page, text, image hashes, annotations), read with a separate dump script; the canvas the test stand-in (`scripts/tests/fake_figma.mjs`) starts from |

The tests run `read.js` and `name.js` on the stand-in and hold their returns to the three saved ones, so a change to a script that would behave differently on the real page shows. Nothing in the fixtures names the Figma file: a read holds node ids, the page's name and its id only. Reading them again needs a Figma file; the steps are SKILL.md's, on `examples/site`.
