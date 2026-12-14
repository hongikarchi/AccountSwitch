"""DWG to Figma: plot each drawing box of a table from a merged CAD file (model space, mm, one named frame per
drawing) with the firm's ctb, as vector PDF and SVG at the box's size, and write the Figma scripts that put each one
into its box at 1:1.

Run every command as
    uv run --no-project --with ezdxf --with pymupdf --with pillow --with pyyaml --with numpy \
        python -X utf8 "<skill dir>/scripts/dwg_to_figma.py" <command> ...

Commands
    frames  <file.dxf|.dwg> --table T            list the named frames the file holds (check before a plot)
    plot    <file.dxf|.dwg> --table T [--run NAME] [--only KEY|PAGE ...] [--out DIR]
            per row: <key>.pdf (vector, the box's size), <key>.svg for Figma (or <key>.png at 300 dpi over Figma's
            limits), drawings.pdf (every drawing, one a page) and manifest.json in <out>/<run>/. A row whose drawing
            is the same as in the previous run is marked unchanged.
    fit     <file.dxf|.dwg> <png dir> [KEY ...] --table T [--search-m 30]
            suggest anchor_mm from pictures of the present boxes (<png dir>/<key>.png); a suggestion only, check by
            overlay (<key>_fit.png)
    post    <run> count [--all] [--only ...] --table T     how many files go up (the count for upload_assets)
    post    <run> <url|reply.json> ... [--all] [--only ...] --table T
            POST the run's files to upload_assets' URLs, in manifest order (URLs BEFORE the flags); each lands as a
            layer _cad_<key>; writes post.json
    placejs <run> --table T [--target body|clones]
            <run>/place.js for use_figma: each posted plot into its row's drawing box at 1:1, after deleting the box's
            layers named in the row's `replace` and any earlier cad_plot_*; the new layer is cad_plot_<key>
    figmajs faint|dash <frame id> ... --table T [--out DIR]
            faint.js: on dark pages, the plot's faint greys become white with opacity (table `faint_white`);
            dash.js: vectors in SVG groups named 'dashed' get a dash pattern (table `dashed_figma`). Both stop at a
            time budget and can be run again until every frame returns left: 0.

The run folder is <out>/<run>, where <out> is --out or the table's `work_dir` (relative to the table's folder).
Nothing is written into the skill folder. A DWG is converted to DXF first by dwg2dxf_rhino.py (Rhino 8 headless);
the DXF is cached in <out>/dxf.

ezdxf rules found while building (ezdxf 1.4): draw_layout resets the layer states, so layers are switched through
RenderContext.set_layer_properties_override; layer names compare without case; an INSERT is drawn whatever its
layer's state, so blocks on a layer that is off are dropped by the filter; the filter sees model space only, so what
lies inside blocks is hidden in the property override. YAML reads the keys on/off as booleans: the table uses
layers_on / layers_off and quotes the values "on" and "off".
"""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import time

HERE = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
sys.path.insert(0, str(HERE))
MM_PER_PT = 25.4 / 72
SKIP_TYPES = {"TEXT", "MTEXT", "ATTRIB", "ATTDEF", "DIMENSION", "ARC_DIMENSION", "LARGE_RADIAL_DIMENSION", "LEADER",
              "MLEADER", "MULTILEADER", "TOLERANCE", "VIEWPORT"}
RENDER_INFO = {}


# --- the table -------------------------------------------------------------------------------------------------------
def load_table(path):
    """The table; `defaults_from: <file>` (beside it) takes that file's ctb, defaults, styles and other settings, so a
    side table holds only its rows."""
    import yaml
    p = pathlib.Path(path).resolve()
    t = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    if t.get("defaults_from"):
        base = load_table(p.parent / t["defaults_from"])
        for k, v in base.items():
            if k != "rows":
                t.setdefault(k, v)
    t["_path"] = p
    t.setdefault("defaults", {})
    t.setdefault("rows", [])
    return t


def out_root(table, a):
    if getattr(a, "out", None):
        return pathlib.Path(a.out).resolve()
    if table.get("work_dir"):
        return (table["_path"].parent / table["work_dir"]).resolve()
    sys.exit("no output folder: give --out <dir> or a `work_dir` key in the table")


def run_dir(table, a):
    p = pathlib.Path(a.run)
    return p if p.is_dir() else out_root(table, a) / a.run


def ctb_path(table, rule, scale):
    c = table.get("ctb") or {}
    if rule not in c:
        return None
    p = pathlib.Path(c[rule].format(scale=int(scale)))
    if not p.is_absolute():
        p = table["_path"].parent / c.get("dir", "") / p
    return p


def match(name, prefixes):
    """Layer names compare without case (CAD does; ezdxf's RenderContext keys its layers in lower case)."""
    n = str(name).lower()
    return any(n.startswith(str(p).lower()) for p in prefixes)


def merged(d, row, key):
    out = dict(d.get(key) or {})
    out.update(row.get(key) or {})
    return out


# --- the CAD file ----------------------------------------------------------------------------------------------------
def to_dxf(src, work, table):
    p = pathlib.Path(src)
    if p.suffix.lower() == ".dxf":
        return p
    out = pathlib.Path(work) / (p.stem + ".dxf")
    if out.exists() and out.stat().st_mtime >= p.stat().st_mtime:
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["uv", "run", "--no-project", "--python", "3.13", "--with", "rhinoinside", "--with", "pythonnet", "python",
           "-X", "utf8", str(HERE / "dwg2dxf_rhino.py"), str(p), str(out)]
    if table.get("rhino_system"):
        cmd += ["--rhino-system", table["rhino_system"]]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if not out.exists():
        sys.exit("DWG to DXF failed (Rhino 8 needed, or give a DXF):\n" + r.stdout[-2000:] + r.stderr[-2000:])
    print([l for l in r.stdout.splitlines() if l.startswith("dwg2dxf")])
    return out


