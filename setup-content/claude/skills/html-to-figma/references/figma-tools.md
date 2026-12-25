# What Figma's tools take

Measured on 2026-12-10 against a live Figma design file: Figma's plugin for Claude Code 2.2.211, a Pro plan, a Full seat, a Windows PC, the pages opened in a Chromium browser. Every row below was measured on that day unless it says **stated** (Figma's tool description or documentation says so; not reached here) or **not known**. Section "The SVG route" was measured on 2026-12-14 with the claude.ai Figma connector on a Mac (a Pro plan, a Full seat). Rows marked **trial** come from a design-system trial of 2026-12-11 (Figma's plugin 2.2.211, Windows), which captured component sheets and deck pages with this skill's steps. What `screens_to_figma.py` rests on (`../SKILL.md`: "What counts", "The upload of whole areas", "What the import draws differently", and the list of families) was measured on 2026-12-26 with invented screens on Windows, plugin 2.2.211; the sizes marked **macOS** come from a run on another computer on the same day. When Figma changes, measure again and change the date.

## The tools

| Tool | What it takes | What was found |
|---|---|---|
| `generate_figma_design` | a page at an `http` address, with Figma's capture script in it | The way a document gets onto the canvas (section "The capture"). A call with no `captureId` gives a capture id; the page opened at `<address>#figmacapture=<id>&figmaendpoint=...` sends itself; a call with the `captureId` says `processing`, then gives the new frame's id. 5 to 15 seconds per page. Each id is used once. It takes no `file://` address (stated) |
| `html_to_figma` | one HTML document | Gives an address, used once, to which a script posts the document, so its text does not pass through the conversation; a screen was there after 6 to 8 seconds, drawn as the capture draws it (2026-12-26). Every call counts ("What counts"), which the capture does not, so this skill does not use it |
| `use_figma` | JavaScript for the plugin API | Section "use_figma" |
| `create_session` | the file key | Called once before the other tools; its id goes into every call |
| `get_screenshot` | a frame's id | A picture of a frame, as an address to download |
| `upload_assets` | PNG, JPG, GIF, WebP, SVG | The capture brings its own pictures. With no capture tool it is the way in: an SVG file becomes an editable frame (section "The SVG route"). 10 MB per file, 60 files per call (stated) |
| `send_code_to_figma` | a local project | Not used: it makes a code layer, no design layers (stated) |

Two agents working on two pages of one file at the same time did not disturb each other.

## What counts

Figma's page on rate limits (https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/, read 2026-12-26) gives a View or Collab seat, and so a free account, up to 20 tool calls a month, and leaves `generate_figma_design`, `create_new_file` and `whoami` out of it. It says that the limits may change at any time. Tried: on a free account whose month was used up, `html_to_figma` and `use_figma` were refused and `generate_figma_design` still put a screen there. `get_screenshot`, `get_metadata` and the other reading tools count. Asking `generate_figma_design` about an upload with its `captureId` does not.

## The upload of whole areas

- **The chain.** The answer to an upload holds `success`, the ID for the next one (`nextCaptureId`, for the same file and page) and `claimUrl`, which opens the file to whoever has it: never print or keep it. An ID still worked ten minutes after it was given; one that was used is refused (`CAPTURE_ID_ALREADY_SUBMITTED`), as is an old one (`CAPTURE_EXPIRED`). Two chains at the same time put their frames on top of each other. An answer 429 says in `retry_after_seconds` how long to wait.
- **The time.** Figma's script stops waiting for the answer after 60 seconds, while Figma goes on: documents of 26.9 to 41.4 MB (22,600 to 38,000 layers) got no answer there, and all of them arrived (**macOS**). 22.0 MB with 14,400 layers took 58 seconds (**macOS**). So `capture` sends the document itself and waits up to ten minutes: 250 screens with 19,500 layers in one document answered after 70 seconds and were there once. Fifty screens in five areas took 43 seconds to send, after 12 seconds to freeze.
- **The size.** 900 to 1,500 bytes per layer, pictures apart; what is `display: none` would count too, so the freeze leaves it out.
- **What arrives**: a frame per document with a frame per section and per screen in it, not Figma's sections.

## What the import draws differently

Each of these was seen in Figma on 2026-12-26 with one invented screen, and `freeze` writes the part another way, so that it arrives as the browser shows it. The screens are kept in `../examples/cases`; the tests hold what is sent for them.

| In the page | What the import made of it | What is sent instead |
|---|---|---|
| a text that the browser wraps | wrapped anew with Figma's own widths | the browser's line ends as fixed breaks, one text layer |
| a text with boxes in it (highlighted words, chips) | lines run together beside a box | a block for each line; a text without boxes stays one layer |
| any text | set by the font's own line in Figma, up to some px off | its place in the upload moved by the difference (`renamed`) |
| a height that is no whole number and not written in the page | rounded per block: 19 px off at the foot of a page of 4,518 px | the height written: 0.1 px off there |
| text fields, date fields | a date without its form and icon; in the other run also words twice and long words wrapped (**macOS**) | a box with the words the browser shows, cut at its edge |
| a switch or tick box the page draws itself | without its knob | a box with its `::before` and `::after` as parts |
| range, file, colour and progress fields | not as the browser draws them | a picture |
| a button or field that the page does not style | a black edge of 2 px | the thin grey edge the browser shows |
| an arrow or picture placed from the right or the bottom | in another place | its place in px from the left and the top |
| `box-shadow: inset` as an edge; `outline` | not drawn | a border; a ring over the part |
| an empty box in a `space-between` row | left out, its neighbours moved | at least 1 px wide and high |
| something `absolute` over a part that comes later (a menu, a calendar) | under it | drawn last, at its measured place |
| `text-overflow: ellipsis` on a text that just fits; a text cut after some lines | `...` where there is none; the whole text | no ellipsis; the lines that show, with `…` |

These stay different, and `freeze` says so in a `NOTE`: `-webkit-text-stroke`, a CSS counter, a part under a later one that cannot be taken out of its place (it is cut, see-through or turned there). Not a fault here, though seen in another run: a wide table cut half way, `flex: 1` boxes that shrink to their words, a missing `▾` (Figma draws such signs in a font of its own, a little different in size).

Text in the app's own font is as wide in Figma as in the browser. Where the font was replaced, Korean lines are some px narrower or wider; only the same font mends that.

## The capture

**Where the frame lands.** With `nodeId` set to a page's id, the frame is a top-level frame of that page, at y 0, 40 px to the right of the rightmost layer there (on an empty page at 0, 0). With no `nodeId` the tool says it makes a new page (stated); in the trial it landed on the file's first page (2026-12-26). Two captures sent at the same moment landed at the same place, one on top of the other: send them one after another. `name.js` places the frames again anyway.

**The frame.** Its name is the document's `<title>`. Its width is the width of the document's root element: a document `prepare` pinned to 390 px gave a 390 px frame in a 1440 px window, and a 1440 px document a 1440 px frame in a 1280 px window. A page that pins nothing gave a frame as wide as the window. Its height is the document's height, or the window's when the document is shorter (a short page in a 900 px window: 900).

**The layers.** Every element becomes a frame with auto layout (vertical, horizontal or grid), named by its kind: `Body`, `Header`, `Navigation`, `Link`, `Main Content`, `Section`, `Heading 1`, `Paragraph`, `Button`, `Image`, `List`, `List Item`, `Table`, `Container`, `Text Input`. An element's words are a text layer inside it, named by its words. An element with a margin gets a wrapper around it named `<its name>:margin`. An element with `display: none` is not captured; one with `opacity: 0` is, with opacity 0. No styles or components are made.

**Variables.** On a file with no local variables, none were bound. On a file that has some, the capture binds by value (**trial**): the address sends `bindVariables=true` by default, and a colour, a spacing or a font weight equal to any local variable's value is bound to it, also to collections that have nothing to do with the page (a `space/8` of another collection on 208 layers, a weight variable on font weights). `bindVariables=false` in the `figmaendpoint` address inside the #fragment turned it off. This skill puts plain layers on the canvas, so it is always off: `capture-url` rewrites the address. The SVG route binds nothing.

**A wrapper and its only child become one layer** when their boxes are the same (a `div` around a `ul`, no padding between them). The layer keeps one of the two names: the outer one at one width, the inner one at another, where the page's CSS differs. So of two map elements with one box, one has no layer; `name-js` gives the layer to the element whose name it carries and reports the other. In the trial 32 of 151 component wrappers lost their names this way, and a logo picture became one layer with its button on every deck page (**trial**); the wrappers were named by their place, which `name-js --by-order` does. Whether a box of the wrapper's own (padding, a border) keeps the two apart is not measured. The SVG route keeps both: each map element is its own group, and a picture carries its own name.

**Boxes differ a little from the browser's**, on the way with a map; `screens_to_figma.py` writes the heights and does not have this. Heights that are not whole px are rounded per layer, so layers low on a long page sit 2 to 3 px higher than the browser measured (a 1,700 px page: 2.6 px at the foot). A margin that collapses through its parent in the browser lies inside the parent's layer in Figma (a box 48 px taller, starting 48 px higher). `verify` lists these as 확인, not as faults.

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

**Size.** A document of 1.6 MB with a 1.2 MB picture inside passed. One capture may be 50 MB, pictures included (stated; 41.4 MB went through, **macOS**). `prepare` stops above it (`HTML_MAX_BYTES`).

## The SVG route

The claude.ai Figma connector (2026-12-14) has `use_figma`, `upload_assets` and the read tools, but no `generate_figma_design` and no `html_to_figma`; inside `use_figma` there is no `fetch`. What it takes instead:

**The upload.** `upload_assets` with `count` gives that many addresses (`submitUrl`), each used once and expiring after 10 minutes (stated in its answer). A `POST` of `multipart/form-data` with the file in a field `file` and type `image/svg+xml` answered `{"success": true, "imageHash", "sizeBytes", "contentType", "placedOnNodeId"}` within a second or two; `placedOnNodeId` is the new frame. curl and Python's `urllib` both worked; `upload` uses `urllib`. With `currentPageId` set the frame lands on that page, at y 0, 40 px to the right of the rightmost layer.

**The frame.** A top-level frame named by the uploaded file's name without `.svg`, as wide and high as the SVG's `width` and `height`, with an invisible fill. A `/` in the file name cuts the name: `Shop / Home / 390 / Default.svg` came in as ` Default`. So files are named `<page>@<width>.svg`, and `name.js` names the frames.

**The layers.**

| In the SVG | In Figma |
|---|---|
| `<g id="header:top">` | a group named `header:top` (the colon stays); a `<g>` without an id: `Group` |
| a `<g id>` holding 1,568 characters of JSON, quotes and Korean text in it | the group's name, whole and readable with `JSON.parse` |
| `<rect>` with a fill, a stroke, `rx` | a vector (`Vector`, or its id), fill and stroke kept |
| a shape with `fill="none"` or `fill-opacity="0"` | **dropped**, so a group shrinks to what it paints |
| a shape with `fill-opacity="0.001"` | kept, at that opacity: the area rectangle `prepare --svg` puts in each map element's group |
| `<image>` with a PNG as a data address | a rectangle with an image fill |
| `<image>` with an SVG as a data address | **dropped**: `prepare --svg` writes the drawing in as a nested `<svg>` |
| a nested `<svg>` | a frame of vector layers |
| `clip-path` on a picture | a group `Clip path group` with a mask; such a group takes no annotation, so a picture of the map gets no clip and `text.js` sets the layer's corner radius |
| `opacity` on a `<g>` | kept on the group |
| `<g>` | takes a prototype link (`setReactionsAsync`) but **no annotation** ("this kind of layer (GROUP) takes no annotation"): a picture of the map carries its role name on its own layer |

**Text.**

| In the SVG | In Figma |
|---|---|
| one `<text>` with `font-family="Inter"`, a weight and a size | one text layer in that font, auto width, named by its words |
| `<tspan>`s without a position, of different weight or colour | one text layer with styled ranges |
| a space between two `<tspan>`s | dropped (`plain <b>bold</b>` came in as `plainbold`): `prepare --svg` puts the space inside the run |
| `<tspan>`s with `x`/`y`, separate `<text>`s, a newline under `white-space: pre`, SVG 2's `inline-size` | a text layer per line (in a `Group` for tspans), or one long line: there is no way to bring a wrapped paragraph in as one layer, so `text.js` joins the lines afterwards |
| `font-weight="600"` for Inter | `Bold`: the weight is rounded to a style Figma picks; `text.js` sets `Semi Bold` |
| a weight the family does not have in Figma | Figma's Noto Sans KR has Thin, Light, DemiLight, Regular, Medium, Bold and Black, no Semi Bold; its JetBrains Mono has no SemiBold and writes `ExtraBold`, `ExtraLight` (2026-12-14). `text.js` takes the nearest weight of the same family the way a browser does (600: Bold, then Extra Bold) before the next family, which may lack the page's letters (Inter has no Korean), and lists the swap in `fonts` |
| `letter-spacing` | dropped; `text.js` sets it |
| `font-style="italic"`, `text-decoration="underline"`, `text-anchor="middle"` | `Italic`, underline, centred: kept |
| a family Figma does not have (`NoSuchFont`) | drawn in **Inter Regular, with `hasMissingFont` false**: nothing says it was swapped. `text.js` tries the page's families in order and returns in `fonts` each one Figma lacked and what it used |

**The prototype** (2026-12-14, a new scratch file in the drafts): the example at 390 and 1440 with a third page, a state of the first (`index.html?dialog=join`, served), the button `join` given that `target`, two flows (`Visitor {width}` on the first page, `Phone` at 390) and `figma.layout` (two rows), on a page holding one frame of a person's with a flow of its own. `upload` 6 frames, `text.js` 64 blocks; `name-js --script-chars 8000` wrote two parts; they placed the 6 frames in the two rows, named 39 layers, set 9 links (2 by the `target`, to the state's frame at each width) and the 2 flows beside the person's, which stayed. Both parts run again: nothing moved, renamed, linked or set (`flows.changed` false). `verify`: 39 of 39, nothing to fix or check.

