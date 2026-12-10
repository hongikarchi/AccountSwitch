"""The orthophoto on the terrain: the sidecar is read and refused as it should be, a run stops in plain words when something
is missing, the render command carries it, and no generator step gets it unless render.yaml says so. No Rhino, no Blender:
blender_ortho_check.py beside this file proves the picture's place in real renders."""
import json

import pytest
import yaml
from PIL import Image

import ortho_sidecar as osc
import r2r_project as rp
import render_rhino_views as rv
from conftest import run_script
from test_generators import renders
from test_views import MODEL_VIEWS

UV = {"a": 0.004, "b": 0.0002, "c": 0.5, "d": -0.0002, "e": 0.004, "f": 0.5}


def sidecar(folder, **change):
    """A made-up sidecar with a tiny picture beside it."""
    folder.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (8, 8), (90, 120, 60)).save(folder / "ortho.jpg")
    side = {"format": "site-to-rhino/ortho", "version": 1, "image": "ortho.jpg", "width": 8, "height": 8, "layer": "site-to-rhino::terrain",
            "units": "m", "uv": dict(UV)}
    side.update(change)
    (folder / "ortho.json").write_text(json.dumps(side), encoding="utf-8")
    return folder / "ortho.json"


def with_ortho(project, **ortho):
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    config["ortho"] = ortho
    (project / "render.yaml").write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")


def test_a_good_sidecar_reads_and_its_numbers_place_a_point(tmp_path):
    side = osc.read_sidecar(sidecar(tmp_path / "site"))
    assert side["layer"] == "site-to-rhino::terrain" and side["uv"] == UV and side["image"].endswith("ortho.jpg")
    assert osc.uv_at(side["uv"], 100.0, 50.0) == pytest.approx((0.4 + 0.01 + 0.5, -0.02 + 0.2 + 0.5))


@pytest.mark.parametrize("change, words", [
    ({"format": "other/ortho"}, "reads only site-to-rhino/ortho version 1"),
    ({"version": 2}, "reads only site-to-rhino/ortho version 1"),
    ({"units": "mm"}, "in metres"),
    ({"uv": {"a": 1, "b": 0, "c": 0, "d": 0, "e": 1}}, "six numbers"),
    ({"layer": ""}, "names no layer"),
    ({"image": "gone.jpg"}, "is not beside it"),
])
def test_another_format_or_version_or_a_missing_part_is_refused(tmp_path, change, words):
    with pytest.raises(osc.SidecarError, match=words):
        osc.read_sidecar(sidecar(tmp_path / "site", **change))


def test_the_layer_matches_with_or_without_an_objects_own_material():
    assert osc.on_layer("site-to-rhino::terrain", "site-to-rhino::terrain")
    assert osc.on_layer("site-to-rhino::terrain@site-to-rhino ortho", "site-to-rhino::terrain")
    assert not osc.on_layer("site-to-rhino::terrain-old", "site-to-rhino::terrain")
    assert not osc.on_layer("site-to-rhino", "site-to-rhino::terrain")


def test_the_project_reads_ortho_and_keeps_it_from_the_generator_by_default(project):
    assert rp.load_project(project).ortho() is None
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    p = rp.load_project(project)
    assert p.ortho()["to_generator"] is False and not p.ortho_to_generator()
    with_ortho(project, sidecar="../site/ortho.json", to_generator=True)
    p = rp.load_project(project)
    assert p.ortho()["to_generator"] is True and p.ortho_to_generator()


@pytest.mark.parametrize("ortho, words", [
    ({"sidecar": "../nowhere/ortho.json"}, "no orthophoto sidecar"),
    ({}, "ortho needs `sidecar"),
    ({"sidecar": "../site/ortho.json", "to_generator": "yes please"}, "true or false"),
])
def test_a_missing_sidecar_or_a_loose_switch_stops_in_plain_words(project, ortho, words):
    sidecar(project.parent / "site")
    with_ortho(project, **ortho)
    with pytest.raises(SystemExit, match=words):
        rp.load_project(project).ortho()


def test_a_missing_picture_stops_the_run_before_anything_starts(project):
    sidecar(project.parent / "site")
    (project.parent / "site" / "ortho.jpg").unlink()
    with_ortho(project, sidecar="../site/ortho.json")
    (project / "example.3dm").write_bytes(b"x")
    done = run_script("render_rhino_views.py", project, "--dry-run")
    assert done.returncode != 0 and "ortho.jpg" in done.stderr and "is not beside it" in done.stderr


