"""Build a partner SketchUp model from a project's Rhino files using Rhino 8 and the SketchUp C API.

uv run --no-project --python 3.13 --with rhinoinside --with pythonnet --with numpy --with pillow python -X utf8 export_sketchup.py CONFIG.json OUTPUT.skp --sdk SKETCHUP_2025_DLL_FOLDER [--native-sdk SKETCHUP_2021_1_DLL_FOLDER]

CONFIG names the Rhino files (relative to its own folder) and the rules from layers to groups and tags (config-example/).
OUTPUT, its .zip and the README.txt beside it must not exist yet: nothing is overwritten.
"""
import argparse
import ctypes as C
import hashlib
import json
import multiprocessing
import os
import re
import sys
import zipfile
from collections import Counter, defaultdict

from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder

from sketchup_audit import audit
from sketchup_parts import COMPONENT_WORDS, ORGANIC, asset_name, classify, included, keeps_textures, rule_for
from sketchup_scenes import add_scenes, scene_names
from sketchup_winding import repair

RHINO = Path(r"C:\Program Files\Rhino 8")
R = G = None
Ref, Size, out = C.c_void_p, C.c_size_t, C.byref
Point = C.c_double * 3
UV = C.c_double * 2


def load_rhino():
    global R, G
    import rhinoinside
    rhinoinside.load(str(RHINO / "System"))
    import Rhino
    R, G = Rhino, Rhino.Geometry


class FacePaint(C.Structure):
    _fields_ = [("count", Size), ("uv", UV * 4), ("indices", Size * 4), ("material", Ref)]


def call(name, *args):
    result = getattr(su, "SU" + name)(*args)
    if result:
        raise RuntimeError(f"SU{name}: {result}")


def get(name, *args):
    target = Ref()
    call(name, *args, out(target))
    return target


def number(name, *args):
    value = Size()
    call(name, *args, out(value))
    return value.value


def count_state(entities):
    return tuple(number("EntitiesGetNum" + kind, entities) for kind in ("Groups", "Instances", "Faces"))


def provider(model):
    return get("OptionsManagerGetOptionsProviderByName", get("ModelGetOptionsManager", model), b"UnitsOptions")


def unit_option(model, name, value=None):
    typed = get("TypedValueCreate")
    p = provider(model)
    if value is not None:
        call("TypedValueSetInt32", typed, value)
        call("OptionsProviderSetValue", p, name, typed)
    call("OptionsProviderGetValue", p, name, out(typed))
    actual = C.c_int()
    call("TypedValueGetInt32", typed, out(actual))
    call("TypedValueRelease", out(typed))
    return actual.value


def outputs(path):
    return [path, path.with_suffix(".zip"), path.with_name("README.txt")]


def refuse_existing(path):
    """Never overwrite: a partner may already be editing an earlier delivery."""
    taken = [p for p in outputs(path) if p.exists()]
    if taken:
        raise SystemExit("Already there, choose a new name or folder: " + ", ".join(str(p) for p in taken))


def heaviness(size_mb, report, limit_mb, pictures_mb=0):
    """One line on the file's weight, and when heavy, which top-level parts hold the most faces."""
    line = f"{size_mb:.1f} MB"
    if size_mb < limit_mb:
        return line
    total = report["stored_faces"] or 1
    parts = ", ".join(f"{name} {n * 100 // total}%" for name, n in report["largest_stored_face_counts"][:4])
    return f"{line}, heavy (over {limit_mb} MB); stored faces are mostly in: {parts}; pictures {pictures_mb:.1f} MB"


class PendingPart:
    """Choose a group or component after counting placements of the part."""
    def __init__(self, name, role):
        self.name = name
        self.role = role
        self.label = name
        self.meshes = []
        self.edges = []
        self.placements = []
        self.entities = None
        self.keep_component = False
        # Assembly signatures also contain positive SDK pointers.
        self.value = -id(self)


