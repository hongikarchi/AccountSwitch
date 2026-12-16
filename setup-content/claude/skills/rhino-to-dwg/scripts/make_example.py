"""A made-up office and a made-up house, to prove the skill on a PC and to test it: an office DWG and CTB, a cad.json, the sheets' lists.

    uv run --no-project --python 3.13 --with ezdxf --with pythonnet --with shapely --with numpy --with fonttools --with pyyaml \
        python -B -X utf8 make_example.py <new folder> <ACadSharp.dll>

Nothing here is an office's or a project's. Then run export_dwg.py and check_dwg.py on the folder, as SKILL.md says.
"""
import json
import shutil
import sys
from pathlib import Path

import ezdxf
import yaml
from ezdxf.addons import acadctb

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "office-dwg.yaml"
TEXT = {"style": "NOTE", "layer": "G-TEXT-S", "height": 150}
LAYERS = {"A-WALL": 4, "A-GLASS": 3, "A-DOOR": 3, "A-FURN": 2, "A-OVER": 8, "A-FAR": 9, "A-DETL": 3, "A-FILL": 254, "G-AXIS": 1, "G-MARK": 7, "G-CELL": 8,
          "G-DIM": 1, "G-SHEET": 7, "G-TEXT-S": 2, "G-TEXT-L": 3, "G-AREA": 2, "A-MIX": 8}
PENS = {4: 0.30, 3: 0.18, 2: 0.09, 8: 0.05, 9: 0.02, 1: 0.02, 7: 0.13, 10: 0.12}


def word(tag, of, at, height, justify="center", **more):
    return dict({"tag": tag, "from": of, "at": at, "height": height, "layer": "G-TEXT-S", "justify": justify}, **more)


def ours(block, attributes, definition, when=None, **insert):
    return dict({"when": when} if when else {}, object="block", block=block, source="ours", layer="G-MARK", lineLayer="G-MARK", attributes=attributes,
                text=TEXT, insert=dict({"scale": 1}, **insert), definition=definition)


