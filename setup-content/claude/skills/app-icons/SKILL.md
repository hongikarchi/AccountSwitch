---
name: app-icons
description: Makes a program's icon set from one logo SVG. Use when it needs icons. Triggers - 앱 아이콘, 아이콘 만들어줘, ico 파일, icns, 트레이 아이콘, 메뉴 막대 아이콘. One command writes the Windows .ico, the macOS .icns, tray and menu bar icons for light and dark bars, and PNGs per size; run it again when the logo changed.
---

# App Icons

One logo SVG in, every icon file a desktop program needs out. The files are written into a folder of the project; the project copies them where its build reads them.

## The command

```sh
node ~/.claude/skills/app-icons/scripts/app-icons.mjs <logo.svg> --out <folder> [--tray <mono.svg>] [--mac-padding <0-200>]
```

With Codex CLI the script is at `~/.agents/skills/app-icons/scripts/app-icons.mjs`. `--help` lists the files.

| Input | What it is |
|---|---|
| `<logo.svg>` | the logo, any size and shape: the longer side fills the icon and the shorter is centered on a clear square |
| `--out` | the folder to write into; files of the same name are replaced. Never the skill's own folder |
| `--tray` | a separate SVG for the tray and menu bar icons. Only its shape counts (where it is drawn), not its colors |
| `--mac-padding` | the clear margin of the macOS icon in px of 1024. Default 100, Apple's grid (the shape takes 824 px, like other apps in the Dock); `0` when the SVG already has its margin. At each size it is rounded to whole pixels |

## What it writes

| File | Sizes (px) | Used for |
|---|---|---|
| `windows/app.ico` | 16, 20, 24, 32, 40, 48, 64, 256 | the program, its installer and shortcuts |
| `windows/tray-light.ico`, `tray-dark.ico` | 16, 20, 24, 32 | the notification area: black for a light taskbar, white for a dark one |
| `mac/app.icns` | 16 to 1024 (10 entries) | the app bundle's icon |
| `mac/app-1024.png` | 1024 | the same, for a build that takes a PNG |
| `mac/menubarTemplate.png`, `@2x` | 18, 36 | the menu bar: black with transparency, so macOS tints it for light and dark menu bars. The name ends in `Template`, which Electron reads; Swift sets `isTemplate` |
| `png/icon-<size>.png` | 16 to 1024 | the logo as it is, for the web and documents |
| `png/tray-light-<size>.png`, `tray-dark-` | 16, 20, 24, 32 | the tray icons as PNG |

## Tray icons: which shape

The tray and menu bar icons are one color: the shape of the drawing, filled black or white. Without `--tray` that is the shape of the whole logo. A logo whose inner detail is drawn in another color on a filled tile (a white mark on a colored square) then turns into a plain square: give `--tray` an SVG of the mark alone, its holes left transparent. Look at `png/tray-light-32.png` before using the set.

## Why resvg, fetched once

A skill ships only text files, so the drawing program cannot be bundled. The script uses `@resvg/resvg-js` (version pinned in the script, `RESVG_VERSION`): an SVG renderer with prebuilt programs for Windows and macOS, no compiler and no other install. On the first run the script fetches it with npm (which comes with Node) into a cache, `%LOCALAPPDATA%\app-icons` on Windows and `~/Library/Caches/app-icons` on macOS (`APP_ICONS_CACHE` sets another place); after that it runs offline. PNG, ICO and ICNS are written by the script itself.

## Limits

- Node 22.2 or newer (the setup wizard installs it).
- The first run needs the internet once. When the fetch fails the script says so and writes nothing.
- Text in the SVG is drawn with the PC's own fonts, so it can differ between PCs. Convert text to outlines first.
- Small sizes are drawn from the same SVG, not redrawn by hand: thin lines blur at 16 px. A logo that must stay crisp at 16 px needs its own simple drawing, given as `--tray` for the tray, or a separate run for the app icon.
- Checked on macOS (2026-12-14): macOS reads the `.icns` back with `iconutil`, and opens the `.ico`. Checked on Windows (2026-12-24): every size in the `.ico` files opens (16 to 256), also as a shortcut's icon. `System.Drawing.Icon` in .NET Framework returns a smaller size when asked for 256, for any `.ico`, so use `png/icon-256.png` there.
