# street.json: what stands on the street

A list in the project's work folder, given to `fronts.py build` as `--street W/street.json`, with the fronts or alone. Lengths are metres, colours `#RRGGBB`. `source` and `guessed` work as in `readings.md`; here the place counts too: name `stands` in `guessed` when nobody could tell where exactly. Defaults stand at the top of `scripts/street.py`, and every one that fills a gap is marked guessed.

```json
[
  {"kind": "tree", "stands": {"building": "corner", "edge": "1.1", "x_m": 1.5, "out_m": 3.2}, "to": [24.0, 9.5], "n": 5, "source": "p1", "height_m": 6, "guessed": ["to"]},
  {"kind": "box", "what": "switch cabinet", "stands": [12.5, -3.0], "faces_deg": 180, "width_m": 1.1, "colour": "#7b8f7a", "source": "p2"},
  {"kind": "rail", "stands": [3, -8], "to": [19, -8], "source": "p2"}
]
```

- `stands`: a point of the model `[x, y]`, or a place before a wall of a building in the same build: `x_m` along it from its left end, `out_m` out from it.
- `to` and `n`: a row, evenly from `stands` to `to`, both ends included.
- `faces_deg`: the bearing its front looks to, clockwise from north. Before a wall it looks the way the wall does.
- It stands on the terrain. `ground_z` sets the height by hand; without a terrain it is needed, or the bottom of the nearest building in the build is taken.

| `kind` | Keys of its own | Note |
|---|---|---|
| `tree` | `height_m`, `crown_m` (its width), `crown_from_m` (the height its leaves begin at), `trunk_m`, `shape` `round`, `column` or `cone`, `trunk_colour` | `colour` is the leaves' |
| `shrub` | `height_m`, `width_m` | |
| `planter` | `width_m`, `depth_m`, `height_m`, `plant_m` (how far the plants stand over it, 0 for none), `plant_colour` | |
| `lamp` | `height_m`, `arm_m`, `arms` 0, 1 or 2, `post_m`, `head_m` | the arm reaches to its front; with 0 the light sits on top |
| `pole` | `height_m`, `post_m`, `plate_m` `[width, height]`, `plate_colour` | a traffic sign, a post with a board; without `plate_m` a bare pole |
| `bollard` | `height_m`, `post_m` | |
| `bench` | `width_m`, `depth_m`, `height_m`, `back` | |
| `box` | `width_m`, `depth_m`, `height_m`, `lip_m` | cabinets, bins, kiosks, letter boxes: say which in `what` |
| `shelter` | `width_m`, `depth_m`, `height_m`, `glass_colour` | a bus stop: four posts, a roof, glass at the back |
| `rail` | `height_m`, `post_every_m`, `bars` | runs from `stands` to `to`, over uneven ground too |

## Finding the place in a photograph

- **From a wall.** Count from a corner or a shop door whose place the model knows. Usually enough.
- **From four points on the ground.** `measure.py <photo id> --photos W/photos.json --corners "x,y x,y x,y x,y" --ground "X,Y X,Y X,Y X,Y" --point "x,y"`: four pixels where the ground meets something the model has (corners of buildings), and the same four in the model. Prints where the foot of a thing stands. It holds on even ground, among and near the four points, not far behind them.
- **From above.** A round green spot in an aerial picture may be a tree or a low shrub. Look at it from the street before writing `tree`.
- Things get moved. Where photographs of two dates differ, take the newer one, and leave out what only the older one shows.
