"""Tests for the document converter (fth_convert.py) and figma-map.json: the Tailwind subset, the JSX reader, the
example deck converted to the elements of the naming scheme, the same bytes on a second run, no click area without a
visible layer, the output shapes (deck, one file per page, single file), a frame read from a temporary copy.

Run (from anywhere):
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with pytest python -X utf8 -B -m pytest \
      -p no:cacheprovider "<skill dir>/scripts/tests/test_convert.py"
Every result is written to a temporary folder, never into the skill folder.
"""
import hashlib
import json
import pathlib
import re
import sys
import tempfile

sys.dont_write_bytecode = True
TESTS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
import fth_common as C  # noqa: E402
import fth_convert as V  # noqa: E402
import fth_example as X  # noqa: E402
import fth_preflight as PF  # noqa: E402

DECK = ("cover", "plan", "contact")


def built(td, **over):
    """The example copied into `td` and its deck converted. Returns (project folder, config, convert's result)."""
    dst = X.setup(pathlib.Path(td) / "p")
    cfg = C.load_config(dst / "config.yaml", **over)
    for page in DECK:
        V.take(cfg, cfg["work"], page, dst / "export" / f"{page}.jsx", assets_dir=dst / "assets")
    return dst, cfg, V.convert(cfg, dst / "read_pavilion.json", cfg["work"], cfg["out"])


def digest(folder):
    h = hashlib.sha256()
    for f in sorted(p for p in pathlib.Path(folder).rglob("*") if p.is_file()):
        h.update(f.relative_to(folder).as_posix().encode())
        h.update(f.read_bytes())
    return h.hexdigest()


# --- Tailwind -------------------------------------------------------------------------------------------------------
def test_tailwind_classes_become_css():
    warn = set()
    css = V.tw("absolute left-[120px] top-[340.5px] w-[880px] h-full -translate-x-1/2 inset-[12.5%_0_0_25%] bg-[#1f2a2e] "
               "text-[96px] text-[#ffffff] font-['Noto_Sans_KR:Bold',sans-serif] leading-[1.25] tracking-[-0.5px] rounded-[8px] "
               "border-[#ccc] border-[0.5px] border-solid opacity-50 overflow-clip rotate-[90deg] p-[10px] gap-[16px] flex flex-col "
               "items-center justify-between object-cover whitespace-pre-wrap size-full", warn)
    assert not warn, warn
    want = {"position": "absolute", "left": "120px", "top": "340.5px", "height": "100%", "translate": "-50% 0",
            "inset": "12.5% 0 0 25%", "background-color": "#1f2a2e", "font-size": "96px", "color": "#ffffff",
            "font-family": "'Noto Sans KR',sans-serif", "font-weight": "700", "line-height": "1.25", "letter-spacing": "-0.5px",
            "border-radius": "8px", "border-color": "#ccc", "border-width": "0.5px", "border-style": "solid", "opacity": "0.5",
            "overflow": "clip", "rotate": "90deg", "padding-top": "10px", "gap": "16px", "display": "flex",
            "flex-direction": "column", "align-items": "center", "justify-content": "space-between", "object-fit": "cover",
            "white-space": "pre-wrap", "width": "100%"}
    for k, v in want.items():
        assert css.get(k) == v, (k, css.get(k), v)


def test_tailwind_variables_calc_and_unknown_classes():
    warn = set()
    css = V.tw("text-[color:var(--color\\/text\\/primary,#111111)] text-[length:var(--size\\/body,16px)] "
               "font-[family-name:var(--font\\/body,'Inter:Medium',sans-serif)] left-[calc(50%+12px)] w-[calc(100%-40px)] "
               "bg-gradient-to-r from-[#000] to-[#fff] font-['Montserrat:SemiBold_Italic'] frobnicate-3", warn)
    assert css["color"] == "#111111" and css["font-size"] == "16px"          # the document path keeps Figma's own values
    assert css["left"] == "calc(50% + 12px)" and css["width"] == "calc(100% - 40px)"
    assert css["background-image"] == "linear-gradient(to right, #000, #fff)"
    assert css["font-family"] == "'Montserrat'" and css["font-weight"] == "600" and css["font-style"] == "italic"
    assert warn == {"frobnicate-3"}                                          # reported, never dropped silently
    assert V.devar("var(--a, var(--b, 4px))") == "4px" and V.devar("var(--no-fallback)") == "var(--no-fallback)"
    assert V.react_style('maskImage: `url(\'${imgMask}\')`, width: "50%"', {"imgMask": "media/m.svg"}, set()) == \
        {"mask-image": "url('media/m.svg')", "width": "50%"}


