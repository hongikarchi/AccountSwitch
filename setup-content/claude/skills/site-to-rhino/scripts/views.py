"""Two pictures of a finished model without a Rhino window: from above and from an angle (site_model.py --views).

The checks of site_model.py cannot see that a tower stands as a shed; a person sees it at once. This draws what is in
the .3dm, read back from the file: terrain (with its orthophoto when it has one), roads, buildings in their own colours,
and the site's outline over everything.

    draw(host, model, out, name, us, ortho)    -> [<out>/<name>-top.png, <out>/<name>-axo.png]

Rhino gives the meshes; the drawing is a plain depth buffer, so it needs numpy and Pillow (--with numpy --with pillow)
and no graphics card.
"""
import json
import math
import os
import sys

WIDE = 1800                                              # pixels of the finished picture's longer side
FINE = 2                                                 # drawn this many times larger, then made smaller: smooth edges
PAPER, INK, SITE = (250, 250, 248), (70, 70, 70), (230, 40, 30)
GROUND = (205, 210, 196)
LIGHT = (-0.45, -0.35, 0.82)
FONTS = (r"C:\Windows\Fonts\malgun.ttf", "/System/Library/Fonts/AppleSDGothicNeo.ttc")


def need():
    """Say how to run when a package is missing, before Rhino is loaded."""
    try:
        import numpy                                     # noqa: F401
        import PIL                                       # noqa: F401
    except ImportError:
        sys.exit("--views needs numpy and Pillow: add  --with numpy --with pillow  to the uv run command")


def read(host, model, us):
    """-> (solids [(triangles, edges, colour)], ground triangles, road lines, site lines), all in metres."""
    rg = host.Rhino.Geometry
    back = host.Rhino.FileIO.File3dm.Read(model)
    layers = {lay.Index: lay for lay in back.AllLayers}
    solids, ground, roads, site = [], [], [], []

    def m(p):
        return p.X / us, p.Y / us, p.Z / us

    def triangles(mesh):
        v = [m(mesh.Vertices[i]) for i in range(mesh.Vertices.Count)]
        out = []
        for i in range(mesh.Faces.Count):
            f = mesh.Faces[i]
            out.append((v[f.A], v[f.B], v[f.C]))
            if f.C != f.D:
                out.append((v[f.A], v[f.C], v[f.D]))
        return out

    for o in back.Objects:
        lay, g = layers[o.Attributes.LayerIndex], o.Geometry
        name = lay.FullPath.split("::")[-1]
        if isinstance(g, rg.Mesh):
            ground += triangles(g)
        elif isinstance(g, (rg.Extrusion, rg.Brep)):
            brep = g.ToBrep() if isinstance(g, rg.Extrusion) else g
            own = o.Attributes.ColorSource == host.Rhino.DocObjects.ObjectColorSource.ColorFromObject
            c = o.Attributes.ObjectColor if own else lay.Color
            tri = [t for part in rg.Mesh.CreateFromBrep(brep, rg.MeshingParameters.FastRenderMesh) for t in triangles(part)]
            solids.append((tri, [(m(e.PointAtStart), m(e.PointAtEnd)) for e in brep.Edges], (c.R, c.G, c.B)))
        elif isinstance(g, rg.Curve):
            ok, pl = g.TryGetPolyline()
            if ok and name in ("road", "site", "site on ground"):
                ps = [m(pl[i]) for i in range(pl.Count)]
                (roads if name == "road" else site).append((name, list(zip(ps, ps[1:]))))
    on_ground = [s for n, s in site if n == "site on ground"]
    return solids, ground, [s for _, s in roads], on_ground or [s for _, s in site]


