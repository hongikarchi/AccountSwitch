"""The steps that would send pictures to an image generator. No test calls one: a dry run shows what would be sent, and the
save-and-ledger path is run against a stand-in program (conftest.py) that writes a picture where the Codex CLI would."""
import csv
import json

import pytest
import yaml
from PIL import Image

import codex_image
import gen_material_board
import gen_views_codex
import r2r_project as rp
from conftest import run_script

LEGEND = [
    {"group": "concrete", "colour": "WHITE", "rgb": [255, 255, 255], "means": "concrete, or a building part whose material is not named", "share": 0.3,
     "kinds": ["concrete", "mass", "wall"]},
    {"group": "stonepave", "colour": "TEAL", "rgb": [0, 128, 128], "means": "stone paving", "share": 0.2, "kinds": ["stonepave"]},
    {"group": "rough", "colour": "OLIVE", "rgb": [128, 128, 0], "means": "rough grass and meadow", "share": 0.4, "kinds": ["rough"]},
]


def renders(project, vid="approach", width=640, passes=True):
    """A final render's files as render_views_3dm.py leaves them, drawn here."""
    view = project / "work" / "example" / "final" / vid
    view.mkdir(parents=True)
    Image.new("RGB", (width, width * 2 // 3), (170, 165, 150)).save(view / f"{vid}-{width}.png")
    if passes:
        for name, colour in (("line", (255, 255, 255)), ("depth", (120, 60, 0)), ("mask", (128, 128, 0))):
            Image.new("RGB", (width, width * 2 // 3), colour).save(view / f"{vid}-{name}.png")
        (view / f"{vid}-inputs.json").write_text(json.dumps({"mask": LEGEND, "elevation_m": [0.0, 8.7], "distance_m": [5.0, 90.0]}), encoding="utf-8")
    return view.parent


def ledger_rows(project):
    with (project / "ledger.csv").open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def test_the_request_is_one_line_with_the_text_before_the_pictures(tmp_path):
    cmd = codex_image.command(["codex"], tmp_path, "one line of text", ["input.png", "line.png"])
    assert cmd == ["codex", "exec", "--skip-git-repo-check", "--ephemeral", "-s", "workspace-write", "-C", str(tmp_path), "one line of text",
                   "-i", "input.png", "-i", "line.png"]


def test_a_dry_run_of_the_views_shows_everything_and_sends_nothing(project):
    out = renders(project)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "2", "--ratio", "3:2", "--dry-run")
    assert done.returncode == 0, done.stderr
    folder = out / "approach" / "codex"
    assert "DRY RUN approach-a1: nothing is sent." in done.stdout and "DRY RUN approach-a2" in done.stdout
    assert "2 takes laid out, nothing sent, no ledger row" in done.stdout
    assert not (project / "ledger.csv").exists() and not (folder / "fake-codex-calls.txt").exists()   # the program was never started
    assert not (folder / "approach-a1.png").exists() and not (folder / "approach-a1.log").exists()
    plan = json.loads((folder / "approach-a1.dry-run.json").read_text(encoding="utf-8"))
    assert plan["sent"] is False and plan["folder"] == str(folder) and plan["program"] == rp.load_project(project).codex()[0]
    assert [p["file"] for p in plan["pictures"]] == ["input.png", "line.png", "depth.png", "mask.png"]
    assert all(p["exists"] and p["pixels"] == [640, 426] and len(p["sha256"]) == 64 for p in plan["pictures"])
    assert plan["arguments"][-8:] == ["-i", "input.png", "-i", "line.png", "-i", "depth.png", "-i", "mask.png"]
    text = plan["text"]
    assert "\n" not in text and text in plan["arguments"] and text.endswith("as approach-a1.png and report its pixel size.")
    prompt = (folder / "approach-a1.prompt.txt").read_text(encoding="utf-8")
    assert prompt in text and "Size: landscape 3:2." in text
    # The brief: how to use it, the inputs, the skill's keep rules, materials by mask colour with the project's note, the place, plain light.
    for part in ("copy the sections INPUTS, KEEP, MATERIALS, PLACE, LIGHT word for word", "1) input.png = the base render", "(0.0 m dark to 8.7 m bright)",
                 "KEEP: Edit the attached plain 3D render", "TEAL = stone paving", "In this project WHITE is board-formed concrete",
                 "PLACE: A photograph from the edge of a paved forecourt", "LIGHT: the light of the base render."):
        assert part in prompt, part
    assert "an autumn afternoon" not in prompt                                       # the view's own LIGHT is for --light view


def test_the_light_and_the_projects_own_keep_rules_change_the_brief(project):
    out = renders(project)
    (project / "prompts" / "_photo.md").write_text("Keep every form.\nNo text.", encoding="utf-8")
    done = run_script("gen_views_codex.py", project, out, "all", "--width", "640", "--count", "1", "--light", "view", "--check", "the roof edge\nis too thick",
                      "--tag", "b", "--dry-run")
    assert done.returncode == 0, done.stderr
    prompt = (out / "approach" / "codex" / "approach-b1.prompt.txt").read_text(encoding="utf-8")
    assert "KEEP: Keep every form. No text." in prompt and "Edit the attached plain 3D render" not in prompt
    assert "LIGHT: an autumn afternoon." in prompt and "CHECK (this view, before anything else): the roof edge is too thick" in prompt
    assert prompt.index("CHECK (this view") < prompt.index("KEEP:")


def test_a_sixth_picture_or_a_missing_text_stops_before_anything_is_laid_out(project):
    out = renders(project)
    for name in ("sheet", "site"):
        Image.new("RGB", (64, 64)).save(project / f"{name}.png")
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--sheet", project / "sheet.png", "--site", project / "site.png", "--dry-run")
    assert done.returncode != 0 and "6 pictures, and Codex takes 5" in done.stderr
    renders(project, "aerial")
    done = run_script("gen_views_codex.py", project, out, "aerial", "--width", "640", "--dry-run")
    assert done.returncode != 0 and "no view text" in done.stderr
    assert not (out / "aerial" / "codex").exists()


def test_a_confidential_project_never_reaches_the_generator(project):
    out = renders(project)
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    (project / "render.yaml").write_text(yaml.safe_dump({**config, "confidential": True}), encoding="utf-8")
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640")
    assert done.returncode != 0 and "confidential" in done.stderr
    assert not (out / "approach" / "codex").exists() and not (project / "ledger.csv").exists()
    done = run_script("gen_material_board.py", project)
    assert done.returncode != 0 and "confidential" in done.stderr and not (project / "work" / "materials" / "fake-codex-calls.txt").exists()
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--dry-run")
    assert done.returncode == 0 and "a real run would stop here" in done.stdout


def test_with_a_stand_in_program_every_take_is_saved_checked_and_gets_its_ledger_row(project):
    out = renders(project)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "2", "--ratio", "3:2")
    assert done.returncode == 0, done.stderr
    folder = out / "approach" / "codex"
    for name in ("approach-a1", "approach-a2"):
        assert (folder / f"{name}.png").exists() and (folder / f"{name}.log").exists() and (folder / f"{name}.prompt.txt").exists()
        assert "pass" in json.loads((folder / f"{name}.align.json").read_text(encoding="utf-8"))
    rows = ledger_rows(project)
    assert [r["take"] for r in rows] == ["approach-a1", "approach-a2"]
    assert all(r["shot_id"] == "approach" and r["route"] == "codex" and r["result"] == "ok" and r["prompt_id"] == "approach.md" and len(r["input_hash"]) == 16
               and r["credits"] == "0" and r["started_at"] <= r["finished_at"] for r in rows)
    assert (folder / "fake-codex-calls.txt").read_text(encoding="utf-8").splitlines() == ["['input.png', 'line.png', 'depth.png', 'mask.png']"] * 2
    # A second round keeps the first one's takes and adds its own rows.
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--tag", "b")
    assert done.returncode == 0 and (folder / "approach-a1.png").exists() and [r["take"] for r in ledger_rows(project)][-1] == "approach-b1"


def test_a_call_that_gives_no_picture_gets_a_row_too(project):
    out = renders(project, passes=False)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--check", "REFUSE")
    assert done.returncode == 0, done.stderr
    rows = ledger_rows(project)
    assert len(rows) == 1 and rows[0]["result"] == "fail exit 3" and not (out / "approach" / "codex" / "approach-a1.png").exists()


def test_the_material_board_dry_run_then_the_stand_in_run(project):
    Image.new("RGB", (2000, 1500), (140, 130, 120)).save(project / "ref_wall.jpg")
    board = yaml.safe_load((project / "material_board.yaml").read_text(encoding="utf-8"))
    board["materials"][0]["refs"] = ["ref_wall.jpg"]
    (project / "material_board.yaml").write_text(yaml.safe_dump(board, allow_unicode=True, sort_keys=False), encoding="utf-8")
    done = run_script("gen_material_board.py", project, "--only", "wall_concrete,court_granite", "--dry-run")
    assert done.returncode == 0, done.stderr
    folder = project / "work" / "materials"
    assert "2 materials, nothing sent, no ledger row" in done.stdout and not (project / "ledger.csv").exists()
    plan = json.loads((folder / "wall_concrete-a.dry-run.json").read_text(encoding="utf-8"))
    assert plan["pictures"] == [{**plan["pictures"][0], "file": "wall_concrete_ref1.png", "pixels": [1400, 1050]}]   # the reference, shrunk
    assert plan["text"].startswith("The attached picture(s) show the material wanted.") and "board-formed fair-faced concrete" in plan["text"]
    assert "The image covers 3 m by 3 m of the real surface" in plan["text"] and plan["text"].endswith("as wall_concrete-a.png and report its pixel size.")
    assert json.loads((folder / "court_granite-a.dry-run.json").read_text(encoding="utf-8"))["pictures"] == []
    assert not (folder / "board.html").exists() and not (folder / "wall_concrete-a.png").exists()

    done = run_script("gen_material_board.py", project)
    assert done.returncode == 0, done.stderr
    rows = ledger_rows(project)                                                       # the first generator run of a project: the header is there
    assert [r["shot_id"] for r in rows] == ["material/wall_concrete", "material/court_granite", "material/court_gravel"]
    assert all(r["result"] == "ok" and r["prompt_id"] == "material_board.yaml" for r in rows)
    with Image.open(folder / "court_granite-a.png") as im:
        assert im.size == (256, 256)                                                  # cropped square
    with Image.open(folder / "court_granite-a_tiled.jpg") as im:
        assert im.size == (1024, 1024)
    page = (folder / "board.html").read_text(encoding="utf-8")
    assert page.count("<tr><td") == 3 and "court_granite-a_tiled.jpg" in page and "모델에 적용 중" in page and "후보 (적용 안 함)" in page
    # A new round for one material, picked in the board, shows on the page without calling anything.
    done = run_script("gen_material_board.py", project, "--only", "court_gravel", "--tag", "b")
    board["materials"][2]["pick"] = "b"
    (project / "material_board.yaml").write_text(yaml.safe_dump(board, allow_unicode=True, sort_keys=False), encoding="utf-8")
    calls = (folder / "fake-codex-calls.txt").read_text(encoding="utf-8")
    done = run_script("gen_material_board.py", project, "--page-only")
    assert done.returncode == 0 and "court_gravel-b.png" in (folder / "board.html").read_text(encoding="utf-8")
    assert (folder / "fake-codex-calls.txt").read_text(encoding="utf-8") == calls and len(ledger_rows(project)) == 4


def test_names_of_takes_and_textures():
    assert gen_views_codex.take_name("approach", "a", 1) == "approach-a1" and gen_views_codex.take_name("정면", "b", 12) == "정면-b12"
    assert gen_material_board.texture_name({"id": "wall_concrete"}, "b") == "wall_concrete-b"
    name, ask = gen_material_board.request({"id": "roof_metal", "prompt": "dark  standing-seam\n metal", "size_m": 1.5}, "a", [])
    assert name == "roof_metal-a" and "The surface: dark standing-seam metal." in ask and "1.5 m by 1.5 m" in ask and "\n" not in ask


def test_scenes_from_a_site_photo_dry_run_then_the_stand_in_run(project, tmp_path):
    photos = tmp_path / "site_photos"
    photos.mkdir()
    Image.new("RGB", (1200, 900), (90, 120, 80)).save(photos / "slope_01.jpg")
    jobs = tmp_path / "scenes.yaml"
    jobs.write_text(yaml.safe_dump({"look": "overcast autumn morning,\n soft even light", "photos": "site_photos", "jobs": [
        {"name": "terrace", "photo": "slope_01.jpg", "ratio": "3:2", "prompt": "a timber terrace with a few chairs"},
        {"name": "path", "photo": "slope_01.jpg", "ratio": "1:1", "crop": [0.0, 0.0, 0.5, 1.0], "prompt": "a gravel path"}]}), encoding="utf-8")
    done = run_script("gen_photo_scenes.py", project, jobs, "--only", "terrace", "--count", "1", "--dry-run")
    assert done.returncode == 0, done.stderr
    folder = project / "work" / "scenes" / "terrace"
    plan = json.loads((folder / "terrace-a1.dry-run.json").read_text(encoding="utf-8"))
    assert plan["pictures"][0]["file"] == "input.png" and plan["pictures"][0]["pixels"] == [1200, 800]
    assert "Scene: a timber terrace with a few chairs Look: overcast autumn morning, soft even light" in plan["text"]
    assert not (project / "ledger.csv").exists() and not (project / "work" / "scenes" / "path").exists()
    done = run_script("gen_photo_scenes.py", project, jobs, "--count", "1")
    assert done.returncode == 0, done.stderr
    assert (folder / "terrace-a1.png").exists() and Image.open(project / "work" / "scenes" / "path" / "input.png").size == (600, 600)
    assert [(r["shot_id"], r["take"], r["prompt_id"]) for r in ledger_rows(project)] == [
        ("terrace", "terrace-a1", "scenes.yaml + slope_01.jpg"), ("path", "path-a1", "scenes.yaml + slope_01.jpg")]


def test_the_sample_sheet_frames_each_material_in_its_mask_colour(project, tmp_path):
    textures = tmp_path / "t"
    textures.mkdir()
    for name, colour in (("wall", (180, 180, 175)), ("court", (110, 112, 118))):
        Image.new("RGB", (256, 256), colour).save(textures / f"{name}.png")
    board = [{"id": "wall_concrete", "kinds": ["wall", "concrete", "mass"], "en": "board-formed concrete", "image": str(textures / "wall.png")},
             {"id": "court_granite", "kinds": ["stonepave"], "en": "honed grey granite pavers", "image": str(textures / "court.png")},
             {"id": "lost", "kinds": ["rough"], "en": "no picture", "image": str(textures / "missing.png")}]
    sheet = gen_views_codex.sample_sheet(rp.load_project(project), board, LEGEND, tmp_path / "sheet.png")
    with Image.open(sheet) as im:
        assert im.size == (1600, 444)
        assert im.getpixel((410, 200)) == (0, 128, 128) and im.getpixel((600, 200)) == (110, 112, 118)   # TEAL frame, then the sample
        assert im.getpixel((200, 200)) == (180, 180, 175)
    assert gen_views_codex.sample_sheet(rp.load_project(project), board[2:], LEGEND, tmp_path / "none.png") is None


@pytest.mark.parametrize("flag", ["--relight", "--season"])
def test_a_second_pass_starts_from_a_finished_take(project, flag):
    out = renders(project)
    folder = out / "approach" / "codex"
    folder.mkdir()
    Image.new("RGB", (1536, 1024), (160, 150, 140)).save(folder / "approach-a1.png")
    Image.new("RGB", (800, 600), (200, 140, 90)).save(project / "look.png")
    args = ["--relight", "a1", "--reference", project / "look.png"] if flag == "--relight" else ["--relight", "a1", "--season", "winter"]
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", *args, "--dry-run")
    assert done.returncode == 0, done.stderr
    sub = folder / ("relight" if flag == "--relight" else "season_winter")
    plan = json.loads((sub / "approach-a1.dry-run.json").read_text(encoding="utf-8"))
    files = [p["file"] for p in plan["pictures"]]
    if flag == "--relight":
        assert files == ["input.png", "line.png", "reference.png"] and "RELIGHT: change ONLY the light" in plan["text"]
        assert "LIGHT: an autumn afternoon." in plan["text"] and "REFERENCE: from reference.png" in plan["text"]
    else:
        assert files == ["input.png", "line.png"] and "SEASON: change ONLY the season" in plan["text"] and "LIGHT: Midwinter" in plan["text"]
    assert plan["pictures"][0]["pixels"] == [1536, 1024]                              # the take, not the render