# --- JSX ------------------------------------------------------------------------------------------------------------
JSX = '''const imgA = "http://localhost:3845/assets/a.png";
function Mark({ className }: { className?: string }) {
  return (
    <div className={className || "size-[10px]"} data-name="mark">
      <img alt="" className="size-full" src={imgA} />
    </div>
  );
}

export default function Page() {
  return (
    <div className="relative size-full" data-name="page:x" data-node-id="1:1">
      {/* a comment with a { brace } and an 'apostrophe */}
      <p className="absolute" data-node-id="1:2">
        <span>P2</span>
        <span>{` garden & <yard>`}</span>
      </p>
      <p data-node-id="1:3">one <b>two</b> three
        four</p>
      <Mark className="absolute left-[4px]" />
      <div aria-hidden className="absolute" style={{ maskImage: `url('${imgA}')` }} data-node-id="1:4" />
    </div>
  );
}
'''


def test_jsx_is_read_as_jsx_reads_it():
    warn = set()
    root = V.parse_export(JSX, warn)
    assert not warn, warn
    p, q, mark, masked = root.elements()
    assert [k.kids for k in p.elements()] == [["P2"], [" garden &amp; &lt;yard&gt;"]]    # no space added between the spans
    assert V.render(q) == "<p data-node-id=\"1:3\">one <b>two</b> three four</p>"       # a line break in text is one space
    assert mark.attrs["className"] == "absolute left-[4px]" and mark.elements()[0].tag == "img"   # the helper, with the use's class
    assert masked.attrs["aria-hidden"] is True and masked.attrs["style"][0] == "expr"
    assert V.asset_consts(JSX) == {"imgA": "http://localhost:3845/assets/a.png"}
    pre = 'const assetPathPrefix = "https://example.com/assets";\nconst imgB = `${assetPathPrefix}/b.svg`;\nconst imgC = "https://example.com/x/abc-123";\n'
    assert V.asset_consts(pre) == {"imgB": "https://example.com/assets/b.svg", "imgC": "https://example.com/x/abc-123"}
    assert V.sniff(b"\x89PNG\r\n\x1a\n....") == ".png" and V.sniff(b"<svg xmlns=") == ".svg" and V.sniff(b"\xff\xd8\xff\xe0") == ".jpg"
    with tempfile.TemporaryDirectory() as td:
        f = pathlib.Path(td) / "saved.json"
        f.write_text(json.dumps([{"type": "text", "text": JSX}, {"type": "text", "text": "Use the code above as a reference."}]), encoding="utf-8")
        assert V.code_of(f) == JSX


