"""Offline tests for link_to_figma.py: a temp upload folder, a made-up config and pictures, and a made-up Figma read
standing in for use_figma. Nothing calls Figma. Plain script (asserts) or pytest.

    uv run --no-project --with pyyaml --with pillow --with pymupdf --with numpy python -X utf8 "<skill dir>/scripts/tests/test_link_to_figma.py"
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import pathlib
import shutil
import sys
import tempfile
import time

HERE = pathlib.Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(HERE))

import link_to_figma as L  # noqa: E402

ROOT = pathlib.Path(os.environ.get("LINK_TO_FIGMA_TEST_OUT") or pathlib.Path(tempfile.gettempdir()) / "link-to-figma-test") / "core"

CONFIG = """
state_dir: state
upload_dir: upload
copy_to: copies
docs:
  main: {figma: TESTFILEKEY}
folders:
  images: {kind: image, ext: [.jpg, .jpeg, .png], doc: main, what: "사진"}
  drawings: {kind: drawing, ext: [.pdf], doc: main, sources: [.dwg]}
checks: {aspect_tol: 0.02, min_dpi: 240, settle_s: 0, figma_max_mb: 9.5}
names: {old: _OLD, guide: [README.md, README.txt], legacy_guides: [old guide.txt]}
slots:
  사진_하나: {folder: images, what: "첫 사진"}
  photo_two: {folder: images, what: "second photo"}
  plan_one: {folder: drawings, what: "a plan"}
