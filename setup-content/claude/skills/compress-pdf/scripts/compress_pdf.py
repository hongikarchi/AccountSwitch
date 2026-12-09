"""Make a PDF lighter and faster to open without touching its text and lines.

    uv run --no-project --with pymupdf --with pillow --with shapely python -X utf8 compress_pdf.py <in.pdf> <out.pdf> --for screen
    ... --for print | --for keep, or the single options below (an option given by hand wins over the preset)

What makes a design PDF heavy is its pictures: a layout program embeds each one whole, at its full resolution, even
when the page shows a strip of it at a small size. This tool changes only pictures (and, optionally, how numbers of the
line data are written); text stays text, lines stay lines, fonts and soft masks stay.

Presets (--for):
  screen   read on a screen or sent by e-mail: --crop --dpi 220 --quality 85 --round 3
  print    for a print shop:                    --crop --dpi 300 --quality 92 --round 3
  keep     no picture is resampled:             --round 3 only (smaller line data, same pictures)

Options:
  --crop        (--no-crop turns it off in a preset) cut every large picture to the part of it that shows on its page (clips, masks and layers over it
                count), then resample that part for the size it is placed at
  --dpi N       the highest resolution a picture keeps at its placed size; pictures at or under it are left alone
  --quality Q   JPEG quality of the pictures stored again (85 has no visible loss at 220 dpi; under 60 shows blotches
                in dark areas)
  --round N     path coordinates of vector blocks written with N decimals (1/1000 pt is 0.0004 mm on paper); the
                drawing data shrinks to about a third, nothing moves
  --simplify PT with --round: thin runs of straight segments, dropping points nearer than PT to the line through their
                neighbours (0.06 pt is 0.02 mm); curves are left as they are
  --flatten N   every vector block of more than N path points, holding no text and no pictures, becomes a picture at
                --flatten-dpi with its transparency, in the same place. Lines in it are no longer vectors: they soften
                when zoomed far in. Use only when asked.

A picture is replaced only when the new one is smaller. A picture that is turned or mirrored on its page is resampled
but not cut. Prints what it changed and the megabytes before and after. Check the result with pdf_compare.py.
"""
import argparse
import io
import pathlib
import re

import fitz
from PIL import Image, ImageChops
from shapely.geometry import LineString

Image.MAX_IMAGE_PIXELS = None


def flatten(d, over, dpi):
    """Replace heavy text-free Form XObjects by a picture of themselves (with alpha), drawn inside the same form."""
    ops = re.compile(rb" [mlc]$", re.M)
    heavy = []
    for x in range(1, d.xref_length()):
        if not d.xref_is_stream(x) or d.xref_get_key(x, "Subtype")[1] != "/Form":
            continue
        s = d.xref_stream(x) or b""
        n = len(ops.findall(s))
        if n > over and not re.search(rb"^BT$", s, re.M) and not re.search(rb" Do$", s, re.M):   # no text, no pictures inside
            heavy.append((n, x))
    out = []
    for n, x in sorted(heavy, reverse=True):
        bb = [float(v) for v in d.xref_get_key(x, "BBox")[1].strip("[]").split()]
        if bb[0] or bb[1] or d.xref_get_key(x, "Matrix")[1] != "null":
            continue                              # only blocks in plain page space (Figma's are)
        w, h = bb[2], bb[3]
        pg = d.new_page(width=w, height=h)        # a scratch page that draws only this block
        c = d.get_new_xref()
        d.update_object(c, "<<>>")
        # Figma's blocks set colours with scn in the colour space the page chose before drawing them (/C1): choose it here too
        cs = d.xref_get_key(x, "Resources/ColorSpace")
        cs = cs[1] if cs[0] == "dict" and "/C1" in cs[1] else ""
        d.update_stream(c, (b"/C1 CS /C1 cs " if cs else b"") + b"/F0 Do" + b"\n")
        d.xref_set_key(pg.xref, "Resources", f"<</XObject<</F0 {x} 0 R>>" + (f"/ColorSpace{cs}" if cs else "") + ">>")
        d.xref_set_key(pg.xref, "Contents", f"{c} 0 R")
        lo = pg.get_pixmap(dpi=36, alpha=True)
        ink = Image.frombytes("RGBA", (lo.width, lo.height), lo.samples).getchannel("A").getbbox()
        if not ink:
            d.delete_page(pg.number)
            continue
        k = 72 / 36
        r = fitz.Rect(max(0, ink[0] * k - 3), max(0, ink[1] * k - 3), min(w, ink[2] * k + 3), min(h, ink[3] * k + 3))
        pm = pg.get_pixmap(dpi=dpi, clip=r, alpha=True)
        img = pg.insert_image(fitz.Rect(0, 0, 1, 1), stream=pm.tobytes("png"))
        d.update_stream(x, (f"q {r.width:.3f} 0 0 {r.height:.3f} {r.x0:.3f} {h - r.y1:.3f} cm /Im0 Do Q" + "\n").encode())
        d.xref_set_key(x, "Resources", f"<</XObject<</Im0 {img} 0 R>>>>")
        out.append((n, pm.width, pm.height))
        d.delete_page(pg.number)
    return out


