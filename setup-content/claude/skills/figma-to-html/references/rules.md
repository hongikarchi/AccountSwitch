# Figma and front-end code: the rules

The rules shared by three skills that move one design between Figma and code. They are written to be implemented (a converter, a preflight read, a post-build check) and to be checked by hand. Values marked **(default)** may be changed by a project in its config; values marked **(open)** wait for the user's decision and may change.

The one principle behind every rule: **nothing is guessed.** A layer's role, a link's target, a picture's description and a page's kind are read from the file, never inferred from looks. What cannot be read is reported before converting, not decided by the converter.

## 1. Three skills, one job each

| Skill | Its job | It does not |
|---|---|---|
| **Figma to HTML** (`figma-to-html`) | Preflight the Figma side against these rules; convert frames to code by one of two paths (section 4); derive phone and pad layouts (section 6); run the post-build checks (section 7). Output: plain HTML+CSS, or TypeScript components (section 8). | Keep track of which side leads, or log edits. Put anything on the Figma canvas except the optional review frames of section 6. |
| **HTML to Figma** (`html-to-figma`) | Put built screens on the Figma canvas for visual editing: one frame per screen and width, layers named by the role scheme (section 2) so a later Figma to HTML run needs no guessing. | Convert Figma to code. Keep a change log. |
| **Link Figma and HTML** (`link-figma-and-html`, exists) | Hold the switch that says which side leads, the change log, and the catch-up. | Convert. Its catch-up calls Figma to HTML (Figma leads) or HTML to Figma (HTML leads) for the actual work. |

Hand-offs, so nothing lives in two places:

- Only Link Figma and HTML writes lead state and change logs. The other two are stateless between runs apart from their outputs.
- Pictures and videos for the web are made by the `media-to-web` skill. Figma to HTML exports originals and reads media-to-web's `manifest.json` for file names, widths and heights; it does not resize or re-encode.
- Responsive and touch checks named in `ui-review`'s checklist (`MOB-01` targets, `MOB-05` input size, `MOB-06` hover) are the same rules as section 7 here; ui-review cites them, this file gives the thresholds the automatic check uses.
- A preflight report and a post-build report are review pages in the style of `print-check`: a list per frame, each finding with a cropped picture.
- A project lists the skill and its config path in its `SKILLS.md`, as the other skills do.

## 2. Role layers: the naming scheme

A layer that has a role in code carries a role prefix: `<role>:<name>` **(open: the separator)**. `<name>` is lowercase letters, digits and hyphens (`[a-z0-9-]+`), unique within its top-level frame. It becomes the element's `id` (frame-prefixed when frames share one page: `<frame>--<name>`) and `data-name`; the Figma node id goes into `data-node-id`.

The colon is used because `/` already means a component's variant path in Figma.

Layers with no prefix are visual only: a `div` (or nothing, when it only groups) with no role, no click behaviour and no ARIA.

| Prefix | HTML element | Required on the layer | Preflight checks |
|---|---|---|---|
| `page:` | `<main>` of one page (top-level frame) | — | one per top-level frame; name is the page's URL slug |
| `header:` | `<header>` | — | at most one per page at top level |
| `nav:` | `<nav aria-label>` | a label (from the name) | contains `link:` items |
| `footer:` | `<footer>` | — | at most one per page at top level |
| `section:` | `<section aria-labelledby>` | a `h2:`…`h6:` inside | the heading exists |
| `h1:` … `h6:` | `<h1>` … `<h6>` | text layer | text layer; one `h1:` per page; no level skipped |
| `text:` | `<p>` | text layer | text layer (unprefixed text layers also become `<p>`) |
| `link:` | `<a href>` | a target (section 3) | target present; box rule (section 3); not inside another `link:`/`button:` |
| `button:` | `<button type="button">` | an action name, or a prototype interaction | box rule; not nested; visible text or alt for an icon-only button |
| `img:` | `<img alt width height>` | an image fill; alt text (section 3) | name is a valid file name; alt present or the layer is marked decorative; real pixel size ≥ the box at 2× **(default)** |
| `drawing:` | inline `<svg role="img" aria-label>` or `<img src=*.svg>` | vectors; alt text | vector, not a flattened bitmap; heavy drawings (more than 2,000 vector nodes **(default)**) are exported whole as one SVG |
| `video:` | `<video poster>` | a poster image fill; the video file by the same name | file exists in the media folder |
| `list:` / `item:` | `<ul>` / `<li>` (`list-ordered:` gives `<ol>`) | `item:` children | items only inside a list |
| `table:` | `<table>` with `<th scope>` from the first row | a grid of text layers | rows have equal cell counts |
| `field:` | `<label>` + `<input>` (`field-area:` gives `<textarea>`) | a visible label text | label present |
| `slot:` | a placeholder the project fills in code (a map, a chart, an embed) | — | reported as "filled in code" |

Rules for the scheme:

- A role is read only from the prefix. A layer that looks like a button but has no `button:` prefix is a plain box, and preflight lists it as "looks interactive, has no role" when it has a prototype interaction.
- A component instance takes the role of its prefix; a component's main can carry the prefix once for all instances.
- Unknown prefixes are a preflight error, not ignored.

