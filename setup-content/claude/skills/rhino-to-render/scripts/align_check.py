"""Does a generated picture still sit on the model's edges? (SKILL.md, step 6) Nothing leaves this PC.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 align_check.py <line.png> <picture.png>

The model's line drawing (black on white, from render_views_3dm.py --passes all) is laid over the picture's own edges at scales
0.90 to 1.10 and shifts up to 3 % of the width; the score is the share of line pixels that fall on an edge of the picture. A picture
passes when its best fit is within 2 % of scale and 1 % of the width of the place it was given: a generator that re-frames, zooms or
slides the building fails. A second pass is laid over the picture it started from instead (its strongest edges), since shade, mist
and trees hide the model's edges. It does not see a wrong material or an added tree; a person checks those."""
import json
import sys

import numpy as np
from PIL import Image, ImageFilter, ImageOps

W = 512


def align(line_path, picture_path, picture_before=False):
    """`line_path` is the model's line drawing, or with picture_before the picture a second pass started from: then its own
    strongest edges stand for the lines, since trees, shade and mist hide the model's edges and a relit picture must sit on
    the picture it came from."""
    line = Image.open(line_path).convert("L")
    h = round(W * line.height / line.width)
    if picture_before:
        before = ImageOps.equalize(line.resize((W, h), Image.LANCZOS)).filter(ImageFilter.GaussianBlur(1)).filter(ImageFilter.FIND_EDGES)
        before = np.asarray(before, np.float32)
        before[[0, -1], :] = 0
        before[:, [0, -1]] = 0
        lines = before >= np.percentile(before, 92)
    else:
        lines = np.asarray(line.filter(ImageFilter.MinFilter(5)).resize((W, h), Image.BOX)) < 200
    pic = ImageOps.equalize(Image.open(picture_path).convert("L").resize((W, h), Image.LANCZOS))
    edges = np.asarray(pic.filter(ImageFilter.GaussianBlur(1)).filter(ImageFilter.FIND_EDGES), np.float32)
    edges[[0, -1], :] = 0
    edges[:, [0, -1]] = 0
    strong = Image.fromarray((edges >= np.percentile(edges, 85)).astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(3))
    on = np.asarray(strong) > 0
    ys, xs = np.nonzero(lines)
    if len(xs) > 20000:
        pick = np.random.default_rng(0).choice(len(xs), 20000, replace=False)
        ys, xs = ys[pick], xs[pick]
    if len(xs) == 0:
        return {"pass": False, "reason": "no lines"}
    cx, cy = W / 2, h / 2

    def score(s, dx, dy):
        x = np.rint((xs - cx) * s + cx + dx).astype(int)
        y = np.rint((ys - cy) * s + cy + dy).astype(int)
        inside = (x >= 0) & (x < W) & (y >= 0) & (y < h)
        return float(on[y[inside], x[inside]].sum()) / len(xs)

    same = score(1.0, 0, 0)
    best = (same, 1.0, 0, 0)
    for s in np.arange(0.90, 1.1001, 0.01):
        for dx in range(-16, 17, 2):
            for dy in range(-16, 17, 2):
                v = score(s, dx, dy)
                if v > best[0] + 0.01 and v > same + 0.04:   # a move must be clearly better than staying in place: trees and texture make chance fits
                    best = (v, float(s), dx, dy)
    v, s, dx, dy = best
    ok = abs(s - 1) <= 0.02 and abs(dx) <= 0.01 * W and abs(dy) <= 0.01 * W
    return {"pass": bool(ok), "scale": round(s, 2), "dx": round(dx / W, 4), "dy": round(dy / W, 4), "score": round(v, 3), "score_in_place": round(same, 3)}


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] in ("--help", "-h"):
        print(__doc__)
        sys.exit(0 if sys.argv[1:2] in (["--help"], ["-h"]) else 2)
    print(json.dumps(align(sys.argv[1], sys.argv[2])))