def crop_visible(d, src, dpi, quality, big=1.5e6):
    """Cut every large picture down to the part of it that shows on its page, at dpi for that part's printed size.

    Figma embeds a whole picture even when its frame shows a strip of it. What shows is found by drawing the page twice
    in a second copy of the document, the picture once black and once white: the pixels that differ are the picture's
    (clips, masks and opaque layers over it all count). The picture's object then becomes a small vector block that
    draws the cut picture into its part of the old place, so the page's own drawing commands stay as they are.
    A picture that shows nowhere is left alone (a failed probe must not remove a picture)."""
    P = fitz.open(src)                            # the copy the probes are drawn in; never saved
    uses = {}
    for i, pg in enumerate(d):
        for it in pg.get_images(full=True):
            for r, m in pg.get_image_rects(it[0], transform=True):
                uses.setdefault(it[0], {"smask": it[1], "w": it[2], "h": it[3], "at": []})["at"].append((i, r, m))
    scratch = d.new_page(width=10, height=10)
    done = []
    for x, u in uses.items():
        if u["w"] * u["h"] < big or d.xref_get_key(x, "Filter")[1] != "/DCTDecode":
            continue
        if any(abs(m.b) > 1e-6 or abs(m.c) > 1e-6 or m.a <= 0 or m.d <= 0 for _, _, m in u["at"]):
            continue                              # turned or mirrored: left to the plain resampling
        for k, v in (("Width", "1"), ("Height", "1"), ("Filter", "null"), ("DecodeParms", "null"),
                     ("ColorSpace", "/DeviceRGB"), ("BitsPerComponent", "8")):
            P.xref_set_key(x, k, v)
        box, size = None, (0.0, 0.0)              # what shows, as shares of the picture from its top left
        for i, r, _ in u["at"]:
            clip = r & P[i].rect
            if clip.is_empty:
                continue
            shots = []
            for tone in (b"\x00\x00\x00", b"\xff\xff\xff"):
                P.update_stream(x, tone, compress=False)
                fitz.TOOLS.store_shrink(100)      # no cached copy of the picture between the two drawings
                pm = P[i].get_pixmap(dpi=50, clip=clip, alpha=False)
                shots.append(Image.frombytes("RGB", (pm.width, pm.height), pm.samples))
            bb = ImageChops.difference(*shots).convert("L").point(lambda t: 255 if t > 2 else 0).getbbox()
            if not bb:
                continue
            k = 72 / 50
            v = fitz.Rect(clip.x0 + bb[0] * k - 3, clip.y0 + bb[1] * k - 3, clip.x0 + bb[2] * k + 3, clip.y0 + bb[3] * k + 3) & r
            q = ((v.x0 - r.x0) / r.width, (v.y0 - r.y0) / r.height, (v.x1 - r.x0) / r.width, (v.y1 - r.y0) / r.height)
            box = q if box is None else (min(box[0], q[0]), min(box[1], q[1]), max(box[2], q[2]), max(box[3], q[3]))
            size = (max(size[0], r.width), max(size[1], r.height))
        if box is None or (box[2] - box[0]) * (box[3] - box[1]) > 0.85:
            continue                              # shows nowhere (or the probe failed), or nearly whole: not cut
        im = Image.open(io.BytesIO(d.xref_stream_raw(x)))
        if im.mode not in ("RGB", "L"):
            continue
        w, h = im.size
        px = (max(0, int(box[0] * w) - 2), max(0, int(box[1] * h) - 2), min(w, int(box[2] * w + 1) + 2), min(h, int(box[3] * h + 1) + 2))
        box = (px[0] / w, px[1] / h, px[2] / w, px[3] / h)                      # the share actually kept, on whole pixels
        cut = im.crop(px)
        nw = min(cut.width, max(1, round((box[2] - box[0]) * size[0] / 72 * dpi)))
        nh = min(cut.height, max(1, round((box[3] - box[1]) * size[1] / 72 * dpi)))
        if (nw, nh) != cut.size:
            cut = cut.resize((nw, nh), Image.LANCZOS)
        buf = io.BytesIO()
        cut.save(buf, "JPEG", quality=quality, optimize=True, subsampling=0 if quality >= 90 else 2)
        mask = None
        if u["smask"]:
            pm = fitz.Pixmap(d, u["smask"])
            if pm.n == 1:
                mk = Image.frombytes("L", (pm.width, pm.height), pm.samples)
                mk = mk.crop((round(box[0] * pm.width), round(box[1] * pm.height), round(box[2] * pm.width), round(box[3] * pm.height))).resize((nw, nh), Image.LANCZOS)
                if mk.getextrema()[0] < 255:      # a mask that is white everywhere is no mask
                    mb = io.BytesIO()
                    mk.save(mb, "PNG")
                    mask = mb.getvalue()
            else:
                continue                          # a mask in a form not read here: the picture stays whole
        new = scratch.insert_image(fitz.Rect(0, 0, 1, 1), stream=buf.getvalue(), mask=mask)
        d.update_object(x, f"<</Type/XObject/Subtype/Form/BBox[0 0 1 1]/Resources<</XObject<</I {new} 0 R>>>>>>")
        d.update_stream(x, f"q {box[2] - box[0]:.6f} 0 0 {box[3] - box[1]:.6f} {box[0]:.6f} {1 - box[3]:.6f} cm /I Do Q\n".encode())
        done.append((w, h, nw, nh))
    d.delete_page(scratch.number)
    P.close()
    return done


