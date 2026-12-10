"""Mesh every visible Brep/Extrusion/SubD/Mesh of a Rhino file into one .npz per layer (metres), and its named views into views.json,
for a Blender base render (SKILL.md, step 2). Windowless Rhino (Rhino.Inside) in this process, from a local copy of the model.

    uv run --no-project --python 3.12 --with rhinoinside --with numpy python -X utf8 mesh_3dm_layers.py <file.3dm> <out folder>
        [--skip <text>,<text>] [--show <text>,<text>] [--terrain <text>,<text>] [--far <text>,<text>]

Needs Rhino 8 installed and licensed on this PC. render_rhino_views.py starts it; it is its own Rhino without a window, apart from
any Rhino a person has open, and it ends itself. Never stop it by process name.
Objects on hidden layers (or under a hidden parent) and hidden objects are left out, unless the layer path contains a --show text; any layer whose path contains a --skip text is left out. An object with its own material goes to "<layer>@<material>".
Breps are meshed per layer in one call (16 threads). A layer whose path starts with a --terrain text is terrain: meshed with
jagged seams and long faces (10 m edges), which is enough for a picture and many times faster on large trimmed surfaces; one
whose path also ends with a --far text more coarsely still (60 m edges). Without --terrain every layer is meshed fine: slow on a
large terrain, not wrong.
What is kept: positions and triangles, joined per layer, the layer's full path and colour, and the name of an object's own
material. What is not: texture coordinates (UVs), vertex normals and colours, a material's own colour or image textures, and
which object a face came from.
Out: <out>/<n>.npz (verts float32 Nx3 in metres, faces int32 Mx3), <out>/layers.json mapping n to the layer's full path and colour,
and <out>/views.json with every perspective named view (eye, target 100 m along the view, lens, aspect), keyed by its name.
Coordinates stay the file's own frame, only scaled from the file's units to metres. Block instances are exploded into their parts, each on its own
layer and material as Rhino draws it; a part on a layer that is off is left out.
The file is opened, not imported: an import can move a file's objects away from its saved views.
Success is the last line "done <n> s" with layers.json written: a Rhino plug-in loaded with the file can throw in its
finalizer at shutdown, and the process then ends with 127 after a good run."""
import atexit
import concurrent.futures
import json
import math
import os
import pathlib
import sys
import time

if len(sys.argv) < 3 or "--help" in sys.argv or "-h" in sys.argv:   # before Rhino is loaded: asking for help starts nothing
    print(__doc__)
    sys.exit(0 if len(sys.argv) > 1 and sys.argv[1] in ("--help", "-h") else 2)

import numpy as np  # noqa: E402


def release():
    """Stop windowless Rhino on the main thread after dropping the .NET objects Python holds; without it Python.NET's
    shutdown can crash or hang. Registered at start, so it runs before rhinoinside's own handler."""
    import gc
    import rhinoinside
    import System
    gc.collect()
    System.GC.Collect()
    System.GC.WaitForPendingFinalizers()
    gc.collect()
    core = getattr(rhinoinside, "__rhino_core", None)
    if core is not None:
        setattr(rhinoinside, "__rhino_core", None)
        core.Dispose()


def start_rhino():
    """Windowless Rhino in this process: RHINO_SYSTEM_DIR when set, else Rhino 8's System folder, else rhinoinside's own search."""
    import rhinoinside
    folder = os.environ.get("RHINO_SYSTEM_DIR") or "C:/Program Files/Rhino 8/System"
    if pathlib.Path(folder, "RhinoCommon.dll").exists():
        rhinoinside.load(folder)
    else:
        rhinoinside.load()
    atexit.register(release)


start_rhino()
import Rhino  # noqa: E402
import Rhino.Geometry as G  # noqa: E402
import System  # noqa: E402


def visible(doc, layer):
    while layer is not None:
        if not layer.IsVisible:
            return False
        layer = doc.Layers.FindId(layer.ParentLayerId) if layer.ParentLayerId != System.Guid.Empty else None
    return True


def terrain_params(edge_m, scale):
    p = G.MeshingParameters.FastRenderMesh
    p = G.MeshingParameters(p.Density) if hasattr(p, "Density") else G.MeshingParameters(0.0)
    p.JaggedSeams = True
    p.RefineGrid = False
    p.SimplePlanes = True
    p.MaximumEdgeLength = edge_m / scale
    p.GridAspectRatio = 0.0
    return p


def explode(obj):
    """Parts of a block instance with their attributes and transforms (nested blocks too)."""
    try:
        res = obj.Explode(True)
    except TypeError:
        res = obj.Explode(True, None, None, None)
    res = [r for r in res if r is not None and not isinstance(r, bool)]
    return list(res[0]), list(res[1]), list(res[-1])


def named_views(doc, scale):
    """Every perspective named view: eye and target (100 m along the view) in metres, Rhino's 35 mm lens length, and the
    view's width over height when it was saved (Rhino fits the 35 mm frame's 24 mm side to the shorter side)."""
    views = {}
    for i in range(doc.NamedViews.Count):
        v = doc.NamedViews[i]
        vp = v.Viewport
        if not vp.IsPerspectiveProjection:
            continue
        e, d = vp.CameraLocation, vp.CameraDirection
        n = math.sqrt(d.X ** 2 + d.Y ** 2 + d.Z ** 2)
        eye = [e.X * scale, e.Y * scale, e.Z * scale]
        ok, left, right, bottom, top, near, far = vp.GetFrustum()
        views[v.Name] = {"title": v.Name, "eye": [round(c, 3) for c in eye],
                         "target": [round(eye[k] + 100 * c / n, 3) for k, c in enumerate((d.X, d.Y, d.Z))],
                         "lens": round(vp.Camera35mmLensLength, 2), "aspect": round((right - left) / (top - bottom), 4)}
    return views


