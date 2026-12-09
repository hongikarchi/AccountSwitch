"""Print check: before a PDF exported from Figma goes to a print shop, every page is checked and a review page shows,
per page, pass or what to fix, with a cropped picture of each problem.

Two sources, used together when both are there:
- Figma, read with `figma-js <page>`: the command writes a JS file; run it with the Figma MCP `use_figma` on the file
  that holds the page and save its return as JSON. It records which top-level frames print (config `print_frames`),
  each picture's real resolution in its box (crop counted), text running out of its box or cut by a frame edge, text
  under the minimum size, empty picture places (layers named like config `slot.layer`), faded and hidden layers, and
  web-only marks (config `web_marks`).
- The PDF exported from Figma (what the print shop gets): page size, page count and order, each embedded picture's
  resolution on paper, small text and text past the page edge, fonts not embedded, colour (Figma writes RGB only:
  said plainly, never converted).

Run:
  uv run --no-project --with pyyaml --with pillow --with pymupdf python -X utf8 "<skill dir>/scripts/print_check.py" <cmd>

Commands:
  figma-js <page> --out DIR [--config FILE] [--doc NAME]
      write DIR/read_<page>.js for one Figma page; --doc names an entry of the config's `figma_files` for the hint
  check [--figma read.json] [--pdf file.pdf] --out DIR [--config FILE] [--limit N] [--label NAME]
      the check; writes DIR/<yymmdd_HHMM>_<label>/review.html, summary.md and result.json

Values that differ between projects (paper, dpi thresholds, text minimum, frame and layer names) come from the YAML
file given with --config; see examples/config.yaml in the skill folder. Without --config the defaults below apply.
--out may be left out when the config has `out:` (a path relative to the config file).
"""
import argparse
import copy
import datetime
import html
import json
import pathlib
import re
import sys

SKILL = pathlib.Path(__file__).resolve().parent

PAPERS = {"A0": (841, 1189), "A1": (594, 841), "A2": (420, 594), "A3": (297, 420), "A4": (210, 297), "A5": (148, 210),
          "B4": (257, 364), "B3": (364, 515), "LETTER": (215.9, 279.4), "TABLOID": (279.4, 431.8)}

DEFAULTS = {
    "paper": {"size": "A3", "orientation": "landscape", "width_mm": None, "height_mm": None, "name": None},
    "tolerance": {"pdf_mm": 1.0, "figma_pt": 1.5},
    "dpi": {"fix": 200, "check": 300},
    "min_text_pt": 6.0,
    "min_box_pt": 24,
    "print_frames": ".*",
    "not_counted": None,
    "not_counted_label": None,
    "page_limit": None,
    "label_split": " · ",
    "title_layer": "title",
    "slot": {"layer": "slot", "label": "slot_label", "status": "slot_status"},
    "web_marks": {"layers": r"^(prev|next|이전|다음|nav|btn[-_ ]?(prev|next))\b",
                  "texts": r"^(이전|다음|PREV|NEXT|이전 쪽|다음 쪽)$"},
    "figma_files": {},
    "out": None,
}


# --- config ---------------------------------------------------------------------------------------------------------
def _merge(base, over):
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = v
    return base


def load_config(path=None, **over):
    """The defaults, then the YAML file, then keyword overrides. Adds the derived paper size in mm and pt."""
    cfg = copy.deepcopy(DEFAULTS)
    if path:
        import yaml
        p = pathlib.Path(path)
        _merge(cfg, yaml.safe_load(p.read_text(encoding="utf-8")) or {})
        if cfg.get("out"):
            cfg["out"] = str((p.parent / cfg["out"]).resolve())
    _merge(cfg, over)
    pp = cfg["paper"]
    if pp.get("width_mm") and pp.get("height_mm"):
        w, h = float(pp["width_mm"]), float(pp["height_mm"])
    else:
        size = str(pp.get("size") or "A3").upper()
        if size not in PAPERS:
            sys.exit(f"unknown paper size {size}; give paper.width_mm and paper.height_mm instead")
        a, b = PAPERS[size]
        w, h = (b, a) if pp.get("orientation", "landscape") == "landscape" else (a, b)
    cfg["paper_mm"] = (w, h)
    cfg["paper_pt"] = (w / 25.4 * 72, h / 25.4 * 72)
    if not pp.get("name"):
        orient = "가로" if w > h else "세로"
        pp["name"] = f"{pp.get('size', '')} {orient}".strip() if not pp.get("width_mm") else f"{w:g} × {h:g} mm"
    return cfg


