"""Tests for the preflight (fth_preflight.py): each rule F1-F11 on a small made-up read, the example project clean,
its planted faults caught, config values taking effect.

Run (from anywhere):
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with pytest python -X utf8 -B -m pytest \
      -p no:cacheprovider "<skill dir>/scripts/tests/test_preflight.py"
Every result is written to a temporary folder, never into the skill folder.
"""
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
import fth_example as X  # noqa: E402
import fth_preflight as PF  # noqa: E402

EX = C.SKILL / "examples"


# --- a small read, built per test -----------------------------------------------------------------------------------
def solid(c="#111111", **kw):
    return dict({"t": "SOLID", "a": 1, "c": c}, **kw)


def lay(id, name, type="RECTANGLE", box=(100, 100, 200, 60), p="1:1", **kw):
    o = {"id": id, "name": name, "type": type, "p": p, "box": list(box)}
    if type != "GROUP":
        o["fills"] = kw.pop("fills", [solid()])
    if type == "TEXT":
        s = kw.pop("s", "글자")
        o["text"] = {"s": s, "n": len(s), "fonts": [kw.pop("font", "Noto Sans KR")], "min": 20, "max": 20, "vars": []}
        if "ts" in kw:
            o["text"]["ts"] = kw.pop("ts")
    o.update(kw)
    return o


def read_of(layers, name="page:test", w=1920, h=1080, **kw):
    F = dict({"id": "1:1", "name": name, "type": "FRAME", "box": [0, 0, w, h], "fills": [solid("#ffffff")], "kids": len(layers),
              "lm": "NONE", "w": w, "h": h, "hidden": 0, "layers": layers}, **kw)
    return {"version": 1, "page": "Test", "separator": ":", "tops": [{"id": "1:1", "name": name, "w": w, "h": h},
                                                                      {"id": "2:1", "name": "page:other", "w": w, "h": h}],
            "frames": [F], "sizes": {"hh": [2000, 2000], "small": [100, 100]}}


def cfg_of(kind="document", **over):
    over.setdefault("pages", [{"name": "test", "frame": "page:test", "kind": kind}])
    return C.load_config(None, **over)


H1 = lay("1:2", "h1:title", "TEXT")
GO = [{"on": "ON_CLICK", "do": [{"type": "NODE", "to": "2:1", "nav": "NAVIGATE"}]}]


def found(layers, cfg=None, **frame):
    """{(rule, level)} of the findings on a frame holding H1 and `layers`."""
    rows, head = PF.evaluate(cfg or cfg_of(), read_of([H1] + layers, **frame))
    return {(it["rule"], it["level"]) for it in rows[0]["items"]}, rows[0]["items"]


def has(layers, rule, level="error", cfg=None, **frame):
    return (rule, level) in found(layers, cfg, **frame)[0]


# --- the rules ------------------------------------------------------------------------------------------------------
def test_a_clean_frame_has_no_finding():
    s, items = found([lay("1:3", "link:go", react=GO), lay("1:4", "text:note", "TEXT")])
    assert not [i for i in items if i["level"] != "info"], items


def test_f1_names():
    assert has([lay("1:3", "linc:go")], "F1")                                   # an unknown prefix is an error, not ignored
    assert has([lay("1:3", "link:Go There", react=GO)], "F1")                  # a name outside [a-z0-9-]
    assert has([lay("1:3", "text:a", "TEXT"), lay("1:4", "text:a", "TEXT")], "F1")   # one name twice in a frame
    assert not has([lay("1:3", "Rectangle 12")], "F1") and not has([lay("1:3", "Note: draft")], "F1")
    assert has([lay("1:3", "h2:x")], "F1")                                      # a heading on a layer that is not text
    assert has([lay("1:3", "h1:second", "TEXT")], "F1")                         # two h1
    assert has([lay("1:3", "h3:deep", "TEXT")], "F1", "warn")                   # h1 then h3
    assert has([lay("1:3", "section:about", "FRAME", kids=0)], "F1")            # a section without a heading
    assert has([lay("1:3", "item:one", "TEXT")], "F1")                          # an item outside a list
    assert has([lay("1:3", "list:facts", "FRAME", kids=0)], "F1")
    assert has([lay("1:3", "button:close", fills=[solid()])], "F1")             # an icon-only button without a description
    assert not has([lay("1:3", "button:close", notes=["닫기"])], "F1")


