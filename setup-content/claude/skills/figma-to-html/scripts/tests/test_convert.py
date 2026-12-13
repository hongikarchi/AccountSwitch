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
    assert css["font-size"] == "16px"                                         # a length keeps Figma's own value
    assert css["color"] == "var(--color-text-primary, #111111)"              # a colour names its token (F8)
    assert css["left"] == "calc(50% + 12px)" and css["width"] == "calc(100% - 40px)"
    assert css["background-image"] == "linear-gradient(to right, #000, #fff)"
    assert css["font-family"] == "'Montserrat'" and css["font-weight"] == "600" and css["font-style"] == "italic"
    assert warn == {"frobnicate-3"}                                          # reported, never dropped silently
    assert V.devar("var(--a, var(--b, 4px))") == "4px" and V.devar("var(--no-fallback)") == "var(--no-fallback)"
    assert V.react_style('maskImage: `url(\'${imgMask}\')`, width: "50%"', {"imgMask": "media/m.svg"}, set()) == \
        {"mask-image": "url('media/m.svg')", "width": "50%"}


def test_a_colour_bound_to_a_variable_names_the_token_tokens_writes():
    # Issue #158, item 7: a bound colour is var(--<token>, <Figma's value>), the token named as `tokens` names it.
    import fth_tokens as T
    live = C.SKILL / "examples" / "live-screen"
    code = (live / "export" / "home.jsx").read_text(encoding="utf-8")
    defs = T.tokens(T.load_defs(live / "variables.json"), "ex")
    made = {t["css"] for t in defs}
    seen = 0
    for cls in re.findall(r'className="([^"]*)"', code):
        warn = set()
        css = V.tw(cls, warn, "ex")
        for prop, val in css.items():
            for name in re.findall(r"var\((--[^,)]+),", val):
                assert prop.endswith("color"), (prop, val)                    # only colours keep their variable
                assert name in made, (name, sorted(made))                     # the same name as tokens.css
                seen += 1
            if not prop.endswith("color"):
                assert "var(" not in val, (prop, val)                         # lengths keep Figma's own values
    assert seen > 20, seen
    warn = set()
    css = V.tw("bg-[var(--color\\/bg\\/accent,#2f5d50)] text-[color:var(--color-accent,#e9c46a)] border-[#ccc] "
               "border-[var(--color\\/border\\/default,#dedbd2)] p-[var(--space\\/16,16px)] "
               "from-[var(--color\\/bg\\/page,#f7f5f0)] to-[#fff] bg-gradient-to-r", warn, "ex")
    assert not warn, warn
    assert css["background-color"] == "var(--ex-color-bg-accent, #2f5d50)"
    assert css["color"] == "var(--color-accent, #e9c46a)"                      # a code-syntax name is kept as it is
    assert css["border-color"] == "var(--ex-color-border-default, #dedbd2)" and css["padding-top"] == "16px"
    assert css["background-image"] == "linear-gradient(to right, var(--ex-color-bg-page, #f7f5f0), #fff)"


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


def test_a_web_version_s_size_is_read_as_media_to_web_writes_it():
    with tempfile.TemporaryDirectory() as td:
        dst, cfg, _ = built(td)
        media = cfg["out"] / "media"
        (media / "hero.full.webp").write_bytes(b"RIFF....WEBP")
        (media / "manifest.json").write_text(json.dumps({"hero.png": {"made": {
            "full": {"file": "hero.full.webp", "w": 720, "h": 800, "bytes": 12}}}}), encoding="utf-8")     # w and h, its own keys
        V.convert(cfg, dst / "read_pavilion.json", cfg["work"], cfg["out"])
        page = (cfg["out"] / "index.html").read_text(encoding="utf-8")
        assert re.search(r'<img src="media/hero\.full\.webp" alt="언덕[^"]*" width="720" height="800"', page)