"""


def run(*args):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        L.main(["--config", str(ROOT / "config.yaml"), *args])
    out = buf.getvalue()
    print(out, end="")
    return out


def picture(path, size, colour):
    from PIL import Image
    Image.new("RGB", size, colour).save(path)


def setup():
    shutil.rmtree(ROOT, ignore_errors=True)
    (ROOT / "upload" / "images" / "sub").mkdir(parents=True)
    (ROOT / "upload" / "drawings").mkdir()
    (ROOT / "upload" / "images" / "_OLD").mkdir()
    (ROOT / "config.yaml").write_text(CONFIG, encoding="utf-8")
    picture(ROOT / "upload" / "images" / "사진_하나.jpg", (3000, 2000), (200, 30, 30))
    picture(ROOT / "upload" / "images" / "sub" / "photo_two.png", (1000, 1000), (30, 30, 200))
    picture(ROOT / "upload" / "images" / "stray.jpg", (100, 100), (0, 0, 0))
    picture(ROOT / "upload" / "images" / "_OLD" / "ignored.jpg", (100, 100), (0, 0, 0))
    (ROOT / "upload" / "drawings" / "plan_one.dwg").write_bytes(b"cad")
    (ROOT / "upload" / "old guide.txt").write_text("old", encoding="utf-8")


def fake_scan(layers, sizes=None):
    """What scan_<doc>.js would return from Figma: one page, one frame, the given picture layers."""
    st = {"pages": [["1:1", "Page 1"]], "layers": layers, "sizes": sizes or {}}
    (ROOT / "state").mkdir(exist_ok=True)
    (ROOT / "state" / "figma_main.json").write_text(json.dumps(st, ensure_ascii=False), encoding="utf-8")


def layer(id_, name, h, w=400.0, hh=300.0, mode="FILL"):
    return {"id": id_, "name": name, "type": "RECTANGLE", "page": "1:1", "frame": "2:1", "frameName": "01 test frame",
            "w": w, "h": hh, "fills": [{"i": 0, "hash": h, "mode": mode, "t": None, "sf": None, "rot": 0}], "kids": []}


def test_help_and_parse():
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        L.main([])
    for cmd in ("readme", "scan", "status", "link", "apply", "post", "verify", "revert", "trial"):
        assert f"  {cmd}" in out.getvalue(), cmd


def test_status_readme_apply_verify_revert():
    setup()
    # status before any Figma read: both pictures found, held because Figma was not read, stray named
    out = run("status")
    assert "사진_하나" in out and "photo_two" in out and "stray.jpg" in out
    assert "자리 목록에 없는 이름" in out and "Figma 상태를 아직 읽지 않음" in out
    assert "ignored.jpg" not in out and "plan_one.dwg" not in out

    # readme: both guide files, the slot names, the legacy guide moved to _OLD
    run("readme")
    md = (ROOT / "upload" / "README.md").read_text(encoding="utf-8")
    tx = (ROOT / "upload" / "README.txt").read_text(encoding="utf-8-sig")
    assert "사진_하나.jpg" in md and "plan_one.pdf" in md and "photo_two.jpg" in tx
    assert not (ROOT / "upload" / "old guide.txt").exists()
    assert any(p.name.endswith("_old guide.txt") for p in (ROOT / "upload" / "_OLD").iterdir())

    # scan writes the script for use_figma
    run("scan", "main")
    assert (ROOT / "state" / "scan_main.js").read_text(encoding="utf-8").startswith("const ONLY=[]")

    # a Figma read: 사진_하나 has a named layer; photo_two has none yet; one hand-placed picture no slot reaches
    fake_scan([layer("3:1", "link/사진_하나", "aaaa"), layer("3:2", "Rectangle 9", "bbbb")])
    out = run("status")
    assert "반영 가능" in out and "3:2" in out and "연결되지 않은" in out

    # link ties the hand-placed layer to photo_two
    run("link", "photo_two", "main", "3:2")
    lock = json.loads((ROOT / "state" / "lock.json").read_text(encoding="utf-8"))
    assert lock["slots"]["photo_two"]["tied"] == {"main": ["3:2"]}

    # apply: photo_two is 1000 px across a 400 pt box = 180 dpi, held; 사진_하나 goes into the run
    out = run("apply")
    assert "held: photo_two" in out and "해상도 부족" in out
    rd = next((ROOT / "state" / "run").iterdir())
    plan = json.loads((rd / "main.json").read_text(encoding="utf-8"))
    assert [j["slot"] for j in plan["jobs"]] == ["사진_하나"] and plan["file"] == "TESTFILEKEY"
    assert (rd / "swap_main.js").exists() and (ROOT / "copies" / "사진_하나.jpg").exists()
    new_hash = plan["jobs"][0]["hash"]

    # verify refuses a read-back older than the swap reply, then passes on a fresh one
    swap = {"done": [{"slot": "사진_하나", "id": "3:1", "kind": "fill", "hit": 1, "box": True, "paint": True}], "miss": []}
    time.sleep(0.05)
    (rd / "main_swap.json").write_text(json.dumps(swap), encoding="utf-8")
    try:
        run("verify", rd.name, "main")
        raise AssertionError("verify took an old read-back")
    except SystemExit:
        pass
    time.sleep(0.05)
    fake_scan([layer("3:1", "link/사진_하나", new_hash), layer("3:2", "Rectangle 9", "bbbb")])
    out = run("verify", rd.name, "main")
    assert "verified" in out and (rd / "review_main.html").exists()
    out = run("status")
    assert "반영됨" in out

    # a new version: status says 바뀜; apply keeps the old one in _OLD; revert goes back and holds the new one
    time.sleep(0.05)
    picture(ROOT / "upload" / "images" / "사진_하나.jpg", (3000, 2000), (30, 200, 30))
    out = run("status")
    assert "바뀜" in out
    run("apply", "사진_하나")
    assert any(p.name.endswith("_사진_하나.jpg") for p in (ROOT / "upload" / "images" / "_OLD").iterdir()) or \
        any(p.name.endswith("_사진_하나.jpg") for p in (ROOT / "upload" / "_OLD").iterdir())
    rd2 = sorted((ROOT / "state" / "run").iterdir())[-1]
    plan2 = json.loads((rd2 / "main.json").read_text(encoding="utf-8"))
    time.sleep(0.05)
    (rd2 / "main_swap.json").write_text(json.dumps(swap), encoding="utf-8")
    time.sleep(0.05)
    fake_scan([layer("3:1", "link/사진_하나", plan2["jobs"][0]["hash"])])
    run("verify", rd2.name, "main")
    time.sleep(1.1)   # run folders are named by the second
    out = run("revert", "사진_하나")
    assert "revert 사진_하나" in out
    lock = json.loads((ROOT / "state" / "lock.json").read_text(encoding="utf-8"))
    assert plan2["jobs"][0]["applied"]["sha1"] in lock["slots"]["사진_하나"]["held"]


def test_state_dir_not_in_skill():
    setup()
    cfg = ROOT / "bad.yaml"
    cfg.write_text(CONFIG.replace("state_dir: state", f"state_dir: '{HERE.as_posix()}/state'"), encoding="utf-8")
    try:
        L.main(["--config", str(cfg), "status"])
        raise AssertionError("state_dir inside the skill was taken")
    except SystemExit as e:
        assert "skill folder" in str(e)


if __name__ == "__main__":
    for fn in (test_help_and_parse, test_status_readme_apply_verify_revert, test_state_dir_not_in_skill):
        fn()
        print(f"passed: {fn.__name__}")
    print("all passed")
