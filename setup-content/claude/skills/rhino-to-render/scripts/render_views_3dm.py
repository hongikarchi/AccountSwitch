"""Base renders of named views from meshes made by mesh_3dm_layers.py, in Blender without a window (Cycles). Input for the
generator (SKILL.md, steps 2 and 5). render_rhino_views.py starts it; it runs only inside Blender.

    "<blender.exe>" -b --factory-startup --python-exit-code 1 --python render_views_3dm.py -- <mesh folder> <views.json> <out folder>
        [--only <id>,<id>] [--width 1920] [--samples 64] [--materials <yaml>] [--terrain <text>,<text>] [--aspect 3:2] [--passes all]
        [--el <lo>,<hi>] [--board <json>] [--blend <file.blend>] [--ortho <ortho.json> [--ortho-send yes]]
        [--walls <walls.json> [--walls-send yes]]

views.json is the mesh folder's own (the file's named views) or one written by hand. The picture keeps a view's aspect and Rhino's lens
rule (the 35 mm frame's 24 mm side on the shorter side); --aspect puts every view at one ratio (the one asked of the generator), the
height of a landscape view as in Rhino and its width widened or narrowed. Materials: the object's own Rhino material name, then --materials
lines (`- [<text in the layer path>, <kind>]`), then a last layer name that is a kind, then built-in Korean words from the layer's
last name up; a layer nothing matches is ground under a terrain path (--terrain adds the project's own texts), else a plain light
mass, and is printed. Kinds and words: render_rules.py. Sky is Nishita with the view's sun.
What reaches the scene from the Rhino model: one mesh object a layer (positions and triangles in metres) and the layer's path;
a rule with a colour source (`- [<text>, <kind>, object|layer|"user:<key>"]`) gives the kind's material the layer's colour or
each mesh's `object_color` as its base colour (a glass's tint), one material a colour, with no board picture; the kind is kept.
No texture coordinates and no image textures come from Rhino; the material board's pictures (--board) are laid by box
projection in metres (render_board.py).
--ortho lays the orthophoto of a site-to-rhino sidecar on every object of the sidecar's layer, placed by its six numbers
(render_ortho.py); the object keeps its kind, so the mask, depth and line pictures see one terrain. With --passes all and
without --ortho-send yes, <id>-<width>.png (the picture the generator steps send) is rendered without it and
<id>-<width>-ortho.png with it. <id>-<width>.json says which picture carries it.
--walls lays the photographs of a photo-to-rhino sidecar on their walls (render_walls.py) in the same manner; the picture with them is
<id>-<width>-photos.png. Every picture that shows one is marked (wall_sidecar.py), so that no generator step opens it.
Writes <out>/<id>/<id>-<width>.png and <out>/views_resolved.json (eye z after ground_eye; camera in metres and in the Rhino file's mm).
--passes all adds, from the same camera: <id>-mask.png (one flat colour a material group), <id>-depth.png (red = nearness, green =
elevation), <id>-line.png (black edges on white, from depth, normals and material borders) and <id>-inputs.json (the colours in the
picture and what they mean, the ranges). They tell a generator where things are; the base render alone lets it move them.
A view's `look` (sky, a sun lamp with its energy and colour, sky strength, exposure, AgX look, fog, haze) puts the air into the
render itself: a volume around the scene, thin everywhere and thicker below the fog's height, which the low sun lights."""
import json
import math
import pathlib
import sys

try:
    import bpy
except ImportError:   # outside Blender there is nothing to do but say how it is run
    print(__doc__)
    sys.exit(0 if "--help" in sys.argv or "-h" in sys.argv else 2)
import numpy as np
from mathutils import Vector

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill's folder
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))   # Blender does not put a script's folder on the path
from render_rules import (BUILT, GROUP_OF, GROUPS, KINDS, TERRAIN, colour_source, glass_tint, kind_for, linear, picture_size,  # noqa: E402
                          read_rules, sensor_fit)

