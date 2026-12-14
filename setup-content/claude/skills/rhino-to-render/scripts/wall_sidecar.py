"""Photographs on the walls of a model, read back for the render, and the mark that keeps them on this PC (SKILL.md, Photographs
on walls). A module, not a command; plain Python, so the host scripts and the Blender script both import it.

The sidecar is the `walls.json` the photo-to-rhino skill writes. Its format, `photo-to-rhino/walls` version 1, is stated once, in
that skill's `references/walls-sidecar.md`.

The mark is a line of text inside a picture file: a PNG's text chunk, a JPEG's comment. photo-to-rhino writes it into every
picture it makes from a photograph, the render into every picture that shows one, the enlargement and the grade pass it on. No
generator step opens a marked picture unless render.yaml says `walls.to_generator: true` (r2r_project.picture_to_send)."""
import json
import pathlib
import struct
import zlib

from ortho_sidecar import SidecarError

FORMAT, VERSION = "photo-to-rhino/walls", 1
MARK = "keep-on-this-pc: shows a photograph of a wall"
PNG = b"\x89PNG\r\n\x1a\n"


def read_walls(path):
    """{sidecar, walls: [{id, layer, image, origin, width, height, normal}]}, or SidecarError. Every picture must be there."""
    path = pathlib.Path(path)
    if not path.is_file():
        raise SidecarError(f"no wall pictures at {path}")
    try:
        side = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise SidecarError(f"{path.name} is not readable JSON ({error})") from None
    if not isinstance(side, dict) or side.get("format") != FORMAT or side.get("version") != VERSION or side.get("units") != "m":
        raise SidecarError(f"{path.name}: this skill reads only {FORMAT} version {VERSION}, in metres")
    walls = []
    for row in side.get("walls") or []:
        name = row.get("id")
        for key in ("origin", "width", "height", "normal"):
            v = row.get(key)
            if not isinstance(v, list) or len(v) != 3 or not all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in v):
                raise SidecarError(f"{path.name}: wall {name}: {key} is three numbers")
            if key != "origin" and sum(c * c for c in v) < 1e-9:
                raise SidecarError(f"{path.name}: wall {name}: {key} has no length")
        if not row.get("layer") or not row.get("image"):
            raise SidecarError(f"{path.name}: wall {name} needs a layer and a picture")
        image = (path.parent / row["image"]).resolve()
        if not image.is_file():
            raise SidecarError(f"the picture {row['image']} of wall {name} is not beside {path.name}")
        walls.append(dict(row, image=str(image)))
    if not walls:
        raise SidecarError(f"{path.name} names no wall")
    return {"sidecar": str(path.resolve()), "walls": walls}


def uv_numbers(wall):
    """((ux, uy, uz, u0), (vx, vy, vz, v0)): u and v of a model point are the dot product plus the last number, 0 to 1 on the
    picture, from its lower left corner."""
    out = []
    for key in ("width", "height"):
        a = wall[key]
        n = sum(c * c for c in a)
        k = [c / n for c in a]
        out.append((*k, -sum(c * o for c, o in zip(k, wall["origin"]))))
    return tuple(out)


def marked(path):
    """Whether a picture file carries the mark."""
    return MARK.encode("ascii") in pathlib.Path(path).read_bytes()


def mark_png(path):
    """Write the mark into a PNG that has none; the picture itself is untouched. Standard library only: Blender has no Pillow."""
    path = pathlib.Path(path)
    data = path.read_bytes()
    if data[:8] != PNG:
        raise ValueError(f"{path.name} is no PNG")
    if MARK.encode("ascii") in data:
        return
    body = b"tEXt" + b"Comment\x00" + MARK.encode("ascii")
    chunk = struct.pack(">I", len(body) - 4) + body + struct.pack(">I", zlib.crc32(body))
    end = 8 + 12 + struct.unpack(">I", data[8:12])[0]   # behind the first chunk, the header
    path.write_bytes(data[:end] + chunk + data[end:])


def pass_on(source, kind):
    """What Pillow's save needs so that a picture made from `source` keeps its mark: {} when there is none."""
    if not marked(source):
        return {}
    if kind == "JPEG":
        return {"comment": MARK}
    from PIL.PngImagePlugin import PngInfo
    info = PngInfo()
    info.add_text("Comment", MARK)
    return {"pnginfo": info}