# --- the example deck -----------------------------------------------------------------------------------------------
def test_the_example_deck_becomes_the_elements_of_the_naming_scheme():
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, r = built(td)
        assert r["built"] == list(DECK) and not r["refused"], r
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert page.count('<main class="fth-page"') == 3 and page.count(" hidden>") == 2          # one page shows
        assert '<h1 id="cover--title" data-name="title" data-node-id="1:4"' in page
        assert '<a id="cover--to-plan" data-name="to-plan" data-node-id="1:7" href="#plan"' in page   # the prototype connection
        assert 'href="https://example.com/pavilion" rel="noopener"' in page
        assert '<img src="media/hero.png" alt="언덕 아래에서 올려다본 전시관 모형 사진" width="1440" height="1600"' in page
        assert '<img src="media/mark.png" alt="" role="presentation"' in page                    # the annotation said decorative
        assert '<img src="media/site-plan.svg" alt="대지 배치도. 북쪽 진입로에서 가운데 전시관으로 이어지는 길" width="1000" height="720"' in page
        assert '<ul id="plan--facts"' in page and page.count("<li id=") == 3
        assert '<button id="contact--print" data-name="print" data-node-id="3:7" type="button" data-action="print"' in page
        assert "<svg aria-hidden=\"true\"" in page and "className" not in page and "data-name=\"link:" not in page
        assert "cursor" not in page and "target=" not in page and "data-annotations" not in page   # the export's own guesses
        assert "position:absolute" in page and "left:120px" in page and 'style="width:1920px;height:1080px"' in page
        for f in ("styles/stage.css", "scripts/stage.js", "media/hero.png", "media/site-plan.svg", "figma-map.json"):
            assert (cfg["out"] / f).exists(), f
        assert (cfg["work"] / "originals" / "hero.png").exists()                                  # for media-to-web
        # every link is a role layer that shows, at its own box: no click area is ever generated apart from a layer
        read = PF.load_read(dst / "read_pavilion.json")
        frames = {F["id"]: PF.Frame(F, ":") for F in read["frames"]}
        links = re.findall(r'<a id="[^"]+" data-name="([^"]+)" data-node-id="([^"]+)" href="[^"]*"', page)
        assert len(links) == 5 and page.count("<a ") == 5
        for name, node in links:
            fr = next(f for f in frames.values() if node in f.by)
            assert fr.role(fr.by[node])[:2] == ("link", name) and fr.paints(fr.by[node])
        # the map
        m = C.read_map(cfg["out"] / "figma-map.json")
        assert [p["name"] for p in m["pages"]] == list(DECK) and m["widths"] == {"phone": 390, "pad": 820, "pc": 1440}
        cover = m["pages"][0]
        assert cover["html"] == "index.html" and cover["anchor"] == "cover" and cover["frames"] == {"pc": "1:2", "pad": None, "phone": None}
        by = {e["id"]: e for e in cover["elements"]}
        assert by["cover--to-plan"] == {"id": "cover--to-plan", "role": "link", "name": "to-plan", "node": "1:7", "href": "#plan",
                                         "alt": None, "box": {"pc": [120, 700, 320, 88], "pad": None, "phone": None}}
        assert by["cover--hero"]["alt"].startswith("언덕") and by["cover--hero"]["role"] == "img"
        assert {e["id"] for p in m["pages"] for e in p["elements"]} <= set(re.findall(r' id="([^"]+)"', page))
        assert next(e for e in m["pages"][2]["elements"] if e["name"] == "mark")["alt"] == ""


def test_the_same_input_gives_the_same_bytes():
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        _, cfg_a, _ = built(a)
        _, cfg_b, _ = built(b)
        assert digest(cfg_a["out"]) == digest(cfg_b["out"])
        before = digest(cfg_a["out"])
        V.convert(cfg_a, pathlib.Path(a) / "p" / "read_pavilion.json", cfg_a["work"], cfg_a["out"])
        assert digest(cfg_a["out"]) == before


def test_one_file_per_page_and_a_single_file():
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, r = built(td, document={"output": "pages"})
        assert [f.name for f in r["files"]] == ["cover.html", "plan.html", "contact.html"]
        cover = (cfg["out"] / "cover.html").read_text(encoding="utf-8")
        assert '<a id="to-plan" data-name="to-plan" data-node-id="1:7" href="plan.html"' in cover and "&quot;next&quot;: &quot;plan.html&quot;" in cover
        m = C.read_map(cfg["out"] / "figma-map.json")
        assert [p["html"] for p in m["pages"]] == ["cover.html", "plan.html", "contact.html"] and "anchor" not in m["pages"][0]
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, r = built(td, document={"single_file": True})
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert 'src="data:image/webp;base64,' in page and 'data-file="hero.webp"' in page
        assert "<script>" in page and "<style>" in page and 'src="media/' not in page and 'href="styles/' not in page
        assert not (cfg["out"] / "media" / "hero.png").exists() and not (cfg["out"] / "scripts").exists()


def test_a_web_version_made_by_media_to_web_is_used():
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, _ = built(td)
        media = cfg["out"] / "media"
        (media / "hero.full.webp").write_bytes(b"RIFF....WEBP")
        (media / "manifest.json").write_text(json.dumps({"hero.png": {"made": {
            "full": {"file": "hero.full.webp", "width": 1440, "height": 1600, "bytes": 12}}}}), encoding="utf-8")
        r = V.convert(cfg, dst / "read_pavilion.json", cfg["work"], cfg["out"])
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert '<img src="media/hero.full.webp" alt="언덕' in page and not (media / "hero.png").exists()
        assert any("media-to-web" in t for t in r["notes"].get("(pictures)", []))            # mark.png is still an original


