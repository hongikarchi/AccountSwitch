"""Tests on a made-up office and a made-up house (make_example.py). No Rhino, no CAD program, nothing of an office's.

    uv run --no-project --python 3.13 --with ezdxf --with pythonnet --with shapely --with numpy --with fonttools --with pyyaml --with pytest \
        python -X utf8 -B -m pytest -q -p no:cacheprovider "<skill dir>/scripts/tests"

The round trip through DWG runs where the ACadSharp library is found: its path in ACADSHARP_DLL, or the NuGet cache.
"""
import copy
import hashlib
import os
import pathlib
import sys

import ezdxf
import pytest
import yaml

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import cad_views  # noqa: E402
import check_dwg  # noqa: E402
import dwg_to_dxf  # noqa: E402
import export_dwg  # noqa: E402
import make_example as ex  # noqa: E402
from office import Missing, Office, local  # noqa: E402

PROJECT = yaml.safe_load(ex.EXAMPLE.read_text(encoding="utf-8"))


@pytest.fixture
def office():
    return Office(ex.records(), copy.deepcopy(PROJECT))


def draw(office, name, lists, other=None):
    def prepare(layers, blocks):
        doc = export_dwg.template(office, ex.office(), other, layers, blocks[name])
        cad_views.populate(doc, office.files[name], lists, office)
        return doc
    return office.refuse(lists, prepare)


@pytest.fixture
def plan(office):
    return draw(office, "x-plan", ex.lists())


def test_a_record_is_chosen_by_its_form(office):
    assert office.of({"kind": "room", "sub": None})["block"] == "ROOM"
    assert office.of({"kind": "room", "sub": "9.9"})["block"] == "ROOM-AREA"
    assert office.dimstyle(office.of({"kind": "dim", "part": "dim-in"}), 110) == "DIM_100(I)"


def test_only_a_missing_tag_goes_on(office):
    office.parts["level-mark"][0]["missing"] = ["attributes.tag"]
    assert office.of({"kind": "level-mark"})["missing"] == ["attributes.tag"]
    office.parts["level-mark"][0]["missing"].append("attributes.from")
    with pytest.raises(Missing, match="attributes.from of level-mark"):
        office.of({"kind": "level-mark"})


def test_everything_missing_is_named_at_once_before_writing(office):
    office.parts["callout"][0]["missing"] = ["block"]
    office.parts["material"][0]["missing"] = ["pattern"]
    lists = ex.lists()
    lists["01"]["items"] += [{"kind": "callout", "layer": "text", "part": ""}, {"kind": "hatch", "layer": "new", "part": "earth"},
                             {"kind": "lines", "layer": "new", "part": "chimney", "rows": [], "pen": "cut", "dash": None}]
    del lists["02"]
    with pytest.raises(Missing) as told:
        office.refuse(lists)
    for word in ("callout", "pattern of material", "'chimney'", "sheet 02 of x-section has no list"):
        assert word in str(told.value)


def test_a_layer_without_its_values_stops(office):
    office.elements["wall"] = {"layer": "A-LATER"}
    assert draw(office, "x-plan", ex.lists()).layers.get("A-LATER").dxf.color == 6
    office.standard["addedLayers"]["A-LATER"] = {}
    with pytest.raises(Missing, match="A-LATER"):
        draw(office, "x-plan", ex.lists())
    other = ex.office()
    other.layers.add("A-LATER", color=5)
    doc = draw(office, "x-plan", ex.lists(), other)
    assert doc.layers.get("A-LATER").dxf.color == 5


def test_an_unfilled_attribute_stops(office):
    office.parts["grid-bubble"][0]["attributes"][0]["from"] = "value:something else"
    with pytest.raises(Missing, match="something else"):
        draw(office, "x-plan", ex.lists())


def test_two_alike_share_a_definition(plan):
    stools = [e for e in plan.modelspace().query("INSERT") if e.dxf.name.startswith("FUR-")]
    assert len(stools) == 2 and len({e.dxf.name for e in stools}) == 1
    assert (stools[0].dxf.rotation - stools[1].dxf.rotation) % 90 == pytest.approx(0)


def test_an_x_file_has_the_office_blocks_but_no_frame_and_no_unused_mark_of_ours(plan):
    assert "LEVEL" in plan.blocks
    assert all(name not in plan.blocks for name in ("FRAME", "DETAIL"))


