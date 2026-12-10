# The example project

A made-up project, "예시 파빌리온": a three-page deck (`kind: document`) and one screen (`kind: screen`), with every file a run needs saved here, so the whole chain runs with no Figma file.

```
uv run --no-project --with pyyaml --with pillow --with jsonschema --with playwright python -X utf8 "<skill dir>\scripts\figma_to_html.py" example --out <a folder of yours> --run
```

It copies this folder into `<a folder of yours>`, draws the pictures a text-only bundle cannot carry, and runs: preflight, take, convert, map, tokens, measure, check; then the faulty project; then the live screen. It ends with one line per step and exits with 0 when every step did what it is for. Open the `review.html` files under `work/reports/`, `faulty/work/reports/` and `live-screen/work/reports/` to see what a person gets.

| File | What it stands for |
|---|---|
| `config.yaml` | the project's config: every key with its default; copy it for a real project |
| `read_pavilion.json` | the saved return of `read_<page>.js` (the preflight read) |
| `export/<page>.jsx` | the saved answers of `get_design_context`, one per document page |
| `assets/` | the pictures those answers name; the PNG ones are drawn when the example is copied out |
| `variables.json` | the saved answer of `get_variable_defs` |
| `screen/` | the screen page as the agent builds it on the screen path, using the ids `map` prints and the tokens of `tokens` |
| `faulty/` | one page with planted faults: a link that covers the whole page, an invisible link over it, a picture whose layer has no name. Preflight lists all three; with the exceptions of `faulty/config.yaml` the page converts, and the post-build check catches what reached the HTML |
| `live-screen/` | a screen as Figma really answered (below) |

The saved files above `live-screen/` were written for this example and never came out of a real Figma file. Their shape follows what Figma answered for a test deck of the same content on 2026-12-10: the read's keys, the export's Tailwind classes, `<a>` on layers with a prototype connection, annotations repeated as attributes, text layers without names. The frame pictures under `work/shots/` are drawn from the read's boxes and colours and stand in for the frames' screenshots.

## live-screen: what Figma really answered

A made-up product page, "달빛 노트", drawn for the first live run of the screen path (2026-12-10) on a test page of a Figma file: a 1440 px frame `page:home` built with auto layout (a header with a menu, a hero with a picture, a row of three instances of one component, a form, a footer), every colour, text style and gap bound to variables with a light and a dark mode; and beside it `page:home-faulty`, a copy with five planted faults. Nothing here was written by hand except the built page. Three things were replaced, and the parts' checksums written again for them: the file's key, the address of its pictures, and the placeholder of the e-mail field (an example address in Figma; this repository lets no address-shaped text in, so it is a sentence of the same length here). The export was taken before the hero layer got its `section:` prefix, so it still says `data-name="hero"` where the read says `section:hero`.

| File | What it is |
|---|---|
| `read_f2h-screen.json`, `read_f2h-screen.from80.json` | the return of `read_<page>.js`, read with `--hashes` at a small budget so that it came in two parts (80 and 10 layers) |
| `variables.json`, `variables_dark.json` | `get_variable_defs` on the frame, and on a copy of it set to the dark mode |
| `export/home.jsx` | `get_design_context`'s code for the frame: note `<button>` on the two menu links that scroll within the page |
| `screen/` | the page the agent built from them by SKILL.md's screen steps: plain HTML+CSS, the pad and phone layouts derived by rules 6 |
| `config.yaml` | the run's config |

What the checks say on it, which the example run asserts:

| Planted in `page:home-faulty` | Caught as |
|---|---|
| a transparent link over the hero | F2 고칠 것 (nothing of it shows), F3 확인 (35% of the frame) |
| a picture in a layer left as `Rectangle 1` | F5 고칠 것 |
| a colour with its variable detached, on two layers | F8 확인, one finding that names both |
| the brand, a `text:` layer flattened to an outline | F1 고칠 것 (`text:` on a vector) |
| a field's label flattened to an outline | F7 확인; the field itself still passes, its placeholder is text |
| the form as a fixed-width frame without auto layout, with a plain group inside | F9 확인, one finding that names both |

`page:home` passes with nothing listed; `map` gives it 34 elements and refuses the faulty frame; the built page passes `check` at the three widths.