## 3. Rules on the Figma side

Each is checked by preflight (section 5). E = error (blocks the conversion of that frame), W = warning (converts, reported).

| # | Rule | How preflight reads it | Level |
|---|---|---|---|
| F1 | Role layers follow section 2. | layer names | E |
| F2 | **A click area is exactly its layer's box.** The converter gives `a`/`button`/`input` the layer's own box and never adds a separate overlay. No transparent or invisible layer carries an interactive role (`link:`, `button:`, `field:`) or a prototype interaction. Structural roles (`page:`, `section:`, …) may be transparent. | interactive layers, and layers with reactions, that have opacity 0, `visible: false`, no fills/strokes/children, or every fill at alpha 0 | E |
| F3 | An interactive layer (`link:`, `button:`, `field:`, or any layer with a reaction) covers no more than 25% of its frame **(default)**; above 50% is an error. A page-wide link is never intended. | box area / frame area | W > 25%, E > 50% |
| F3a | On a frame drawn for phone (`@phone`), interactive layers are at least 44 × 44 px. On PC frames this is not checked; the phone derivation grows them (section 6). | box size | W |
| F4 | A link's target comes from the Figma prototype: "Navigate to" a frame gives an internal link to that frame's page; "Open link" gives its URL **(open: prototype vs name)**. | `reactions` on the layer | E if missing |
| F5 | An `img:` layer's name is its file name: `img:site-plan` exports `site-plan.<ext>`. Lowercase letters, digits, hyphens. Same name means same picture. | name pattern; two layers with one name and different image hashes | E |
| F6 | Every `img:` and `drawing:` carries alt text, or is marked decorative (`alt=""`). Alt text lives in the layer's Figma annotation **(open: annotation vs a project table)**; the word `decorative` as the annotation marks it decorative. | `node.annotations` read by `use_figma` | E |
| F7 | Text stays text. No outlined text, no text inside a picture except in drawings and photos. | vector groups shaped like glyph runs; pictures named like headings | W |
| F8 | Colours, type and spacing come from Figma variables and text styles whose names match the code's tokens (`color/text/primary` in Figma is `--color-text-primary` in CSS and `color.text.primary` in TS). | fills, strokes, gaps, paddings and text styles not bound to a variable or style | W (screen path), not checked (document path) |
| F9 | Web and app screens use auto layout on every container that holds more than one child. Fixed documents are exempt. | `layoutMode` on frames with ≥2 children | W |
| F10 | Fonts used are available to the web (a web font, or a file the project supplies). | font family list against the project's list | W |
| F11 | Nothing that must reach code is hidden. Hidden layers are not converted. | hidden layers with a role | W |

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
- Source: Figma's own code export (`get_design_context`, which answers with React+Tailwind at absolute positions). The converter translates that to plain HTML with inline or per-element CSS; it does not re-derive layout.
- Text stays text, in the frame's fonts, sizes, colours and line breaks. Pictures are cropped to their layer (`object-fit: cover` with the fill's crop), never stretched.
- A frame too heavy for `get_design_context` (it answers with metadata only) is read from a temporary copy in which the heavy subtree is replaced by an empty box; the subtree itself is exported whole as one SVG (or PNG when the SVG is too heavy) and placed in that box. The temporary copy is deleted in the same task.
- Roles still apply: links and buttons are placed at their layer's box over the stage, with no other click area.
- Check: each stage is captured at the frame's size and compared with Figma's export of the frame (side by side, and a difference picture). Differences larger than 2 stage units in position or any missing element are listed.

### Screen path (web and app screens)

Figma's official export, adapted by the agent.

- Load `figma:figma-design-to-code` before calling `get_design_context`. Read variables (`get_variable_defs`) and the Code Connect map (`get_code_connect_map`).
- The export is a reference, not the result. The agent rewrites it into the project's components (Code Connect first, then the project's own component folder), the project's tokens (F8), and the project's layout primitives. Absolute positions from the export are replaced by flex or grid from the auto layout.
- Roles from section 2 decide elements; the export's element choices do not.
- A value with no matching token is listed, not hard-coded silently; the agent proposes a token or the nearest existing one.

## 5. Preflight

Runs before any conversion, read-only on Figma: one `use_figma` read per page that returns, per layer, name, type, box, visibility, opacity, fills (with image hash and variable binding), text style, auto layout, reactions and annotations. The rules F1–F11 are applied to that read.

