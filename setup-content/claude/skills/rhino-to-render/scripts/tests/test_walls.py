"""Photographs on walls: the sidecar is read and refused as it should be, and no generator step gets a picture that shows one
unless render.yaml says so, whichever way it is handed over. No Rhino, no Blender: blender_walls_check.py beside this file proves
the pictures' places in real renders."""
import json

import pytest
import yaml
from PIL import Image

import ortho_sidecar as osc
import r2r_project as rp
import render_rhino_views as rv
import wall_sidecar as ws
from conftest import run_script
from test_generators import renders
from test_views import MODEL_VIEWS

WALL = {"id": "shop 1.1", "layer": "photo-to-rhino::photo wall::shop 1.1", "image": "shop.png", "origin": [2.0, 1.0, 0.5],
        "width": [6.0, 8.0, 0.0], "height": [0.0, 0.0, 5.0], "normal": [0.8, -0.6, 0.0]}


def sidecar(folder, wall=None, **change):
    folder.mkdir(parents=True, exist_ok=True)
    Image.new("RGBA", (20, 10), (90, 120, 60, 255)).save(folder / "shop.png")
    ws.mark_png(folder / "shop.png")
    side = {"format": "photo-to-rhino/walls", "version": 1, "units": "m", "walls": [dict(WALL, **(wall or {}))]}
    side.update(change)
    (folder / "walls.json").write_text(json.dumps(side), encoding="utf-8")
    return folder / "walls.json"


def with_walls(project, **walls):
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    config["walls"] = walls
    if not walls:
        del config["walls"]
    (project / "render.yaml").write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")


def record(out, carried):
    (out / "approach" / "approach-640.json").write_text(json.dumps({
        "picture": "approach-640.png", "orthophoto": False, "orthophoto_picture": None, "wall_pictures": carried,
        "picture_with_all": "approach-640.png" if carried else "approach-640-photos.png"}), encoding="utf-8")


def generate(project, out, *extra):
    return run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", *extra)


def nothing_sent(project):
    return not list(project.rglob("fake-codex-calls.txt")) and not (project / "ledger.csv").exists()


def test_the_numbers_place_a_point(tmp_path):
    wall = ws.read_walls(sidecar(tmp_path / "w"))["walls"][0]
    u, v = ws.uv_numbers(wall)
    point = (2.0 + 1.5, 1.0 + 2.0, 0.5 + 2.0)            # a quarter along, two fifths up
    assert [sum(a * b for a, b in zip(k, point)) + k[3] for k in (u, v)] == pytest.approx([0.25, 0.4])


@pytest.mark.parametrize("wall, change, words", [
    ({}, {"version": 2}, "reads only"), ({}, {"units": "mm"}, "in metres"), ({}, {"walls": []}, "names no wall"),
    ({"image": "gone.png"}, {}, "is not beside"), ({"width": [0, 0, 0]}, {}, "no length"), ({"normal": [1, 0]}, {}, "three numbers"),
    ({"layer": ""}, {}, "needs a layer")])
def test_a_wrong_sidecar_is_refused(tmp_path, wall, change, words):
    with pytest.raises(osc.SidecarError, match=words):
        ws.read_walls(sidecar(tmp_path / "w", wall, **change))


def test_the_mark_survives_saving_and_leaves_the_picture_as_it_was(tmp_path):
    plain = tmp_path / "a.png"
    Image.effect_noise((40, 30), 60).convert("RGB").save(plain)
    with Image.open(plain) as im:
        before = im.tobytes()
    assert not ws.marked(plain) and ws.pass_on(plain, "PNG") == {}
    ws.mark_png(plain)
    ws.mark_png(plain)                                   # twice is once
    with Image.open(plain) as im:
        assert im.tobytes() == before and im.text["Comment"] == ws.MARK
        im.save(tmp_path / "b.jpg", "JPEG", **ws.pass_on(plain, "JPEG"))
        im.save(tmp_path / "c.png", "PNG", **ws.pass_on(plain, "PNG"))
    assert ws.marked(tmp_path / "b.jpg") and ws.marked(tmp_path / "c.png")


def test_the_grade_passes_the_mark_on(project, tmp_path):
    src = tmp_path / "in.png"
    Image.new("RGB", (60, 40), (120, 110, 100)).save(src)
    ws.mark_png(src)
    for name in ("out.jpg", "out.png"):
        done = run_script("grade_still.py", project, src, tmp_path / name)
        assert done.returncode == 0, done.stderr
        assert ws.marked(tmp_path / name)


def test_the_switch_is_off_unless_it_says_true(project):
    sidecar(project.parent / "street")
    assert rp.load_project(project).walls() is None
    with_walls(project, sidecar="../street/walls.json")
    assert rp.load_project(project).walls()["to_generator"] is False
    with_walls(project, sidecar="../street/walls.json", to_generator="yes")
    with pytest.raises(SystemExit, match="true or false"):
        rp.load_project(project).walls()
    assert not rp.load_project(project).walls_to_generator()


