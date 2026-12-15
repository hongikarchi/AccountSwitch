# Photo to Rhino: notes

Past runs and the reasons for the language. The instructions are in `SKILL.md`; nothing here is needed to do the work.

## What was run

| Run, on Rhino 8 without a window, 2026-12-14 | Result |
|---|---|
| The made-up street: five buildings, a slope, a street turned against the axes, in millimetres | every check passed, 8 s |
| A made-up `site-to-rhino` model in metres, one building on a hill | every check passed; the source file unchanged |
| A round tower, two stacked boxes with a hipped roof, a courtyard block given as a mesh | every check passed |
| `rhino-to-render`, review size, of the street | colours, glass and depth arrived |
| A drawn photograph through `measure.py` | points within 2 cm, the colour exact |
| A drawn photograph laid on the street's corner building, then `rhino-to-render` final (2026-12-14) | the picture on its wall only, signs and windows in depth, the passer-by gone from the file; the picture for a generator without it |
| Ten kinds of things along the made-up street, 24 in all, with the fronts and alone, then `rhino-to-render` (2026-12-14) | every check passed; each on the sloping ground, leaves and colours arrived |
| A real street with real photographs | **no** |

## Languages

`code-manager`'s `references/languages.md` asks for the record when a part is Python.

| Part | Language | Why |
|---|---|---|
| `fronts.py` with `shapes.py` and `readings.py` | Python 3 | Host: a script run inside Rhino 8, with no plugin to install. Rhino cuts the masses and makes and checks the solids; the arithmetic beside it belongs to that script and is kept apart only so that it can be tested without Rhino (user, 2026-12-14) |
| `measure.py`, `make_example.py`, the tests | Python 3 | Tools of the same part: they use its reading of the files and its arithmetic. Pillow warps and samples the picture |
