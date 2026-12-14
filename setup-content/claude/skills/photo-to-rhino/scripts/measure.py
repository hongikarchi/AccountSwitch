"""Read metres and colours off a photograph of one wall: the wall is pulled flat and gets a grid. Pillow only, no Rhino.

    uv run --no-project --with pillow python -X utf8 "S/measure.py" <photo id> --photos W/photos.json --size WIDTH HEIGHT
        --corners "x,y x,y x,y x,y" --out W/flat [--point "x,y" ...] [--colour "x0,z0,x1,z1" ...]

--corners  four pixels of the photograph that lie on one wall plane and form an upright rectangle there: lower left, lower
           right, upper right, upper left. Wall corners, a shopfront's, a row of windows.
--size     that rectangle in metres. The width from masses.json when it is the whole wall; the height counted in storeys.
--ground   instead of --size: the same four corners are points on even ground, in the order of --corners, and these are their places
           in the model, "X,Y X,Y X,Y X,Y". --point then prints X and Y in the model. No flat picture is made.
--point    pixels of the photograph: prints where they lie, x and z in metres from the lower left corner.
--colour   patches of the flat picture in metres: prints each one's middle colour, as it looks in that light.

Writes <out>/<photo id>.png: 60 pixels a metre, a thin line every metre and a thick one every five, 2 m more on each side. What
stands out from the wall (signs, canopies) is displaced in it: read such things where they meet the wall. The lens's own
bending is not taken out: a wide phone picture is out by some centimetres near its edges.

The flat pictures are kept from git and from an image generator, as plates.py says.

The photograph is taken from the list (references/readings.md), so a view in a map service, which has no file, cannot be read here."""
import argparse
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path.insert(0, HERE)
import readings                                          # noqa: E402

SCALE, MARGIN = 60, 2.0


def homography(src, dst):
    """The eight numbers that take the four points src to dst: u = (ax+by+c)/(gx+hy+1), v = (dx+ey+f)/(gx+hy+1)."""
    m = []
    for (x, y), (u, v) in zip(src, dst):
        m.append([x, y, 1, 0, 0, 0, -u * x, -u * y, u])
        m.append([0, 0, 0, x, y, 1, -v * x, -v * y, v])
    for i in range(8):
        k = max(range(i, 8), key=lambda r: abs(m[r][i]))
        if abs(m[k][i]) < 1e-12:
            raise readings.Wrong("three of the corners lie on one line")
        m[i], m[k] = m[k], m[i]
        m[i] = [v / m[i][i] for v in m[i]]
        for r in range(8):
            if r != i:
                m[r] = [a - m[r][i] * b for a, b in zip(m[r], m[i])]
    return [row[8] for row in m]


def through(h, p):
    w = h[6] * p[0] + h[7] * p[1] + 1.0
    return (h[0] * p[0] + h[1] * p[1] + h[2]) / w, (h[3] * p[0] + h[4] * p[1] + h[5]) / w


def flatten(image, corners, size, scale=SCALE, margin=MARGIN):
    from PIL import Image
    w, h = size
    px = [((x + margin) * scale, (h + margin - z) * scale) for x, z in ((0, 0), (w, 0), (w, h), (0, h))]
    whole = (round((w + 2 * margin) * scale), round((h + 2 * margin) * scale))
    return image.transform(whole, Image.Transform.PERSPECTIVE, homography(px, corners), Image.Resampling.BICUBIC)


def colour(flat, patch, height, scale=SCALE, margin=MARGIN):
    """The middle (median) colour of a patch (x0, z0, x1, z1) in metres."""
    x0, z0, x1, z1 = patch
    cut = flat.crop((round((x0 + margin) * scale), round((height + margin - z1) * scale), round((x1 + margin) * scale),
                     round((height + margin - z0) * scale))).convert("RGB")
    if not cut.width or not cut.height:
        raise readings.Wrong("a colour patch is x0,z0,x1,z1 with x0 < x1 and z0 < z1")
    raw = cut.tobytes()
    return "#%02x%02x%02x" % tuple(int(statistics.median(raw[k::3])) for k in range(3))


