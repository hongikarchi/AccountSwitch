# Figma and front-end code: the rules

The rules shared by three skills that move one design between Figma and code. They are implemented by Figma to HTML's tool (`scripts/figma_to_html.py`: the preflight read, the document converter, the post-build check) and by HTML to Figma's, and can be checked by hand. Values marked **(default)** may be changed by a project in its config; values marked **(open)** are the seven choices issue #72 left open: each has its recommended value as the default, a project may change it the same way, and the user may still settle it otherwise. Every such value is held in one place, `DEFAULTS` in `scripts/fth_common.py`, and listed with its config key in `examples/config.yaml`.

The one principle behind every rule: **nothing is guessed.** A layer's role, a link's target, a picture's description and a page's kind are read from the file, never inferred from looks. What cannot be read is reported before converting, not decided by the converter.

## 1. Three skills, one job each

| Skill | Its job | It does not |
|---|---|---|
| **Figma to HTML** (`figma-to-html`) | Preflight the Figma side against these rules; convert frames to code by one of two paths (section 4); derive phone and pad layouts (section 6); run the post-build checks (section 7). Output: plain HTML+CSS, or TypeScript components (section 8). | Keep track of which side leads, or log edits. Put anything on the Figma canvas except the optional review frames of section 6. |
| **HTML to Figma** (`html-to-figma`) | Put built screens on the Figma canvas for visual editing. With a `figma-map.json` (its `references/role-layers.md`): one frame per screen and width, layers named by the role scheme (section 2) so a later Figma to HTML run needs no guessing. | Convert Figma to code. Keep a change log. |
| **Link Figma and HTML** (`link-figma-and-html`, exists) | Hold the switch that says which side leads, the change log, and the catch-up. | Convert. Its catch-up calls Figma to HTML (Figma leads) or HTML to Figma (HTML leads) for the actual work. |

Hand-offs, so nothing lives in two places:

- Only Link Figma and HTML writes lead state and change logs. The other two are stateless between runs apart from their outputs.
- Pictures and videos for the web are made by the `media-to-web` skill. Figma to HTML exports originals and reads media-to-web's `manifest.json` for file names, widths and heights; it does not resize or re-encode.
- Responsive and touch checks named in `ui-review`'s checklist (`MOB-01` targets, `MOB-05` input size, `MOB-06` hover) are the same rules as section 7 here; ui-review cites them, this file gives the thresholds the automatic check uses.
- A preflight report and a post-build report are review pages in the style of `print-check`: a list per frame, each finding with a cropped picture.
- A project lists the skill and its config path in its `SKILLS.md`, as the other skills do.

## 2. Role layers: the naming scheme

A layer that has a role in code carries a role prefix: `<role>:<name>` **(open: the separator)**. `<name>` is lowercase letters, digits and hyphens (`[a-z0-9-]+`), unique within its top-level frame. It becomes the element's `id` (page-prefixed when several pages share one HTML file, as in a deck: `<page>--<name>`) and `data-name`; the Figma node id goes into `data-node-id`. One picture may stand twice in a frame under one `img:` name; its later elements get the ids `<name>-2`, `<name>-3`.

**The top-level frame carries the page's role**, and nothing inside a frame does: a frame is named `page:<name>`, and a frame drawn for one width `page:<name>@phone`, `page:<name>@pad` or `page:<name>@pc` (section 6). A review copy of a derived layout adds ` (derived)` to that name; it is never read or converted. A project whose frames have other names (an existing deck) lists each frame with its page name in its config instead.

The colon is used because `/` already means a component's variant path in Figma.

Layers with no prefix are visual only: a `div` (or nothing, when it only groups) with no role, no click behaviour and no ARIA.

