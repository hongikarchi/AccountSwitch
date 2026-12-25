"""Tests for figma_changes.py: what a person changed in Figma, as a list, into the change log, and found again in the code.
Nothing here calls Figma: read-layers.js runs in Node against fake-layers.mjs, a stand-in for the layers it reads. Run as
test_html_to_figma.py says, with `--with playwright --with pyyaml`; what needs Node or a browser is skipped without it.

The same round trip was made in Figma on 2026-12-26 with invented screens (references/changes-back.md, "Measured").
"""
import contextlib
import copy
import io
import json
import pathlib
import shutil
import subprocess
import sys
import types

import pytest

TESTS = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(TESTS.parent))

import figma_changes as C  # noqa: E402
import screens_to_figma as S  # noqa: E402

NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="Node is missing")


def run(tool, *args):
    """(what was printed, what it stopped with)"""
    was, sys.argv, out, why = sys.argv, [tool.__name__, *map(str, args)], io.StringIO(), None
    try:
        with contextlib.redirect_stdout(out):
            tool.main()
    except SystemExit as e:
        why = str(e.code)
    finally:
        sys.argv = was
    return out.getvalue(), why


def browser_ready():
    try:
        with S.pp.browser():
            return True
    except (Exception, SystemExit):
        return False


needs_browser = pytest.mark.skipif(not browser_ready(), reason="Playwright or a browser is missing")


# --- what differs between two snapshots of a screen -------------------------------------------------------------------------
def box(i, name, *inside, x=0, y=0, w=100, h=20, fit="FF", **look):
    return [i, name, {"type": "frame", "fit": fit, **look}, x, y, w, h, list(inside)]


def words(i, text, x=0, y=0, w=50, h=20, **look):
    return [i, 0, {"type": "text", "fit": "HH", "color": "#111111", "size": 16, **look}, x, y, w, h, text]


def diff(was, now):
    return [(x.id, what, old, new) for x, what, old, new in C.compare(C.Layer(was), C.Layer(now))]


def test_each_kind_of_change_is_seen_as_what_it_is():
    was = box("1", "Home", words("2", "물 주기"), box("3", "Card", words("4", "고사리"), y=40, fill="#ffffff", radius=8))
    now = box("1", "Home", words("2", "물 주는 날", w=80, color="#d8262c"), box("3", "Card", words("4", "고사리"), x=10, y=40, w=120, fill="#eeeeee"))
    assert diff(was, now) == [("2", "text", "물 주기", "물 주는 날"), ("2", "color", "#111111", "#d8262c"), ("3", "fill", "#ffffff", "#eeeeee"), ("3", "radius", 8, None),
                              ("3", "width", 100, 120), ("3", "position", "0, 40", "10, 40")]
    assert diff(was, was) == [] and diff(was, [*was[:3], 900, 50, *was[5:]]) == [], "where the screen stands on the canvas"


def test_what_only_follows_from_another_change_is_left_out():
    was = box("1", "Home", box("2", "Row", words("3", "가"), words("4", "나", x=20), w=60, fit="HH", flow="horizontal", gap=8))
    now = box("1", "Home", box("2", "Row", words("3", "가나다"), words("4", "나", x=70), w=110, fit="HH", flow="horizontal", gap=8))
    assert diff(was, now) == [("3", "text", "가", "가나다")]
    out = box("1", "Home", box("2", "Row", words("3", "가"), words("4", "나", x=30, y=5, free=True), w=60, fit="HH", flow="horizontal", gap=8))
    assert diff(was, out) == [("4", "position", None, "30, 5")] and diff(out, was) == [("4", "position", "30, 5", None)]
    assert [r[:2] for r in diff(was, box("1", "Home", box("2", "Row", words("3", "가"), words("4", "나", x=30), w=60, gap=8)))] == [("2", "flow")]
    icon = lambda w: box("5", "Icon", ["6", "Vector", {"type": "vector", "fit": "FF"}, 2, 2, w - 4, w - 4], w=w, h=w)
    assert diff(icon(24), icon(24)) == [] and diff(box("1", "Home", icon(24)), box("1", "Home", icon(32))) == [("5", "extent", "24×24", "32×32")]