def records():
    """A cad.json of the design system's form, version 1, for an office that does not exist."""
    leader = {"object": "leader", "layer": "G-MARK", "dimstyle": "DIM_{s}", "leader": {"arrow": 160, "dot": 90, "dotBlock": "DOT"}, "text": TEXT}
    entry = [[-160, 0], [160, 280], [160, -280]]
    return {
        "version": 1,
        "standard": {
            "template": "office.dwg", "ctb": "office.ctb", "codepage": "ANSI_949", "version": "AC1027", "units": "mm", "space": "model",
            "cell": [42000, 29700], "ltscale": 100, "textStyle": "NOTE", "dimScales": [10, 20, 50, 100, 200],
            "textSizes": [{"upTo": 2.0, "layer": "G-TEXT-S", "height": 150}, {"upTo": 99, "layer": "G-TEXT-L", "height": 300}],
            "insert": {"numbers": {"box-to-name": 140, "level-apex": 1.8, "level-plan": 295}},
            "patternScale": {"base": 80},
            "addedLayers": {"A-DEMO": {"color": 10, "linetype": "HID-100"}, "A-LATER": {"color": 6, "linetype": "Continuous"}},
            "delivery": {"main": "보기도면(<yymmdd>).dwg", "folder": "xref", "files": ["x-plan", "x-elev", "x-section", "x-detail"], "attach": ".\\xref\\<file>.dwg"}},
        "parts": {
            "grid-bubble": [ours("BUBBLE", [word("NAME", "label", [0, 0], 190)], [{"circle": [0, 0, 240]}, {"line": [[0, -240], [0, -470]]}],
                                 rotation="tail-to-axis", upright="place-turns")],
            "section-mark": [ours("SECTION", [word("NAME", "top", [0, 130], 170), word("SHEET", "ref", [0, -130], 140)],
                                  [{"circle": [0, 0, 280]}, {"solid": [[0, 396], [-396, 0], [396, 0]], "minus": [0, 0, 280]}], rotation="look", upright="place-stays")],
            "callout": [dict(ours("DETAIL", [word("NAME", "top", [0, 120], 140), word("SHEET", "ref", [8, -110], 140)],
                                  [{"circle": [0, 0, 260]}, {"line": [[-260, 0], [260, 0]]}], base="centre", rotation="none", upright="place-stays"),
                             lines={"area": {"layer": "G-AREA", "linetype": "DETAIL-{s}", "scales": [25, 90]}, "leader": {"layer": "G-MARK"}})],
            "level-mark": [
                {"when": {"view": "section"}, "object": "block", "block": "LEVEL", "source": "office", "layer": "G-MARK",
                 "attributes": [{"tag": "NAME", "from": "name"}, {"tag": "H", "from": "height"}], "insert": {"scale": 50}},
                {"when": {"view": "plan"}, "object": "block", "block": "LEVEL-P", "source": "office", "layer": "G-MARK",
                 "attributes": [{"tag": "FL", "from": "height"}, {"tag": "FL", "from": "name"}], "insert": {"scale": 0.5}}],
            "room-name": [
                {"when": {"mode": "inside", "lines": "one"}, "object": "block", "block": "ROOM", "source": "office", "layer": "G-MARK",
                 "attributes": [{"tag": "NAME", "from": "name"}], "insert": {"scale": 50}},
                dict(ours("ROOM-AREA", [word("NAME", "name", [7, 3], 3), word("AREA", "area", [7, -4.5], 2.4)],
                          [{"polyline": [[0, 0], [14, 0], [14, 6], [0, 6]], "closed": True, "color": 1}], {"mode": "inside", "lines": "two"}, scale=50))],
            "view-title": [ours("TITLE", [word("NO", "number", [-130, 130], 550, "right"), word("NAME", "name", [0, 300], 330, "left"),
                                          word("SCALE", "scale", [0, -180], 140, "left", format="SCALE {value}")], [{"line": [[0, 0], [5000, 0]]}], {"form": "firm"})],
            "north-arrow": [ours("NORTH", [], [{"circle": [0, 0, 500]}, {"solid": [[-30, 0], [30, 0], [30, 500], [-30, 500]]},
                                               {"text": "N", "at": [0, 700], "height": 300, "layer": "G-TEXT-L", "justify": "center"}], {"form": "firm"}, rotation="north")],
            "entry-mark": [ours(name, [word("NAME", "value:the entrance name", [320, 0], 180, "left")], [{"polyline": entry, "closed": True}, *more],
                                {"medium": "firm", "kind": kind}, rotation="way-in", upright="place-turns")
                           for name, kind, more in (("ENTRY", "main", [{"solid": entry}]), ("ENTRY-2", "secondary", []))],
            "sheet-frame": [{"object": "block", "block": "FRAME", "source": "office", "layer": "G-SHEET", "attributes": [], "insert": {"scale": 1},
                             "words": {"title": {"at": [40800, 3600]}, "scale": {"at": [40800, 3000], "format": "{value} (A3)"}, "number": {"at": [40800, 1200]}},
                             "text": {"style": "NOTE", "layer": "G-TEXT-S", "height": 200}}],
            "dimension": [{"when": {"side": side}, "object": "dimension", "layer": "G-DIM", "dimstyle": style} for side, style in (("outer", "DIM_{s}"), ("inner", "DIM_{s}(I)"))],
            "leader-label": [dict(leader, when={"medium": "firm"})],
            "material": [{"object": "hatch", "layer": "A-FILL", "fills": {"#cccccc": 253}, "layers": {"mix": "A-MIX"},
                          "patterns": {
                              "mix": [{"max": 5, "hatch": [{"pattern": "ANSI31", "scale": 8, "angle": 25}, {"pattern": "ANSI32", "scale": 12, "angle": 0, "color": 252}]},
                                      {"min": 20, "max": 40, "hatch": [{"pattern": "SOLID"}]}],
                              "panel": [{"min": 20, "hatch": []}],
                              "batt": [{"min": 20, "hatch": [], "line": "BATTING"}],
                          }}],
        },
    }