def out_dir(args_out, cfg):
    d = args_out or cfg.get("out")
    if not d:
        sys.exit("give --out <folder> (or `out:` in the config); results are never written into the skill folder")
    d = pathlib.Path(d).resolve()
    if d == SKILL.parent or SKILL.parent in d.parents:
        sys.exit(f"--out {d} is inside the skill folder; name a folder in the project instead")
    return d


# --- the Figma read -------------------------------------------------------------------------------------------------
READ = r"""const C=__CFG__;
const PAGE=C.page,PRINT=new RegExp(C.print,''),MINPT=C.minPt,MINBOX=C.minBox;
const WEB=C.webLayers?new RegExp(C.webLayers,'i'):null,WEBTXT=C.webTexts?new RegExp(C.webTexts,'i'):null;
const pg=figma.root.children.find(p=>p.name===PAGE);if(!pg)return {error:'no page '+PAGE};await pg.loadAsync();
const out={page:PAGE,frames:[],sizes:{}},want=new Set();
for(const f of pg.children.filter(c=>c.type==='FRAME')){
  const fx=f.absoluteTransform[0][2],fy=f.absoluteTransform[1][2];
  const rel=b=>b?[+(b.x-fx).toFixed(1),+(b.y-fy).toFixed(1),+b.width.toFixed(1),+b.height.toFixed(1)]:null;
  const outside=(r,a)=>r&&a&&(r.x<a.x-.5||r.y<a.y-.5||r.x+r.width>a.x+a.width+.5||r.y+r.height>a.y+a.height+.5);
  const F={id:f.id,name:f.name,x:Math.round(f.x),y:Math.round(f.y),w:f.width,h:f.height,print:PRINT.test(f.name),
    title:null,texts:[],imgs:[],slots:[],faded:[],hidden:0,web:[],nText:0};
  if(!F.print){const tl=f.findOne(x=>x.name===C.title&&x.type==='TEXT');F.title=tl?tl.characters.slice(0,80):null;
    out.frames.push({id:F.id,name:F.name,x:F.x,y:F.y,w:F.w,h:F.h,print:false,title:F.title});continue;}
  if('opacity' in f&&f.opacity<.999)F.faded.push([f.id,f.name,+f.opacity.toFixed(2)]);
  const walk=n=>{for(const k of ('children' in n?n.children:[])){
    if(k.visible===false){F.hidden++;continue;}   // hidden layers do not print; their children are not looked at
    if('opacity' in k&&k.opacity<.999)F.faded.push([k.id,k.name,+k.opacity.toFixed(2),rel(k.absoluteBoundingBox)]);
    if(WEB&&WEB.test(k.name))F.web.push([k.id,k.name,rel(k.absoluteBoundingBox)]);
    if(k.name===C.slot){const near=nm=>('children' in k&&k.findOne(x=>x.name===nm))||n.children.find(x=>x.name===nm&&x.type==='TEXT');
      const l=near(C.slotLabel),s=near(C.slotStatus);
      F.slots.push([k.id,l&&l.characters?l.characters.slice(0,60):'',s&&s.characters?s.characters.slice(0,40):'',rel(k.absoluteBoundingBox)]);}
    if('fills' in k&&Array.isArray(k.fills))for(const p of k.fills)if(p.type==='IMAGE'&&p.visible!==false&&Math.min(k.width,k.height)>=MINBOX){want.add(p.imageHash);
      F.imgs.push({id:k.id,name:k.name,box:rel(k.absoluteBoundingBox),w:k.width,h:k.height,hash:p.imageHash,mode:p.scaleMode,t:p.imageTransform||null,sf:p.scalingFactor||null});}
    if(k.type==='TEXT'){F.nText++;const ch=k.characters;if(k.name===C.title&&!F.title)F.title=ch.slice(0,80);
      if(WEBTXT&&WEBTXT.test(ch.trim())&&!F.web.some(w=>w[0]===k.id))F.web.push([k.id,'text: '+ch.trim(),rel(k.absoluteBoundingBox)]);
      const sz=k.getStyledTextSegments(['fontSize']).map(s=>s.fontSize),min=sz.length?Math.min(...sz):99;
      const b=k.absoluteBoundingBox,r=k.absoluteRenderBounds,auto=k.textAutoResize;
      const overV=auto==='NONE'&&r&&b&&r.y+r.height>b.y+b.height+3,overH=(auto==='NONE'||auto==='HEIGHT')&&r&&b&&r.x+r.width>b.x+b.width+3;
      let cut=outside(b,f.absoluteBoundingBox)||outside(r,f.absoluteBoundingBox);   // the box too: Figma trims render bounds at a clipping frame
      for(let a=k.parent;a&&a!==f;a=a.parent)if(a.type==='FRAME'&&a.clipsContent&&(outside(b,a.absoluteBoundingBox)||outside(r,a.absoluteBoundingBox)))cut=true;
      if(overV||overH||cut||min<MINPT)F.texts.push({id:k.id,name:k.name,s:ch.slice(0,40),box:rel(b),render:rel(r),min:+min.toFixed(2),over:!!(overV||overH),cut:!!cut});}
    walk(k);}};
  walk(f);out.frames.push(F);}
for(const h of want){const im=figma.getImageByHash(h);if(im){const s=await im.getSizeAsync();out.sizes[h]=[s.width,s.height];}}
return out;"""


