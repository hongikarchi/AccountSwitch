# What Figma's tools take

Read on 2026-12-10 from Figma's documentation of its MCP server and from the `figma` plugin's own skill files. **Nothing below was measured against a live Figma file:** the Figma connection was not signed in when this skill was written. A row marked "documented" is what Figma states; "not known" is neither stated nor measured.

## Documented

| Tool | What it takes | Limits and behaviour |
|---|---|---|
| `html_to_figma` | one HTML document (not an address) | up to 50 MB; must be self-contained, CSS and pictures inside, outside links are not loaded; may target up to 20 elements per call, each its own frame; with no place chosen the layers go to a new page; the result is plain layers, no components or variables |
| `generate_figma_design` | the live page of a running web app, picked in a browser toolbar | needs a file key; not counted in the rate limit; the capture rasterizes the pictures it sees |
| `send_code_to_figma` | a local project | makes a code layer or a Make file, no design layers |
| `upload_assets` | PNG, JPG, GIF, WebP, SVG | 10 MB per file, 60 files per call; the bytes are posted to the returned addresses; onto a named layer as its fill, or as new frames; an SVG becomes vector layers |
| `use_figma` | JavaScript for the plugin API | a return of at most 48,000 UTF-8 bytes; cannot add pictures; fonts must be in the Figma account, fonts only on the PC are not there; the page context starts at the first page on every call |
| `create_new_file` | nothing | a blank file in drafts |

The tool reads these as constants at the top of `scripts/html_to_figma.py` (`HTML_MAX_BYTES`, `ASSET_MAX_BYTES`, `RETURN_MAX_BYTES`). A read is cut at 40,000 bytes and continued; a naming script longer than 40,000 characters is split, which is a precaution, not a documented limit.

## Not known: look at these on the first live run

| Question | Why it matters here | What the tool does until it is known |
|---|---|---|
| How `html_to_figma` names layers: does an element's `id`, `data-name` or tag reach the layer name? | finding layers by name | accepts `<role>:<name>` and `#id` as a name; accepts the bare id only where the box agrees; otherwise finds by words and box |
| The width it lays the document out at, and whether the frame it returns is that wide | one frame per width | the document pins its own width and has its media queries resolved; `verify` reports a frame of another width |
| Where the frames land and what the call returns (the frame's id) | `uploaded` needs the id | `name.js` moves a frame from any page onto the map's page |
| How a text layer's box relates to its element's box | finding and checking text | a text layer inside its element's box counts as in place |
| Whether an inlined SVG picture becomes an image fill or vectors | finding `img:` layers | a layer with an image fill is preferred; else the layer at the box |
| Which font is drawn when the page's font is not in the Figma account | boxes shift | `prepare` lists the fonts; `verify` reports shifted boxes |
| Whether annotations can be written on the user's plan and seat | alt text (rules F6) | `name.js` reports the error per layer |
| Whether a prototype "open link" takes a relative address or `#anchor` | links that are no page of the map | `name.js` writes the href as it is and reports an error if Figma refuses |
| A length limit on the code `use_figma` takes | long naming scripts | split at 40,000 characters |

When a row is measured, move it to the table above with the date, and change the tool where the measurement disagrees.