def office():
    """The office's standard drawing: layers, linetypes, styles, its own blocks and its frame."""
    doc = ezdxf.new("R2013", units=4)
    doc.header["$LTSCALE"], doc.header["$DIMSTYLE"] = 100, "DIM_100"
    for family, pattern in (("HID", [0.3, 0.2, -0.1]), ("CEN", [1.2, 0.9, -0.1, 0.1, -0.1])):
        for scale in (10, 20, 50, 100, 200):
            doc.linetypes.add("%s-%02d" % (family, scale), pattern)
    for scale in (25, 90):
        doc.linetypes.add("DETAIL-%d" % scale, [0.8, 0.6, -0.2])
    doc.linetypes.add("BATTING", [0.4, 0.1, -0.3])
    for name, color in LAYERS.items():
        doc.layers.add(name, color=color)
    doc.layers.get("G-CELL").dxf.plot = 0
    doc.styles.add("NOTE", font="malgun.ttf")
    for scale in (10, 20, 50, 100, 200):
        for name in ("DIM_%d" % scale, "DIM_%d(I)" % scale):
            doc.dimstyles.add(name, dxfattribs={"dimtxsty": "NOTE", "dimscale": scale, "dimtxt": 1.5, "dimasz": 1.0, "dimexo": 1.0, "dimexe": 0.8, "dimtad": 1, "dimdec": 0})
    level = doc.blocks.new("LEVEL")
    level.add_line((0, 0), (28, 0), dxfattribs={"layer": "G-MARK"})
    level.add_attdef("NAME", (4, 1), height=3, dxfattribs={"layer": "G-TEXT-S", "style": "NOTE"})
    level.add_attdef("H", (4, -4), height=3, dxfattribs={"layer": "G-TEXT-S", "style": "NOTE"})
    plan = doc.blocks.new("LEVEL-P")
    plan.add_circle((295, 0), 295, dxfattribs={"layer": "G-MARK"})
    for y in (-200, 200):
        plan.add_attdef("FL", (700, y), height=300, dxfattribs={"layer": "G-TEXT-S", "style": "NOTE"})
    room = doc.blocks.new("ROOM")
    room.add_lwpolyline([(0, 0), (14, 0), (14, 6), (0, 6)], close=True, dxfattribs={"layer": "G-MARK"})
    room.add_attdef("NAME", (5, 1.5), height=3, dxfattribs={"layer": "G-TEXT-S", "style": "NOTE", "halign": 1, "valign": 2, "align_point": (7, 3)})
    frame = doc.blocks.new("FRAME")
    frame.add_lwpolyline([(2000, 1000), (41000, 1000), (41000, 28700), (2000, 28700)], close=True, dxfattribs={"layer": "G-SHEET"})
    logo = frame.add_hatch(dxfattribs={"layer": "G-SHEET", "hatch_style": 2})          # a hatch with an island style and a seed point of its own
    logo.paths.add_polyline_path([(37000, 27000), (40000, 27000), (40000, 28000), (37000, 28000)], is_closed=True, flags=1)
    logo.paths.add_polyline_path([(38000, 27300), (39000, 27300), (39000, 27700), (38000, 27700)], is_closed=True, flags=16)
    logo.set_seed_points([(37100, 27100)])
    frame.add_text("SCALE", dxfattribs={"layer": "G-SHEET", "style": "NOTE", "height": 120, "insert": (37000, 3200)})
    for y, text, layer, height in ((6000, "PROJECT", "G-TEXT-L", 300), (5400, "PLACE", "G-TEXT-L", 300), (2400, "2000.00", "G-TEXT-S", 200), (1900, "SOMEBODY", "G-TEXT-S", 200)):
        frame.add_text(text, dxfattribs={"layer": layer, "style": "NOTE", "height": height, "insert": (40000, y), "halign": 2, "valign": 2, "align_point": (40800, y)})
    return doc


