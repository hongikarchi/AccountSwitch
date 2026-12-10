---
name: compress-pdf
description: Compress PDF. Make a PDF lighter and faster to open without breaking it when zoomed - each large picture is cut to the part that shows on its page and resampled for the size it is placed at; text stays text and lines stay lines. Presets for a file read on a screen or sent by e-mail, and for a print shop. Works on any PDF (from Figma, InDesign, Illustrator, PowerPoint). Use when a PDF is too large to send, slow to open or to turn pages, or after the figma-to-pdf skill. Triggers - PDF 용량 줄여줘, PDF가 무거워, PDF 압축, 이메일로 보낼 PDF, 열 때 렉, compress PDF.
---

# Compress PDF

Takes a PDF and writes a lighter copy. The source file is never changed. `<skill>` below is this skill's folder.

## Choose by what the file is for

| For | Command option | What it does |
|---|---|---|
| A screen, e-mail, a large display | `--for screen` | pictures cut to what shows, at most 220 dpi, quality 85 |
| A print shop | `--for print` | pictures cut to what shows, at most 300 dpi, quality 92 |
| Same pictures, smaller line data only | `--for keep` | nothing resampled |

Ask what the file is for when the user has not said. An option given by hand (`--dpi 260`, `--no-crop`) wins over the preset.

## Steps

1. **Run.**
   `uv run --no-project --with pymupdf --with pillow --with shapely python -X utf8 "<skill>/scripts/compress_pdf.py" <in.pdf> <out.pdf> --for screen`
   It prints how many pictures were cut and resampled and the megabytes before and after. A 30-page A3 deck of 381 MB became 86 MB in about 80 seconds.
2. **Check before it leaves.**
   `uv run --no-project --with pymupdf --with pillow python -X utf8 "<skill>/scripts/pdf_compare.py" <in.pdf> <out.pdf> --sheet worst.png`
   - "pages whose words differ" must be an empty list: text stayed text.
   - Open `worst.png` (the page that differs most: source, copy, difference). Resampling shows as scattered specks. A solid area or a shifted edge is a mistake: do not deliver, find the picture and run again with `--no-crop`.
3. **Report** with numbers from these runs: megabytes before and after, seconds to draw all pages, and which program measured them. A time measured here is not the time in the user's viewer; say so.
4. **Deliver** only where the user named. Never write over an existing file.

## What it does and does not change

- Changed: pictures (cut to the visible part, resampled, stored as JPEG again; a picture is replaced only when the new one is smaller), and with `--round` the way numbers of line data are written (nothing moves).
- Not changed: text, fonts, lines, colours, page size, order, transparency.
- A picture turned or mirrored on its page is resampled but not cut.

## When it is still slow

File size and page-turn speed are two things. After the pictures are small, what is slow is vector data: a layout program may write every stroked line as a filled outline, so a drawing with planting or hatches is hundreds of thousands of tiny shapes. To see where they are, look at pages that hold plans. Options, to be named to the user and done only on their word:

- Reduce the drawing at its source (fewer hatch and planting layers at a small scale). The only way that keeps everything sharp.
- `--flatten 50000`: vector blocks of more than 50,000 path points with no text become 600 dpi pictures in place. Lines in them soften when zoomed far in. Measure the result in the viewer the user reads with before saying it is faster: in a test in a browser engine it was not.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Turn a whole page into one picture. Some text is written as outlines and blurs when zoomed; the user rejected that approach (2026-12-04).
- Lower quality under 80 to reach a size. Say what size the chosen use gives and let the user decide.
- Say a file "opens fast" without a measurement.
- Send a file to an online compression service: PDFs of a project stay local.