| Prefix | HTML element | Required on the layer | Preflight checks |
|---|---|---|---|
| `page:` | `<main>` of one page (top-level frame) | — | only on a top-level frame; name is the page's URL slug |
| `header:` | `<header>` | — | at most one per page at top level |
| `nav:` | `<nav aria-label>` | a label (from the name) | contains `link:` items |
| `footer:` | `<footer>` | — | at most one per page at top level |
| `section:` | `<section aria-labelledby>` | a heading inside: `h1:`…`h6:`. The page's `h1:` counts, so the first section of a page may hold only it | the heading exists |
| `h1:` … `h6:` | `<h1>` … `<h6>` | text layer | text layer; one `h1:` per page; no level skipped |
| `text:` | `<p>` | text layer | text layer (unprefixed text layers also become `<p>`) |
| `link:` | `<a href>` | a target (section 3) | target present; box rule (section 3); not inside another `link:`/`button:` |
| `button:` | `<button type="button" data-action="<name>">`; with a prototype connection also `data-target`, the address F4 gives | an action name (its `<name>`), or a prototype interaction | box rule; not nested; visible text, or an annotation for an icon-only button (it becomes `aria-label`) |
| `img:` | `<img alt width height>` | an image fill; alt text (section 3) | name is a valid file name; alt present or the layer is marked decorative; real pixel size ≥ the box at 2× **(default)** |
| `drawing:` | inline `<svg role="img" aria-label>` or `<img src=*.svg>` | vectors; alt text | vector, not a flattened bitmap; heavy drawings (more than 2,000 vector nodes **(default)**) are exported whole as one SVG |
| `video:` | `<video poster>` | a poster image fill; the video file by the same name | file exists in the media folder |
| `list:` / `item:` | `<ul>` / `<li>` (`list-ordered:` gives `<ol>`) | `item:` children | items only inside a list |
| `table:` | `<table>` with `<th scope>` from the first row | a grid of text layers, each row grouped | rows have equal cell counts |
| `field:` | `<label>` + `<input>` (`field-area:` gives `<textarea>`) | a visible label text | a text layer inside (a label and a placeholder are not told apart: see below) |
| `slot:` | a placeholder the project fills in code (a map, a chart, an embed) | — | reported as "filled in code"; what is inside it is not converted or checked |

On the document path (section 4) nothing may reflow, so three roles are placed differently: a `table:` keeps its layers where they are and gets `role="table"`, `row` and `cell` (`columnheader` in the first row) instead of table elements; a `field:` is placed as its labelled box with `data-field`, and the project adds the input in code; a `list:` whose items are not its direct children gets `role="list"` and `listitem` instead of `ul` and `li`.

Rules for the scheme:

- A role is read only from the prefix. A layer that looks like a button but has no `button:` prefix is a plain box, and preflight lists it as "looks interactive, has no role" when it has a prototype interaction.
- A component instance takes the role of its prefix; a component's main (for variants, the component set) can carry the prefix once for all instances that have none of their own.
- Unknown prefixes are a preflight error, not ignored.
- A role layer inside a component instance is named in the instance, not only in the main: Figma gives each instance's inner layers their own ids (`I<instance>;<layer>`), and a name unique within the frame is set per instance (`h3:capture-title` in one card, `h3:sort-title` in the next).

What the scheme does not carry, so the agent adds it in code and names it in its report, never silently: a field's input type and which of its texts is the label and which the placeholder; the `<form>` around a group of fields and where it is sent; what a `button:` without a prototype connection does; the words and label of a menu button that only the phone layout has (section 6). A `nav:`'s label is its name, an English slug: the project replaces it with words in the page's language.

## 3. Rules on the Figma side

Each is checked by preflight (section 5). E = error (blocks the conversion of that frame), W = warning (converts, reported).