def frames_by_name(doc, table):
    """{name: (x0, y0, x1, y1)}: each name text's first word (layer frames.name_layer) with the frame (layer
    frames.box_layer) whose upper-left corner is nearest to it. Without name texts and with frames.name_from_text
    {pattern, name}: each frame named from a text inside it that matches the pattern (name filled with its groups);
    where two frames hold one such text, the one on the most common bottom row."""
    from ezdxf import bbox
    fc = table.get("frames") or {}
    box_layer, name_layer = fc.get("box_layer", "PLOT_BOX"), fc.get("name_layer", "PLOT_NAME")
    msp = doc.modelspace()
    boxes = []
    for e in msp.query(f'*[layer=="{box_layer}"]'):          # LWPOLYLINE from CAD, POLYLINE from Rhino
        b = bbox.extents([e])
        if b.has_data:
            boxes.append((b.extmin.x, b.extmin.y, b.extmax.x, b.extmax.y))
    out = {}
    for t in msp.query(f'TEXT MTEXT[layer=="{name_layer}"]'):
        s = t.plain_text() if t.dxftype() == "MTEXT" else t.dxf.text
        name = s.split()[0] if s.split() else s
        p = t.dxf.insert
        if boxes:
            out[name] = min(boxes, key=lambda b: (b[0] - p.x) ** 2 + (b[3] - p.y) ** 2)
    nft = fc.get("name_from_text")
    if not out and boxes and nft:
        import collections
        row_y = collections.Counter(round(b[1]) for b in boxes).most_common(1)[0][0]
        for t in msp.query("TEXT MTEXT"):
            s = t.plain_text() if t.dxftype() == "MTEXT" else t.dxf.text
            m = re.fullmatch(nft["pattern"], s)
            if not m:
                continue
            p = t.dxf.insert
            inside = [b for b in boxes if b[0] <= p.x <= b[2] and b[1] <= p.y <= b[3]]
            if not inside:
                continue
            b = min(inside, key=lambda b: (abs(round(b[1]) - row_y), (b[2] - b[0]) * (b[3] - b[1])))
            name = nft["name"].format(*m.groups())
            if name not in out or abs(round(out[name][1]) - row_y) > abs(round(b[1]) - row_y):
                out[name] = b
    return out


def rgb_to_aci():
    from ezdxf.colors import DXF_DEFAULT_COLORS, int2rgb
    t = {}
    for i in range(1, 256):
        t.setdefault(int2rgb(DXF_DEFAULT_COLORS[i]), i)
    return t


class Doc:
    """The merged file, read once for all rows."""

    def __init__(self, src, work, table):
        import ezdxf
        t0 = time.time()
        self.dxf = to_dxf(src, work, table)
        t1 = time.time()
        self.doc = ezdxf.readfile(self.dxf)
        self.seconds = {"dwg_to_dxf": round(t1 - t0, 1), "read_dxf": round(time.time() - t1, 1)}
        self.frames = frames_by_name(self.doc, table)
        self.aci_of = rgb_to_aci()

    def frame(self, name):
        if name in self.frames:
            return self.frames[name]
        if name == "(extents)":                       # a sheet without frames: its extents stand for the frame
            from ezdxf import bbox
            b = bbox.extents(self.doc.modelspace())
            return (b.extmin.x, b.extmin.y, b.extmax.x, b.extmax.y)
        return None


def chain(e):
    """Names of the blocks an entity was drawn from, innermost first."""
    out = []
    r = getattr(e, "source_block_reference", None)
    while r is not None and len(out) < 10:
        out.append(r.dxf.name)
        r = getattr(r, "source_block_reference", None)
    return out


def window_of(fr, row, paper_mm):
    """CAD window (x0, y0, x1, y1) of a row: the frame's lower-left + anchor_mm is the box centre; the extents are
    the paper size times the scale, turned a quarter for rotate 90 or 270 (page up = CAD +x)."""
    s = row["scale"]
    ax, ay = row["anchor_mm"]
    cx, cy = fr[0] + ax, fr[1] + ay
    w, h = paper_mm
    if row.get("rotate", 90) in (90, 270):
        ex, ey = h * s, w * s
    else:
        ex, ey = w * s, h * s
    return cx - ex / 2, cy - ey / 2, cx + ex / 2, cy + ey / 2


def paper_rect(frame, win, row):
    """A CAD rectangle (the frame) in the plot's paper pt (x right, y down from the top-left)."""
    k = 1 / (row["scale"] * MM_PER_PT)
    rot = row.get("rotate", 90)
    if rot == 90:                                     # page up = CAD +x, page right = CAD -y
        x0, x1 = (win[3] - frame[3]) * k, (win[3] - frame[1]) * k
        y0, y1 = (win[2] - frame[2]) * k, (win[2] - frame[0]) * k
    elif rot == 0:
        x0, x1 = (frame[0] - win[0]) * k, (frame[2] - win[0]) * k
        y0, y1 = (win[3] - frame[3]) * k, (win[3] - frame[1]) * k
    else:
        return None                                   # 180 / 270: not clipped
    return x0, y0, x1, y1