def render_js(page, cfg):
    c = {"page": page, "print": cfg["print_frames"] or ".*", "minPt": float(cfg["min_text_pt"]),
         "minBox": float(cfg["min_box_pt"]), "webLayers": (cfg["web_marks"] or {}).get("layers") or "",
         "webTexts": (cfg["web_marks"] or {}).get("texts") or "", "title": cfg["title_layer"],
         "slot": cfg["slot"]["layer"], "slotLabel": cfg["slot"]["label"], "slotStatus": cfg["slot"]["status"]}
    return READ.replace("__CFG__", json.dumps(c, ensure_ascii=False))


def figma_js(page, cfg, out, doc=None):
    out.mkdir(parents=True, exist_ok=True)
    f = out / f"read_{page}.js"
    f.write_text(render_js(page, cfg), encoding="utf-8")
    key = (cfg.get("figma_files") or {}).get(doc) if doc else None
    where = f"the Figma file {key}" if key else "the Figma file that holds the page"
    print(f"{f}: run with use_figma on {where}, save its return as {out / f'read_{page}.json'}")
    return f


# --- one problem ----------------------------------------------------------------------------------------------------
def item(level, what, box=None, detail=""):
    """level: 'fix' (고칠 것) or 'check' (확인) or 'info'; box: [x, y, w, h] in pt on the page, for the crop."""
    return {"level": level, "what": what, "box": box, "detail": detail}


def dpi_in_box(img, px):
    """The picture's resolution on paper in its box, for its scale mode and crop (1 pt = 1/72 inch)."""
    W, H = px
    w, h = img["w"], img["h"]
    m, t = img["mode"], img["t"]
    if m == "CROP" and t:
        return 72 * min(t[0][0] * W / w, t[1][1] * H / h)
    if m == "FIT":
        return 72 * min(W / w, H / h)
    if m == "TILE":
        return 72 / (img["sf"] or 1)
    return 72 / max(w / W, h / H)   # FILL: scaled to cover the box


def covers(a, b):
    """Box a holds box b entirely."""
    return a[0] <= b[0] + 0.5 and a[1] <= b[1] + 0.5 and a[0] + a[2] >= b[0] + b[2] - 0.5 and a[1] + a[3] >= b[1] + b[3] - 0.5


def visible(box, fw, fh):
    x, y, w, h = box
    return x < fw and y < fh and x + w > 0 and y + h > 0


def dpi_item(cfg, d, prefix, box, det):
    fix, chk = cfg["dpi"]["fix"], cfg["dpi"]["check"]
    if d < fix:
        return item("fix", f"{prefix}해상도 {d:.0f} dpi ({fix:g} 미만)", box, det)
    if d < chk:
        return item("check", f"{prefix}해상도 {d:.0f} dpi ({chk:g} 미만)", box, det)
    return None


