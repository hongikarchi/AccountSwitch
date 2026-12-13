"""The host's part of a render: which model, its local copy, the views with their suns and looks, the commands. No Rhino, no Blender."""
import json
import os
import time

import pytest
import yaml

import r2r_project as rp
import render_rhino_views as rv
import render_rules as rr
from conftest import SCRIPTS, run_script

MODEL_VIEWS = {"approach": {"title": "approach", "eye": [-16.0, -24.0, 2.2], "target": [39.465, 59.197, 0.813], "lens": 35.0, "aspect": 1.5}}


def test_the_model_is_the_command_then_env_then_the_config(project, monkeypatch):
    monkeypatch.delenv("RENDER_MODEL", raising=False)
    p = rp.load_project(project)
    (project / "example.3dm").write_bytes(b"model")
    assert rv.pick_model(p, None) == project.resolve() / "example.3dm"          # `model` of render.yaml
    uploads = project.parent / "uploads"
    uploads.mkdir()
    for name, age in (("old.3dm", 300), ("new.3dm", 100), ("~new.3dm", 0), ("notes.txt", 0)):
        (uploads / name).write_bytes(b"x")
        os.utime(uploads / name, (time.time() - age,) * 2)
    (project / ".env").write_text(f"RENDER_MODEL={uploads}\n", encoding="utf-8")
    assert rv.pick_model(p, None).name == "new.3dm"                              # the folder's newest .3dm, not the lock copy
    assert rv.pick_model(p, str(uploads / "old.3dm")).name == "old.3dm"          # --model wins
    with pytest.raises(SystemExit, match="No model file"):
        rv.pick_model(p, "missing.3dm")
    (project / ".env").unlink()
    p.config.pop("model")
    with pytest.raises(SystemExit, match="No model"):
        rv.pick_model(p, None)


def test_the_copy_is_reused_while_the_source_keeps_its_size_and_time(project):
    src = project / "example.3dm"
    src.write_bytes(b"first")
    work = project / "work" / "example"
    assert rv.copy_model(src, work) is True
    assert (work / "model.3dm").read_bytes() == b"first" and json.loads((work / "source.json").read_text(encoding="utf-8"))["name"] == "example.3dm"
    assert rv.copy_model(src, work) is False
    src.write_bytes(b"second, longer")
    assert rv.copy_model(src, work) is True and (work / "model.3dm").read_bytes() == b"second, longer"
    assert src.read_bytes() == b"second, longer"                                 # the source is only ever read


def test_views_join_the_models_named_views_and_the_projects_cameras(project):
    p = rp.load_project(project)
    views = rv.all_views(p, MODEL_VIEWS)
    assert list(views) == ["approach", "aerial", "court"]
    approach = views["approach"]
    assert approach["eye"] == [-16.0, -24.0, 2.2] and approach["lens"] == 35.0   # a named view keeps the model's camera
    assert approach["sun"] == rp.site_sun(p, "10-20 15:30")
    aerial = views["aerial"]
    assert aerial["eye"] == [-60.0, -90.0, 35.0] and aerial["target"] == [0.0, 0.0, 2.0]   # the file's millimetres to metres
    assert aerial["look"]["sun_energy"] == 10.0 and aerial["look"]["z0"] == 0.0
    assert aerial["sun"] == rp.site_sun(p, "10-20 17:00")                          # the look's hour on the site's day
    court = views["court"]
    assert court["sun"] == [35, 220] and court["ground_eye"] == 1.6 and "look" not in court
    assert MODEL_VIEWS["approach"].get("sun") is None                             # the model's views are not changed in place


