---
name: link-to-figma
description: Link to Figma. Relinks pictures and drawings (PDF) that other people upload to a shared folder under fixed file names ("slots") into a Figma document, like InDesign links - the layer's size, scale mode and crop stay, only the picture changes. Covers reading Figma, status with checks (shape, resolution, files still copying, broken files, paper size of drawings), apply (the replaced version kept in an old folder, a swap script for use_figma), post, verify against a read-back with a before/after review page, revert, tying a hand-placed layer to a slot, adding a slot, and the uploaders' guide. Each project gives a YAML config (Figma files, slots, upload folder, checks). Use when uploaded files must replace pictures in Figma, or for 링크 업데이트, 이미지 교체, 도면 교체, 서버에 올린 것 반영, relink, 링크 상태, 되돌리기.
---

# Link to Figma

People put final pictures and drawings into an upload folder under fixed names. This skill puts each one into its places in Figma without touching anything else: text, layout and other layers stay as they are. Drawings (one-page PDFs) go in as checked vectors, or as a 300 dpi picture when the vector fails its check.

The tool is `scripts/link_to_figma.py` (its docstring lists the commands); `scripts/pdf_drawing.py` converts and checks a drawing. Load `figma:figma-use` before any `use_figma` call. Run:

```
uv run --no-project --with pyyaml --with pillow --with pymupdf --with numpy --with playwright python -X utf8 "<skill dir>/scripts/link_to_figma.py" --config <config.yaml> <cmd>
```

`LINK_TO_FIGMA_CONFIG` may hold the config path instead of `--config`.

## What the project provides

- **A config**, copied from `examples/config.yaml` into the project and filled in: the Figma documents (`docs`, file keys), the linked folders, the slots, the checks, the old folder and guide names (`names`), `state_dir` and optionally `copy_to`.
- **`state_dir`**, a folder of the project: `lock.json` (what was applied, the history, held files, ties; written only by the tool), `store/`, `run/`, `figma_<doc>.json`. The tool refuses a `state_dir` inside the skill folder.
- **The upload folder.** Its path stays local: env `LINK_TO_FIGMA_DIR`, or `upload_dir:` in the local file (`local:` in the config, default `<state_dir>/local.yaml`). Never put it in a tracked file, commit or page.
- **`copy_to`** (optional): a folder that gets each applied file as `<slot><ext>`, and a drawing's checked `<slot>.svg` or `.png`. A project that also keeps an HTML copy of the document uses the `link-figma-and-html` skill for that side.

## The run, in order

1. **Read Figma**: `scan <doc>`, run `<state_dir>/scan_<doc>.js` with `use_figma` on that doc's file, save its return as `<state_dir>/figma_<doc>.json`. Scan again before every apply, because people move things in Figma.
2. **`status`**: one line per slot (바뀜, 새 파일, 반영됨, 없음, 보류(되돌림), 자리 없음, 파일 두 개, 올리는 중, 서버에서 사라짐) with its Figma targets, warnings (`!`) and notes (`-`). It also lists picture layers no slot reaches. Tell the user what is ready and what is held and why.
3. **`apply`** takes every clean changed slot at once. `apply <slot> --accept` takes a held slot, only on the user's word. It keeps the replaced version in the upload folder's old folder as `YYMMDD_HHMM_<name>`, copies to `copy_to`, and writes `run/<run>/<doc>.json` and `swap_<doc>.js`. A slot with no Figma layer yet is recorded at once.
4. **Figma, per doc**:
   - `get_screenshot` of each frame in `<doc>.json` `frames`, saved as `run/<run>/before_<id with ->.png`.
   - `upload_assets` with `count` = the number of jobs, `currentPageId`, and **no nodeIds**.
   - `post <run> <doc> <url> [<url>..]`, the URLs in the order given. It checks each picture hash; if one is wrong, do not swap; post again with fresh URLs.
   - Run `swap_<doc>.js` as it is; save its return as `run/<run>/<doc>_swap.json`.
   - After screenshots as `after_<id>.png`.
   - `scan <doc> <the run's pages>` (apply prints them), run it, save `figma_<doc>.json`.
   - `verify <run> <doc>`: compares the read-back with the plan (picture, box, scale mode, crop; for a drawing its place and scale in the frame), records the applied state and writes `review_<doc>.html`. It refuses a read-back older than the swap.
   - Show the user the review page.
