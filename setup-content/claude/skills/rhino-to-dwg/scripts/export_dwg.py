"""Write a project's drawing set as the office's CAD files: the main file with every sheet on top, and under it the folder xref with
the X files it refers to.

Every file starts from the office's own standard DWG: its layers, linetypes, text and dimension styles and blocks are taken over as
they are, and the drawing set is drawn onto them (cad_views.py). AutoCAD 2013, model space, mm.

    uv run --no-project --python 3.13 --with ezdxf --with pythonnet --with shapely --with numpy --with fonttools --with pyyaml \
        python -B -X utf8 export_dwg.py <project.yaml> --cad <cad.json> --lists <folder> --out <new folder> --work <folder> [--date yymmdd]

lists: a JSON file a sheet (references/sheet-list.md). out: a new or empty folder; it stays empty when the run stops. work: another, for the DXF made
on the way and read back from each DWG, which check_dwg.py and plot_dwg.py read. This PC's copies of the office's DWG and CTB and the
ACadSharp library come from <project>.local.yaml beside the project's file (SKILL.md, This PC).
"""
import argparse
import datetime
import re
import shutil
import sys
from io import StringIO
from pathlib import Path

import ezdxf
from ezdxf import bbox, xref
from ezdxf.addons import acadctb
from ezdxf.xclip import XClip

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
import cad_views  # noqa: E402
import office as of  # noqa: E402
from office import Missing  # noqa: E402

MAIN = "main"                  # stands for the main file in the loop below; its name is the office's


def named(office, name, date):
    """A file's path in the delivered folder, without its suffix: the main file on top, an X file in the folder under it."""
    delivery = office.standard["delivery"]
    return Path(delivery["main"].replace("<yymmdd>", date)).with_suffix("") if name == MAIN else Path(delivery["folder"]) / name


def clr(library):
    import pythonnet
    pythonnet.load("coreclr")
    import clr as net
    sys.path.append(str(library.resolve().parent))
    net.AddReference("ACadSharp")
    import ACadSharp.IO as io
    return io


def to_dxf(io, dwg, dxf):
    """A DWG as DXF, read by ACadSharp. Returns what it could not read."""
    notes = []
    cad = io.DwgReader.Read(str(dwg), io.NotificationEventHandler(lambda sender, e: notes.append(str(e.Message))))
    io.DxfWriter.Write(str(dxf) if isinstance(dxf, Path) else dxf, cad, False, None, None)
    return cad, notes


PAGE = slice(0x13, 0x15)       # where a DWG's header holds its code page, AutoCAD 2004 and later


def to_dwg(io, dxf, dwg, doc, office):
    """The DXF of a drawing as DWG, written by ACadSharp, with what its DXF reader drops put back from the drawing, and with the code
    page of the office's file: ACadSharp writes a Western page, or the Korean one under its old number."""
    import System
    from CSMath import XY
    cad = io.DxfReader.Read(str(dxf), None)
    for record in cad.BlockRecords:            # a hatch comes without its island style and its seed points: the office's frame
        for entity in record.Entities:         # draws its address as hatches, and they must be the office's to the last value
            if entity.GetType().Name == "Hatch":
                drawn = doc.entitydb[format(entity.Handle, "X")]
                entity.Style = System.Enum.ToObject(entity.Style.GetType(), drawn.dxf.hatch_style)
                entity.SeedPoints.Clear()
                for x, y in drawn.seeds:
                    entity.SeedPoints.Add(XY(x, y))
    last = None
    for entity in list(cad.Entities):          # the reader leaves a block's attributes loose behind it: back to their block
        kind = entity.GetType().Name
        if kind == "Insert":
            last = entity
        elif kind == "AttributeEntity":
            cad.Entities.Remove(entity)
            last.Attributes.Add(entity)
        elif kind == "Leader":                 # and reads a leader without its arrow where the file leaves the default unsaid
            entity.ArrowHeadEnabled = True
    cad.SummaryInfo.Author = cad.SummaryInfo.LastSavedBy = cad.Header.LastSavedBy = "Project"
    edge = cad.Header.GetType().GetProperty("ExternalReferenceClippingBoundaryType")
    edge.SetValue(cad.Header, System.Enum.ToObject(edge.PropertyType, 0))   # XCLIPFRAME 0: the edge a reference is cut at is not shown
    io.DwgWriter.Write(str(dwg), cad, None, None)
    with open(office, "rb") as file:
        page = file.read(PAGE.stop)[PAGE]
    with open(dwg, "r+b") as file:
        file.seek(PAGE.start)
        file.write(page)


