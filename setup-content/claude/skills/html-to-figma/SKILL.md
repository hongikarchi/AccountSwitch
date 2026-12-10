---
name: html-to-figma
description: HTML to Figma. Puts built screens (an HTML page, or an app's screens at phone, pad and PC widths) on the Figma canvas so people can look at them and edit them there, with layers named by the same role scheme Figma to HTML reads, so the way back needs no guessing. Plain captures go in as layers; screens of a project with a design system are rebuilt from its components and variables. Use for HTML을 피그마로, 만든 화면 피그마에 올려줘, 반응형 화면 피그마에 놓기, 코드에서 피그마로, HTML to Figma.
---

# HTML to Figma

**Status: rules only.** The rules shared with Figma to HTML are in `../figma-to-html/references/rules.md`. The canvas writer (naming layers by the role scheme from the build's `figma-map.json`) is not included yet; until it is, use the Figma tools below and rename role layers by hand with `use_figma`.

## Which Figma tool

| Case | Tool |
|---|---|
| A built page or a capture to look at, no design system needed | `html_to_figma` (a self-contained HTML document, pictures inlined) |
| Screens that should use the project's components and variables | load `figma:figma-generate-design` and `figma:figma-use`, then build with `use_figma` |
| Reviewing derived phone and pad layouts | `html_to_figma` per width, placed beside the PC frame |

## Rules

- Frames are named `<page>@phone`, `<page>@pad`, `<page>@pc`; derived ones add ` (derived)` (rules section 6).
- Role layers are named `<role>:<name>` with the element's id (rules section 2), read from the build's `figma-map.json`. A layer with no entry in the map is left without a role.
- Pictures go in at their file names; alt text goes into the layer's annotation (rules section 3, F5 and F6).
- New frames go beside the existing ones; nothing a person made is moved or deleted.
- Which side leads and the change log belong to `link-figma-and-html`; this skill keeps no state.