class Camera:
    """A parallel view. turn: degrees the viewer stands east of south; rise: degrees above the horizon (90: from above)."""

    def __init__(self, turn, rise, points):
        import numpy as np
        a, b = math.radians(turn), math.radians(rise)
        right = (math.cos(a), math.sin(a), 0.0)
        up = (-math.sin(a) * math.sin(b), math.cos(a) * math.sin(b), math.cos(b))
        near = (math.sin(a) * math.cos(b), -math.cos(a) * math.cos(b), math.sin(b))
        self.axes = np.array([right, up, near])
        p = np.asarray(points, float) @ self.axes.T
        low, high = p.min(0), p.max(0)
        pad = 0.03 * max(high[0] - low[0], high[1] - low[1])
        self.x0, self.y1 = low[0] - pad, high[1] + pad
        w, h = high[0] - low[0] + 2 * pad, high[1] - low[1] + 2 * pad
        self.scale = WIDE * FINE / max(w, h)             # pixels a metre
        self.size = max(1, int(w * self.scale)), max(1, int(h * self.scale))

    def see(self, points):
        """metres -> (column, row, nearness)"""
        import numpy as np
        p = np.asarray(points, float) @ self.axes.T
        return np.stack([(p[..., 0] - self.x0) * self.scale, (self.y1 - p[..., 1]) * self.scale, p[..., 2]], -1)


class Canvas:
    def __init__(self, camera):
        import numpy as np
        self.np, self.cam = np, camera
        w, h = camera.size
        self.rgb = np.empty((h, w, 3), np.float32)
        self.rgb[:] = PAPER
        self.near = np.full((h, w), -np.inf, np.float32)

    def fill(self, tris, colour, picture=None):
        """Triangles, each shaded by its slope. picture: a function (x, y) -> colours that replaces colour."""
        np = self.np
        if not len(tris):
            return
        world = np.asarray(tris, float)
        n = np.cross(world[:, 1] - world[:, 0], world[:, 2] - world[:, 0])
        n /= np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]
        light = np.asarray(LIGHT) / np.linalg.norm(LIGHT)
        facing = np.where((n @ self.cam.axes[2])[:, None] < 0, -n, n)
        shade = 0.62 + 0.38 * np.clip(facing @ light, 0, 1)
        h, w = self.near.shape
        for p, q, s in zip(self.cam.see(world), world, shade):
            c0, r0 = np.maximum(np.floor(p[:, :2].min(0)).astype(int), 0)
            c1, r1 = np.minimum(np.ceil(p[:, :2].max(0)).astype(int) + 1, (w, h))
            det = (p[1, 1] - p[2, 1]) * (p[0, 0] - p[2, 0]) + (p[2, 0] - p[1, 0]) * (p[0, 1] - p[2, 1])
            if c1 <= c0 or r1 <= r0 or abs(det) < 1e-9:
                continue
            x, y = np.arange(c0, c1) + 0.5 - p[2, 0], (np.arange(r0, r1) + 0.5 - p[2, 1])[:, None]
            a = ((p[1, 1] - p[2, 1]) * x + (p[2, 0] - p[1, 0]) * y) / det
            b = ((p[2, 1] - p[0, 1]) * x + (p[0, 0] - p[2, 0]) * y) / det
            c = 1.0 - a - b
            z = a * p[0, 2] + b * p[1, 2] + c * p[2, 2]
            part = self.near[r0:r1, c0:c1]
            seen = (a >= -1e-6) & (b >= -1e-6) & (c >= -1e-6) & (z > part)
            if not seen.any():
                continue
            part[seen] = z[seen]
            if picture:
                a, b, c = a[seen], b[seen], c[seen]
                self.rgb[r0:r1, c0:c1][seen] = picture(a * q[0, 0] + b * q[1, 0] + c * q[2, 0],
                                                       a * q[0, 1] + b * q[1, 1] + c * q[2, 1])
            else:
                self.rgb[r0:r1, c0:c1][seen] = np.asarray(colour) * s

    def lines(self, segments, colour, width, behind=None):
        """behind: metres a line may lie behind a surface and still show; None: it shows over everything."""
        np = self.np
        if not len(segments):
            return
        h, w = self.near.shape
        for p, q in self.cam.see(np.asarray(segments, float)):
            n = int(max(abs(q - p)[:2])) + 2
            at = p + (q - p) * np.linspace(0.0, 1.0, n)[:, None]
            for dc in range(width):
                for dr in range(width):
                    c, r = at[:, 0].astype(int) + dc - width // 2, at[:, 1].astype(int) + dr - width // 2
                    ok = (c >= 0) & (c < w) & (r >= 0) & (r < h)
                    if behind is not None:
                        ok[ok] = at[ok, 2] + behind >= self.near[r[ok], c[ok]]
                    self.rgb[r[ok], c[ok]] = colour