# A made-up screen: links and a button that go to places on the same page, a link to another page, an invisible link,
# a second frame drawn for pad, and a frame the config does not have.
def shop_read():
    paint, bound = [{"t": "SOLID", "a": 1, "c": "#111111"}], [{"t": "SOLID", "a": 1, "c": "#ffffff", "v": "color/bg"}]

    def text(id, name, p, s="글자"):
        return {"id": id, "name": name, "type": "TEXT", "p": p, "box": [40, 40, 200, 30], "fills": paint,
                "text": {"s": s, "n": len(s), "fonts": ["Noto Sans KR"], "min": 16, "max": 16, "vars": []}}

    def box(id, name, p, kids=1, **kw):
        return dict({"id": id, "name": name, "type": "FRAME", "p": p, "box": [40, 100, 400, 80], "fills": bound, "kids": kids,
                     "lm": "VERTICAL", "gap": 0, "pad": [0, 0, 0, 0], "lb": []}, **kw)

    def to(node, nav="SCROLL_TO"):
        return [{"on": "ON_CLICK", "do": [{"type": "NODE", "to": node, "nav": nav}]}]
    url = [{"on": "ON_CLICK", "do": [{"type": "URL", "url": "https://example.com/docs"}]}]
    layers = [
        box("5:2", "header:top", "5:1", kids=3),
        dict(text("5:3", "link:nav-features", "5:2"), react=to("5:6")),
        dict(text("5:4", "link:nav-docs", "5:2"), react=url),
        dict(text("5:15", "link:to-about", "5:2"), react=to("6:1", "NAVIGATE")),
        text("5:5", "h1:title", "5:1"),
        box("5:6", "section:features", "5:1"), text("5:7", "h2:features-title", "5:6"),
        box("5:8", "button:start", "5:1", react=to("5:10")), text("5:9", "label", "5:8"),
        box("5:12", "button:plain", "5:1"), text("5:16", "label", "5:12"),
        {"id": "5:13", "name": "img:hero", "type": "RECTANGLE", "p": "5:1", "box": [40, 300, 32, 24],
         "fills": [{"t": "IMAGE", "a": 1, "hash": "hh", "mode": "FILL"}], "notes": ["언덕 위의 집"]},
        {"id": "5:14", "name": "link:ghost", "type": "RECTANGLE", "p": "5:1", "box": [40, 400, 100, 60], "fills": [], "react": url},
        box("5:10", "section:contact", "5:1"), text("5:11", "h2:contact-title", "5:10"),
    ]

    def frame(id, name, w, layers):
        return {"id": id, "name": name, "type": "FRAME", "box": [0, 0, w, 2000], "fills": bound, "kids": 8, "lm": "VERTICAL", "gap": 0,
                "pad": [0, 0, 0, 0], "lb": [], "w": w, "h": 2000, "hidden": 0, "layers": layers}
    frames = [frame("5:1", "page:shop", 1440, layers), frame("8:1", "page:shop@pad", 820, [text("8:5", "h1:title", "8:1")]),
              frame("7:1", "page:extra", 1440, [text("7:5", "h1:extra-title", "7:1")])]
    tops = [{"id": F["id"], "name": F["name"], "w": F["w"], "h": F["h"]} for F in frames] + [{"id": "6:1", "name": "page:about", "w": 1440, "h": 900}]
    return {"version": 1, "page": "Shop", "separator": ":", "tops": tops, "frames": frames, "sizes": {"hh": [64, 48]}}


SHOP_JSX = '''const imgHero = "http://localhost:3845/assets/hero.png";
export default function Shop() {
  return (
    <div className="flex flex-col" data-name="page:shop" data-node-id="5:1">
      <p data-node-id="5:5">Shop</p>
      <div className="h-[24px] w-[32px]" data-name="img:hero" data-node-id="5:13">
        <img alt="" className="size-full" src={imgHero} />
      </div>
      <button className="cursor-pointer" data-name="button:start" data-node-id="5:8">Start</button>
    </div>
  );
}
'''
GHOST = [{"rule": "F2", "page": "shop", "layer": "link:ghost", "reason": "kept to show that it never becomes a link"}]


def shop(td, **over):
    td = pathlib.Path(td)
    (td / "read.json").write_text(json.dumps(shop_read(), ensure_ascii=False), encoding="utf-8")
    over.setdefault("exceptions", GHOST)
    cfg = C.load_config(None, pages=[{"name": "shop", "frame": "page:shop", "kind": "screen", "html": "index.html"}],
                        out=str(td / "site"), work=str(td / "work"), **over)
    return td / "read.json", cfg