def test_added_removed_reordered_and_wrapped():
    row = lambda *inside, i="2": box(i, "List", *inside, flow="vertical")
    a, b, c = words("3", "가"), words("4", "나"), words("5", "다")
    assert diff(box("1", "Home", row(a, b, c)), box("1", "Home", row(a, c))) == [("4", "removed", "글 ‘나’", None)]
    [(i, what, old, new)] = diff(box("1", "Home", row(a, b)), box("1", "Home", row(a, words("9", "새 줄"), b)))
    assert (i, what, old, json.loads(new)["after"], json.loads(new)["text"]) == ("9", "added", None, "글 ‘가’", "새 줄")
    assert diff(box("1", "Home", row(a, b, c)), box("1", "Home", row(b, c, a))) == [("3", "order", "1번째", "3번째")]
    # a box put around two that were there: said once, not as three moves
    [(i, what, _, new)] = diff(box("1", "Home", row(a, b, c)), box("1", "Home", row(a, box("9", "Frame 1", b, c, flow="vertical"))))
    assert (i, what) == ("9", "added") and C.brief(json.loads(new)) == "있던 것 2개를 한 상자로 묶음"
    assert diff(box("1", "Home", box("9", "Frame 1", b, c)), box("1", "Home", b, c)) == [("9", "removed", "상자 ‘나 다’", "지움 (안에 있던 것 2개는 남음)")]
    assert [r[:2] for r in diff(box("1", "Home", box("9", "Frame 1", a, b)), box("1", "Home", a))] == [("9", "removed"), ("4", "removed")], "one of what was in it went as well"
    assert [r[:2] for r in diff(box("1", "Home", row(a, b), row(c, i="6")), box("1", "Home", row(a), row(c, b, i="6")))] == [("4", "moved")]


def test_values_are_said_so_that_a_person_can_read_them():
    assert C.said("color", "#d8262c", "#111111") == "빨강 #d8262c" and C.said("fill", None, "#fff") == "없음"
    assert C.said("padding", 12, "12 16 12 12") == "오른쪽 12 px" and C.said("padding", "12 16 12 12", 12) == "오른쪽 16 px" and C.said("padding", 16, 12) == "16 px"
    assert C.said("hidden", True, None) == "숨김" and C.said("shadow", "drop shadow 0 2 4 #000000 10%", None) == "있음"
    label = lambda row: C.Layer(box("1", "Home", row)).inside[0].label
    assert label(box("2", "Button - 저장", words("3", "저장"))) == "단추 ‘저장’" and label(box("2", "Container 3")) == "상자 (100×20)"
    assert label(box("2", "Button - 닫기")) == "단추 ‘닫기’" and label(box("2", "List Item - PlantCard", words("3", "고사리"))) == "목록 항목 ‘PlantCard: 고사리’"