# --- Figma side -----------------------------------------------------------------------------------------------------
def check_frame(F, sizes, cfg):
    out = []
    fw, fh = F["w"], F["h"]
    pw, ph = cfg["paper_pt"]
    tol = cfg["tolerance"]["figma_pt"]
    min_pt = float(cfg["min_text_pt"])
    if abs(fw - pw) > tol or abs(fh - ph) > tol:
        pw_mm, ph_mm = cfg["paper_mm"]
        out.append(item("fix", f"프레임 크기 {fw:.0f} × {fh:.0f} pt ({fw / 72 * 25.4:.0f} × {fh / 72 * 25.4:.0f} mm): "
                               f"{cfg['paper']['name']} {pw_mm:g} × {ph_mm:g} mm 아님"))
    imgs = F.get("imgs", [])
    for k, im in enumerate(imgs):
        if not visible(im["box"], fw, fh) or min(im["w"], im["h"]) < cfg["min_box_pt"] or im["hash"] not in sizes:
            continue
        if any(covers(o["box"], im["box"]) for o in imgs[k + 1:]):
            continue   # wholly under a picture drawn above it (layers run bottom to top): it does not print
        d = int(dpi_in_box(im, sizes[im["hash"]]))
        W, H = sizes[im["hash"]]
        it = dpi_item(cfg, d, "그림 ", im["box"],
                      f"원본 {W}×{H} px, 칸 {im['w'] / 72 * 25.4:.0f}×{im['h'] / 72 * 25.4:.0f} mm, 레이어 {im['name']}")
        if it:
            out.append(it)
    for t in F.get("texts", []):
        box = t["render"] or t["box"]
        if t["cut"]:
            out.append(item("fix", f"글자가 잘림: “{t['s']}”", box, "프레임이나 칸 밖으로 나간 글자는 인쇄되지 않음"))
        elif t["over"]:
            out.append(item("fix", f"글자가 칸을 넘침: “{t['s']}”", box, "글 상자보다 글이 김"))
        if t["min"] < min_pt:
            out.append(item("check", f"글자 {t['min']:g} pt ({min_pt:g} pt 미만): “{t['s']}”", box))
    for sid, label, status, box in F.get("slots", []):
        out.append(item("fix", f"빈 그림 자리{f' ({status})' if status else ''}", box, label))
    for fid, name, op, *box in F.get("faded", []):
        out.append(item("check", f"흐리게 된 레이어 {name} (불투명도 {op:g})", box[0] if box else None))
    for nid, name, box in F.get("web", []):
        out.append(item("fix", f"웹 전용 표시가 남음: {name}", box))
    if F.get("hidden"):
        out.append(item("info", f"숨긴 레이어 {F['hidden']}개 (인쇄되지 않음)"))
    return out


# --- PDF side -------------------------------------------------------------------------------------------------------
def norm(s):
    return re.sub(r"\s+", "", s or "")