| # | Rule | How preflight reads it | Level |
|---|---|---|---|
| F1 | Role layers follow section 2. | layer names | E |
| F2 | **A click area is exactly its layer's box.** The converter gives `a`/`button`/`input` the layer's own box and never adds a separate overlay. No transparent or invisible layer carries an interactive role (`link:`, `button:`, `field:`) or a prototype interaction. Structural roles (`page:`, `section:`, …) may be transparent. Accepting this finding as an exception does not make the layer a link: the converter places it as a box that takes no clicks. | interactive layers, and layers with a pointer reaction (click, press, hover), of which nothing shows: opacity 0 (its own times its ancestors'), hidden, or no fill or stroke above alpha 0 on it and on everything inside it | E |
| F3 | An interactive layer (`link:`, `button:`, `field:`, or any layer with a pointer reaction, the frame itself included) covers no more than 25% of its frame **(default; open)**; above 50% is an error. A page-wide link is never intended. | box area inside the frame / frame area | W > 25%, E > 50% |
| F3a | On a frame drawn for phone (`@phone`), interactive layers are at least 44 × 44 px. On PC frames this is not checked; the phone derivation grows them (section 6). | box size | W |
| F4 | A link's target comes from the Figma prototype: "Navigate to" a frame gives an internal link to that frame's page (to a role layer inside it: to that element); a target inside the layer's own frame (a "Scroll to" connection, or "Navigate to" a role layer of the same frame) gives the in-page address `#<name>`; "Open link" gives its URL **(open: prototype vs a table)**. A `button:` with such a connection carries the same address as `data-target`. The config's `links.table` (`<name>: <address>`) fills what the prototype lacks, and is the only source with `links.source: table`. | the layer's click `reactions`; the target frame must be on the page read | E if missing or not found |
| F5 | **Every layer with a picture in it is named.** An `img:` layer's name is its file name: `img:site-plan` exports `site-plan.<ext>`. Lowercase letters, digits, hyphens. Same name means same picture. A picture as a frame's own fill has no name to take: it goes into a layer of its own. A picture merged into a `button:` or `link:` (its fill, or an unnamed picture layer inside it) usually comes from a page sent by HTML to Figma, so the finding tells the person to fix the original page (the picture as its own `<img>` with alt text and an `img:` entry in the map, then sent again), not the Figma layers, which the next upload replaces; F1's finding on such a button without a description says the same (visible words in the page). | every visible image fill outside `img:`, `video:` and `drawing:` layers; name pattern; two layers with one name and different image hashes | E |
| F6 | Every `img:` and `drawing:` carries alt text, or is marked decorative (`alt=""`). Alt text lives in the layer's Figma annotation **(open: annotation vs a project table)**; the word `decorative` as the annotation marks it decorative, and a leading `alt:` is dropped. The config's `alt.table` (a mapping, or a YAML, JSON or CSV file of name and description) is the fallback, and comes first with `alt.source: table`. | `node.annotations` read by `use_figma` | E |
| F7 | Text stays text. No outlined text, no text inside a picture except in drawings and photos. | a group of four or more small vector shapes in a row, outside a `drawing:`; one wide, low vector layer made of three or more paths (text outlined and flattened into one layer), outside a `drawing:`, `img:`, `button:` or `link:`; an `img:` named like a heading or text (`title`, `heading`, `caption`, `h1` …). A `text:` or heading prefix on a vector is F1 | W |
| F8 | Colours, type and spacing come from Figma variables and text styles whose names match the code's tokens (`color/text/primary` in Figma is `--color-text-primary` in CSS and `color.text.primary` in TS; the project's `token_prefix` comes first in CSS). A variable whose name or code syntax already is a CSS custom property (`var(--color-accent)` or `--color-accent`) keeps it as it is: `--color-accent`, with no prefix and one TS key (`'color-accent'`), because that is the name the code already uses; whether a bare number takes `px` is then decided by the words between its hyphens. `tokens` and `convert` name a variable by the same function (`css_name` in `scripts/fth_tokens.py`). | solid fills and strokes with no variable and no style; text with no text style; gaps and paddings of auto layout not bound to a variable. One finding per kind and frame, with the count | W (screen path), not checked (document path) |
| F9 | Web and app screens use auto layout on every container that holds more than one child. Fixed documents are exempt. | `layoutMode` on frames, components and instances with ≥2 shown children; a group (it cannot have auto layout) with ≥2 shown children that holds text, a container or a role layer | W (screen path) |
| F10 | Fonts used are available to the web (a web font, or a file the project supplies). | font families against the config's `fonts.families`; with no list the families are only listed. A text layer whose font the Figma account lacks is listed too: Figma draws it in another font, so its width is not the design's | W |
| F11 | Nothing that must reach code is hidden. Hidden layers are not converted. | hidden layers with a role | W |

