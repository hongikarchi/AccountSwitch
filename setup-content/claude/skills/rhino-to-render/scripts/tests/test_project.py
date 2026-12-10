"""The project's side: config, the confidential switch, values out of git, the sun, the ledger.

    uv run --no-project --with pillow --with numpy --with pyyaml --with scipy --with rhino3dm --with pytest python -X utf8 -B -m pytest -q -p no:cacheprovider "<skill dir>/scripts/tests"
"""
import csv
import shutil

import pytest
import yaml

import r2r_project as rp
from conftest import SKILL


def test_a_folder_or_its_file_loads_the_same_project(project):
    a, b = rp.load_project(project), rp.load_project(project / "render.yaml")
    assert a.base == b.base == project.resolve()
    assert a.work == project.resolve() / "work" and a.ledger == project.resolve() / "ledger.csv"
    assert a.cameras.name == "render_cameras.yaml" and a.prompts == project.resolve() / "prompts"
    assert a.site["lat"] == 37.0 and "low_sun" in a.looks and a.terrain["layers"] == ["terrain"]
    assert a.confidential is False


def test_work_and_ledger_can_be_named_elsewhere(project, tmp_path):
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    config.update({"work": "../out/renders", "ledger": str(tmp_path / "books" / "ledger.csv")})
    (project / "render.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    p = rp.load_project(project)
    assert p.work == (project.parent / "out" / "renders").resolve()
    assert p.ledger == tmp_path / "books" / "ledger.csv"


def test_no_config_stops_with_where_to_look(tmp_path):
    with pytest.raises(SystemExit, match="render.yaml"):
        rp.load_project(tmp_path)


def test_nothing_is_ever_written_into_the_skill_folder(project):
    with pytest.raises(SystemExit, match="inside the skill"):
        rp.load_project(SKILL / "config.example")   # the example itself is not a project
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    for key, value in (("work", SKILL / "work"), ("ledger", SKILL / "scripts" / "ledger.csv")):
        (project / "render.yaml").write_text(yaml.safe_dump({**config, key: str(value)}), encoding="utf-8")
        with pytest.raises(SystemExit, match="inside the skill"):
            rp.load_project(project)


def test_a_confidential_project_stops_a_generator_run_and_a_dry_run_says_so(project, capsys):
    config = yaml.safe_load((project / "render.yaml").read_text(encoding="utf-8"))
    (project / "render.yaml").write_text(yaml.safe_dump({**config, "confidential": True}), encoding="utf-8")
    p = rp.load_project(project)
    with pytest.raises(SystemExit, match="confidential"):
        rp.check_outbound(p)
    rp.check_outbound(p, dry_run=True)
    assert "a real run would stop here" in capsys.readouterr().out
    rp.check_outbound(rp.load_project(shutil.copytree(SKILL / "config.example", project.parent / "open")))   # not confidential: goes on


def test_env_value_reads_the_projects_env_file_first_and_never_needs_it(project, monkeypatch):
    p = rp.load_project(project)
    monkeypatch.delenv("RENDER_MODEL", raising=False)
    assert rp.env_value(p, "RENDER_MODEL") is None
    monkeypatch.setenv("RENDER_MODEL", "from-environment")
    assert rp.env_value(p, "RENDER_MODEL") == "from-environment"
    (project / ".env").write_text('OTHER=1\nRENDER_MODEL="//server/share/models"\n', encoding="utf-8")
    assert rp.env_value(p, "RENDER_MODEL") == "//server/share/models"


def test_sun_position_at_known_moments():
    # Equinox, solar noon on the zone's own meridian at the equator: the sun is overhead.
    _, el = rp.sun_position("2026-03-20", "12:07", 0.0, 0.0, 0.0)
    assert el > 89.0
    # Mid-latitude, the zone's meridian, near the equinox: due south at noon, elevation about 90 - latitude.
    az, el = rp.sun_position("2026-03-20", "12:07", 37.0, 135.0, 9.0)
    assert az == pytest.approx(180.0, abs=1.5) and el == pytest.approx(53.0, abs=1.0)
    # Summer and winter noon differ by twice the axial tilt.
    _, summer = rp.sun_position("2026-06-21", "12:00", 37.0, 135.0, 9.0)
    _, winter = rp.sun_position("2026-12-21", "12:00", 37.0, 135.0, 9.0)
    assert summer - winter == pytest.approx(46.9, abs=1.0)
    # Afternoon: the sun is in the west and lower; after sunset it is below the horizon.
    az, el = rp.sun_position("2026-10-20", "16:20", 37.0, 128.0, 9.0)
    assert 225 < az < 260 and 10 < el < 25
    assert rp.sun_position("2026-10-20", "21:00", 37.0, 128.0, 9.0)[1] < 0
    # The same clock time in a zone one hour ahead is an hour earlier in the sky.
    assert rp.sun_position("2026-10-20", "16:20", 37.0, 128.0, 10.0)[1] > el


def test_site_sun_takes_the_year_and_zone_from_the_project(project):
    p = rp.load_project(project)
    elevation, azimuth = rp.site_sun(p, "10-20 16:20")
    az, el = rp.sun_position("2026-10-20", "16:20", 37.0, 128.0, 9.0)
    assert (elevation, azimuth) == (round(el, 1), round(az, 1))
    assert rp.site_sun(p, "2031-06-21 12:00") != rp.site_sun(p, "06-21 09:00")
    p.site.pop("tz_hours")
    with pytest.raises(SystemExit, match="site.tz_hours"):
        rp.site_sun(p, "10-20 16:20")


def test_the_ledger_starts_with_its_header_and_gets_one_row_a_picture(project):
    p = rp.load_project(project)
    rp.ledger_add(p, rp.codex_row("approach", "approach-a1", "approach.md", "abc123", "2026-01-01T10:00:00", "2026-01-01T10:01:00", (1536, 1024), 0))
    rp.ledger_add(p, rp.codex_row("material/wall", "wall-a", "material_board.yaml", "", "t0", "t1", None, 1, "moved: scale 1.05"))
    rows = list(csv.reader(p.ledger.open(encoding="utf-8", newline="")))
    assert rows[0] == rp.LEDGER_FIELDS and len(rows) == 3 and all(len(r) == len(rp.LEDGER_FIELDS) for r in rows)
    first, second = (dict(zip(rows[0], r)) for r in rows[1:])
    assert first["take"] == "approach-a1" and first["result"] == "ok" and first["route"] == "codex" and first["credits"] == "0"
    assert second["result"] == "fail exit 1" and second["fail_reason"] == "moved: scale 1.05" and second["shot_id"] == "material/wall"


def test_the_generators_program_comes_from_the_project_or_the_path(project):
    p = rp.load_project(project)
    assert len(p.codex()) == 2 and p.codex()[1].endswith("fake_codex.py")
    p.config["generator"] = {"command": "tools/codex.cmd"}
    assert p.codex() == ["tools/codex.cmd"]
    p.config.pop("generator")
    assert len(p.codex()) == 1 and "codex" in p.codex()[0].lower()