def test_callout_uses_the_template_outline_and_plain_segments(office):
    section = draw(office, "x-section", ex.lists())
    msp = section.modelspace()
    (mark,) = msp.query('INSERT[name=="DETAIL"]')
    assert [(a.dxf.tag, a.dxf.text) for a in mark.attribs] == [("NAME", "나"), ("SHEET", "03")]
    assert mark.attribs[1].dxf.align_point - mark.dxf.insert == (8, -110, 0)
    (outline,) = msp.query('LWPOLYLINE[layer=="G-AREA"]')
    assert outline.closed and outline.dxf.linetype == "DETAIL-90"
    assert len(msp.query('LINE[layer=="G-MARK"]')) == 2 and not msp.query("LEADER")
    assert "BUBBLE" not in section.blocks


def test_material_bands_and_unchanged_greys(office, plan):
    (grey,) = plan.modelspace().query("HATCH")
    assert grey.dxf.solid_fill and grey.dxf.color == 253
    detail = draw(office, "x-detail", ex.lists()).modelspace()
    assert [(h.dxf.pattern_name, h.dxf.pattern_scale, h.dxf.pattern_angle, h.dxf.color) for h in detail.query('HATCH[layer=="A-MIX"]')] == [
        ("ANSI31", 0.5, 25, 256), ("ANSI32", 0.75, 0, 252), ("SOLID", 1, 0, 256)]
    assert len(detail.query('LWPOLYLINE[layer=="A-FILL"]')) == 2
    assert len(detail.query('LINE[linetype=="BATTING"]')) == 1 and not detail.query('HATCH[layer=="A-FILL"]')


def test_unsupported_entries_stop_together_even_with_complete_records(office):
    lists = ex.lists()
    items = lists["03"]["items"]
    next(r for r in items if r.get("k") == 5)["k"] = 12
    del next(r for r in items if r.get("material") == "batt")["line"]
    items.append({"kind": "unknown"})
    with pytest.raises(Missing) as told:
        office.refuse(lists)
    assert all(s in str(told.value) for s in ("mix at 1/12", "BATTING", "unknown entry"))


def test_inputs_are_not_replaced_with_fallback_patterns(office):
    office.parts["material"][0]["patterns"]["mix"][0]["hatch"][0]["pattern"] = "UNKNOWN"
    with pytest.raises(Missing, match="UNKNOWN"):
        office.refuse(ex.lists())


def test_missing_template_linetype_stops_before_writing(office):
    office.parts["callout"][0]["lines"]["area"]["scales"] = [48]
    with pytest.raises(Missing, match="DETAIL-48"):
        draw(office, "x-section", ex.lists())


def test_old_pen_and_view_entries_still_work():
    config = copy.deepcopy(PROJECT)
    config["pens"]["grey"] = "A-FAR"
    lists = ex.lists()
    for view in cad_views.views(lists["04"]):
        del view["name"]
    office = Office(ex.records(), config)
    plan = draw(office, "x-plan", lists)
    export_dwg.axes(plan, office, office.files["x-plan"], lists)
    assert {u.dxf.name for u in plan.ucs} == {"평면도", "1층 철거", "2층 철거"}
    assert len(plan.modelspace().query('LINE[layer=="A-FAR"]')) == 1


def test_a_section_mark_keeps_its_name_over_its_number(plan):
    (mark,) = [e for e in plan.modelspace().query("INSERT") if e.dxf.name == "SECTION"]
    name, sheet = mark.attribs
    assert mark.dxf.rotation == 180 and (name.dxf.text, sheet.dxf.text) == ("가", "02")
    assert name.dxf.align_point.y > mark.dxf.insert.y > sheet.dxf.align_point.y


def test_a_room_box_widens_to_its_name_and_the_format_is_written(plan):
    refs = {e.dxf.name: e for e in plan.modelspace().query("INSERT")}
    assert refs["ROOM"].dxf.xscale == 50 < refs["ROOM-AREA"].dxf.xscale
    assert refs["TITLE"].attribs[2].dxf.text.startswith("SCALE 1/")


def test_a_centred_word_starts_half_its_width_before_its_point(plan):
    fonts = cad_views.Fonts(plan)
    (word,) = [t for t in plan.modelspace().query("TEXT") if t.dxf.text == "가운데 글"]
    assert word.dxf.align_point.x - word.dxf.insert.x == pytest.approx(fonts.width("NOTE", "가운데 글", 150) / 2)
    assert word.dxf.align_point.y - word.dxf.insert.y == pytest.approx(75)