An `img:` whose real pixels are under its box at 2× **(default)**, and a group of more than 300 layers with no text and no name (a drawing nobody named), are warnings too.

## 4. Two conversion paths

### Which path

1. The project config says it, per page or frame: `kind: document` or `kind: screen`. This wins.
2. With no config value, preflight proposes one and asks once, then writes the answer into the config:
   - `document` when the top-level frame has a paper or slide size (A-series, 16:9 or 4:3 at any scale) and no auto layout.
   - `screen` when the frame is 360–1920 px wide and uses auto layout at top level.
   - Anything else is listed as a question; it is never converted until answered.

### Document path (decks, posters, pages with CAD drawings)

Deterministic: the same Figma frame gives the same HTML byte for byte.

- Each frame becomes a fixed **stage** the size of the frame in Figma units. Every element sits at its Figma position (`position: absolute`, left/top/width/height in stage units). The stage is scaled to the screen as a whole (`transform: scale()` or `zoom`, letterboxed to the viewport), so nothing reflows.
- Source: Figma's own code export (`get_design_context`, which answers with React+Tailwind at absolute positions). The converter translates that to plain HTML with inline CSS; it does not re-derive layout. A Tailwind class it does not know is listed, never dropped silently.
- What an element is comes from the preflight read, by node id (the export does not name text layers): the role, the link's target, the picture's name and description. What the export itself guesses is ignored: it writes `<a>` for any layer with a prototype connection and repeats annotations as attributes.
- Output: every document page in one HTML file (`document.output: deck`, a page shows at `<file>#<page>`) or one file per page (`pages`). A small script scales the stages and shows the page the address names; options add arrow keys and a swipe between pages, wheel and pinch zoom, and a single self-contained file (pictures, fonts and script inside).
- A colour bound to a Figma variable (the export writes `var(--<name>,<value>)`) is written `var(--<token>, <value>)`, the token named as `tokens` names it (F8). The page looks the same without a tokens file and follows the token where the project loads one. Lengths and fonts keep Figma's own values.
- Text stays text, in the frame's fonts, sizes, colours and line breaks. Pictures are cropped to their layer (`object-fit: cover` with the fill's crop), never stretched. A vector layer without a role is visual only: a small one goes into the page as `<svg aria-hidden>`, a large one as a picture with `alt=""` and `role="presentation"`.
- A picture layer without a name (F5, accepted as an exception) is written as `unnamed-<node id>.<ext>` with no description, which the post-build check refuses (P3).
- A frame too heavy for `get_design_context` (it answers with metadata only) is read from a temporary copy in which each heavy subtree (over 300 layers, no text) is replaced by an empty box and every other layer carries its original id in its name; the subtree itself is exported whole as one SVG (or PNG when the SVG is too heavy) and placed in that box. The temporary copy is the only thing the skill ever adds to a Figma file, and it is deleted in the same task.
- Roles still apply: links and buttons are placed at their layer's box on the stage, with no other click area.
- Check: the post-build check compares each role element's box on the stage with its Figma box (P13, 2 stage units **(default)**) and lists every role layer missing from the page (P12). Comparing the stage with Figma's picture of the frame is done by eye, from the review pages.

### Screen path (web and app screens)

Figma's official export, adapted by the agent.

- Load `figma:figma-design-to-code` before calling `get_design_context`. Read variables (`get_variable_defs`) and the Code Connect map (`get_code_connect_map`).
- The export is a reference, not the result. The agent rewrites it into the project's components (Code Connect first, then the project's own component folder), the project's tokens (F8), and the project's layout primitives. Absolute positions from the export are replaced by flex or grid from the auto layout.
- Roles from section 2 decide elements; the export's element choices do not.
- A value with no matching token is listed, not hard-coded silently; the agent proposes a token or the nearest existing one.