class PartnerModel:
    def __init__(self, cfg, temp):
        self.model = get("ModelCreate")
        self.entities = get("ModelGetEntities", self.model)
        self.cfg = cfg
        self.temp = temp
        self.tags = {}
        self.materials = {}
        self.textures = {}
        self.audit = Counter()
        self.tag_counts = Counter()
        self.affected = Counter()
        self.unruled = Counter()
        self.groups = {(): self.entities}
        self.shapes = {}
        self.parts = []
        self.names = Counter()
        self.assemblies = {}
        self.image_keys = {}
        self.words = set(cfg.get("component_words", COMPONENT_WORDS))
        self.organic = cfg.get("organic", ORGANIC)
        self.mp = G.MeshingParameters.FastRenderMesh
        unit_option(self.model, b"LengthFormat", 0)
        unit_option(self.model, b"LengthUnit", 2)

    def tag(self, path):
        if path not in self.tags:
            tag = get("LayerCreate")
            call("LayerSetName", tag, path.encode())
            call("LayerSetVisibility", tag, path not in self.cfg.get("hidden_tags", []))
            call("ModelAddLayers", self.model, 1, out(tag))
            self.tags[path] = tag
        return self.tags[path]

    def material(self, at, layer, with_texture):
        by = R.DocObjects.ObjectMaterialSource
        i = at.MaterialIndex if at.MaterialSource == by.MaterialFromObject else layer.RenderMaterialIndex
        src = self.mats.get(i)
        color = src.DiffuseColor if src else at.ObjectColor if str(at.ColorSource) == "ColorFromObject" else layer.Color
        rgb = color.R, color.G, color.B
        name = src.Name if src else "Surface " + "%02x%02x%02x" % rgb
        name = (name or "Surface").replace("\\", " ").replace("/", " ")
        alpha = 1.0 - src.Transparency if src else 1.0
        texture = src.GetBitmapTexture() if src else None
        bitmap = Path(texture.FileName).name.lower() if texture else ""
        # A rule may leave a picture out, such as a survey photo on the terrain.
        file = self.embedded.get(bitmap) if with_texture else None
        if texture and file is None and with_texture:
            raise ValueError(f"Texture unavailable (embed it in the .3dm, or set textures: false): {bitmap}")
        if file is not None:
            if bitmap not in self.image_keys:
                from PIL import Image
                raw = self.temp / "source-image"
                if not file.SaveToFile(str(raw)):
                    raise RuntimeError("Cannot extract embedded bitmap")
                with Image.open(raw) as image:
                    pixels = image.convert("RGBA")
                    content = hashlib.sha256(str(pixels.size).encode() + pixels.tobytes()).digest()
                    if content not in self.textures:
                        target = self.temp / f"texture-{len(self.textures):04}.png"
                        pixels.info.clear()
                        pixels.save(target)
                        self.textures[content] = target
                self.image_keys[bitmap] = content
            target = self.textures[self.image_keys[bitmap]]
        else:
            target = None
        key = (None if target else rgb, round(alpha, 6), target)
        if key not in self.materials:
            mat = get("MaterialCreate")
            call("MaterialSetName", mat, name.encode())
            call("MaterialSetColor", mat, out((C.c_ubyte * 4)(*rgb, 255)))
            if alpha < 1:
                call("MaterialSetOpacity", mat, C.c_double(alpha))
                call("MaterialSetUseOpacity", mat, True)
            if file is not None:
                tex = Ref()
                call("TextureCreateFromFile", out(tex), str(target).encode(), C.c_double(1), C.c_double(1))
                call("TextureSetFileName", tex, target.name.encode())
                call("MaterialSetTexture", mat, tex)
            call("ModelAddMaterials", self.model, 1, out(mat))
            self.materials[key] = mat
        return self.materials[key], file is not None

    def add_file(self, key, path):
        self.key = key
        archive = R.FileIO.File3dm.Read(str(path.resolve()))
        if archive.Settings.ModelUnitSystem != R.UnitSystem.Millimeters:
            raise ValueError(f"Expected mm in {path.name}")
        self.layers = {l.Index: l for l in archive.AllLayers}
        self.mats = {m.MaterialIndex: m for m in archive.AllMaterials}
        self.embedded = {Path(f.Filename).name.lower(): f for f in archive.EmbeddedFiles}
        self.objects = {o.Id: o for o in archive.Objects}
        self.definitions = {d.Id: d for d in archive.AllInstanceDefinitions}
        self.built = {}
        members = {i for d in self.definitions.values() for i in d.GetObjectIds()}
        batches = defaultdict(list)
        self.image_keys.clear()
        for oid, obj in self.objects.items():
            at = obj.Attributes
            layer = self.layers[at.LayerIndex]
            if oid in members or not included(self.cfg, layer, at):
                continue
            z = obj.Geometry.GetBoundingBox(True).Center.Z
            placed = classify(self.cfg, key, layer.FullPath, at, z)
            if placed is None:
                if rule_for(self.cfg, key, layer.FullPath, at) is None:
                    self.unruled[f"{key}: {layer.FullPath}"] += 1
                continue
            groups, tag, assembly, name = placed
            self.textured = keeps_textures(self.cfg, key, layer.FullPath, at)
            part = self.object_part(obj, name)
            if part is None:
                continue
            if isinstance(part[0], PendingPart) and not assembly:
                tokens = set(name.split("-")) | set(layer.FullPath.lower().split("::"))
                part[0].keep_component |= bool(tokens & self.words)
            parent = self.container(groups)
            if assembly:
                batches[(groups, tag, assembly)].append((name, part))
            else:
                self.place(parent, part, tag)
        for (groups, tag, assembly), items in batches.items():
            name = items[0][0]
            parts = [part for _, part in items]
            anchor = parts[0][1][:3, 3].copy()
            relative = []
            for definition, xf, material in parts:
                local = xf.copy()
                local[:3, 3] -= anchor
                relative.append((definition, local, material))
            signature = (name, tuple(sorted((d.value, tuple(x.round(5).flat), m.value if m else 0)
                                            for d, x, m in relative)))
            if signature not in self.assemblies:
                definition, children = self.definition(name, "assembly")
                self.assemblies[signature] = definition
                for part in relative:
                    self.place(children, part)
            xf = np.eye(4)
            xf[:3, 3] = anchor
            self.place(self.container(groups), (self.assemblies[signature], xf, None), tag)
        print(key, dict(self.audit), flush=True)
        self.objects.clear()
        archive.Dispose()

    def container(self, names):
        if names not in self.groups:
            parent = self.container(names[:-1])
            group = get("GroupCreate")
            call("GroupSetName", group, names[-1].encode())
            top_tags = self.cfg.get("top_group_tags", {})
            if len(names) == 1 and names[0] in top_tags:
                call("DrawingElementSetLayer", group, self.tag(top_tags[names[0]]))
            call("EntitiesAddGroup", parent, group)
            self.groups[names] = get("GroupGetEntities", group)
        return self.groups[names]

    def pending_part(self, name, role):
        part = PendingPart(name, role)
        self.parts.append(part)
        return part

    def write_parts(self):
        # Materialize assemblies first. Their material partitions point
        # to these containers, whether the container becomes a group or a type.
        for part in sorted(self.parts, key=lambda p: p.role != "assembly"):
            placements = [(parent.entities if isinstance(parent, PendingPart) else parent, xf, mat, tag)
                          for parent, xf, mat, tag in part.placements]
            if len(placements) == 1 and not part.keep_component:
                parent, xf, mat, tag = placements[0]
                group = get("GroupCreate")
                call("GroupSetName", group, part.label.encode())
                packed = (C.c_double * 16)(*xf.ravel(order="F"))
                call("GroupSetTransform", group, out(packed))
                if tag:
                    call("DrawingElementSetLayer", group, self.tag(tag))
                if mat:
                    call("DrawingElementSetMaterial", group, mat)
                call("EntitiesAddGroup", parent, group)
                entities = get("GroupGetEntities", group)
            else:
                definition, entities = self.definition(part.name, part.role)
                for parent, xf, mat, tag in placements:
                    self.place(parent, (definition, xf, mat), tag)
            part.entities = entities
            for first, last in part.edges:
                edge = Ref()
                call("EdgeCreate", out(edge), out(first), out(last))
                call("EntitiesAddEdges", entities, 1, out(edge))
            for geometry in part.meshes:
                self.mesh(entities, *geometry)
            if part.role == "surface":
                if not number("EntitiesGetNumFaces", entities):
                    raise ValueError(f"Empty mesh: {part.name}")
                self.finish_faces(entities)
            part.meshes.clear()

    def definition(self, name, role):
        self.names[name] += 1
        suffix = "" if self.names[name] == 1 else f"-{self.names[name]}"
        definition = get("ComponentDefinitionCreate")
        call("ComponentDefinitionSetName", definition, (name + suffix).encode())
        call("ComponentDefinitionSetDescription", definition, role.encode())
        call("ModelAddComponentDefinitions", self.model, 1, out(definition))
        return definition, get("ComponentDefinitionGetEntities", definition)

    def place(self, parent, part, tag=None):
        definition, xf, material = part
        if isinstance(definition, PendingPart):
            definition.placements.append((parent, xf, material, tag))
            return
        inst = get("ComponentDefinitionCreateInstance", definition)
        packed = (C.c_double * 16)(*xf.ravel(order="F"))
        call("ComponentInstanceSetTransform", inst, out(packed))
        if tag:
            call("DrawingElementSetLayer", inst, self.tag(tag))
        if material:
            call("DrawingElementSetMaterial", inst, material)
        call("EntitiesAddInstance", parent, inst, None)

    def object_part(self, obj, name):
        g, at = obj.Geometry, obj.Attributes
        layer = self.layers[at.LayerIndex]
        path = layer.FullPath
        if isinstance(g, G.InstanceReferenceGeometry):
            did = g.ParentIdefId
            if did not in self.built:
                source = self.definitions[did]
                block_name = asset_name(source.Name)
                definition, members = self.definition(block_name, "archive-block")
                self.built[did] = definition
                for member in (self.objects[i] for i in source.GetObjectIds()):
                    part = self.object_part(member, block_name + "-part")
                    if part:
                        self.place(members, part)
            xf = np.array([[g.Xform[r, c] for c in range(4)] for r in range(4)])
            xf[:3, 3] /= 25.4
            self.audit["instances"] += 1
            return self.built[did], xf, None
        if isinstance(g, G.Curve):
            curve = g.ToPolyline(0.5, 0.08, 0, 0)
            definition = self.pending_part(name, "curve")
            definition.label = at.Name or name
            for i in range(curve.PointCount - 1):
                points = [Point(*(x / 25.4 for x in (p.X, p.Y, p.Z))) for p in (curve.Point(i), curve.Point(i + 1))]
                if points[0][:] != points[1][:]:
                    definition.edges.append(points)
            self.audit["curves"] += 1
            return definition, np.eye(4), None
        box = g.GetBoundingBox(True)
        center = box.Center
        origin = np.array([center.X, center.Y, center.Z])
        if isinstance(g, G.Extrusion):
            g = g.ToBrep()
        if isinstance(g, G.Brep):
            g = g.DuplicateBrep()
            g.Translate(-center.X, -center.Y, -center.Z)
            if g.SolidOrientation == G.BrepSolidOrientation.Inward:
                g.Flip()
            # Rhino meshes each face on its own, and SketchUp joins edges only within
            # one fill: unjoined, a solid falls apart and hides its reversed faces.
            joined = G.Mesh()
            for piece in G.Mesh.CreateFromBrep(g, self.mp):
                joined.Append(piece)
            meshes = [joined]
        elif isinstance(g, G.Mesh):
            meshes = [g]
        elif isinstance(g, G.SubD):
            meshes = [G.Mesh.CreateFromSubD(g, 2)]
        elif str(g.ObjectType) in ("Light", "Point", "TextDot", "Annotation", "Hatch", "PointSet"):
            self.affected[str(g.ObjectType)] += 1
            return
        else:
            raise ValueError(str(g.ObjectType))
        mat, textured = self.material(at, layer, self.textured)
        # The SketchUp kernel merges short edges. Model tiny parts in their own
        # scaled local frame, then restore their exact placement on the group.
        scale = 100 if box.Diagonal.Length < 25 else 1
        transform = np.eye(4)
        transform[:3, :3] = np.eye(3) / scale
        transform[:3, 3] = origin / 25.4
        digest = hashlib.sha256()
        geometry = []
        for mesh in meshes:
            if not mesh.Faces.Count:
                continue
            organic = re.search(self.organic, name + " " + path, re.I)
            if organic and not textured and mesh.Faces.Count > 1500:
                mesh = mesh.DuplicateMesh()
                # Preserve the boundary and each source material partition.
                mesh.Reduce(max(1000, mesh.Faces.Count // 3), False, 8, False)
            if mesh.IsClosed and mesh.SolidOrientation() == -1:
                mesh = mesh.DuplicateMesh()
                mesh.Flip(True, True, True)
            vertices = np.asarray(list(mesh.Vertices.ToFloatArray()), dtype="float64").reshape(-1, 3)
            vertices = (vertices if isinstance(g, G.Brep) else vertices - origin) / 25.4
            indices = np.asarray(list(mesh.Faces.ToIntArray(True)), dtype=np.int32).reshape(-1, 3)
            uv = list(mesh.TextureCoordinates) if textured else []
            # Within 0.01 mm. Include winding, topology and UVs in the identity.
            digest.update(np.round(vertices * 2540).astype("<i8").tobytes())
            digest.update(indices.tobytes())
            if uv:
                digest.update(np.array([(p.X, p.Y) for p in uv]).tobytes())
            geometry.append((vertices * scale, indices, uv))
        signature = (name, scale, mat.value if textured else None, digest.digest())
        if signature not in self.shapes:
            definition = self.pending_part(name, "surface")
            definition.label = at.Name or name
            definition.meshes = [(v, i, mat, uv) for v, i, uv in geometry]
            self.shapes[signature] = definition
        self.audit["surfaces"] += 1
        return self.shapes[signature], transform, mat

    def finish_faces(self, entities):
        flipped, conflicts = repair(sys.modules[__name__], entities)
        self.audit["flipped faces"] += flipped
        self.audit["winding conflicts"] += conflicts

    def mesh(self, entities, vertices, indices, mat, uv):
        gi = get("GeometryInputCreate")
        call("GeometryInputSetVertices", gi, len(vertices), Ref(vertices.ctypes.data))
        paint = FacePaint()
        paint.material = mat.value
        for tri in indices.tolist():
            if len(set(tri)) < 3:
                continue
            loop = get("LoopInputCreate")
            for i in tri:
                call("LoopInputAddVertexIndex", loop, i)
            idx = Size()
            call("GeometryInputAddFace", gi, out(loop), out(idx))
            if uv and len(uv) == len(vertices):
                paint.count = 3
                for n, i in enumerate(tri):
                    paint.indices[n] = i
                    paint.uv[n] = UV(uv[i].X, uv[i].Y)
                call("GeometryInputFaceSetFrontMaterial", gi, idx, out(paint))
                call("GeometryInputFaceSetBackMaterial", gi, idx, out(paint))
        call("EntitiesFill", entities, gi, True)
        call("GeometryInputRelease", out(gi))


def many(owner, kind, handle):
    total = number(owner + "GetNum" + kind, handle)
    if not total:
        return []
    data = (Ref * total)()
    actual = Size()
    call(owner + "Get" + kind, handle, total, data, out(actual))
    return [Ref(p) for p in data[:actual.value]]


def sdk_name(owner, handle, field="Name"):
    value = get("StringCreate")
    call(owner + "Get" + field, handle, out(value))
    buf = C.create_string_buffer(number("StringGetUTF8Length", value) + 1)
    used = Size()
    call("StringGetUTF8", value, len(buf), buf, out(used))
    call("StringRelease", out(value))
    return buf.value.decode()


def inspect_model(model, tags):
    placements = Counter()
    checked = set()

    default = get("ModelGetDefaultLayer", model).value

    def tag_of(item, inherited):
        tag = get("DrawingElementGetLayer", item).value
        return inherited if tag == default else tags[tag]

    def walk(container, base, inherited):
        for group in many("Entities", "Groups", container):
            contents = get("GroupGetEntities", group)
            tag = tag_of(group, inherited)
            packed = (C.c_double * 16)()
            call("GroupGetTransform", group, out(packed))
            xf = base @ np.array(packed).reshape(4, 4).T
            faces = number("EntitiesGetNumFaces", contents)
            if faces or number("EntitiesGetNumEdges", contents, True):
                kind = "surface" if faces else "curve"
                placements[tag, kind, tuple(xf.round(5).ravel(order="F"))] += 1
            else:
                walk(contents, xf, tag)
        for inst in many("Entities", "Instances", container):
            definition = get("ComponentInstanceGetDefinition", inst)
            tag = tag_of(inst, inherited)
            role = sdk_name("ComponentDefinition", definition, "Description")
            packed = (C.c_double * 16)()
            call("ComponentInstanceGetTransform", inst, out(packed))
            xf = base @ np.array(packed).reshape(4, 4).T
            if role == "assembly":
                walk(get("ComponentDefinitionGetEntities", definition), xf, tag)
                continue
            kind = "instance" if role == "archive-block" else role
            placements[tag, kind, tuple(xf.round(5).ravel(order="F"))] += 1
            if role == "archive-block" and definition.value not in checked:
                checked.add(definition.value)
                walk(get("ComponentDefinitionGetEntities", definition), np.eye(4), tags[default])
    walk(get("ModelGetEntities", model), np.eye(4), tags[default])
    return placements


def source_placements(cfg, models, default_tag):
    expected = Counter()
    for key, name in cfg["models"].items():
        archive = R.FileIO.File3dm.Read(str((models / name).resolve()))
        defs = {d.Id: d for d in archive.AllInstanceDefinitions}
        objects = {o.Id: o for o in archive.Objects}
        layers = {l.Index: l for l in archive.AllLayers}
        members = {oid for d in defs.values() for oid in d.GetObjectIds()}
        checked = set()

        def add(obj, tag):
            g = obj.Geometry
            xf = np.eye(4)
            if isinstance(g, G.InstanceReferenceGeometry):
                kind = "instance"
                did = g.ParentIdefId
                xf = np.array([[g.Xform[r, c] for c in range(4)] for r in range(4)])
                xf[:3, 3] /= 25.4
                if did not in checked:
                    checked.add(did)
                    for child in (objects[oid] for oid in defs[did].GetObjectIds()):
                        add(child, default_tag)
            elif isinstance(g, (G.Brep, G.Extrusion, G.Mesh, G.SubD)):
                kind = "surface"
                box = g.GetBoundingBox(True)
                xf[:3, 3] = np.array([box.Center.X, box.Center.Y, box.Center.Z]) / 25.4
                if box.Diagonal.Length < 25:
                    xf[:3, :3] /= 100
            elif isinstance(g, G.Curve):
                kind = "curve"
            else:
                return
            expected[tag, kind, tuple(xf.round(5).ravel(order="F"))] += 1

        for oid, obj in objects.items():
            layer = layers[obj.Attributes.LayerIndex]
            if oid not in members and included(cfg, layer, obj.Attributes):
                placed = classify(cfg, key, layer.FullPath, obj.Attributes,
                                  obj.Geometry.GetBoundingBox(True).Center.Z)
                if placed:
                    add(obj, placed[1] or default_tag)
        archive.Dispose()
    return expected


def compare_sources(model, cfg, models):
    tags = {layer.value: sdk_name("Layer", layer) for layer in many("Model", "Layers", model)}
    actual = inspect_model(model, tags)
    expected = source_placements(cfg, models, tags[get("ModelGetDefaultLayer", model).value])
    if actual != expected:
        raise ValueError(f"Placement mismatch, extra {(actual-expected).most_common(2)}, missing {(expected-actual).most_common(2)}")
    if unit_option(model, b"LengthUnit") != 2:
        raise ValueError("SketchUp display units differ from the Rhino sources")


def readme_text(cfg, report):
    notes = cfg.get("readme", {})
    descriptions = notes.get("tags", {})
    top = ", ".join(report["top_group_names"])
    text = [notes.get("title", "협력사 편집용 SketchUp 2021 모델"), "",
            "단위는 mm입니다. 원점은 Rhino 모델의 원점 그대로입니다.",
            f"개요(Outliner)에서 {top}를 펼치세요.",
            "가구와 반복 부재는 컴포넌트입니다.",
            "같은 정의를 편집하면 배치된 사본이 함께 바뀝니다. 하나만 바꿀 때는 고유하게 만들기를 사용하세요.",
            "", "태그"]
    for tag in report["tag_names"]:
        hidden = " (처음 열 때 숨김)" if tag in report["hidden_tags"] else ""
        text.append(f"{tag} — " + descriptions.get(tag, "기본 태그(Untagged). 면과 선에 적용") + hidden)
    if report["scenes"]:
        text += ["", "장면 탭에서 " + ", ".join(report["scenes"]) + "을 선택하세요."]
    floors = cfg.get("floors") or {}
    if floors.get("plans"):
        text.append(f"평면 장면은 해당 층 바닥에서 {floors['cut_above_mm']:,} mm 위를 수평으로 자릅니다.")
    text += ["", "ZIP에는 이 안내문과 같은 SKP가 들어 있습니다."]
    return "\n".join(text) + "\n"


def package(path, cfg, report):
    readme = path.with_name("README.txt")
    readme.write_text(readme_text(cfg, report), encoding="utf-8-sig")
    with zipfile.ZipFile(path.with_suffix(".zip"), "x", zipfile.ZIP_DEFLATED) as bundle:
        for item in (path, readme):
            bundle.write(item, item.name)


def problems(cfg, report):
    """What the saved file must hold, by the config; empty when it does."""
    found = []
    for key in ("top_faces", "top_loose_edges", "tagged_faces", "tagged_edges", "tagged_definition_members",
                "duplicate_material_appearances", "duplicate_material_names",
                "inconsistent_shared_edges", "negative_volume_sets"):
        if report[key]:
            found.append(f"{key} {report[key]}")
    if report["groups"] != report["named_groups"]:
        found.append(f"unnamed groups {report['groups'] - report['named_groups']}")
    if sorted(report["hidden_tags"]) != sorted(t for t in cfg.get("hidden_tags", []) if t in report["tag_names"]):
        found.append(f"hidden tags {report['hidden_tags']}")
    if report["scenes"] != scene_names(cfg):
        found.append(f"scenes {report['scenes']}")
    return found


def save_native_2021(sdk, source, target):
    # A separate process keeps the scene writer and the 2021 DLL dependencies apart.
    global su
    with os.add_dll_directory(str(sdk)):
        su = C.CDLL(str(sdk / "SketchUpAPI.dll"))
        su.SUInitialize()
        major, minor = Size(), Size()
        su.SUGetAPIVersion(out(major), out(minor))
        if (major.value, minor.value) != (9, 1):
            raise ValueError("Native output requires the SketchUp 2021.1 C API (9.1)")
        model = Ref()
        call("ModelCreateFromFile", out(model), str(source).encode())
        call("ModelSaveToFileWithVersion", model, str(target).encode(), 14)
        call("ModelRelease", out(model))
        su.SUTerminate()


def main():
    global su
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config", type=Path)
    ap.add_argument("output", type=Path)
    ap.add_argument("--sdk", type=Path, required=True, help="SketchUp SDK DLL directory (2025+ to write scenes, 2021.1+ to audit)")
    ap.add_argument("--native-sdk", type=Path, help="Finalize with the SketchUp 2021.1 DLL before verification")
    ap.add_argument("--audit-only", action="store_true", help="Report statistics from any saved SKP")
    ap.add_argument("--verify-only", action="store_true", help="Reopen the SKP and compare it to the Rhino files")
    args = ap.parse_args()
    cfg = json.loads(args.config.read_text("utf-8"))
    models = args.config.resolve().parent
    if not (args.verify_only or args.audit_only):
        refuse_existing(args.output)
    plugin = args.sdk.resolve()
    dll_path = os.add_dll_directory(str(plugin))
    su = C.CDLL(str(plugin / "SketchUpAPI.dll"))
    su.SUInitialize()
    load_rhino()
    if args.verify_only or args.audit_only:
        reopened = Ref()
        call("ModelCreateFromFile", out(reopened), str(args.output).encode())
        if args.verify_only:
            compare_sources(reopened, cfg, models)
        if args.audit_only:
            print(json.dumps(audit(sys.modules[__name__], reopened), ensure_ascii=False))
        call("ModelRelease", out(reopened))
        su.SUTerminate()
        return
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as scratch, TemporaryDirectory(dir=args.output.parent) as staging:
        draft = Path(staging).resolve() / args.output.name
        builder = PartnerModel(cfg, Path(scratch))
        for key, name in cfg["models"].items():
            builder.add_file(key, models / name)
        for layer, n in builder.unruled.items():
            print(f"left out, no rule for layer {layer} ({n} objects)", flush=True)
        builder.write_parts()
        root_counts = count_state(builder.entities)
        print("saving", root_counts, len(builder.tags), len(builder.materials), flush=True)
        add_scenes(sys.modules[__name__], builder.model, cfg)
        call("ModelSaveToFileWithVersion", builder.model, str(draft).encode(), 14)
        call("ModelRelease", out(builder.model))
        if args.native_sdk:
            target = draft.with_name("native.skp")
            proc = multiprocessing.get_context("spawn").Process(
                target=save_native_2021, args=(args.native_sdk.resolve(), draft, target))
            proc.start()
            proc.join()
            if proc.exitcode:
                raise RuntimeError("SketchUp 2021.1 could not finalize the file")
            target.replace(draft)
        reopened = Ref()
        call("ModelCreateFromFile", out(reopened), str(draft).encode())
        assert count_state(get("ModelGetEntities", reopened)) == root_counts
        assert number("ModelGetNumMaterials", reopened) == len(builder.materials)
        assert number("ModelGetNumLayers", reopened) == len(builder.tags) + 1
        assert unit_option(reopened, b"LengthUnit") == 2
        compare_sources(reopened, cfg, models)
        report = audit(sys.modules[__name__], reopened)
        call("ModelRelease", out(reopened))
        found = problems(cfg, report)
        if found:
            raise RuntimeError("Unexpected saved hierarchy, tags or scenes: " + "; ".join(found))
        print(json.dumps(report, ensure_ascii=False), flush=True)
        size_mb = draft.stat().st_size / 2**20
        pictures_mb = sum(p.stat().st_size for p in builder.textures.values()) / 2**20
        print("verified", root_counts, len(builder.tags), "tags", len(builder.materials), "materials",
              len(builder.textures), "pictures", "non-geometry", dict(builder.affected), flush=True)
        print("size", heaviness(size_mb, report, cfg.get("heavy_mb", 80), pictures_mb), flush=True)
        draft.rename(args.output)
        package(args.output, cfg, report)
    su.SUTerminate()
    dll_path.close()


if __name__ == "__main__":
    main()
