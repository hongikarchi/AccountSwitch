"""Does the terrain's picture survive into Blender?  Run by Blender without a window, after rhino_check.py:

    "<blender>" -b --python blender_check.py -- <the --out folder of rhino_check.py>

It reads terrain.obj (the terrain as Rhino made it, metres from the anchor, with its texture coordinates) and
the sidecar ortho/ortho.json, and checks two ways of showing the picture:

  A  by the mesh's own texture coordinates and the picture named in the .mtl file. This holds when the path into
     Blender carries texture coordinates (OBJ, FBX, glTF, USD).
  B  from the sidecar alone, on a mesh that is nothing but vertices and faces: no texture coordinates, no
     material, named after its Rhino layer. This is what a per-layer vertex-and-face transfer delivers (the
     rhino-to-render skill's meshing step). picture_material() below is all a reader needs: a flat projection
     along Z by the sidecar's six numbers.

It renders both straight down (Cycles on the CPU, one sample, small) into the folder as blender_uv.png and
blender_world.png, compares them, and writes blender_check.json. No file of the user's is opened.
"""
import json
import os
import sys

import bpy


def picture_material(sidecar_path, shader="principled"):
    """A material that lays the sidecar's picture on a mesh by each point's own X and Y.

    The mesh must be in the model's frame, in metres (the sidecar's `units`), with no move or turn; it needs no
    texture coordinates. u = a*x + b*y + c and v = d*x + e*y + f are two dot products and two additions.
    Returns (the material, the sidecar as a dict); the sidecar's `layer` names the Rhino layer of the mesh.
    """
    with open(sidecar_path, encoding="utf-8") as f:
        side = json.load(f)
    if side.get("format") != "site-to-rhino/ortho" or side.get("version") != 1 or side.get("units") != "m":
        raise ValueError("not a site-to-rhino/ortho sidecar of version 1 in metres: %s" % sidecar_path)
    k = side["uv"]
    mat = bpy.data.materials.new("ortho " + side["layer"])
    if mat.node_tree is None:                           # before Blender 5 a new material has no nodes yet
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(os.path.join(os.path.dirname(os.path.abspath(sidecar_path)), side["image"]))
    tex.extension = "CLIP"                              # outside the picture: nothing, not a repeat of it
    coord = nt.nodes.new("ShaderNodeTexCoord")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    for axis, (kx, ky, k0) in (("X", (k["a"], k["b"], k["c"])), ("Y", (k["d"], k["e"], k["f"]))):
        dot = nt.nodes.new("ShaderNodeVectorMath")
        dot.operation = "DOT_PRODUCT"
        dot.inputs[1].default_value = (kx, ky, 0.0)
        nt.links.new(coord.outputs["Object"], dot.inputs[0])
        add = nt.nodes.new("ShaderNodeMath")
        add.operation = "ADD"
        add.inputs[1].default_value = k0
        nt.links.new(dot.outputs["Value"], add.inputs[0])
        nt.links.new(add.outputs["Value"], comb.inputs[axis])
    nt.links.new(comb.outputs["Vector"], tex.inputs["Vector"])
    outn = nt.nodes.new("ShaderNodeOutputMaterial")
    if shader == "emission":                            # the picture's own colours, for a comparison
        surf = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(tex.outputs["Color"], surf.inputs["Color"])
        nt.links.new(surf.outputs["Emission"], outn.inputs["Surface"])
    else:
        surf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        surf.inputs["Roughness"].default_value = 0.9
        nt.links.new(tex.outputs["Color"], surf.inputs["Base Color"])
        nt.links.new(surf.outputs["BSDF"], outn.inputs["Surface"])
    return mat, side


