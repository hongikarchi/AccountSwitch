"""Made-up layers and objects. Neither Rhino nor SketchUp is started; the last test loads the SketchUp library only when
the environment variable SKETCHUP_SDK names its folder."""
import ctypes as C
import json
import os
import pathlib
import sys
import types

import numpy as np
import pytest

SKILL = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(SKILL / "scripts"))
sys.dont_write_bytecode = True

import export_sketchup as ex
import sketchup_parts as parts
from sketchup_scenes import scene_names
from sketchup_winding import repair

CFG = json.loads((SKILL / "config-example" / "sketchup.json").read_text("utf-8"))


class At:
    Visible = True

    def __init__(self, name="", **user):
        self.Name, self.user = name, user

    def GetUserString(self, key):
        return self.user.get(key)


def test_rules_give_group_tag_and_type():
    assert parts.classify(CFG, "building", "existing::structure::slab", At(), 3500) == (
        ("Existing kept", "2F", "structure"), "Existing", None, "slab")
    assert parts.classify(CFG, "building", "existing::envelope::removed", At(), 100)[:2] == (
        ("Demolished", "1F", "envelope"), "Demolition")
    assert parts.classify(CFG, "building", "interior::doors", At(part="door leaf"), 100)[3] == "door-leaf"
    assert parts.classify(CFG, "building", "existing::envelope::frame", At(opening="w1"), 100)[2] == "w1"


def test_rule_order_model_and_missing_rule():
    assert parts.classify(CFG, "site", "site::terrain", At())[0] == ("Site", "Ground")
    assert not parts.keeps_textures(CFG, "site", "site::terrain", At())
    assert parts.classify(CFG, "building", "site::terrain", At()) is None
    assert parts.classify({"rules": [{"skip": True}]}, "any", "a::b", At()) is None


def test_rule_without_tag_is_named():
    with pytest.raises(ValueError, match="needs a group and a tag"):
        parts.classify({"rules": [{"layer": "new::*", "group": ["New"]}]}, "any", "new::roof", At())


def test_floor_from_words_then_height():
    assert parts.floor_of(CFG, "table 3F", None, 0) == "3F"
    assert parts.floor_of(CFG, "table", "2F", 0) == "2F"
    assert parts.floor_of(CFG, "slab", None, 3400) == "2F"
    assert parts.floor_of(CFG, "pit", None, -2000) == "1F"
    assert parts.floor_of({}, "slab 2F", None, 3400) is None


def test_names():
    assert parts.slug("건물 벽_A") == "건물-벽-a"
    assert parts.asset_name("assets/chair-oak-full.glb") == "chair-oak"


def test_skipped_and_hidden():
    layer = types.SimpleNamespace(FullPath="existing::grid", IsVisible=True)
    assert not parts.included(CFG, layer, At())
    layer.FullPath, layer.IsVisible = "new::roof", False
    assert parts.included(CFG, layer, At())
    assert not parts.included({"visible_only": True}, layer, At())


@pytest.mark.parametrize("name", ["house.skp", "house.zip", "README.txt"])
def test_never_overwrites(tmp_path, name):
    ex.refuse_existing(tmp_path / "house.skp")
    (tmp_path / name).write_text("a partner's copy")
    with pytest.raises(SystemExit, match="Already there"):
        ex.refuse_existing(tmp_path / "house.skp")


def test_heavy_file_names_its_weight():
    report = {"stored_faces": 1000, "largest_stored_face_counts": [("Site", 900), ("wall", 100)]}
    assert ex.heaviness(12, report, 80) == "12.0 MB"
    assert "heavy (over 80 MB); stored faces are mostly in: Site 90%, wall 10%" in ex.heaviness(95, report, 80)


def test_problems_name_what_is_wrong():
    good = dict.fromkeys(("top_faces", "top_loose_edges", "tagged_faces", "tagged_edges", "tagged_definition_members",
                          "duplicate_material_appearances", "duplicate_material_names", "inconsistent_shared_edges",
                          "negative_volume_sets"), 0)
    good |= {"groups": 3, "named_groups": 3, "tag_names": ["Demolition"], "hidden_tags": ["Demolition"], "scenes": scene_names(CFG)}
    assert scene_names(CFG) == ["Front", "Aerial", "1F plan", "2F plan", "3F plan"]
    assert ex.problems(CFG, good) == []
    assert ex.problems(CFG, good | {"negative_volume_sets": 2, "hidden_tags": []}) == ["negative_volume_sets 2", "hidden tags []"]


@pytest.mark.skipif("SKETCHUP_SDK" not in os.environ, reason="SKETCHUP_SDK does not name a folder with SketchUpAPI.dll")
@pytest.mark.parametrize("turned", [range(12), [3], []])
def test_turned_faces_are_repaired(turned):
    sdk = os.environ["SKETCHUP_SDK"]
    os.add_dll_directory(sdk)
    ex.su = C.CDLL(os.path.join(sdk, "SketchUpAPI.dll"))
    ex.su.SUInitialize()
    model = ex.get("ModelCreate")
    entities = ex.get("ModelGetEntities", model)
    paint = ex.get("MaterialCreate")
    ex.call("ModelAddMaterials", model, 1, C.byref(paint))
    corners = np.array([(x, y, z) for z in (0, 40) for x, y in ((0, 0), (40, 0), (40, 40), (0, 40))], dtype=float)
    quads = ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))
    faces = [t for a, b, c, d in quads for t in ((a, b, c), (a, c, d))]
    for i in turned:
        faces[i] = faces[i][::-1]
    ex.PartnerModel.mesh(None, entities, corners, np.array(faces), paint, [])
    assert repair(ex, entities) == (len(turned), 0)
    assert repair(ex, entities) == (0, 0)
