"""The project's material board laid on a scene of render_views_3dm.py (SKILL.md, steps 3 and 5). Runs inside Blender.

Textures are laid by box projection in metres, so a mesh needs no unwrap and no texture coordinates."""
import pathlib

import bpy


def board_textures(board, mats, make):
    """The project's material board on the scene's materials: each entry's picture, box-projected at its real size, as colour and
    as relief (a bump from the picture's own light and dark). An entry's kinds name the materials it covers; a material fed by a
    two-tone mix (a platform: top planted, sides stone) takes the picture on its sides."""
    done = []
    for entry in board:
        image = pathlib.Path(entry["image"])
        if not image.exists():
            continue
        for kind in entry["kinds"]:
            mat = mats.get(kind)
            if mat is None:
                continue
            nt = mat.node_tree
            bsdf = nt.nodes.get("Principled BSDF")
            coord = nt.nodes.new("ShaderNodeTexCoord")
            mapping = nt.nodes.new("ShaderNodeMapping")
            mapping.inputs["Scale"].default_value = (1 / entry["size_m"],) * 3
            nt.links.new(coord.outputs["Object"], mapping.inputs["Vector"])
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = bpy.data.images.load(str(image), check_existing=True)
            tex.projection = "BOX"
            tex.projection_blend = 0.15
            nt.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
            socket = bsdf.inputs["Base Color"]
            mix = socket.links[0].from_node if socket.is_linked else None
            if mix is not None and mix.type == "MIX" and mix.inputs["Factor"].is_linked:   # two-tone (a platform): the picture on its sides
                socket = mix.inputs["A"]
            for link in list(socket.links):
                nt.links.remove(link)
            nt.links.new(tex.outputs["Color"], socket)
            bump = nt.nodes.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = entry.get("relief", 0.35)
            bump.inputs["Distance"].default_value = 0.02
            nt.links.new(tex.outputs["Color"], bump.inputs["Height"])
            for link in list(bsdf.inputs["Normal"].links):
                nt.links.remove(link)
            nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
            done.append(kind)
    print("board: textures on", ", ".join(done), flush=True)
