# What to ask of the CAD team

The tool reads one merged DWG and nothing else. Ask the team for this form once, at the start, and keep it for every
later file.

## The file

- One DWG, model space only, at real size in millimetres. The same file name pattern every time; a new name does not
  say what changed, so the file is compared, not trusted by its name.
- One rectangle per drawing (a level plan, the site plan, a section) on layer `PLOT_BOX` (or the layer the table names).
- The drawing's name as a text just above each rectangle's upper-left corner, on layer `PLOT_NAME`: `plan_EL+240`,
  `site`, `section`. The first word is the name. One name, one rectangle.
- Once set, a rectangle and the building inside it are never moved. Every anchor of the table counts from the
  rectangle's lower-left corner, so a moved building or rectangle moves every page drawn from it.
- Level frames stand at the same place relative to each other (for example a fixed step along x), so one anchor
  holds in every level frame.
- One terrain (contours, roads) at one place, the same in every level frame. Never two terrain blocks from two sources.
- Blocks named so that the page's own building can be found by a name prefix (`TOWER_EL+240`, `HALL_EL+240`).
- Dashed lines (roof lines, hidden lines) on a dashed linetype; solid fills only where a fill is meant.

## Left out of the CAD

Room names, north arrows, scale bars, labels, leaders and number marks are added in Figma, so they are left out or
kept on layers of their own that the table switches off. Texts and dimensions are never plotted anyway.

## The plot style

The firm's ctb, and the scale it was made for. When the team plots a kind of drawing with another ctb, ask for that
file too. ctb files stay with the project, never in the skill.

## From our side

Only reference lines (site boundary, lot lines) go back to the team. The level of detail of the drawing is the
team's decision.