def check_pdf(pdf, frames, cfg):
    """Per PDF page: its frame (by title text, else by order among the printed frames), size, pictures on paper,
    small text, text past the page edge. And for the file: fonts not embedded, colour."""
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    doc = fitz.open(pdf)
    pages, notes = [], []
    pw_mm, ph_mm = cfg["paper_mm"]
    tol = cfg["tolerance"]["pdf_mm"]
    min_pt = float(cfg["min_text_pt"])
    sep = cfg["label_split"]
    printed = [F for F in frames if F["print"]] if frames else []
    titles = [(F, norm(F.get("title") or F["name"].split(" ", 1)[-1].split(sep)[0])) for F in (frames or [])]
    text_seen = False
    for i, pg in enumerate(doc):
        r = pg.rect
        items = []
        mm = (r.width / 72 * 25.4, r.height / 72 * 25.4)
        if abs(mm[0] - pw_mm) > tol or abs(mm[1] - ph_mm) > tol:
            items.append(item("fix", f"쪽 크기 {mm[0]:.1f} × {mm[1]:.1f} mm ({cfg['paper']['name']} {pw_mm:g} × {ph_mm:g} mm가 아님)"))
        for info in pg.get_image_info(xrefs=True):
            x0, y0, x1, y1 = info["bbox"]
            bw, bh = x1 - x0, y1 - y0
            if bw < cfg["min_box_pt"] or bh < cfg["min_box_pt"] or x1 < 0 or y1 < 0 or x0 > r.width or y0 > r.height:
                continue
            d = int(72 * min(info["width"] / bw, info["height"] / bh))
            it = dpi_item(cfg, d, "PDF 그림 ", [x0, y0, bw, bh],
                          f"PDF 안 그림 {info['width']}×{info['height']} px, 종이 위 {bw / 72 * 25.4:.0f}×{bh / 72 * 25.4:.0f} mm")
            if it:
                items.append(it)
        txt = pg.get_text("dict")
        for b in txt["blocks"]:
            for line in b.get("lines", []):
                for s in line["spans"]:
                    if not s["text"].strip():
                        continue
                    text_seen = True
                    x0, y0, x1, y1 = s["bbox"]
                    box = [x0, y0, x1 - x0, y1 - y0]
                    if s["size"] < min_pt:
                        items.append(item("check", f"PDF 글자 {s['size']:.1f} pt ({min_pt:g} pt 미만): “{s['text'][:30]}”", box))
                    if x0 < -0.5 or y0 < -0.5 or x1 > r.width + 0.5 or y1 > r.height + 0.5:
                        items.append(item("fix", f"글자가 쪽 밖으로 나감: “{s['text'][:30]}”", box))
        page_text = norm(pg.get_text())
        frame = next((F for F, t in titles if t and t[:24] in page_text), None)
        if frame is None and len(printed) == len(doc):
            frame = printed[i]
        pages.append({"no": i + 1, "frame": frame, "items": merge_small(items, min_pt), "w": r.width, "h": r.height})
    fonts = {}
    for pg in doc:
        for f in pg.get_fonts(full=True):
            fonts[f[3]] = f[1]
    bad = sorted(n for n, ext in fonts.items() if ext in ("n/a", ""))
    if bad:
        notes.append(item("fix", f"PDF에 들어 있지 않은 글꼴: {', '.join(bad)}", None, "인쇄소에서 다른 글꼴로 바뀔 수 있음"))
    elif fonts:
        notes.append(item("info", f"글꼴 {len(fonts)}개 모두 PDF에 들어 있음"))
    if not text_seen and len(doc):
        notes.append(item("info", "PDF에서 글자를 읽을 수 없음(윤곽선): 글자 크기와 잘림은 Figma 쪽 점검으로 봄"))
    notes.append(item("info", "색: Figma가 내보내는 PDF는 RGB. 인쇄소에 'RGB PDF, 변환은 인쇄소에서' 또는 CMYK 파일이 필요한지 물어볼 것"))
    return doc, pages, notes


def merge_small(items, min_pt=6.0):
    """Many small-text spans on one page become one line with a count, so the table stays short."""
    small = [x for x in items if x["what"].startswith("PDF 글자") and x["level"] == "check"]
    rest = [x for x in items if x not in small]
    if len(small) > 3:
        sizes = sorted({float(re.search(r"([\d.]+) pt", x["what"]).group(1)) for x in small})
        rest.append(item("check", f"PDF {min_pt:g} pt 미만 글자 {len(small)}곳 (가장 작은 것 {sizes[0]:g} pt)", small[0]["box"]))
        return rest
    return items


# --- the review page ------------------------------------------------------------------------------------------------
LV = {"fix": "고칠 것", "check": "확인", "info": "참고"}


def crop(doc, page_no, box, dst):
    """The problem's place on the rendered PDF page, with a red box around it."""
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    from PIL import Image, ImageDraw
    pg = doc[page_no - 1]
    x, y, w, h = box
    m = 40
    clip = fitz.Rect(max(0, x - m), max(0, y - m), min(pg.rect.width, x + w + m), min(pg.rect.height, y + h + m))
    if clip.is_empty:
        return None
    z = 2.0
    pix = pg.get_pixmap(matrix=fitz.Matrix(z, z), clip=clip)
    im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    d = ImageDraw.Draw(im)
    d.rectangle([(x - clip.x0) * z, (y - clip.y0) * z, (x + w - clip.x0) * z, (y + h - clip.y0) * z], outline=(220, 0, 0), width=4)
    im.save(dst)
    return dst.name