def main():
    src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    skip = sys.argv[sys.argv.index("--skip") + 1].split(",") if "--skip" in sys.argv else []
    show = sys.argv[sys.argv.index("--show") + 1].split(",") if "--show" in sys.argv else []
    terrain = tuple(sys.argv[sys.argv.index("--terrain") + 1].split(",")) if "--terrain" in sys.argv else ()
    distant = tuple(sys.argv[sys.argv.index("--far") + 1].split(",")) if "--far" in sys.argv else ()
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    doc = Rhino.RhinoDoc.OpenHeadless(str(src))
    if doc is None:
        sys.exit(f"could not open {src}")
    print("read", round(time.time() - t0), "s", flush=True)
    scale = Rhino.RhinoMath.UnitScale(doc.ModelUnitSystem, Rhino.UnitSystem.Meters)
    fine = G.MeshingParameters.FastRenderMesh
    near, far = terrain_params(10.0, scale), terrain_params(60.0, scale)
    breps, meshes, colors, shown = {}, {}, {}, {}
    every = Rhino.DocObjects.ObjectEnumeratorSettings()
    every.HiddenObjects = True  # objects on hidden layers too; visibility is decided below (--show)
    every.LockedObjects = True
    def path_of(attrs):
        """The mesh layer for an object's attributes, or None when its layer is off (or skipped) and not forced by --show."""
        li = attrs.LayerIndex
        if li not in shown:
            layer = doc.Layers[li]
            forced = any(s in layer.FullPath for s in show)
            shown[li] = (forced or visible(doc, layer)) and not any(s in layer.FullPath for s in skip)
        if not shown[li]:
            return None
        layer = doc.Layers[li]
        path = layer.FullPath
        if attrs.MaterialSource == Rhino.DocObjects.ObjectMaterialSource.MaterialFromObject and attrs.MaterialIndex >= 0:
            path += "@" + doc.Materials[attrs.MaterialIndex].Name  # an object's own material: kept apart from its layer's
        colors.setdefault(path, [layer.Color.R, layer.Color.G, layer.Color.B])
        return path

    for obj in doc.Objects.GetObjectList(every):
        if not obj.Attributes.Visible:
            continue
        path = path_of(obj.Attributes)
        if path is None:
            continue
        if isinstance(obj, Rhino.DocObjects.InstanceObject):
            # a block's parts keep their own layers and materials, as Rhino draws them; a part on a layer that is off is left out
            parts = []
            for o, attrs, xf in zip(*explode(obj)):
                own = path_of(attrs)
                if own is None or not attrs.Visible:
                    continue
                g = o.Geometry.Duplicate()
                g.Transform(xf)
                parts.append((own, g))
        else:
            parts = [(path, obj.Geometry)]
        for path, g in parts:
            if isinstance(g, G.Extrusion):
                g = g.ToBrep()
            if isinstance(g, G.SubD):
                g = G.Mesh.CreateFromSubD(g, 2)
            if isinstance(g, G.Brep):
                breps.setdefault(path, []).append(g)
            elif isinstance(g, G.Mesh):
                meshes.setdefault(path, []).append(g)
    print("collected", sum(map(len, breps.values())), "breps", round(time.time() - t0), "s", flush=True)
    index = {}
    for i, path in enumerate(sorted(set(breps) | set(meshes))):
        t1 = time.time()
        params = (far if distant and path.endswith(distant) else near) if terrain and path.startswith(terrain) else fine
        ms = list(meshes.get(path, []))
        if path in breps:
            with concurrent.futures.ThreadPoolExecutor(16) as pool:
                for made in pool.map(lambda b: G.Mesh.CreateFromBrep(b, params), breps[path]):
                    ms += [m for m in (made or []) if m is not None]
        if not ms:
            continue
        m = G.Mesh()
        m.Append(System.Array[G.Mesh](ms))
        m.Faces.ConvertQuadsToTriangles()
        v = np.array(list(m.Vertices.ToFloatArray()), dtype=np.float64).reshape(-1, 3) * scale
        f = np.array(list(m.Faces.ToIntArray(True)), dtype=np.int32).reshape(-1, 3)
        if len(f) == 0:
            continue
        np.savez_compressed(out / f"{i:03d}.npz", verts=v.astype(np.float32), faces=f)
        index[f"{i:03d}"] = {"layer": path, "color": colors[path], "faces": int(len(f))}
        print(i, path, len(f), round(time.time() - t1), "s", flush=True)
    views = named_views(doc, scale)
    (out / "views.json").write_text(json.dumps({"views": views}, ensure_ascii=False, indent=1), encoding="utf-8")
    print("views", ", ".join(views) or "none", flush=True)
    (out / "layers.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    print("done", round(time.time() - t0), "s", flush=True)  # the success mark: see the module note on the exit code
    doc.Dispose()


if __name__ == "__main__":
    main()
