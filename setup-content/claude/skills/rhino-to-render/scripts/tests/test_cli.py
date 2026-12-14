"""Every script answers --help from any folder without starting Rhino, Blender or a generator; the example project and its
tiny model are made and read back with rhino3dm alone; nothing in the skill still points at the place it was ported from."""
import re

import pytest
import rhino3dm
import yaml

import make_example
import r2r_project as rp
from conftest import SCRIPTS, SKILL, run_script

COMMANDS = ["render_rhino_views.py", "mesh_3dm_layers.py", "render_views_3dm.py", "gen_material_board.py", "gen_views_codex.py", "gen_photo_scenes.py",
            "align_check.py", "upscale_still.py", "grade_still.py", "make_example.py"]
MODULES = ["r2r_project.py", "codex_image.py", "render_rules.py", "render_board.py", "ortho_sidecar.py", "render_ortho.py", "wall_sidecar.py",
           "render_walls.py"]


@pytest.mark.parametrize("name", COMMANDS)
def test_help_works_from_another_folder_and_starts_nothing(name, tmp_path):
    done = run_script(name, "--help", cwd=tmp_path)
    assert done.returncode == 0, done.stderr
    assert name in done.stdout and "uv run" in done.stdout or name == "render_views_3dm.py" and "blender" in done.stdout.lower()
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize("name", ["mesh_3dm_layers.py", "render_views_3dm.py", "align_check.py", "make_example.py"])
def test_a_script_started_without_its_arguments_says_how_and_fails(name, tmp_path):
    done = run_script(name, cwd=tmp_path)
    assert done.returncode == 2 and "uv run" in (done.stdout + done.stderr) or "blender" in done.stdout.lower()


def test_the_scripts_folder_holds_exactly_the_commands_and_modules_named_here():
    assert sorted(p.name for p in SCRIPTS.glob("*.py")) == sorted(COMMANDS + MODULES)


def test_the_example_project_is_made_outside_the_skill_and_loads(tmp_path):
    done = run_script("make_example.py", SKILL / "scratch")
    assert done.returncode != 0 and "Not inside the skill" in done.stderr and not (SKILL / "scratch").exists()
    out = tmp_path / "example"
    done = run_script("make_example.py", out)
    assert done.returncode == 0, done.stderr
    assert sorted(p.name for p in out.iterdir()) == ["example.3dm", "material_board.yaml", "prompts", "render.yaml", "render_cameras.yaml", "render_grade.yaml",
                                                      "render_materials.yaml"]
    project = rp.load_project(out)
    assert project.path(project.config["model"]) == out / "example.3dm"
    assert run_script("make_example.py", out).returncode != 0                        # not into a folder that has files


def test_the_tiny_model_reads_back_with_rhino3dm_alone(tmp_path):
    path = make_example.write_model(tmp_path / "example.3dm")
    model = rhino3dm.File3dm.Read(str(path))
    assert model.Settings.ModelUnitSystem == rhino3dm.UnitSystem.Millimeters
    layers = [model.Layers[i].FullPath for i in range(model.Layers.Count)]
    assert layers == [full for full, _ in make_example.LAYERS]                       # child layers under their parents
    kinds = {}
    for obj in model.Objects:
        kinds.setdefault(layers[obj.Attributes.LayerIndex], []).append(type(obj.Geometry).__name__)
    assert kinds == {"terrain": ["Mesh"], "building::wall": ["Brep"], "building::glass": ["Brep"], "building::roof": ["Extrusion"],
                     "site::court": ["Brep"], "site::trees": ["Mesh"] * 5, "site::figures": ["Brep"],
                     "site::colour::painted": ["Brep"] * 2, "site::colour::banner": ["Brep"], "site::colour::tagged": ["Brep"],
                     "site::colour::tinted": ["Brep"]}
    # The boxes whose base colour comes from the model: their own display colours, and a colour in the user text `colour`.
    painted = [o.Attributes for o in model.Objects if layers[o.Attributes.LayerIndex] in ("site::colour::painted", "site::colour::tinted")]
    assert all(a.ColorSource == rhino3dm.ObjectColorSource.ColorFromObject for a in painted)
    assert [tuple(a.ObjectColor[:3]) for a in painted] == [(200, 40, 40), (120, 60, 170), (60, 170, 90)]
    tagged = next(o.Attributes for o in model.Objects if layers[o.Attributes.LayerIndex] == "site::colour::tagged")
    assert tagged.GetUserString("colour") == "40,90,220"
    ground = next(o.Geometry for o in model.Objects if layers[o.Attributes.LayerIndex] == "terrain")
    box = ground.GetBoundingBox(True)
    assert (box.Min.X, box.Max.X) == (-30000.0, 30000.0) and abs(box.Min.Z) < 1e-6 and ground.Faces.Count == 400
    # The named view, as mesh_3dm_layers.py reads it inside Rhino: a perspective camera, Rhino's 35 mm lens length, its ratio.
    assert model.NamedViews.Count == 1
    view = model.NamedViews[0]
    vp = view.Viewport
    assert view.Name == "approach" and vp.IsPerspectiveProjection
    assert (vp.CameraLocation.X, vp.CameraLocation.Y, vp.CameraLocation.Z) == (-16000.0, -24000.0, 2200.0)
    assert vp.Camera35mmLensLength == pytest.approx(35.0, abs=1e-6)
    ok, left, right, bottom, top, near, far = vp.GetFrustum()
    assert ok and (right - left) / (top - bottom) == pytest.approx(1.5)
    d = vp.CameraDirection
    assert d.X / d.Y == pytest.approx(16 / 24) and d.Z < 0                            # toward the pavilion, a little down


def test_the_example_configs_are_valid_and_name_only_what_the_code_knows():
    config = yaml.safe_load((SKILL / "config.example" / "render.yaml").read_text(encoding="utf-8"))
    assert config["confidential"] is False and set(config) == {"confidential", "model", "blender", "site", "terrain", "looks"}
    board = yaml.safe_load((SKILL / "config.example" / "material_board.yaml").read_text(encoding="utf-8"))["materials"]
    import render_rules
    keys = {entry[0] for entry in render_rules.KINDS.values()}
    for m in board:
        assert {"id", "name", "use", "en", "kinds", "size_m", "prompt"} <= set(m) and set(m["kinds"]) <= keys and len(m["en"]) <= 36
    import grade_still
    grade = yaml.safe_load((SKILL / "config.example" / "render_grade.yaml").read_text(encoding="utf-8"))
    assert all(set(values) <= set(grade_still.DEFAULTS) for values in grade.values())


def test_nothing_points_back_at_where_the_code_came_from_and_every_file_is_text():
    for path in SKILL.rglob("*"):
        if not path.is_file() or "__pycache__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")                                        # the bundle carries UTF-8 text only
        if path.name == "test_cli.py":
            continue
        assert not re.search(r"archfilm|ARCHFILM|scripts/film|docs/SPEC|docs/LOOK|ADR-0|PORTING|SOURCES\.md|projects/<", text), path
        assert not re.search(r"golf|fairway|polyhaven|Poly Haven", text, re.I), path
        assert "\r" not in text, path