5. **`revert <slot>`** makes a new run from the stored previous file; do step 4 for it. The newer file in the upload folder is marked held. If the swap reports `picture not uploaded`, upload and post first: Figma drops pictures nothing uses.

## Warnings and what to do

| Warning | Do |
|---|---|
| 비율이 다름 (over `checks.aspect_tol`) | Ask the user: the uploader re-exports at the old shape, or `apply <slot> --accept` and someone fixes the crop in Figma. |
| 해상도 부족 (under `checks.min_dpi` in its largest box, crop counted) | Ask for a larger file. Accept only on the user's word. |
| 자리 목록에 없는 이름 / 다른 폴더 / 받지 않는 형식 | Tell the user which file. Do not rename or move it. |
| 파일 두 개 | Ask which one counts; a person deletes the other. |
| 올리는 중 (size or time changed between two looks `checks.settle_s` apart) | Run `status` again in a minute. |
| 파일을 끝까지 읽을 수 없음 | Broken or cut off in copying: ask for the file again. |
| 용지 크기가 바뀜 / 용지 방향이 바뀜 | A drawing keeps the scale and place a person gave it. Ask for the old sheet, or accept and someone refits it. |
| PDF 변환 확인 실패 | Open the check picture it names (original, converted, difference). A vector over the size limits goes in as a 300 dpi picture of its box: accept on the user's word, or ask for a lighter PDF. |
| Figma 칸에 자리 둘이 닿음 | Ask which slot it is, then rename the layer or untie one. |
| Figma 상태를 아직 읽지 않음 | Run step 1. |
| Figma에 칸이 아직 없음 | Only the record and `copy_to` change. Someone places the picture first. |
| 자리에 연결되지 않은 그림 칸 | If it holds a slot's picture, confirm with the user, then `link <slot> <doc> <node id>`. |

## How a Figma layer is tied to a slot

In this order:
- the layer name `link/<slot>`. A picture slot needs a picture layer. A drawing slot needs a FRAME so named; the drawing goes inside as `link/<slot> drawing` and the frame crops it;
- a tie made with `link <slot> <doc> <node id>`;
- the layer holds a picture this slot has had, or the uploaded file itself (a person dragged it in).

A direct `upload_assets` onto a layer resets its crop to FILL. Always go through the scratch upload and `swap_<doc>.js`. Scratch layers are named `_link_<hash>` in ASCII, because Figma garbles non-ASCII upload names.

## Adding a slot

1. Add a row to the config's `slots`: a name by what it shows (no page number, date or version), its `folder` and `what`.
2. Run `readme` to rewrite the uploaders' guide in the upload folder.
3. Tell the user the file name to hand out.
4. In Figma, name the target layer `link/<slot>`, or tie it later with `link`.

## Trial

Make a trial config with its own `state_dir`, `upload_dir` and one image and one drawing slot. `trial` forgets that config's record and Figma reads and writes `trial_page.js` and `trial_clean.js`: run the first with `use_figma` to make a scratch page `link trial`, run the steps, then the second to remove the page. Offline tests: `scripts/tests/test_link_to_figma.py` and `test_pdf_drawing.py`.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Change text, layout or any layer besides the targets' picture fills (or the drawing inside a `link/` frame).
- Apply a file to a slot it was not named for, or a held file without the user's word.
- Reorganise the upload folder. Create there only folders, the guide files and old-folder copies.
- Edit `lock.json` by hand, or keep state, upload paths or file keys in the skill folder.