argv = sys.argv[sys.argv.index("--") + 1:]
MESH, VIEWS, OUT = (pathlib.Path(a).resolve() for a in argv[:3])
opts = dict(zip(argv[3::2], argv[4::2]))
ONLY = opts["--only"].split(",") if "--only" in opts else None
WIDTH = int(opts.get("--width", 1920))
SAMPLES = int(opts.get("--samples", 64))
ASPECT = (lambda w, h: float(w) / float(h))(*opts["--aspect"].split(":")) if "--aspect" in opts else None  # every view at this ratio, Rhino's vertical view kept
PASSES = opts.get("--passes") == "all"
BLEND = opts.get("--blend")   # save the scene as rendered: meshes, materials, air, and one camera a view, pictures packed
BOARD = opts.get("--board")   # the project's agreed material board as JSON: [{kinds, image, size_m}], laid on the materials
EL = [float(v) for v in opts["--el"].split(",")] if "--el" in opts else None  # elevation range of the depth picture's green, metres
ORTHO = opts.get("--ortho")   # a site-to-rhino sidecar: its picture on the objects of its layer
ORTHO_SEND = opts.get("--ortho-send") == "yes"   # render.yaml allows the picture into what the generator steps send
WALLS = opts.get("--walls")   # a photo-to-rhino sidecar: photographs on walls, each on the layer of its own
WALLS_SEND = opts.get("--walls-send") == "yes"
SUN = [25, 200]  # [elevation, azimuth from north clockwise] for a view that names none
MATS = {}
COLOURED = {}  # (material key, sRGB) -> the kind's material with its base colour from the object (render_materials.yaml)
OWN = {}  # object name -> its own material, for ortho_shown
KIND_OF = {}  # material key per object name, for ground_z

RULES = read_rules(opts["--materials"]) if "--materials" in opts else []
TERRAIN_WORDS = TERRAIN + (tuple(opts["--terrain"].split(",")) if "--terrain" in opts else ())
DEFAULTED = []


def material_for(layer, rgb=None):
    """The kind's material, or with an sRGB `rgb` a copy of it whose base colour is that colour (a glass's tint), one a colour."""
    key, color, rough, metal, trans = kind_for(layer, RULES, TERRAIN_WORDS, DEFAULTED)
    if rgb is not None:
        rgb = tuple(int(c) for c in rgb)
        if (key, rgb) not in COLOURED:
            tint = glass_tint(rgb) if trans > 0 else linear(rgb)
            COLOURED[(key, rgb)] = new_material(f"{key}#{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}", key, tint, rough, metal, trans)
        return COLOURED[(key, rgb)]
    if key not in MATS:
        MATS[key] = new_material(key, key, color, rough, metal, trans)
    return MATS[key]


def new_material(name, key, color, rough, metal, trans):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Transmission Weight"].default_value = trans
    if key == "garden_top":
        two_tone(m, b.inputs["Base Color"], color, KINDS["stone"][1])
    if key == "screen":
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = 1.2
    if key == "lamp":
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = 12.0
    return m


def of_kind(key):
    """Every material of a kind: the plain one and its coloured copies."""
    return ([MATS[key]] if key in MATS else []) + [m for (k, _), m in COLOURED.items() if k == key]


def two_tone(mat, socket, top, rest):
    """Faces looking up take one colour, the others another."""
    nt = mat.node_tree
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    up = nt.nodes.new("ShaderNodeMath")
    up.operation = "GREATER_THAN"
    up.inputs[1].default_value = 0.7
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = (*rest, 1)
    mix.inputs["B"].default_value = (*top, 1)
    nt.links.new(geo.outputs["True Normal"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], up.inputs[0])
    nt.links.new(up.outputs[0], mix.inputs["Factor"])
    nt.links.new(mix.outputs["Result"], socket)


# ---------------- passes for a generator: mask, depth with elevation, lines ----------------

FLAT = {}


