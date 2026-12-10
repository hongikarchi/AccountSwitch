# What Figma's tools take

Measured on 2026-12-10 against a live Figma design file: Figma's plugin for Claude Code 2.2.211, a Pro plan, a Full seat, a Windows PC, the pages opened in a Chromium browser. Every row below was measured on that day unless it says **stated** (Figma's tool description or documentation says so; not reached here) or **not known**. When Figma changes, measure again and change the date.

## The tools

| Tool | What it takes | What was found |
|---|---|---|
| `generate_figma_design` | a page at an `http` address, with Figma's capture script in it | The way a document gets onto the canvas (section "The capture"). A call with no `captureId` gives a capture id; the page opened at `<address>#figmacapture=<id>&figmaendpoint=...` sends itself; a call with the `captureId` says `processing`, then gives the new frame's id. 5 to 15 seconds per page. Each id is used once. It takes no `file://` address (stated) |
| `html_to_figma` | one HTML document (stated) | **Not offered** by the plugin measured. Figma's documentation names it; nothing about it was measured |
| `use_figma` | JavaScript for the plugin API | Section "use_figma" |
| `create_session` | the file key | Called once before the other tools; its id goes into every call |
| `get_screenshot` | a frame's id | A picture of a frame, as an address to download |
| `upload_assets` | PNG, JPG, GIF, WebP, SVG | Not needed: the capture brings the pictures. 10 MB per file, 60 files per call (stated) |
| `send_code_to_figma` | a local project | Not used: it makes a code layer, no design layers (stated) |

Two agents working on two pages of one file at the same time did not disturb each other.

## The capture

**Where the frame lands.** With `nodeId` set to a page's id, the frame is a top-level frame of that page, at y 0, 40 px to the right of the rightmost layer there (on an empty page at 0, 0). With no `nodeId` the tool says it makes a new page (stated; not tried). Two captures sent at the same moment landed at the same place, one on top of the other: send them one after another. `name.js` places the frames again anyway.

**The frame.** Its name is the document's `<title>`. Its width is the width of the document's root element: a document `prepare` pinned to 390 px gave a 390 px frame in a 1440 px window, and a 1440 px document a 1440 px frame in a 1280 px window. A page that pins nothing gave a frame as wide as the window. Its height is the document's height, or the window's when the document is shorter (a short page in a 900 px window: 900).

**The layers.** Every element becomes a frame with auto layout (vertical, horizontal or grid), named by its kind: `Body`, `Header`, `Navigation`, `Link`, `Main Content`, `Section`, `Heading 1`, `Paragraph`, `Button`, `Image`, `List`, `List Item`, `Table`, `Container`, `Text Input`. An element's words are a text layer inside it, named by its words. An element with a margin gets a wrapper around it named `<its name>:margin`. An element with `display: none` is not captured; one with `opacity: 0` is, with opacity 0. No variables, styles or components are made.

**A wrapper and its only child become one layer** when their boxes are the same (a `div` around a `ul`, no padding between them). The layer keeps one of the two names: the outer one at one width, the inner one at another, where the page's CSS differs. So of two map elements with one box, one has no layer; `name-js` gives the layer to the element whose name it carries and reports the other.

**Boxes differ a little from the browser's.** Heights that are not whole px are rounded per layer, so layers low on a long page sit 2 to 3 px higher than the browser measured (a 1,700 px page: 2.6 px at the foot). A margin that collapses through its parent in the browser lies inside the parent's layer in Figma (a box 48 px taller, starting 48 px higher). `verify` lists these as 확인, not as faults.

**What reaches a layer's name.** Only `aria-label`, and `alt` on a picture:

| The element | The layer's name |
|---|---|
| a `div` with `aria-label="link:more"` | `link:more` |
| a tag with a kind of its own (`a`, `button`, `p`, `h1`…, `section`, `nav`, `header`, `footer`, `ul`, `li`, `input`, an inline `svg`) with that label | `Link - link:more` |
| an `img` with `alt="img:plan"` (the `alt` wins over `aria-label`) | `Image (img:plan)` |

`id`, `data-name`, `title`, `class`, `data-testid` and `aria-labelledby` do not reach the name. So `prepare` writes each map element's role name into `aria-label` (and `alt`), `name-js` finds the layer by it, and `name.js` then names the layer `<role>:<name>` alone.

**Text.** A text layer of one line hugs its words (auto width), so it is narrower than its element; text that wraps has the element's width and auto height. A paragraph with `strong` or `a` inside is one text layer with styled ranges. The colour, size, weight and line height are kept.

**Links.** An `a` is a frame like any other; its text is underlined where the page underlines it. The address is lost: no hyperlink, no prototype connection. `name.js` sets the connection from the map's `href`.

