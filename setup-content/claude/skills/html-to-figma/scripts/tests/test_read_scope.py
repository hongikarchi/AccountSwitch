"""Tests for the scope of read.js (issue #197): by default it goes inside only the frames of this run (uploads.json) and
reads the page's other top-level layers without going inside; `read-js --hashes` also hashes their insides, as every read
did before. Nothing here calls Figma.

  uv run --no-project --with beautifulsoup4 --with pytest python -X utf8 -B -m pytest -p no:cacheprovider "<skill dir>/scripts/tests"

A page of many frames is made up from the real page of the fixtures: its hand-drawn frame and the six uploaded frames,
plus copies of those six as frames a person made earlier. The stand-in (fake-figma.mjs) counts the layers each script's
findAll calls go through, which is what makes a read slow in Figma.
"""
import copy
import json
import os
import pathlib
import shutil
import subprocess
import sys

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))
sys.path.insert(0, str(TESTS))

import html_to_figma as H  # noqa: E402
from test_html_to_figma import FIX, NODE, SITE, SKETCH, chain, fixture, run  # noqa: E402

needs_node = pytest.mark.skipif(not NODE, reason="Node is not installed")
COPIES = 13   # 13 copies of the six frames: 78 frames of a person's, 85 top-level layers in all


@pytest.fixture
def site(tmp_path):
    shutil.copytree(SITE, tmp_path / "site")
    return tmp_path / "site"


def measured(canvas_file, *scripts):
    """(returns, [{visited, ms}] per script) of the scripts run on the stand-in."""
    got = subprocess.run([NODE, str(TESTS / "fake-figma.mjs"), str(canvas_file), *map(str, scripts)],
                         capture_output=True, text=True, encoding="utf-8", env={**os.environ, "FAKE_FIGMA_STATS": "1"})
    assert got.returncode == 0, got.stderr
    return json.loads(got.stdout), json.loads(got.stderr)


def size(n):
    return 1 + sum(size(c) for c in n.get("children", []))


def many_frames(tmp_path):
    """The fixtures' page with COPIES copies of its six uploaded frames below it, each with ids of its own."""
    canvas = fixture("canvas.json")
    kids = canvas["pages"][0]["children"]
    run_ids = {f["node"] for f in fixture("uploads.json")["frames"]}
    ours = [n for n in kids if n["id"] in run_ids]

    def moved(n, k, dx, dy):
        a, b = n["id"].split(":")
        c = {**n, "id": f"{1000 + k}{int(a):03d}:{b}", "abs": [n["abs"][0] + dx, n["abs"][1] + dy, *n["abs"][2:]]}
        c.pop("x", None)
        c.pop("y", None)
        if n.get("children"):
            c["children"] = [moved(x, k, dx, dy) for x in n["children"]]
        return c

    for k in range(COPIES):
        for i, n in enumerate(ours):
            kids.append({**moved(n, k * len(ours) + i, 0, 3000 + k * 1500), "name": f"mockup {k + 1}.{i + 1}"})
    f = tmp_path / "many.json"
    f.write_text(json.dumps(canvas), encoding="utf-8")
    return f, canvas, sum(size(n) - 1 for n in ours), sum(size(n) - 1 for n in kids)


def scoped(read):
    """A deep read as the scoped read gives it: the top-level layers without their hash and count."""
    r = copy.deepcopy(read)
    for t in r["tops"]:
        t.pop("count", None)
        t.pop("hash", None)
    return r


