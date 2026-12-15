"""Tests on a made-up office and a made-up house (make_example.py). No Rhino, no CAD program, nothing of an office's.

    uv run --no-project --python 3.13 --with ezdxf --with pythonnet --with shapely --with numpy --with fonttools --with pyyaml --with pytest \
        python -X utf8 -B -m pytest -q -p no:cacheprovider "<skill dir>/scripts/tests"

The round trip through DWG runs where the ACadSharp library is found: its path in ACADSHARP_DLL, or the NuGet cache.
"""
import copy
import os
import pathlib
import sys

import pytest
import yaml

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import cad_views  # noqa: E402
import check_dwg  # noqa: E402
import export_dwg  # noqa: E402
import make_example as ex  # noqa: E402
from office import Missing, Office, local  # noqa: E402

PROJECT = yaml.safe_load(ex.EXAMPLE.read_text(encoding="utf-8"))


@pytest.fixture
def office():
    return Office(ex.records(), copy.deepcopy(PROJECT))


@pytest.fixture
def plan(office):
    """The plans' X file, as a drawing in memory."""
    lists = ex.lists()
    doc = export_dwg.template(office, ex.office(), None, office.refuse(lists))
    cad_views.populate(doc, office.files["x-plan"], lists, office)
    return doc


def test_a_record_is_chosen_by_its_form(office):
    assert office.of({"kind": "room", "sub": None})["block"] == "ROOM"
    assert office.of({"kind": "room", "sub": "9.9"})["block"] == "ROOM-AREA"
    assert office.dimstyle(office.of({"kind": "dim", "part": "dim-in"}), 110) == "DIM_100(I)"


def test_only_a_missing_tag_goes_on(office):
    assert office.of({"kind": "level-mark"})["missing"] == ["attributes.tag"]
    office.parts["level-mark"][0]["missing"].append("attributes.from")
    with pytest.raises(Missing, match="attributes.from of level-mark"):
        office.of({"kind": "level-mark"})


def test_everything_missing_is_named_at_once_before_writing(office):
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
    with pytest.raises(Missing, match="A-LATER"):
        export_dwg.template(office, ex.office(), None, office.refuse(ex.lists()))
    other = ex.office()
    other.layers.add("A-LATER", color=5)
    doc = export_dwg.template(office, ex.office(), other, office.refuse(ex.lists()))
    assert doc.layers.get("A-LATER").dxf.color == 5


def test_an_unfilled_attribute_stops(office):
    office.parts["grid-bubble"][0]["attributes"][0]["from"] = "value:something else"
    doc = export_dwg.template(office, ex.office(), None, set())
    with pytest.raises(Missing, match="something else"):
        cad_views.populate(doc, office.files["x-plan"], ex.lists(), office)


def test_two_alike_share_a_definition(plan):
    stools = [e for e in plan.modelspace().query("INSERT") if e.dxf.name.startswith("FUR-")]
    assert len(stools) == 2 and len({e.dxf.name for e in stools}) == 1
    assert (stools[0].dxf.rotation - stools[1].dxf.rotation) % 90 == pytest.approx(0)


def test_the_frames_stay_out_of_an_x_file(plan):
    assert "FRAME" not in plan.blocks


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
    export_dwg.main()
    files = sorted(p.relative_to(tmp_path / "out").as_posix() for p in (tmp_path / "out").rglob("*.dwg"))
    assert files == ["xref/x-detail.dwg", "xref/x-plan.dwg", "xref/x-section.dwg", "보기도면(300101).dwg"]
    for path in (tmp_path / "out").rglob("*.dwg"):
        head = path.read_bytes()[:export_dwg.PAGE.stop]
        assert head[:6] == b"AC1027" and head[export_dwg.PAGE] == b"\x28\x00"          # ANSI_949
    monkeypatch.setattr(sys, "argv", ["check", project, *given, "--work", str(tmp_path / "work"), "--ctb", str(tmp_path / "ex" / "office.ctb")])
    check_dwg.main()
    before = {p: p.read_bytes() for p in (tmp_path / "out").rglob("*.dwg")}
    monkeypatch.setattr(sys, "argv", run)
    with pytest.raises(Missing, match="is not empty"):
        export_dwg.main()
    assert before == {p: p.read_bytes() for p in (tmp_path / "out").rglob("*.dwg")}