def flat_material(key):
    """An emission material: a group's mask colour, or `data` (distance, elevation) and `normal` for the measured pictures."""
    if key in FLAT:
        return FLAT[key]
    m = bpy.data.materials.new("flat_" + key)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    em = nt.nodes.new("ShaderNodeEmission")
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(em.outputs[0], out.inputs[0])
    if key == "data":
        cam = nt.nodes.new("ShaderNodeCameraData")
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        comb = nt.nodes.new("ShaderNodeCombineXYZ")
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        nt.links.new(cam.outputs["View Distance"], comb.inputs[0])
        nt.links.new(sep.outputs["Z"], comb.inputs[1])
        comb.inputs[2].default_value = 1.0  # marks a surface; the sky stays 0
        nt.links.new(comb.outputs[0], em.inputs["Color"])
    elif key == "normal":
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        add = nt.nodes.new("ShaderNodeVectorMath")
        add.operation = "MULTIPLY_ADD"
        add.inputs[1].default_value = (0.5, 0.5, 0.5)
        add.inputs[2].default_value = (0.5, 0.5, 0.5)
        nt.links.new(geo.outputs["True Normal"], add.inputs[0])
        nt.links.new(add.outputs[0], em.inputs["Color"])
    elif key == "garden_top":
        two_tone(m, em.inputs["Color"], linear(GROUPS["garden"][1]), linear(GROUPS["stone"][1]))
    else:
        em.inputs["Color"].default_value = (*linear(GROUPS[key][1]), 1)
    FLAT[key] = m
    return m


def read_pixels(path):
    """A picture as float rows (bottom row first), values as stored."""
    img = bpy.data.images.load(str(path))
    img.colorspace_settings.name = "Non-Color"
    w, h = img.size
    a = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(h, w, 4)[..., :3]


