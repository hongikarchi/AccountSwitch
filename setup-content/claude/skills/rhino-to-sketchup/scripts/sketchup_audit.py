"""Measure the saved SketchUp model with the C SDK. Count stored geometry once per definition."""
import ctypes as C
import hashlib
from collections import Counter


def audit(api, model):
    call, get, number, many = api.call, api.get, api.number, api.many
    out, Ref, Size = C.byref, C.c_void_p, C.c_size_t
    root = get("ModelGetEntities", model)
    default_tag = get("ModelGetDefaultLayer", model).value
    tags = {}
    hidden = []
    for tag in many("Model", "Layers", model):
        name = api.sdk_name("Layer", tag)
        tags[tag.value] = name
        visible = C.c_bool()
        call("LayerGetVisibility", tag, out(visible))
        if not visible.value:
            hidden.append(name)

    materials = many("Model", "Materials", model)
    names, recipes, textures = Counter(), Counter(), Counter()
    for mat in materials:
        names[api.sdk_name("Material", mat)] += 1
        color = (C.c_ubyte * 4)()
        opacity = C.c_double()
        call("MaterialGetColor", mat, out(color))
        call("MaterialGetOpacity", mat, out(opacity))
        mode = C.c_int()
        call("MaterialGetType", mat, out(mode))
        digest = None
        if mode.value in (1, 2):
            texture = get("MaterialGetTexture", mat)
            image = get("ImageRepCreate")
            call("TextureGetImageRep", texture, out(image))
            byte_count, bits = Size(), Size()
            call("ImageRepGetDataSize", image, out(byte_count), out(bits))
            width, height = Size(), Size()
            call("ImageRepGetPixelDimensions", image, out(width), out(height))
            if not width.value or not height.value or not byte_count.value:
                raise ValueError("Unreadable texture in " + api.sdk_name("Material", mat))
            pixels = (C.c_ubyte * byte_count.value)()
            call("ImageRepGetData", image, byte_count, pixels)
            digest = (width.value, height.value, bits.value, hashlib.sha256(pixels).hexdigest())
            textures[digest] += 1
            call("ImageRepRelease", out(image))
        recipes[(tuple(color), round(opacity.value, 8), mode.value, digest)] += 1

    definitions = many("Model", "ComponentDefinitions", model)
    def_names = {d.value: api.sdk_name("ComponentDefinition", d) for d in definitions}
    refs, loads, totals = Counter(), Counter(), Counter()
    winding_errors = Counter()
    group_paths = []
    top_group_names = Counter()
    bounds = {}
    axes = {}
    frame = get("ModelGetAxes", model)
    for prop in ("Origin", "XAxis", "YAxis", "ZAxis"):
        vec = (C.c_double * 3)()
        call("AxesGet" + prop, frame, out(vec))
        axes[prop] = [round(v * (25.4 if prop == "Origin" else 1), 5) for v in vec]

    def record_bounds(kind, item):
        box = (C.c_double * 6)()
        call("DrawingElementGetBoundingBox", item, out(box))
        if kind not in bounds:
            bounds[kind] = list(box)
        else:
            old = bounds[kind]
            for i in range(6):
                old[i] = (min if i < 3 else max)(old[i], box[i])

    def walk(container, path=(), in_def=False, bucket="root"):
        faces = many("Entities", "Faces", container)
        edge_count = number("EntitiesGetNumEdges", container, False)
        totals["stored_faces"] += len(faces)
        totals["stored_edges"] += edge_count
        loads[bucket] += len(faces)
        signed_volume_times_three = 0.0
        for face in faces:
            if get("DrawingElementGetLayer", face).value != default_tag:
                totals["tagged_faces"] += 1
            plane = (C.c_double * 4)()
            area = C.c_double()
            call("FaceGetPlane", face, out(plane))
            call("FaceGetArea", face, out(area))
            signed_volume_times_three -= plane[3] * area.value

        edges = (Ref * edge_count)()
        count = Size()
        closed = bool(faces)
        if edge_count:
            call("EntitiesGetEdges", container, False, edge_count, edges, out(count))
        partners = (Ref * 2)()
        reversed_a, reversed_b = C.c_bool(), C.c_bool()
        for ptr in edges[:count.value]:
            edge = Ref(ptr)
            if get("DrawingElementGetLayer", edge).value != default_tag:
                totals["tagged_edges"] += 1
            attached = number("EdgeGetNumFaces", edge)
            if attached != 2:
                closed = False
                continue
            call("EdgeGetFaces", edge, 2, partners, out(count))
            call("EdgeReversedInFace", edge, Ref(partners[0]), out(reversed_a))
            call("EdgeReversedInFace", edge, Ref(partners[1]), out(reversed_b))
            if reversed_a.value == reversed_b.value:
                totals["inconsistent_shared_edges"] += 1
                winding_errors[bucket] += 1
        if closed:
            totals["closed_face_sets"] += 1
            if signed_volume_times_three < -1e-10:
                totals["negative_volume_sets"] += 1

        for kind in ("Groups", "Instances"):
            for item in many("Entities", kind, container):
                totals[kind.lower()] += 1
                tag_id = get("DrawingElementGetLayer", item).value
                tag = tags[tag_id]
                if in_def and tag_id != default_tag:
                    totals["tagged_definition_members"] += 1
                if not in_def and not path:
                    record_bounds("model", item)
                if kind == "Instances":
                    definition = get("ComponentInstanceGetDefinition", item)
                    refs[definition.value] += 1
                else:
                    name = api.sdk_name("Group", item)
                    totals["named_groups"] += int(bool(name))
                    if not in_def and not path:
                        top_group_names[name] += 1
                    contents = get("GroupGetEntities", item)
                    if (name and not in_def and len(group_paths) < 100 and len(path) < 4
                            and not faces and (number("EntitiesGetNumGroups", contents)
                                               or number("EntitiesGetNumInstances", contents))):
                        group_paths.append("/".join((*path, name)))
                    walk(contents, (*path, name), in_def,
                         bucket if in_def else (name or tag) if not path else bucket)

    walk(root)
    for d in definitions:
        walk(get("ComponentDefinitionGetEntities", d), in_def=True, bucket=def_names[d.value])

    scenes = many("Model", "Scenes", model)
    return {
        "unit_code": api.unit_option(model, b"LengthUnit"), "axes": axes,
        "bounds_mm": {k: [round(v * 25.4) for v in box] for k, box in bounds.items()},
        "tags": len(tags), "tag_names": list(tags.values()), "hidden_tags": hidden,
        "materials": len(materials), "unnamed_materials": names[""],
        "duplicate_material_names": sum(n - 1 for n in names.values()),
        "duplicate_material_appearances": sum(n - 1 for n in recipes.values()),
        "textured_materials": sum(textures.values()), "unique_texture_images": len(textures),
        "top_faces": number("EntitiesGetNumFaces", root),
        "top_loose_edges": number("EntitiesGetNumEdges", root, True),
        "top_instances": number("EntitiesGetNumInstances", root),
        "top_groups": number("EntitiesGetNumGroups", root), "top_group_names": dict(top_group_names),
        "hierarchy_sample": group_paths, "definitions": len(definitions),
        "reused_definitions": sum(n > 1 for n in refs.values()),
        "largest_stored_face_counts": loads.most_common(12),
        "largest_winding_error_counts": winding_errors.most_common(8),
        "tagged_definition_members": totals["tagged_definition_members"],
        "scenes": [api.sdk_name("Scene", scene) for scene in scenes],
        "root_section_planes": number("EntitiesGetNumSectionPlanes", root),
        **{k: totals[k] for k in ("stored_faces", "stored_edges", "groups", "instances", "named_groups",
                                  "tagged_faces", "tagged_edges", "inconsistent_shared_edges",
                                  "closed_face_sets", "negative_volume_sets")},
    }