def main():
    out = os.path.abspath(sys.argv[sys.argv.index("--") + 1])
    skill = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if out == skill or out.startswith(skill + os.sep):
        sys.exit("the folder must lie outside the skill folder")
    result = {"blender": bpy.app.version_string, "checks": [], "failed": []}

    def check(label, cond, detail=""):
        print("   %s  %s%s" % ("OK  " if cond else "FAIL", label, ("   " + str(detail)) if detail != "" else ""))
        result["checks"].append({"label": label, "ok": bool(cond), "detail": str(detail)})
        if not cond:
            result["failed"].append(label)

    sidecar = os.path.join(out, "ortho", "ortho.json")
    with open(sidecar, encoding="utf-8") as f:
        meta = json.load(f)
    uv = meta["uv"]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=os.path.join(out, "terrain.obj"), forward_axis="Y", up_axis="Z")
    ob = [o for o in bpy.data.objects if o.type == "MESH"][0]
    me = ob.data

    print("\n[A] texture coordinates and the picture, as they came in")
    check("the mesh came in with a UV layer", len(me.uv_layers) == 1, [layer.name for layer in me.uv_layers])
    worst = 0.0
    for loop in me.loops:
        co = me.vertices[loop.vertex_index].co
        u, v = me.uv_layers[0].data[loop.index].uv
        worst = max(worst, abs(uv["a"] * co.x + uv["b"] * co.y + uv["c"] - u),
                    abs(uv["d"] * co.x + uv["e"] * co.y + uv["f"] - v))
    check("each UV is the six numbers applied to the vertex's place", worst < 1e-4, "worst %.2e" % worst)
    images = [n.image for m in me.materials if m and m.node_tree for n in m.node_tree.nodes
              if n.type == "TEX_IMAGE" and n.image]
    check("the material names the picture and Blender found it",
          len(images) == 1 and images[0].size[0] == meta["width"] and images[0].size[1] == meta["height"],
          [(i.filepath, tuple(i.size)) for i in images])

    by_uv = bpy.data.materials.new("ortho by uv")       # the same picture through the UV layer, unlit
    if by_uv.node_tree is None:
        by_uv.use_nodes = True
    nt = by_uv.node_tree
    nt.nodes.clear()
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = images[0] if images else bpy.data.images.load(os.path.join(out, "ortho", meta["image"]))
    tex.extension = "CLIP"
    emit = nt.nodes.new("ShaderNodeEmission")
    outn = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(nt.nodes.new("ShaderNodeTexCoord").outputs["UV"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Color"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], outn.inputs["Surface"])
    me.materials.clear()
    me.materials.append(by_uv)

    x0, y0 = min(v.co.x for v in me.vertices), min(v.co.y for v in me.vertices)
    x1, y1 = max(v.co.x for v in me.vertices), max(v.co.y for v in me.vertices)
    scene = bpy.context.scene
    cam = bpy.data.objects.new("down", bpy.data.cameras.new("down"))
    scene.collection.objects.link(cam)
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = max(x1 - x0, y1 - y0)
    cam.data.clip_end = 5000.0
    cam.location = ((x0 + x1) / 2.0, (y0 + y1) / 2.0, 1000.0)
    scene.camera = cam
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.view_settings.view_transform = "Standard"
    side_px = 384
    scene.render.resolution_x = side_px if x1 - x0 >= y1 - y0 else int(side_px * (x1 - x0) / (y1 - y0))
    scene.render.resolution_y = side_px if y1 - y0 >= x1 - x0 else int(side_px * (y1 - y0) / (x1 - x0))
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"

    def render(name):
        scene.render.filepath = os.path.join(out, name)
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(scene.render.filepath)
        img.colorspace_settings.name = "Non-Color"
        return list(img.pixels), img.size[0], img.size[1]

    def at(px, w, h, x, y):
        """The rendered colour (0 to 255) at a place given in metres."""
        col = min(w - 1, int((x - x0) / (x1 - x0) * w))
        row = min(h - 1, int((y - y0) / (y1 - y0) * h))
        k = (row * w + col) * 4
        return [int(round(c * 255)) for c in px[k:k + 3]]

    pa, w, h = render("blender_uv.png")

    print("\n[B] the same picture from the sidecar alone, on bare vertices and faces")
    bare_mesh = bpy.data.meshes.new(meta["layer"])
    bare_mesh.from_pydata([tuple(v.co) for v in me.vertices], [], [tuple(p.vertices) for p in me.polygons])
    bare = bpy.data.objects.new(meta["layer"], bare_mesh)
    scene.collection.objects.link(bare)
    ob.hide_render = True
    check("the bare mesh has no UV layer and no material, and carries its layer's name",
          len(bare_mesh.uv_layers) == 0 and len(bare_mesh.materials) == 0 and bare.name == meta["layer"], bare.name)
    mat, side = picture_material(sidecar, shader="emission")
    bpy.data.objects[side["layer"]].data.materials.append(mat)
    pb, _w, _h = render("blender_world.png")
    diff = sum(abs(a - b) for a, b in zip(pa, pb)) / len(pa) * 255.0
    check("both renders show the same picture", diff < 1.0, "mean difference %.3f of 255" % diff)
    far = max(abs(a - b) for a, b in zip(pa, pb)) * 255.0
    check("no pixel of the two differs by more than a shade", far < 8.0, "largest difference %.1f of 255" % far)

    # The made-up picture has the site's lot in yellow; its centre in model metres is where u and v say.
    with open(os.path.join(out, "check.json"), encoding="utf-8") as f:
        first = json.load(f)
    sx, sy = first.get("site_centre_m", [None, None])
    if sx is not None:
        for name, px in (("by UV", pa), ("from the sidecar", pb)):
            r, g, b = at(px, w, h, sx + 12.0, sy + 11.0)  # a spot on the lot beside its building
            check("the yellow lot is at the site's place, %s" % name, r > 200 and g > 170 and b < 140, (r, g, b))

    result["extent_m"] = [x0, y0, x1, y1]
    result["sidecar"] = {key: meta[key] for key in ("format", "version", "layer", "units", "image", "turn_deg")}
    with open(os.path.join(out, "blender_check.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print("\n" + "=" * 60)
    print("FAILED %d: %s" % (len(result["failed"]), result["failed"]) if result["failed"] else "all passed")
    sys.exit(1 if result["failed"] else 0)


if __name__ == "__main__":
    main()
