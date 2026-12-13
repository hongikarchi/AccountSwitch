---
name: media-to-web
description: Media to Web. Prepare the pictures and videos of a page that is published on the web so that it loads fast - every picture as WebP in a small version for grids and cards and a large one for the opened view, every video as a poster still, a short silent preview clip and a full version that starts while loading; nothing enlarged, drawings kept lossless, unchanged files skipped, sizes checked against a budget. Says how the HTML should load them (small first, large only when opened). Use when building or updating an HTML page, deck or gallery that goes online, or when a published page is slow or heavy. Triggers - 웹 최적화, 이미지 webp로, 썸네일 만들어줘, 영상 용량 줄여서 올리기, 페이지가 무거워, 웹에 게시, media to web.
---

# Media to Web

A page published on the web is paid for in bytes by everyone who opens it. This skill makes the media in two weights, one for where a thing is shown small and one for where it is opened, and says how the page should ask for them. `<skill>` is this skill's folder.

## What it makes

| Source | Files | Used for |
|---|---|---|
| a picture | `<name>.thumb.webp` (long edge 480 px) | grids, lists, cards, anything shown small |
| | `<name>.full.webp` (long edge 2400 px) | the opened view, a full-width picture |
| a video | `<name>.poster.webp` | the still shown before anything plays |
| | `<name>.preview.mp4` (6 s, 480 px high, silent) | a thumbnail that moves |
| | `<name>.full.mp4` (1080 px high at most) | the opened video |

Nothing is enlarged: a small source gives small files. Transparency is kept. A picture with few colours (a drawing, a diagram) is stored lossless so its lines stay clean. SVG stays SVG; copy it as it is.

## Steps

1. **Run** on the folder of originals, writing into the page's media folder:
   `uv run --no-project --with pillow --with imageio-ffmpeg --with pyyaml python -X utf8 "<skill>/scripts/media_to_web.py" <originals> --out <page>/media`
   It prints, per source, the size before and of each file made, the total, and what is over budget. `manifest.json` in the output folder holds every file's width, height and bytes: the page's build reads it for `width`, `height` and file names. A source that did not change is skipped on the next run.
2. **Change the numbers** only when the page needs it (a picture wall of large tiles, a 4K screen), in a YAML file passed with `--config`; the keys are in the script's docstring.
3. **Look at the list of files over budget.** A photograph over 700 KB at 2400 px is usually noise or grain: lower `full_quality` a little or the long edge. A full video is judged by its bit rate.
4. **Wire the page** as below, then load it once with the browser's network panel open (or `curl -w '%{size_download}'` on each file) and say the weight of the first view in megabytes, measured.

## How the page asks for them

- A small place gets the small file: `<img src="x.thumb.webp" width height loading="lazy" decoding="async" alt="...">`. Always give `width` and `height` (from the manifest) so the page does not jump while loading.
- The large file is asked for only when the picture is opened (a click, a lightbox, a slide coming into view). For a full-width picture in the flow: `srcset="x.thumb.webp 480w, x.full.webp 2400w" sizes="100vw"`.
- The first picture on screen is not lazy: `loading="eager" fetchpriority="high"`.
- A video in a grid: `<video poster="x.poster.webp" preload="none" muted playsinline loop>` with the preview clip as its source, started on hover or when it scrolls into view and stopped when it leaves. The full video is a different element or source, set when the user opens it; never `autoplay` a full video with sound.
- Do not put the originals into the published folder, and do not link them.

## A deck sent as one file

A deck or a document page packed into one HTML file carries its pictures inside it, so the file weighs what they weigh.

- Both weights go in: the small one where a picture is shown up to its width (480 px), the large one in larger boxes and the opened view.
- The large one decides the weight. Measured on 12 screens with 42 photographs, the packed file was 16.4 MB with a long edge of 2400 px, 12.2 MB with 1600 px, and 8.2 MB with 1200 px. Take 1600 (`image: {full: 1600}`) unless the deck is shown on a 4K screen.
- Set `budget_kb.total` to the most the pictures may weigh together; the run lists the sum when it is over. The packing itself is the design system's tool, not this skill's.

## Rules

- WebP is the format for pictures on the page. Keep the original beside the project, not on the page.
- One picture, two weights. Do not add a third size unless a measurement shows the need.
- Quality is set once for the page, not picture by picture; a picture that needs more is the exception and is named in the config.
- A video that is only atmosphere (a loop behind a title) is the preview clip, not the full one.

## Project values

A project that uses this skill lists it in its `SKILLS.md` (at the project's root, or where its CLAUDE.md says): the values this skill needs in that project and the path of its config file. Read that file first. When a value is missing, ask once and write it there, so the next session does not ask again. These values belong to the project and travel with its repository; memory is not the place for them. Paths that must stay off a shared repository (a file server's address) go into a local file that `SKILLS.md` names, not into `SKILLS.md` itself.

## Never

- Send media to an online converter: files of a project stay local.
- Enlarge a picture to reach a size.
- Publish without having measured the first view's weight.
- Write into the skill folder or over the originals.