# --- one plot --------------------------------------------------------------------------------------------------------
def render(D, table, row, paper_mm, box, frame=None, min_lw=0.005):
    """PDF bytes of one window of the file, by the row's treatment (see the example table for every key)."""
    from ezdxf import bbox as zbbox
    from ezdxf.addons import acadctb
    from ezdxf.addons.drawing import Frontend, RenderContext, config, layout
    from ezdxf.addons.drawing.properties import hex_to_rgb, rgb_to_hex
    from ezdxf.addons.drawing.pymupdf import PyMuPdfBackend, PyMuPdfRenderBackend
    from ezdxf.math import BoundingBox2d
    import collections

    doc = D.doc
    d = table["defaults"]
    g = lambda k, dv=None: row.get(k, d.get(k, dv))           # row value, else the table's default

    cp = ctb_path(table, row.get("ctb"), row["scale"]) if row.get("ctb") else None
    ctb = acadctb.load(str(cp)) if cp and cp.exists() else None
    RENDER_INFO["ctb"] = cp.name if ctb else None
    if ctb is None:
        print(f"  {row['key']}: no ctb found ({cp}); fallback pens: object colour as grey, "
              f"{d.get('fallback_pen_mm', 0.1)} mm")
    fallback_lw = d.get("fallback_pen_mm", 0.1)

    off = list(d.get("layers_off", [])) + list(row.get("layers_off", []))
    if not g("landscape", True):
        off += list(d.get("landscape_layers", []))
    on_l = {n.lower() for n in list(d.get("layers_on", [])) + list(row.get("layers_on", []))}
    treat = merged(d, row, "treat")
    tkeys = sorted(treat, key=len, reverse=True)
    ink_white = g("ink", "black") == "white"

    # level blocks: in a frame whose name carries a level, only that level's blocks (a merge block of the floor
    # below can reach into the next frame)
    lb = table.get("level_blocks")
    lvl = None
    if lb:
        m = re.search(lb["frame"], row["cad_frame"])
        lvl = m.group(1) if m else None

    def level_of(name):
        m = re.search(lb["block"], name)
        return m.group(1) if m else None

    # focus: the page's own building, plotted bright; everything else faint (fade, or the style's `other`)
    focus = tuple(row.get("focus") or ())
    fade = merged(d, row, "fade")
    fwin = [(frame[0] + r[0], frame[1] + r[1], frame[0] + r[2], frame[1] + r[3]) for r in (row.get("focus_within") or [])]
    falso = [(tuple(fa["blocks"]), (frame[0] + fa["rect"][0], frame[1] + fa["rect"][1],
                                    frame[0] + fa["rect"][2], frame[1] + fa["rect"][3]))
             for fa in (row.get("focus_also") or [])]
    never_layers = tuple(g("focus_never_layers", []) or ())
    never_blocks = tuple(g("focus_never_blocks", []) or ())

    def centre(entity):
        try:
            b = zbbox.extents([entity], fast=True)
        except Exception:
            return None
        if not b.has_data:
            return None
        return (b.extmin.x + b.extmax.x) / 2, (b.extmin.y + b.extmax.y) / 2

    def in_rects(c, rects):
        return c is not None and any(r[0] <= c[0] <= r[2] and r[1] <= c[1] <= r[3] for r in rects)

    def in_focus(entity):
        if never_layers and match(entity.dxf.get("layer", ""), never_layers):
            return False
        names = chain(entity)
        if never_blocks and any(n.startswith(never_blocks) for n in names):
            return False
        for blocks, r in falso:                      # blocks ["*"]: any block, or none
            if "*" in blocks or (names and names[-1].startswith(blocks)):
                if in_rects(centre(entity), [r]):
                    return True
        if not (names and names[-1].startswith(focus)):
            return False
        if not fwin:
            return True
        c = centre(entity)
        return c is None or in_rects(c, fwin)

    blocks_off = tuple(row.get("blocks_off") or ())
    blocks_off_exact = set(d.get("blocks_off_exact") or ()) | set(row.get("blocks_off_exact") or ())
    focus_off = list(row.get("focus_layers_off") or ())
    piece_off = tuple(d.get("piece_layers_off") or ()) + tuple(row.get("piece_layers_off") or ())
    only = tuple(row.get("layers_only") or ())
    solid_off = g("solid_fills", "off") == "off"
    drops = [(frame[0] + r[0], frame[1] + r[1], frame[0] + r[2], frame[1] + r[3]) for r in (row.get("drop_within") or [])]

    terrain_blocks = tuple(d.get("terrain_blocks") or ())
    terrain_layers = tuple(d.get("terrain_layers") or ())
    terrain_keep = tuple(g("terrain_keep_layers", []) or ())
    contours_on = g("contours", "on") != "off"

    style = (table.get("styles") or {}).get(row.get("style")) if row.get("style") else None
    if row.get("style") and style is None:
        print(f"  {row['key']}: style '{row['style']}' is not in the table's styles; plotted by the ctb")
    scale = row["scale"]
    spen = merged(d, row, "style_pen")
    sp_ref, sp_floor = spen.get("ref_scale"), spen.get("floor_mm", 0.0)
    hstyle = merged(d, row, "hatch_style")
    dashed_solid = g("dashed", "dash") == "solid"
    dashed_seen = collections.Counter()
    RENDER_INFO["dashed"] = dashed_seen

    def style_of(part, layer):
        for k in sorted((k for k in part if k != "*"), key=len, reverse=True):
            if match(layer, [k]):
                return part[k][0], part[k][1]
        return part["*"][0], part["*"][1]

    def layer_off(name):
        return name.lower() not in on_l and match(name, off)

    def treat_of(layer):
        for k in tkeys:
            if match(layer, [k]):
                return treat[k]
        return None

    def override(entity, props):
        names = chain(entity)
        t = entity.dxftype()
        if blocks_off and any(n.startswith(blocks_off) for n in names):
            props.is_visible = False
            return
        if blocks_off_exact and any(n in blocks_off_exact for n in names):
            props.is_visible = False
            return
        if piece_off and t != "INSERT" and match(props.layer, piece_off):
            props.is_visible = False                  # drawn pieces only: block references often sit on layer 0
            return
        if only and t != "INSERT" and not match(props.layer, only):
            props.is_visible = False
            return
        if solid_off and t == "HATCH" and entity.dxf.get("solid_fill", 0):
            props.is_visible = False                  # solid fills print as dark masses
            return
        if drops:
            try:
                b = zbbox.extents([entity], fast=True)
            except Exception:
                b = None
            if b is not None and b.has_data and any(
                    r[0] <= b.extmin.x and b.extmax.x <= r[2] and r[1] <= b.extmin.y and b.extmax.y <= r[3]
                    for r in drops):
                props.is_visible = False
                return
        if not contours_on:
            from_terrain = terrain_blocks and any(n.startswith(terrain_blocks) for n in names)
            if (from_terrain or (terrain_layers and match(props.layer, terrain_layers))) and \
                    not (terrain_keep and match(props.layer, terrain_keep)):
                props.is_visible = False
                return
        if focus_off and match(props.layer, focus_off) and in_focus(entity):
            props.is_visible = False
            return
        obj = tuple(hex_to_rgb(props.color[:7]))
        if ctb is not None:
            aci = D.aci_of.get(obj, 7)
            st = ctb[aci]
            lw = ctb.get_lineweight(aci)
            if lw is not None and lw > 0:
                props.lineweight = lw
            base = obj if st.color is None else tuple(st.color)
            s = max(0, min(100, st.screen)) / 100.0
        else:
            base, s = obj, 1.0
            props.lineweight = fallback_lw
        y = round(0.299 * base[0] + 0.587 * base[1] + 0.114 * base[2])
        tr = treat_of(props.layer)
        if tr:
            if "screen" in tr:
                s = min(s, tr["screen"] / 100.0)
            if "lw" in tr:
                props.lineweight = tr["lw"]
        f_in = (not focus and not falso) or in_focus(entity)
        if not f_in:
            if "screen" in fade:
                s = min(s, fade["screen"] / 100.0)
            if "lw" in fade and props.lineweight and props.lineweight > 0:
                props.lineweight = max(min_lw, props.lineweight * fade["lw"])
        v = round(255 - (255 - y) * s)
        if ink_white:
            v = 255 - v
        props.color = rgb_to_hex((v, v, v))
        if style:                                     # opaque grey and pen by layer, set outright
            part = dict(style["focus"]) if f_in else dict(style.get("other", style["focus"]))
            if f_in:
                part.update(row.get("style_focus") or {})
            grey, pen = style_of(part, props.layer)
            if hstyle and t == "HATCH":
                hk = next((k for k in sorted(hstyle, key=len, reverse=True) if match(props.layer, [k])), None)
                if hk:
                    grey, pen = hstyle[hk]
            props.color = grey
            if sp_ref and scale > sp_ref:             # style pens are set for ref_scale; thinner at smaller scales
                pen = max(sp_floor, pen * sp_ref / scale)
            props.lineweight = pen
        if dashed_solid and props.linetype_pattern and str(props.linetype_name).upper() not in ("CONTINUOUS", ""):
            # a dashed line plotted solid at the thinnest pen in its own SVG group 'dashed' (dashed in Figma)
            props.linetype_pattern = tuple()
            props.layer = "dashed"
            props.lineweight = sp_floor if sp_floor else min(props.lineweight or 0.07, 0.07)
            dashed_seen[str(props.linetype_name)] += 1

    pad = 0.05 * max(box[2] - box[0], box[3] - box[1])
    wx0, wy0, wx1, wy1 = box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad

    def keep_entity(e):
        t = e.dxftype()
        if t in SKIP_TYPES:
            return False
        if layer_off(e.dxf.get("layer", "0")):
            return False
        if t == "INSERT" and lvl is not None:
            bl = level_of(e.dxf.name)
            if bl is not None and bl != lvl:
                return False
        try:
            b = zbbox.extents([e], fast=True)
        except Exception:
            return True
        if not b.has_data:
            return True
        return not (b.extmax.x < wx0 or b.extmin.x > wx1 or b.extmax.y < wy0 or b.extmin.y > wy1)

    ctx = RenderContext(doc)

    def layer_states(layers):                         # draw_layout resets the layers, then calls this
        for lp in layers:
            if layer_off(lp.layer):
                lp.is_visible = False
            elif lp.layer.lower() in on_l:
                lp.is_visible = True                  # a layer frozen in the file, asked for by the table
    ctx.set_layer_properties_override(layer_states)
    cfg = config.Configuration(
        lineweight_policy=config.LineweightPolicy.ABSOLUTE, lineweight_scaling=1.0, min_lineweight=0.005,
        line_policy=config.LinePolicy.ACCURATE, hatch_policy=config.HatchPolicy.NORMAL,
        min_hatch_line_distance=0.3 * scale, hatching_timeout=20.0, min_dash_length=0.1 * scale,
        text_policy=config.TextPolicy.IGNORE, color_policy=config.ColorPolicy.COLOR,
        background_policy=config.BackgroundPolicy.OFF,
        proxy_graphic_policy=config.ProxyGraphicPolicy.SHOW, image_policy=config.ImagePolicy.DISPLAY)

    class ThinRender(PyMuPdfRenderBackend):           # ezdxf floors pens at 0.05 mm; let thin pens plot true
        def configure(self, config):
            super().configure(config)
            self.min_lineweight = min_lw
            self.abs_min_stroke_width = min_lw * 72 / 25.4

    class ThinBackend(PyMuPdfBackend):
        def make_backend(self, page, settings):
            return ThinRender(page, settings)

    backend = ThinBackend()
    fe = Frontend(ctx, backend, config=cfg)
    fe.push_property_override_function(override)
    fe.draw_layout(doc.modelspace(), filter_func=keep_entity, finalize=True)
    page = layout.Page(paper_mm[0], paper_mm[1], layout.Units.mm, margins=layout.Margins.all(0))
    settings = layout.Settings(fit_page=False, scale=1.0 / scale, page_alignment=layout.PageAlignment.MIDDLE_CENTER,
                               content_rotation=row.get("rotate", 90), max_stroke_width=0.05, min_stroke_width=0.0005)
    pdf = backend.get_pdf_bytes(page, settings=settings, render_box=BoundingBox2d([(box[0], box[1]), (box[2], box[3])]))
    if frame is not None and g("clip_frame", True):
        r = paper_rect(frame, box, row)
        if r:
            pdf = clip_to(pdf, r)
    return pdf