def test_a_screen_s_links_and_buttons_go_where_the_prototype_says():
    with tempfile.TemporaryDirectory() as td:
        read, cfg = shop(td)
        pages = V.screen_map(cfg, read, cfg["out"])
        assert [p["name"] for p in pages] == ["shop"] and not pages.refused
        entry = pages[0]
        assert entry["html"] == "index.html" and entry["units"] == "px"
        assert entry["frames"] == {"pc": "5:1", "pad": "8:1", "phone": None}          # the pad frame is the page's, by its name
        by = {e["id"]: e for e in entry["elements"]}
        assert by["nav-features"]["href"] == "#features"                              # a place on the same page
        assert by["nav-docs"]["href"] == "https://example.com/docs"
        assert by["to-about"]["href"] == "about.html"                                 # a frame of the Figma page that was not read
        assert by["start"]["target"] == "#contact" and by["start"]["href"] is None    # a button with a connection
        assert "target" not in by["plain"] and "target" not in by["nav-features"]
        assert by["hero"]["alt"] == "언덕 위의 집" and by["features"]["role"] == "section" and by["features"]["node"] == "5:6"
        # an invisible click area is left out even though its finding was accepted
        assert "ghost" not in by and any("ghost" in t and "invisible" in t for t in pages.notes["shop"])
        assert pages.unknown == ["page:extra"]                                        # the config does not say what it is
        m = C.read_map(cfg["out"] / "figma-map.json")                                 # written, and valid by the schema
        assert [p["name"] for p in m["pages"]] == ["shop"]
        assert next(e for e in m["pages"][0]["elements"] if e["id"] == "start")["target"] == "#contact"


def test_mapping_again_keeps_what_was_measured():
    with tempfile.TemporaryDirectory() as td:
        read, cfg = shop(td)
        V.screen_map(cfg, read, cfg["out"])
        f = cfg["out"] / "figma-map.json"
        m = json.loads(f.read_text(encoding="utf-8"))
        box = {"pc": [40, 120, 600, 72], "pad": [24, 96, 500, 60], "phone": None}
        for e in m["pages"][0]["elements"]:
            if e["id"] in ("title", "hero"):
                e["box"] = dict(box)
            if e["id"] == "hero":
                e["node"] = "5:99"                                                    # measured on a layer that is gone
        f.write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
        pages = V.screen_map(cfg, read, cfg["out"])
        by = {e["id"]: e for e in pages[0]["elements"]}
        assert by["title"]["box"] == box                                              # same id, same layer
        assert by["hero"]["box"] == {"pc": None, "pad": None, "phone": None} and by["hero"]["node"] == "5:13"
        assert by["start"]["box"] == {"pc": None, "pad": None, "phone": None}
        again = C.read_map(f)
        assert next(e for e in again["pages"][0]["elements"] if e["id"] == "title")["box"] == box


def test_a_screen_with_an_error_is_not_mapped_and_its_old_entry_goes():
    with tempfile.TemporaryDirectory() as td:
        read, cfg = shop(td)
        V.screen_map(cfg, read, cfg["out"])
        other = {"name": "leaflet", "kind": "document", "html": "leaflet.html", "frames": {"pc": "3:1", "pad": None, "phone": None},
                 "elements": [], "units": "stage"}
        C.write_map(cfg["out"] / "figma-map.json", cfg, [other])                     # another page of the project, built before
        assert [p["name"] for p in C.read_map(cfg["out"] / "figma-map.json")["pages"]] == ["shop", "leaflet"]
        _, strict = shop(td, exceptions=[])
        pages = V.screen_map(strict, read, strict["out"])
        assert list(pages) == [] and list(pages.refused) == ["shop"]
        assert any(t.startswith("F2 link:ghost") for t in pages.refused["shop"])
        left = C.read_map(strict["out"] / "figma-map.json")
        assert [p["name"] for p in left["pages"]] == ["leaflet"]                      # no stale entry for a refused frame
        import figma_to_html as CLI
        (pathlib.Path(td) / "strict.yaml").write_text(
            "pages:\n  - { name: shop, frame: 'page:shop', kind: screen, html: index.html }\nout: site\nwork: work\n", encoding="utf-8")
        assert CLI.main(["map", "--config", str(pathlib.Path(td) / "strict.yaml"), "--read", str(read)]) == 1


