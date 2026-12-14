# The files the agent writes

Lengths of an object are millimetres (`_mm`), places in a room metres (`_m`), colours `#RRGGBB`. An unknown key stops the run. `scripts/make_example.py` writes a complete set to look at.

## sources.json

```json
[
  {"id": "sheet", "kind": "drawing", "file": "cooler.pdf", "what": "outer sizes, door"},
  {"id": "front", "kind": "photo", "file": "cooler.jpg", "what": "front and right side"},
  {"id": "size", "kind": "told", "said": "the shelf is 1130 wide, 345 deep and 2060 high"}
]
```

## An object

```json
{"object": "shelf", "size_mm": [1130, 345, 2060], "size_source": "size", "source": "front", "parts": []}
```

- **The frame**: you face its front. x to the right, y from the front (0) to the back, z up from the floor. The corner of the outer box is 0, 0, 0.
- `size_mm`: width, depth, height of everything together. The parts must reach all six sides and pass none. `size_source` is a row of the sources, never a guess.
- `source`: for the parts that name none of their own.

## A part

```json
{"part": "board", "shape": "box", "from_mm": [27, 6, 85], "to_mm": [1103, 333, 112], "material": "wood", "colour": "#b58a5c",
 "round_mm": 2.5, "round_edges": "front", "repeat": {"n": 6, "step_mm": [0, 0, 384]}, "guessed": ["round_mm"]}
```

| `shape` | Keys | What |
|---|---|---|
| `box` | `from_mm`, `to_mm` | two opposite corners |
| `cylinder` | `centre_mm`, `dia_mm`, `span_mm`, `axis` (`z` when left out) | a round bar along an axis |
| `plate` | `axis`, `outline_mm`, `span_mm`, `holes_mm`, `corner_mm` | an outline drawn across the axis and carried along it: a door frame with its opening, a sloped panel, a bracket. `corner_mm` rounds the outline's corners |
| `turned` | `centre_mm` [x, y], `profile_mm` [[radius, z], ...] from the foot to the top, `corner_mm` | a seat, a pot, a lamp shade; always upright |
| `tube` | `path_mm` [[x, y, z], ...], `dia_mm`, `bend_mm` | a leg, a rail; `bend_mm` is the radius of its bends |

The two numbers of `centre_mm` and of an outline's point are, in this order: y, z when the axis is x; x, z when it is y; x, y when it is z. `span_mm` is from and to along the axis.

For every shape:

- `material`: `painted`, `metal`, `plastic`, `wood`, `glass`, `fabric`, `stone`, `screen`, `light`. Left out it is `painted`, as a guess, and so is a colour.
- `round_mm` with `round_edges`: `all`, `upright`, `top` or `front`. Only where it shows: it makes the model heavier. The outer size stays.
- `repeat`: copies at a step. `mirror`: `x` to the other side, `y` to the back, `xy` both, so one leg becomes four.
- `source` and `guessed`: as for the object; `guessed` names the keys beside it that no source shows. With the source `"guess"` the whole part is one, and then it is a plain `box` or `cylinder`.

Two parts of different look must not end in the same plane where they lie over each other: let one stand out by a millimetre. The build names such pairs, and parts that touch nothing.

## places.json

```json
[{"object": "shelf", "at_m": [5.4, 2.8, 0.15], "to_m": [14.9, 6.6, 0.15], "n": 10, "faces_deg": 338, "source": "size", "guessed": ["to_m"]}]
```

- `at_m`: where the middle of its footprint stands, and the floor's height, in the model's own frame.
- `to_m` and `n`: an even row, both ends included.
- `faces_deg`: the way its front looks, clockwise from the model's +y.