# --- the planted faults ---------------------------------------------------------------------------------------------
def test_a_frame_with_errors_is_refused_and_an_invisible_layer_never_becomes_a_link():
    with tempfile.TemporaryDirectory() as td:
        dst = X.setup(pathlib.Path(td) / "p")
        f = dst / "faulty"
        cfg = C.load_config(f / "config.yaml")
        strict = C.load_config(f / "config.yaml", exceptions=[])
        V.take(cfg, cfg["work"], "trap", f / "export" / "trap.jsx", assets_dir=f / "assets")
        r = V.convert(strict, f / "read_faulty.json", cfg["work"], cfg["out"])
        assert not r["built"] and "trap" in r["refused"] and not (cfg["out"] / "index.html").exists()
        assert any("F2" in t for t in r["refused"]["trap"]) and any("F5" in t for t in r["refused"]["trap"])
        r = V.convert(cfg, f / "read_faulty.json", cfg["work"], cfg["out"])                  # the faults accepted in the config
        assert r["built"] == ["trap"]
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert page.count("<a ") == 1 and 'id="trap--everything"' in page and 'href="https://example.com/everything"' in page
        ghost = re.search(r'<div id="trap--ghost"[^>]*>', page).group(0)
        assert "href" not in ghost and "pointer-events:none" in ghost and "example.com/ghost" not in page
        assert any("invisible" in t for t in r["notes"]["trap"])
        assert re.search(r'<img src="media/unnamed-9-5\.png" width="1280" height="960"', page)   # no alt: P3 lists it
        m = C.read_map(cfg["out"] / "figma-map.json")
        assert {e["name"]: e["href"] for e in m["pages"][0]["elements"]} == {
            "everything": "https://example.com/everything", "trap-title": None, "ghost": None}


# --- a frame read from a temporary copy (a heavy drawing) -----------------------------------------------------------
COPY_JSX = '''const imgV = "http://localhost:3845/assets/v.svg";
export default function Copy() {
  return (
    <div className="bg-white relative size-full" data-name="__fth_read_copy__ page:big" data-node-id="50:1">
      <p className="absolute left-[10px] top-[10px]" data-node-id="50:2">Plan</p>
      <div className="absolute h-[600px] left-[100px] top-[200px] w-[800px]" data-name="__heavy__ #7:9" data-node-id="50:3" />
      <div className="absolute h-[40px] left-[10px] top-[900px] w-[200px] bg-[#eee]" data-name="link:next #7:5" data-node-id="50:4">
        <img alt="" className="size-full" src={imgV} />
      </div>
    </div>
  );
}
'''