def test_a_rebuilt_map_keeps_the_project_s_own_figma_keys():
    """The file and the page come from the config; frameName and HTML to Figma's flows and layout are the project's
    and survive a rebuild (html-to-figma references/formats.md, "The prototype")."""
    with tempfile.TemporaryDirectory() as td:
        read, cfg = shop(td)
        f = cfg["out"] / "figma-map.json"
        V.screen_map(cfg, read, cfg["out"])
        m = C.read_map(f)
        m["figma"].update({"fileKey": "old", "frameName": "Shop / {page} / {px}", "flows": [{"name": "Visitor", "page": "shop"}],
                           "layout": {"rows": [["shop"]], "gap": 160}})
        f.write_text(json.dumps(m), encoding="utf-8")
        V.screen_map(cfg, read, cfg["out"])
        again = C.read_map(f)["figma"]
        assert again["fileKey"] == str(cfg["figma"].get("file_key") or "")             # the config's, not the old map's
        assert again["frameName"] == "Shop / {page} / {px}" and again["flows"] == [{"name": "Visitor", "page": "shop"}]
        assert again["layout"] == {"rows": [["shop"]], "gap": 160}


def test_a_screen_s_pictures_are_named_by_their_layers():
    from PIL import Image
    with tempfile.TemporaryDirectory() as td:
        read, cfg = shop(td)
        td = pathlib.Path(td)
        pages = V.screen_map(cfg, read, cfg["out"], cfg["work"])
        assert not pages.pictures and any("take shop" in t for t in pages.notes["shop"])   # nothing was taken yet
        (td / "assets").mkdir()
        Image.new("RGB", (64, 48), "#c9d3d8").save(td / "assets" / "hero.png")
        (td / "export.jsx").write_text(SHOP_JSX, encoding="utf-8")
        V.take(cfg, cfg["work"], "shop", td / "export.jsx", assets_dir=td / "assets")
        pages = V.screen_map(cfg, read, cfg["out"], cfg["work"])
        assert pages.pictures == [{"page": "shop", "name": "hero", "file": cfg["work"] / "originals" / "hero.png", "size": (64, 48)}]
        assert (cfg["work"] / "originals" / "hero.png").read_bytes() == (td / "assets" / "hero.png").read_bytes()
        assert not any("take" in t for t in pages.notes["shop"])
        # the export no longer holds the layer's picture
        (cfg["work"] / "export" / "shop.jsx").write_text(SHOP_JSX.replace("src={imgHero}", ""), encoding="utf-8")
        pages = V.screen_map(cfg, read, cfg["out"], cfg["work"])
        assert not pages.pictures and any(t.startswith("img:hero") for t in pages.notes["shop"])


def test_the_schema_refuses_what_readers_could_not_use():
    good = {"version": 1, "figma": {"fileKey": "", "page": "P"}, "widths": {"phone": 390, "pad": 820, "pc": 1440}, "pages": [
        {"name": "a", "kind": "document", "html": "index.html", "frames": {"pc": "1:2", "pad": None, "phone": None}, "elements": [
            {"id": "x", "role": "link", "name": "x", "node": "I1:2;3:4", "href": "#b", "alt": None,
             "box": {"pc": [0, 0, 10, 10], "pad": None, "phone": None}}], "an-optional-key-of-later": True}]}
    C.validate_map(good)
    with_target = json.loads(json.dumps(good))
    with_target["pages"][0]["elements"].append({"id": "go", "role": "button", "name": "go", "node": "1:5", "href": None, "alt": None,
                                                "target": "#b", "box": {"pc": None, "pad": None, "phone": None}})
    C.validate_map(with_target)                                                # an optional key added to version 1
    for path, value in ((("pages", 0, "kind"), "poster"), (("pages", 0, "elements", 0, "role"), "hero"), (("pages", 0, "elements", 0, "node"), "12-34"),
                        (("pages", 0, "elements", 0, "role"), "page"),          # a page is the entry, never an element
                        (("pages", 0, "elements", 0, "target"), 5),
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