def template(office, general, extra, used, blocks):
    """Copy the office's tables and blocks, which the office goes on drawing with, and the marks of ours this file uses.
    The sheet frames carry names of people and go only into a file that uses them."""
    doc = ezdxf.new("R2013", units=ezdxf.units.MM)
    plain = ("bylayer", "byblock", "continuous")
    take = xref.Loader(general, doc)
    take.load_linetypes([t.dxf.name for t in general.linetypes if t.dxf.name.lower() not in plain])
    take.load_text_styles([s.dxf.name for s in general.styles if s.dxf.name])
    take.load_dim_styles([s.dxf.name for s in general.dimstyles])
    take.load_layers([layer.dxf.name for layer in general.layers])
    frames = {office.frame["block"], *office.project["frame"].get("blocks", [])} - set(blocks)
    for block in general.blocks:
        if not block.name.startswith("*") and block.name not in frames and not block.block.dxf.get("xref_path"):
            take.load_block_layout(block)
    take.execute()
    for name, a in office.standard["addedLayers"].items():
        if name in doc.layers:
            continue
        if a:
            doc.layers.add(name, color=a["color"], linetype=a["linetype"])
        elif extra and name in extra.layers:
            more = xref.Loader(extra, doc)
            more.load_layers([name])
            more.execute()
    lacking = sorted(name for name in used if name not in doc.layers)
    if lacking:
        raise Missing("no colour and linetype for the layers %s: not in the template, and cad.json does not give them. An office DWG that has "
                      "them can be named as `layers_from`" % ", ".join(lacking))
    cad_views.marks(doc, office, blocks)
    for name in set(general.header.varnames()) & {"$LTSCALE", "$PSLTSCALE", "$MEASUREMENT", "$LUNITS", "$LUPREC", "$MIRRTEXT"}:
        doc.header[name] = general.header[name]
    doc.header["$TEXTSTYLE"] = office.style
    doc.header["$DIMSTYLE"] = office.dimstyle(office.record("dimension", {"side": "outer"}), 100)
    doc.header["$CLAYER"] = "0"
    if doc.header["$LTSCALE"] != office.standard["ltscale"]:
        raise Missing("the template's LTSCALE is %s, cad.json says %s" % (doc.header["$LTSCALE"], office.standard["ltscale"]))
    return doc


def axes(doc, office, spec, lists):
    """A named UCS a cell, `site_axes` of the project's file: the site's east and north, so that its coordinates can be read there.
    turn: degrees from the model's axes to the site's; move: the site's 0 in the model."""
    site, (w, h) = office.project["site_axes"], office.cell
    c, s = cad_views.turn((1.0, 0.0), site["turn"])
    tx, ty = site["move"]
    field, plan = office.paper["field"], office.plan_origin
    x0, y0 = field[0] * 100 - plan[0], (office.paper["height"] - field[1]) * 100 - plan[1]
    for no, col, row in spec["cells"]:
        data = lists[no]
        pick = cad_views.placement(office, spec, data, col, row)
        titles = {pick((r["x"], r["y"])): r["name"] for r in data["items"] if r["kind"] == "title"}
        for i, view in enumerate(cad_views.views(data) or [{}]):
            name = view.get("name") or titles.get(pick(view.get("at"))) or data["title"]
            doc.ucs.new(name, dxfattribs={"origin": (w * (col + i) + x0 - c * tx - s * ty, h * row + y0 + s * tx - c * ty, 0),
                                         "xaxis": (c, -s, 0), "yaxis": (s, c, 0)})


def show(doc):
    bounds = bbox.extents(doc.modelspace(), fast=True)
    doc.set_modelspace_vport(height=max(bounds.size.y, bounds.size.x) * 1.1, center=bounds.center.vec2)


