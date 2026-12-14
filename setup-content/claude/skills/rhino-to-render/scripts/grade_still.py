"""The last step of a still: one grade for a whole set of pictures (SKILL.md, step 8). Nothing leaves this PC.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy python -X utf8 grade_still.py <project> <in picture> <out.jpg|.png> [--set <name>] [<key>=<value> ...]

<project> is the project's render folder (the one with render.yaml).
Tone, an S-curve, local contrast, mid-tone saturation and lens falloff, with the filter sizes scaled to the picture so an
enlarged still is treated as the small one was. Settings: the script's defaults, then render_grade.yaml beside render.yaml
(`default:` and named sets, so every picture of a set gets the same hand), then key=value on the command. No grain. It is
applied once, after enlarging: a generator re-reads colour, so nothing graded earlier survives it."""
import argparse
import pathlib
import sys

import numpy as np
import yaml
from PIL import Image, ImageCms
from scipy import ndimage as ndi

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
from r2r_project import load_project
from wall_sidecar import pass_on

LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)
DEFAULTS = {
    "keep_black": 0.35,   # share of the picture's own black level that stays; 0 sets the darkest 1 % to true black
    "min_white": 0.0,     # the white point stays at least here, so a dark picture's small highlights do not blow out
    "curve": 0.28,        # share of the S-curve: deeper shadows, brighter lights
    "fine": 0.25,         # local contrast at about a pixel of a 1920 px picture
    "broad": 0.10,        # local contrast at about 18 pixels of a 1920 px picture
    "saturation": 0.06,   # added to the mid tones
    "warm": 0.0,          # + warms the lights and cools the shadows a little, - the reverse
    "vignette": 0.10,     # lens falloff toward the corners
}


def grade(a, s):
    k = a.shape[1] / 1920.0
    y = a @ LUM
    lo, hi = np.percentile(y[::4, ::4], [1, 99.5])
    lo *= 1 - s["keep_black"]
    hi = max(hi, s["min_white"])
    t = np.clip((y - lo) / (hi - lo + 1e-4), 0, 1) * 0.94 + 0.01
    curved = t * (1 - s["curve"]) + (t * t * (3 - 2 * t)) * s["curve"]
    fine = curved - ndi.gaussian_filter(curved, 1.2 * k)
    broad = curved - ndi.gaussian_filter(curved, 18 * k)
    out_y = np.clip(curved + fine * s["fine"] + broad * s["broad"], 0, 1)
    rgb = np.clip(a * (out_y / (y + 1e-4))[..., None], 0, 1)
    tone = (rgb @ LUM)[..., None]
    rgb = np.clip(tone + (rgb - tone) * (1.0 + s["saturation"] * (1 - np.abs(tone * 2 - 1))), 0, 1)
    if s["warm"]:
        split = (tone - 0.5) * 2 * s["warm"] * 0.06   # lights toward warm, shadows toward cool
        rgb = np.clip(rgb + split * np.array([1.0, 0.25, -1.0], np.float32), 0, 1)
    h, w = y.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    r2 = ((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2
    rgb *= (1 - s["vignette"] * np.clip(r2 / 2, 0, 1) ** 1.5)[..., None]
    return np.clip(rgb, 0, 1)


def settings(file, name="default", pairs=()):
    """The script's defaults, then the file's `default`, then its set `name`, then key=value pairs."""
    s = dict(DEFAULTS)
    if file.exists():
        doc = yaml.safe_load(file.read_text(encoding="utf-8")) or {}
        s.update(doc.get("default") or {})
        if name != "default":
            if name not in doc:
                sys.exit(f"{file.name} has no set {name}")
            s.update(doc[name] or {})
    elif name != "default":
        sys.exit(f"no {file}: the set {name} is not defined")
    for pair in pairs:
        key, _, value = pair.partition("=")
        if key not in DEFAULTS:
            sys.exit(f"unknown setting {key}; settings: {', '.join(DEFAULTS)}")
        s[key] = float(value)
    unknown = [k for k in s if k not in DEFAULTS]
    if unknown:
        sys.exit(f"{file.name}: unknown setting {', '.join(unknown)}; settings: {', '.join(DEFAULTS)}")
    return s


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("project", help="the project's render folder (with render.yaml)")
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--set", default="default", help="a named set of settings in render_grade.yaml")
    ap.add_argument("--max-mb", type=float, default=9.5, help="a JPEG's size limit; quality steps down from 92 to meet it")
    ap.add_argument("keys", nargs="*", help="key=value over the settings")
    args = ap.parse_args()
    s = settings(load_project(args.project).grade, args.set, args.keys)
    a = np.asarray(Image.open(args.src).convert("RGB"), np.float32) / 255
    b = Image.fromarray((grade(a, s) * 255 + 0.5).astype(np.uint8))
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    keep = pass_on(args.src, "PNG" if out.suffix.lower() == ".png" else "JPEG")   # read first: out may be src
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    if out.suffix.lower() == ".png":
        b.save(out, "PNG", icc_profile=icc, dpi=(300, 300), **keep)
    else:
        for q in (92, 90, 88, 85, 82):   # under the size a page's link takes whole
            b.save(out, "JPEG", quality=q, subsampling=0 if q >= 90 else 2, icc_profile=icc, dpi=(300, 300), **keep)
            if out.stat().st_size <= args.max_mb * 1024 * 1024:
                break
    print(f"{out.name}: {b.width}x{b.height}, set {args.set}, {out.stat().st_size / 1e6:.1f} MB", flush=True)


if __name__ == "__main__":
    main()