def test_the_render_command_carries_the_sidecar_and_sends_only_when_allowed(project):
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    p = rp.load_project(project)
    work = p.work / "example"
    args = (p, work / "mesh", work / "views_all.json", work / "final", ["approach"], 1920, 64, "3:2", True, None, None)
    cmd = rv.render_command(*args, p.ortho())
    rest = cmd[cmd.index("--") + 1:]
    options = dict(zip(rest[3::2], rest[4::2]))                                    # as the Blender script reads them
    assert options["--ortho"] == str((project.parent / "site" / "ortho.json").resolve()) and "--ortho-send" not in options
    assert "--ortho" not in rv.render_command(*args)
    with_ortho(project, sidecar="../site/ortho.json", to_generator=True)
    p = rp.load_project(project)
    cmd = rv.render_command(*((p,) + args[1:]), p.ortho())
    assert cmd[cmd.index("--ortho-send") + 1] == "yes"


def test_a_layer_without_an_object_stops(project):
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    ortho = rp.load_project(project).ortho()
    mesh = project / "work" / "example" / "mesh"
    mesh.mkdir(parents=True)
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": "terrain"}, "001": {"layer": "building::wall"}}), encoding="utf-8")
    with pytest.raises(SystemExit, match="no visible object there"):
        rv.check_ortho(ortho, mesh)
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": "site-to-rhino::terrain@site-to-rhino ortho"}}), encoding="utf-8")
    rv.check_ortho(ortho, mesh)


def test_the_dry_run_says_where_the_orthophoto_goes(project):
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    (project / "example.3dm").write_bytes(b"x")
    done = run_script("render_rhino_views.py", project, "--final", "--dry-run")   # before any meshing too
    assert done.returncode == 0 and "known after meshing" in done.stdout and "only in <view>-1920-ortho.png" in done.stdout
    mesh = project / "work" / "example" / "mesh"
    mesh.mkdir(parents=True)
    (mesh / "views.json").write_text(json.dumps({"views": MODEL_VIEWS}), encoding="utf-8")
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": "site-to-rhino::terrain"}}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--dry-run")
    assert done.returncode == 0, done.stderr
    assert "in the review renders (<view>-960.png), which no generator step sends" in done.stdout
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--final", "--gen", "1", "--dry-run")
    assert done.returncode == 0, done.stderr
    assert "only in <view>-1920-ortho.png, kept on this PC" in done.stdout and "rendered without it" in done.stdout
    assert "--ortho " in done.stdout and "--ortho-send" not in done.stdout
    with_ortho(project, sidecar="../site/ortho.json", to_generator=True)
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--final", "--dry-run")
    assert "IN <view>-1920.png, the picture the generator steps send" in done.stdout and "--ortho-send yes" in done.stdout
    (mesh / "layers.json").write_text(json.dumps({"000": {"layer": "terrain"}}), encoding="utf-8")
    done = run_script("render_rhino_views.py", project, "--views", "approach", "--dry-run")
    assert done.returncode != 0 and "no visible object there" in done.stderr


def record(out, vid, width, carried):
    (out / vid / f"{vid}-{width}.json").write_text(json.dumps(
        {"picture": f"{vid}-{width}.png", "orthophoto": carried, "orthophoto_picture": f"{vid}-{width}.png" if carried else f"{vid}-{width}-ortho.png"}),
        encoding="utf-8")


def test_the_generator_dry_run_shows_the_render_it_sends_is_plain(project):
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    out = renders(project)
    record(out, "approach", 640, False)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--dry-run")
    assert done.returncode == 0, done.stderr
    assert "approach: orthophoto not in input.png: the terrain is the plain render; the picture with it, approach-640-ortho.png, stays on this PC" in done.stdout


def test_a_render_that_carries_the_orthophoto_never_reaches_the_generator_unless_allowed(project):
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    out = renders(project)
    record(out, "approach", 640, True)
    for extra in ([], ["--dry-run"]):
        done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", *extra)
        assert done.returncode != 0 and "carries the orthophoto" in done.stderr and "ortho.to_generator: true" in done.stderr
    assert not (out / "approach" / "codex").exists() and not (project / "ledger.csv").exists()
    with_ortho(project, sidecar="../site/ortho.json", to_generator=True)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--dry-run")
    assert done.returncode == 0 and "orthophoto IN input.png: it is sent" in done.stdout


def test_a_render_with_no_record_is_refused_while_the_project_names_an_orthophoto(project):
    out = renders(project)
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--dry-run")
    assert done.returncode == 0 and "orthophoto not in input.png (the project names none)" in done.stdout
    sidecar(project.parent / "site")
    with_ortho(project, sidecar="../site/ortho.json")
    done = run_script("gen_views_codex.py", project, out, "approach", "--width", "640", "--count", "1", "--dry-run")
    assert done.returncode != 0 and "approach-640.json is missing" in done.stderr
