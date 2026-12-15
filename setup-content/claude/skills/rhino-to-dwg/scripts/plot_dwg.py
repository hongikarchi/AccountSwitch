"""Plot windows of a DXF's model space through a plot style table (ctb) to a vector PDF, one window a page.

The check of the files export_dwg.py wrote: colours, weights and screening come from the ctb alone, as a CAD
program plots them, so the line hierarchy can be compared with the office's own drawings plotted the same way. Layers set not to
plot are left out.

  uv run --no-project --python 3.13 --with ezdxf --with pymupdf --with pillow python -B plot_dwg.py <dxf> <ctb> <out.pdf>
      --scale 100 --paper 420 297 --window x0 y0 [--window ...] [--sheet x0 y0 scale ...] [--xrefs] [--png <dpi>]

A window is the lower left corner of the paper in model units; its size is the paper times the scale. --sheet is a window with a
scale of its own. --xrefs <folder>: the folder of the drawing's DWG. A file the drawing refers to is looked for from there by its
saved path, read from the DXF of the same name beside the plotted DXF, and drawn in its place, cut where the reference is cut.
Without it a reference stays empty, as a CAD program shows one it cannot find.
"""
import argparse
import copy

import ezdxf
import pymupdf
from ezdxf import bbox
from ezdxf.addons import acadctb
from ezdxf.addons.drawing import Frontend, RenderContext, config, layout
from ezdxf.addons.drawing import pymupdf as backend_pymupdf
from ezdxf.colors import DXF_DEFAULT_COLORS, int2rgb
from ezdxf.math import BoundingBox2d


def pens(ctb):
    """ACI -> (rgb or None for the object's own colour, screening 0..1, weight in mm or None for the object's own)."""
    out = {}
    for aci in range(1, 256):
        style = ctb[aci]
        weight = ctb.get_lineweight(aci)
        out[aci] = (None if style.has_object_color() else tuple(style.color), max(0, min(100, style.screen)) / 100.0, weight or None)
    return out


def resolve(doc, folder, beside):
    """Fill every external reference. The referred file is looked for by its saved path from `folder`, where the drawing's DWG
    lies, as a CAD program looks for it; its content is read from the DXF of the same name in `beside`. Returns what was found."""
    from pathlib import Path

    from ezdxf import xref
    found = []
    for block in list(doc.blocks):
        path = block.block.dxf.get("xref_path")
        if path:
            top = Path(folder).resolve()
            xref.embed(block, load_fn=lambda dwg: ezdxf.readfile(Path(beside) / Path(dwg).resolve().relative_to(top).with_suffix(".dxf")), search_paths=[folder])
            found.append((block.name, path, (Path(folder) / path).resolve()))
    return found


def plot(doc, ctb_path, windows, paper):
    """windows: [(x0, y0, scale)]"""
    table = pens(acadctb.load(ctb_path))
    off = {layer.dxf.name.lower() for layer in doc.layers if not layer.dxf.get("plot", 1) or layer.dxf.name.lower() == "defpoints"}
    used = {}

    def pen(entity, props):
        if props.layer.lower() in off:
            props.is_visible = False
            return
        aci = props.pen if 0 < props.pen < 256 else 7
        rgb, screen, weight = table[aci]
        if rgb is None:
            rgb = (0, 0, 0) if aci == 7 else int2rgb(DXF_DEFAULT_COLORS[aci])
        r, g, b = (round(255 - (255 - c) * screen) for c in rgb)
        props.color = "#%02x%02x%02x" % (r, g, b)
        if weight:
            props.lineweight = weight
        used.setdefault(props.layer, set()).add((aci, props.color, props.lineweight))

    out = pymupdf.open()
    backend = backend_pymupdf.PyMuPdfBackend()
    cfg = config.Configuration(background_policy=config.BackgroundPolicy.WHITE, color_policy=config.ColorPolicy.COLOR,
                               lineweight_policy=config.LineweightPolicy.ABSOLUTE, min_lineweight=0.006 * 72 / 25.4 * 300 / 72)
    front = Frontend(RenderContext(doc), backend, config=cfg)
    front.push_property_override_function(pen)
    w, h = paper
    boxes = [(x0, y0, x0 + w * scale, y0 + h * scale) for x0, y0, scale in windows]

    def shown(entity):
        """Leave out what lies in none of the windows: a sheet file holds a whole set in its model space."""
        try:
            b = bbox.extents([entity], fast=True)
        except Exception:
            return True
        return not b.has_data or any(b.extmax.x >= x0 and b.extmin.x <= x1 and b.extmax.y >= y0 and b.extmin.y <= y1 for x0, y0, x1, y1 in boxes)

    if doc.header.get("$XCLIPFRAME", 2) != 1:              # the edge a reference is cut at is plotted only where the drawing says so
        doc.header["$XCLIPFRAME"] = 0
    front.draw_layout(doc.modelspace(), filter_func=shown)
    drawn = backend
    for x0, y0, scale in windows:
        backend = copy.deepcopy(drawn)                     # a page changes the drawing it is made from
        box = BoundingBox2d([(x0, y0), (x0 + w * scale, y0 + h * scale)])
        page = layout.Page(w, h, layout.Units.mm, margins=layout.Margins.all(0))
        data = backend.get_pdf_bytes(page, settings=layout.Settings(scale=1 / scale, fit_page=False), render_box=box)
        with pymupdf.open("pdf", data) as one:
            out.insert_pdf(one)
    return out, used


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dxf")
    parser.add_argument("ctb")
    parser.add_argument("pdf")
    parser.add_argument("--scale", type=float, default=100.0)
    parser.add_argument("--paper", type=float, nargs=2, default=(420.0, 297.0))
    parser.add_argument("--window", type=float, nargs=2, action="append", default=[])
    parser.add_argument("--sheet", type=float, nargs=3, action="append", default=[])
    parser.add_argument("--xrefs")
    parser.add_argument("--png", type=int, default=0, help="also write each page as a PNG at this dpi")
    args = parser.parse_args()
    doc = ezdxf.readfile(args.dxf)
    if args.xrefs:
        from pathlib import Path
        for name, path, found in resolve(doc, args.xrefs, Path(args.dxf).parent):
            print("reference %s, saved path %s: found at %s" % (name, path, found))
    out, used = plot(doc, args.ctb, [(x, y, args.scale) for x, y in args.window] + [tuple(v) for v in args.sheet], args.paper)
    out.save(args.pdf, garbage=3, deflate=True)
    if args.png:
        for page in out:
            page.get_pixmap(dpi=args.png).save("%s.%d.png" % (args.pdf[:-4], page.number + 1))
    for layer in sorted(used, key=str.lower):
        print(layer, sorted(used[layer]))


if __name__ == "__main__":
    main()