def test_leaders_are_leader_objects_with_their_heads(plan):
    leaders = plan.modelspace().query("LEADER")
    sizes = sorted(e.override().get("dimasz") for e in leaders)
    assert sizes == [90, 160] and not plan.modelspace().query("MTEXT MULTILEADER")


def test_a_font_is_found_by_its_family_inside_a_collection():
    if not os.path.exists(r"C:\Windows\Fonts\gulim.ttc"):
        pytest.skip("no Windows font collection")
    assert cad_views.find("Dotum.ttf", "Dotum") is not None


def test_this_pc_must_name_files_that_are_there(tmp_path):
    with pytest.raises(Missing, match="is missing"):
        local(tmp_path / "a.yaml")
    (tmp_path / "a.local.yaml").write_text("template: nowhere.dwg\nctb: nowhere.ctb\nacadsharp: nowhere.dll\n", encoding="utf-8")
    with pytest.raises(Missing, match="nowhere.dwg"):
        local(tmp_path / "a.yaml")


def library():
    cache = pathlib.Path.home() / ".nuget/packages/acadsharp"
    found = [os.environ["ACADSHARP_DLL"]] if "ACADSHARP_DLL" in os.environ else sorted(cache.glob("*/lib/net8.0/ACadSharp.dll"))
    return pathlib.Path(found[-1]) if found else None


@pytest.mark.skipif(library() is None, reason="no ACadSharp library on this PC")
def test_the_set_goes_out_as_dwg_and_is_never_written_over(tmp_path, monkeypatch):
    ex.write(tmp_path / "ex", library())
    project = str(tmp_path / "ex" / "office-dwg.yaml")
    given = ["--cad", str(tmp_path / "ex" / "cad.json"), "--lists", str(tmp_path / "ex" / "lists")]
    run = ["export", project, *given, "--out", str(tmp_path / "out"), "--work", str(tmp_path / "work"), "--date", "300101"]
    monkeypatch.setattr(sys, "argv", run)
    config = pathlib.Path(project)
    original = config.read_bytes()
    invalid = copy.deepcopy(PROJECT)
    invalid["frame"]["project"] = []
    config.write_text(yaml.safe_dump(invalid), encoding="utf-8")
    with pytest.raises(Missing, match="Stopped before writing"):
        export_dwg.main()
    assert not (tmp_path / "work").exists() and not (tmp_path / "out").exists()
    config.write_bytes(original)
    export_dwg.main()
    files = sorted(p.relative_to(tmp_path / "out").as_posix() for p in (tmp_path / "out").rglob("*.dwg"))
    assert files == ["xref/x-detail.dwg", "xref/x-plan.dwg", "xref/x-section.dwg", "보기도면(300101).dwg"]
    for path in (tmp_path / "out").rglob("*.dwg"):
        head = path.read_bytes()[:export_dwg.PAGE.stop]
        assert head[:6] == b"AC1027" and head[export_dwg.PAGE] == b"\x28\x00"          # ANSI_949
    readme = (tmp_path / "out" / "README.txt").read_text(encoding="utf-8-sig")
    assert hashlib.sha256((tmp_path / "ex" / "cad.json").read_bytes()).hexdigest() in readme
    assert PROJECT["readme"].strip() in readme and "먼 배경 / A-FAR" in readme
    monkeypatch.setattr(sys, "argv", ["check", project, *given, "--work", str(tmp_path / "work")])
    check_dwg.main()
    plan = ezdxf.readfile(tmp_path / "work/readback/xref/x-plan.dxf")
    assert {u.dxf.name for u in plan.ucs} == {"평면도", "아래층", "위층"}
    assert plan.ucs.get("위층").dxf.origin.x - plan.ucs.get("아래층").dxf.origin.x == pytest.approx(ex.records()["standard"]["cell"][0])
    converted = tmp_path / "comparison.dxf"
    monkeypatch.setattr(sys, "argv", ["convert", project, str(tmp_path / "out/xref/x-detail.dwg"), str(converted)])
    dwg_to_dxf.main()
    assert sorted(h.dxf.pattern_name for h in ezdxf.readfile(converted).modelspace().query("HATCH")) == ["ANSI31", "ANSI32", "SOLID"]
    with pytest.raises(SystemExit):
        dwg_to_dxf.main()
    before = {p: p.read_bytes() for p in (tmp_path / "out").rglob("*.dwg")}
    monkeypatch.setattr(sys, "argv", run)
    with pytest.raises(Missing, match="is not empty"):
        export_dwg.main()
    assert before == {p: p.read_bytes() for p in (tmp_path / "out").rglob("*.dwg")}
