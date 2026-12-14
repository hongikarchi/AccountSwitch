"""Link to Figma: pictures and drawings other people upload to a shared folder replace their places in Figma, like an
InDesign link. The Figma layer keeps its size, scale mode and crop; only the picture in it changes. Nothing else in
Figma is touched (text, layout, other layers).

The project gives a config (YAML, see the skill's examples/config.yaml): the Figma documents, the upload folders, the
slots (one fixed file name per place), the checks, and `state_dir`, where this tool keeps what was applied (lock.json:
the file's hash, size and pixel size, the Figma picture hash, the Figma targets, the history for revert), every applied
file (store/), each run's scripts and review pages (run/), and the Figma reads (figma_<doc>.json). The upload folder's
path is local: env LINK_TO_FIGMA_DIR, or `upload_dir:` in the local file (`local:` in the config, default
<state_dir>/local.yaml). The config is passed as --config <file> or found in env LINK_TO_FIGMA_CONFIG.

Run:
  uv run --no-project --with pyyaml --with pillow --with pymupdf --with numpy --with playwright python -X utf8 \
      "<skill dir>/scripts/link_to_figma.py" --config <config.yaml> <cmd>

  readme             write the uploaders' guide (README.md and README.txt by default) into the upload folder
  scan <doc> [pages..]   write <state>/scan_<doc>.js; run it with use_figma on that doc's file, save its return as
                     <state>/figma_<doc>.json (every picture layer: id, name, frame, box, picture hash, crop)
  status             what changed in the upload folder since last applied, with the checks; holds back what warns
  link <slot> <doc> <node>   tie a picture layer someone placed in Figma to a slot (after status lists it)
  apply [slots..] [--accept] the clean changed slots (or the named ones; --accept takes warnings): keep the replaced
                     file in the old folder, copy to `copy_to` if set, and write the Figma run (<state>/run/<run>/)
  post <run> <doc> <url..|reply.json>   POST the run's files to the URLs upload_assets returned (in its order)
  verify <run> <doc> [swap reply.json]  check the swap against a fresh read-back (new picture on every target, box
                     and crop unchanged), record the applied state, write the before/after review page
  revert <slot>      put the previous file back (as a new run); the newer file in the upload folder is held
  js <run> <doc>     write run/<run>/swap_<doc>.js again from run/<run>/<doc>.json
  trial              forget this config's record and Figma reads; write trial_page.js and trial_clean.js

The Figma part of a run, per doc (one use_figma file):
  1. get_screenshot of each frame named in run/<doc>.json "frames" -> run/before_<id>.png (curl the URL)
  2. upload_assets count=N currentPageId=<page> (no nodeIds: each file lands as a scratch layer named _link_<hash>)
     -> post <run> <doc> <urls in order>
  3. use_figma run/swap_<doc>.js -> save the return as run/<doc>_swap.json
  4. get_screenshot of the same frames -> run/after_<id>.png; scan <doc> <pages> again and run it;
     verify <run> <doc>
"""
import datetime
import hashlib
import json
import os
import pathlib
import shutil
import sys
import time
import unicodedata

import yaml

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
HERE = pathlib.Path(__file__).resolve().parent

# set by load(): the config, its folder, and the state paths
C = {}
CFG_PATH = None
STATE = STORE = LOCK = None

DEFAULT_CHECKS = {"aspect_tol": 0.02, "min_dpi": 240, "settle_s": 3, "figma_max_mb": 9.5}
DEFAULT_NAMES = {"old": "_OLD", "guide": ["README.md", "README.txt"], "legacy_guides": [], "skip_subfolders": []}


# --- settings and state -------------------------------------------------------------------------------------------
def load(path):
    global C, CFG_PATH, STATE, STORE, LOCK
    CFG_PATH = pathlib.Path(path).resolve()
    if not CFG_PATH.is_file():
        sys.exit(f"config not found: {CFG_PATH}")
    C = yaml.safe_load(CFG_PATH.read_text(encoding="utf-8")) or {}
    for k in ("docs", "folders", "state_dir"):
        if not C.get(k):
            sys.exit(f"config {CFG_PATH}: `{k}` is missing")
    C["checks"] = {**DEFAULT_CHECKS, **(C.get("checks") or {})}
    C["names"] = {**DEFAULT_NAMES, **(C.get("names") or {})}
    C.setdefault("slots", {})
    STATE = rel(C["state_dir"])
    skill = HERE.parent
    if STATE == skill or skill in STATE.parents or STATE in skill.parents:
        sys.exit(f"state_dir {STATE} is in or above the skill folder: copy the config into the project and give the "
                 "project's own folder")
    STORE, LOCK = STATE / "store", STATE / "lock.json"


def rel(p):
    """A config path: absolute as it is, relative to the config file's folder."""
    p = pathlib.Path(os.path.expandvars(os.path.expanduser(str(p))))
    return p if p.is_absolute() else (CFG_PATH.parent / p).resolve()


def OLD():
    return C["names"]["old"]


def GUIDES():
    return tuple(C["names"]["guide"])


def upload_dir():
    d = os.environ.get("LINK_TO_FIGMA_DIR")
    if not d:
        loc = rel(C["local"]) if C.get("local") else STATE / "local.yaml"
        if loc.exists():
            d = (yaml.safe_load(loc.read_text(encoding="utf-8")) or {}).get("upload_dir")
    if not d:
        d = C.get("upload_dir")   # only in an untracked config (a trial)
    if not d:
        sys.exit("upload folder unknown: set LINK_TO_FIGMA_DIR or write `upload_dir:` in the local file "
                 f"({C.get('local') or STATE / 'local.yaml'})")
    p = rel(d)
    if not p.is_dir():
        sys.exit(f"upload folder not reachable: {p} (is the drive connected?)")
    return p


def load_lock():
    return json.loads(LOCK.read_text(encoding="utf-8")) if LOCK.exists() else {"slots": {}}