def test_a_frame_read_from_a_temporary_copy_keeps_the_original_ids():
    go = [{"on": "ON_CLICK", "do": [{"type": "URL", "url": "https://example.com/next"}]}]
    F = {"id": "7:1", "name": "page:big", "type": "FRAME", "box": [0, 0, 1920, 1080], "fills": [{"t": "SOLID", "a": 1}], "kids": 3,
         "lm": "NONE", "w": 1920, "h": 1080, "hidden": 0, "layers": [
             {"id": "7:2", "name": "h1:plan", "type": "TEXT", "p": "7:1", "box": [10, 10, 200, 40], "fills": [{"t": "SOLID", "a": 1}],
              "text": {"s": "Plan", "n": 4, "fonts": ["Noto Sans KR"], "min": 20, "max": 20, "vars": []}},
             {"id": "7:9", "name": "drawing:cad-plan", "type": "GROUP", "p": "7:1", "box": [100, 200, 800, 600], "kids": 5000,
              "sub": {"n": 2001, "vec": 2000, "img": 0, "txt": 0, "over": True}, "notes": ["1층 평면도"]},
             {"id": "7:5", "name": "link:next", "type": "FRAME", "p": "7:1", "box": [10, 900, 200, 40], "fills": [{"t": "SOLID", "a": 1}],
              "kids": 0, "react": go}]}
    read = {"version": 1, "page": "Big", "separator": ":", "tops": [{"id": "7:1", "name": "page:big", "w": 1920, "h": 1080}], "frames": [F], "sizes": {}}
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        (td / "read.json").write_text(json.dumps(read), encoding="utf-8")
        (td / "export.jsx").write_text(COPY_JSX, encoding="utf-8")
        (td / "copy.json").write_text(json.dumps({"copy": "50:1", "frame": "7:1", "heavy": [{"id": "7:9"}], "map": {"50:1": "7:1", "50:2": "7:2"}}), encoding="utf-8")
        (td / "assets").mkdir()
        (td / "assets" / "v.svg").write_text('<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10"/></svg>', encoding="utf-8")
        (td / "plan.json").write_text(json.dumps({"exported": "7:9", "svg": '<svg width="800" height="600" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h800v600"/></svg>'}), encoding="utf-8")
        cfg = C.load_config(None, pages=[{"name": "big", "frame": "page:big", "kind": "document"}], out=str(td / "site"), work=str(td / "work"))
        V.take(cfg, cfg["work"], "big", td / "export.jsx", assets_dir=td / "assets", copy_file=td / "copy.json")
        V.heavy(cfg, cfg["work"], "big", "7:9", td / "plan.json")
        r = V.convert(cfg, td / "read.json", cfg["work"], cfg["out"])
        assert r["built"] == ["big"], r
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert '<h1 id="big--plan" data-name="plan" data-node-id="7:2"' in page              # a text layer, by the copy's id map
        assert '<a id="big--next" data-name="next" data-node-id="7:5" href="https://example.com/next"' in page   # by the name's #id
        assert 'id="big--cad-plan" data-name="cad-plan" data-node-id="7:9"' in page and "50:" not in page and "__" not in page
        assert '<img src="media/cad-plan.svg" alt="1층 평면도" width="800" height="600"' in page  # the whole export in the layer's box


PIECES_JSX = '''const imgA = "http://localhost:3845/assets/a.svg";
const imgB = "http://localhost:3845/assets/b.svg";
export default function Page() {
  return (
    <div className="bg-white relative size-full" data-node-id="8:1" data-name="page:pieces">
      <p className="absolute left-[10px] top-[10px]" data-node-id="8:2">Plan</p>
      <div className="absolute h-[400px] left-[100px] top-[100px] w-[600px]" data-node-id="8:3" data-annotations="a plan" data-name="drawing:plan">
        <div className="absolute inset-0" data-node-id="8:4" data-name="walls">
          <img alt="" className="block max-w-none size-full" src={imgA} />
        </div>
        <div className="absolute h-[40px] left-[20px] top-[20px] w-[40px]" data-node-id="8:5" data-name="door">
          <img alt="" className="block max-w-none size-full" src={imgB} />
        </div>
      </div>
      <a className="absolute cursor-pointer h-[50px] left-[10px] top-[600px] w-[200px] bg-[#eee]" href="https://example.com/x" data-node-id="8:6" target="_blank" data-name="Card" />
    </div>
  );
}
'''


