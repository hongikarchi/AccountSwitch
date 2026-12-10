# The example project

A made-up project, "예시 파빌리온": a three-page deck (`kind: document`) and one screen (`kind: screen`), with every file a run needs saved here, so the whole chain runs with no Figma file.

```
uv run --no-project --with pyyaml --with pillow --with jsonschema --with playwright python -X utf8 "<skill dir>\scripts\figma_to_html.py" example --out <a folder of yours> --run
```

It copies this folder into `<a folder of yours>`, draws the pictures a text-only bundle cannot carry, and runs: preflight, take, convert, map, tokens, measure, check; then the faulty project. It ends with one line per step and exits with 0 when every step did what it is for. Open the `review.html` files under `work/reports/` and `faulty/work/reports/` to see what a person gets.

| File | What it stands for |
|---|---|
| `config.yaml` | the project's config: every key with its default; copy it for a real project |
| `read_pavilion.json` | the saved return of `read_<page>.js` (the preflight read) |
| `export/<page>.jsx` | the saved answers of `get_design_context`, one per document page |
| `assets/` | the pictures those answers name; the PNG ones are drawn when the example is copied out |
| `variables.json` | the saved answer of `get_variable_defs` |
| `screen/` | the screen page as the agent builds it on the screen path, using the ids `map` prints and the tokens of `tokens` |
| `faulty/` | one page with planted faults: a link that covers the whole page, an invisible link over it, a picture whose layer has no name. Preflight lists all three; with the exceptions of `faulty/config.yaml` the page converts, and the post-build check catches what reached the HTML |

The saved files were written for this example and never came out of a real Figma file. Their shape follows what Figma answered for a test deck of the same content on 2026-12-10: the read's keys, the export's Tailwind classes, `<a>` on layers with a prototype connection, annotations repeated as attributes, text layers without names. The frame pictures under `work/shots/` are drawn from the read's boxes and colours and stand in for the frames' screenshots.