## 5. Preflight

Runs before any conversion, read-only on Figma: one `use_figma` read per page that returns, per layer, name, type, box, visibility, opacity, fills (with image hash and variable binding), text style, auto layout, reactions and annotations. It reads the frames named `page:` and the frames the config lists. A `drawing:` layer, and any group of more than 300 layers without text, is counted and returned as one layer, never walked. The read is saved as a file, and the rules F1–F11 are applied to that file, so the check itself needs no Figma.

**A read comes in parts.** `use_figma` returns about 64,000 bytes at most, and over that the whole call fails (measured: `../../html-to-figma/references/figma-tools.md`). So the read stops at a size budget (`READ_BUDGET` in `scripts/fth_preflight.py`) and says where to go on: each part carries `part: {from, next, total}` (layers, counted over the page) and `sum`, a checksum of its own content. The parts are saved beside each other (`read_<page>.json`, then `read_<page>.from<N>.json`) and joined when read. A part whose checksum does not fit is refused: a return saved by retyping it can lose a character. A missing part stops with the command that reads it.

Beside the frames the read lists every top-level layer of the page (`tops`: id, name, type, canvas position and size) and, when asked (`--hashes`), a layer count and a hash of each, so a later read can show that nothing else on the page changed. A frame carries its canvas position (`x`, `y`). `--frames` reads only the frames named, a ` (derived)` copy included when it is named.

