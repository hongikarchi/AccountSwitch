"""Check the CAD files export_dwg.py wrote, against the office's standard and against the lists they were made from.

Reads the DXF read back from each DWG (<work>/readback), so what is checked is what the DWG holds.

    uv run --no-project --python 3.13 --with ezdxf --with fonttools --with shapely --with numpy --with pyyaml \
        python -B -X utf8 check_dwg.py <project.yaml> --cad <cad.json> --lists <folder> --work <folder> [--ctb [<path>]]

Stops on the first file that breaks a rule, and prints for each file the counts a CAD program must show too (SKILL.md, step 6):
- AutoCAD 2013, millimetres; every layer in use is the template's or one cad.json adds, with its colour and linetype;
- nothing lies on layer 0 or Defpoints; the cells' layer holds the cells' frames alone;
- every object takes its colour from its layer, but the grey fills and what a dimension or a leader takes from its style;
- on the layers of fixtures and doors there is no loose line: every object there is a block reference;
- every axis name is the attribute of an axis bubble, justified at the middle of its circle; every cell has one view title block;
- every word is text or an attribute in the office's text style, and a justified word starts where its font puts it; no text lies
  on a mark: the words of a mark are attributes of its block;
- every dimension is a dimension object that measures what the sheet prints; every leader is a leader object with its arrow;
- the main file refers to the X files, attached, by a path beside itself, and its frame is the office's to the last value;
- `weights` of the project's file print heaviest to lightest through the CTB in <project>.local.yaml or the path given with --ctb.
"""
import argparse
import math
import sys
from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf import bbox
from ezdxf.addons import acadctb
from ezdxf.xclip import XClip

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
import office as of  # noqa: E402
from cad_views import Fonts, turn  # noqa: E402

LINES = ("LINE", "LWPOLYLINE", "POLYLINE", "ARC", "CIRCLE", "ELLIPSE", "SPLINE")


def words(lists, numbers, office):
    """Every word the sheets write, as the CAD file holds it: a leader's lines one by one, a level's two words as two."""
    out = Counter()
    shown = next(a.get("format", "{value}") for a in office.record("view-title", {"form": "firm"})["attributes"] if a["from"] == "scale")
    for no in numbers:
        for r in lists[no]["items"]:
            k = r["kind"]
            if k == "text":
                out[r["s"]] += 1
            elif k in ("bubble", "room"):
                out[r["s"]] += 1
                if r.get("sub"):
                    out[r["sub"]] += 1
            elif k == "leader":
                out.update(r["s"].split("\n") if r["s"] else [])
            elif k == "level":
                out.update([r["up"], r["down"]])
            elif k == "level-mark":
                out.update(["%s %s" % (r["name"], r["h"])] if r["one"] else [r["name"], r["h"]])
            elif k == "section-mark":
                out.update([r["name"], r["sheet"]])
            elif k == "callout":
                out.update([r["top"], r["ref"]])
            elif k == "entrance":
                out[r["name"] if r["main"] else (r.get("note") or [""])[0]] += 1
            elif k == "title":
                larger = office.larger.get(no)              # a view drawn in a cell of its own takes the cell's scale
                out.update([r["no"], r["name"], shown.replace("{value}", "1/%d" % larger if larger else r["scale"])])
    return Counter({k: v for k, v in out.items() if k.strip()})


def starts(e, fonts):
    """How far a justified word's starting point lies from where its font puts it; None for a word that is not justified."""
    d = e.dxf
    halign, valign = d.get("halign", 0), d.get("valign", 0)
    if not (halign or valign) or not d.text.strip():
        return None
    off = turn((-fonts.width(d.style, d.text, d.height) * (halign if halign < 3 else 1) / 2, -d.height / 2 if valign == 2 else 0.0), d.get("rotation", 0.0))
    return math.dist((d.insert.x, d.insert.y), (d.align_point.x + off[0], d.align_point.y + off[1]))


