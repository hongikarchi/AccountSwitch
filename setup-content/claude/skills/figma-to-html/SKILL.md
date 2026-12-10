---
name: figma-to-html
description: Figma to HTML. Turns Figma frames into front-end code, plain HTML+CSS or TypeScript components, without guessing. Before converting it checks the Figma side (role layers named by a fixed scheme, click areas the size of their layer, picture names and alt text, text kept as text, tokens from Figma variables, auto layout on screens) and lists what to fix with a cropped picture of each. Fixed-size documents (decks, posters, pages with drawings) are placed element by element on a scaled stage; web and app screens take Figma's own export and are rewritten into the project's tokens and components. The designer draws the PC screen; phone and pad layouts are derived and shown at 390, 820 and 1440 px for review. After building it checks for large or nested click areas, pictures without names or descriptions, duplicate ids, page weight, overflow, clipped text and small touch targets. Use for 피그마를 HTML로, 피그마 코드로, 디자인 구현, 웹페이지로 만들어줘, 반응형, 피그마 변환 전 점검, Figma to HTML.
---

# Figma to HTML

**Status: rules only.** The rules are in `references/rules.md`. The preflight read, the converter and the post-build check are not included yet; until they are, follow the rules by hand with the tools named below, and say in the result which checks were done by hand.

`<skill>` is this skill's folder. Results go into the project's output folder, never into the skill folder.

## What the project provides

A config whose path is listed in the project's `SKILLS.md`: the Figma file and pages, `kind: document | screen` per page, the output folder and shape (HTML+CSS or TypeScript), the token prefix, accepted exceptions with reasons, and any changed defaults. What each key means: `references/rules.md` section 9. When a value is missing, ask once and write it there.

## Steps

1. **Path.** Read `kind` per page from the config, or propose one as in rules section 4 and ask.
2. **Preflight.** Load `figma:figma-use`, read each page with `use_figma` (rules section 5), apply rules F1–F11 (section 3), and write the review page with a cropped picture per finding. Stop on errors; the person fixes them in Figma or the user accepts a named exception.
3. **Convert.**
   - Document path: Figma's code export placed on a fixed stage (rules section 4).
   - Screen path: load `figma:figma-design-to-code`, then `get_design_context`, `get_variable_defs` and the Code Connect map; rewrite into the project's tokens and components.
   - Media: export originals, then run the `media-to-web` skill and read its `manifest.json`.
4. **Responsive.** Derive pad and phone by the patterns of rules section 6; capture 390, 820 and 1440 side by side for review. Put the captures on the canvas only when asked (the `html-to-figma` skill).
5. **Post-build checks.** P1–P12 of rules section 7 at the three widths; review page with boxed screenshots. Errors block publishing.

## With the other skills

| Skill | When |
|---|---|
| `link-figma-and-html` | the document lives in both media; it decides which side leads and calls this skill at its catch-up |
| `html-to-figma` | the derived layouts or a built screen go onto the canvas |
| `media-to-web` | every picture and video of the output |
| `ui-review` | a design review of the built screens; its MOB items match rules section 7 |

## Never

- Guess a layer's role, a link's target or a picture's description. Report it instead.
- Add a click area apart from its layer (an overlay). A small target on a phone grows by its own padding (rules section 6).
- Convert a frame that has a preflight error, unless the exception is in the config.
- Write into the skill folder.
