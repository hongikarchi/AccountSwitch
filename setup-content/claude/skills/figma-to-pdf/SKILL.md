---
name: figma-to-pdf
description: Figma to PDF. Export the frames of a Figma page as one PDF at full quality, page by page, in the right order (each frame exported on its own, then merged), ready for the compress-pdf skill to make the copy that is sent. Use when the user asks for a PDF of a Figma document or deck, or when Figma's own "Export frames to PDF" gave blotchy pictures or a file that is slow to open. Triggers - PDF 뽑아줘, 피그마 PDF, PDF로 내보내기, PDF export, 제출용 PDF, Figma to PDF.
---

# Figma to PDF

Makes one PDF from the frames of a Figma page. This skill only reads Figma and writes local files.

Why not Figma's own menu: "Export frames to PDF" keeps every picture's full pixels and compresses them hard (JPEG quality about 45), so dark areas show blotches and the file is still large. Exporting each frame on its own through the Figma MCP gives the pictures at high quality. That file is large (often 300 MB or more for 30 pages); the `compress-pdf` skill then cuts and resamples the pictures. There is no dpi or compression setting on the Figma side: quality is decided in `compress-pdf`.

Needs: the Figma MCP tools (`use_figma`, `download_assets`), `uv`. Load the `figma:figma-use` skill before any `use_figma` call.

## What the user gives

- The Figma file and page (a URL with `node-id` is enough: the file key and the page id come from it).
- Which frames make the document, when the page holds more than that (drafts, old versions). Ask only when step 1 shows something unclear.
- Where the PDF goes and its name.

## Steps

Work in a new local folder `<work>/pdf_<YYMMDD>/` outside git (PDFs are never committed). `<skill>` below is this skill's folder.

1. **Read the frames.** Set `PAGE_ID` in `<skill>/scripts/list_frames.js` (and `ORDER`: `name` when frame names start with page numbers, `canvas` when the layout on the canvas is the order) and run it with `use_figma`. It returns the export list (`file`, `id`, `name`) and what to settle first:
   - `samePlace`: two frames on one place (a duplicate, often one hidden). Export the visible one.
   - `sameNumber`: two visible frames with the same page number. Ask which one counts.
   - `hidden`, `otherSizes`: left out; say so if the user might expect them.
   Take the ids from this read every time. Frames get duplicated, hidden and renumbered while people work, so a list written earlier is not safe.
2. **Export** each frame with `download_assets` (`defaultFormat: "pdf"`) and save it as `pages/<file>` with `curl -sfL -o`. The URLs expire, so download each batch right after it is requested. Each call also returns a long list of pictures and SVGs that is not needed: for more than about ten frames, give the whole list (`file = node id`) to one background agent and take back one line per file (bytes on disk equal to `export.sizeBytes`, starts with `%PDF`).
3. **Merge.**
   `uv run --no-project --with pymupdf python -X utf8 "<skill>/scripts/pdf_merge.py" pages merged_full.pdf --pages <N>`
   It stops when the count is wrong or a page has another size. `merged_full.pdf` is the full-quality source: keep it.
4. **Make the copy that is sent** with the `compress-pdf` skill (`--for screen` or `--for print`), and check it there against `merged_full.pdf`.
5. **Deliver** only where the user named, under the name they gave. Never write over an existing file; when a name is taken, add a number and say which file to open.
6. **Report** in the user's language: pages, megabytes of the full file and of the copy, where it is.

## What Figma writes into the PDF

- Text is text (it can be searched and copied), except text with effects or masks, which Figma writes as outlines.
- Every stroked line is written as a thin filled outline, not as a line. A plan with planting or hatches becomes hundreds of thousands of tiny shapes, which is what makes a viewer slow. `compress-pdf` says what can be done about that.
- Hidden layers are not exported. Layers outside a frame's bounds are clipped away when the frame clips its content.
- The PDF is RGB. When a print shop asks for CMYK, say that this path does not convert.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Change anything in Figma from this skill.
- Export from a list of frame ids that was not read in this run.
- Turn a page into one picture to make it lighter: zoomed text and lines must stay sharp.
- Commit PDFs, or put a server path into a tracked file.