def check(name, doc, lists, office, general, fonts):
    msp = doc.modelspace()
    spec, standard = office.files[name], office.standard
    numbers, one = of.numbers(spec), lambda part, when=None: office.record(part, when)["block"]
    items = [r for no in numbers for r in lists[no]["items"]]
    assert doc.dxfversion == "AC1027" and doc.units == 4, (doc.dxfversion, doc.units)
    count = Counter(e.dxf.layer for e in msp)
    for layer_name in count:
        layer, said = doc.layers.get(layer_name), standard["addedLayers"].get(layer_name, {})
        assert layer_name in general.layers or layer_name in standard["addedLayers"], "a layer the office does not have: " + layer_name
        known = general.layers.get(layer_name).dxf if layer_name in general.layers else None
        want = (known.color, known.linetype) if known else (said.get("color", layer.dxf.color), said.get("linetype", layer.dxf.linetype))
        assert (layer.dxf.color, layer.dxf.linetype.lower()) == (want[0], want[1].lower()), (layer_name, layer.dxf.color, layer.dxf.linetype, want)
        assert not layer.is_off() and not layer.is_frozen(), layer_name + " is off"
    assert not count["0"] and not count["Defpoints"], "objects on layer 0 or Defpoints"
    frames = sum(len([r for r in lists[no]["items"] if r["kind"] == "view"]) or 1 for no in numbers) if "cells" in spec else 0
    cell = office.project["layers"]["cell"]
    assert count[cell] == frames and all(e.dxftype() == "LWPOLYLINE" for e in msp.query('*[layer=="%s"]' % cell))
    linetypes = {t.dxf.name.lower() for t in doc.linetypes}
    for e in msp:
        color = e.dxf.get("color", 256)
        if e.dxftype() == "HATCH":
            assert color == 256 or 250 <= color <= 254, (e.dxftype(), e.dxf.layer, color)
        elif e.dxftype() not in ("DIMENSION", "LEADER"):
            assert color == 256, (e.dxftype(), e.dxf.layer, color)
        assert e.dxf.get("linetype", "bylayer").lower() in linetypes | {"bylayer"}
    # blocks: nothing loose on the layers where every object is one
    families = office.families.values()
    own = dict(office.elements, **(office.details if "free" in spec else {}))
    kept = {f["layer"] for f in families} | {own[p]["layer"] for f in families for p in f["parts"] if own.get(p)}
    loose = Counter(e.dxf.layer for e in msp if e.dxftype() in LINES and e.dxf.layer in kept)
    assert not loose, "loose lines where every object is a block: %s" % dict(loose)
    refs = Counter(e.dxf.name for e in msp.query("INSERT"))
    assert all(not doc.blocks[name].block.dxf.get("xref_path") for name in refs)
    # axis names and view titles
    names = [r["s"] for r in items if r["kind"] == "bubble"]
    bubbles = [e for e in msp.query("INSERT") if e.dxf.name == one("grid-bubble")]
    for e in bubbles:
        (a,) = e.attribs
        assert a.dxf.tag == office.record("grid-bubble")["attributes"][0]["tag"] and (a.dxf.halign, a.dxf.valign) == (1, 2) and a.dxf.align_point.distance(e.dxf.insert) < 0.01, a.dxf.text
    assert Counter(e.attribs[0].dxf.text for e in bubbles) == Counter(names), "axis names"
    if "cells" in spec:
        w, h = office.cell
        titles = Counter((math.floor(e.dxf.insert.x / w), math.floor(e.dxf.insert.y / h)) for e in msp.query("INSERT") if e.dxf.name == one("view-title", {"form": "firm"}))
        assert len(titles) == frames and set(titles.values()) == {1}, "titles a cell: %s" % dict(titles)
    # every word, justified, in the office's style
    texts = list(msp.query("TEXT")) + [a for e in msp.query("INSERT") for a in e.attribs]
    have = Counter(t.dxf.text for t in texts if t.dxf.text.strip())
    want = words(lists, numbers, office)
    assert have == want, "words differ: missing %s, more %s" % (dict(want - have), dict(have - want))
    styles = Counter(t.dxf.style for t in texts)
    assert set(styles) <= {office.style}, styles
    assert not msp.query("MTEXT MULTILEADER")
    off = [(starts(t, fonts), t) for t in texts]
    assert all(d is not None for d, t in off if t.dxftype() == "TEXT" and t.dxf.text.strip()), "a word that is not justified"
    worst = max((d for d, _ in off if d is not None), default=0.0)
    assert worst < 0.5, "a justified word starts %.1f from its place: %s" % (worst, max(off, key=lambda o: o[0] or 0)[1].dxf.text)
    # dimensions and leaders
    dims = sorted("%d" % round(d.get_measurement()) for d in msp.query("DIMENSION"))
    assert dims == sorted(r["s"] for r in items if r["kind"] == "dim"), "dimensions differ"
    assert all(d.dxf.dimstyle in general.dimstyles and d.dxf.get("text", "") in ("", "<>") for d in msp.query("DIMENSION"))
    leaders = msp.query("LEADER")
    assert len(leaders) == sum(r["kind"] == "leader" for r in items) and all(e.dxf.get("has_arrowhead", 1) == 1 for e in leaders)
    dots = sum(1 for e in leaders if e.has_xdata("ACAD") and any(t.code == 1070 and t.value == 341 for t in e.get_xdata("ACAD")))
    assert dots == sum(r["kind"] == "leader" and r["head"] == "dot" for r in items), "leaders with a dot"
    # no word laid on a mark: a mark's words are its block's attributes
    mine = {r["block"] for r in office.blocks()}
    boxes = [bbox.extents([e], fast=True) for e in msp.query("INSERT") if e.dxf.name in mine]
    laid = [t.dxf.text for t in msp.query("TEXT") if any(b.has_data and b.inside(t.dxf.align_point if t.dxf.hasattr("align_point") else t.dxf.insert) for b in boxes)]
    assert not laid, "text laid on a mark: %s" % laid[:8]
    print("%s: %d objects on %d layers" % (name, len(msp), len(count)))
    print("   marks %d, every word of them an attribute; TEXT lying on a mark: %d" % (len(boxes), len(laid)))
    print("   blocks (references): " + ", ".join("%s %d" % (k, v) for k, v in sorted(refs.items(), key=lambda kv: kv[0].lower())))
    print("   INSERT %d of %d blocks; LEADER %d (%d with a dot), MLEADER %d; DIMENSION %d; TEXT %d + attributes %d, styles %s; justified words off by at most %.2f" % (
        sum(refs.values()), len(refs), len(leaders), dots, len(msp.query("MULTILEADER")), len(dims), len(msp.query("TEXT")), len(texts) - len(msp.query("TEXT")), dict(styles), worst))
    print("   loose lines on %s: %d" % (", ".join(sorted(kept)), sum(loose.values())))
    print("   layers: " + ", ".join("%s %d" % (k, v) for k, v in sorted(count.items(), key=lambda kv: kv[0].lower())))


