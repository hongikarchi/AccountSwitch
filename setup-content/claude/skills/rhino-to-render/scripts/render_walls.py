"""Photographs laid on walls of a scene of render_views_3dm.py (SKILL.md, Photographs on walls). Runs inside Blender.

A mesh carries no texture coordinates; the picture is placed by each point's own place in object coordinates (the model's
frame, metres). It shows only on faces that look the wall's way and only where the picture is not see-through; everywhere else
(reveals, what was covered, what the photograph did not reach) the wall keeps its colour."""
import bpy

from wall_sidecar import uv_numbers

FACES = 0.95   # cosine: a face turned further than this from the wall takes no picture


def wall_material(wall, plain):
    """The picture of one wall over the colour and the roughness of the plain material it stands in for."""
    was = plain.node_tree.nodes["Principled BSDF"].inputs
    mat = bpy.data.materials.new("wall picture " + wall["id"])
    if mat.node_tree is None:   # before Blender 5 a new material has no nodes yet
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    coord = nt.nodes.new("ShaderNodeTexCoord")
    comb = nt.nodes.new("ShaderNodeCombineXYZ")

    def dot(socket, vector, add=None):
        node = nt.nodes.new("ShaderNodeVectorMath")
        node.operation = "DOT_PRODUCT"
        node.inputs[1].default_value = vector
        nt.links.new(socket, node.inputs[0])
        if add is None:
            return node.outputs["Value"]
        return math_node("ADD", node.outputs["Value"], add)

    def math_node(operation, a, b):
        node = nt.nodes.new("ShaderNodeMath")
        node.operation = operation
        nt.links.new(a, node.inputs[0])
        if isinstance(b, (int, float)):
            node.inputs[1].default_value = b
        else:
            nt.links.new(b, node.inputs[1])
        return node.outputs["Value"]

    for axis, (x, y, z, k) in zip("XY", uv_numbers(wall)):
        nt.links.new(dot(coord.outputs["Object"], (x, y, z), k), comb.inputs[axis])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(wall["image"], check_existing=True)
    tex.extension = "CLIP"
    nt.links.new(comb.outputs["Vector"], tex.inputs["Vector"])
    size = sum(c * c for c in wall["normal"]) ** 0.5
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    front = math_node("GREATER_THAN", dot(geo.outputs["True Normal"], tuple(c / size for c in wall["normal"])), FACES)
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs["A"].default_value = tuple(was["Base Color"].default_value)
    nt.links.new(math_node("MULTIPLY", tex.outputs["Alpha"], front), mix.inputs["Factor"])
    nt.links.new(tex.outputs["Color"], mix.inputs["B"])
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = was["Roughness"].default_value
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat
