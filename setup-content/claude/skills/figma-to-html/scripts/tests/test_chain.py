"""The whole chain on the example project (../../examples), offline: preflight -> take -> convert -> map -> tokens ->
measure -> check, and the faulty project whose planted faults (a link covering the page, a picture without a name)
the checks must catch. Also the command line, as SKILL.md names it.

Run (from anywhere):
  uv run --no-project --with pyyaml --with pillow --with jsonschema --with playwright --with pytest python -X utf8 -B \
      -m pytest -p no:cacheprovider "<skill dir>/scripts/tests/test_chain.py"
Without a browser (no Chrome, no Edge, no Playwright browser) the browser steps are left out and the rest still runs.
Every result is written to a temporary folder, never into the skill folder.
"""
import json
import pathlib
import sys
import tempfile

sys.dont_write_bytecode = True
TESTS = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent))
import fth_common as C  # noqa: E402
import fth_example as X  # noqa: E402
import figma_to_html as CLI  # noqa: E402


def have_browser():
    try:
        from playwright.sync_api import sync_playwright
        import fth_check as K
        with sync_playwright() as p:
            K.launch(p).close()
        return True
    except (ImportError, SystemExit, Exception):   # no package, or no browser on this PC
        return False


def test_the_example_goes_through_the_whole_chain():
    with tempfile.TemporaryDirectory() as td:
        dst = X.setup(pathlib.Path(td) / "example")
        browser = have_browser()
        assert X.run(dst, offline=True, browser=browser) == 0
        m = C.read_map(dst / "site" / "figma-map.json")
        assert [(p["name"], p["kind"]) for p in m["pages"]] == [("cover", "document"), ("plan", "document"),
                                                                 ("contact", "document"), ("home", "screen")]
        assert (dst / "site" / "styles" / "tokens.css").exists() and (dst / "site" / "styles" / "tokens.ts").exists()
        # the live screen: read in two parts, mapped without its faulty copy, tokens in two modes
        live = dst / "live-screen"
        lm = C.read_map(live / "site" / "figma-map.json")
        assert [p["name"] for p in lm["pages"]] == ["home"] and len(lm["pages"][0]["elements"]) == 34
        start = next(e for e in lm["pages"][0]["elements"] if e["id"] == "start")
        assert start["role"] == "button" and start["target"] == "#contact"
        assert ':root[data-mode="dark"]' in (live / "site" / "styles" / "tokens.css").read_text(encoding="utf-8")
        assert (live / "work" / "originals" / "hero-desk.png").exists()                        # named by its layer
        if not browser:
            return
        home = m["pages"][3]
        hero = next(e for e in home["elements"] if e["id"] == "home-hero")
        assert hero["box"]["pc"][2] > hero["box"]["pad"][2] > hero["box"]["phone"][2] > 300      # measured at three widths
        reports = sorted((dst / "work" / "reports").glob("*_check"))
        res = json.loads((reports[-1] / "result.json").read_text(encoding="utf-8"))
        assert len(res["rows"]) == 12 and res["counts"]["error"] == 0                           # four pages, three widths
        assert (reports[-1] / "review.html").exists()
        bad = sorted((dst / "faulty" / "work" / "reports").glob("*_check"))
        res = json.loads((bad[-1] / "result.json").read_text(encoding="utf-8"))
        errors = [i for r in res["rows"] for i in r["items"] if i["level"] == "error"]
        assert {"P1", "P3", "P11"} <= {i["rule"] for i in errors}
        assert all(i.get("crop") and (bad[-1] / i["crop"]).exists() for i in errors if i["box"])   # a boxed picture each
        hero = next(e for e in lm["pages"][0]["elements"] if e["id"] == "hero-desk")
        assert hero["box"]["pc"][2] > hero["box"]["phone"][2] > 300
        res = json.loads((sorted((live / "work" / "reports").glob("*_check"))[-1] / "result.json").read_text(encoding="utf-8"))
        assert len(res["rows"]) == 3 and res["counts"]["error"] == 0 and res["counts"]["warn"] == 0


def test_the_command_line_stops_on_errors():
    with tempfile.TemporaryDirectory() as td:
        dst = pathlib.Path(td) / "example"
        assert CLI.main(["example", "--out", str(dst)]) == 0
        cfg, read = str(dst / "config.yaml"), str(dst / "read_pavilion.json")
        assert CLI.main(["preflight", "--config", cfg, "--read", read, "--shots", str(dst / "work" / "shots")]) == 0
        assert CLI.main(["figma-js", "--config", cfg]) == 0 and (dst / "work" / "read_Pavilion.js").exists()
        assert CLI.main(["figma-js", "--config", cfg, "--shots", read]) == 0 and len(list((dst / "work" / "shots").glob("*.js"))) == 4
        assert CLI.main(["figma-js", "--config", cfg, "--heavy-copy", "2:2"]) == 0 and CLI.main(["figma-js", "--config", cfg, "--heavy-drop"]) == 0
        for page in ("cover", "plan", "contact"):
            assert CLI.main(["take", "--config", cfg, page, str(dst / "export" / f"{page}.jsx"), "--assets", str(dst / "assets")]) == 0
        assert CLI.main(["convert", "--config", cfg, "--read", read]) == 0
        assert CLI.main(["map", "--config", cfg, "--read", read]) == 0
        assert CLI.main(["tokens", "--config", cfg, str(dst / "variables.json"), "--scan", str(dst / "site" / "styles" / "site.css")]) == 0
        # the faulty project: preflight and convert stop with 1 once the exceptions are taken out of its config
        f = dst / "faulty"
        strict = f / "strict.yaml"
        strict.write_text((f / "config.yaml").read_text(encoding="utf-8").split("exceptions:")[0], encoding="utf-8")
        assert CLI.main(["preflight", "--config", str(strict), "--read", str(f / "read_faulty.json")]) == 1
        assert CLI.main(["take", "--config", str(strict), "trap", str(f / "export" / "trap.jsx"), "--assets", str(f / "assets")]) == 0
        assert CLI.main(["convert", "--config", str(strict), "--read", str(f / "read_faulty.json")]) == 1
        assert not (f / "site" / "index.html").exists()
        try:
            CLI.main(["convert", "--config", cfg, "--read", read, "--out", str(C.SKILL / "examples" / "site")])
            raise AssertionError("an output folder inside the skill was accepted")
        except SystemExit:
            pass


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