# --- the whole way, with two invented screens -------------------------------------------------------------------------------
PAGE = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=390"><style>
body {{ margin: 0; font: 16px/24px sans-serif; color: #111111 }} button {{ font: inherit; color: #ffffff; background: #1f6f54; border: 0; padding: 12px 16px; border-radius: 8px }}
{css}</style></head><body><main aria-label="main"><h1 aria-label="title">{title}</h1><p>물은 사흘에 한 번</p><button aria-label="save">저장</button></main></body></html>"""
INK, GREEN = ({"type": "SOLID", "color": dict(zip("rgb", (int(c[i:i + 2], 16) / 255 for i in (1, 3, 5))))} for c in ("#111111", "#1f6f54"))


def white():
    return {"type": "SOLID", "color": {"r": 1, "g": 1, "b": 1}}


def text(i, says, **more):
    return {"id": i, "name": says, "type": "TEXT", "characters": says, "fills": [INK], **more}


def frame(i, name, *inside, **more):
    return {"id": i, "name": name, "type": "FRAME", "children": list(inside), **more}


def screen(run_, first, name, title):
    """A screen as the import makes it: ids that go on by one, everything in it named by its label or its kind."""
    i = lambda n: f"{run_}:{first + n}"
    button = frame(i(5), "Button - save", text(i(6), "저장", fills=[white()]), fills=[GREEN], layoutMode="HORIZONTAL", x=0, y=100, width=64, height=48,
                   **dict.fromkeys(("paddingTop", "paddingBottom"), 12), **dict.fromkeys(("paddingLeft", "paddingRight"), 16),
                   **dict.fromkeys(("topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"), 8))
    return frame(i(0), name, frame(i(1), "Main Content - main", frame(i(2), "Heading 1 - title", text(i(3), title), width=390), text(i(4), "물은 사흘에 한 번"), button,
                                   layoutMode="VERTICAL", width=390, height=200), width=390, height=844)


class Trial:
    """A run folder after an upload of two screens, and the page in Figma as the import left it."""

    def __init__(self, at):
        self.app, self.out, self.at = at / "app", at / "run", at
        for name, title in (("one", "고사리"), ("two", "산세비에리아")):
            self.write(name, title)
        self.page = {"id": "0:1", "name": "Page 1", "type": "PAGE", "children": [
            frame("7:1", "plants", frame("7:2", "home", text("7:3", "one"), screen(7, 10, "one", "고사리"), text("7:4", "two"), screen(7, 20, "two", "산세비에리아")))]}

    def write(self, name, title, css=""):
        f = self.app / "plants" / "home" / f"{name}.html"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(PAGE.format(title=title, css=css), encoding="utf-8")

    def sent(self, *names, title="plants"):
        """As `capture` leaves the folder, without a browser."""
        self.out.mkdir(exist_ok=True)
        S.arrived(self.out, {"title": title, "screens": {n: {"hash": "h", "name": n, "section": "plants/home", "area": "plants"} for n in names}})

    def layer(self, i, node=None):
        node = node or self.page
        return node if node["id"] == i else next((f for c in node.get("children", []) if (f := self.layer(i, c))), None)

    def called(self, *args):
        """`read` and its script, against the stand-in: (the answer, the pictures it took)."""
        said, why = run(C, "read", self.out, *args)
        assert why is None, why
        (self.at / "page.json").write_text(json.dumps(self.page), encoding="utf-8")
        got = subprocess.run([NODE, TESTS / "fake-layers.mjs", self.at / "page.json", self.out / "read.js"], capture_output=True, text=True, encoding="utf-8")
        assert got.returncode == 0, got.stderr
        got = json.loads(got.stdout)
        (self.at / "answer.txt").write_text("what use_figma says: " + got["answer"] + "\n", encoding="utf-8")
        return got["answer"], got["pictures"]

    def read(self, *args):
        self.called(*args)
        return run(C, "answer", self.out, self.at / "answer.txt")

    def rows(self):
        return [(r["what"], r["old"], r["new"], [p["key"] for p in r["places"]]) for r in S.load(self.out / "changes.json")]

    def log(self):
        return [json.loads(line) for line in (self.out / "changes.jsonl").read_text(encoding="utf-8").splitlines()]


@pytest.fixture
def trial(tmp_path):
    return Trial(tmp_path)


@pytest.fixture
def known(trial):
    """The same, with its snapshot taken."""
    trial.sent("one", "two")
    said, why = trial.read()
    assert why is None and "snapshot of 2 screens" in said, why or said
    return trial


@needs_node
def test_the_snapshot_brings_the_pictures_and_an_untouched_page_says_nothing(trial):
    trial.sent("one", "two")
    _, pictures = trial.called()
    assert [n for n, _ in pictures] == ["plants", "one", "two"] and all(most <= 1400 for _, most in pictures)
    assert run(C, "answer", trial.out, trial.at / "answer.txt")[1] is None
    answer, pictures = trial.called()
    assert not pictures and len(answer) < 300, "an untouched screen costs nothing"
    assert "고친 것이 없습니다" in run(C, "answer", trial.out, trial.at / "answer.txt")[0]


@needs_node
def test_a_damaged_or_old_answer_is_refused(trial):
    trial.sent("one", "two")
    answer, _ = trial.called()
    f, cut = trial.at / "answer.txt", len(answer) // 2
    for text_, why in ((answer[:cut] + answer[cut + 1:], "damaged"), (answer[:cut] + ("A" if answer[cut] != "A" else "B") + answer[cut + 1:], "damaged"), ("nothing", "no answer")):
        f.write_text(text_, encoding="utf-8")
        assert why in run(C, "answer", trial.out, f)[1]
    f.write_text(answer, encoding="utf-8")
    run(C, "read", trial.out)   # a newer script waits for its own answer
    assert "no answer" in run(C, "answer", trial.out, f)[1]


@needs_node
def test_the_snapshot_is_refused_while_a_screen_is_missing(trial):
    trial.sent("one", "two")
    gone = trial.layer("7:2")["children"].pop()
    assert "is not as it was sent" in trial.read()[1] and "waiting" in S.load(trial.out / "figma-was.json")
    trial.layer("7:2")["children"].append(gone)
    assert trial.read()[1] is None


@needs_node
def test_a_late_snapshot_says_so(trial, monkeypatch):
    trial.out.mkdir()
    assert "no upload" in run(C, "read", trial.out)[1]
    monkeypatch.setattr(S.time, "time", lambda now=S.time.time: now() - 5 * 3600)
    trial.sent("one", "two")
    monkeypatch.undo()
    assert "NOTE the upload was 5 hours ago" in trial.read()[0]


@needs_node
def test_an_answer_without_room_is_read_in_parts(trial, monkeypatch):
    trial.sent("one", "two")
    whole, most = S.pathlib.Path.read_text, len(trial.called()[0]) - 50
    monkeypatch.setattr(S.pathlib.Path, "read_text", lambda f, *a, **k: whole(f, *a, **k).replace("MOST = 62000", f"MOST = {most}"))
    assert "read --next 1" in trial.read()[1]
    assert "snapshot of 2 screens" in trial.read("--next", "1")[0]
    monkeypatch.undo()
    assert "고친 것이 없습니다" in trial.read()[0]


@needs_node
def test_the_list_says_what_where_and_how_often_the_old_value_stands(known):
    known.layer("7:13")["characters"] = "보스턴고사리"
    known.layer("7:15")["fills"] = [INK]
    known.layer("7:22")["children"].append(text("8:1", "잎이 마르면", y=30))
    known.layer("7:2")["children"].append(text("8:2", "여기 봐 주세요"))   # a note beside the screens is no change of one
    said, why = known.read()
    assert why is None
    assert known.rows()[:2] == [("text", "고사리", "보스턴고사리", ["one"]), ("fill", "#1f6f54", "#111111", ["one"])]
    lines = said.splitlines()
    assert "| 1 | one | 글 ‘고사리’: 글 | 고사리 | 보스턴고사리 |  |" in lines
    assert "| 2 | one | 단추 ‘save: 저장’: 바탕색 | 초록 #1f6f54 | 검정 #111111 | 화면 2개, 2곳 |" in lines
    assert "| 3 | two | 글 ‘잎이 마르면’: 추가 | 없음 | 잎이 마르면 (100×20) |  |" in lines and len(lines) == 5


@needs_node
def test_a_removed_screen_a_new_one_and_one_moved_elsewhere(known):
    section = known.layer("7:2")
    section["children"] = [c for c in section["children"] if c["id"] != "7:10"]
    known.page["children"] += [section["children"].pop(), frame("8:9", "elsewhere", text("8:10", "딴 그림"))]
    section["children"].append(frame("8:1", "three", text("8:3", "새로 그린 화면"), width=390, height=844))
    said, _ = known.read()
    assert [(w, keys) for w, _, _, keys in known.rows()] == [("removed", ["one"]), ("added", [None])] or [(w, keys) for w, _, _, keys in known.rows()] == [("added", [None]), ("removed", ["one"])]
    assert "새 화면 ‘three’" in said and "two" not in said and "딴 그림" not in said


@needs_node
def test_what_was_picked_or_dropped_is_not_asked_again_and_a_later_change_is(known):
    known.layer("7:13")["characters"], known.layer("7:23")["characters"] = "보스턴고사리", "스투키"
    known.read()
    assert run(C, "take", known.out, "3")[1] == "the list has the numbers 1 to 2" and "both picked and dropped" in run(C, "take", known.out, "1", "--drop", "1")[1]
    run(C, "take", known.out, "1", "--drop", "2")
    assert [(r["html"], r["frame"], r["kind"], r["old"], r["new"]) for r in known.log()] == [("todo", "one", "text", "고사리", "보스턴고사리"), ("no", "two", "text", "산세비에리아", "스투키")]
    run(C, "take", known.out, "1")
    assert len(known.log()) == 2, "picked twice"
    assert "고친 것이 없습니다" in known.read()[0]
    known.layer("7:13")["characters"] = "봉의꼬리"
    known.read()
    assert known.rows() == [("text", "보스턴고사리", "봉의꼬리", ["one"])], "the old value is what the code has by then"
    known.layer("7:13")["characters"], known.layer("7:23")["characters"] = "고사리", "산세비에리아"
    known.read()
    assert known.rows() == [("text", "보스턴고사리", "고사리", ["one"])], "set back: the code has to follow, but not where it was dropped"


@needs_node
def test_a_screen_that_went_up_again_stays_followed_and_counts_once(known):
    known.sent("one", title="바뀐 화면 12-27")
    known.page["children"].append(frame("9:1", "바뀐 화면 12-27", frame("9:2", "home", text("9:3", "one"), screen(9, 10, "one", "고사리"))))
    assert "snapshot of 1 screens" in known.read()[0]
    known.layer("7:15")["fills"], known.layer("9:13")["characters"] = [INK], "보스턴고사리"
    said, _ = known.read()
    assert "one (예전에 올린 것) | 단추" in said and "| one | 글 ‘고사리’" in said
    assert "화면 2개, 2곳" in said, "the old copy is not one more screen"


# --- into the code and found again there --------------------------------------------------------------------------------------
@pytest.fixture(scope="module")
def one_browser():
    """A start of the browser takes seconds, and these tests would make thirty."""
    with S.pp.browser() as b:
        yield b


@pytest.fixture
def frozen(trial, monkeypatch, one_browser):
    """The two screens frozen by a browser and sent, with their snapshot. No font is asked for."""
    @contextlib.contextmanager
    def browser():
        yield one_browser
        for c in one_browser.contexts:
            c.close()
    monkeypatch.setattr(S.pp, "browser", browser)
    monkeypatch.setattr(S, "ThreadPoolExecutor", lambda n: contextlib.nullcontext(types.SimpleNamespace(map=map)))   # Playwright works only in the thread that started it
    monkeypatch.setattr(S, "GOOGLE", ("http://127.0.0.1:9/",))
    trial.out.mkdir()
    S.store(trial.out / "fonts.json", {"names": {"sans-serif": "Inter", "Arial": "Inter"}, "lines": {"Inter": 1.21}})
    trial.freeze = lambda: run(S, "freeze", trial.app, "--out", trial.out, "--workers", 1)
    said, why = trial.freeze()
    assert why is None and "2 to upload" in said, why or said
    [d] = S.load(trial.out / "plan.json")
    trial.keys = {s["name"]: k for k, s in d["screens"].items()}
    S.arrived(trial.out, d)
    assert trial.read()[1] is None
    return trial


@needs_node
@needs_browser
def test_a_change_is_found_in_the_code_and_the_screen_does_not_go_up_again(frozen):
    frozen.layer("7:13")["characters"] = "보스턴고사리"
    frozen.layer("7:15")["fills"] = [INK]
    frozen.layer("7:25").update({"topLeftRadius": 24, "topRightRadius": 24, "bottomRightRadius": 24, "bottomLeftRadius": 24})
    frozen.read()
    said, _ = run(C, "take", frozen.out, "1-3")
    assert "3 rows" in said
    assert run(C, "check", frozen.out)[0].count("NOT THERE: this screen is as before") == 3
    # only the words and the colour are in the code so far, and the colour a little off
    frozen.write("one", "보스턴고사리", "button { background: #121212 }")
    assert "2 to upload" not in frozen.freeze()[0]
    said, _ = run(C, "check", frozen.out)
    assert [r["html"] for r in frozen.log()] == ["done", "todo", "todo"] and "NOT THERE " in said
    assert "not seen in the code yet" in run(S, "capture", frozen.out, "id1")[1]
    frozen.write("one", "보스턴고사리", "button { background: #111111 }")
    frozen.write("two", "산세비에리아", "button { border-radius: 24px }")
    frozen.freeze()
    said, _ = run(C, "check", frozen.out)
    assert [r["html"] for r in frozen.log()] == ["done"] * 3 and "2 screens are in the code as they are in Figma" in said
    assert "0 to upload" in frozen.freeze()[0], "the edited screens are the ones Figma has"
    assert "고친 것이 없습니다" in frozen.read()[0]


@needs_node
@needs_browser
def test_a_screen_with_other_changes_goes_up_again_and_what_was_not_picked_is_no_reason(frozen):
    frozen.layer("7:13")["characters"] = "보스턴고사리"
    frozen.layer("7:23")["characters"], frozen.layer("7:26")["characters"] = "스투키", "적기"
    frozen.write("one", "고사리", "p { color: #d8262c }")   # the code went on in the meantime
    frozen.freeze()
    said, _ = frozen.read()
    assert "| one (코드도 그사이 바뀜) |" in said
    n = 1 + [r[2] for r in frozen.rows()].index("적기")
    run(C, "take", frozen.out, ",".join(str(i) for i in (1, 2, 3) if i != n))
    frozen.write("one", "보스턴고사리", "p { color: #d8262c }")
    frozen.write("two", "스투키")
    frozen.freeze()
    said, _ = run(C, "check", frozen.out)
    assert "1 screens are in the code as they are in Figma" in said and "1 screens had other changes" in said
    said, _ = frozen.freeze()
    assert "1 to upload" in said and "changed since the upload: one" in said


@needs_node
@needs_browser
def test_everywhere_names_the_screens_where_only_figma_still_has_the_old_value(frozen):
    frozen.layer("7:15")["fills"] = [INK]
    frozen.read()
    run(C, "take", frozen.out, "--everywhere", "1")
    [r] = frozen.log()
    assert r["at"]["everywhere"] and "everywhere it stands" in r["note"]
    for name, title in (("one", "고사리"), ("two", "산세비에리아")):
        frozen.write(name, title, "button { background: #111111 }")
    frozen.freeze()
    said, _ = run(C, "check", frozen.out)
    assert "1 screens are in the code" in said and "still has" not in said, "the other screen goes up again, with the new colour"
    assert "changed since the upload: two" in frozen.freeze()[0]


@needs_node
@needs_browser
def test_what_only_an_eye_can_tell_waits_for_it(frozen):
    section = frozen.layer("7:2")
    section["children"] = [c for c in section["children"] if c["id"] != "7:20"]
    frozen.layer("7:14").update({"x": 40, "layoutPositioning": "ABSOLUTE"})
    frozen.read()
    assert sorted(r[0] for r in frozen.rows()) == ["position", "removed"]
    run(C, "take", frozen.out, "1-2")
    (frozen.app / "plants" / "home" / "two.html").unlink()
    frozen.write("one", "고사리", "p { margin-left: 40px }")
    frozen.freeze()
    said, _ = run(C, "check", frozen.out)
    assert "by eye: is it out of the list?" in said and "by eye: compare the pictures" in said and {r["html"] for r in frozen.log()} == {"todo"}
    said, _ = run(C, "check", frozen.out, "--seen", "1,2")
    assert {r["html"] for r in frozen.log()} == {"done"} and "1 screens are in the code" in said
    assert "0 to upload" in frozen.freeze()[0]


def test_an_upload_waits_until_a_document_is_wholly_new(trial):
    trial.sent("one")
    S.store(trial.out / "plan.json", [{"file": "area-01.html", "title": "plants", "screens": {k: {"hash": "h", "name": k, "section": "plants/home", "area": "plants"} for k in ("one", "two")}}])
    assert "run freeze again" in run(S, "capture", trial.out, "id1")[1]


def test_the_log_is_the_one_of_link_figma_and_html(trial, monkeypatch):
    trial.sent("one")
    rows = [{"t": "2026-12-26T10:00:00", "doc": "plants", "frame": "one", "layer": "title", "kind": "text", "old": "가", "new": "나", "key": None, "html": "todo", "note": "written by hand"}]
    (trial.out / "changes.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in copy.deepcopy(rows)), encoding="utf-8")
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        C.fl.cmd_catchup(C.config(trial.out), C.argparse.Namespace(doc=None))
    assert "1 rows for the HTML to follow" in out.getvalue() and C.picked(trial.out) == rows
    S.store(trial.out / "plan.json", [])
    monkeypatch.setattr(S.pp, "browser", contextlib.nullcontext)
    monkeypatch.setattr(S, "served", lambda *a: None)
    assert run(S, "capture", trial.out, "id1")[1] is None, "a row without a place in Figma stops no upload"
