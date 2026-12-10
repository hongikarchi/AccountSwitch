"""The orthophoto a terrain carries in Rhino, read back for the render (SKILL.md, The orthophoto on the terrain). A module, not
a command; plain Python, so the host scripts and the Blender script both import it.

The sidecar is the `ortho.json` the site-to-rhino skill writes beside its picture. Its format, `site-to-rhino/ortho` version 1,
is stated once, in that skill's `references/orthophoto.md` (The sidecar: ortho.json); it is not repeated here. This reader
takes what the render needs (the picture, the layer, the six numbers) and refuses any other format or version."""
import json
import pathlib

FORMAT, VERSION = "site-to-rhino/ortho", 1
UV_KEYS = ("a", "b", "c", "d", "e", "f")


class SidecarError(ValueError):
    """A sidecar this skill cannot use; the message says why in plain words."""


def read_sidecar(path):
    """{sidecar, image, layer, uv, width, height} from an ortho.json, or SidecarError. The picture must be there too."""
    path = pathlib.Path(path)
    if not path.is_file():
        raise SidecarError(f"no orthophoto sidecar at {path}")
    try:
        side = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise SidecarError(f"{path.name} is not readable JSON ({error})") from None
    if not isinstance(side, dict) or side.get("format") != FORMAT or side.get("version") != VERSION:
        got = (side.get("format"), side.get("version")) if isinstance(side, dict) else (None, None)
        raise SidecarError(f"{path.name} is format {got[0]!r} version {got[1]!r}; this skill reads only {FORMAT} version {VERSION}")
    if side.get("units") != "m":
        raise SidecarError(f"{path.name} gives its lengths in {side.get('units')!r}; the render's meshes are in metres ('m')")
    uv = side.get("uv")
    if not isinstance(uv, dict) or not all(isinstance(uv.get(k), (int, float)) and not isinstance(uv.get(k), bool) for k in UV_KEYS):
        raise SidecarError(f"{path.name} lacks its six numbers uv.a to uv.f")
    if not isinstance(side.get("layer"), str) or not side["layer"]:
        raise SidecarError(f"{path.name} names no layer")
    if not isinstance(side.get("image"), str) or not side["image"]:
        raise SidecarError(f"{path.name} names no picture")
    image = (path.parent / side["image"]).resolve()
    if not image.is_file():
        raise SidecarError(f"the picture {side['image']} that {path.name} names is not beside it ({image.parent})")
    return {"sidecar": str(path.resolve()), "image": str(image), "layer": side["layer"], "uv": {k: float(uv[k]) for k in UV_KEYS},
            "width": side.get("width"), "height": side.get("height")}


def on_layer(mesh_layer, layer):
    """Whether a mesh of mesh_3dm_layers.py lies on the sidecar's layer: its path, or its path with an object's own material
    after '@' (site-to-rhino bakes the terrain with a material of its own)."""
    return mesh_layer == layer or mesh_layer.startswith(layer + "@")


def uv_at(uv, x, y):
    """(u, v) of a point given in model metres: u = a*x + b*y + c, v = d*x + e*y + f."""
    return uv["a"] * x + uv["b"] * y + uv["c"], uv["d"] * x + uv["e"] * y + uv["f"]