def test_a_camera_that_is_incomplete_or_asks_for_an_unknown_look_stops(project):
    p = rp.load_project(project)
    p.cameras.write_text("side: {eye: [0, 0, 0], lens: 35}\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="lacks eye, target or lens"):
        rv.all_views(p, MODEL_VIEWS)
    p.cameras.write_text("approach: {look: dawn}\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="asks for look dawn; render.yaml has low_sun"):
        rv.all_views(p, MODEL_VIEWS)
    p.cameras.write_text("approach: {look: low_sun}\n", encoding="utf-8")
    p.site.pop("day")
    with pytest.raises(SystemExit, match="site.day"):
        rv.all_views(p, MODEL_VIEWS)
    p.cameras.unlink()
    assert rv.all_views(p, MODEL_VIEWS) == MODEL_VIEWS                            # no cameras file: the model's views as they are


def test_the_board_lists_only_picked_textures_that_exist_and_are_in_use(project):
    p = rp.load_project(project)
    assert rv.material_board(p, p.work / "example") is None                       # no pictures yet
    (p.work / "materials").mkdir(parents=True)
    for name in ("wall_concrete-a.png", "court_gravel-a.png", "court_granite-b.png"):
        (p.work / "materials" / name).write_bytes(b"png")
    board = rv.material_board(p, p.work / "example")
    assert [m["id"] for m in board] == ["wall_concrete"]                          # gravel is a candidate (no kinds); granite's pick is a, not b
    assert board[0]["kinds"] == ["wall", "concrete", "mass"] and board[0]["relief"] == 0.35 and board[0]["size_m"] == 3.0
    assert board[0]["image"].endswith("wall_concrete-a.png")


def test_the_commands_point_at_the_scripts_beside_this_one_and_at_the_project(project):
    p = rp.load_project(project)
    work = p.work / "example"
    mesh = rv.mesh_command(p, work)
    assert mesh[:6] == ["uv", "run", "--no-project", "--python", "3.12", "--with"] and "rhinoinside" in mesh
    assert mesh[mesh.index("utf8") + 1] == str(SCRIPTS / "mesh_3dm_layers.py")
    assert mesh[-6:] == ["--terrain", "terrain", "--far", "far", "--materials", str(p.materials)] and str(work / "model.3dm") in mesh
    cmd = rv.render_command(p, work / "mesh", work / "views_all.json", work / "final", ["approach", "aerial"], 1920, 64, "3:2", True,
                            work / "material_board.json", None)
    assert cmd[0] == p.blender and cmd[1:5] == ["-b", "--factory-startup", "--python-exit-code", "1"]
    assert cmd[cmd.index("--python") + 1] == str(SCRIPTS / "render_views_3dm.py")
    rest = cmd[cmd.index("--") + 1:]
    assert rest[:3] == [str(work / "mesh"), str(work / "views_all.json"), str(work / "final")]
    options = dict(zip(rest[3::2], rest[4::2]))                                    # as the Blender script reads them
    assert options == {"--only": "approach,aerial", "--width": "1920", "--samples": "64", "--aspect": "3:2", "--passes": "all",
                       "--board": str(work / "material_board.json"), "--materials": str(p.materials), "--terrain": "terrain"}
    review = rv.render_command(p, work / "mesh", work / "views_all.json", work / "review", ["approach"], 960, 16, "view", False, None, None)
    assert "--aspect" not in review and "--passes" not in review and "--board" not in review


def test_a_dry_run_starts_nothing_and_writes_nothing(project):
    (project / "example.3dm").write_bytes(b"not a real model: a dry run never opens it")
    before = sorted(p.name for p in project.rglob("*"))
    done = run_script("render_rhino_views.py", project, "--dry-run", cwd=project.parent)
    assert done.returncode == 0, done.stderr
    assert "DRY RUN" in done.stdout and "mesh_3dm_layers.py" in done.stdout and "known after meshing" in done.stdout
    assert sorted(p.name for p in project.rglob("*")) == before
    # With meshes already there it goes on to the render command and, for --gen, to what would be sent.
    mesh = project / "work" / "example" / "mesh"
    mesh.mkdir(parents=True)
    (mesh / "views.json").write_text(json.dumps({"views": MODEL_VIEWS}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--final", "--gen", "2", "--dry-run", cwd=project.parent)
    assert done.returncode == 0, done.stderr
    assert "render_views_3dm.py" in done.stdout and "--passes all" in done.stdout and "gen_views_codex.py" in done.stdout
    assert "final renders are not there yet" in done.stdout
    assert not (project / "work" / "example" / "views_all.json").exists() and not (project / "ledger.csv").exists()


def test_asking_for_takes_without_final_renders_or_view_texts_stops(project):
    (project / "example.3dm").write_bytes(b"x")
    done = run_script("render_rhino_views.py", project, "--gen", "2")
    assert done.returncode != 0 and "--final" in done.stderr
    mesh = project / "work" / "example" / "mesh"
    mesh.mkdir(parents=True)
    (mesh / "views.json").write_text(json.dumps({"views": MODEL_VIEWS}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "aerial", "--final", "--gen", "1", "--dry-run")
    assert done.returncode != 0 and "no view text for aerial" in done.stderr
    done = run_script("render_rhino_views.py", project, "--views", "nowhere", "--dry-run")
    assert done.returncode != 0 and "no such view: nowhere" in done.stderr


def test_the_example_cameras_file_is_plain_yaml(project):
    cams = yaml.safe_load((project / "render_cameras.yaml").read_text(encoding="utf-8"))
    assert set(cams) == {"approach", "aerial", "court"} and cams["aerial"]["lens"] == 70


def test_the_meshes_are_made_again_when_a_rule_that_splits_them_by_colour_changes(project, monkeypatch):
    p = rp.load_project(project)
    work = p.work / "example"
    out = work / "mesh"
    out.mkdir(parents=True)
    (out / "layers.json").write_text("{}", encoding="utf-8")
    (out / "views.json").write_text("{}", encoding="utf-8")
    ran = []
    monkeypatch.setattr(rv.subprocess, "run", lambda *a, **k: ran.append(a) or (_ for _ in ()).throw(SystemExit("meshing started")))
    stamp = rr.mesh_stamp(rr.read_rules(p.materials))
    assert stamp                                                                   # the example has rules that take the object's colour
    (out / "colour_rules.json").write_text(json.dumps(stamp), encoding="utf-8")
    assert rv.mesh(p, work, fresh=False) == out and not ran                        # the same rules: the meshes are reused
    (out / "colour_rules.json").write_text("[]", encoding="utf-8")                 # meshes made before the colour rules
    with pytest.raises(SystemExit, match="meshing started"):
        rv.mesh(p, work, fresh=False)
