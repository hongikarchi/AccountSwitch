"""Tests for the read of a Figma page (js/read_page.js, and what fth_preflight.py does with its return): a read that
comes back in parts is joined, every part is checked against its own checksum, a part that is missing names the next
command, chosen frames, and the optional keys other skills read (a hash per top-level layer, the canvas position, a
missing font, the paths of a vector).

The script runs in node against a stand-in for Figma's plugin API (fake_figma.mjs), built back from a saved read; the
tests that need it are skipped on a PC without node. What is the same in JS and Python (the checksum) is also tested
on fixed values, which need no node.

Run (from anywhere):
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with pytest python -X utf8 -B -m pytest \
      -p no:cacheprovider "<skill dir>/scripts/tests/test_read.py"
Every result is written to a temporary folder, never into the skill folder.
"""
import copy
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
TESTS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
import fth_common as C  # noqa: E402
import fth_preflight as PF  # noqa: E402
import figma_to_html as CLI  # noqa: E402

EX = C.SKILL / "examples"
NODE = shutil.which("node")
try:
    import pytest
    needs_node = pytest.mark.skipif(not NODE, reason="node is not on this PC: read_page.js cannot run")
except ImportError:       # run as a plain script: the runner at the end leaves these tests out without node
    def needs_node(fn):
        fn.needs_node = True
        return fn


