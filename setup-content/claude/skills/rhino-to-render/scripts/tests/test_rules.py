"""The render's rules that need no Blender: a layer's material kind, the mask groups, the picture's size and lens fit."""
import pytest

import render_rules as rr


def test_a_layer_gets_its_kind_from_its_own_material_then_rules_then_names_then_words():
    rules = [("site::court", "stonepave"), ("site", "rough")]
    assert rr.kind_for("building::skin@dark roof", rules)[0] == "roof"            # the object's own Rhino material name, by its last word
    assert rr.kind_for("site::court", rules)[0] == "stonepave"                     # the first rule whose text is in the path
    assert rr.kind_for("site::lawn", rules)[0] == "rough"                          # ... even where a later name would match
    assert rr.kind_for("building::glass")[0] == "glass"                            # a last name that is a kind
    assert rr.kind_for("building::wall")[0] == "wall"
    assert rr.kind_for("건물::세로 석재::목재")[0] == "timber"                         # words, from the last part up
    assert rr.kind_for("슬레이트 지붕 하부 목구조")[0] == "roof"                         # roof words before timber words
    assert rr.kind_for("외부::진입도로")[0] == "paving"                               # asphalt's material key
    assert rr.kind_for("외부::보도")[0] == "stonepave"


def test_a_layer_nothing_names_is_forest_under_terrain_else_a_plain_mass_and_is_reported():
    missed = []
    assert rr.kind_for("terrain::north", defaulted=missed) is rr.FOREST
    assert rr.kind_for("annex::part 3", defaulted=missed) is rr.MASS
    assert rr.kind_for("land::far", terrain=rr.TERRAIN + ("land",), defaulted=missed) is rr.FOREST   # the project's own terrain text
    assert missed == ["terrain::north", "annex::part 3", "land::far"]
    assert rr.kind_for("building::roof", defaulted=missed)[0] == "roof" and len(missed) == 3


def test_every_kind_has_a_material_and_every_material_but_three_a_mask_group():
    keys = {entry[0] for entry in rr.KINDS.values()}
    for kind, (key, colour, rough, metal, trans) in rr.KINDS.items():
        assert len(colour) == 3 and all(0 <= c <= 1 for c in colour) and 0 <= rough <= 1, kind
    # garden_top is two-tone in the mask; lamp, furniture, fabric and skip fall to the unnamed group (concrete) or are left out
    assert keys - set(rr.GROUP_OF) == {"garden_top", "lamp", "furniture", "fabric", "skip"}
    assert set(rr.GROUP_OF.values()) <= set(rr.GROUPS) and set(rr.BUILT) <= set(rr.GROUPS)
    colours = [rgb for _, rgb, _ in rr.GROUPS.values()]
    assert len(set(colours)) == len(colours)                                       # one flat colour a group
    for _, kind in rr.WORDS:
        assert kind in rr.KINDS
    for kind in rr.BY_MATERIAL.values():
        assert kind in rr.KINDS


def test_rules_are_read_line_by_line_and_an_unknown_kind_stops(project, tmp_path):
    rules = rr.read_rules(project / "render_materials.yaml")                      # the example: commented patterns are not rules
    assert rules == [("site::colour::painted", "mass", "object"), ("site::colour::banner", "wall", "layer"),
                     ("site::colour::tagged", "mass", "user:colour"), ("site::colour::tinted", "glass", "object"),
                     ("site::court", "stonepave", None), ("site::trees", "tree", None), ("site::figures", "skip", None), ("terrain", "rough", None)]
    assert rr.kind_for("site::figures", rules)[0] == "skip" and rr.kind_for("terrain", rules)[0] == "rough"
    odd = tmp_path / "rules.yaml"
    odd.write_text("- ['지붕 판', roof]\n  - [\"frame::rafters\", timber_frame]\nnot a rule\n", encoding="utf-8")
    assert rr.read_rules(odd) == [("지붕 판", "roof", None), ("frame::rafters", "timber_frame", None)]
    odd.write_text("- ['간판', mass, 'user:색 값']\n", encoding="utf-8")
    assert rr.read_rules(odd) == [("간판", "mass", "user:색 값")]                    # a user-text key may hold spaces and Korean
    odd.write_text('- ["wall", wall, paint]\n', encoding="utf-8")
    with pytest.raises(SystemExit, match="unknown colour source paint"):
        rr.read_rules(odd)
    odd.write_text('- ["roof", marble]\n', encoding="utf-8")
    with pytest.raises(SystemExit, match="unknown kind marble"):
        rr.read_rules(odd)