def test_f1_table_rows():
    rows = [lay("1:3", "table:prices", "FRAME", kids=2), lay("1:4", "row", "FRAME", p="1:3", kids=2), lay("1:5", "a", "TEXT", p="1:4"),
            lay("1:6", "b", "TEXT", p="1:4"), lay("1:7", "row", "FRAME", p="1:3", kids=1), lay("1:8", "c", "TEXT", p="1:7")]
    assert has(rows, "F1")
    assert not has(rows + [lay("1:9", "d", "TEXT", p="1:7")], "F1")


def test_f2_invisible_click_area():
    assert has([lay("1:3", "link:ghost", fills=[], react=GO)], "F2")                       # no fill, no stroke, nothing inside
    assert has([lay("1:3", "link:ghost", fills=[solid(a=0)], react=GO)], "F2")             # every fill at alpha 0
    assert has([lay("1:3", "link:ghost", op=0, react=GO)], "F2")                           # opacity 0
    assert has([lay("1:3", "Rectangle 1", fills=[], react=GO)], "F2")                      # a reaction on an invisible layer, no role
    group = [lay("1:3", "link:card", "FRAME", fills=[], kids=1, react=GO), lay("1:4", "label", "TEXT", p="1:3")]
    assert not has(group, "F2")                                                            # what is inside it shows
    assert not has([lay("1:3", "section:quiet", "FRAME", fills=[], kids=1), lay("1:4", "h2:x", "TEXT", p="1:3")], "F2")


def test_f3_share_of_the_frame():
    big = lay("1:3", "link:all", box=(0, 0, 1920, 1080), react=GO)
    third = lay("1:3", "link:third", box=(0, 0, 1920, 360), react=GO)
    assert has([big], "F3") and has([third], "F3", "warn") and not has([third], "F3")
    assert has([third], "F3", cfg=cfg_of(click_cover={"warn": 0.15, "error": 0.30}))      # a stricter project
    assert not has([third], "F3", "warn", cfg=cfg_of(click_cover={"warn": 0.4, "error": 0.8}))
    assert has([], "F3", react=GO)                                                         # the frame itself
    small = lay("1:3", "link:tiny", box=(10, 10, 30, 30), react=GO)
    assert has([small], "F3a", "warn", name="page:test@phone",
               cfg=cfg_of(pages=[{"name": "test", "frame": "page:test@phone", "kind": "screen"}]))
    assert not has([small], "F3a", "warn")


def test_f4_link_target():
    assert has([lay("1:3", "link:go")], "F4")
    assert has([lay("1:3", "link:go", react=[{"on": "ON_CLICK", "do": [{"type": "NODE", "to": "99:9", "nav": "NAVIGATE"}]}])], "F4")
    assert not has([lay("1:3", "link:go", react=[{"on": "ON_CLICK", "do": [{"type": "URL", "url": "https://example.com/"}]}])], "F4")
    table = cfg_of(links={"source": "prototype", "table": {"go": "https://example.com/"}})
    assert not has([lay("1:3", "link:go")], "F4", cfg=table)                               # the table fills what Figma lacks
    only_table = cfg_of(links={"source": "table", "table": {}})
    assert has([lay("1:3", "link:go", react=GO)], "F4", cfg=only_table)                    # the prototype is not read