def save_lock(lock):
    STATE.mkdir(parents=True, exist_ok=True)
    LOCK.write_text(json.dumps(lock, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")


def RUNS():
    return STATE / "run"


def nfc(s):
    return unicodedata.normalize("NFC", s)


def sha1(path):
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def slots():
    out = {}
    for name, s in (C.get("slots") or {}).items():
        s = s or {}
        if s.get("folder") not in C["folders"]:
            sys.exit(f"slot {name}: folder {s.get('folder')!r} is not in `folders`")
        f = C["folders"][s["folder"]]
        kind = f.get("kind", "any")
        out[nfc(str(name))] = {**s, "kind": s.get("kind") or (kind if kind != "any" else None),
                               "doc": s.get("doc") or f.get("doc")}
    return out


def kind_of(path, slot_kind):
    if slot_kind in ("image", "drawing"):
        return slot_kind
    return "drawing" if path.suffix.lower() == ".pdf" else "image"


def pixel_size(path):
    from PIL import Image
    with Image.open(path) as im:
        return list(im.size)


def now_stamp():
    return datetime.datetime.now().strftime("%y%m%d_%H%M")


# --- the upload folder --------------------------------------------------------------------------------------------
def survey():
    """Each linked file in the upload folder by slot, and the files no slot names. A linked folder's subfolders count as
    the folder itself (people sort pictures into subfolders); the old folder and `names.skip_subfolders` are skipped."""
    base, S = upload_dir(), slots()
    skip = {OLD(), *C["names"]["skip_subfolders"]}
    guides = set(GUIDES()) | set(C["names"]["legacy_guides"])
    found, strays = {}, []
    for folder, fc in C["folders"].items():
        d = base / folder
        if not d.is_dir():
            continue
        exts = [e.lower() for e in fc.get("ext", [])]
        sources = [e.lower() for e in fc.get("sources", [])]
        for p in sorted(d.rglob("*")):
            if any(part in skip for part in p.relative_to(d).parts[:-1]):
                continue
            if p.is_dir() or p.name.startswith((".", "~$")) or p.name in guides or p.name.lower() == "thumbs.db":
                continue
            stem = nfc(p.stem).strip()
            if p.suffix.lower() in sources:
                continue   # a drawing's source (CAD file, plot style): what the slot PDFs are made from, not a slot file
            if p.suffix.lower() not in exts:
                strays.append((p, f"이 폴더에서 받지 않는 형식({p.suffix})"))
            elif stem not in S:
                strays.append((p, "자리 목록에 없는 이름"))
            elif S[stem]["folder"] != folder:
                strays.append((p, f"'{S[stem]['folder']}' 폴더에 올려야 하는 자리"))
            else:
                found.setdefault(stem, []).append(p)
    return found, strays


# --- Figma: what is placed where ----------------------------------------------------------------------------------
SCAN = r"""const out={pages:[],layers:[],sizes:{}};const want=new Set();
for(const pg of figma.root.children){if(ONLY.length&&!ONLY.includes(pg.name))continue;await pg.loadAsync();out.pages.push([pg.id,pg.name]);
  const top=n=>{let x=n;while(x.parent&&x.parent.type!=='PAGE')x=x.parent;return x;};
  for(const n of pg.findAll(n=>(n.name&&n.name.startsWith('link/'))||('fills' in n&&Array.isArray(n.fills)&&n.fills.some(f=>f.type==='IMAGE')))){
    const fr=top(n),imgs=('fills' in n&&Array.isArray(n.fills))?n.fills.map((f,i)=>[i,f]).filter(x=>x[1].type==='IMAGE'):[];
    const kids=n.name.startsWith('link/')&&'children' in n?n.children.map(k=>[k.id,k.name,k.type,+k.x.toFixed(2),+k.y.toFixed(2),+k.width.toFixed(2),+k.height.toFixed(2)]):[];
    for(const [,f] of imgs)want.add(f.imageHash);
    out.layers.push({id:n.id,name:n.name,type:n.type,page:pg.id,frame:fr.id,frameName:fr.name,
      w:+n.width.toFixed(2),h:+n.height.toFixed(2),
      fills:imgs.map(([i,f])=>({i,hash:f.imageHash,mode:f.scaleMode,t:f.imageTransform||null,sf:f.scalingFactor||null,rot:f.rotation||0})),kids});}}
for(const h of want){const im=figma.getImageByHash(h);if(im){const s=await im.getSizeAsync();out.sizes[h]=[s.width,s.height];}}
return out;"""


def doc_cfg(doc):
    if doc not in C["docs"]:
        sys.exit(f"doc {doc!r} is not in the config's `docs` ({', '.join(C['docs'])})")
    return C["docs"][doc]


def scan(doc, pages=()):
    """scan_<doc>.js reads every page (or the named ones) of the doc's Figma file. Save its return as figma_<doc>.json."""
    d = doc_cfg(doc)
    STATE.mkdir(parents=True, exist_ok=True)
    f = STATE / f"scan_{doc}.js"
    f.write_text(f"const ONLY={json.dumps(list(pages), ensure_ascii=False)};\n" + SCAN, encoding="utf-8")
    print(f"{f}: run with use_figma on {d['figma']}, save its return as {STATE / f'figma_{doc}.json'}")


def figma_state(doc):
    f = STATE / f"figma_{doc}.json"
    if not f.exists():
        return None
    d = json.loads(f.read_text(encoding="utf-8"))
    return d if "layers" in d else d.get("result", d)


def known_hashes(entry):
    """Every picture hash a slot has had: its applied file and Figma copy, its history."""
    hs = set()
    for a in [entry.get("applied")] + entry.get("history", []):
        if a:
            hs.update(x for x in (a.get("sha1"), a.get("figma_hash")) if x)
    return hs


def targets_for(slot, doc, entry, fig, current_sha):
    """The Figma layers a slot reaches: layers named link/<slot> (a frame for a drawing, or a picture layer), layers
    tied by `link`, and any picture layer carrying a picture this slot has had or the upload folder's current file (a
    person dragged the file into Figma). Returns [(layer, how)]."""
    if not fig:
        return []
    tied = set((entry.get("tied") or {}).get(doc, []))
    hs = known_hashes(entry) | ({current_sha} if current_sha else set())
    inside = placed_drawings(fig)
    out = []
    for L in fig["layers"]:
        if L["id"] in inside:
            continue
        if L["name"] == f"link/{slot}" or L["name"].startswith(f"link/{slot} "):
            out.append((L, "이름"))
        elif L["id"] in tied:
            out.append((L, "연결"))
        elif any(f["hash"] in hs for f in L["fills"]):
            out.append((L, "같은 그림"))
    return out


def placed_drawings(fig):
    """Ids of the drawings this tool placed inside link/ frames: the frame is their target, not the drawing itself."""
    return {k[0] for L in fig["layers"] if L["name"].startswith("link/") for k in L.get("kids", [])
            if k[1].endswith(" drawing")}


def built_hashes(doc):
    """Picture hashes of the files in the doc's `built` folders (pictures the project placed in Figma itself, by another
    tool): a Figma picture hash is the SHA-1 of the uploaded file, so these are not hand-placed pictures."""
    out = set()
    for d in (doc_cfg(doc).get("built") or []):
        d = rel(d)
        if d.is_dir():
            out |= {sha1(f) for f in d.rglob("*") if f.is_file()}
    return out


def unlinked_pictures(fig, reached, doc):
    """Picture layers in Figma no slot reaches and no `built` folder holds, for a person to tie with `link` when they
    hold a slot's picture."""
    if not fig:
        return []
    built, inside = built_hashes(doc), placed_drawings(fig)
    return [L for L in fig["layers"] if L["fills"] and L["id"] not in reached and L["id"] not in inside
            and not L["name"].startswith(("link/", "_link_")) and not all(f["hash"] in built for f in L["fills"])]


# --- checks -------------------------------------------------------------------------------------------------------
def check_image(path, entry, targets, fig, c):
    """Warnings that hold an image back: its shape differs from the picture it replaces (the crop would show another
    part or stretch it), or it is too coarse for its largest box at print size."""
    warn, notes = [], []
    px = pixel_size(path)
    prev = (entry.get("applied") or {}).get("px")
    if not prev and targets:   # first time: the picture now in Figma is the reference where a crop depends on its shape
        for L, _ in targets:   # (a FILL box covers itself with any shape, so a placeholder's shape does not matter there)
            for f in L["fills"]:
                if f["mode"] == "CROP" and f["hash"] in (fig or {}).get("sizes", {}):
                    prev = fig["sizes"][f["hash"]]
                    break
            if prev:
                break
    if prev:
        r0, r1 = prev[0] / prev[1], px[0] / px[1]
        if abs(r1 / r0 - 1) > c["aspect_tol"]:
            warn.append(f"비율이 다름: 이전 {prev[0]}×{prev[1]} ({r0:.3f}), 새 파일 {px[0]}×{px[1]} ({r1:.3f})")
    for L, _ in targets:
        if not L["fills"]:
            continue
        dpi = _density(L, px) * 72
        if dpi < c["min_dpi"]:
            warn.append(f"해상도 부족: '{L['frameName']}'의 칸({L['w']:.0f}×{L['h']:.0f} pt)에서 {dpi:.0f} dpi")
        elif dpi < 300:
            notes.append(f"'{L['frameName']}' 칸에서 {dpi:.0f} dpi (300 미만, 인쇄 가능)")
    return px, warn, notes


def pdf_page(path):
    """A PDF's first page size in pt as shown (rotation applied) and its page count; raises on a broken file."""
    from pdf_drawing import fitz
    with fitz.open(path) as d:
        if d.page_count < 1:
            raise ValueError("no pages")
        r = d[0].rect
        return [round(r.width, 2), round(r.height, 2)], d.page_count


def check_drawing(path, entry, targets, c):
    """Warnings that hold a drawing back: its sheet changed shape or turned (a drawing keeps the scale and place a
    person gave it, so another sheet would land larger, smaller or sideways). The first time, a sheet whose shape is
    not its frame's is noted."""
    warn, notes = [], []
    pg, n = pdf_page(path)
    if n > 1:
        warn.append(f"PDF가 {n}쪽: 첫 쪽만 씀. 한 파일에 한 장으로")
    prev = (entry.get("applied") or {}).get("page_pt")
    if prev:
        if (prev[0] >= prev[1]) != (pg[0] >= pg[1]):
            warn.append(f"용지 방향이 바뀜: 이전 {prev[0]:.0f}×{prev[1]:.0f} pt, 새 파일 {pg[0]:.0f}×{pg[1]:.0f} pt")
        elif abs((pg[0] / pg[1]) / (prev[0] / prev[1]) - 1) > c["aspect_tol"] or abs(pg[0] / prev[0] - 1) > 0.01:
            warn.append(f"용지 크기가 바뀜: 이전 {prev[0]:.0f}×{prev[1]:.0f} pt, 새 파일 {pg[0]:.0f}×{pg[1]:.0f} pt")
    else:
        for L, _ in targets:
            if not L["fills"] and abs((pg[0] / pg[1]) / (L["w"] / L["h"]) - 1) > 0.05:
                notes.append(f"용지 비율({pg[0] / pg[1]:.2f})이 '{L['frameName']}'의 도면 칸 비율({L['w'] / L['h']:.2f})과 다름: "
                             "너비에 맞춰 넣고, 칸이 잘라 보여줌")
    return pg, warn, notes


def _density(L, px):
    f, (W, H), w, h = L["fills"][0], px, L["w"], L["h"]
    if f["mode"] == "CROP" and f["t"]:
        return min(f["t"][0][0] * W / w, f["t"][1][1] * H / h)
    if f["mode"] == "FIT":
        return min(W / w, H / h)
    if f["mode"] == "TILE":
        return 1 / (f["sf"] or 1)
    return 1 / max(w / W, h / H)


# --- status -------------------------------------------------------------------------------------------------------
def gather():
    """One row per slot (and per stray file): state, file, targets, warnings. Used by status and apply."""
    c, S, lock = C, slots(), load_lock()
    found, strays = survey()
    figs = {d: figma_state(d) for d in c["docs"]}
    # a file still being copied changes size or time between two looks; a network drive's clock may differ from this
    # PC's, so the file's own time is not compared with the clock
    look = {p: (p.stat().st_size, p.stat().st_mtime) for fs in found.values() for p in fs}
    if look:
        time.sleep(c["checks"]["settle_s"])
    rows = []
    for name, s in S.items():
        e = lock["slots"].get(name, {})
        files = found.get(name, [])
        row = {"slot": name, "s": s, "e": e, "files": files, "warn": [], "notes": [], "targets": []}
        if not files:
            row["state"] = "없음" if not e.get("applied") else "서버에서 사라짐"
            rows.append(row)
            continue
        if len(files) > 1:
            row["state"] = "파일 두 개"
            row["warn"].append("같은 자리에 파일이 둘: " + ", ".join(p.name for p in files))
            rows.append(row)
            continue
        p = files[0]
        st = p.stat()
        row["file"] = p
        if (st.st_size, st.st_mtime) != look[p]:
            row["state"] = "올리는 중"
            row["warn"].append("크기가 바뀌는 중(복사 중). 잠시 뒤 다시 확인")
            rows.append(row)
            continue
        h = sha1(p)
        row["sha1"] = h
        applied = e.get("applied") or {}
        if h == applied.get("sha1"):
            row["state"] = "반영됨"
        elif h in e.get("held", []):
            row["state"] = "보류(되돌림)"
        else:
            row["state"] = "새 파일" if not applied else "바뀜"
        fig = figs.get(s["doc"])
        row["targets"] = targets_for(name, s["doc"], e, fig, h)
        if row["state"] in ("새 파일", "바뀜"):
            kind = kind_of(p, s.get("kind"))
            row["kind"] = kind
            if fig is None:
                row["warn"].append(f"Figma 상태를 아직 읽지 않음 (scan {s['doc']})")
            elif not row["targets"]:
                row["notes"].append("Figma에 이 자리의 칸이 아직 없음 (기록과 copy_to만 반영)")
            try:   # the whole file is read, so a file cut off in copying is caught
                if kind == "image":
                    from PIL import Image
                    with Image.open(p) as im:
                        im.load()
                    row["px"], w, n = check_image(p, e, row["targets"], fig, c["checks"])
                else:
                    row["page_pt"], w, n = check_drawing(p, e, row["targets"], c["checks"])
                row["warn"] += w
                row["notes"] += n
            except Exception as ex:
                row["warn"].append(f"파일을 끝까지 읽을 수 없음(깨졌거나 복사 중): {ex}")
        rows.append(row)
    seen = {}   # one layer reached by two slots: neither goes in until a person says which
    for r in rows:
        for L, _ in r["targets"]:
            seen.setdefault(L["id"], []).append(r)
    for lid, rs in seen.items():
        if len(rs) > 1:
            for r in rs:
                r["warn"].append(f"Figma 칸 {lid}에 자리 둘이 닿음: " + ", ".join(x["slot"] for x in rs))
    for p, why in strays:
        rows.append({"slot": None, "file": p, "state": "자리 없음", "warn": [why], "notes": [], "targets": []})
    return rows, figs, lock, S


def status():
    rows, figs, lock, S = gather()
    order = {"바뀜": 0, "새 파일": 1, "자리 없음": 2, "파일 두 개": 3, "올리는 중": 4, "보류(되돌림)": 5, "서버에서 사라짐": 6,
             "반영됨": 7, "없음": 8}
    rows.sort(key=lambda r: (order.get(r["state"], 9), r["slot"] or ""))
    for r in rows:
        name = r["slot"] or "-"
        f = r.get("file")
        tg = ", ".join(f"{L['frameName'].split(' ')[0]}/{L['name']}({how})" for L, how in r["targets"]) or "-"
        mark = "보류" if r["warn"] else ("반영 가능" if r["state"] in ("바뀜", "새 파일") else "")
        print(f"{r['state']:<8} {name:<16} {f.name if f else '':<28} Figma: {tg}  {mark}")
        for w in r["warn"]:
            print(f"           ! {w}")
        for n in r["notes"]:
            print(f"           - {n}")
    for doc, fig in figs.items():
        reached = {L["id"] for r in rows for L, _ in r["targets"]}
        reached |= {x["id"] for e in lock["slots"].values() for x in (e.get("targets") or {}).get(doc, [])}
        un = unlinked_pictures(fig, reached, doc)
        if un:
            print(f"\n{doc}: 자리에 연결되지 않은 그림 칸 {len(un)}개 (자리 그림이면 `link <slot> {doc} <id>`)")
            for L in un[:40]:
                print(f"  {L['id']:<10} {L['frameName'][:40]:<40} {L['name'][:24]:<24} {L['w']:.0f}×{L['h']:.0f}")
    return rows


def link(slot, doc, node):
    doc_cfg(doc)
    slot = nfc(slot)
    if slot not in slots():
        sys.exit(f"{slot}: not a slot in the config")
    lock = load_lock()
    e = lock["slots"].setdefault(slot, {})
    t = e.setdefault("tied", {}).setdefault(doc, [])
    if node not in t:
        t.append(node)
    save_lock(lock)
    print(f"{slot}: {doc} {node} tied")


# --- apply --------------------------------------------------------------------------------------------------------
def keep(path, sha):
    STORE.mkdir(parents=True, exist_ok=True)
    dst = STORE / (sha + path.suffix.lower())
    if not dst.exists():
        shutil.copy2(path, dst)
    return dst


def stored(sha):
    for p in STORE.glob(sha + ".*"):
        return p
    return None


def to_old(slot, prev, new_sha=None):
    """The version a new file replaces goes to the upload folder's old folder as YYMMDD_HHMM_<name>."""
    if not prev or prev["sha1"] == new_sha:   # the same file applied again (to newly tied layers): nothing is replaced
        return None
    src = stored(prev["sha1"])
    if not src:
        return None
    d = upload_dir() / OLD()
    d.mkdir(exist_ok=True)
    name = prev.get("name") or (slot + src.suffix)
    for p in d.glob(f"*_{name}"):
        if p.stat().st_size == src.stat().st_size and sha1(p) == prev["sha1"]:
            return p   # kept already
    dst = d / f"{now_stamp()}_{name}"
    shutil.copy2(src, dst)
    return dst


def figma_copy(path, sha, kind, max_mb):
    """The file Figma gets. An image within the upload limit goes as it is (Figma's picture hash is then the file's
    SHA-1); a larger one is re-encoded as JPEG for Figma only. Returns (file, expected Figma hash)."""
    if kind != "image" or path.stat().st_size <= max_mb * 1e6:
        return path, sha
    from PIL import Image
    STORE.mkdir(parents=True, exist_ok=True)
    dst = STORE / f"{sha}_figma.jpg"
    if not dst.exists():
        with Image.open(path) as im:
            im = im.convert("RGB")
            for q in (92, 88, 84, 80):
                im.save(dst, "JPEG", quality=q, optimize=True)
                if dst.stat().st_size <= max_mb * 1e6:
                    break
    return dst, sha1(dst)


def copy_out(slot, path, conv=None):
    """`copy_to` (optional): a folder that receives each applied file as <slot><ext>, and for a drawing also its checked
    conversion as <slot>.svg or <slot>.png. Returns the copied paths."""
    if not C.get("copy_to"):
        return []
    d = rel(C["copy_to"])
    d.mkdir(parents=True, exist_ok=True)
    out = [d / f"{slot}{path.suffix.lower()}"]
    shutil.copy2(path, out[0])
    if conv and conv.get("file"):
        f = pathlib.Path(conv["file"])
        out.append(d / f"{slot}{f.suffix.lower()}")
        shutil.copy2(f, out[-1])
    return out


SWAP = r"""// Relink: each target keeps its box and every paint setting (scale mode, crop transform, rotation, filters,
// opacity); only the picture changes. A drawing replaces the one inside its link/ frame (a vector, or a raster
// when the vector failed its check) at the same scale and offset. Scratch layers named _link_* that upload_assets made are removed.
const res={done:[],miss:[],removed:[]},same=(b,n)=>Math.abs(b.x-n.x)<.01&&Math.abs(b.y-n.y)<.01&&Math.abs(b.w-n.width)<.01&&Math.abs(b.h-n.height)<.01;
const scratch=[];for(const pg of figma.root.children){await pg.loadAsync();for(const n of pg.findAll(n=>n.name&&n.name.startsWith('_link_')))scratch.push(n);}
const byName=nm=>scratch.find(n=>n.name===nm||n.name===nm.replace(/\.[^.]+$/,''));
for(const J of JOBS){
  for(const t of J.targets){const n=await figma.getNodeByIdAsync(t.id);
    if(!n){res.miss.push([J.slot,t.id,'layer gone']);continue;}
    const before={x:n.x,y:n.y,w:n.width,h:n.height};
    if(t.mode==='fill'){
      if(!figma.getImageByHash(J.hash)){res.miss.push([J.slot,t.id,'picture not uploaded']);continue;}
      const old=n.fills;let hit=0;
      n.fills=old.map(p=>{if(p.type!=='IMAGE')return p;if(t.only&&!t.only.includes(p.imageHash))return p;hit++;return Object.assign({},p,{imageHash:J.hash});});
      const strip=p=>JSON.stringify(Object.assign({},p,{imageHash:null})),A=old.filter(p=>p.type==='IMAGE'),B=n.fills.filter(p=>p.type==='IMAGE');
      res.done.push({slot:J.slot,id:t.id,kind:'fill',hit,box:same(before,n),paint:A.length===B.length&&A.every((p,i)=>strip(p)===strip(B[i])),
        hashes:B.map(p=>p.imageHash),was:A.map(p=>p.imageHash)});}
    else{ // a drawing into its link/ frame: the vector, or the checked raster when the vector failed
      const src=byName(J.layer);if(!src){res.miss.push([J.slot,t.id,'drawing not uploaded']);continue;}
      const old=n.children.find(k=>k.name==='link/'+J.slot+' drawing'||k.name===J.slot+' drawing')||n.children[0]||null;
      const oldBox=old?[+old.x.toFixed(2),+old.y.toFixed(2),+old.width.toFixed(2),+old.height.toFixed(2)]:null;
      const v=src.clone();v.name='link/'+J.slot+' drawing';
      // the imported vector is at its page size in pt (1 pt = 1 px); the old one's scale (its width over its page
      // width) carries over, so a drawing on the same paper lands at the same size and offset (the frame crops it)
      if(old){v.rescale(t.pageW?(old.width/t.pageW)*(t.newW/v.width):(old.width/v.width));
        n.insertChild(n.children.indexOf(old),v);v.x=old.x;v.y=old.y;old.remove();}
      else{n.appendChild(v);v.rescale(n.width/v.width);v.x=0;v.y=0;}
      res.done.push({slot:J.slot,id:t.id,kind:'place',box:same(before,n),oldBox,child:[+v.x.toFixed(2),+v.y.toFixed(2),+v.width.toFixed(2),+v.height.toFixed(2)]});}}}
for(const s of scratch){res.removed.push(s.name);s.remove();}
return res;"""


def apply(names, accept_warnings=False, source_override=None, run=None):
    rows, figs, lock, S = gather()
    unknown = [n for n in names if n not in S]
    if unknown:
        sys.exit("not slots in the config: " + ", ".join(unknown))
    pick = [r for r in rows if r["slot"] and (r["slot"] in names if names else r["state"] in ("새 파일", "바뀜"))]
    if source_override:   # revert: the previous file from the store, not the upload folder's
        pick = [source_override]
    run = run or datetime.datetime.now().strftime("%y%m%d_%H%M%S")
    rd = RUNS() / run
    jobs, held = {}, []
    for r in pick:
        if r.get("file") is None or r["state"] in ("올리는 중", "파일 두 개", "자리 없음") and not source_override:
            held.append((r["slot"], r["warn"] or [r["state"]]))
            continue
        if r["warn"] and not accept_warnings:
            held.append((r["slot"], r["warn"]))
            continue
        name, s, e, p = r["slot"], r["s"], r["e"], r["file"]
        sha = r.get("sha1") or sha1(p)
        kind = kind_of(p, s.get("kind"))
        conv = None
        if kind == "drawing":
            import pdf_drawing
            box = max(((L["w"], L["h"]) for L, _ in r["targets"]), default=None, key=lambda b: b[0] * b[1])
            conv = pdf_drawing.convert(p, rd / "pdf" / name, box)
            if not conv["ok"] and not accept_warnings:
                held.append((name, ["PDF 변환 확인 실패: " + "; ".join(conv["warnings"]) + f" (비교 그림: {conv['check_png']})"]))
                continue
            if not conv["file"]:
                held.append((name, ["PDF 변환 실패: " + "; ".join(conv["warnings"])]))
                continue
        rd.mkdir(parents=True, exist_ok=True)
        keep(p, sha)
        old = to_old(name, e.get("applied"), sha) if not source_override else None
        copies = copy_out(name, p, conv)
        if kind == "image":
            fsrc, fhash = figma_copy(p, sha, kind, C["checks"]["figma_max_mb"])
            if fsrc != p:
                keep(fsrc, fhash)
        elif conv["kind"] == "png":
            fsrc, fhash = pathlib.Path(conv["file"]), sha1(conv["file"])
        else:   # Figma reads width="1191pt" as 1588 px: its copy carries the page size as plain numbers (1 pt = 1 px)
            import re
            t = pathlib.Path(conv["file"]).read_text(encoding="utf-8")
            t = re.sub(r'(<svg\b[^>]*?\s(?:width|height)="[\d.]+)pt"', r'\1"', t, count=1)
            t = re.sub(r'(<svg\b[^>]*?\s(?:width|height)="[\d.]+)pt"', r'\1"', t, count=1)
            fsrc = rd / "pdf" / name / f"{name}_figma.svg"
            fsrc.write_text(t, encoding="utf-8")
            fhash = None
        applied = {"sha1": sha, "name": p.name, "size": p.stat().st_size,
                   "saved": datetime.datetime.fromtimestamp(p.stat().st_mtime).isoformat(timespec="seconds"),
                   "px": r.get("px") or (pixel_size(p) if kind == "image" else None),
                   "page_pt": conv["page_pt"] if conv else None, "kind": kind if not conv else conv["kind"],
                   "figma_hash": fhash, "copies": [str(x) for x in copies],
                   "conv": str(conv["file"]) if conv else None,
                   "at": datetime.datetime.now().isoformat(timespec="seconds"), "old": old.name if old else None}
        if source_override:
            applied.update(via="revert", name=(e.get("history") or [{}])[-1].get("name", p.name))
        doc = s["doc"]
        tg = []
        for L, how in r["targets"]:
            is_frame = L["type"] in ("FRAME", "GROUP") and not L["fills"]
            if is_frame and kind == "image":
                held.append((name, [f"'{L['frameName']}'의 {L['id']}은 그림 칸이 아닌 프레임: 그림 칸(사각형)에 link/{name} 이름을"]))
                tg = None
                break
            if conv and conv["kind"] == "svg" and not is_frame:
                held.append((name, [f"'{L['frameName']}'의 칸 {L['id']}은 그림 칸이라 벡터 도면을 넣을 수 없음: "
                                    "Figma에서 link/<자리> 이름의 프레임으로 바꾸거나 그림으로 받기"]))
                tg = None
                break
            prevs = known_hashes(e) | {sha}
            only = [f["hash"] for f in L["fills"] if f["hash"] in prevs] if how == "같은 그림" else None
            tg.append({"id": L["id"], "name": L["name"], "frame": L["frame"], "frameName": L["frameName"], "page": L["page"], "how": how,
                       "only": only, "mode": "place" if is_frame else "fill", "w": L["w"], "h": L["h"],
                       "fills": [{"mode": f["mode"], "t": f["t"]} for f in L["fills"]],
                       "pageW": ((e.get("applied") or {}).get("page_pt") or [None])[0] if conv else None})
        if tg is None:
            continue
        tag = f"_link_{(fhash or sha1(fsrc))[:10]}"   # ASCII: Figma garbles a non-ASCII upload name in the layer name
        jobs.setdefault(doc, []).append({"slot": name, "kind": kind, "hash": fhash,
                                         "layer": tag, "file": str(fsrc), "upload_name": tag + fsrc.suffix.lower(),
                                         "mime": "image/svg+xml" if fsrc.suffix.lower() == ".svg" else
                                         ("image/png" if fsrc.suffix.lower() == ".png" else "image/jpeg"),
                                         "targets": tg, "applied": applied})
    for doc, J in jobs.items():
        frames = sorted({t["frame"] for j in J for t in j["targets"]})
        pages = sorted({n for j in J for t in j["targets"] for i, n in (figs.get(doc) or {}).get("pages", []) if i == t["page"]})
        (rd / f"{doc}.json").write_text(json.dumps({"doc": doc, "file": doc_cfg(doc)["figma"], "frames": frames,
                                                    "pages": pages, "jobs": J},
                                                   ensure_ascii=False, indent=1), encoding="utf-8")
        swap_js(rd, doc)
        nt = sum(len(j["targets"]) for j in J)
        print(f"{doc}: {len(J)} slots, {nt} Figma layers in {len(frames)} frames -> {rd / f'swap_{doc}.js'}")
        if nt:
            print(f"  next: screenshots before ({', '.join(frames) or 'none'}), upload_assets count={len(J)}, "
                  f"post {run} {doc} <urls>, run swap_{doc}.js (save as {doc}_swap.json), screenshots after, "
                  f"scan {doc} {' '.join(repr(x) for x in pages)} and run it (save figma_{doc}.json), verify {run} {doc}")
        else:   # nothing in Figma yet: record now
            record(doc, J)
            print(f"  no Figma layer yet: recorded as applied ({', '.join(j['slot'] for j in J)})")
    for name, why in held:
        print(f"held: {name}: " + "; ".join(why))
    return run


def swap_js(rd, doc):
    """run/swap_<doc>.js from run/<doc>.json: the jobs and the relink routine, pasted as it is into use_figma."""
    rd = pathlib.Path(rd)
    J = json.loads((rd / f"{doc}.json").read_text(encoding="utf-8"))["jobs"]
    js = [{"slot": j["slot"], "hash": j["hash"], "layer": j["layer"],
           "targets": [{"id": t["id"], "mode": t["mode"], "only": t["only"], "pageW": t["pageW"],
                        "newW": (j["applied"].get("page_pt") or [None])[0]}
                       for t in j["targets"]]} for j in J]
    (rd / f"swap_{doc}.js").write_text("const JOBS=" + json.dumps(js, ensure_ascii=False) + ";\n" + SWAP, encoding="utf-8")


def post(run, doc, *reply):
    """POST each job's file to the upload URLs upload_assets returned, in job order, as multipart (so the scratch layer
    takes the file's name); check that Figma's picture hash is the one expected."""
    if not reply:
        sys.exit("post <run> <doc> <url..|reply.json>")
    rd = RUNS() / run
    if reply[0].startswith("http"):   # the submit URLs themselves, in the order upload_assets gave them
        ups = [{"submitUrl": u} for u in reply]
    else:
        R = json.loads(pathlib.Path(reply[0]).read_text(encoding="utf-8"))
        ups = R.get("uploads", R) if isinstance(R, dict) else R
    J = json.loads((rd / f"{doc}.json").read_text(encoding="utf-8"))["jobs"]
    if len(ups) != len(J):
        sys.exit(f"{len(ups)} upload URLs for {len(J)} files: ask upload_assets for count={len(J)}")
    import urllib.request
    import uuid
    out = []
    for u, j in zip(ups, J):
        data = pathlib.Path(j["file"]).read_bytes()
        b = uuid.uuid4().hex
        body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{j['upload_name']}\"\r\n"
                f"Content-Type: {j['mime']}\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
        req = urllib.request.Request(u["submitUrl"], data=body, method="POST",
                                     headers={"Content-Type": f"multipart/form-data; boundary={b}"})
        with urllib.request.urlopen(req, timeout=300) as resp:
            a = json.loads(resp.read().decode())
        ok = a.get("success") and (j["hash"] is None or a.get("imageHash") == j["hash"])
        out.append({"slot": j["slot"], "ok": bool(ok), "reply": a})
        print(f"{'ok ' if ok else 'BAD'} {j['slot']}: {a.get('imageHash') or a.get('placedNodeId') or a}")
    (rd / f"{doc}_post.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    if not all(o["ok"] for o in out):
        sys.exit("an upload did not arrive as expected: do not run the swap; post again with fresh URLs")


def verify(run, doc, swap_file=None):
    """After the swap, Figma read back (a fresh scan of the run's pages, figma_<doc>.json, newer than the swap's reply)
    against the plan: every target holds the new picture, its box has the size it had, its scale mode and crop are the
    same; a drawing sits in its frame where the swap put it, at the old drawing's place and scale. The swap's own
    reply is checked too (nothing missing). Records the applied state when all pass."""
    rd = RUNS() / run
    plan = json.loads((rd / f"{doc}.json").read_text(encoding="utf-8"))
    sf = pathlib.Path(swap_file) if swap_file else rd / f"{doc}_swap.json"
    R = json.loads(sf.read_text(encoding="utf-8"))
    R = R.get("result", R)
    ff = STATE / f"figma_{doc}.json"
    if not ff.exists() or ff.stat().st_mtime < sf.stat().st_mtime:
        sys.exit(f"scan Figma again after the swap and save it as {ff} (pages: {plan.get('pages')})")
    fig = {L["id"]: L for L in figma_state(doc)["layers"]}
    bad = [f"{m[0]} {m[1]}: {m[2]}" for m in R.get("miss", [])]
    done = {(d["slot"], d["id"]): d for d in R.get("done", [])}
    for j in plan["jobs"]:
        for t in j["targets"]:
            k = f"{j['slot']} {t['id']}"
            d, L = done.get((j["slot"], t["id"])), fig.get(t["id"])
            if not d:
                bad.append(f"{k}: not swapped")
                continue
            if not L:
                bad.append(f"{k}: layer not found in Figma after the swap")
                continue
            if abs(L["w"] - t["w"]) > 0.01 or abs(L["h"] - t["h"]) > 0.01 or not d["box"]:
                bad.append(f"{k}: the box moved or resized")
            if t["mode"] == "fill":
                if not d["hit"] or not d["paint"]:
                    bad.append(f"{k}: the swap reported no picture replaced or a paint setting changed")
                for f0, f1 in zip(t["fills"], L["fills"]):
                    if f0["mode"] != f1["mode"] or f0["t"] != f1["t"]:
                        bad.append(f"{k}: scale mode or crop differs in Figma ({f0['mode']} -> {f1['mode']})")
                want = j["hash"]
                if t["only"] is None and any(f["hash"] != want for f in L["fills"]):
                    bad.append(f"{k}: Figma holds another picture than the new one")
                if t["only"] is not None and want not in [f["hash"] for f in L["fills"]]:
                    bad.append(f"{k}: the new picture is not in Figma")
            else:
                kid = next((x for x in L["kids"] if x[1] in ("link/" + j["slot"] + " drawing", j["slot"] + " drawing")), None)
                if not kid:
                    bad.append(f"{k}: no drawing inside the frame in Figma")
                elif any(abs(a - b) > 0.05 for a, b in zip(kid[3:7], d["child"])):
                    bad.append(f"{k}: the drawing in Figma is not where the swap put it")
                if d.get("oldBox"):   # the drawing keeps the place and scale a person gave it
                    o, n = d["oldBox"], d["child"]
                    if abs(o[0] - n[0]) > 0.05 or abs(o[1] - n[1]) > 0.05:
                        bad.append(f"{k}: the drawing moved inside its frame")
                    pw, nw = t.get("pageW"), (j["applied"].get("page_pt") or [None])[0]
                    if pw and nw and abs(o[2] / pw - n[2] / nw) > 1e-3:
                        bad.append(f"{k}: the drawing's scale changed")
    review(run, doc, plan, bad)
    if bad:
        print("NOT verified:\n  " + "\n  ".join(bad))
        sys.exit(1)
    record(doc, plan["jobs"])
    print(f"verified: {len(plan['jobs'])} slots, {len(done)} layers; review: {rd / f'review_{doc}.html'}")


def record(doc, jobs):
    lock = load_lock()
    for j in jobs:
        e = lock["slots"].setdefault(j["slot"], {})
        if j["applied"].get("via") == "revert":   # going back: the version returned to leaves the history
            if e.get("history") and e["history"][-1]["sha1"] == j["applied"]["sha1"]:
                e["history"].pop()
        elif e.get("applied") and e["applied"]["sha1"] != j["applied"]["sha1"]:
            e.setdefault("history", []).append(e["applied"])
            e["history"] = e["history"][-10:]
        e["applied"] = j["applied"]
        e["targets"] = {**e.get("targets", {}), doc: [{"id": t["id"], "frameName": t["frameName"]} for t in j["targets"]]}
    save_lock(lock)


def review(run, doc, plan, bad):
    """Before and after pictures of every touched frame side by side (run/before_<id>.png, run/after_<id>.png, the
    get_screenshot downloads), with the slots and what the check found."""
    import html
    rd = RUNS() / run
    rows = []
    for fid in plan["frames"]:
        k = fid.replace(":", "-")
        names = sorted({t["frameName"] for j in plan["jobs"] for t in j["targets"] if t["frame"] == fid})
        rows.append(f"<h2>{html.escape(', '.join(names))}</h2><div class=p><figure><img src='before_{k}.png'>"
                    f"<figcaption>전</figcaption></figure><figure><img src='after_{k}.png'><figcaption>후</figcaption></figure></div>")
    jobs = "".join(f"<li>{html.escape(j['slot'])}: {html.escape(j['applied']['name'])} → {len(j['targets'])}칸</li>" for j in plan["jobs"])
    res = ("<p class=ok>확인: 모든 칸에 새 그림, 칸 크기·위치·자르기 그대로</p>" if not bad else
           "<p class=bad>확인 실패</p><ul>" + "".join(f"<li>{html.escape(b)}</li>" for b in bad) + "</ul>")
    (rd / f"review_{doc}.html").write_text(
        "<!doctype html><meta charset=utf-8><title>링크 반영 전후</title><style>body{font:15px/1.5 'Noto Sans KR',sans-serif;"
        "margin:30px}div.p{display:flex;gap:16px}figure{margin:0;flex:1}img{width:100%;border:1px solid #ccc}"
        ".ok{color:#0a6b2d}.bad{color:#b00}</style>"
        f"<h1>링크 반영 전후 · {html.escape(doc)} · {run}</h1>{res}<ul>{jobs}</ul>{''.join(rows)}", encoding="utf-8")


def revert(slot):
    """Put the previous applied file back: a new run from the store. The upload folder's newer file is held, so status
    does not offer it again until someone uploads another version."""
    slot = nfc(slot)
    lock = load_lock()
    e = lock["slots"].get(slot) or {}
    if not e.get("history"):
        sys.exit(f"{slot}: no earlier version to go back to")
    prev, cur = e["history"][-1], e["applied"]
    src = stored(prev["sha1"])
    if not src:
        sys.exit(f"{slot}: the earlier file is not in {STORE}")
    e.setdefault("held", [])
    if cur["sha1"] not in e["held"]:
        e["held"].append(cur["sha1"])
    save_lock(lock)
    rows, figs, lock2, S = gather()
    r = next(x for x in rows if x["slot"] == slot)
    r = {**r, "file": src, "sha1": prev["sha1"], "warn": [], "px": prev.get("px"), "state": "되돌림"}
    # the targets are the layers now holding the current picture
    r["targets"] = targets_for(slot, S[slot]["doc"], lock2["slots"][slot], figs.get(S[slot]["doc"]), cur["sha1"])
    run = apply([slot], accept_warnings=True, source_override=r)
    print(f"revert {slot}: {cur['name']} ({cur['sha1'][:8]}) -> {prev['name']} ({prev['sha1'][:8]}), run {run}")


# --- the guide for uploaders --------------------------------------------------------------------------------------
GUIDE_DEFAULTS = {
    "title": "링크 자료 올리는 방법",
    "lead": ["이 폴더에 올린 최종본은 Figma 문서의 정해진 자리에 그대로 들어갑니다.",
             "칸의 크기와 자르기는 그대로 두고 그림만 바뀝니다. 인디자인의 링크와 같습니다."],
    "rules": ["아래 자리 목록의 파일 이름 그대로 올립니다. 날짜나 버전을 붙이지 않습니다.",
              "고친 파일은 같은 이름으로 덮어씁니다. 이전 파일은 `{old}` 폴더에 날짜를 붙여 자동으로 보관됩니다.",
              "최종본만 올립니다. 작업 중인 파일은 올리지 않습니다.",
              "목록에 없는 그림이 필요하면 담당자에게 자리 이름을 먼저 받습니다. 이름이 다르면 반영되지 않습니다.",
              "그림의 가로세로 비율은 처음 올린 파일과 같게 유지합니다. 비율이 바뀌면 반영 전에 확인을 거칩니다."],
    "drawing": ["한 파일에 도면 한 장(한 쪽)만 넣습니다.",
                "벡터로 출력합니다. 이미지로 출력하지 않습니다. 용지는 실제 출력 크기로, 축척을 지정해 출력합니다.",
                "선 굵기는 출력 스타일(CTB)을 적용한 상태로 출력합니다. 가는 선도 0이 아닌 굵기로 둡니다.",
                "글자는 글꼴을 PDF에 포함하거나 윤곽선으로 바꿔 출력합니다."],
    "image": ["한 쪽 전체에 들어가는 그림은 긴 변 5000 px 이상, 반쪽은 3000 px 이상입니다.",
              "색 공간은 sRGB입니다. 파일 하나는 10 MB 이하가 좋습니다. 넘으면 Figma에는 줄여서 들어갑니다."],
    "old_folder": "덮어쓰기 전 파일이 날짜와 함께 자동으로 보관되는 곳. 직접 올리지 않습니다",
    "stamp": "이 안내문은 자리 목록이 바뀔 때마다 다시 만들어집니다.",
}


def readme_parts():
    """The guide's content, once: rules, folders, export settings, slot list. Every guide file is made from it, so
    they never differ. Text comes from the config's `guide:` where given, else the defaults above."""
    S = slots()
    g = {**GUIDE_DEFAULTS, **(C.get("guide") or {})}
    ext = lambda s: s.get("ext") or (".pdf" if s.get("kind") == "drawing" else ".jpg")
    fmt = lambda f: f.get("format") or ", ".join(e.lstrip(".").upper() for e in f.get("ext", []))
    rules = [r.replace("{old}", OLD()) for r in g["rules"]]
    folders = [(name, f.get("what", ""), fmt(f)) for name, f in C["folders"].items()]
    folders += [(name, what, "") for name, what in (g.get("other_folders") or {}).items()]
    folders += [(OLD(), g["old_folder"], "")]
    lists = [(folder, [(k + ext(s), s.get("what", "")) for k, s in S.items() if s["folder"] == folder])
             for folder in C["folders"]]
    kinds = {f.get("kind", "any") for f in C["folders"].values()}
    drawing = g["drawing"] if kinds & {"drawing", "any"} else []
    image = g["image"] if kinds & {"image", "any"} else []
    return g, rules, folders, drawing, image, lists, len(S)


def readme():
    g, rules, folders, drawing, image, lists, n = readme_parts()
    title, lead = g["title"], g["lead"]
    stamp = f"{g['stamp']} ({datetime.date.today():%Y-%m-%d})"
    md = [f"# {title}", "", *lead, "", "## 올리는 방법", ""] + [f"{i}. {r}" for i, r in enumerate(rules, 1)]
    md += ["", "## 폴더", "", "| 폴더 | 넣는 것 | 형식 |", "|---|---|---|"]
    md += [f"| `{f}` | {w} | {k} |" for f, w, k in folders]
    if drawing:
        md += ["", "## 도면 (PDF)", ""] + [f"- {x}" for x in drawing]
    if image:
        md += ["", "## 이미지 (JPG 또는 PNG)", ""] + [f"- {x}" for x in image]
    md += ["", "## 자리 목록"]
    for folder, rows in lists:
        md += ["", f"### {folder}", ""]
        md += ["| 파일 이름 | 들어가는 그림 |", "|---|---|"] + [f"| `{a}` | {b} |" for a, b in rows] if rows else ["(아직 없음)"]
    md += ["", stamp]
    plain = lambda s: s.replace("`", "")
    tx = [f"{title} (README)", "", *lead, ""] + [f"{i}. {plain(r)}" for i, r in enumerate(rules, 1)] + ["", "[폴더]"]
    tx += [f"- {f}: {plain(w)}{f' ({k})' if k else ''}" for f, w, k in folders]
    if drawing:
        tx += ["", "[도면] PDF"] + [f"- {x}" for x in drawing]
    if image:
        tx += ["", "[이미지] JPG 또는 PNG"] + [f"- {x}" for x in image]
    tx += ["", "[자리 목록]"]
    for folder, rows in lists:
        tx.append(f"{folder}/")
        tx += [f"  {a}    {b}" for a, b in rows] if rows else ["  (아직 없음)"]
    tx += ["", stamp]
    base = upload_dir()
    written = []
    for name in GUIDES():
        p = base / name
        if p.suffix.lower() == ".md":
            p.write_text("\n".join(md) + "\n", encoding="utf-8")
        else:   # plain text with CRLF and a BOM, so Notepad reads Korean
            p.write_text("\r\n".join(tx) + "\r\n", encoding="utf-8-sig")
        written.append(p.name)
    for legacy in C["names"]["legacy_guides"]:   # an earlier guide under another name goes to the old folder
        old = base / legacy
        if old.exists():
            (base / OLD()).mkdir(exist_ok=True)
            dst = base / OLD() / f"{now_stamp()}_{legacy}"
            shutil.move(str(old), dst)
            print(f"moved {old.name} -> {OLD()}/{dst.name}")
    print(f"{base}: {', '.join(written)}: {n} slots")


# --- trial --------------------------------------------------------------------------------------------------------
TRIAL_PAGE = r"""// A scratch page for a link-to-figma trial: a cropped picture box and a drawing frame. Remove it after (trial_clean.js).
let pg=figma.root.children.find(p=>p.name==='link trial');if(!pg){pg=figma.createPage();pg.name='link trial';}
await figma.setCurrentPageAsync(pg);for(const c of [...pg.children])c.remove();
const f1=figma.createFrame();f1.name='trial 1 picture';f1.resize(1191,842);
const a=figma.createRectangle();a.name='link/'+PICTURE;a.resize(500,500);a.x=60;a.y=60;a.fills=[{type:'SOLID',color:{r:.85,g:.85,b:.83}}];f1.appendChild(a);
const f2=figma.createFrame();f2.name='trial 2 drawing';f2.resize(1191,842);f2.x=1291;
const d=figma.createFrame();d.name='link/'+DRAWING;d.resize(900,640);d.x=145;d.y=100;d.clipsContent=true;d.fills=[];f2.appendChild(d);
return {page:pg.id,frames:[f1.id,f2.id],picture:a.id,drawing:d.id};"""

TRIAL_CLEAN = r"""const pg=figma.root.children.find(p=>p.name==='link trial');if(!pg)return {deleted:null};
if(figma.currentPage===pg)await figma.setCurrentPageAsync(figma.root.children.find(p=>p!==pg));
const id=pg.id;pg.remove();return {deleted:id};"""


def trial():
    """A fresh trial with a trial config (its own state_dir, upload_dir and slots): forget the last trial's record and
    Figma reads, and write trial_page.js / trial_clean.js that make and remove the scratch page 'link trial'. The
    page's picture box and drawing frame take the config's first image slot and first drawing slot."""
    S = slots()
    pic = next((k for k, s in S.items() if s.get("kind") == "image"), "trial_picture")
    drw = next((k for k, s in S.items() if s.get("kind") == "drawing"), "trial_drawing")
    STATE.mkdir(parents=True, exist_ok=True)
    LOCK.unlink(missing_ok=True)
    for f in STATE.glob("figma_*.json"):
        f.unlink()
    head = f"const PICTURE={json.dumps(pic, ensure_ascii=False)},DRAWING={json.dumps(drw, ensure_ascii=False)};\n"
    (STATE / "trial_page.js").write_text(head + TRIAL_PAGE, encoding="utf-8")
    (STATE / "trial_clean.js").write_text(TRIAL_CLEAN, encoding="utf-8")
    print(f"{STATE / 'trial_page.js'}: run with use_figma to make the scratch page; {STATE / 'trial_clean.js'} removes it after")


# --- command line -------------------------------------------------------------------------------------------------
def main(argv=None):
    a = list(sys.argv[1:] if argv is None else argv)
    cfg = os.environ.get("LINK_TO_FIGMA_CONFIG")
    if "--config" in a:
        i = a.index("--config")
        if i + 1 >= len(a):
            sys.exit("--config needs a file")
        cfg = a[i + 1]
        del a[i:i + 2]
    if not a or a[0] in ("-h", "--help", "help"):
        print(__doc__)
        return
    if not cfg:
        sys.exit("no config: pass --config <file> or set LINK_TO_FIGMA_CONFIG")
    load(cfg)
    cmd, rest = a[0], a[1:]
    need = {"scan": 1, "link": 3, "post": 3, "verify": 2, "revert": 1, "js": 2}
    if len(rest) < need.get(cmd, 0):
        sys.exit(f"{cmd}: too few arguments (see --help)")
    if cmd == "readme":
        readme()
    elif cmd == "scan":
        scan(rest[0], rest[1:])
    elif cmd == "status":
        status()
    elif cmd == "link":
        link(*rest[:3])
    elif cmd == "apply":
        force = "--accept" in rest
        apply([nfc(x) for x in rest if x != "--accept"], accept_warnings=force)
    elif cmd == "post":
        post(*rest)
    elif cmd == "verify":
        verify(*rest[:3])
    elif cmd == "trial":
        trial()
    elif cmd == "js":
        swap_js(RUNS() / rest[0], rest[1])
    elif cmd == "revert":
        revert(rest[0])
    else:
        sys.exit(f"unknown command {cmd} (see --help)")


sys.path.insert(0, str(HERE))

if __name__ == "__main__":
    main()