def lists():
    """{sheet number: its list}, in the form of references/sheet-list.md: a one-room house of 6 x 4 m."""
    def view(k, at, u0, v1, size, name=""):
        return dict(kind="view", layer="text", part="", at=at, size=size, u0=u0, v1=v1, k=k, name=name)

    def path(part, points, layer="new", pen="cut", fill="#000"):
        return dict(kind="path", layer=layer, part=part, d="M" + "L".join("%g %g" % p for p in points) + "Z", pen=pen, fill=fill)

    def lines(part, rows, layer="new", pen="seen", dash=None):
        return dict(kind="lines", layer=layer, part=part, rows=rows, pen=pen, dash=dash)

    def stool(x, y, turned=False):
        w, h = (4, 6) if turned else (6, 4)
        seat = path("furniture", [(x, y), (x + w, y), (x + w, y + h), (x, y + h)], "furniture", "thin", "#fff")
        back = lines("furniture", [[(x + 1, y), (x + 1, y + h)]] if not turned else [[(x, y + h - 1), (x + w, y + h - 1)]], "furniture")
        return dict(kind="group", layer="furniture", part="furniture", hint="stool", items=[seat, back])

    title = lambda x, y, no, name, scale: dict(kind="title", layer="text", part="", x=x, y=y, no=no, name=name, scale=scale)
    plan = [
        path("wall", [(100, 100), (160, 100), (160, 102), (100, 102)]), path("wall", [(100, 138), (160, 138), (160, 140), (100, 140)], fill="#cccccc"),
        path("paving", [(60, 150), (90, 150), (90, 160)], "context", "grey", "none"),
        lines("glass", [[(160, 102), (160, 138)]]), lines("beam-over", [[(130, 102), (130, 138)]], dash="2 1"), lines("", [[(70, 60), (190, 60)]], "context", "grey"),
        lines("door", [[(100, 110), (109, 110)]]), dict(kind="arc", layer="new", part="door-swing", c=(100, 110), r=9.0, a0=0.0, a1=90.0, pen="thin", dash="2 1"),
        stool(120, 110), stool(140, 110, turned=True), lines("axis", [[(100, 73), (100, 145)]], "grid", "axis", "6 1 1 1"),
        dict(kind="bubble", layer="grid", part="", x=100, y=70, s="X1", r=3.0),
        dict(kind="dim", layer="dimensions", part="", a=100, b=160, at=85, axis="x", ext=3.0, mid=130, s="6000", ends=[0, 6000], said=[0, 6000], scale=100),
        dict(kind="room", layer="text", part="", x=125, y=125, s="방", size=2.1, sub=None, w=11), dict(kind="room", layer="text", part="", x=145, y=125, s="아주 긴 이름의 큰 방", size=2.1, sub="21.6 ㎡", w=30),
        dict(kind="level", layer="text", part="", x=110, y=130, up="FL +50", down="SL ±0"), dict(kind="section-mark", layer="text", part="", x=90, y=120, name="가", look="down", sheet="02", size=1.0),
        dict(kind="entrance", layer="text", part="", x=165, y=120, name="주출입구", deg=0, main=True, note=None),
        dict(kind="entrance", layer="text", part="", x=95, y=110, name="", deg=180, main=False, note=["뒷문", 80, 108]),
        dict(kind="north", layer="text", part="", x=300, y=40, vec=[0.5, -0.8], r=5.0),
        dict(kind="leader", layer="text", part="", pts=[(150, 139), (156, 145), (160, 145)], s="회색 벽\n두 줄", side="start", head="dot", size=1.9),
        dict(kind="leader", layer="text", part="", pts=[(160, 130), (170, 130)], s="유리", side="start", head="arrow", size=1.9),
        dict(kind="text", layer="text", part="", x=130, y=200, s="가운데 글", size=1.9, anchor="middle", rot=0, fill="#000"),
        title(200, 270, "1", "평면도", "1/100")]
    section = [path("ground", [(60, 150), (200, 150), (200, 151), (60, 151)]),
               dict(kind="callout", layer="text", part="", x=235, y=96, top="나", ref="03",
                    area=[[175, 126], [194, 126], [194, 156], [175, 156]], leader=[[194, 126], [224, 96], [232.4, 96]]),
               dict(kind="level-mark", layer="text", part="", x=70, y=120, name="지붕", h="+3,000", one=None), title(200, 270, "1", "단면도", "1/100")]
    detail = [view(20, [40, 40], 0, 2400, [60, 40]), view(20, [40, 120], 0, 200, [60, 40]), view(5, [200, 40], 0, 300, [60, 60]),
              path("wall", [(50, 50), (60, 50), (60, 80), (50, 80)]), path("wall", [(50, 125), (60, 125), (60, 150), (50, 150)]),
              path("wall", [(210, 50), (230, 50), (230, 90), (210, 90)]), lines("paper", [[(150, 20), (150, 260)]], "text"),
              dict(kind="hatch", layer="new", part="", material="mix", area=[[210, 50], [230, 50], [230, 90], [210, 90]]),
              dict(kind="hatch", layer="new", part="", material="mix", area=[[50, 50], [60, 50], [60, 80], [50, 80]]),
              dict(kind="hatch", layer="new", part="", material="panel", area=[[65, 50], [71, 50], [71, 80], [65, 80]]),
              dict(kind="hatch", layer="new", part="", material="batt", area=[[60, 50], [65, 50], [65, 80], [60, 80]], line=[[62.5, 50], [62.5, 80]]),
              title(60, 270, "1", "벽 상세도", "1/20"), title(220, 270, "2", "창틀 상세도", "1/5")]
    gone = [view(200, [30, 30], -1000, 9000, [140, 110], "아래층"), view(200, [180, 30], -1000, 9000, [140, 110], "위층"),
            lines("wall", [[(50, 50), (70, 50)]], "demolition", "red", "2 1"), lines("wall", [[(200, 50), (220, 50)]], "demolition", "red", "2 1"),
            dict(kind="text", layer="demolition", part="", x=60, y=60, s="철거", size=1.9, anchor="start", rot=0, fill="#d00000"),
            title(60, 130, "1", "1층 철거", "1/200"), title(210, 130, "2", "2층 철거", "1/200")]
    return {no: {"id": no, "title": name, "items": json.loads(json.dumps(items))}
            for no, name, items in (("01", "평면도", plan), ("02", "단면도", section), ("03", "상세도", detail), ("04", "철거 계획도", gone))}