def test_f5_f6_pictures():
    img = [{"t": "IMAGE", "a": 1, "hash": "hh", "mode": "FILL"}]
    assert has([lay("1:3", "Rectangle 7", fills=img)], "F5")                               # a picture without a name
    assert has([lay("1:3", "img:photo", fills=img)], "F6")                                 # no description
    assert not has([lay("1:3", "img:photo", fills=img, notes=["사진"])], "F6")
    assert not has([lay("1:3", "img:photo", fills=img, notes=["decorative"])], "F6")
    assert not has([lay("1:3", "img:photo", fills=img)], "F6", cfg=cfg_of(alt={"source": "annotation", "table": {"photo": "사진"}}))
    assert has([lay("1:3", "img:photo")], "F1")                                            # no picture in it
    assert has([lay("1:3", "img:photo", fills=[{"t": "IMAGE", "a": 1, "hash": "small", "mode": "FILL"}], notes=["x"])], "F5", "warn")
    two = [lay("1:3", "img:photo", fills=img, notes=["x"]), lay("1:4", "img:photo", fills=[{"t": "IMAGE", "a": 1, "hash": "other"}], notes=["x"])]
    assert has(two, "F5")                                                                  # one name, two pictures
    assert has([], "F5", fills=img)                                                        # a picture as the frame's own fill
    assert has([lay("1:3", "drawing:plan", "GROUP", sub={"n": 2, "vec": 0, "img": 1, "txt": 0}, notes=["x"])], "F1")


def test_f5_a_picture_merged_into_a_button_points_to_the_original_page():
    # Issue #158, item 8: a picture flattened into a button (or left unnamed inside one) is fixed in the page that
    # was sent to Figma, not in the Figma layers, which the next upload would replace.
    img = [{"t": "IMAGE", "a": 1, "hash": "hh", "mode": "FILL"}]
    merged = [lay("1:3", "button:play", fills=img, notes=["재생"])]
    inside = [lay("1:3", "link:home", "FRAME", fills=[], kids=1, react=GO), lay("1:4", "Image", fills=img, p="1:3")]
    for layers, owner in ((merged, "button:play"), (inside, "link:home")):
        s, items = found(layers)
        f5 = [i for i in items if i["rule"] == "F5" and i["level"] == "error"]
        assert len(f5) == 1, items
        assert "원본 페이지" in f5[0]["do"] and "HTML to Figma" in f5[0]["do"] and owner in f5[0]["detail"], f5
    s, items = found([lay("1:3", "button:play", fills=img)])               # merged and without a description: F1 too
    f1 = [i["do"] for i in items if i["rule"] == "F1" and i["level"] == "error"]
    assert len(f1) == 1 and "원본 페이지" in f1[0], items
    s, items = found([lay("1:3", "button:close", fills=[solid()])])         # an icon button drawn in Figma: as before
    assert [i["do"] for i in items if i["rule"] == "F1"] == ["버튼의 주석(annotation)에 무엇을 하는 버튼인지 써 주세요."]
    s, items = found([lay("1:3", "Rectangle 7", fills=img)])                # a picture outside any button: as before
    assert [i["do"] for i in items if i["rule"] == "F5"] == ["레이어 이름을 img:<파일 이름>으로 바꿔 주세요. 예: img:site-plan"]


def test_f7_text_stays_text():
    img = [{"t": "IMAGE", "a": 1, "hash": "hh", "mode": "FILL"}]
    assert has([lay("1:3", "img:title-main", fills=img, notes=["x"])], "F7", "warn")
    glyphs = [lay("1:3", "Group 4", "GROUP", box=(100, 100, 300, 40), kids=5)] + \
             [lay(f"1:{10 + i}", "Vector", "VECTOR", box=(100 + i * 60, 100, 40, 40), p="1:3") for i in range(5)]
    assert has(glyphs, "F7", "warn")
    assert has([lay("1:3", "Group 9", "GROUP", sub={"n": 301, "vec": 300, "img": 0, "txt": 0, "over": False}, pile=True)], "F1", "warn")


def test_f8_f9_only_on_screens():
    loose = [lay("1:3", "text:body", "TEXT"), lay("1:4", "Card", "FRAME", kids=2, lm="NONE"),
             lay("1:5", "a", p="1:4", fills=[solid(v="color/a")]), lay("1:6", "b", p="1:4", fills=[solid(v="color/a")])]
    assert not has(loose, "F8", "warn") and not has(loose, "F9", "warn")
    screen = cfg_of("screen")
    assert has(loose, "F8", "warn", cfg=screen) and has(loose, "F9", "warn", cfg=screen)
    bound = [lay("1:3", "text:body", "TEXT", fills=[solid(v="color/text")], ts="type/body"),
             lay("1:4", "Card", "FRAME", kids=2, lm="VERTICAL", gap=16, pad=[0, 0, 0, 0], lb=["itemSpacing"], fills=[solid(v="color/a")])]
    s, items = found(bound, cfg=screen, lm="VERTICAL", gap=0, pad=[0, 0, 0, 0], lb=[], fills=[solid(v="color/bg")])
    assert ("F9", "warn") not in s, items
    assert {i["detail"] for i in items if i["rule"] == "F8"} == {"h1:title"}   # only the shared heading, which binds nothing