**The read on a page of many frames** (2026-12-14, a new scratch file in the drafts, issue #197): 80 frames of 150 layers each (12,000 layers), 6 of them in the run. Time inside `use_figma`, two runs each: the read that hashed every top-level layer's inside (now `read-js --hashes`) 4.1 and 4.3 s; the default read, which goes inside only the run's frames, 0.23 and 0.35 s. Both returned the 80 top-level layers and stopped at the size limit after about 450 layers of the run's 900, so the parts after the first cost the same in both. Inter's styles there: Thin, Extra Light, Light, Regular, Medium, Semi Bold, Bold, Extra Bold, Black, each also Italic; `text.js` asks for `Semi Bold` first for 600.

**The whole chain** on the example, its two pages at 390 and 1440 with the map's own frame names (`Harbor / {page} / {px} / Default`, no pad width): `upload` 4 frames; `text.js` 35 text blocks, 5 of more than one line joined, no error; `name.js` 37 layers named, 2 alt texts written as annotations (on the pictures' own layers), 7 links set, 10 names made plain, no error; `verify` 37 of 37 elements, nothing to fix and nothing to check (the capture route left 20 to check, mostly font widths). Figma to HTML's preflight was not run on these frames.

## Fonts

- The capture takes the font the browser really drew: the first font of the page's list that the PC has. A page asking for `Inter, Arial, sans-serif` on a PC without Inter arrives in Arial. A generic name (`sans-serif`) arrived as the browser's own default.
- A font Figma does not have stays on the layer by name, the layer says so (`hasMissingFont`), and Figma draws it in another font. The words keep their size but not their width: `Home` went from 48 to 51 px, and because every element is auto layout, its neighbours moved (a menu 12 px to the left). Missing here: Arial, Malgun Gothic, Georgia. Present: Inter, Noto Sans KR (Korean text in Noto Sans KR arrived unchanged).
- A family the PC lacks is drawn in the next one, and the capture writes the font it drew: `JetBrains Mono` came in as Consolas, which Figma lacks as well (**trial**).
- `scripts/figma-fonts.txt` lists the 1,931 families `listAvailableFontsAsync` gave on 2026-12-26 without an upload of the account's own; `freeze` looks there, so it needs no call. For a missing font it compares the width of a sentence, Korean and Latin, in two weights, with a few families that Google Fonts serves and Figma has; without a network it takes the first of them.
- Uploading a font: https://help.figma.com/hc/en-us/articles/360039956894 (read 2026-12-26). TTF and OTF, no web fonts; the person confirms the right to do it; an uploaded font can be used by Figma's MCP server and its agent. The page is headed "All plans", but it does not say outright that a free account may upload, nor that a font which is only installed on the computer reaches the MCP server: neither is known here. The capture tool's own answer names that page as the way to "set up local font access" (2026-12-26; not tried).
- So: build the page with a font that both the PC and Figma have, or expect boxes to differ. Before the upload, `prepare --browser` asks the browser which font it drew for each font list (DevTools' `CSS.getPlatformFontsForNode`; `document.fonts.check()` says yes for a family that is not there) and names each first family the PC lacks, and `fonts.js` (`fonts-js`) returns the families of the page Figma lacks. After it, `read.js` returns the missing font of each text layer (`missing`), and `verify` lists them per frame as 확인 and the layers whose box differs from the map.

## use_figma

| What | Found |
|---|---|
| The return | At most 64,000 bytes. Over it the call fails with "Return value exceeds the 64000-byte limit", and **nothing the script changed is kept**. A return of 52,019 bytes passed. `read.js` stops at 56,000 (`READ_BUDGET`) and says where to go on |
| The code | At most 50,000 characters (the tool's own description; not sent). A naming script is split at 40,000 (`SCRIPT_CHARS`) |
| Through the conversation | The code is a parameter of the call and the return comes back as its answer: with these tools both pass through the conversation, and no script inside Figma can read or write a file (no `fetch` either). That, not Figma, sets the time of a large run: 15 to 60 KB per script or read took about 15 minutes for 151 components (**trial**). So the data rides on the canvas instead where it can: the SVG route carries each text block in its group's name and `text.js` holds frame ids only. A read still comes back as a return |
| Pictures | A call returns up to 5 pictures (`node.screenshot()`), each up to 1,000,000 base64 characters; a larger one is left out and the answer says so. An area of 37 screens at 2,000 px was too large; an overview at 1,000 px and four phone screens in full size passed (2026-12-26) |
| What is missing in it | `exportAsync` with `JSON_REST_V1`, `TextEncoder`, `CompressionStream`, `crypto`, `fetch`; `figma.base64Encode` is there, so `read-layers.js` packs its answer itself (2026-12-26) |
| Time | 5,594 layers read with all their properties in one call, no limit met (2026-12-26) |
| Pages | Every call starts on the file's first page; another page is loaded with `loadAsync` before its layers are read |
| Annotations | Writable on this plan and seat, on frames and on text layers; read back as `{label, labelMarkdown}`. Other plans and seats: not known; `name.js` reports the error per layer |
| "Open link" | Takes any text as the address: `index.html`, `./files/plan.pdf`, `#hours`, `/about`, `mailto:` addresses. Read back with `openInNewTab: true` |
| "Navigate to" | Only to another top-level frame of the same page. A connection to the frame the layer is in is refused ("destinations must be a different top-level frame"), so a link to its own page is written as "open link" with its address |
| Reading reactions | Each comes back with both `action` and `actions` |
| Flow starting points | `page.flowStartingPoints` is read and set on the map's page whether or not it is the current page (2026-12-14). A start must be a top-level frame of that page: a frame inside one is refused ("Can only set flow starting point that is a top level frame and a valid prototype source"), and so is an id that is not there. Setting the list replaces it whole, so `name.js` writes the page's other flows back with the map's |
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
| Two map elements with one box (a wrapper and its only child) | Found by their names when both carry one; by box alone they are reported, never guessed; by their place with `--by-order` where the counts agree |
| Whether annotations can be written on a Starter plan or a View seat | not known |
| The limits of 50 MB per capture and 10 MB per asset | stated, not reached |
| A deck page or a fixed sheet through the capture | `prepare` pins it to its size and pins the body as what holds fixed elements (`contain: layout`); measured in the browser, not yet captured |