def grid(flat, size, scale=SCALE, margin=MARGIN, zero=0.0):
    """Lines every metre. zero: how far the street lies over the picture's lower edge, for a wall that starts under it."""
    from PIL import ImageDraw
    out = flat.convert("RGB")
    draw = ImageDraw.Draw(out)
    w, h = size
    for k in range(-int(margin), int(w + margin) + 1):
        x = (k + margin) * scale
        draw.line((x, 0, x, out.height), fill=(255, 0, 255), width=3 if k % 5 == 0 else 1)
        draw.text((x + 3, out.height - 14), str(k), fill=(255, 0, 255))
    for k in range(-int(margin + zero), int(h + margin - zero) + 1):
        y = (h + margin - zero - k) * scale
        draw.line((0, y, out.width, y), fill=(255, 0, 255), width=3 if k % 5 == 0 else 1)
        draw.text((3, y + 2), str(k), fill=(255, 0, 255))
    return out


def numbers(text, n):
    out = [float(v) for v in text.replace(",", " ").split()]
    if len(out) != n:
        raise readings.Wrong("%r: %d numbers are needed" % (text, n))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("photo")
    ap.add_argument("--photos", required=True)
    ap.add_argument("--size", type=float, nargs=2)
    ap.add_argument("--ground")
    ap.add_argument("--corners", required=True)
    ap.add_argument("--out")
    ap.add_argument("--point", action="append", default=[])
    ap.add_argument("--colour", action="append", default=[])
    a = ap.parse_args()
    if bool(a.size) == bool(a.ground) or (a.size and not a.out) or (a.ground and a.colour):
        ap.error("give --size with --out for a wall, or --ground with --point for the street")
    out, skill = os.path.abspath(a.out or "."), os.path.dirname(HERE)
    if a.out and (out == skill or out.startswith(skill + os.sep)):
        ap.error("--out must lie outside the skill folder")
    from PIL import Image, ImageOps
    try:
        rows = readings.check_photos(readings.load(a.photos))
        row = rows.get(a.photo)
        if not row or not row.get("file"):
            raise readings.Wrong("%s is no photograph with a file in %s" % (a.photo, a.photos))
        c = numbers(a.corners, 8)
        corners = list(zip(c[::2], c[1::2]))
        if a.ground:
            g = numbers(a.ground, 8)
            floor = homography(corners, list(zip(g[::2], g[1::2])))
            side = [floor[6] * x + floor[7] * y + 1.0 for x, y in corners]
            for p in a.point:
                x, y = numbers(p, 2)
                if (floor[6] * x + floor[7] * y + 1.0) * side[0] <= 0.02 * side[0] * max(side):
                    raise readings.Wrong("point %s lies at or over the horizon of that ground" % p)
                print("point %s  X %.2f  Y %.2f" % ((p,) + through(floor, (x, y))))
            return
        with Image.open(os.path.join(os.path.dirname(os.path.abspath(a.photos)), row["file"])) as im:
            image = ImageOps.exif_transpose(im).convert("RGB")
        w, h = a.size
        back = homography(corners, [(0, 0), (w, 0), (w, h), (0, h)])
        for p in a.point:
            print("point %s  x %.2f  z %.2f" % ((p,) + through(back, numbers(p, 2))))
        flat = flatten(image, corners, a.size)
        for p in a.colour:
            print("colour %s  %s" % (p, colour(flat, numbers(p, 4), h)))
        import plates                                    # here: plates.py uses this file
        plates.own_folder(out)
        name = os.path.join(out, a.photo + ".png")
        plates.save(grid(flat, a.size), name)
        print(name)
    except readings.Wrong as e:
        sys.exit("stopped: %s" % e)


if __name__ == "__main__":
    main()