PRESETS = {"screen": {"dpi": 220, "quality": 85, "round": 3, "crop": True},
           "print": {"dpi": 300, "quality": 92, "round": 3, "crop": True},
           "keep": {"dpi": 100000, "quality": 95, "round": 3, "crop": False}}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("src"); ap.add_argument("dst")
    ap.add_argument("--for", dest="preset", choices=sorted(PRESETS), help="screen, print or keep: sets the options below; one given by hand wins")
    ap.add_argument("--dpi", type=float, default=None, help="the highest resolution a picture keeps at its placed size")
    ap.add_argument("--quality", type=int, default=None, help="JPEG quality of the pictures stored again")
    ap.add_argument("--round", type=int, default=None, metavar="N", help="path coordinates of vector blocks with N decimals (0: leave them)")
    ap.add_argument("--simplify", type=float, default=0.0, metavar="PT", help="with --round: thin runs of straight segments, dropping points nearer than PT to the simplified line (0: leave them)")
    ap.add_argument("--flatten", type=int, default=0, metavar="N", help="vector blocks of more than N path points become pictures (0: none)")
    ap.add_argument("--flatten-dpi", type=int, default=600, help="resolution of the flattened blocks")
    ap.add_argument("--crop", action=argparse.BooleanOptionalAction, default=None, help="cut each large picture to the part that shows on its page before resampling")
    a = ap.parse_args()
    base = dict(PRESETS[a.preset or "screen"])
    if not a.preset and (a.dpi is None and a.quality is None and a.round is None and not a.crop):
        print("no --for and no option given: using --for screen")
    for k, v in base.items():
        if getattr(a, k) is None:
            setattr(a, k, v)
    src, dst = pathlib.Path(a.src), pathlib.Path(a.dst)
    if src.resolve() == dst.resolve():
        raise SystemExit("the output must be another file than the input")
    d = fitz.open(src)
    cut = crop_visible(d, src, a.dpi, a.quality) if a.crop else []
    if a.crop:
        before, after = sum(w * h for w, h, _, _ in cut) / 1e6, sum(w * h for _, _, w, h in cut) / 1e6
        print(f"pictures cut to what shows {len(cut)}: {before:.0f} -> {after:.0f} megapixels")
    place = {}                                    # xref -> the widest and tallest place it is drawn at, pt
    for pg in d:
        for it in pg.get_images(full=True):
            for r in pg.get_image_rects(it[0]):
                w, h = place.get(it[0], (0, 0))
                place[it[0]] = (max(w, r.width), max(h, r.height))
    changed = kept = 0
    for x, (pw, ph) in place.items():
        if pw <= 0 or ph <= 0 or d.xref_get_key(x, "Filter")[1] != "/DCTDecode":
            kept += 1
            continue
        raw = d.xref_stream_raw(x)
        im = Image.open(io.BytesIO(raw))
        if im.mode not in ("RGB", "L"):
            kept += 1
            continue
        w, h = im.size
        if max(w / (pw / 72), h / (ph / 72)) <= a.dpi * 1.1:
            kept += 1
            continue
        nw, nh = max(1, round(pw / 72 * a.dpi)), max(1, round(ph / 72 * a.dpi))
        if nw >= w or nh >= h:
            kept += 1
            continue
        im.draft(im.mode, (nw, nh))               # decode at a smaller DCT scale where that is still above the target
        im = im.resize((nw, nh), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=a.quality, optimize=True, subsampling=0 if a.quality >= 90 else 2)
        new = buf.getvalue()
        if len(new) >= len(raw):
            kept += 1
            continue
        d.update_stream(x, new, compress=False)   # drops /Filter: put it back; the colour space and soft mask stay
        d.xref_set_key(x, "Filter", "/DCTDecode")
        d.xref_set_key(x, "Width", str(nw)); d.xref_set_key(x, "Height", str(nh))
        changed += 1
    flat = flatten(d, a.flatten, a.flatten_dpi) if a.flatten else []
    paths = 0
    if a.round:
        line = re.compile(rb"^(-?\d+\.\d{6}(?: -?\d+\.\d{6})*) ([mlc])$", re.M)
        num = re.compile(rb"-?\d+\.\d{6}")
        fmt = "%." + str(a.round) + "f"

        def short(m):
            def one(n):
                t = (fmt % float(n.group())).rstrip("0").rstrip(".")
                return (t if t not in ("-0", "") else "0").encode()
            return num.sub(one, m.group(1)) + b" " + m.group(2)
        # a run of straight segments after an m or c line: the start point is that line's last pair
        nb = rb"-?\d+(?:\.\d+)?"
        run = re.compile(rb"^((?:" + nb + rb" )*?)(" + nb + rb") (" + nb + rb") ([mc])\n((?:" + nb + rb" " + nb + rb" l\n){3,})", re.M)
        dropped = [0, 0]

        def thin(m):
            pts = [(float(m.group(2)), float(m.group(3)))] + [tuple(map(float, ln.split()[:2])) for ln in m.group(5).splitlines()]
            keep = list(LineString(pts).simplify(a.simplify, preserve_topology=False).coords) if len(set(pts)) > 1 else [pts[0], pts[-1]]
            dropped[1] += len(pts) - len(keep)
            body = b"".join(((fmt % x).rstrip("0").rstrip(".") + " " + (fmt % y).rstrip("0").rstrip(".") + " l\n").encode() for x, y in keep[1:])
            return m.group(1) + m.group(2) + b" " + m.group(3) + b" " + m.group(4) + b"\n" + body
        pics = set(place)
        for x in range(1, d.xref_length()):
            if x in pics or not d.xref_is_stream(x) or d.xref_get_key(x, "Subtype")[1] == "/Image":
                continue
            if d.xref_get_key(x, "Subtype")[1] != "/Form" and d.xref_get_key(x, "Type")[1] not in ("null", ""):
                continue                          # fonts, metadata and the like: only forms and page contents
            if d.xref_get_key(x, "Length1")[0] != "null":
                continue
            s = d.xref_stream(x)
            if not s or len(s) < 20000:
                continue
            t, n = line.subn(short, s)
            if n and a.simplify:
                t, k = run.subn(thin, t)
                dropped[0] += k
            if n and len(t) < len(s):
                d.update_stream(x, t)
                paths += n
    d.save(dst, garbage=4, deflate=True, use_objstms=1)
    d.close()
    if a.flatten:
        print(f"vector blocks flattened {len(flat)}: " + ", ".join(f"{n // 1000}k pts -> {w}x{h}" for n, w, h in flat))
    if a.round:
        print(f"path lines shortened {paths}" + (f", points dropped {dropped[1]} in {dropped[0]} runs" if a.simplify else ""))
    print(f"pictures changed {changed}, kept {kept}; {src.stat().st_size / 1e6:.1f} MB -> {dst.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
