# Files of a run with a map (role-layers.md)

The files of a run without a map are in `../SKILL.md` ("The run folder") and `changes-back.md`.

## The map, as this tool reads it

The format of `figma-map.json` is fixed by the build (rules section 8; schema: `../../figma-to-html/references/figma-map.schema.json`). This tool reads version 1 and keeps every key it does not know. How it reads seven things (the prototype's keys are in the next section):

- **A box** is `[x, y, width, height]` from the top-left of the page at that width, which is the frame's own corner on the canvas. What a null box means is the build's rule (rules section 8): at a width where an element of the page has a box, an element without one is not shown there (a menu item hidden on a phone), and no layer is looked for; at a width where no element has a box, nothing was measured (a fixed document carries PC boxes only), and layers are found by the name they carry and by their words.
- **The page** is the map's entry, and its frame carries its role: `page:<name>@<width>` (rules section 2). No layer inside a frame is named `page:`; an element with the role `page` is skipped.
- **`node`** is the element's layer in the page's widest frame (`pc`, else `pad`, else `phone`).
- **`widths`** gives each width's px; a width set to `null` is one the project does not use, and `prepare` makes no document for it.
- **The frame's name** is `page:<page>@<width>` (rules section 2) unless the map says otherwise: `figma.frameName` is a template for every frame, with `{page}`, `{width}` (`phone`, `pad`, `pc`) and `{px}`, and a page's `frameNames` (`{"pc": "Shop / Home / Wide"}`) names that page's frames one by one and wins over the template. A derived frame adds ` (derived)` to either. Figma to HTML reads such frames through its config's `pages` list, which `name-js` prints.
- **A fixed document** is a page of `kind: document` with a `size` (a deck page, a sheet, rules section 4): one document at `pc`, `size` wide and high, whatever `widths` says. Its `anchor`, when several pages share one HTML file, is the id of the page's own element: only that one is shown.
- **`frames`** holds frames a person drew, or the frames of a page that began in code. A `(derived)` frame is never written there, because Figma to HTML treats a frame at a width as a drawing that wins over derivation (rules section 6).

`record` writes only into empty places unless `--replace` is given.

## The prototype

Three optional keys make the uploaded screens a prototype to click through; `name-js` writes them into `name.js`, and the map stays version 1. The design-system project's stage 3 (65 screens, 992 links, 2 flows) needed each of them and a script of its own; with these keys a project writes data, not code.

| Key | Holds | What name.js does |
|---|---|---|
| element `target` | where a button goes, as an address (the key Figma to HTML writes from a prototype connection, rules F4); used when the element has no `href` | a link, resolved as an `href` is |
| `figma.flows` | `[{"name", "page", "width"?}]`; `name` may hold `{page}`, `{width}`, `{px}`; `width` left out: the page's widest frame | the page's flow starting points: these, beside the flows already there; a flow of the same name or on the same frame is replaced, any other is kept |
| `figma.layout` | `{"rows"?: [[page, …], …], "perRow"?: 4, "gap"?: name-js --gap}` | every uploaded frame placed in rows: `rows` first, then the other pages in the map's order, `perRow` pages to a row; a page's frames side by side (pc, pad, phone); `gap` px between frames and between rows, a row as high as its highest frame. The rows start right of everything on the page that is not an uploaded frame, at its top |

**Which page an address names.** An address names a map page by its file (`about.html`, `about`, a folder for `index.html`). A page whose `html` has a query is a state of a screen (`app.html?dialog=join`): only an address with that query names it, so `app.html` still names the screen itself. A page with an `anchor` is a page of a deck: `deck.html#p2`, `#p2` from a page of the same file, and `deck.html#p2--title` (an element of it; the rest of the fragment has no place in a prototype link and is noted) name it, `deck.html` alone its first page. A link always goes to a frame at its own width, else the target page's widest frame, and never to the frame it is in (Figma refuses that): such a link opens its address.

**What a prototype needs that the map cannot give.** A state shown only after a click (a dialog no address opens) has no page to prepare. Give the app an address for it (`?dialog=join`) and a page of the map with that `html`, served with `--base-url`.

**Positions, parts and repeats.** `name-js` computes every frame's place from the read (frame sizes, the other top-level layers), so every part and every repeat sets the same places; the places are in `plan.json` (`at`). A part carries only the frames it places and the ids of the frames its jobs lie in (`near`); the flows go in the last part. A part that would pass `use_figma`'s 50,000 characters stops `name-js`. The layout places only the frames of this run folder (`uploads.json`): frames of an earlier run are what a person sees on the page, so a new run's rows start to the right of them; to lay the whole prototype out again, upload it in one run folder. Figma to HTML keeps `flows`, `layout` and `frameName` when it writes the map again.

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
| `plan.json`, `name.js` (`name.1.js` …) | `name-js` | the frames with their names (and `at`, the place of the map's layout), one job per layer found (how it was found, the box expected, the link and the `target` it came from), what was not found, `tidy`: the names of the capture that are made plain (`was`, `name`, `why`), `layout` (origin, gap, rows) and `flows` (name, frame) |
| `verify/review.html`, `verify/result.json` | `verify` | the review page; the findings and what `record` may write |

## The read

`read.js` returns one object:

- `tops`: every top-level layer of the map's page: `id`, `name`, `type`, `box` on the canvas, read without going inside it. The layout starts to the right of these, `verify` checks the new frames lie over none of them, and it compares them before and after, so a frame a person made that moved, went or was renamed shows. With `read-js --hashes` each also has `count`, the layers inside, and a `hash` over its whole subtree (ids, names, kinds, boxes, text, picture hashes, prototype links, annotations), and `verify` then also sees a change inside it, when both reads have them. `--hashes` walks every layer of the page, which on a page of many frames is what made the read slow (issue #197); nothing `name.js` does reaches inside a frame it did not upload, so the default read leaves them shut.
- `frames`: the frames of this run (`uploads.json`), the only ones the read goes inside, however many the page holds: `id`, `name`, `page`, `top` (a top-level layer), `box`, `count`.
- `layers`: every layer of those frames: `frame`, `id`, `parent`, `name`, `type`, `box` relative to the frame, and when they apply `visible: false`, `opacity`, `text` (first 200 characters), `missing` (the font's family, on a text layer whose font Figma does not have), `images` (hashes of image fills), `reactions` (`[trigger, action, address or target id, navigation]`), `annotations` (labels), `layout`.
- `flows` (when the page has any): the page's prototype flow starting points, `[frame id, name]`. `verify` checks the map's are set and a person's are as they were.
- `next`: where to continue when the return reached the size limit; `total`: how many layers there are. A part is cut at 56,000 bytes (`--budget`); `use_figma` refuses a return over 64,000 bytes and then commits none of the run's edits (`figma-tools.md`).

These are the fields of rules section 5 that naming and its check need. The read is not the preflight: fills bound to variables, text styles and the rules F1 to F11 are read and applied by Figma to HTML's own preflight.

The two reads stay two for now. Figma to HTML's read (`../../figma-to-html/scripts/js/read-page.js`) holds more per layer, but not what this skill's check rests on: the page's other top-level layers (nothing a person made moved, went or was renamed; with `--hashes`, changed inside), each frame's place on the canvas (frames over nothing), the font Figma lacks on a text layer, and a continuation when the return would pass 64,000 bytes. With those four in it, `verify` could read its file instead.

## The example and its fixtures

`examples/site` is a made-up site (two pages, one picture, five links) with its map; its boxes were measured with `prepare --browser --fill-boxes`.

`examples/fixtures` was read from a real Figma page on 2026-12-10, the first live run: the six documents of the example were captured onto a test page (`h2f-test`) that held one frame standing in for a person's drawing (`sketch by hand`), and the skill's own scripts were run there with `use_figma`. The result there: 56 layers named, 3 descriptions written, 11 links set, 18 names of the capture made plain, nothing skipped; `verify` passed with 20 things to look at (Figma has no Arial, so the menu's words are wider and it moved) and Figma to HTML's preflight found nothing to fix on the six frames.

| File | Holds |
|---|---|
| `uploads.json` | the frames Figma made, as `uploaded` recorded them |
| `before.json` | the return of `read.js` before naming |
| `named.json` | the return of `name.js` |
| `after.json` | the return of `read.js` after naming |
| `canvas.json` | the test page's layers before naming (ids, names, kinds, boxes on the page, text, image hashes, annotations), read with a separate dump script; the canvas the test stand-in (`scripts/tests/fake-figma.mjs`) starts from |

The tests run `read.js` and `name.js` on the stand-in and hold their returns to the three saved ones (the reads were made with what is now `read-js --hashes`; the default read gives the same less each top-level layer's `count` and `hash`), so a change to a script that would behave differently on the real page shows. Nothing in the fixtures names the Figma file: a read holds node ids, the page's name and its id only. Reading them again needs a Figma file; the steps are role-layers.md's, on `examples/site`.