def clip_to(pdf, r):
    """The plot with everything outside r (paper pt) cut away; nothing moves."""
    import pymupdf
    with pymupdf.open(stream=pdf, filetype="pdf") as src:
        R = src[0].rect
        c = pymupdf.Rect(max(R.x0, r[0]), max(R.y0, r[1]), min(R.x1, r[2]), min(R.y1, r[3]))
        if c.contains(R) or c.is_empty:
            return pdf
        out = pymupdf.open()
        np_ = out.new_page(width=R.width, height=R.height)
        np_.show_pdf_page(c, src, 0, clip=c)
        return out.tobytes(garbage=3, deflate=True)


def turn_pdf(pdf, deg):
    """The plot turned by deg (counter-clockwise) about the page centre, for a drawing a few degrees off square."""
    import math
    import pymupdf
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    with pymupdf.open(stream=pdf, filetype="pdf") as d:
        pg = d[0]
        pg.clean_contents()
        cx, cy = pg.rect.width / 2, pg.rect.height / 2
        e, f = cx - c * cx + s * cy, cy - s * cx - c * cy
        xref = pg.get_contents()[0]
        d.update_stream(xref, f"q {c:.6f} {s:.6f} {-s:.6f} {c:.6f} {e:.3f} {f:.3f} cm\n".encode() + d.xref_stream(xref) + b"\nQ")
        return d.tobytes(garbage=3, deflate=True)