def test_a_drawing_of_several_pieces_and_a_connection_without_a_role():
    go = [{"on": "ON_CLICK", "do": [{"type": "URL", "url": "https://example.com/x"}]}]
    paint = [{"t": "SOLID", "a": 1}]
    F = {"id": "8:1", "name": "page:pieces", "type": "FRAME", "box": [0, 0, 1920, 1080], "fills": paint, "kids": 3, "lm": "NONE",
         "w": 1920, "h": 1080, "hidden": 0, "layers": [
             {"id": "8:2", "name": "h1:plan-title", "type": "TEXT", "p": "8:1", "box": [10, 10, 200, 40], "fills": paint,
              "text": {"s": "Plan", "n": 4, "fonts": ["Noto Sans KR"], "min": 20, "max": 20, "vars": []}},
             {"id": "8:3", "name": "drawing:plan", "type": "GROUP", "p": "8:1", "box": [100, 100, 600, 400], "kids": 2,
              "sub": {"n": 3, "vec": 2, "img": 0, "txt": 0, "over": False}, "notes": ["a plan"]},
             {"id": "8:6", "name": "Card", "type": "RECTANGLE", "p": "8:1", "box": [10, 600, 200, 50], "fills": paint, "react": go}]}
    read = {"version": 1, "page": "P", "separator": ":", "tops": [{"id": "8:1", "name": "page:pieces", "w": 1920, "h": 1080}], "frames": [F], "sizes": {}}
    with tempfile.TemporaryDirectory() as td:
        td = pathlib.Path(td)
        (td / "read.json").write_text(json.dumps(read), encoding="utf-8")
        (td / "export.jsx").write_text(PIECES_JSX, encoding="utf-8")
        (td / "assets").mkdir()
        for n in "ab":
            (td / "assets" / f"{n}.svg").write_text('<svg width="10" height="10" viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h10"/></svg>', encoding="utf-8")
        cfg = C.load_config(None, pages=[{"name": "pieces", "frame": "page:pieces", "kind": "document"}], out=str(td / "site"), work=str(td / "work"))
        V.take(cfg, cfg["work"], "pieces", td / "export.jsx", assets_dir=td / "assets")
        r = V.convert(cfg, td / "read.json", cfg["work"], cfg["out"])
        assert r["built"] == ["pieces"], r
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert 'id="pieces--plan" data-name="plan" data-node-id="8:3" role="img" aria-label="a plan"' in page     # the drawing says the words
        assert page.count('alt="" role="presentation"') == 2 and "media/plan-8-4.svg" in page and "media/plan-8-5.svg" in page
        assert "<a " not in page and "example.com" not in page and "cursor" not in page   # a connection without a role is no link
        assert any("no role" in t for t in r["notes"]["pieces"])
        rows, _ = PF.evaluate(cfg, read)
        assert ("F1", "warn") in {(i["rule"], i["level"]) for i in rows[0]["items"]}      # and preflight had said so


# --- the screen pages' part of the map, and the map file -------------------------------------------------------------
def test_the_screen_entries_of_the_map_and_merging():
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, _ = built(td)
        pages = V.screen_map(cfg, dst / "read_pavilion.json", cfg["out"])
        assert [p["name"] for p in pages] == ["home"] and pages[0]["html"] == "home.html" and pages[0]["units"] == "px"
        by = {e["id"]: e for e in pages[0]["elements"]}
        assert by["nav-deck"]["href"] == "index.html#cover" and by["nav-site"]["href"] == "https://example.com/pavilion"
        assert by["home-hero"]["alt"] == "해 질 무렵의 전시관 앞마당" and by["home-hero"]["box"] == {"pc": None, "pad": None, "phone": None}
        m = C.read_map(cfg["out"] / "figma-map.json")
        assert [p["name"] for p in m["pages"]] == ["cover", "plan", "contact", "home"]        # the deck's entries were kept
        ids = set(re.findall(r' id="([^"]+)"', (dst / "screen" / "home.html").read_text(encoding="utf-8")))
        assert set(by) == ids                                                                # the hand-built screen uses these ids


def test_the_schema_refuses_what_readers_could_not_use():
    good = {"version": 1, "figma": {"fileKey": "", "page": "P"}, "widths": {"phone": 390, "pad": 820, "pc": 1440}, "pages": [
        {"name": "a", "kind": "document", "html": "index.html", "frames": {"pc": "1:2", "pad": None, "phone": None}, "elements": [
            {"id": "x", "role": "link", "name": "x", "node": "I1:2;3:4", "href": "#b", "alt": None,
             "box": {"pc": [0, 0, 10, 10], "pad": None, "phone": None}}], "an-optional-key-of-later": True}]}
    C.validate_map(good)
    for path, value in ((("pages", 0, "kind"), "poster"), (("pages", 0, "elements", 0, "role"), "hero"), (("pages", 0, "elements", 0, "node"), "12-34"),
                        (("pages", 0, "elements", 0, "box", "pc"), [0, 0, 10]), (("version",), 2), (("pages", 0, "frames", "pc"), "x")):
        bad = json.loads(json.dumps(good))
        at = bad
        for k in path[:-1]:
            at = at[k]
        at[path[-1]] = value
        try:
            C.validate_map(bad)
            raise AssertionError(f"accepted {path} = {value!r}")
        except ValueError:
            pass
    bad = json.loads(json.dumps(good))
    del bad["pages"][0]["elements"][0]["alt"]
    try:
        C.validate_map(bad)
        raise AssertionError("accepted an element without alt")
    except ValueError:
        pass


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
