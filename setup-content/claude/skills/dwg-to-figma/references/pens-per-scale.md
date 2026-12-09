# Pens per scale

## The ctb set

A firm's ctb gives weights in paper millimetres for one sheet scale. `scripts/ctb_scale.py` derives one ctb per
plot scale by changing only the weights:

- rule A: weight x base / scale (the sheet enlarged or reduced). Suits a large site plan.
- rule B: weight x sqrt(base / scale) (gentler). Suits building plans.

Both stay between a floor (0.02 mm) and a cap (0.50 mm); a weight the firm itself set below the floor is kept. At
the base scale both give the original file back exactly. They are real ctb files, so the team can plot with the same
ones. The set lives with the project; the table's `ctb` key names where.

## Styles instead of the ctb

A row with `style:` takes opaque greys and pens by layer instead of the ctb's colours. Style pens are written for one
reference scale (`style_pen.ref_scale`). At a smaller scale they thin by ref / scale, never under `floor_mm`. The SVG
keeps strokes down to that floor (otherwise 0.1 mm).

## What a pen becomes in Figma

The SVG is written in pt at the box's size. Figma imports an SVG at 4/3 of its pt size and the placing script resizes
it back without scaling strokes, so a Figma stroke is the pen in pt x 4/3:

| Pen mm | pt | Figma stroke |
|---|---|---|
| 0.0661 | 0.187 | 0.25 |
| 0.08 | 0.227 | 0.30 |
| 0.10 | 0.283 | 0.38 |
| 0.133 | 0.378 | 0.50 |
| 0.233 | 0.661 | 0.88 |

## A working set (dark building plans)

| Role | Grey | Pen at the reference scale |
|---|---|---|
| Outer wall | `#ffffff` | 0.35 |
| Partitions | `#ffffff` | 0.20 |
| Windows, glazing | `#a8a8a8` | 0.15 |
| Doors, stairs, fittings | `#8c8c8c` | 0.12 |
| Parking bays | `#707070` | 0.10 |
| Other: roads, other buildings | `#5a5a5a` | 0.10 |
| Other: landscape, trees | `#4a4a4a` | 0.08 |
| Other: hatches, planting | `#3a3a3a` | 0.08 |
| Dashed lines (in Figma) | dash [2, 1.5] | stroke 0.25 |

With a reference of 1:800 and a floor of 0.0661 mm, a 1:1200 plan gives Figma strokes 0.88 / 0.50 / 0.38 / 0.30 / 0.25.

## Faint lines on dark pages

Dark greys print muddy over a picture. After placing, `figmajs faint <frame ids>` turns the faint greys of the plot
into white with opacity, by the table's `faint_white` map:

| Plotted grey | White opacity | Heaviest stroke |
|---|---|---|
| `#5a5a5a` (other buildings, contours) | 40 % | 0.25 |
| `#4a4a4a` (landscape, the rest) | 30 % | 0.2 |
| `#3a3a3a` (planting, hatches) | 21 % | 0.2 |

The page's own building and any grey not in the map stay as they are.