def sheets(doc, office, lists):
    """The main file, the office's way: in model space, a frame a sheet (the office's block) and under it the X file as an external
    reference, attached with a path beside the main file and cut to the sheet's drawing; over it the sheet's key map. A view's title
    comes with its X file. Returns what each sheet refers to."""
    msp, record, words_of = doc.modelspace(), office.frame, office.project["frame"]
    drawing = cad_views.Drawing(doc, office, keys=True)
    style, layer, height = (record["text"][k] for k in ("style", "layer", "height"))

    def reword(text, value):
        """Another word in a text of the frame, justified where the office's stood."""
        d = text.dxf
        long = drawing.fonts.width(d.style, value, d.height)
        d.text, d.insert = value, (d.align_point.x - long * d.halign / 2, d.insert.y)

    # the frame's own words: the project's in place of the office's placeholders, and no names of people
    block = doc.blocks[record["block"]]
    lines = sorted(block.query('TEXT[layer=="%s"]' % words_of["project_layer"]), key=lambda t: -t.dxf.insert.y)
    if len(lines) != len(words_of["project"]):
        raise Missing("the frame has %d lines for the project on %s, `frame.project` gives %d" % (len(lines), words_of["project_layer"], len(words_of["project"])))
    for text, value in zip(lines, words_of["project"]):
        reword(text, value)
    for text in block.query('TEXT[layer=="%s"]' % layer):
        if re.fullmatch(r"\d{4}\.\d{2}", text.dxf.text):
            reword(text, words_of["date"])
        else:
            block.delete_entity(text)
    where = {no: name for name, spec in office.files.items() for no in of.numbers(spec)}
    paper, field = office.paper["height"], office.paper["field"]
    told = []
    for i, no in enumerate(sorted(lists)):
        data, name = lists[no], where[no]
        parts = cad_views.regions(office, office.files[name], no, data)
        unit = min(100.0, max(place.k for place, _ in parts))          # model units a paper millimetre of this sheet
        x, y = i * office.pitch, 0.0
        saved = office.standard["delivery"]["attach"].replace("<file>", name)
        for place, (x0, y0, x1, y1) in parts:
            scale = unit / place.k
            point = (x + place.px * unit - scale * place.x, y + (paper - place.py) * unit - scale * place.y)
            if name in doc.blocks:
                ref = msp.add_blockref(name, point, dxfattribs={"xscale": scale, "yscale": scale, "zscale": scale})
            else:
                ref = xref.attach(doc, block_name=name, filename=saved, insert=point, scale=scale)
            ref.dxf.layer = office.project["layers"]["xref"]
            XClip(ref).set_block_clipping_path([place.at((x0, y1)), place.at((x1, y0))])
        msp.add_blockref(record["block"], (x, y), dxfattribs={"layer": record["layer"], "xscale": unit / 100, "yscale": unit / 100, "zscale": unit / 100})
        scales = sorted({int(place.k) for place, _ in parts}, reverse=True)
        words = {"title": data["title"], "scale": ", ".join("1/%d" % k for k in scales), "number": no}
        for key, word in record["words"].items():
            px, py = word["at"]
            drawing.text(word.get("format", "{value}").replace("{value}", words[key]), (x + px * unit / 100, y + py * unit / 100), height * unit / 100, layer, 2)
        sheet = cad_views.Place(0.0, paper, x, y, unit, unit)
        for rec in data["items"]:
            if rec["kind"] == "lines" and rec["part"] == "paper":       # the lines between the views of a sheet
                for row in rec["rows"]:
                    msp.add_line(sheet.at(row[0]), sheet.at((min(row[-1][0], field[2]), row[-1][1])), dxfattribs={"layer": record["layer"]})
            elif rec["kind"] == "group" and rec["part"] == "key":
                drawing.sheet({"items": [rec]}, lambda p: sheet)
        told.append((no, data["title"], name, saved, [round(unit / place.k, 3) for place, _ in parts]))
    return told


def pen(table, aci):
    """What the office's plot style prints a colour as: "0.25 mm", with the screening where it is not full."""
    style = table[aci]
    grey = "" if style.has_object_color() or tuple(style.color) == (0, 0, 0) else " 회색"
    return "%.2f mm%s%s" % (table.get_lineweight(aci), grey, "" if style.screen == 100 else " %d%%" % style.screen)