def content_hash(pdf_bytes):
    import pymupdf
    h = hashlib.sha1()                                # every stream; no dates or ids, so equal drawings hash equal
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as d:
        for x in range(1, d.xref_length()):
            if d.xref_is_stream(x):
                h.update(d.xref_stream(x) or b"")
    return h.hexdigest()


def previous_manifest(root, rd):
    if not root.exists():
        return {}
    runs = sorted((x for x in root.iterdir() if x.is_dir() and x != rd and (x / "manifest.json").exists()),
                  key=lambda x: (x / "manifest.json").stat().st_mtime)
    if not runs:
        return {}
    m = json.loads((runs[-1] / "manifest.json").read_text(encoding="utf-8"))
    return {r["key"]: r for r in m["rows"] if r.get("hash")}


# --- commands --------------------------------------------------------------------------------------------------------
def cmd_frames(a):
    table = load_table(a.table)
    D = Doc(pathlib.Path(a.src), out_root(table, a) / "dxf", table)
    print(f"read {D.dxf.name}: {D.seconds}")
    for n, b in D.frames.items():
        print(f"  {n}: x {b[0]:.0f}..{b[2]:.0f}, y {b[1]:.0f}..{b[3]:.0f} ({(b[2] - b[0]) / 1000:.1f} x {(b[3] - b[1]) / 1000:.1f} m)")
    need = sorted({r["cad_frame"] for r in table["rows"] if r.get("source", "cad") == "cad"} - set(D.frames) - {"(extents)"})
    print("frames the table names that the file lacks:", ", ".join(need) or "none")


def cmd_plot(a):
    import pymupdf
    import svg_out
    T0 = time.time()
    table = load_table(a.table)
    root = out_root(table, a)
    run = a.run or time.strftime("%y%m%d_%H%M")
    rd = root / run
    rd.mkdir(parents=True, exist_ok=True)
    prev = previous_manifest(root, rd)
    src = pathlib.Path(a.src)
    D = Doc(src, root / "dxf", table)
    print(f"read {D.dxf.name}: {D.seconds}, frames: {', '.join(D.frames) or 'none'}")
    d = table["defaults"]
    rows_out = []
    combined = pymupdf.open()
    for row in sorted(table["rows"], key=lambda r: (str(r.get("page", "")), r["key"])):
        if a.only and str(row.get("page")) not in a.only and row["key"] not in a.only:
            continue
        rec = {"key": row["key"], "page": row.get("page"), "box": row["box"]["name"], "source": row.get("source", "cad")}
        rows_out.append(rec)
        if rec["source"] != "cad":
            rec["skipped"] = f"source: {rec['source']}"
            continue
        fr = D.frame(row["cad_frame"])
        if fr is None:
            rec["error"] = f"frame '{row['cad_frame']}' is not in {src.name} (frames: {', '.join(D.frames) or 'none'})"
            print("STOP row", row["key"], rec["error"])
            continue
        t0 = time.time()
        bw, bh = row["box"]["w"], row["box"]["h"]
        paper = (bw * MM_PER_PT, bh * MM_PER_PT)
        win = window_of(fr, row, paper)
        pdf = render(D, table, row, paper, win, frame=fr)
        if row.get("turn_deg"):
            pdf = turn_pdf(pdf, row["turn_deg"])
        t1 = time.time()
        p = rd / f"{row['key']}.pdf"
        p.write_bytes(pdf)
        h = content_hash(pdf)
        sp = merged(d, row, "style_pen")
        floor_pt = (sp["floor_mm"] * 72 / 25.4 if row.get("style") and sp.get("floor_mm") and sp.get("ref_scale")
                    and row["scale"] > sp["ref_scale"] else None)
        f, kind, why = svg_out.figma_form(p, floor_pt)
        t2 = time.time()
        with pymupdf.open(p) as one:                  # white ink: a dark sheet behind it, in this leafing copy only
            pg = combined.new_page(width=bw, height=bh)
            if row.get("ink", d.get("ink")) == "white":
                pg.draw_rect(pg.rect, color=None, fill=(0.16, 0.16, 0.15))
            pg.show_pdf_page(pg.rect, one, 0)
        ox = max(0.0, min(win[2], fr[2]) - max(win[0], fr[0]))
        oy = max(0.0, min(win[3], fr[3]) - max(win[1], fr[1]))
        outside = 1 - ox * oy / ((win[2] - win[0]) * (win[3] - win[1]))
        old = prev.get(row["key"])
        rec.update(cad_frame=row["cad_frame"], frame_mm=[round(v) for v in fr], window_mm=[round(v) for v in win],
                   anchor_mm=row["anchor_mm"], scale=row["scale"], ctb=RENDER_INFO.get("ctb"),
                   ink=row.get("ink", d.get("ink", "black")), paper_mm=[round(v, 2) for v in paper], paper_pt=[bw, bh],
                   pdf=p.name, figma=f.name, outside_frame=round(outside, 3), figma_kind=kind, figma_why=why,
                   figma_bytes=f.stat().st_size, hash=h, unchanged=bool(old and old.get("hash") == h),
                   dashed_solid=dict(RENDER_INFO.get("dashed") or {}),
                   seconds={"render": round(t1 - t0, 1), "convert": round(t2 - t1, 1)})
        print(f"{row['key']:>14} p{row.get('page')} {row['cad_frame']} 1:{row['scale']} {rec['ink']} -> {kind} "
              f"({why}) {rec['seconds']}{' unchanged' if rec['unchanged'] else ''}"
              f"{f' WINDOW {outside:.0%} OUTSIDE THE FRAME' if outside > 0.02 else ''}")
    if combined.page_count:
        combined.save(rd / "drawings.pdf")
    man = {"run": run, "table": str(table["_path"]), "src": str(src),
           "src_mtime": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(src.stat().st_mtime)),
           "dxf": str(D.dxf), "read": D.seconds, "total_seconds": round(time.time() - T0, 1), "rows": rows_out}
    (rd / "manifest.json").write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"run {run}: {len(rows_out)} rows, {man['total_seconds']} s -> {rd}")