def test_picture_size_and_rhinos_lens_rule():
    assert rr.picture_size(1920, 1.5) == (1920, 1280) and rr.picture_size(960, 16 / 9) == (960, 540)
    assert rr.picture_size(1, 100) == (1, 1)
    # The 24 mm side of the 35 mm frame lies on the picture's shorter side: a landscape picture fits the sensor's height.
    assert rr.sensor_fit(1.5) == "VERTICAL" and rr.sensor_fit(1.0) == "VERTICAL" and rr.sensor_fit(2 / 3) == "HORIZONTAL"


def test_mask_colours_are_given_to_the_shader_as_linear_values():
    assert rr.linear((0, 255, 255)) == pytest.approx((0.0, 1.0, 1.0))
    assert rr.linear((128, 128, 128))[0] == pytest.approx(0.2158, abs=1e-3)
    assert rr.linear((10, 10, 10))[0] == pytest.approx(10 / 255 / 12.92)


def test_a_rule_can_take_the_base_colour_from_the_object_and_only_its_own_layers_do():
    rules = [("site::boxes", "mass", "object"), ("site::banner", "wall", "layer"), ("site::signs", "mass", "user:colour"),
             ("site", "rough", None)]
    assert rr.colour_source("site::boxes::a", rules) == "object" and rr.colour_source("site::banner", rules) == "layer"
    assert rr.colour_source("site::signs", rules) == "user:colour"
    assert rr.colour_source("site::lawn", rules) is None                            # its rule takes no colour
    assert rr.colour_source("building::wall", rules) is None                        # no rule decides it
    assert rr.colour_source("site::boxes@dark roof", rules) is None                 # its own material decides it, before the rules
    assert rr.kind_for("site::boxes::a", rules)[0] == "mass"                        # the kind is the rule's, as before


def test_a_colour_is_read_from_hex_or_three_numbers_and_glass_takes_it_as_a_tint():
    assert rr.parse_colour("#FF8000") == [255, 128, 0] and rr.parse_colour("ff8000") == [255, 128, 0]
    assert rr.parse_colour("40,90,220") == [40, 90, 220] and rr.parse_colour(" 40 90 220 ") == [40, 90, 220]
    for bad in (None, "", "red", "300,0,0", "1,2", "#12345"):
        assert rr.parse_colour(bad) is None, bad
    tint = rr.glass_tint((60, 170, 90))
    assert all(a * a == pytest.approx(b) for a, b in zip(tint, rr.linear((60, 170, 90))))   # two faces give the colour once
    assert rr.glass_tint((255, 255, 255)) == pytest.approx((1.0, 1.0, 1.0))


def test_only_rules_that_take_colour_from_the_object_or_user_text_split_the_meshes():
    plain = [("site::court", "stonepave", None), ("terrain", "rough", None)]
    assert rr.mesh_stamp(plain) == [] and rr.mesh_stamp(plain + [("banner", "wall", "layer")]) == []   # the layer colour needs no split
    split = plain + [("boxes", "mass", "object")]
    assert rr.mesh_stamp(split) == [list(r) for r in split]


def test_plastic_and_screen_come_by_a_rule_only(tmp_path):
    """Two kinds came later: a layer that happens to be called so in an older project is what it was before."""
    for name in rr.BY_RULE:
        assert name not in rr.KINDS
        assert rr.kind_for(f"building::{name}") == rr.MASS
        assert rr.kind_for(f"site@{name}") == rr.MASS
    rules = tmp_path / "render_materials.yaml"
    rules.write_text('- ["thing::plastic", plastic, "user:colour"]\n- ["thing::screen", screen]\n', encoding="utf-8")
    read = rr.read_rules(rules)
    assert rr.kind_for("thing::plastic::stool", read)[0] == "plastic" and rr.kind_for("thing::screen", read)[0] == "screen"
