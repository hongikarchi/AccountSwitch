"""Derive one ctb per plot scale from a firm's ctb made for one scale: only the line weights change.

A ctb is a zlib-packed text file. Each of the 255 pens names its weight by an index into a lineweight table
(`custom_lineweight_table`, 27 entries in AutoCAD), not by a value. This script keeps every pen's index and rewrites
the table's values: weight -> rule(weight). Colour mapping, screening, linetypes, ends, joins, fills and every other
line of the file stay byte for byte. After the cap and floor two entries can hold the same value, which a ctb allows.

Rules (factor from the scale the source ctb was made for, --base-scale):
  A  proportional  w * base / scale         (the sheet enlarged or reduced)
  B  square root   w * sqrt(base / scale)   (gentler)
Both are rounded to 0.001 mm and kept between --floor and --cap mm; a weight the firm itself set below the floor is
not raised, only never scaled below its own value. At the base scale both rules give back the original text exactly.

    uv run --no-project --with ezdxf python -X utf8 ctb_scale.py --src <firm.ctb> --base-scale 1200 \
        --out <project ctb dir> [--rule A B] [--scales 800 1200 2000] [--name "{stem}-{scale}.ctb"] [--floor 0.02] [--cap 0.5]

Writes <out>/<rule>/<name> per rule and scale, and prints the pens of colours 1-9 and 250-255 of each file. The ctb
files are the firm's: keep them with the project, never in the skill folder.
"""
import argparse
import math
import pathlib
import re
import struct
import zlib

SHOW = list(range(1, 10)) + list(range(250, 256))
HEAD = b"PIAFILEVERSION_2.0,CTBVER1,compress\r\npmzlibcodec"


def read_text(path):
    b = pathlib.Path(path).read_bytes()
    assert b[:48] == HEAD, "not a compressed ctb"
    return zlib.decompress(b[60:]).decode("latin-1")         # ends with a NUL, kept as is


def write_ctb(path, text):
    raw = text.encode("latin-1")
    comp = zlib.compress(raw)
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(HEAD + struct.pack("<LLL", zlib.adler32(comp), len(raw), len(comp)) + comp)


def factor(rule, scale, base_scale):
    f = base_scale / scale
    return f if rule == "A" else math.sqrt(f)


def fmt(v):
    return ("%.3f" % v).rstrip("0").rstrip(".")


def derive(text, rule, scale, base_scale, floor=0.02, cap=0.50):
    m = re.search(r"custom_lineweight_table\{\n(.*?)\n\}", text, re.S)
    k = factor(rule, scale, base_scale)
    lines = []
    for line in m.group(1).split("\n"):
        i, v = line.strip().split("=")
        w = float(v)
        if w > 0:                                            # 0 means "object lineweight": leave it
            w = min(max(cap, w), max(min(floor, w), round(w * k, 3)))
        lines.append(" %s=%s" % (i, fmt(w)))
    return text[:m.start(1)] + "\n".join(lines) + text[m.end(1):]


def pens(path):
    from ezdxf.addons import acadctb
    c = acadctb.load(str(path))
    out = {}
    for i in SHOW:
        s = c[i]
        lw = c.get_lineweight(i)
        out[i] = (round(lw, 3) if lw else None, s.screen)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, help="the firm's ctb")
    ap.add_argument("--base-scale", type=float, required=True, help="the scale the source ctb was made for")
    ap.add_argument("--out", required=True, help="folder in the project; one subfolder per rule")
    ap.add_argument("--rule", nargs="+", choices=("A", "B"), default=["A", "B"])
    ap.add_argument("--scales", type=int, nargs="+", default=[800, 1200, 2000])
    ap.add_argument("--name", default="{stem}-{scale}.ctb", help="file name; {stem} is the source's name")
    ap.add_argument("--floor", type=float, default=0.02)
    ap.add_argument("--cap", type=float, default=0.50)
    a = ap.parse_args()
    src = pathlib.Path(a.src)
    text = read_text(src)
    table = {}
    for rule in a.rule:
        for scale in a.scales:
            p = pathlib.Path(a.out) / rule / a.name.format(stem=src.stem, scale=scale)
            new = derive(text, rule, scale, a.base_scale, a.floor, a.cap)
            assert len(new.splitlines()) == len(text.splitlines())
            write_ctb(p, new)
            assert read_text(p) == new                        # the file re-reads to the same text
            table[(rule, scale)] = pens(p)
    table[("src", int(a.base_scale))] = pens(src)
    cols = sorted(table, key=lambda k: (k[0] != "src", k[0], k[1]))
    print("colour | " + " | ".join("%s 1:%d" % c for c in cols))
    for i in SHOW:
        cells = []
        for c in cols:
            lw, screen = table[c][i]
            cells.append("%s mm %d%%" % (fmt(lw) if lw else "obj", screen))
        print("%6d | %s" % (i, " | ".join(cells)))


if __name__ == "__main__":
    main()