def check(figma=None, pdf=None, limit=None, label=None, out=None, cfg=None):
    """Run the check; returns the run folder <out>/<yymmdd_HHMM>_<label>."""
    cfg = cfg or load_config()
    if not (figma or pdf):
        sys.exit("give --figma <read.json>, --pdf <file.pdf>, or both")
    out = out_dir(out, cfg)
    read = json.loads(pathlib.Path(figma).read_text(encoding="utf-8")) if figma else None
    if read and "frames" not in read:
        read = read.get("result", read)
    frames = read["frames"] if read else None
    sizes = read["sizes"] if read else {}
    label = label or (read["page"] if read else pathlib.Path(pdf).stem)
    limit = limit or cfg.get("page_limit")
    sep = cfg["label_split"]
    rd = out / f"{datetime.datetime.now():%y%m%d_%H%M}_{label}"
    rd.mkdir(parents=True, exist_ok=True)

    # per printed frame (Figma) and per PDF page; a PDF page is joined to its frame when found
    rows = {}
    order = []
    if frames:
        printed = sorted([F for F in frames if F["print"]], key=lambda F: (F["y"], F["x"]))
        for F in printed:
            rows[F["id"]] = {"label": F["name"].split(sep)[0], "items": check_frame(F, sizes, cfg), "pdf": None}
            order.append(F["id"])
    doc, notes = None, []
    if pdf:
        doc, pages, notes = check_pdf(pdf, frames, cfg)
        for p in pages:
            F = p["frame"]
            if F and not F["print"]:
                continue   # a frame that does not print was exported with the page
            key = F["id"] if F else f"pdf{p['no']}"
            if key not in rows:
                rows[key] = {"label": F["name"].split(sep)[0] if F else f"PDF {p['no']}쪽", "items": [], "pdf": None}
                order.append(key)
            rows[key]["pdf"] = p["no"]
            rows[key]["items"] += p["items"]
    # page count
    labels = [rows[k]["label"] for k in order]
    if cfg.get("not_counted"):
        nc = re.compile(cfg["not_counted"], re.I)
        counted = [x for x in labels if not nc.search(x)]
        excl = cfg.get("not_counted_label") or cfg["not_counted"]
        head = [item("info", f"인쇄 쪽 {len(labels)}쪽 (쪽수에 드는 쪽 {len(counted)}쪽: {excl} 제외)")]
    else:
        counted = labels
        head = [item("info", f"인쇄 쪽 {len(labels)}쪽")]
    if limit and len(counted) > limit:
        head.append(item("fix", f"쪽수 {len(counted)}쪽, 제한 {limit}쪽을 {len(counted) - limit}쪽 넘음"))
    if frames and doc is not None:
        missing = [rows[k]["label"] for k in order if rows[k]["pdf"] is None]
        if missing:
            head.append(item("check", f"PDF에 없는 인쇄 프레임 {len(missing)}개: {', '.join(missing[:12])}"))
        nums = [rows[k]["pdf"] for k in order if rows[k]["pdf"]]
        if nums != sorted(nums):
            head.append(item("fix", "PDF 쪽 순서가 Figma 쪽 번호 순서와 다름"))
    head += notes

    # crops
    n = 0
    for k in order:
        r = rows[k]
        for it in r["items"]:
            if it["box"] and doc is not None and r["pdf"]:
                n += 1
                it["crop"] = crop(doc, r["pdf"], it["box"], rd / f"c{n:03d}.png")
    write_review(rd, label, head, [rows[k] for k in order], bool(doc))
    (rd / "result.json").write_text(json.dumps({"head": head, "rows": [rows[k] for k in order]}, ensure_ascii=False, indent=1),
                                    encoding="utf-8")
    if doc is not None:
        doc.close()
    fixes = sum(1 for k in order for it in rows[k]["items"] if it["level"] == "fix") + sum(1 for x in head if x["level"] == "fix")
    checks = sum(1 for k in order for it in rows[k]["items"] if it["level"] == "check") + sum(1 for x in head if x["level"] == "check")
    ok = sum(1 for k in order if not any(it["level"] in ("fix", "check") for it in rows[k]["items"]))
    summary = [f"# 인쇄 점검 · {label}", "", f"- 쪽 {len(order)}개 중 통과 {ok}, 고칠 것 {fixes}건, 확인 {checks}건"]
    summary += [f"- {LV[x['level']]}: {x['what']}" for x in head]
    (rd / "summary.md").write_text("\n".join(summary) + "\n", encoding="utf-8")
    print("\n".join(summary))
    print(f"review: {rd / 'review.html'}")
    return rd