def write_png(path, rgb):
    h, w, _ = rgb.shape
    img = bpy.data.images.new("out", w, h, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    a = np.ones((h, w, 4), np.float32)
    a[..., :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(a.ravel())
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


def neighbours(a):
    """a against its right and its upper neighbour, edge rows repeated."""
    return np.concatenate([a[:, 1:], a[:, -1:]], 1), np.concatenate([a[1:], a[-1:]], 0)


def passes(sc, folder, vid):
    """Mask, depth with elevation, and lines of the view the scene's camera stands at."""
    objs = [o for o in sc.collection.objects if o.type == "MESH" and "kind" in o]
    kept = [o.data.materials[0] for o in objs]
    hidden = [o for o in sc.collection.all_objects if o.name in ("air", "sun") and not o.hide_render]
    for o in hidden:
        o.hide_render = True   # the measured pictures see through the air
    was = (sc.cycles.samples, sc.cycles.use_denoising, sc.view_settings.view_transform, sc.view_settings.exposure, sc.render.dither_intensity,
           sc.cycles.pixel_filter_type, sc.cycles.use_adaptive_sampling)
    sc.cycles.samples, sc.cycles.use_denoising, sc.view_settings.view_transform, sc.view_settings.exposure = 1, False, "Standard", 0.0
    sc.render.dither_intensity, sc.cycles.pixel_filter_type, sc.cycles.use_adaptive_sampling = 0.0, "BOX", False
    look_was, sc.view_settings.look = sc.view_settings.look, "None"   # a contrast look would shift the mask's colours off their values
    for n in sc.world.node_tree.nodes:
        if n.type == "BACKGROUND":
            n.inputs["Strength"].default_value = 0.0

    def shot(name, material_of, exr=False):
        for o in objs:
            o.data.materials[0] = material_of(o)
        sc.render.image_settings.file_format = "OPEN_EXR" if exr else "PNG"
        if exr:
            sc.render.image_settings.color_depth = "32"
        sc.render.filepath = str(folder / name)
        bpy.ops.render.render(write_still=True)
        return folder / name

    try:
        mask_file = shot(f"{vid}-mask.png", lambda o: flat_material("garden_top" if o["kind"] == "garden_top" else GROUP_OF.get(o["kind"], "concrete")))
        data_file = shot(f"{vid}-data.exr", lambda o: flat_material("data"), exr=True)
        normal_file = shot(f"{vid}-normal.exr", lambda o: flat_material("normal"), exr=True)
    finally:
        for o, m in zip(objs, kept):
            o.data.materials[0] = m
        for o in hidden:
            o.hide_render = False
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_depth = "8"
        sc.view_settings.look = look_was
        (sc.cycles.samples, sc.cycles.use_denoising, sc.view_settings.view_transform, sc.view_settings.exposure, sc.render.dither_intensity,
         sc.cycles.pixel_filter_type, sc.cycles.use_adaptive_sampling) = was
    mask, data, normal = read_pixels(mask_file), read_pixels(data_file), read_pixels(normal_file) * 2 - 1
    data_file.unlink()
    normal_file.unlink()
    solid = data[..., 2] > 0.5
    dist, elev = data[..., 0], data[..., 1]
    if not solid.any():
        return
    # depth picture: red = nearness (log scale between the nearest and farthest 1 %), green = elevation
    near, far = np.percentile(dist[solid], [1, 99])
    lo, hi = EL or [float(v) for v in np.percentile(elev[solid], [2, 98])]
    red = 1 - (np.log(np.clip(dist, near, far)) - math.log(near)) / max(math.log(far) - math.log(near), 1e-6)
    green = (np.clip(elev, lo, hi) - lo) / max(hi - lo, 1e-6)
    depth = np.zeros_like(mask)
    depth[..., 0], depth[..., 1] = np.where(solid, 0.08 + 0.92 * red, 0), np.where(solid, 0.08 + 0.92 * green, 0)
    write_png(folder / f"{vid}-depth.png", depth)
    # lines: a plane's inverse distance is linear across the picture, so its second difference is zero; a jump or a crease is not
    inv = np.where(solid, 1 / np.maximum(dist, 1e-3), 0)
    pad = np.pad(inv, 1, mode="edge")
    lap = np.abs(4 * inv - pad[1:-1, :-2] - pad[1:-1, 2:] - pad[:-2, 1:-1] - pad[2:, 1:-1]) / np.maximum(inv, 1e-9)
    edge = solid & (lap > 0.012)
    group = np.rint(mask * 255).astype(np.int32)
    code = group[..., 0] * 65536 + group[..., 1] * 256 + group[..., 2]
    for _ in range(2):   # two faces in one plane give a speckle of both colours: each pixel takes the middle of its 3 x 3
        q = np.pad(code, 1, mode="edge")
        h, w = code.shape
        code = np.median(np.stack([q[i:i + h, j:j + w] for i in range(3) for j in range(3)]), axis=0).astype(np.int32)
    write_png(folder / f"{vid}-mask.png", np.stack([code // 65536, code // 256 % 256, code % 256], -1) / 255.0)
    built = np.zeros(code.shape, bool)
    for g in BUILT:
        r, gr, b = GROUPS[g][1]
        built |= code == r * 65536 + gr * 256 + b
    for other in neighbours(code):
        edge |= code != other
    for other in neighbours(normal):
        edge |= built & ((normal * other).sum(-1) < 0.9)   # a crease sharper than about 25 degrees, on built things only
    for other in neighbours(solid):
        edge |= solid != other
    if sc.render.resolution_x >= 1600:   # two pixels wide at full size, so a line survives the generator's smaller picture
        e = np.pad(edge, 1)
        edge = e[1:-1, 1:-1] | e[1:-1, 2:] | e[2:, 1:-1]
    write_png(folder / f"{vid}-line.png", np.repeat((~edge)[..., None], 3, 2).astype(np.float32))
    legend = []
    for g, (name, rgb, means) in GROUPS.items():
        share = float((code == rgb[0] * 65536 + rgb[1] * 256 + rgb[2]).mean())
        if share > 0.001:
            legend.append({"group": g, "colour": name, "rgb": list(rgb), "means": means, "share": round(share, 4),
                           "kinds": sorted(k for k, group in GROUP_OF.items() if group == g)})
    (folder / f"{vid}-inputs.json").write_text(json.dumps({
        "mask": legend, "elevation_m": [round(lo, 1), round(hi, 1)], "distance_m": [round(float(near), 1), round(float(far), 1)]},
        ensure_ascii=False, indent=1), encoding="utf-8")
    print("passes", vid, ", ".join(f"{e['colour']} {e['share']:.1%}" for e in legend), flush=True)


def load_meshes():
    index = json.loads((MESH / "layers.json").read_text(encoding="utf-8"))
    for k, info in index.items():
        d = np.load(MESH / f"{k}.npz")
        v, f = d["verts"].astype(np.float32), d["faces"].astype(np.int32)
        me = bpy.data.meshes.new(info["layer"])
        me.vertices.add(len(v))
        me.vertices.foreach_set("co", v.ravel())
        me.loops.add(f.size)
        me.loops.foreach_set("vertex_index", f.ravel())
        me.polygons.add(len(f))
        me.polygons.foreach_set("loop_start", np.arange(0, f.size, 3, dtype=np.int32))
        me.update()
        me.validate()
        if kind_for(info["layer"], RULES, TERRAIN_WORDS)[0] == "skip":   # a layer the project leaves out of pictures (scale figures, guides)
            continue
        ob = bpy.data.objects.new(info["layer"], me)  # Blender cuts names at 63 bytes; the kind and the full path are kept on the object
        source = colour_source(info["layer"], RULES)   # a rule may take the base colour from the object, its layer or user text
        rgb = info.get("object_color") if source and source != "layer" else info.get("color") if source == "layer" else None
        mat = material_for(info["layer"], rgb)
        ob.data.materials.append(mat)
        ob["kind"] = kind_for(info["layer"], RULES, TERRAIN_WORDS)[0]
        OWN[ob.name] = mat
        ob["layer"] = info["layer"]
        bpy.context.scene.collection.objects.link(ob)
    if DEFAULTED:
        print("no word for these layers (terrain: forest, else plain mass):", "; ".join(DEFAULTED), flush=True)


def lay_ortho(path):
    """The sidecar's picture on every object of its layer, each keeping its kind. Returns {object name: picture material}."""
    from ortho_sidecar import SidecarError, on_layer, read_sidecar
    from render_ortho import ortho_material
    try:
        side = read_sidecar(path)
    except SidecarError as error:
        sys.exit(f"orthophoto: {error}")
    made, carried = {}, {}
    for ob in bpy.context.scene.collection.objects:
        if ob.type != "MESH" or "kind" not in ob or not on_layer(ob.get("layer", ""), side["layer"]):
            continue
        key, color, rough = kind_for(ob["layer"], RULES, TERRAIN_WORDS)[:3]
        if key not in made:
            made[key] = ortho_material(side, color, rough)
        ob.data.materials[0] = made[key]
        carried[ob.name] = made[key]
    if not carried:
        sys.exit(f"orthophoto: no object to carry it on layer {side['layer']} (the layer is empty, hidden, or left out of pictures)")
    print("ortho:", pathlib.Path(side["image"]).name, "on", ", ".join(sorted(carried)), flush=True)
    return carried


def ortho_shown(carried, on):
    """The picture on its objects, or each object's plain kind material in its place."""
    for name, mat in carried.items():
        ob = bpy.data.objects[name]
        ob.data.materials[0] = mat if on else OWN[name]


def lay_walls(path):
    """Each wall's photograph on the objects of its layer, over each object's own colour. Returns {object name: picture material}."""
    from ortho_sidecar import SidecarError, on_layer
    from render_walls import wall_material
    from wall_sidecar import read_walls
    try:
        walls = read_walls(path)["walls"]
    except SidecarError as error:
        sys.exit(f"walls: {error}")
    made, carried, empty = {}, {}, []
    for wall in walls:
        on = [ob for ob in bpy.context.scene.collection.objects if ob.type == "MESH" and "kind" in ob and on_layer(ob.get("layer", ""), wall["layer"])]
        for ob in on:
            plain = OWN[ob.name]
            if (wall["id"], plain.name) not in made:
                made[(wall["id"], plain.name)] = wall_material(wall, plain)
            ob.data.materials[0] = carried[ob.name] = made[(wall["id"], plain.name)]
        if not on:
            empty.append(wall["layer"])
    if empty:
        sys.exit("walls: no object to carry the photograph on " + ", ".join(empty))
    print("walls:", len(walls), "photograph(s) on", len(carried), "object(s)", flush=True)
    return carried


OVERHEAD = ("roof", "tree", "timber", "glass")  # material kinds one sees through or stands under


def ground_z(x, y):
    """The first surface one stands on under (x, y): roofs, trees and frame above are passed through."""
    dg = bpy.context.evaluated_depsgraph_get()
    z = 2000.0
    for _ in range(50):
        hit, loc, _, _, ob, _ = bpy.context.scene.ray_cast(dg, Vector((x, y, z)), Vector((0, 0, -1)))
        if not hit:
            return None
        if ob.get("kind") is not None and ob.get("kind") not in OVERHEAD:   # the air, a lamp or a placed tree is not ground
            return loc.z
        z = loc.z - 0.01
    return None


def sky(elev, azim, dusk, strength=None, look=None, lamp_on=False):
    w = bpy.context.scene.world or bpy.data.worlds.new("w")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    s = nt.nodes.new("ShaderNodeTexSky")
    for t in ("NISHITA", "SINGLE_SCATTERING", "MULTIPLE_SCATTERING"):
        try:
            s.sky_type = t
            break
        except TypeError:
            continue
    s.sun_elevation = math.radians(max(elev, -3))
    s.sun_rotation = math.radians(90 - azim)
    if look:
        for prop, key in (("air_density", "air"), ("aerosol_density", "aerosols"), ("ozone_density", "ozone")):
            if key in look.get("sky", {}) and hasattr(s, prop):
                setattr(s, prop, look["sky"][key])
        if "sky_strength" in look:
            strength = look["sky_strength"]
    if lamp_on:
        s.sun_disc = False   # the lamp is the sun; the sky only fills
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength if strength is not None else (3.0 if dusk else 0.3)
    o = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(s.outputs[0], bg.inputs[0])
    nt.links.new(bg.outputs[0], o.inputs[0])


def air(look, centre):
    """The scene's air as one volume: haze everywhere (a distance in metres at which things fade) and fog thick below a height,
    fading to nothing above it. Lit by the sun, so a low sun shows its direction in it. Hidden when the look has neither."""
    ob = bpy.data.objects.get("air")
    fog, haze = (look or {}).get("fog"), (look or {}).get("haze")
    if not fog and not haze:
        if ob:
            ob.hide_render = True
        return
    if ob is None:
        half, low, top = 3000.0, -200.0, 1200.0
        me = bpy.data.meshes.new("air")
        v = [(x, y, z) for z in (low, top) for x, y in ((-half, -half), (half, -half), (half, half), (-half, half))]
        me.from_pydata(v, [], [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
        m = bpy.data.materials.new("air")
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        vol = nt.nodes.new("ShaderNodeVolumeScatter")
        vol.inputs["Anisotropy"].default_value = 0.45
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        fade = nt.nodes.new("ShaderNodeMapRange")
        fade.name = "fade"
        fade.interpolation_type = "SMOOTHSTEP"
        add = nt.nodes.new("ShaderNodeMath")
        add.name = "haze"
        nt.links.new(nt.nodes.new("ShaderNodeNewGeometry").outputs["Position"], sep.inputs[0])
        nt.links.new(sep.outputs["Z"], fade.inputs["Value"])
        nt.links.new(fade.outputs[0], add.inputs[0])
        nt.links.new(add.outputs[0], vol.inputs["Density"])
        nt.links.new(vol.outputs[0], out.inputs["Volume"])
        me.materials.append(m)
        ob = bpy.data.objects.new("air", me)
        ob.visible_shadow = False
        bpy.context.scene.collection.objects.link(ob)
    ob.hide_render = False
    ob.location = (centre[0], centre[1], 0)
    nt = ob.data.materials[0].node_tree
    fade, add = nt.nodes["fade"], nt.nodes["haze"]
    z0 = (look or {}).get("z0", 0.0)
    low = z0 + (fog["low_z_m"] if fog else 0)
    fade.inputs["From Min"].default_value = low
    fade.inputs["From Max"].default_value = low + (fog["height_m"] if fog else 1)
    fade.inputs["To Min"].default_value = fog["density"] if fog else 0.0
    fade.inputs["To Max"].default_value = 0.0
    add.inputs[1].default_value = 1.0 / haze["distance_m"] if haze else 0.0
    nt.nodes["Volume Scatter"].inputs["Color"].default_value = (*(haze or {}).get("color", (1, 1, 1)), 1) if haze else (1, 1, 1, 1)


def lamp(elev, azim, look):
    """A sun lamp for a look that names its energy: direct light far stronger than the sky, so shade is deep."""
    ob = bpy.data.objects.get("sun")
    if not look or "sun_energy" not in look:
        if ob:
            ob.hide_render = True
        return False
    if ob is None:
        ob = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
        ob.data.angle = math.radians(1.5)
        ob.rotation_mode = "QUATERNION"
        bpy.context.scene.collection.objects.link(ob)
    ob.hide_render = False
    a, e = math.radians(azim), math.radians(elev)
    ob.rotation_quaternion = Vector((math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e))).to_track_quat("Z", "Y")
    ob.data.energy = look["sun_energy"] if elev > -1 else 0.0
    ob.data.color = look.get("sun_color", [1.0, 0.95, 0.88])
    return True


def glow(on):
    for key in ("glass", "wall"):
        for m in of_kind(key):
            b = m.node_tree.nodes["Principled BSDF"]
            b.inputs["Emission Color"].default_value = (1.0, 0.6, 0.28, 1)
            b.inputs["Emission Strength"].default_value = (1.5 if key == "glass" else 0.0) if on else 0.0


def save_blend(sc, cam, resolved):
    """The scene as a file a person can open: every view as its own camera (the render's one camera is removed), every picture
    packed, so the file stands alone. The Rhino model stays the source: the file is made again at the next render."""
    for vid, r in resolved.items():
        data = bpy.data.cameras.new(vid)
        data.clip_start, data.clip_end = 0.1, 20000
        data.sensor_fit = sensor_fit(r["aspect"])
        data.sensor_height = data.sensor_width = 24
        data.lens = r["lens"]
        ob = bpy.data.objects.new(vid, data)
        ob.location = Vector(r["eye_m"])
        ob.rotation_euler = (Vector(r["target_m"]) - ob.location).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(ob)
        if sc.camera is cam:
            sc.camera = ob
    bpy.data.objects.remove(cam)
    try:
        bpy.ops.file.pack_all()
    except RuntimeError as error:   # a picture that cannot be read stays a path
        print("pack:", error, flush=True)
    path = pathlib.Path(BLEND).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True, copy=True)
    print("saved", path.name, round(path.stat().st_size / 1e6), "MB", flush=True)


def main():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    load_meshes()
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for t in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = t
            prefs.get_devices()
            for d in prefs.devices:
                d.use = True
            sc.cycles.device = "GPU"
            break
        except Exception:
            continue
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    sc.view_settings.view_transform = "AgX"
    cam_data = bpy.data.cameras.new("cam")
    cam_data.clip_start, cam_data.clip_end = 0.1, 20000
    cam = bpy.data.objects.new("cam", cam_data)
    sc.collection.objects.link(cam)
    sc.camera = cam
    views = json.loads(VIEWS.read_text(encoding="utf-8"))["views"]
    if BOARD:
        from render_board import board_textures
        board_textures(json.loads(pathlib.Path(BOARD).read_text(encoding="utf-8")), MATS, material_for)
    carried = lay_ortho(ORTHO) if ORTHO else {}
    papered = lay_walls(WALLS) if WALLS else {}
    held = {**({} if ORTHO_SEND else carried), **({} if WALLS_SEND else papered)}   # what a generator step may not get
    apart = bool(held) and PASSES   # so the picture such a step sends is rendered without it
    resolved = {}
    for vid, v in views.items():
        x, y, z = v["eye"]
        if "ground_eye" in v:
            g = ground_z(x, y)
            if g is None:
                sys.exit(f"{vid}: ground_eye, and no surface to stand on under the eye at ({x:g}, {y:g}) m: move the eye over the model, or give the eye its own z")
            z = g + v["ground_eye"]
        tx, ty, tz = v["target"]
        aspect = ASPECT or v.get("aspect", 16 / 9)  # the view's width over height in Rhino when it was saved, unless --aspect
        resolved[vid] = {"title": v.get("title", vid), "lens": v["lens"], "aspect": aspect, "eye_m": [x, y, round(z, 3)], "target_m": [tx, ty, tz],
                         "eye_mm": [x * 1000, y * 1000, round(z * 1000)], "target_mm": [tx * 1000, ty * 1000, tz * 1000]}
        if ONLY and vid not in ONLY:
            continue
        sc.render.resolution_x, sc.render.resolution_y = picture_size(WIDTH, aspect)
        cam_data.sensor_fit = sensor_fit(aspect)   # Rhino's lens rule
        cam_data.sensor_height = cam_data.sensor_width = 24
        cam.location = Vector((x, y, z))
        cam.rotation_euler = (Vector((tx, ty, tz)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam_data.lens = v["lens"]
        look = v.get("look")
        sc.view_settings.exposure = v.get("exposure", (look or {}).get("exposure", 0.0))  # stops; a covered space needs more than open air
        try:
            sc.view_settings.look = (look or {}).get("look", "None")
        except TypeError:
            sc.view_settings.look = "None"
        sun = v.get("sun", SUN)
        sky(*sun, v.get("dusk", False), v.get("sky"), look, lamp(*sun, look))
        air(look, (tx, ty))
        glow(v.get("dusk", False))
        for m in of_kind("lamp"):   # lamps in the rooms: faint by day, the picture's light at dusk (a view's `lamps`)
            m.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = v.get("lamps", 12.0)
        folder = OUT / vid
        folder.mkdir(parents=True, exist_ok=True)
        record = {"picture": f"{vid}-{WIDTH}.png", "orthophoto": bool(carried) and (ORTHO_SEND or not apart), "orthophoto_picture": None,
                  "wall_pictures": bool(papered) and (WALLS_SEND or not apart), "picture_with_all": None}
        if apart:
            ortho_shown(held, False)
        sc.render.filepath = str(folder / record["picture"])
        bpy.ops.render.render(write_still=True)
        if apart:
            ortho_shown(held, True)
            record["picture_with_all"] = f"{vid}-{WIDTH}-{'photos' if papered else 'ortho'}.png"
            sc.render.filepath = str(folder / record["picture_with_all"])
            bpy.ops.render.render(write_still=True)
        elif carried or papered:
            record["picture_with_all"] = record["picture"]
        if carried:
            record["orthophoto_picture"] = record["picture_with_all"]
        if papered:
            from wall_sidecar import mark_png
            mark_png(folder / record["picture_with_all"])
            if record["wall_pictures"]:
                mark_png(folder / record["picture"])
        (folder / f"{vid}-{WIDTH}.json").write_text(json.dumps(record, indent=1), encoding="utf-8")
        print("rendered", vid, flush=True)
        if PASSES:
            passes(sc, folder, vid)
    if BLEND:
        save_blend(sc, cam, resolved)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "views_resolved.json").write_text(json.dumps(resolved, ensure_ascii=False, indent=1), encoding="utf-8")


main()