def test_f10_fonts_and_f11_hidden():
    t = lay("1:3", "text:body", "TEXT", font="Some Desktop Font")
    assert has([t], "F10", "warn", cfg=cfg_of(fonts={"families": ["Noto Sans KR"], "css": []}))
    assert has([t], "F10", "info") and not has([t], "F10", "warn")                         # no list: families are only listed
    assert has([lay("1:3", "link:go", vis=False, react=GO)], "F11", "warn")
    assert not has([lay("1:3", "link:go", vis=False, react=GO)], "F4")                     # a hidden layer is not converted


def test_kind_is_proposed_never_assumed():
    cfg = C.load_config(None)
    rows, head = PF.evaluate(cfg, read_of([H1]))
    assert rows[0]["info"]["kind"] is None and rows[0]["info"]["proposed"] == "document" and head
    rows, head = PF.evaluate(cfg, read_of([H1], w=1440, h=2000, lm="VERTICAL"))
    assert rows[0]["info"]["proposed"] == "screen"
    rows, head = PF.evaluate(cfg, read_of([H1], w=1000, h=1000))
    assert rows[0]["info"]["proposed"] is None


def test_a_frame_drawn_for_one_width_takes_the_kind_of_its_page():
    cfg = cfg_of("screen")                                  # the config names the PC frame only
    for width in ("pad", "phone"):
        rows, head = PF.evaluate(cfg, read_of([H1], name=f"page:test@{width}", w=820, h=1180))
        info = rows[0]["info"]
        assert (info["name"], info["kind"], info["width"]) == ("test", "screen", width) and not head, head
        assert ("F9", "warn") not in {(i["rule"], i["level"]) for i in rows[0]["items"]}   # one child: nothing to lay out
    loose = [lay("1:3", "a", "TEXT"), lay("1:4", "b", "TEXT")]
    rows, _ = PF.evaluate(cfg, read_of([H1] + loose, name="page:test@pad"))
    assert ("F9", "warn") in {(i["rule"], i["level"]) for i in rows[0]["items"]}           # and the screen rules apply to it
    rows, head = PF.evaluate(cfg, read_of([H1], name="page:elsewhere@pad"))                # a page the config does not have
    assert rows[0]["info"]["kind"] is None and len(head) == 1 and "elsewhere" in head[0]["what"]
    # a page the config names without a frame: the frame called page:<name> is it
    by_name = C.load_config(None, pages=[{"name": "test", "kind": "document"}])
    rows, head = PF.evaluate(by_name, read_of([H1]))
    assert rows[0]["info"]["kind"] == "document" and not head
    # but a PC frame is not taken for a page whose own frame is another one
    other = C.load_config(None, pages=[{"name": "test", "frame": "Frame 12", "kind": "screen"}])
    rows, head = PF.evaluate(other, read_of([H1]))
    assert rows[0]["info"]["kind"] is None and head


def test_a_section_s_heading_may_be_the_page_s_h1():
    def errors(layers):
        rows, _ = PF.evaluate(cfg_of(), read_of(layers))
        return [i for i in rows[0]["items"] if i["level"] == "error"]
    hero = lay("1:3", "section:hero", "FRAME", kids=2)
    assert not errors([hero, lay("1:2", "h1:title", "TEXT", p="1:3"), lay("1:4", "text:lead", "TEXT", p="1:3")])
    said = errors([H1, hero, lay("1:4", "text:lead", "TEXT", p="1:3"), lay("1:5", "Heading", "TEXT", p="1:3")])
    assert [(i["rule"], i["layer"]) for i in said] == [("F1", "section:hero")] and "h1~h6" in said[0]["what"]
    deep = [H1, hero, lay("1:4", "Column", "FRAME", p="1:3", kids=1), lay("1:5", "h3:deep", "TEXT", p="1:4")]
    assert not errors(deep)                                                                # any level, at any depth