Output: a review page in the project's output folder, like `print-check`'s: per frame a pass or a list of findings, each with its rule number, the layer name, what to do in Figma, and a cropped picture of the layer (from `get_screenshot` of the frame, cropped to the layer's box plus 16 px). Errors first.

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
| Columns | as drawn | at most 2 columns; 3 or more become 2 | 1 column, in reading order (top to bottom, then left to right) |
| Navigation | as drawn | as drawn if it fits, else collapsed | collapsed to a menu button that opens a full list |
| Side panels | as drawn | below the main content | below the main content |
| Type scale | as drawn | headings step down one step of the scale | headings step down two steps; body at least 16 px |
| Spacing | as drawn | section gaps × 0.75 | section gaps × 0.5, page margin 16 px |
| Pictures | as drawn | full column width, aspect kept | full width, aspect kept |
| Tables | as drawn | horizontal scroll inside the table only | each row becomes a card, unless the page is drawn per width |
| Touch targets | as drawn | each `a`/`button`/`input` at least 44 × 44 px | same; the element's own box grows by padding (centred on the mark), so the box is still the click area (F2) and no overlay is added; neighbours move apart rather than overlap |
| Hover | allowed as an extra | never the only way | never the only way |

Only pages a person must decide get their own frames per width: wide tables, large drawings, complex diagrams. They are named `<page>@phone`, `<page>@pad`, `<page>@pc`, and their role layers carry the same names in each, so one element is one id at every width. When such frames exist, they win over derivation for that page.

Review: the agent captures every page at 390, 820 and 1440 and shows the three side by side for a person to approve. Optionally (the user asks), the captures go back on the Figma canvas through HTML to Figma as `<page>@phone (derived)` and `<page>@pad (derived)`, beside the PC frame, for comment and editing there.

Fixed documents (document path): scaled whole on PC and pad. On a phone the stage is shown whole and the person zooms (pinch, double tap); there is no second layout unless the project asks for one.

## 7. Post-build checks

Run on the built output in a headless browser at 390, 820 and 1440 px wide. Errors block publishing; warnings are listed.

| # | Check | How it is measured | Threshold | Level |
|---|---|---|---|---|
| P1 | No large click area | each `a`, `button`, `[onclick]`, `[role=button]`: its box area / viewport area at that width | > 25% **(default)** warn, > 50% error | W / E |
| P2 | No nested interactive elements | `a`, `button`, `input`, `select`, `textarea`, `[tabindex]` inside another of these | any | E |
| P3 | Every picture has a name and a description | `img`, `svg[role=img]`: file name matches `[a-z0-9-]+(\.[a-z0-9]+)+` (so `media-to-web`'s `site-plan.thumb.webp` passes); `alt` present; non-empty unless decorative is recorded | any | E |
| P4 | No duplicate ids | `id` values across the page | any | E |
| P5 | Page weight within budget | sum of transferred bytes for the first view, measured | 2 MB **(default)** for the first view; media files against `media-to-web`'s own budget | W, E at 2× |
| P6 | No horizontal overflow | `document.documentElement.scrollWidth > innerWidth` | any, at each width | E |
| P7 | No clipped text | elements with text whose `scrollWidth > clientWidth` or `scrollHeight > clientHeight` while `overflow` is `hidden` or `clip`, or `text-overflow: ellipsis` not intended by the design | any | W |
| P8 | Touch targets big enough | each interactive element's box at 390 px | at least 44 × 44 px, the element's own box (padding, section 6), never an added overlay; boxes of two targets do not overlap | E |
| P9 | Body text readable on phones | computed `font-size` of body text at 390 px | at least 16 px; inputs at least 16 px | W |
| P10 | Nothing on hover only | content revealed by `:hover` without a `:focus`/click path; checked by grep of the source and by tabbing | any | W |
| P11 | The click goes where it says | click the centre of each `a` at each width; the URL reached equals the `href`; click 10 points of empty page area; none navigates | any mismatch | E |
| P12 | Roles survived | every role layer of the Figma read exists in the output by its id | any missing | E |

The report is a review page like preflight's: per page and width, each finding with a cropped screenshot boxed in red.

P1 and P11 exist because a conversion without these rules once produced an invisible link covering a whole page, so a click anywhere went to the first page. Both together catch that.

## 8. Output shapes

### Plain HTML+CSS

```
<out>/
  index.html            one file per page, or one file with all pages for a deck
  <page>.html
  styles/tokens.css     :root custom properties from the Figma variables (F8)
  styles/site.css       layout and components
  media/                from media-to-web (originals stay out of the output)
  figma-map.json        per page: Figma node id -> element id, role, box at each width
```

No framework, no build step needed to open the page. Element ids from section 2. `figma-map.json` is what Link Figma and HTML and HTML to Figma read to tie elements back to layers.

### TypeScript

For a project with its own app (React is assumed unless the project says otherwise **(open)**):

- `tokens.ts` exports the variables as a typed object (`as const`), generated from the same source as `tokens.css`; names follow F8.
- One component per reusable Figma component, typed props for its variants and text overrides, placed where the project keeps components; Code Connect maps them both ways.
- Pages compose components; no absolute positions on the screen path.
- `figma-map.json` as above.
- The project's own `typecheck`, lint and tests run before the post-build checks.

## 9. Project config

Each project's config (path listed in its `SKILLS.md`) holds: the Figma file and pages, `kind` per page (section 4), the output folder, the output shape (HTML+CSS or TypeScript), the token prefix, accepted exceptions with reasons, and any changed defaults from sections 3, 6 and 7. Nothing is written into the skill folder.