**Pictures.** An `img` (a PNG, or an SVG file) becomes a frame with an image fill; an SVG file is drawn as pixels. An inline `svg` becomes a frame with vector layers. A CSS background picture becomes an image fill of its element's frame. Pictures inlined as data addresses arrive whole.

**Size.** A document of 1.6 MB with a 1.2 MB picture inside passed. One capture may be 50 MB, pictures included (stated; not reached). `prepare` stops above it (`HTML_MAX_BYTES`).

## Fonts

- The capture takes the font the browser really drew: the first font of the page's list that the PC has. A page asking for `Inter, Arial, sans-serif` on a PC without Inter arrives in Arial. A generic name (`sans-serif`) arrived as the browser's own default.
- A font Figma does not have stays on the layer by name, the layer says so (`hasMissingFont`), and Figma draws it in another font. The words keep their size but not their width: `Home` went from 48 to 51 px, and because every element is auto layout, its neighbours moved (a menu 12 px to the left). Missing here: Arial, Malgun Gothic, Georgia. Present: Inter, Noto Sans KR (Korean text in Noto Sans KR arrived unchanged).
- So: build the page with a font that both the PC and Figma have, or expect boxes to differ. `read.js` returns the missing font of each text layer (`missing`), and `verify` lists them per frame as 확인 and the layers whose box differs from the map.

## use_figma

| What | Found |
|---|---|
| The return | At most 64,000 bytes. Over it the call fails with "Return value exceeds the 64000-byte limit", and **nothing the script changed is kept**. A return of 52,019 bytes passed. `read.js` stops at 56,000 (`READ_BUDGET`) and says where to go on |
| The code | At most 50,000 characters (the tool's own description; not sent). A naming script is split at 40,000 (`SCRIPT_CHARS`) |
| Pages | Every call starts on the file's first page; another page is loaded with `loadAsync` before its layers are read |
| Annotations | Writable on this plan and seat, on frames and on text layers; read back as `{label, labelMarkdown}`. Other plans and seats: not known; `name.js` reports the error per layer |
| "Open link" | Takes any text as the address: `index.html`, `./files/plan.pdf`, `#hours`, `/about`, `mailto:` addresses. Read back with `openInNewTab: true` |
| "Navigate to" | Only to another top-level frame of the same page. A connection to the frame the layer is in is refused ("destinations must be a different top-level frame"), so a link to its own page is written as "open link" with its address |
| Reading reactions | Each comes back with both `action` and `actions` |
| Fonts | 8,927 font styles were available to the account; fonts that are only on the PC are not among them |

## After the capture: Figma to HTML's preflight

Run on 2026-12-10 on the frames this skill had named (`../../figma-to-html/scripts/figma_to_html.py`, `figma-js` then `preflight`). On the example's six frames it found nothing to fix: the frames were read as pages by their `page:` names, and every role, link target, picture name and description was read from the layers. What it lists for any capture, as 확인:

| Finding | Why a capture has it |
|---|---|
| F8: colours, type and spacing not bound to a variable or style | the capture makes plain layers, no variables or styles |
| F5: a picture's pixels are under twice its box | the capture keeps a picture at the size the page shows it; an SVG file is drawn as pixels at that size |
| The frames at pad and phone width have no kind in the config | the config names one frame per page; say `kind` for the page once in the project's config |
| F1: the phone frame's role names differ from the PC frame's | an element the page hides on a phone has no layer there |

On the harder page it also found one thing to fix, which is the page's own: a `section:` whose only heading is the page's `h1:` (rules section 2 asks for `h2:` to `h6:`). Its table, field, ordered list, slot, decorative picture and the links to a file and to an anchor passed.

Its read has no continuation: six frames (159 layers) came back in 31,289 bytes, and ten frames (491 layers) would have been 100,166 bytes, over the limit of `use_figma`. Until it reads in parts, read a page with many frames a few frames at a time.

## Does not work, or not known

| What | State |
|---|---|
| A link's address on the captured layer | Lost in the capture; comes only from the map (above) |
| `#anchor` inside another page (`guide.html#faq`) | The connection goes to that page's frame; the anchor has no place in a prototype connection. `verify` says so as 참고 |
| An element not shown at a width (`display: none` on a phone) | No layer exists; the map's box for that width must be null, or the element is reported as not found |
| Two map elements with one box (a wrapper and its only child) | Found by their names when both carry one; by box alone they are reported, never guessed |
| Whether annotations can be written on a Starter plan or a View seat | not known |
| The limits of 50 MB per capture and 10 MB per asset | stated, not reached |
| `html_to_figma` | not offered; nothing measured |
| A capture without `nodeId` | not tried: the test file allowed one page only |