@needs_node
def test_the_scoped_read_gives_what_figma_gave_less_the_hashes(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    got, stats = measured(FIX / "canvas.json", out / "read.js")
    assert got[0] == scoped(fixture("before.json"))
    assert all(set(t) == {"id", "name", "type", "box"} for t in got[0]["tops"])
    assert stats[0]["visited"] == 159   # the six frames' layers, once each


@needs_node
def test_on_a_page_of_many_frames_the_read_goes_only_inside_the_run(site, tmp_path):
    """The read takes as long as the run's frames, however many a person made; name-js, name.js and verify do the same
    with it as with a deep read."""
    out, deep_out = tmp_path / "run", tmp_path / "deep"
    canvas, raw, in_run, on_page = many_frames(tmp_path)
    assert len(raw["pages"][0]["children"]) == 7 + 6 * COPIES and in_run == 159 and on_page == 159 + 2 + 159 * COPIES   # the sketch holds 2
    chain(site, out)
    chain(site, deep_out)
    assert run("read-js", "--map", site / "figma-map.json", "--out", deep_out, "--hashes")[0] == 0

    (before,), (s_read,) = measured(canvas, out / "read.js")
    (deep,), (d_read,) = measured(canvas, deep_out / "read.js")
    assert s_read["visited"] == in_run                      # inside the run's frames only
    assert d_read["visited"] == on_page + in_run            # every layer of the page, then the run's frames again
    assert before == scoped(deep) and len(before["tops"]) == 85
    s_bytes = len(json.dumps(before, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    d_bytes = len(json.dumps(deep, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    assert s_bytes < d_bytes
    print(f"\nread of a page of {len(before['tops'])} top-level layers, {on_page} layers, 6 frames in the run: "
          f"layers visited {d_read['visited']} -> {s_read['visited']}, return {d_bytes} -> {s_bytes} bytes, "
          f"{d_read['ms']} -> {s_read['ms']} ms on the stand-in")

    # name-js plans the same from either read: the same layers, names, links, places and flows
    for o, r in ((out, before), (deep_out, deep)):
        (o / "before.json").write_text(json.dumps(r), encoding="utf-8")
        code, said = run("name-js", "--map", site / "figma-map.json", "--out", o, "--read", o / "before.json")
        assert code == 0, said
    assert (out / "plan.json").read_text(encoding="utf-8") == (deep_out / "plan.json").read_text(encoding="utf-8")
    assert (out / "name.js").read_text(encoding="utf-8") == (deep_out / "name.js").read_text(encoding="utf-8")

    # name.js, then a second run of it, then the reads after: the same canvas, and verify finds the same
    (named, after, again, last), stats = measured(canvas, out / "name.js", out / "read.js", out / "name.js", out / "read.js")
    assert named["errors"] == named["skipped"] == [] and len(named["named"]) == 56
    assert again["named"] == again["linked"] == again["annotated"] == again["tidied"] == [] and last == after
    assert stats[1]["visited"] == stats[3]["visited"] == in_run
    (d_after,) = measured(canvas, deep_out / "name.js", deep_out / "read.js")[0][1:]
    assert after == scoped(d_after)
    results = []
    for o, r in ((out, after), (deep_out, d_after)):
        (o / "after.json").write_text(json.dumps(r), encoding="utf-8")
        code, said = run("verify", "--map", site / "figma-map.json", "--out", o, "--before", o / "before.json", "--after", o / "after.json")
        assert code == 0, said
        res = json.loads((o / "verify" / "result.json").read_text(encoding="utf-8"))
        results.append((res["counts"], res["findings"], res["matched"]))
    assert results[0] == results[1]


def test_verify_on_scoped_reads_still_sees_a_persons_frame_moved_renamed_or_gone(site, tmp_path):
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    before, good = scoped(fixture("before.json")), scoped(fixture("after.json"))
    base = [(x["level"], x["what"]) for x in H.check(m, plan, before, good, 2)[0]]
    assert base == [(x["level"], x["what"]) for x in H.check(m, plan, fixture("before.json"), fixture("after.json"), 2)[0]]

    def faults(change):
        after = copy.deepcopy(good)
        change({t["id"]: t for t in after["tops"]}, after)
        return [f for f in ((x["level"], x["what"]) for x in H.check(m, plan, before, after, 2)[0]) if f not in base]

    assert faults(lambda tops, a: tops[SKETCH]["box"].__setitem__(0, 10)) == [("fix", "원래 있던 층의 위치나 크기가 바뀌었습니다: sketch by hand")]
    assert faults(lambda tops, a: tops[SKETCH].__setitem__("name", "renamed")) == [("fix", "원래 있던 층의 이름이 바뀌었습니다: sketch by hand")]
    assert faults(lambda tops, a: a.__setitem__("tops", [t for t in a["tops"] if t["id"] != SKETCH])) == [("fix", "원래 있던 층이 없어졌습니다: sketch by hand")]


def test_a_deep_read_beside_a_scoped_one_compares_only_what_both_have(site, tmp_path):
    """A run read before with --hashes and after without (or the other way) sees no change inside where none was made."""
    out = tmp_path / "run"
    chain(site, out)
    m = H.load_map(site / "figma-map.json")
    plan = json.loads((out / "plan.json").read_text(encoding="utf-8"))
    whole = H.check(m, plan, fixture("before.json"), fixture("after.json"), 2)[0]
    assert H.check(m, plan, fixture("before.json"), scoped(fixture("after.json")), 2)[0] == whole
    assert H.check(m, plan, scoped(fixture("before.json")), fixture("after.json"), 2)[0] == whole
    # and two deep reads still see a change inside a person's frame
    after = fixture("after.json")
    next(t for t in after["tops"] if t["id"] == SKETCH)["hash"] = "changed"
    assert ("fix", "원래 있던 층의 안쪽이 바뀌었습니다: sketch by hand") in [(x["level"], x["what"]) for x in H.check(m, plan, fixture("before.json"), after, 2)[0]]