def weights(office, doc, path):
    """The order of the weights the office's plot style gives the parts of the building."""
    table = acadctb.load(str(path))

    def ink(part):
        """The line's width times how dark it prints."""
        how = office.elements.get(part) or office.pens[part]
        aci = doc.layers.get(how["layer"]).dxf.color
        style = table[aci]
        dark = 255 if style.has_object_color() else 255 - sum(style.color) / 3
        return table.get_lineweight(aci) * dark / 255 * style.screen / 100

    groups = [{part: ink(part) for part in group} for group in office.project.get("weights", [])]
    for heavy, light in zip(groups, groups[1:]):
        assert min(heavy.values()) >= max(light.values()) and max(heavy.values()) > min(light.values()), "weights out of order: %s over %s" % (heavy, light)
    print("weights (mm x darkness), heaviest first: " + " > ".join(", ".join("%s %.2f" % row for row in g.items()) for g in groups))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("project", type=Path)
    for name in ("cad", "lists", "work"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--ctb", type=Path, nargs="?", help="override the CTB in <project>.local.yaml")
    args = parser.parse_args()
    office, lists = of.load(args.project, args.cad), of.sheets(args.lists)
    general = ezdxf.readfile(args.work / "standard" / "template.dxf")
    delivery, record = office.standard["delivery"], office.frame
    (main_file,) = (args.work / "readback").glob("*.dxf")
    sheet = ezdxf.readfile(main_file)
    fonts = Fonts(sheet)
    weights(office, sheet, args.ctb or of.local(args.project, keys=("ctb",))["ctb"])
    for name in office.files:
        check(name, ezdxf.readfile(args.work / "readback" / delivery["folder"] / (name + ".dxf")), lists, office, general, fonts)
    msp = sheet.modelspace()
    refs = {b.name: b.block.dxf for b in sheet.blocks if b.block.dxf.get("xref_path")}
    assert sorted(refs) == sorted(office.files), sorted(refs)
    for name, d in refs.items():                                      # attached, not overlaid, not bound; the path beside the main file
        assert d.xref_path == delivery["attach"].replace("<file>", name) and d.flags & 4 and not d.flags & 8 and not len(sheet.blocks[name]), (name, d.xref_path, d.flags)
    frames = [e for e in msp.query("INSERT") if e.dxf.name == record["block"]]
    assert len(frames) == len(lists) and all(e.dxf.layer == record["layer"] for e in frames), len(frames)

    def fixed(block):
        """What of a frame block must be the office's to the last value: its hatches (the address is drawn as hatches) and labels."""
        fills = [(h.dxf.hatch_style, h.dxf.solid_fill, list(h.seeds), [(p.path_type_flags, len(p.edges if hasattr(p, "edges") else p.vertices)) for p in h.paths]) for h in block.query("HATCH")]
        labels = [(t.dxf.text, t.dxf.style, t.dxf.height, t.dxf.get("width"), tuple(t.dxf.insert)) for t in block.query('TEXT[layer=="%s"]' % record["layer"])]
        return fills, labels

    for name in {record["block"]} | {n for n in office.project["frame"].get("blocks", []) if n in sheet.blocks}:
        assert fixed(sheet.blocks[name]) == fixed(general.blocks[name]), "the frame block %s is not the office's" % name
    on = {}
    for e in msp.query("INSERT"):
        if e.dxf.name in refs:
            clip = XClip(e)
            assert clip.has_clipping_path, "a reference that is not cut to its drawing"
            x = e.dxf.insert.x + e.dxf.get("xscale", 1.0) * clip.get_block_clipping_path().vertices[0].x
            on.setdefault(sorted(lists)[int(x // office.pitch)], []).append((e.dxf.name, e.dxf.get("xscale", 1.0)))
    assert sorted(on) == sorted(lists), sorted(on)
    words_ = Counter(t.dxf.text for t in msp.query("TEXT"))
    assert all(words_[lists[no]["title"]] >= 1 and words_[no] >= 1 for no in lists)
    worst = max(starts(t, fonts) or 0.0 for t in msp.query("TEXT"))
    assert worst < 0.5, worst
    print("%s: %d sheets, each one reference of the frame block %s; external references attached (not overlaid, not bound):" % (main_file.stem, len(frames), record["block"]))
    for name in sorted(refs):
        print("   %s  saved path %s  referred to %d times" % (name, refs[name].xref_path, sum(n == name for rows in on.values() for n, _ in rows)))
    for no in sorted(on):
        print("   sheet %s %s: %s" % (no, lists[no]["title"], ", ".join("%s x%g" % row for row in on[no])))


if __name__ == "__main__":
    main()