def test_f7_one_vector_that_was_text():
    word = lay("1:3", "email-label", "VECTOR", box=(100, 100, 240, 30), vp=5)             # every letter one closed shape
    s, items = found([word])
    hit = [i for i in items if i["rule"] == "F7"]
    assert len(hit) == 1 and hit[0]["level"] == "warn" and hit[0]["layer"] == "email-label" and "5" in hit[0]["detail"]
    assert has([dict(word, vp=PF.OUTLINE_PATHS)], "F7", "warn")
    assert not has([dict(word, vp=PF.OUTLINE_PATHS - 1)], "F7", "warn")                    # a line, an arrow
    assert not has([lay("1:3", "Vector 3", "VECTOR")], "F7", "warn")                       # the read gave no path count
    assert not has([dict(word, vis=False)], "F7", "warn")
    assert not has([dict(word, name="drawing:wordmark", notes=["x"])], "F7", "warn")       # named as what it is
    for outer in ("drawing:logo", "img:photo", "button:send", "link:home"):
        kw = {"react": GO} if outer.startswith("link") else {}
        box = [lay("1:3", outer, "FRAME", kids=2, notes=["x"], **kw), lay("1:4", "label", "TEXT", p="1:3"), dict(word, id="1:5", p="1:3")]
        assert not has(box, "F7", "warn"), outer
    assert has([lay("1:3", "Card", "FRAME", kids=1), dict(word, id="1:5", p="1:3")], "F7", "warn")   # a plain box does not excuse it
    # with a text role on it, it is an error, and the finding says what it looks like
    s, items = found([dict(word, name="text:brand")])
    f1 = [i for i in items if i["rule"] == "F1" and i["level"] == "error"]
    assert len(f1) == 1 and "F7" in f1[0]["detail"] and "윤곽선" in f1[0]["do"] and ("F7", "warn") not in s
    s, items = found([lay("1:3", "text:brand", "FRAME", kids=0)])
    f1 = [i for i in items if i["rule"] == "F1" and i["level"] == "error"]
    assert len(f1) == 1 and "F7" not in f1[0]["detail"] and "윤곽선" not in f1[0]["do"]    # a box is not an outline
    glyphs = [lay("1:3", "h2:sub", "GROUP", box=(100, 100, 300, 40), kids=5)] + \
             [lay(f"1:{10 + i}", "Vector", "VECTOR", box=(100 + i * 60, 100, 40, 40), p="1:3") for i in range(5)]
    assert "F7" in next(i for i in found(glyphs)[1] if i["rule"] == "F1" and i["level"] == "error")["detail"]


def test_f9_a_group_is_not_a_layout():
    screen = cfg_of("screen")
    auto = dict(lm="VERTICAL", gap=0, pad=[0, 0, 0, 0], lb=[], fills=[solid(v="color/bg")])

    def f9(layers, cfg=screen):
        return [i for i in found(layers, cfg=cfg, **auto)[1] if i["rule"] == "F9"]
    texts = [lay("1:3", "Group 1", "GROUP", kids=2), lay("1:4", "a", "TEXT", p="1:3"), lay("1:5", "b", "TEXT", p="1:3")]
    hit = f9(texts)
    assert len(hit) == 1 and hit[0]["level"] == "warn" and hit[0]["detail"] == "Group 1" and "그룹" in hit[0]["do"]
    assert not f9(texts, cfg_of())                                                         # a document is exempt
    assert f9([lay("1:3", "Group 2", "GROUP", kids=2), lay("1:4", "Card", "FRAME", p="1:3", kids=0, lm="VERTICAL"), lay("1:5", "dot", p="1:3")])
    assert f9([lay("1:3", "Group 3", "GROUP", kids=2), lay("1:4", "button:go", p="1:3", notes=["가기"]), lay("1:5", "dot", p="1:3")])
    assert not f9([lay("1:3", "icon", "GROUP", kids=2), lay("1:4", "dot", p="1:3"), lay("1:5", "ring", p="1:3")])   # only shapes: an icon
    assert not f9([lay("1:3", "Group 4", "GROUP", kids=2), lay("1:4", "a", "TEXT", p="1:3"), lay("1:5", "b", "TEXT", p="1:3", vis=False)])
    both = texts + [lay("1:6", "form", "FRAME", kids=2, lm="NONE"), lay("1:7", "c", "TEXT", p="1:6"), lay("1:8", "d", "TEXT", p="1:6")]
    hit = f9(both)
    assert len(hit) == 1 and "2개" in hit[0]["what"] and hit[0]["detail"] == "Group 1, form"   # one finding, with the count


