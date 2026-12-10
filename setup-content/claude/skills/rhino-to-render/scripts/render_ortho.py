"""The orthophoto laid on the terrain of a scene of render_views_3dm.py (SKILL.md, The orthophoto on the terrain). Runs inside
Blender.

The mesh carries no texture coordinates; the picture is placed by each point's own X and Y in object coordinates (the
model's frame, metres, no move or turn) with the sidecar's six numbers, a flat projection along Z. Outside the picture the
terrain keeps the flat colour of its kind."""
import bpy


def ortho_material(side, color, roughness):
    """A material for the sidecar's layer: the picture where u and v fall inside 0..1, the kind's colour around it."""
    mat = bpy.data.materials.new("ortho " + side["layer"])
    if mat.node_tree is None:   # before Blender 5 a new material has no nodes yet
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(side["image"], check_existing=True)
    tex.extension = "CLIP"   # outside the picture: transparent, so the kind's colour shows, not a repeat of the picture
    coord = nt.nodes.new("ShaderNodeTexCoord")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    k = side["uv"]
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
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = (*color, 1)
    nt.links.new(tex.outputs["Alpha"], mix.inputs["Factor"])
    nt.links.new(tex.outputs["Color"], mix.inputs["B"])
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat
