"""A photograph made into the flat picture of one wall, with nothing on it but the plain wall. Pillow only, no Rhino.

fronts.py calls it for every front whose file names a picture. What the picture leaves out (openings, what stands out from the
wall, patches the agent covered, what the photograph does not reach) is painted in the wall's colour and made see-through, so
nothing that was covered is left in the file. Every picture made here carries a mark that keeps it from an image generator
(references/walls-sidecar.md), and lies in a folder that git leaves alone."""
import json
import os

import measure
import readings

MARK = "keep-on-this-pc: shows a photograph of a wall"   # the rhino-to-render skill reads the same line
SCALE, MOST = 100, 4000                                  # pixels a metre, and the longest side
SOFT = 0.03                                              # the edge of a covered patch fades over about twice this, in metres
COARSE = 15                                              # a photograph with fewer pixels a metre than this shows less than a colour


def own_folder(path):
    """The folder, kept out of git by a .gitignore of its own when it is new or empty."""
    fresh = not os.path.isdir(path) or not os.listdir(path)
    os.makedirs(path, exist_ok=True)
    if fresh:
        with open(os.path.join(path, ".gitignore"), "w", encoding="utf-8") as f:
            f.write("*\n")
    return path


def save(image, path):
    from PIL.PngImagePlugin import PngInfo
    info = PngInfo()
    info.add_text("Comment", MARK)
    image.save(path, pnginfo=info)


def flat(plate, photo):
    """The whole wall from the photograph, the mask of where the photograph reaches, the scale, and the photograph's own pixels
    a metre at the wall."""
    from PIL import Image
    w, h = plate["size"]
    x0, z0, x1, z1 = plate["on"]
    corners = plate["corners"]
    sides = [((corners[i][0] - corners[j][0]) ** 2 + (corners[i][1] - corners[j][1]) ** 2) ** 0.5 for i, j in ((0, 1), (3, 2), (0, 3), (1, 2))]
    density = min((sides[0] + sides[1]) / 2 / (x1 - x0), (sides[2] + sides[3]) / 2 / (z1 - z0))
    scale = min(SCALE, MOST / max(w, h))
    k = int(density / scale)
    if k >= 2:                                           # a finer photograph is averaged first, or thin joints break up
        photo = photo.reduce(k)
        corners = [(x / k, y / k) for x, y in corners]
    target = [((x - 0.0) * scale, (h - z) * scale) for x, z in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]
    back = measure.homography(target, corners)
    size = (max(1, round(w * scale)), max(1, round(h * scale)))
    deep = [back[6] * x + back[7] * y + 1.0 for x, y in target + [(0, 0), (size[0], 0), size, (0, size[1])]]
    if min(deep) <= 0.05 * max(deep):
        raise readings.Wrong("%s: seen at too flat an angle, or the corners are not in the order lower left, lower right, upper "
                             "right, upper left" % plate["id"])
    way = (Image.Transform.PERSPECTIVE, back)
    whole = photo.convert("RGB").transform(size, *way, Image.Resampling.BICUBIC)
    reach = Image.new("L", photo.size, 255).transform(size, *way, Image.Resampling.NEAREST)
    return whole, reach, scale, density


def make(plate, photo, folder):
    """Writes the picture of the wall, or, while nobody has looked at it, the sheet to look at. -> (file name or None, note or None)."""
    from PIL import Image, ImageChops, ImageDraw, ImageFilter
    whole, reach, scale, density = flat(plate, photo)
    name = plate["file"]
    h = plate["size"][1]

    def box(c, grow=0.0):
        return ((c[0] - grow) * scale, (h - c[3] - grow) * scale, (c[2] + grow) * scale, (h - c[1] + grow) * scale)

    sheet = os.path.join(folder, name + "-check.png")
    if plate["private"] is None:
        out = whole.copy()
        pen = ImageDraw.Draw(out)
        for c in plate["hide"]:
            pen.rectangle(box(c), outline=(255, 0, 255), width=2)
        save(measure.grid(out, plate["size"], scale, 0.0, -plate["low"]), sheet)
        return None, ("%s: its picture is not used yet. Look at %s for faces, car numbers and telephone numbers outside the pink boxes; cover "
                      "each with a row in picture.cover and write \"private\": \"covered\", or \"none\" when there is none" % (plate["id"], sheet))
    if os.path.exists(sheet):                            # it shows what is covered now
        os.remove(sheet)
    reach = reach.filter(ImageFilter.MinFilter(3))
    pen = ImageDraw.Draw(reach)
    for c in plate["hide"]:
        pen.rectangle(box(c, 2 * SOFT), fill=0)
    soft = ImageChops.darker(reach, reach.filter(ImageFilter.GaussianBlur(SOFT * scale)))
    hard = reach.point(lambda v: 255 if v else 0)
    whole = Image.composite(whole, Image.new("RGB", whole.size, plate["colour"]), hard)   # nothing covered stays in the file
    whole.putalpha(soft)
    save(whole, os.path.join(folder, name + ".png"))
    note = None
    if density < COARSE:
        note = "%s: the photograph has only %d pixels a metre there; the plain colour may look better" % (plate["id"], density)
    return name + ".png", note


def write(plates, photos_file, folder, model):
    """All the pictures of a build, and walls.json beside them. -> (the walls written, notes)."""
    from PIL import Image, ImageOps
    own_folder(folder)
    rows, notes = [], []
    for plate in plates:
        path = os.path.join(os.path.dirname(os.path.abspath(photos_file)), plate["photo"]["file"])
        if not os.path.isfile(path):
            raise readings.Wrong("%s: no such photograph: %s" % (plate["id"], plate["photo"]["file"]))
        with Image.open(path) as im:
            image, note = make(plate, ImageOps.exif_transpose(im).convert("RGB"), folder)
        notes += [note] if note else []
        if image:
            rows.append(dict(id=plate["id"], layer=plate["layer"], image=image, origin=plate["origin"], width=plate["width"],
                             height=plate["height"], normal=plate["normal"], photo=plate["photo"]["id"], rights=plate["photo"]["rights"]))
    side = os.path.join(folder, "walls.json")
    if rows:
        with open(side, "w", encoding="utf-8") as f:
            json.dump(dict(format="photo-to-rhino/walls", version=1, units="m", model=model, walls=rows), f, ensure_ascii=False, indent=1)
    elif os.path.exists(side):
        os.remove(side)
    return rows, notes