def picture_of(path):
    """The sidecar's picture as a function of model metres (references/orthophoto.md, The sidecar)."""
    import numpy as np
    from PIL import Image
    with open(path, encoding="utf-8") as f:
        meta = json.load(f)
    with Image.open(os.path.join(os.path.dirname(os.path.abspath(path)), meta["image"])) as im:
        pixels = np.asarray(im.convert("RGB"), np.float32)
    uv, (h, w) = meta["uv"], pixels.shape[:2]

    def at(x, y):
        c = ((uv["a"] * x + uv["b"] * y + uv["c"]) * w).astype(int)
        r = ((1.0 - (uv["d"] * x + uv["e"] * y + uv["f"])) * h).astype(int)
        out = pixels[np.clip(r, 0, h - 1), np.clip(c, 0, w - 1)]
        out[(c < 0) | (c >= w) | (r < 0) | (r >= h)] = GROUND
        return out
    return at, meta.get("credit") or ""


def caption(im, scale, title, credit, legend):
    """A strip under the picture: what it is, a scale bar, what the colours mean, and the picture's source."""
    from PIL import Image, ImageDraw, ImageFont
    font = next((ImageFont.truetype(f, 22) for f in FONTS if os.path.exists(f)), None)
    if font is None:                                     # no Korean letters: leave the words out, keep the bar
        title, credit, legend, font = "", "", [], ImageFont.load_default()
    out = Image.new("RGB", (im.width, im.height + 84), PAPER)
    out.paste(im, (0, 0))
    d, y = ImageDraw.Draw(out), im.height + 10
    bar = next((b for b in (500, 200, 100, 50, 20, 10) if b * scale < im.width / 4.0), 5)
    d.rectangle([16, y + 12, 16 + bar * scale, y + 17], fill=INK)
    d.text((24 + bar * scale, y), "%d m" % bar, fill=INK, font=font)
    x = 130 + bar * scale
    d.text((x, y), title, fill=INK, font=font)
    x = 16
    for colour, words in legend:
        d.rectangle([x, y + 40, x + 20, y + 60], fill=colour, outline=INK)
        d.text((x + 28, y + 36), words, fill=INK, font=font)
        x += 28 + d.textlength(words, font=font) + 26
    if credit:
        d.text((im.width - 16 - d.textlength(credit, font=font), y), credit, fill=INK, font=font)
    return out


def draw(host, model, out, name, us, ortho=None, legend=()):
    from PIL import Image
    solids, ground, roads, site = read(host, model, us)
    points = [p for t in ground for p in t] + [p for tri, _, _ in solids for t in tri for p in t]
    points += [p for s in site for seg in s for p in seg]
    laid, credit = picture_of(ortho) if ortho else (None, "")
    files = []
    for kind, title, turn, rise in (("top", "위에서 본 그림 (위쪽이 북쪽)", 0.0, 90.0),
                                    ("axo", "남동쪽 위에서 비스듬히 본 그림", 35.0, 35.0)):
        cam = Camera(turn, rise, points)
        c = Canvas(cam)
        c.fill(ground, GROUND, laid)
        for s in roads:
            c.lines(s, (120, 120, 120), FINE, 0.5)
        over_picture = laid and kind == "top"            # outlines alone: the picture's own buildings stay visible
        for tri, edges, colour in solids:
            if not over_picture:
                c.fill(tri, colour)
        for _, edges, colour in solids:
            c.lines(edges, tuple(min(255, v + 10) for v in colour) if over_picture else INK,
                    FINE * 2 if over_picture else FINE, None if over_picture else 0.15)
        for s in site:
            c.lines(s, SITE, FINE * 3)
        im = Image.fromarray(c.rgb.clip(0, 255).astype("uint8")).resize(
            (max(1, cam.size[0] // FINE), max(1, cam.size[1] // FINE)), Image.LANCZOS)
        path = os.path.join(out, "%s-%s.png" % (name, kind))
        caption(im, cam.scale / FINE, title, credit, list(legend)).save(path)
        files.append(path)
    return files