def source(td):
    """The example's read with what the hand-written file lacks, as the canvas the fake is built from: a frame's place
    on the canvas, a review copy, a loose layer beside the frames, a font the account lacks, text beyond the basic
    plane, and two vectors (one wide with several paths, one tall)."""
    d = json.loads((EX / "read_pavilion.json").read_text(encoding="utf-8"))
    home = next(F for F in d["frames"] if F["name"] == "page:home")
    home["x"], home["y"] = 2000, -300
    text = next(x for x in home["layers"] if x["type"] == "TEXT")
    text["text"]["missing"] = True
    emoji = "길 🌿 path"
    home["layers"].append({"id": "4:90", "name": "text:leaf", "type": "TEXT", "p": home["id"], "box": [40, 1100, 300, 30],
                           "fills": [{"t": "SOLID", "a": 1, "c": "#111111"}],
                           "text": {"s": emoji, "n": len(emoji.encode("utf-16-le")) // 2, "fonts": ["Noto Sans KR"], "min": 16, "max": 16, "vars": []}})
    home["layers"].append({"id": "4:91", "name": "wordmark", "type": "VECTOR", "p": home["id"], "box": [40, 1150, 240, 30],
                           "fills": [{"t": "SOLID", "a": 1, "c": "#111111"}], "vp": 6})
    home["layers"].append({"id": "4:92", "name": "arrow", "type": "VECTOR", "p": home["id"], "box": [400, 1100, 20, 60],
                           "fills": [{"t": "SOLID", "a": 1, "c": "#111111"}], "vp": 6})
    review = copy.deepcopy(home)
    review.update(id="9:2", name="page:home@pad (derived)", x=4000)
    for x in review["layers"]:
        x["id"] = "9:" + x["id"].split(":")[1]
        x["p"] = "9:" + x["p"].split(":")[1]
    d["frames"].append(review)
    d["tops"].append({"id": "9:2", "name": review["name"], "w": review["w"], "h": review["h"]})
    d["others"] = [{"id": "8:1", "name": "a note beside the frames", "type": "RECTANGLE", "x": -500, "y": 0, "w": 200, "h": 80}]
    f = pathlib.Path(td) / "canvas.json"
    f.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    return f, d


def run(js, canvas):
    r = subprocess.run([NODE, str(TESTS / "fake_figma.mjs"), str(js), str(canvas)], capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0, r.stderr[-2000:]
    return r.stdout


def read_all(work, canvas, **kw):
    """Run the read part by part, as the agent does, saving each return where figma_js says. Returns (the first
    part's file, every part as returned)."""
    cfg = C.load_config(EX / "config.yaml")
    first, parts, start = None, [], 0
    while True:
        js, save = PF.figma_js(cfg, work, start=start, **kw)
        text = run(js, canvas)
        save.write_text(text, encoding="utf-8")
        parts.append((save, json.loads(text)))
        first = first or save
        start = parts[-1][1]["part"]["next"]
        if start is None:
            return first, parts
        assert len(parts) < 200, "the read does not come to an end"


def exits(fn, *args):
    try:
        fn(*args)
    except SystemExit as e:
        return str(e)
    raise AssertionError(f"{fn.__name__} accepted {args}")


# --- parts ----------------------------------------------------------------------------------------------------------
@needs_node
def test_a_read_in_parts_joins_to_the_read_in_one():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, _ = source(td)
        one, whole = read_all(td / "one", canvas)
        assert len(whole) == 1 and whole[0][1]["part"] == {"from": 0, "next": None, "total": whole[0][1]["part"]["total"]}
        first, parts = read_all(td / "parts", canvas, budget=4000)
        assert len(parts) >= 3
        assert [p.name for p, _ in parts] == ["read_Pavilion.json"] + [f"read_Pavilion.from{d['part']['from']}.json" for _, d in parts[1:]]
        for path, d in parts:
            assert len(path.read_text(encoding="utf-8").encode("utf-8")) <= 4000 or sum(len(F["layers"]) for F in d["frames"]) == 1
            assert d["sum"] == PF.checksum(d)                                  # JS and Python spell the part alike
            assert d["part"]["total"] == whole[0][1]["part"]["total"]
        assert "tops" in parts[0][1] and "tops" not in parts[1][1] and "sizes" not in parts[1][1]   # a later part holds layers only
        a, b = PF.load_read(one), PF.load_read(first)
        assert [F["id"] for F in a["frames"]] == [F["id"] for F in b["frames"]] == ["1:2", "2:2", "3:2", "4:2"]
        for A, B in zip(a["frames"], b["frames"]):
            assert A == B, A["name"]                                           # every layer, in its frame, in order
        assert a["tops"] == b["tops"] and a["sizes"] == b["sizes"] and a["others"] == b["others"]
        assert sum(len(F["layers"]) for F in b["frames"]) == parts[0][1]["part"]["total"]
        # the rules see the same page either way
        cfg = C.load_config(EX / "config.yaml")
        assert json.dumps(PF.evaluate(cfg, a), ensure_ascii=False, sort_keys=True) == json.dumps(PF.evaluate(cfg, b), ensure_ascii=False, sort_keys=True)


@needs_node
def test_a_part_that_was_changed_or_is_missing_stops_the_load():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, _ = source(td)
        first, parts = read_all(td / "w", canvas, budget=4000)
        second, d2 = parts[1]
        # a later part named as if it were the read
        assert "name the first part" in exits(PF.load_read, second)
        # one character retyped wrongly while the return was saved by hand
        good = second.read_text(encoding="utf-8")
        lay = d2["frames"][0]["layers"][0]
        bad = good.replace(json.dumps(lay["name"], ensure_ascii=False), json.dumps(lay["name"] + "x", ensure_ascii=False), 1)
        assert bad != good
        second.write_text(bad, encoding="utf-8")
        said = exits(PF.load_read, first)
        assert "checksum" in said and second.name in said
        # a layer left out
        cut = json.loads(good)
        cut["frames"][0]["layers"].pop()
        second.write_text(json.dumps(cut, ensure_ascii=False), encoding="utf-8")
        assert "checksum" in exits(PF.load_read, first)
        second.write_text(good, encoding="utf-8")
        PF.load_read(first)
        # the part is not there: the message is the next command
        second.unlink()
        said = exits(PF.load_read, first)
        n = parts[0][1]["part"]["next"]
        assert f"figma-js --from {n}" in said and second.name in said and f"layer {n} of {d2['part']['total']}" in said
        # a part of another read (the page changed between the parts)
        other = json.loads(good)
        other["part"]["total"] += 1
        other["sum"] = PF.checksum(other)
        second.write_text(json.dumps(other, ensure_ascii=False), encoding="utf-8")
        assert "read every part again" in exits(PF.load_read, first)


@needs_node
def test_a_saved_part_may_be_wrapped_as_tools_save_it():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, _ = source(td)
        first, parts = read_all(td / "w", canvas, budget=4000)
        plain = PF.load_read(first)["frames"]
        for path, d in parts:
            path.write_text(json.dumps([{"type": "text", "text": json.dumps({"result": d}, ensure_ascii=False)}]), encoding="utf-8")
        assert PF.load_read(first)["frames"] == plain


# --- chosen frames and the optional keys ----------------------------------------------------------------------------
@needs_node
def test_chosen_frames_only_and_a_review_copy_only_when_named():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, _ = source(td)
        _, parts = read_all(td / "all", canvas)
        assert [F["name"] for F in parts[0][1]["frames"]] == ["page:cover", "page:plan", "page:contact", "page:home"]   # no (derived)
        assert len(parts[0][1]["tops"]) == 5                                     # every top-level frame is still listed
        _, parts = read_all(td / "one", canvas, only=["page:home"])
        assert [F["id"] for F in parts[0][1]["frames"]] == ["4:2"]
        _, parts = read_all(td / "two", canvas, only=["1:2", "page:home@pad (derived)"])
        assert [F["name"] for F in parts[0][1]["frames"]] == ["page:cover", "page:home@pad (derived)"]


@needs_node
def test_hashes_positions_missing_fonts_and_vector_paths():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, d = source(td)
        _, parts = read_all(td / "plain", canvas)
        plain = parts[0][1]
        assert all("hash" not in t and "count" not in t for t in plain["tops"])  # only when asked: it walks every layer
        assert {k: plain["tops"][3][k] for k in ("id", "name", "type", "x", "y", "w", "h")} == \
            {"id": "4:2", "name": "page:home", "type": "FRAME", "x": 2000, "y": -300, "w": 1440, "h": 1200}
        home = next(F for F in plain["frames"] if F["id"] == "4:2")
        assert (home["x"], home["y"]) == (2000, -300)                            # where the frame sits on the canvas
        src = next(F for F in d["frames"] if F["id"] == "4:2")
        by, was = {x["id"]: x for x in home["layers"]}, {x["id"]: x for x in src["layers"]}
        assert all(by[i]["box"] == was[i]["box"] for i in was)                   # boxes stay relative to the frame
        assert plain["others"] == [{"id": "8:1", "name": "a note beside the frames", "type": "RECTANGLE", "x": -500, "y": 0, "w": 200, "h": 80}]
        lost = [x["name"] for x in home["layers"] if (x.get("text") or {}).get("missing")]
        assert len(lost) == 1 and all("missing" not in x["text"] for x in home["layers"] if x["type"] == "TEXT" and x["name"] != lost[0])
        assert by["4:90"]["text"]["s"] == "길 🌿 path" and by["4:90"]["text"]["n"] == 9   # counted as JavaScript counts
        assert by["4:91"]["vp"] == 6 and "vp" not in by["4:92"]                  # only a wide vector is asked for its paths

        _, parts = read_all(td / "hashed", canvas, hashes=True)
        tops = {t["id"]: t for t in parts[0][1]["tops"]}
        assert all(t["hash"] and isinstance(t["count"], int) for t in tops.values())
        assert tops["4:2"]["count"] >= len(src["layers"]) and parts[0][1]["others"][0]["count"] == 0
        # one layer renamed by a person: that frame's hash changes, no other does
        for F in d["frames"]:
            if F["id"] == "2:2":
                F["layers"][0]["name"] += " (edited)"
        canvas.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        _, parts = read_all(td / "again", canvas, hashes=True)
        again = {t["id"]: t for t in parts[0][1]["tops"]}
        assert again["2:2"]["hash"] != tops["2:2"]["hash"] and again["2:2"]["count"] == tops["2:2"]["count"]
        assert all(again[i]["hash"] == tops[i]["hash"] for i in tops if i != "2:2")


@needs_node
def test_a_page_that_is_not_there_answers_with_the_pages():
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        canvas, _ = source(td)
        cfg = C.load_config(EX / "config.yaml")
        js, save = PF.figma_js(cfg, td / "w", page="No Such Page")
        save.write_text(run(js, canvas), encoding="utf-8")
        said = exits(PF.load_read, save)
        assert "no page named No Such Page" in said and "Pavilion" in said


# --- the checksum, without node -------------------------------------------------------------------------------------
def test_the_spelling_the_checksum_is_made_over():
    assert PF.canon(None) == "n" and PF.canon(True) == "t" and PF.canon(False) == "f"
    assert PF.canon(3) == PF.canon(3.0) == PF.canon(3.004) == "d300"            # numbers as whole hundredths
    assert PF.canon(1.234) == "d123" and PF.canon(0.125) == "d13" and PF.canon(-0.5) == "d-50" and PF.canon(-1.26) == "d-126"
    assert PF.canon("") == "s0:" and PF.canon("가나") == "s2:가나"
    assert PF.canon("🌿") == "s2:🌿"                                            # UTF-16 units, as JavaScript counts
    assert PF.canon([1, "a", None, [True]]) == "[d100,s1:a,n,[t]]"
    assert PF.canon({"b": 1, "a": {"z": [], "y": "x"}}) == "{a={y=s1:x,z=[]},b=d100}"   # keys sorted
    # a string cannot pass for a structure: its length stands before it
    assert PF.canon(["a,b"]) != PF.canon(["a", "b"]) and PF.canon({"a": "1,b=2"}) != PF.canon({"a": "1", "b": "2"})


def test_the_checksum_is_fixed_and_sees_every_change():
    part = {"version": 1, "page": "쪽", "frames": [{"id": "1:2", "layers": [{"id": "1:3", "name": "h1:title", "box": [0, 0, 10.5, 20]}]}],
            "part": {"from": 0, "next": None, "total": 1}}
    s = PF.checksum(part)
    assert s == PF.checksum(dict(reversed(list(part.items()))))                 # the order of keys does not count
    assert s == PF.checksum(dict(part, sum="anything"))                         # nor `sum` itself
    assert s == PF.checksum(json.loads(json.dumps(part)))                       # nor a save and a load
    for change in (lambda d: d.update(page="쪽 "), lambda d: d["frames"][0]["layers"][0].update(name="h1:titel"),
                   lambda d: d["frames"][0]["layers"][0]["box"].__setitem__(2, 10.6), lambda d: d["frames"][0]["layers"].append({}),
                   lambda d: d["part"].update(next=1), lambda d: d.update(extra=None)):
        other = copy.deepcopy(part)
        change(other)
        assert PF.checksum(other) != s
    # FNV-1a, 32 bit, in base 36: fixed, because saved reads carry it
    assert PF.checksum({}) == "nf0rvp" and PF.checksum({"a": "가"}) == PF.checksum({"a": "가", "sum": "x"})
    assert all(c in "0123456789abcdefghijklmnopqrstuvwxyz" for c in s) and 1 <= len(s) <= 7


def test_a_read_without_a_checksum_still_loads():
    """A read saved before parts existed, or written by hand (the example's), has no `sum` and no `part`."""
    d = PF.load_read(EX / "read_pavilion.json")
    assert "sum" not in d and len(d["frames"]) == 4


# --- the scripts as the agent passes them ---------------------------------------------------------------------------
def test_a_script_carries_no_comment_lines_and_fits_use_figma():
    for name, values in (("read_page.js", {"page": "P", "sep": ":", "frames": [], "collapse": 300, "heavy": 2000, "maxLayers": 6000,
                                           "from": 0, "budget": PF.READ_BUDGET, "only": [], "hashes": True}),
                         ("shot_frame.js", {"id": "1:2", "format": "JPG", "scale": 0.5}), ("export_svg.js", {"id": "1:2"}),
                         ("heavy_copy.js", {"page": "P", "frame": "1:2", "heavy": 300}), ("heavy_drop.js", {"page": "P"})):
        text = PF.render_js(name, values)
        lines = text.split("\n")
        assert lines[0].startswith(f"// {name}, written by figma_to_html.py")
        assert not [ln for ln in lines[1:] if ln.lstrip().startswith("//")], name
        assert "__CFG__" not in text and len(text) < 50000, (name, len(text))     # use_figma takes 50,000 characters of code
    assert PF.READ_BUDGET < 64000


def test_the_command_writes_the_next_part_s_script_with_its_options():
    with tempfile.TemporaryDirectory() as td:
        work = pathlib.Path(td) / "work"
        cfg = str(EX / "config.yaml")
        assert CLI.main(["figma-js", "--config", cfg, "--work", str(work)]) == 0
        first = (work / "read_Pavilion.js").read_text(encoding="utf-8")
        assert '"from": 0' in first and f'"budget": {PF.READ_BUDGET}' in first and '"only": []' in first and '"hashes": false' in first
        assert CLI.main(["figma-js", "--config", cfg, "--work", str(work), "--from", "80", "--frames", "page:home, 1:2",
                         "--hashes", "--budget", "24000"]) == 0
        later = (work / "read_Pavilion.from80.js").read_text(encoding="utf-8")
        assert '"from": 80' in later and '"budget": 24000' in later and '"only": ["page:home", "1:2"]' in later and '"hashes": true' in later
        js, save = PF.figma_js(C.load_config(EX / "config.yaml"), work, start=80)
        assert save.name == "read_Pavilion.from80.json"


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            if NODE or not (getattr(fn, "pytestmark", None) or getattr(fn, "needs_node", False)):
                fn()
                print("ok", name)