def write(folder, library):
    sys.dont_write_bytecode = True   # before the local import below: no __pycache__ in the skill folder
    from export_dwg import PAGE, clr, to_dwg
    (folder / "lists").mkdir(parents=True)
    (folder / "cad.json").write_text(json.dumps(records(), ensure_ascii=False, indent=1), encoding="utf-8")
    for no, data in lists().items():
        (folder / "lists" / (no + ".json")).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    shutil.copyfile(EXAMPLE, folder / EXAMPLE.name)
    table = acadctb.new_ctb()
    for aci, width in PENS.items():
        table[aci].color = (0, 0, 0)
        table[aci].set_lineweight(width)
    table.save(folder / "office.ctb")
    doc, page = office(), bytearray(PAGE.stop)
    page[PAGE] = (40).to_bytes(2, "little")                  # ANSI_949, as a Korean office's file has it
    (folder / "page.bin").write_bytes(page)
    doc.saveas(folder / "office.dxf")
    to_dwg(clr(library), folder / "office.dxf", folder / "office.dwg", doc, folder / "page.bin")
    here = {"template": folder / "office.dwg", "ctb": folder / "office.ctb", "acadsharp": library}
    (folder / "office-dwg.local.yaml").write_text(yaml.safe_dump({k: str(v.resolve()) for k, v in here.items()}, allow_unicode=True), encoding="utf-8")


if __name__ == "__main__":
    write(Path(sys.argv[1]), Path(sys.argv[2]))