def fit_row(D, table, row, png, search_m=30.0, out_png=None):
    """Suggest an anchor: render the row's window wider by search_m on each side, without terrain and landscape, and
    slide it over a picture of the present box drawing (<key>.png, the box alone) for the best overlap of ink.
    Writes an overlay (present drawing grey, CAD red at the suggested anchor)."""
    import numpy as np
    import pymupdf
    from numpy.fft import irfft2, rfft2
    from PIL import Image
    fr = D.frame(row["cad_frame"])
    bw, bh = row["box"]["w"], row["box"]["h"]
    s = row["scale"]
    m_pt = search_m * 1000 / s / MM_PER_PT
    big = dict(row, contours="off", landscape=False, style=None, focus=None, focus_also=None)
    paper = ((bw + 2 * m_pt) * MM_PER_PT, (bh + 2 * m_pt) * MM_PER_PT)
    pdf = render(D, table, big, paper, window_of(fr, big, paper))
    im = Image.open(png).convert("RGB")
    k = im.width / bw
    gr = np.asarray(im, float).mean(2)
    ref = np.abs(gr - np.median(gr)) > 40
    with pymupdf.open(stream=pdf, filetype="pdf") as d:
        pix = d[0].get_pixmap(matrix=pymupdf.Matrix(k, k), alpha=True)
    cad = np.frombuffer(pix.samples, np.uint8).reshape(pix.h, pix.w, pix.n)[..., 3] > 40
    H, W = cad.shape

    def dil(x, r=2):
        y = x.copy()
        for dx in range(-r, r + 1):
            for dy in range(-r, r + 1):
                y |= np.roll(np.roll(x, dx, 0), dy, 1)
        return y
    R = np.zeros((H, W), bool)
    R[: ref.shape[0], : ref.shape[1]] = ref[:H, :W]
    A, B = dil(cad).astype(float), dil(R).astype(float)
    c = irfft2(rfft2(A) * np.conj(rfft2(B)), s=A.shape)
    iy, ix = np.unravel_index(np.argmax(c), c.shape)
    iy = iy if iy < H / 2 else iy - H
    ix = ix if ix < W / 2 else ix - W
    off = m_pt * k
    base = c[int(round(off)) % H, int(round(off)) % W]
    dx_pt, dy_pt = (ix - off) / k, (iy - off) / k
    mm = MM_PER_PT * s
    if row.get("rotate", 90) == 90:
        d_ax, d_ay = -dy_pt * mm, -dx_pt * mm         # paper right = CAD -y, paper down = CAD -x
    else:
        d_ax, d_ay = dx_pt * mm, -dy_pt * mm
    new = [round(row["anchor_mm"][0] + d_ax), round(row["anchor_mm"][1] + d_ay)]
    res = {"key": row["key"], "shift_pt": [round(dx_pt, 1), round(dy_pt, 1)],
           "shift_m": [round(d_ax / 1000, 2), round(d_ay / 1000, 2)], "anchor_mm": new, "was": row["anchor_mm"],
           "overlap_best": round(float(c.max() / max(A.sum(), 1)), 3),
           "overlap_was": round(float(base / max(A.sum(), 1)), 3)}
    if out_png:
        crop = cad[iy: iy + ref.shape[0], ix: ix + ref.shape[1]] if iy >= 0 and ix >= 0 else cad[:0, :0]
        o = np.stack([np.where(ref, 150, 25)] * 3, -1).astype(np.uint8)
        if crop.shape == ref.shape:
            o[crop] = (255, 40, 40)
        Image.fromarray(o).save(out_png)
    return res


def cmd_fit(a):
    table = load_table(a.table)
    D = Doc(pathlib.Path(a.src), out_root(table, a) / "dxf", table)
    d = pathlib.Path(a.pngs)
    for row in table["rows"]:
        if row.get("source", "cad") != "cad" or (a.keys and row["key"] not in a.keys):
            continue
        if not (d / f"{row['key']}.png").exists() or D.frame(row["cad_frame"]) is None:
            continue
        print(json.dumps(fit_row(D, table, row, d / f"{row['key']}.png", a.search_m, d / f"{row['key']}_fit.png"),
                         ensure_ascii=False))