def test_the_render_command_and_the_dry_run(project):
    sidecar(project.parent / "street")
    with_walls(project, sidecar="../street/walls.json")
    (project / "example.3dm").write_bytes(b"x")
    mesh = project / "work" / "example" / "mesh"
    mesh.mkdir(parents=True)
    (mesh / "views.json").write_text(json.dumps({"views": MODEL_VIEWS}), encoding="utf-8")
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": WALL["layer"]}}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--final", "--dry-run")
    assert done.returncode == 0, done.stderr
    assert "only in <view>-1920-photos.png, kept on this PC" in done.stdout and "--walls " in done.stdout and "--walls-send" not in done.stdout
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--blend", "--publish-blend", "--dry-run")
    assert done.returncode != 0 and "--publish-blend packs the photographs" in done.stderr
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": "photo-to-rhino::wall"}}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--dry-run")
    assert done.returncode != 0 and "no visible object on" in done.stderr
    with_walls(project, sidecar="../street/walls.json", to_generator=True)
    walls = rp.load_project(project).walls()
    cmd = rv.render_command(rp.load_project(project), mesh, mesh, mesh, ["approach"], 1920, 64, "3:2", True, None, None, None, walls)
    assert cmd[cmd.index("--walls-send") + 1] == "yes"


def test_renders_with_photographs_lie_in_a_folder_git_leaves_alone(tmp_path):
    rv.keep_out_of_git(tmp_path / "work")
    assert (tmp_path / "work" / ".gitignore").read_text() == "*\n"
    (tmp_path / "work" / ".gitignore").write_text("own")
    rv.keep_out_of_git(tmp_path / "work")
    assert (tmp_path / "work" / ".gitignore").read_text() == "own"


def test_a_render_with_photographs_never_reaches_the_generator_unless_allowed(project):
    sidecar(project.parent / "street")
    with_walls(project, sidecar="../street/walls.json")
    out = renders(project)
    record(out, True)
    assert "carries photographs of walls" in generate(project, out).stderr
    with_walls(project)                                  # taking `walls` out of render.yaml afterwards opens nothing
    assert "carries photographs of walls" in generate(project, out).stderr
    (out / "approach" / "approach-640.json").unlink()    # nor does losing the record: the picture itself is marked
    ws.mark_png(out / "approach" / "approach-640.png")
    assert "shows a photograph of a wall and stays on this PC" in generate(project, out).stderr
    with_walls(project, sidecar="../street/walls.json")
    assert "does not say" in generate(project, out).stderr
    assert nothing_sent(project)
    record(out, True)
    with_walls(project, sidecar="../street/walls.json", to_generator=True)
    done = generate(project, out)
    assert done.returncode == 0 and "wall photographs IN input.png" in done.stdout and list(project.rglob("fake-codex-calls.txt"))


def test_the_plain_render_goes_and_the_one_with_photographs_stays(project):
    sidecar(project.parent / "street")
    with_walls(project, sidecar="../street/walls.json")
    out = renders(project)
    record(out, False)
    done = generate(project, out, "--dry-run")
    assert done.returncode == 0, done.stderr
    assert "wall photographs not in input.png; the picture with them, approach-640-photos.png, stays on this PC" in done.stdout


def test_no_other_way_to_a_generator_is_open(project):
    """A marked picture handed over as a sheet, a site photo, a reference, a material's reference, a board picture or a scene."""
    sidecar(project.parent / "street")
    photo = project.parent / "street" / "shop.png"
    out = renders(project)
    for flag in ("--sheet", "--site"):
        assert "stays on this PC" in generate(project, out, flag, photo).stderr
    assert "stays on this PC" in generate(project, out, "--light", "view", "--reference", photo).stderr
    board = project / "board.json"
    board.write_text(json.dumps([{"id": "x", "en": "x", "size_m": 1, "kinds": [k for k in rp_kinds()], "image": str(photo)}]), encoding="utf-8")
    assert "stays on this PC" in generate(project, out, "--board", board).stderr
    jobs = project / "jobs.yaml"
    jobs.write_text(yaml.safe_dump({"photos": str(photo.parent), "jobs": [{"name": "a", "photo": "shop.png", "ratio": "3:2", "prompt": "a yard"}]}),
                    encoding="utf-8")
    assert "stays on this PC" in run_script("gen_photo_scenes.py", project, jobs).stderr
    spec = yaml.safe_load((project / "material_board.yaml").read_text(encoding="utf-8"))
    spec["materials"][0]["refs"] = [str(photo)]
    (project / "material_board.yaml").write_text(yaml.safe_dump(spec, allow_unicode=True), encoding="utf-8")
    assert "stays on this PC" in run_script("gen_material_board.py", project).stderr
    assert nothing_sent(project)


def rp_kinds():
    from render_rules import KINDS
    return KINDS