def test_f10_a_font_the_figma_account_lacks():
    t = lay("1:3", "text:body", "TEXT", font="Some Desktop Font")
    t["text"]["missing"] = True
    web = cfg_of(fonts={"families": ["Some Desktop Font", "Noto Sans KR"], "css": []})
    for cfg in (cfg_of(), web):                                                            # whatever the web can load
        hit = [i for i in found([t], cfg=cfg)[1] if i["rule"] == "F10" and i["level"] == "warn"]
        assert len(hit) == 1 and "Some Desktop Font" in hit[0]["what"] and "계정" in hit[0]["what"] and hit[0]["layer"] == "text:body"
    two = [t, dict(lay("1:4", "text:more", "TEXT", font="Some Desktop Font"))]
    two[1]["text"]["missing"] = True
    hit = [i for i in found(two)[1] if i["rule"] == "F10" and i["level"] == "warn"]
    assert len(hit) == 1 and "2개" in hit[0]["detail"]                                     # one finding per font
    assert not has([dict(t, vis=False)], "F10", "warn")
    assert not has([lay("1:3", "text:body", "TEXT", font="Some Desktop Font")], "F10", "warn")


def test_exceptions_and_the_separator():
    big = lay("1:3", "link:all", box=(0, 0, 1920, 1080), react=GO)
    ok = cfg_of(exceptions=[{"rule": "F3", "page": "test", "layer": "link:all", "reason": "a cover that is one link"}])
    s, items = found([big], cfg=ok)
    assert ("F3", "error") not in s and any(i["level"] == "info" and "예외" in i["what"] for i in items)
    assert not PF.blocked(PF.evaluate(ok, read_of([H1, big]))[0])
    try:
        cfg_of(exceptions=[{"rule": "F3"}])
        raise AssertionError("an exception without a reason was accepted")
    except SystemExit:
        pass
    bar = C.load_config(None, separator="|", pages=[{"name": "test", "frame": "page|test", "kind": "document"}])
    r = read_of([lay("1:2", "h1|title", "TEXT"), lay("1:3", "linc|go")], name="page|test")
    r["separator"] = "|"
    assert ("F1", "error") in {(i["rule"], i["level"]) for i in PF.evaluate(bar, r)[0][0]["items"]}
    assert C.split_role("link:about") == ("link", "about", None, None)
    assert C.split_role("page:plan@phone") == ("page", "plan", "phone", None)
    assert C.split_role("page:plan@pad (derived)")[:3] == ("page", "plan", "pad")
    assert C.split_role("Frame 12") == (None, None, None, None)


# --- the example ----------------------------------------------------------------------------------------------------
def test_the_example_is_clean_and_its_faults_are_caught():
    cfg = C.load_config(EX / "config.yaml")
    rows, head = PF.evaluate(cfg, PF.load_read(EX / "read_pavilion.json"))
    assert len(rows) == 4 and not head
    assert not [i for r in rows for i in r["items"] if i["level"] != "info"], [i for r in rows for i in r["items"]]
    strict = C.load_config(EX / "faulty" / "config.yaml", exceptions=[])
    rows, _ = PF.evaluate(strict, PF.load_read(EX / "faulty" / "read_faulty.json"))
    got = {(i["rule"], i["layer"]) for i in rows[0]["items"] if i["level"] == "error"}
    assert {("F3", "link:everything"), ("F2", "link:ghost"), ("F3", "link:ghost"), ("F5", "Rectangle 7")} <= got, got
    assert PF.blocked(rows)
    accepted = C.load_config(EX / "faulty" / "config.yaml")
    assert not PF.blocked(PF.evaluate(accepted, PF.load_read(EX / "faulty" / "read_faulty.json"))[0])