def cmd_post(a):
    import urllib.request
    import uuid
    table = load_table(a.table)
    rd = run_dir(table, a)
    man = json.loads((rd / "manifest.json").read_text(encoding="utf-8"))
    jobs = [r for r in man["rows"] if r.get("figma") and (a.all or not r.get("unchanged"))]
    if a.only:
        jobs = [r for r in jobs if str(r.get("page")) in a.only or r["key"] in a.only]
    if a.reply == ["count"]:
        print(len(jobs), "files:", ", ".join(j["key"] for j in jobs))
        return
    if a.reply[0].startswith("http"):
        urls = a.reply
    else:
        R = json.loads(pathlib.Path(a.reply[0]).read_text(encoding="utf-8"))
        urls = [u["submitUrl"] for u in R.get("uploads", R)]
    if len(urls) != len(jobs):
        sys.exit(f"{len(urls)} URLs for {len(jobs)} files: " + ", ".join(j["key"] for j in jobs))
    out = []
    for u, j in zip(urls, jobs):
        f = rd / j["figma"]
        mime = "image/svg+xml" if f.suffix == ".svg" else "image/png"
        b = uuid.uuid4().hex
        body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"_cad_{j['key']}{f.suffix}\"\r\n"
                f"Content-Type: {mime}\r\n\r\n").encode() + f.read_bytes() + f"\r\n--{b}--\r\n".encode()
        req = urllib.request.Request(u, data=body, method="POST",
                                     headers={"Content-Type": f"multipart/form-data; boundary={b}"})
        with urllib.request.urlopen(req, timeout=600) as resp:
            r = json.loads(resp.read().decode())
        out.append({"key": j["key"], "reply": r})
        print(j["key"], r.get("success"), r.get("placedNodeId") or r.get("imageHash") or r)
    (rd / "post.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")


PLACE = r"""// Put each uploaded plot into its drawing box at 1:1 (the box unchanged), after deleting the box's layers named in
// the row's `replace` and any earlier cad_plot_*. Run with use_figma as it is.
const page = await figma.getNodeByIdAsync(PAGE); await figma.setCurrentPageAsync(page);
const res = [];
for (const J of JOBS) {
  let frame = J.frame ? await figma.getNodeByIdAsync(J.frame) : null;
  if (frame && frame.parent !== page) frame = null;
  if (!frame && CLONE_PREFIX) {
    const nn = CLONE_PREFIX + String(J.page).padStart(2, '0') + ' ';
    frame = page.children.find(c => c.type === 'FRAME' && c.name.startsWith(nn)) || null;
  }
  const node = J.node ? await figma.getNodeByIdAsync(J.node) : null;
  if (!frame || !node) { res.push([J.key, 'missing', !!frame, !!node]); continue; }
  let box = J.boxId ? await figma.getNodeByIdAsync(J.boxId) : null;
  if (box && !(box === frame || frame.findOne(n => n === box))) box = null;
  box = box || frame.findAll(n => n.name === J.box && Math.abs(n.x - J.x) < 1 && Math.abs(n.y - J.y) < 1)[0]
            || frame.findOne(n => n.name === J.box);
  if (!box) { res.push([J.key, 'no box']); continue; }
  for (const k of [...box.children]) {
    if (J.replace.includes(k.name) || k.name.startsWith('cad_plot_')) k.remove();
  }
  node.name = 'cad_plot_' + J.key;
  box.appendChild(node);
  node.x = 0; node.y = 0;
  const ok = Math.abs(node.width - J.w) < 0.5 && Math.abs(node.height - J.h) < 0.5;
  if (!ok && node.width > 0) node.resize(J.w, J.h);   // the SVG is written at the box's size in pt
  res.push([J.key, box.id, node.id, +node.width.toFixed(2), +node.height.toFixed(2), ok ? 'size ok' : 'resized']);
}
return res;"""


def cmd_placejs(a):
    table = load_table(a.table)
    fg = table.get("figma") or {}
    body = a.target == "body"
    page = a.page or (fg.get("page") if body else fg.get("test_page"))
    if not page:
        sys.exit("no Figma page: set figma.page / figma.test_page in the table, or give --page")
    rd = run_dir(table, a)
    posted = {r["key"]: r["reply"].get("placedOnNodeId") or r["reply"].get("placedNodeId")
              for r in json.loads((rd / "post.json").read_text(encoding="utf-8"))}
    jobs = []
    for row in table["rows"]:
        if row["key"] in posted:
            b = row["box"]
            jobs.append({"key": row["key"], "page": row.get("page"), "box": b["name"], "boxId": b.get("id") if body else None,
                         "x": b["x"], "y": b["y"], "w": b["w"], "h": b["h"], "replace": row.get("replace", []),
                         "node": posted[row["key"]], "frame": row.get("page_frame") if body else None})
    clone = "" if body else fg.get("clone_prefix", "TEST ")
    js = (f"const PAGE={json.dumps(page)};\nconst CLONE_PREFIX={json.dumps(clone, ensure_ascii=False)};\n"
          f"const JOBS={json.dumps(jobs, ensure_ascii=False)};\n" + PLACE)
    (rd / "place.js").write_text(js, encoding="utf-8")
    print(rd / "place.js", len(jobs), "rows,", len(js), "chars")


