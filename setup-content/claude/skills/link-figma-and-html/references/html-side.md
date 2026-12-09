# The HTML side: what a project supplies

The skill's core works without knowing how a project builds its HTML: the switch, the change log, edits in Figma and reads of Figma. A full two-way sync (building frames from the page, writing Figma's words back into the source, exporting a changed page to Figma) depends on the project's page structure, so it stays with the project. This file says what a project has to supply and what the source project did.

## What a project supplies

| Part | What it is | Why |
|---|---|---|
| A build command | one command that makes the HTML page from the source (text files, data, pictures) | the catch-up ends with a rebuilt page |
| One source for words | the words in data files (YAML or JSON), not written into the HTML by hand | a text changed in Figma has one place to go back to |
| Stable ids on HTML elements | each text element carries an id or a data attribute that does not change between builds | so an element can be tied to one Figma layer |
| A map | per frame, per Figma layer: the element id (or the source key), the text last exported, a layout hash; optionally a hash of the pictures and of the other shapes | to tell an edit made in Figma from one made in the source |
| An export of frames | Figma frames exported as pictures (and the page captured at the same size) | to compare the two media by picture |
| Optionally: a frame builder | a script that reads the built page and writes Figma scripts that draw each page as a frame | for the first build and for rebuilding a frame |

Name the build command, the map and the export in the config under `html:` so the next person finds them. The core does not run them.

## What the source project did

Its tool had seven more commands. They are left out of this skill because each one reads that project's page structure.

| Command | What it did |
|---|---|
| `extract` | opened the built page in a headless browser, stepped each screen to its last state, and walked the DOM: text runs with font, size, weight, colour, line breaks; boxes with fills, borders, gradients; pictures; inline SVG. CSS pseudo-elements were turned into real spans while a screen was read. Scaled the screen to the print frame. |
| `styles` | wrote a script that made the Figma text styles and colour variables from the page's type scale and CSS colour variables. |
| `script` | wrote one build script per frame from the extract: rectangles, pictures as empty boxes to fill by upload, SVG drawings as vectors, text layers styled per run. A script stays under the tool's size limit (about 50,000 characters), so the largest drawings went up as separate SVG uploads and a second script placed them. |
| `map` | wrote the map: per frame, per text layer, its source key and the text exported, the picture in each picture layer, and a hash of the other layers' kinds and boxes. |
| `snap` | after a build, recorded each frame's layout hash from a Figma read and listed text layers that did not go in as built. |
| `push` | source to Figma: text layers whose words changed in the source were updated in place; a frame whose layers, pictures or shapes changed in the source was named for a rebuild. |
| `restyle` | gave text layers without a text style their styles again. |

Its `pull` also wrote Figma's words back into the source: it found each text layer's source key in the map, compared the source's current value with the text last exported, and wrote only when the source had not changed too.

In this skill the snapshot (`<doc>.snapshot.json`) takes the map's place for what the core needs: the last text of each layer and a layout hash per frame. A project that adds the HTML side can keep its own map beside it.

## Rules the source project kept

- Neither side wins silently. An export leaves a text layer changed in Figma as it is and lists it. An import writes nothing when the same text also changed in the source since the last export; the user decides.
- Text with no single source key (a label shared by every page, generated text such as dates in a chart) is listed, never written.
- Layout and picture changes made in Figma are listed for a person to apply in the source; they are not applied by a script.
- While Figma leads, a frame is rebuilt from the page only when the user names it. A rebuild resets crops and placements people set by hand.
- The screen and print forms may differ: the page may build a screen in steps and fade parts in; the print frame shows each page once, at its last step, with nothing faded, and leaves out screen-only buttons.
- Line breaks in the page are carried into Figma as line separators (U+2028) inside a text layer, so Figma breaks lines where the page does; comparisons ignore them.
