# The files the agent writes

Lengths are metres, colours `#RRGGBB`. An unknown key stops the run, so a typing mistake is never passed over. Complete files to look at: `scripts/make_example.py` writes a whole street of them. The defaults stand in one place, the tables at the top of `scripts/readings.py`.

## photos.json

A list, one row a photograph:

```json
[
  {"id": "p1", "file": "photos/front.jpg", "date": "2031-04-02", "rights": "own", "shows": "long front, gabled shop", "hidden": "ground floor behind a van"},
  {"id": "v1", "service": "naver", "seen_by": "agent", "date": "2031-02", "shows": "the back street"}
]
```

With pictures on walls the list is kept as `{"asked": {"whose": "the office's own, taken by us", "date": "2031-04-05"}, "photos": [ ... ]}`: the user's answer to whose photographs these are and whether they may be used, asked once in a project. It speaks for the whole list; what is true of one photograph only stands in its `rights`.

- `file` is counted from the folder of `photos.json`. `rights`: `own`, `permission`, `look only` or `unknown`.
- A view in a map service has `service` (`naver`, `vworld`, `kakao`, `google`) and never a `file`. `kakao` and `google` are taken only with `"seen_by": "person"`.

## Where a value comes from

- `source` is the id of a row, or `"guess"`. A front takes the building's, an element the front's, unless it names its own. With `"guess"` every value beside it is a guess.
- `guessed` lists the keys beside it that the photograph does not show, such as `["out_m"]` for a sign seen only from the front.
- Every key left out gets the script's default and is marked guessed. Do not write a default down to make it look read.

## A building

```json
{
  "building": "corner shop", "at": [12.4, 8.1], "source": "p1", "colour": "#b9552f",
  "fronts": [], "roofs": [], "on_roof": []
}
```

`at` is the point `masses.json` gives; every mass over that point belongs to the building. `colour` is for the walls nobody read. `note` is free text.

## A front

```json
{"edge": "1.2", "width_m": 10.8, "floors_m": [0, 4.25, 7.45], "colour": "#b9552f", "elements": []}
```

- `edge`: the wall's number in `masses.svg`. The first figure is the block (a podium is 1, the tower on it 2).
- **x** counts from the wall's left end as you face it from the street. `width_m` is the wall's width in the measure you read x in; x is then stretched to the model's wall. More than 8 % apart is reported: check that it is the right wall.
- **z** counts from the street before the middle of this wall: the terrain there, or the bottom of the mass. For a block higher up it is the same street level, not the block's own foot. `ground_z` sets the street's height in the model by hand.
- `floors_m`: the level of each floor, the ground floor first at 0. Or `{"first": 4.25, "others": 3.2, "count": 15}`: the first storey's height, the others', and how many floors.

### A photograph on the wall

```json
"picture": {"photo": "p1", "corners": [[152, 868], [1105, 790], [1060, 118], [212, 60]], "on": [0, 0, 10.8, 18.4],
            "cover": [[9.9, 0, 10.8, 2.0]], "private": "covered"}
```

- `photo`: a row with a `file` and the rights `own` or `permission`.
- `corners`: four pixels of the photograph, lower left, lower right, upper right, upper left, of an upright rectangle on the wall. `on`: where that rectangle lies, `[x from, z from, x to, z to]`, in the front's own x and z. The same four corners `measure.py` takes.
- `private`: left out at first. The build then writes a sheet to look at. Afterwards `"none"` when there is no face, car number or telephone number, or `"covered"` when `cover` holds a patch for each. `cover` also takes whatever else does not belong to the wall: a tree, a van, a cable.
- The picture goes on the plain wall and its finishes. Openings, and what stands out with a strip beside it, are left out by themselves, so write the elements first. Where nothing of the photograph fits, the colour shows.

## Elements

All take `x_m` `[from, to]`, `z_m` `[from, to]`, `colour`, `what` (a name), and:

- `floors`: `"2-5"`, `"2-"` (to the top), `3` or `[2, 4]`. `z_m` then counts from each of those floors.
- `repeat`: `{"n": 4, "pitch_m": 2.4}`, copies to the right.

| `kind` | Keys of its own | Note |
|---|---|---|
| `opening` | `fill` `glass` or `solid`, `cols`, `rows`, `frame_m`, `recess_m`, `glass_colour` | `colour` is the frame's, or the leaf's when solid. x from 0 or to the full width makes a glazed corner; otherwise keep some wall at the corner |
| `finish` | | A flat area of another colour. Openings are cut out; a later one covers an earlier one |
| `band` | `out_m`, `turns_corner` | A cornice, a fascia, a pier. Without `x_m` the whole wall. `turns_corner` mitres its ends: give both walls the same band |
| `sign` | `out_m`, `gap_m` | A box on brackets. `out_m` counts from the wall. A blade sign is narrow in x and has a large `out_m` |
| `canopy` | `out_m`, `drop_m`, `thick_m`, `posts` | `z_m` is one number: its top at the wall. `drop_m`: how much lower the outer edge is |
| `balcony` | `out_m`, `rail_m`, `rail` `solid` or `glass` | `z_m` is one number: its floor |

Two bands or signs, one over the other, need different `out_m`: two faces in one plane flicker in a render.

## Roofs

```json
{"block": 1, "form": "flat", "height_m": 18.4, "parapet_m": 0.9, "colour": "#8d8f8e"}
{"block": 1, "form": "pitched", "eaves": ["1.2", "1.4"], "pitch_deg": 34, "overhang_m": 0.4, "colour": "#5a6470"}
```

- `height_m`: the top of the wall as seen from the street, parapet included. Without it the mass's top is the roof deck, and the parapet stands on it. A block that carries another keeps the model's height.
- `eaves`: the walls the roof rises from. One makes a shed, two opposite ones a gable, `"all"` a hip. With `pitched`, `height_m` is the eaves.
- `block` may be left out when there is only one. A block left out gets a flat roof, as a guess.
- A mass with a sloped top of its own keeps that top: `masses.json` says so, and it takes no roof here.

## On the roof

```json
{"what": "water tank", "edge": "1.2", "x_m": [6.5, 8.7], "back_m": [5.0, 7.2], "h_m": 2.1, "round": true, "colour": "#e6b800"}
```

`x_m` along the named wall, `back_m` behind it. Only on a flat roof.