def write_review(rd, label, head, rows, has_pdf):
    def cell(items):
        if not any(i["level"] in ("fix", "check") for i in items):
            return "<td class=ok>통과</td>"
        return "<td>" + "".join(f"<div class={i['level']}>{LV[i['level']]} · {html.escape(i['what'])}</div>"
                                for i in items if i["level"] in ("fix", "check")) + "</td>"
    trs = "".join(f"<tr><td>{html.escape(r['label'])}</td><td>{r['pdf'] or '-'}</td>{cell(r['items'])}</tr>" for r in rows)
    cards = ""
    for r in rows:
        for i in r["items"]:
            if i["level"] == "info":
                continue
            img = f"<img src='{i['crop']}'>" if i.get("crop") else ""
            cards += (f"<div class=card><b>{html.escape(r['label'])}</b> <span class={i['level']}>{LV[i['level']]}</span> "
                      f"{html.escape(i['what'])}<br><small>{html.escape(i.get('detail') or '')}</small>{img}</div>")
    heads = "".join(f"<li class={x['level']}>{LV[x['level']]} · {html.escape(x['what'])}"
                    f"{(': ' + html.escape(x['detail'])) if x.get('detail') else ''}</li>" for x in head)
    (rd / "review.html").write_text(
        "<!doctype html><meta charset=utf-8><title>인쇄 점검</title><style>body{font:15px/1.55 'Noto Sans KR',sans-serif;"
        "max-width:1300px;margin:28px auto;color:#222}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;"
        "padding:6px 10px;text-align:left;vertical-align:top}th{background:#f4f3ef}.ok{color:#0a6b2d}.fix{color:#b00}"
        ".check{color:#a35c00}.info{color:#555}.card{display:inline-block;width:390px;vertical-align:top;margin:8px;padding:8px;"
        "border:1px solid #ddd}.card img{width:100%;margin-top:6px}</style>"
        f"<h1>인쇄 점검 · {html.escape(label)}</h1><ul>{heads}</ul>"
        f"<table><tr><th>쪽</th><th>PDF 쪽</th><th>결과</th></tr>{trs}</table>"
        f"<h2>문제 위치{'' if has_pdf else ' (PDF가 없어 그림 없음)'}</h2>{cards}", encoding="utf-8")


# --- command line ---------------------------------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(prog="print_check.py", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    j = sub.add_parser("figma-js", help="write the JS that reads one Figma page (run it with use_figma)")
    j.add_argument("page", help="the Figma page name, exactly as in the file")
    j.add_argument("--out", help="folder for read_<page>.js (and the JSON you save)")
    j.add_argument("--config", help="project YAML (see examples/config.yaml)")
    j.add_argument("--doc", help="a name under figma_files in the config, for the hint")
    c = sub.add_parser("check", help="check the Figma read and/or the PDF and write the review page")
    c.add_argument("--figma", help="the saved use_figma return (JSON)")
    c.add_argument("--pdf", help="the PDF exported from Figma")
    c.add_argument("--out", help="folder the run folder is written into")
    c.add_argument("--config", help="project YAML (see examples/config.yaml)")
    c.add_argument("--limit", type=int, help="page limit for the counted pages; overrides config page_limit")
    c.add_argument("--label", help="name of the run (default: the Figma page or the PDF name)")
    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return
    cfg = load_config(a.config)
    if a.cmd == "figma-js":
        figma_js(a.page, cfg, out_dir(a.out, cfg), a.doc)
    else:
        check(a.figma, a.pdf, a.limit, a.label, a.out, cfg)


if __name__ == "__main__":
    main()