Output: a review page in the project's working folder, like `print-check`'s: per frame a pass or a list of findings, each with its rule number, the layer name, what to do in Figma, and a cropped picture of the layer (from a picture of the frame, cropped to the layer's box plus 16 px). Errors first. The frame's picture is a second read-only script per frame, which returns it as text, or a PNG saved by hand; without it the page has no pictures.

A frame with an error is not converted. The person fixes it in Figma, or the user accepts a named exception, which goes into the project config with the reason.

## 6. Responsive: one drawing, three widths

The designer draws the PC screen only. The agent derives pad and phone layouts by the patterns below.

| Width class | Range **(open: ranges)** | Capture width |
|---|---|---|
| phone | up to 599 px | 390 |
| pad | 600–1023 px | 820 |
| PC | 1024 px and up | 1440 |

Derivation patterns, applied in this order and stated in the build's notes per page:

| Pattern | PC | Pad | Phone |
|---|---|---|---|
| Columns | as drawn | at most 2 columns; 3 or more become 2, and an odd last item keeps one column's width | 1 column, in reading order (top to bottom, then left to right) |
| Navigation | as drawn | as drawn if it fits, else collapsed | collapsed to a menu button that opens a full list |
| Side panels | as drawn | below the main content | below the main content |
| Type scale | as drawn | a heading keeps 0.75 of its size above body text | a heading keeps 0.5 of it; body at least 16 px |
| Spacing | as drawn | the bands' own paddings and gaps × 0.75, page margin × 0.75 | the bands' paddings and gaps × 0.5, page margin 16 px |
| Pictures | as drawn | full column width, aspect kept | full width, aspect kept |
| Tables | as drawn | horizontal scroll inside the table only | each row becomes a card, unless the page is drawn per width |
| Touch targets | as drawn | each `a`/`button`/`input` at least 44 × 44 px | same; the element's own box grows by padding (centred on the mark), so the box is still the click area (F2) and no overlay is added; neighbours move apart rather than overlap |
| Hover | allowed as an extra | never the only way | never the only way |

The type scale as a formula: `size = body + (heading − body) × t`, with t = 0.75 on a pad and 0.5 on a phone, and the line height the same way. A heading so never comes down to the body's size, and the headings keep their order. (Stepping down the drawn scale, the rule before the first live run, gave on a scale of 56, 36, 22 and 18 px a phone page whose `h1` was 22 px and whose `h3` was 16 px, and every check passed it.) Spacing means the paddings and gaps of the page's bands (header, sections, footer) and of the rows inside them; the padding inside a button, a field or a card stays as drawn.

What the patterns cannot decide is said in the build's notes for a person: an odd last item alone on its row, the words on the menu button, a picture whose crop no longer shows its subject.

Only pages a person must decide get their own frames per width: wide tables, large drawings, complex diagrams. They are named `page:<name>@phone`, `page:<name>@pad`, `page:<name>@pc` (section 2), and their role layers carry the same names in each, so one element is one id at every width. When such frames exist, they win over derivation for that page.

Review: the agent captures every page at 390, 820 and 1440 and shows the three side by side for a person to approve. Optionally (the user asks), the captures go back on the Figma canvas through HTML to Figma as `page:<name>@phone (derived)` and `page:<name>@pad (derived)`, beside the PC frame, for comment and editing there.

Fixed documents (document path): scaled whole on PC and pad. On a phone the stage is shown whole and the person zooms (pinch, double tap); there is no second layout unless the project asks for one.

## 7. Post-build checks

Run on the built output in a headless browser at 390, 820 and 1440 px wide, each page served from a local address. Errors block publishing; warnings are listed. Which page is which file, and which elements it must hold, is read from `figma-map.json` (section 8).

| # | Check | How it is measured | Threshold | Level |
|---|---|---|---|---|
| P1 | No large click area | each `a`, `button`, `[onclick]`, `[role=button]`: its box area / viewport area at that width; on a document page the stage's box on screen stands for the viewport | > 25% **(default; open)** warn, > 50% error | W / E |
| P2 | No nested interactive elements | `a`, `button`, `input`, `select`, `textarea`, `[tabindex]` inside another of these | any | E |
| P3 | Every picture has a name and a description | `img`, `[role=img]`: file name matches `[a-z0-9-]+(\.[a-z0-9]+)+` (so `media-to-web`'s `site-plan.thumb.webp` passes) and does not start with `unnamed-`; `alt` present; non-empty unless decorative is recorded (`role="presentation"`, `aria-hidden`, or `alt: ""` in the map). A `[role=img]` needs a label; pieces inside it are not judged | any | E |
| P4 | No duplicate ids | `id` values across the page | any | E |
| P5 | Page weight within budget | sum of transferred bytes for the first view, measured | 2 MB **(default; open)** for the first view, error at 4 MB; media files against `media-to-web`'s own budget | W / E |
| P6 | No horizontal overflow | `document.documentElement.scrollWidth > innerWidth` | any, at each width | E |
| P7 | No clipped text | elements with text whose `scrollWidth > clientWidth` or `scrollHeight > clientHeight` while `overflow` is `hidden` or `clip`, or `text-overflow: ellipsis` not intended by the design | any | W |
| P8 | Touch targets big enough | each interactive element's box at 390 and 820 px, on screen pages | at least 44 × 44 px, the element's own box (padding, section 6), never an added overlay; boxes of two targets do not overlap | E |
| P9 | Body text readable on phones | computed `font-size` of body text at 390 px, on screen pages | at least 16 px; inputs at least 16 px | W |
| P10 | Nothing on hover only | content revealed by `:hover` without a `:focus`/click path; checked by grep of the source and by tabbing | any | W |
| P11 | The click goes where it says | a real click on the centre of each `a` at each width: the element there is the link, and the URL reached equals the `href` and the map's `href`; then real clicks on up to 10 points of empty page area: none navigates. Empty is a point where no link, button or control paints anything; a page with no such point at all is an error too | any mismatch | E |
| P12 | Roles survived | every role layer of the Figma read exists in the output by its id (the elements of the page's map entry), and carries that layer's node id in `data-node-id` | any missing: E; another node id: W |
| P13 | A document keeps its Figma place | on document pages at 1440 px: each role element's box in stage units against its Figma box | more than 2 units **(default)** off | W |

P8 and P9 are not applied to document pages: a fixed document is shown whole on a phone and the person zooms (section 6), which the report says in one line.

The report is a review page like preflight's: per page and width, each finding with a cropped screenshot boxed in red.

Not checked, so a person looks: what a button does (the check presses links and empty places, never a button or a menu); whether the headings still read as headings at each width (section 6); whether a field's label is its label; how far the built page is from Figma's picture of the frame (by eye, from the review page and `get_screenshot`). `tokens --scan` looks at colours and font sizes only, not at widths, gaps or radii.

P1 and P11 exist because a conversion without these rules once produced an invisible link covering a whole page, so a click anywhere went to the first page. Both together catch that.

## 8. Output shapes

### Plain HTML+CSS

```
<out>/
  index.html            one file per page, or one file with all pages for a deck
  <page>.html
  styles/tokens.css     :root custom properties from the Figma variables (F8); another variable mode
                        as :root[data-mode="<name>"] with the values that differ
  styles/site.css       layout and components
  media/                from media-to-web (originals stay out of the output)
  figma-map.json        per page: Figma node id -> element id, role, box at each width
```

No framework, no build step needed to open the page. Element ids from section 2. A document build also writes `styles/stage.css` and `scripts/stage.js` (the scaled stage).

### figma-map.json

What Link Figma and HTML and HTML to Figma read to tie elements back to layers. Its format is `figma-map.schema.json` beside this file; version 1 grows only by optional keys. Per page: `name`, `kind`, `html` (and `anchor`, the page's own id, when several pages share the file), `frames` (the Figma frame drawn for each width, null where none was drawn), and `elements`, one per role layer: `id`, `role`, `name`, `node`, `href` (links), `target` (buttons with a prototype connection), `alt` (pictures; `""` is decorative) and `box` per width. `map` keeps the measured boxes of an element whose id and layer did not change, and drops the entry of a page it refuses. The page itself is the entry, not an element.

What a box means, once:

- On a document page (`units: stage`) a box is in Figma units from the frame's top left, which is the stage's. `pc` is the frame converted; `pad` and `phone` are filled only when frames were drawn for them.
- On a screen page (`units: px`) a box is in CSS px of the built page at that capture width, from the page's top left, measured in the browser (`measure`).
- At a width where at least one element of the page has a box, an element whose box is null is **not shown at that width**. At a width where no element has a box, nothing was drawn or measured for that width: a document page is the same stage at every width, so its `pc` boxes hold.

### TypeScript

For a project with its own app (React is assumed unless the project says otherwise **(open)**):

- `tokens.ts` exports the variables as a typed object (`as const`), generated from the same source as `tokens.css`; names follow F8. Another variable mode is in its `modes` export. Whether a mode follows the system's setting or a switch is the project's choice. Both files go where the app keeps its styles (`tokens --out <folder>`).
- Every role element carries the same `id`, `data-name` and `data-node-id` as in plain HTML. A component used more than once takes them as props, one per role layer inside it (section 2). An element only the code needs (the app's mount node, a menu button, a wrapper) carries none of the three.
- `figma-map.json` and `media/` lie in the folder the build copies as it is (`public/` in a Vite app): `map --out <that folder>`. `measure` and `check` read the built site (`--out <build folder>`), so build first; `measure` writes the boxes into the built copy of the map, which is then copied back over the source one.
- The page is drawn by the time its `load` event fires and the network is quiet; the checks look then. A page that draws later (after a fetch that waits on something) is checked empty.
- One component per reusable Figma component, typed props for its variants and text overrides, placed where the project keeps components; Code Connect maps them both ways.
- Pages compose components; no absolute positions on the screen path.
- The project's own `typecheck`, lint and tests run before the post-build checks.

## 9. Project config

Each project's config (path listed in its `SKILLS.md`) holds: the Figma file and pages, `kind` per page (section 4), the output and working folders, the output shape (HTML+CSS or TypeScript), the token prefix, accepted exceptions with reasons, and any changed defaults from sections 3, 6 and 7. The keys, each with its default, are in `examples/config.yaml`. Nothing is written into the skill folder.

An exception names a rule and gives a reason, and may name a page and a layer; its finding is then listed as accepted and no longer blocks. It never turns an invisible layer into a click area (F2).