def test_the_review_page_has_a_cropped_picture_per_finding():
    with tempfile.TemporaryDirectory() as td:
        dst = X.setup(pathlib.Path(td) / "p")
        strict = C.load_config(dst / "faulty" / "config.yaml", exceptions=[])
        n = PF.preflight(strict, dst / "faulty" / "read_faulty.json", dst / "faulty" / "work" / "shots", dst / "faulty" / "work" / "reports")
        assert n["error"] >= 4 and n["blocked"]
        res = json.loads((n["run"] / "result.json").read_text(encoding="utf-8"))
        boxed = [i for r in res["rows"] for i in r["items"] if i["level"] == "error" and i["box"]]
        assert boxed and all(i.get("crop") and (n["run"] / i["crop"]).exists() for i in boxed)
        page = (n["run"] / "review.html").read_text(encoding="utf-8")
        assert "고칠 것" in page and "link:ghost" in page and "<img src='c001.png'" in page
        from PIL import Image
        assert Image.open(n["run"] / boxed[0]["crop"]).size[0] > 20


def test_saved_answers_in_the_shapes_tools_save_them():
    read = json.loads((EX / "read_pavilion.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        (td / "a.json").write_text(json.dumps({"result": read}), encoding="utf-8")
        (td / "b.json").write_text(json.dumps([{"type": "text", "text": json.dumps(read)}]), encoding="utf-8")
        (td / "c.json").write_text(json.dumps({"error": "no page named X", "pages": ["A"]}), encoding="utf-8")
        assert len(PF.load_read(td / "a.json")["frames"]) == 4 and len(PF.load_read(td / "b.json")["frames"]) == 4
        try:
            PF.load_read(td / "c.json")
            raise AssertionError("an error answer was read as a page")
        except SystemExit as e:
            assert "no page named X" in str(e)
        # a frame picture returned by shot_<frame>.js as base64 text
        import base64
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (960, 540), "#888888").save(buf, "JPEG")
        (td / "shot_1-2.json").write_text(json.dumps({"shot": "1:2", "b64": base64.b64encode(buf.getvalue()).decode()}), encoding="utf-8")
        pics = PF.load_shots(td, read)
        assert pics["1:2"][0].size == (960, 540) and pics["1:2"][1] == 0.5


def test_the_scripts_for_figma_are_written_into_the_project_and_parse():
    node = shutil.which("node")
    with tempfile.TemporaryDirectory() as td:
        work = pathlib.Path(td) / "work"
        cfg = C.load_config(EX / "config.yaml")
        js, save = PF.figma_js(cfg, work)
        text = js.read_text(encoding="utf-8")
        assert "const C = __CFG__" not in text and '"page": "Pavilion"' in text and '"page:cover"' in text and save.name == "read_Pavilion.json"
        files = [js] + [f for f, _ in PF.shot_js(work, PF.load_read(EX / "read_pavilion.json"))] + [PF.svg_js(work, "2:5")[0]]
        for name, values in (("heavy-copy.js", {"page": "Pavilion", "frame": "2:2", "heavy": 300}), ("heavy-drop.js", {"page": "Pavilion"})):
            f = work / name
            f.write_text(PF.render_js(name, values), encoding="utf-8")
            files.append(f)
        assert len(files) == 8
        try:
            C.folder(cfg, "work", C.SKILL / "examples" / "work")
            raise AssertionError("a folder inside the skill was accepted")
        except SystemExit:
            pass
        if not node:
            return
        for f in files:   # use_figma runs the text as the body of an async function
            wrapped = f.with_suffix(".check.mjs")
            wrapped.write_text("async function run(figma) {\n" + f.read_text(encoding="utf-8") + "\n}\n", encoding="utf-8")
            r = subprocess.run([node, "--check", str(wrapped)], capture_output=True, text=True)
            assert r.returncode == 0, f"{f.name}: {r.stderr[:400]}"


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
