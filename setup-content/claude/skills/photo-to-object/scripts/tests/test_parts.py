"""The files and the placing, on made-up data and without Rhino:

uv run --no-project --with pytest python -X utf8 -B -m pytest -q -p no:cacheprovider "S/scripts/tests" """
import copy
import math
import os
import sys

import pytest

sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import make_example as ex                                # noqa: E402
import parts as pt                                       # noqa: E402

SOURCES = pt.check_sources(ex.SOURCES)


def thing(*parts, **more):
    return pt.read_object(dict(dict(object="t", size_mm=[100, 50, 80], size_source="size", source="front", parts=list(parts)), **more), SOURCES)


def box(**more):
    return dict(dict(shape="box", from_mm=[0, 0, 0], to_mm=[100, 50, 80]), **more)


def test_the_example_reads():
    for given in (ex.COOLER, ex.SHELF, ex.STOOL):
        got, notes = pt.read_object(copy.deepcopy(given), SOURCES)
        assert got["size"] == given["size_mm"] and notes == []
        for p in got["parts"]:
            assert p["source"] and (p["read"] or p["guessed"])
    assert len(pt.read_places(ex.PLACES, {"cooler", "shelf", "stool"}, SOURCES)) == 15


def test_every_value_is_read_or_guessed():
    p = thing(box(material="wood", round_mm=3, guessed=["round_mm"]))[0]["parts"][0]
    assert p["read"] == "from_mm, to_mm, material" and p["guessed"] == "round_mm, colour" and p["colour"] == pt.MATERIALS["wood"][1]
    assert thing(box(source="guess"))[0]["parts"][0]["read"] == ""


def test_what_nobody_saw_is_plain_or_it_is_told():
    assert thing(box(source="guess"))[1] == []
    assert "nobody saw" in thing(box(source="guess", round_mm=5))[1][0]
    assert "nobody saw" in thing(dict(shape="tube", path_mm=[[0, 0, 0], [0, 0, 9]], dia_mm=3, source="guess"))[1][0]


@pytest.mark.parametrize("part, more, says", [
    (box(), dict(size_source="guess"), "ask the user first"), (box(), dict(size_source=None), "ask the user first"),
    (box(), dict(size_mm=[100, 0, 80]), "length in millimetres"), (box(to_mm=[0, 50, 80]), {}, "to_mm lies behind"),
    (box(round_mm=25), {}, "does not fit"), (box(shape="cone"), {}, "shape is one of"), (box(dia_mm=3), {}, "unknown key dia_mm"),
    (box(material="gold"), {}, "material is one of"), (box(colour="red"), {}, "#RRGGBB"), (box(source="x9"), {}, "not in the list"),
    (box(repeat=dict(n=1, step_mm=[1, 0, 0])), {}, "repeat is"), (box(mirror="z"), {}, "mirror is"), (box(round_edges="left"), {}, "round_edges"),
    (dict(shape="plate", axis="z", outline_mm=[[0, 0], [1, 0]], span_mm=[0, 1]), {}, "three points"),
    (dict(shape="turned", centre_mm=[0, 0], profile_mm=[[5, 9], [5, 0]]), {}, "from the foot"),
    (dict(shape="cylinder", centre_mm=[0, 0], dia_mm=5, span_mm=[4, 4]), {}, "span_mm is")])
def test_a_wrong_file_stops_and_says_where(part, more, says):
    with pytest.raises(pt.Wrong, match=says):
        thing(part, **more)


def test_sources():
    for row, says in ((dict(id="a", kind="web", file="x"), "kind is one of"), (dict(id="a", kind="photo"), "needs a file"), (dict(id="a", kind="told"), "needs said"),
                      (dict(id="guess", kind="photo", file="x"), "id of its own")):
        with pytest.raises(pt.Wrong, match=says):
            pt.check_sources([row])


@pytest.mark.parametrize("bearing, way", [(0, (0, 1)), (90, (1, 0)), (180, (0, -1)), (215, (math.sin(math.radians(215)), math.cos(math.radians(215))))])
def test_the_front_looks_to_its_bearing(bearing, way):
    p = pt.read_places([dict(object="t", at_m=[3, 4, 0], faces_deg=bearing, source="size")], {"t"}, SOURCES)[0]
    a, b, *_ = pt.footprint(p, [1000, 600, 10])          # the two front corners
    mid = ((a[0] + b[0]) / 2 - 3, (a[1] + b[1]) / 2 - 4)
    assert mid == pytest.approx((0.3 * way[0], 0.3 * way[1]), abs=1e-9)
    assert math.dist(a, b) == pytest.approx(1.0)


def test_a_row_and_what_runs_into_what():
    rows = [dict(object="t", at_m=[0, 0, 0], to_m=[3, 0, 0], n=4, faces_deg=180, source="size")]
    got = pt.read_places(rows, {"t"}, SOURCES)
    assert [p["at"][0] for p in got] == pytest.approx([0, 1, 2, 3])
    assert not pt.clash(got[0], [1000, 500, 800], got[1], [1000, 500, 800])          # side by side
    assert pt.clash(got[0], [1010, 500, 800], got[1], [1010, 500, 800])
    over = dict(got[0], at=[0.2, 0, 0.8])
    assert not pt.clash(got[0], [1000, 500, 800], over, [100, 100, 100]) and pt.clash(got[0], [1000, 500, 801 + 5], over, [100, 100, 100])
    turned = dict(got[0], at=[0.85, 0.55, 0], turn=math.radians(45))                 # their boxes meet, they do not
    assert not pt.clash(got[0], [1000, 500, 800], turned, [600, 200, 800])
    with pytest.raises(pt.Wrong, match="no such object"):
        pt.read_places([dict(object="x")], {"t"}, SOURCES)
    with pytest.raises(pt.Wrong, match="faces_deg is missing"):
        pt.read_places([dict(object="t", at_m=[0, 0, 0], source="size")], {"t"}, SOURCES)