FAINT = r"""// On dark pages, the plot's faint greys become white with opacity (MAP: grey -> [opacity, heaviest stroke]).
// Only layers under cad_plot_* are touched; the page's own building keeps its tones. Stops at BUDGET ms; run again
// until every frame returns left: 0. One heavy page per call.
const T0 = Date.now(), BUDGET = 52000;
const page = await figma.getNodeByIdAsync(PAGE); await figma.setCurrentPageAsync(page);
const hex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const res = [];
for (const ID of IDS) {
  const f = await figma.getNodeByIdAsync(ID);
  if (!f) { res.push({frame: ID, missing: true}); continue; }
  const plots = []; const find = n => { if (n.name.startsWith('cad_plot')) { plots.push(n); return; } if ('children' in n && n.visible) for (const c of n.children) find(c); };
  for (const c of f.children) find(c);
  let done = 0, left = 0, out = Date.now() - T0 > BUDGET;
  const conv = (p, n, s) => { if (p.type !== 'SOLID' || p.visible === false) return null; const m = MAP[hex(p.color)];
    if (!m || (p.opacity != null && p.opacity < 1)) return null; if (out) { left++; return null; }
    if (s && n.strokeWeight !== figma.mixed && n.strokeWeight > m[1]) n.strokeWeight = m[1];
    done++; if (done % 200 === 0 && Date.now() - T0 > BUDGET) out = true; return {type: 'SOLID', color: {r: 1, g: 1, b: 1}, opacity: m[0]}; };
  const walk = n => { if ('children' in n) { for (const c of n.children) walk(c); return; }
    if ('strokes' in n && n.strokes.length === 1) { const p = conv(n.strokes[0], n, true); if (p) n.strokes = [p]; }
    if ('fills' in n && n.fills !== figma.mixed && n.fills.length === 1) { const p = conv(n.fills[0], n, false); if (p) n.fills = [p]; } };
  for (const p of plots) walk(p);
  res.push({frame: f.name, done, left});
}
return {res, ms: Date.now() - T0};"""

DASH = r"""// Vectors inside SVG groups named 'dashed' under cad_plot_* get DASH as dash pattern and STROKE as weight. Stops at
// BUDGET ms; run again until every frame returns left: 0.
const T0 = Date.now(), BUDGET = 52000;
const page = await figma.getNodeByIdAsync(PAGE); await figma.setCurrentPageAsync(page);
const res = [];
for (const ID of IDS) {
  const f = await figma.getNodeByIdAsync(ID);
  if (!f) { res.push({frame: ID, missing: true}); continue; }
  const groups = []; const find = (n, inPlot) => { const p = inPlot || n.name.startsWith('cad_plot');
    if (p && n.name === 'dashed') { groups.push(n); return; } if ('children' in n) for (const c of n.children) find(c, p); };
  for (const c of f.children) find(c, false);
  let done = 0, left = 0;
  const walk = n => { if ('children' in n) { for (const c of n.children) walk(c); return; }
    if (!('dashPattern' in n) || (n.dashPattern.length === DASH.length && n.dashPattern.every((v, i) => v === DASH[i]))) return;
    if (Date.now() - T0 > BUDGET) { left++; return; }
    n.dashPattern = DASH; n.strokeWeight = STROKE; done++; };
  for (const g of groups) walk(g);
  res.push({frame: f.name, groups: groups.length, done, left});
}
return {res, ms: Date.now() - T0};"""


def cmd_figmajs(a):
    table = load_table(a.table)
    fg = table.get("figma") or {}
    page = a.page or fg.get("page")
    if not page:
        sys.exit("no Figma page: set figma.page in the table, or give --page")
    head = f"const PAGE={json.dumps(page)};\nconst IDS={json.dumps(a.ids)};\n"
    if a.kind == "faint":
        m = table.get("faint_white") or {}
        if not m:
            sys.exit("the table has no `faint_white` map (grey: [opacity, heaviest stroke])")
        js = head + f"const MAP={json.dumps({k.lower(): v for k, v in m.items()})};\n" + FAINT
    else:
        dz = table.get("dashed_figma") or {}
        js = head + f"const DASH={json.dumps(dz.get('dash', [2, 1.5]))};\nconst STROKE={json.dumps(dz.get('stroke', 0.25))};\n" + DASH
    root = out_root(table, a)
    root.mkdir(parents=True, exist_ok=True)
    p = root / f"{a.kind}.js"
    p.write_text(js, encoding="utf-8")
    print(p, len(js), "chars")


def main():
    if len(sys.argv) == 1:
        print(__doc__)
        return
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    fr = sub.add_parser("frames")
    fr.add_argument("src")
    p = sub.add_parser("plot")
    p.add_argument("src")
    p.add_argument("--run")
    p.add_argument("--only", nargs="*")
    f = sub.add_parser("fit")
    f.add_argument("src")
    f.add_argument("pngs")
    f.add_argument("keys", nargs="*")
    f.add_argument("--search-m", type=float, default=30.0)
    q = sub.add_parser("post")
    q.add_argument("run")
    q.add_argument("reply", nargs="+")
    q.add_argument("--all", action="store_true")
    q.add_argument("--only", nargs="*", help="page numbers or row keys")
    j = sub.add_parser("placejs")
    j.add_argument("run")
    j.add_argument("--target", choices=("clones", "body"), default="clones",
                   help="clones: frames named '<clone_prefix>NN ...' on figma.test_page; body: each row's page_frame")
    j.add_argument("--page", help="Figma page id (default from the table)")
    g = sub.add_parser("figmajs")
    g.add_argument("kind", choices=("faint", "dash"))
    g.add_argument("ids", nargs="+", help="Figma frame ids of the pages")
    g.add_argument("--page", help="Figma page id (default figma.page)")
    for sp in (fr, p, f, q, j, g):
        sp.add_argument("--table", required=True, help="the project's table (yaml)")
        sp.add_argument("--out", help="output folder (default: the table's work_dir)")
    a = ap.parse_args()
    {"frames": cmd_frames, "plot": cmd_plot, "fit": cmd_fit, "post": cmd_post, "placejs": cmd_placejs,
     "figmajs": cmd_figmajs}[a.cmd](a)


if __name__ == "__main__":
    main()