def guide(office, main, used, layers, cells, table, template):
    """README.txt for whoever receives the folder, in Korean: what each file is, what the office's plot style makes of each part."""
    frame, delivery = office.frame, office.standard["delivery"]
    folder = delivery["folder"]
    L = ["%s.dwg를 열면 %s 폴더의 도면이 함께 열립니다. 폴더째 보냅니다." % (main, folder),
         "%s 폴더의 도면은 도면 몸체이고 도각이 없습니다. 도각과 제목이 있는 장은 %s.dwg에 있습니다." % (folder, main), "",
         "AutoCAD 2013 DWG, 모형 공간, 1단위 = 1 mm, 실제 크기",
         "레이어, 선종류, 글자 스타일, 치수 스타일, 블록은 회사 기준 DWG(%s)의 것입니다. 출력 스타일은 %s입니다." % (template, office.standard["ctb"]),
         "한 칸은 %d x %d mm(1/100)이고, 각 칸의 테두리는 %s 레이어에 있습니다." % (*office.cell, office.project["layers"]["cell"]), "", "장"]
    for no, title, name, saved, scales in cells:
        L.append("  %s %s: %s, 저장 경로 %s, %d번 참조 (배율 %s)" % (no, title, name, saved, len(scales), ", ".join("%g" % v for v in sorted(set(scales)))))
    ours = sorted({r["block"] for r in office.blocks() if r.get("source") == "ours" and any(("block", r["block"]) in counts for counts in used.values())})
    L += ["", "블록",
          "  속성을 달아 새로 만든 표시: %s" % ", ".join(ours),
          "  가구와 문처럼 모양이 같은 것은 한 정의를 같이 씁니다. 다른 물건에 가려 모양이 다르면 번호가 붙은 정의가 따로 생깁니다.",
          "  도각 %s에는 속성이 없어 도면명, 축척, 번호를 블록 위에 글자로 적었습니다." % frame["block"], "",
          "레이어 (요소 / 레이어 / 선종류 / 색 번호 / 출력)"]
    details = {"상세 " + k: v for k, v in office.details.items()}
    for part, how in [*office.elements.items(), *details.items(), *office.pens.items()]:
        if how:
            color, line = layers[how["layer"]]
            L.append("  %s / %s / %s / %s / %s" % (how.get("name", part), how["layer"], how.get("linetype", line), color, pen(table, color)))
    for name in office.files:
        count, blocks = {}, {}
        for (layer, kind), n in used[name].items():
            if layer == "block":
                blocks[kind] = n
            else:
                count[layer] = count.get(layer, 0) + n
        say = lambda row: ", ".join("%s %d" % (k, v) for k, v in sorted(row.items(), key=lambda kv: kv[0].lower()))
        L += ["", name, "  레이어별 객체 수: " + say(count), "  블록별 참조 수: " + say(blocks)]
    if office.project.get("readme"):
        L += ["", office.project["readme"].rstrip()]
    return "\n".join(L + ["", "cad.json SHA-256 " + office.cad_hash]) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("project", type=Path)
    for name in ("cad", "lists", "out", "work"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--local", type=Path, help="this PC's paths, where they are not beside the project's file")
    parser.add_argument("--date", default=datetime.date.today().strftime("%y%m%d"), help="yymmdd of the main file's name")
    args = parser.parse_args()
    office, here, lists = of.load(args.project, args.cad), of.local(args.project, args.local), of.sheets(args.lists)
    for folder in (args.out, args.work):
        if folder.exists() and any(folder.iterdir()):
            raise Missing("%s is not empty: a set goes into a new folder, never over drawings that are there" % folder)
    io = clr(here["acadsharp"])

    def prepare(wanted, blocks):
        """Draw once in memory so even a problem in the last cell stops the set before its first file."""
        from System.IO import MemoryStream
        standard, sources, drawings, used = {}, {}, {}, {}
        for key in ("template", "layers_from"):
            if key in here:
                stream = MemoryStream()
                to_dxf(io, here[key], stream)
                sources[key] = bytes(stream.ToArray())
                standard[key] = ezdxf.read(StringIO(sources[key].decode("utf-8-sig"), newline=None))
        for name, names in blocks.items():
            doc = template(office, standard["template"], standard.get("layers_from"), wanted, names)
            if name == MAIN:
                cells = sheets(doc, office, lists)
            else:
                used[name] = cad_views.populate(doc, office.files[name], lists, office)
                if name == office.project.get("site_axes", {}).get("file"):
                    axes(doc, office, office.files[name], lists)
            show(doc)
            drawings[name] = doc
        layers = {layer.dxf.name: (layer.dxf.color, layer.dxf.linetype) for layer in drawings[MAIN].layers}
        table = acadctb.load(str(here["ctb"]))
        return sources, drawings, guide(office, named(office, MAIN, args.date), used, layers, cells, table, here["template"].name)

    sources, drawings, readme = office.refuse(lists, prepare)
    (args.work / "standard").mkdir(parents=True, exist_ok=True)
    for key, raw in sources.items():
        (args.work / "standard" / (key + ".dxf")).write_bytes(raw)
    for name, doc in drawings.items():
        path = named(office, name, args.date)
        made, dwg, back = (args.work / folder / path.parent / (path.name + suffix) for folder, suffix in (("dxf", ".dxf"), ("dwg", ".dwg"), ("readback", ".dxf")))
        for folder in (made, dwg, back):
            folder.parent.mkdir(parents=True, exist_ok=True)
        doc.saveas(made)
        to_dwg(io, made, dwg, doc, here["template"])
        cad, notes = to_dxf(io, dwg, back)
        info = cad.SummaryInfo
        assert info.Author == info.LastSavedBy == "Project" and not any(getattr(info, f) for f in ("Title", "Subject", "Keywords", "Comments", "HyperlinkBase"))
        assert not info.Properties.Count
        print(path, dwg.stat().st_size, "bytes,", len(set(notes)), "notes on reading back", flush=True)
        for note in sorted(set(notes))[:8]:
            print("   ", note[:150])
    (args.work / "dwg" / "README.txt").write_text(readme, encoding="utf-8-sig")
    shutil.copytree(args.work / "dwg", args.out, dirs_exist_ok=True)
    print("written to", args.out)


if __name__ == "__main__":
    main()
