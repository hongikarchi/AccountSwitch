"""The project's side of this skill, for every host script: the project's config, where its results go, the switch that keeps
everything on this PC, values kept out of git, the sun over the site, and the ledger (SKILL.md, Project values).

A project keeps one folder for this skill, any folder its SKILLS.md names, with `render.yaml` in it (form: config.example/).
Every script takes that folder (or the file) as its first argument. The other config files and the view texts sit beside
`render.yaml`; results go to its `work` folder and its `ledger`, by default beside it. Nothing is ever written into the
skill's own folder: a run whose config, work folder or ledger lies there stops."""
import csv
import datetime as dt
import math
import os
import pathlib
import shutil
import sys

import yaml

from ortho_sidecar import SidecarError, read_sidecar
from wall_sidecar import marked, read_walls

SKILL = pathlib.Path(__file__).resolve().parents[1]
SCRIPTS = SKILL / "scripts"
CONFIG = "render.yaml"
LEDGER_FIELDS = ["shot_id", "stage", "take", "route", "model", "model_version", "seed", "prompt_id", "input_hash", "duration_s", "credits", "usd",
                 "started_at", "finished_at", "person_minutes", "result", "fail_reason", "selected"]
BLENDER = "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe"


class Project:
    """One project's values. `base` is the folder of render.yaml; every other path is given relative to it."""

    def __init__(self, path):
        path = pathlib.Path(path).resolve()
        self.file = path / CONFIG if path.is_dir() else path
        if not self.file.is_file():
            sys.exit(f"No {CONFIG} at {path}: give the project's render folder (its SKILLS.md names it; form: config.example/)")
        self.base = self.file.parent
        self.config = yaml.safe_load(self.file.read_text(encoding="utf-8")) or {}
        if not isinstance(self.config, dict):
            sys.exit(f"{self.file}: expected keys and values")
        self.work = self.path(self.config.get("work") or "work")
        self.ledger = self.path(self.config.get("ledger") or "ledger.csv")
        for what, place in (("config", self.base), ("work folder", self.work), ("ledger", self.ledger)):
            if place == SKILL or SKILL in place.parents:
                sys.exit(f"The project's {what} lies inside the skill's folder ({place}): a project keeps its own folder")
        self.site = self.config.get("site") or {}
        self.looks = self.config.get("looks") or {}
        self.terrain = self.config.get("terrain") or {}
        self.cameras = self.base / "render_cameras.yaml"
        self.materials = self.base / "render_materials.yaml"
        self.board = self.base / "material_board.yaml"
        self.grade = self.base / "render_grade.yaml"
        self.prompts = self.base / "prompts"

    def path(self, value):
        """A path of the config: as it is when absolute, else from the folder of render.yaml."""
        p = pathlib.Path(str(value)).expanduser()
        return (p if p.is_absolute() else self.base / p).resolve()

    @property
    def confidential(self):
        return bool(self.config.get("confidential"))

    @property
    def blender(self):
        return str(self.config.get("blender") or BLENDER)

    def ortho(self):
        """The orthophoto for the terrain (`ortho` of render.yaml), or None. The sidecar is read and checked here, so a run stops
        before Rhino or Blender starts when it or its picture is missing; `to_generator` is True only when the config says
        exactly `true`."""
        value = self.config.get("ortho")
        if value is None:
            return None
        if not isinstance(value, dict) or not value.get("sidecar"):
            sys.exit(f"{self.file.name}: ortho needs `sidecar: <path of ortho.json>` (form: config.example/render.yaml)")
        send = value.get("to_generator", False)
        if not isinstance(send, bool):
            sys.exit(f"{self.file.name}: ortho.to_generator is true or false, not {send!r}")
        try:
            side = read_sidecar(self.path(value["sidecar"]))
        except SidecarError as error:
            sys.exit(f"{self.file.name}: ortho: {error}. Give the path of the ortho.json that site-to-rhino wrote, with its picture beside it, "
                     "or remove `ortho`")
        return dict(side, to_generator=send)

    def ortho_to_generator(self):
        """Whether render.yaml lets the orthophoto into the pictures the generator steps send. Reads only the switch."""
        value = self.config.get("ortho")
        return isinstance(value, dict) and value.get("to_generator") is True

    def walls(self):
        """The photographs on walls (`walls` of render.yaml), or None: read and checked here, before Rhino or Blender starts.
        `to_generator` is True only when the config says exactly `true`."""
        value = self.config.get("walls")
        if value is None:
            return None
        if not isinstance(value, dict) or not value.get("sidecar"):
            sys.exit(f"{self.file.name}: walls needs `sidecar: <path of walls.json>` (form: config.example/render.yaml)")
        send = value.get("to_generator", False)
        if not isinstance(send, bool):
            sys.exit(f"{self.file.name}: walls.to_generator is true or false, not {send!r}")
        try:
            side = read_walls(self.path(value["sidecar"]))
        except SidecarError as error:
            sys.exit(f"{self.file.name}: walls: {error}. Give the path of the walls.json that photo-to-rhino wrote, or remove `walls`")
        return dict(side, to_generator=send)

    def walls_to_generator(self):
        """Whether render.yaml lets photographs of walls into what the generator steps send. Reads only the switch."""
        value = self.config.get("walls")
        return isinstance(value, dict) and value.get("to_generator") is True

    def codex(self):
        """The generator's command as a list: `generator.command` of render.yaml (the program's path, or a list of the program
        and its first arguments), else the Codex CLI on PATH."""
        command = (self.config.get("generator") or {}).get("command")
        if not command:
            return [shutil.which("codex") or "codex"]
        return [str(c) for c in command] if isinstance(command, list) else [str(command)]


def load_project(path):
    return Project(path)


def check_outbound(project, dry_run=False):
    """A confidential project sends nothing to a generator: the run stops here. A dry run sends nothing, so it goes on and says so."""
    if not project.confidential:
        return
    if not dry_run:
        sys.exit(f"This project is confidential ({project.file.name}: confidential: true): nothing leaves this PC, so no generator is "
                 "called. Only the user lifts it, in that file.")
    print(f"NOTE: {project.file.name} says confidential: true, so a real run would stop here and send nothing.", flush=True)


def picture_to_send(project, path):
    """The path, when a generator step may open this picture to send it. A picture that carries the mark of a wall photograph
    (wall_sidecar.py) stops the run unless render.yaml allows it. Every picture a generator step attaches comes through here."""
    if marked(path) and not project.walls_to_generator():
        sys.exit(f"{pathlib.Path(path).name} shows a photograph of a wall and stays on this PC: {project.file.name} does not say "
                 "walls.to_generator: true. Take the picture rendered without it, or set that when the photographs may leave the office")
    return path


def env_value(project, name, default=None):
    """A value kept out of git: from `.env` beside render.yaml (a line `NAME=value`), else from the process environment, else
    `default`. It is never printed."""
    env_file = project.base / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.startswith(f"{name}="):
                return line.split("=", 1)[1].strip().strip('"')
    return os.environ.get(name) or default


def sun_position(date_str, clock, lat, lon, tz_hours):
    """Sun azimuth (clockwise from north) and elevation in degrees for a date, a clock time of the zone UTC+tz_hours and a
    place. NOAA's low-accuracy equations."""
    d = dt.date.fromisoformat(str(date_str))
    h, m = (int(v) for v in clock.split(":"))
    doy = d.timetuple().tm_yday
    g = 2 * math.pi / 365 * (doy - 1 + (h + m / 60 - 12) / 24)
    eqt = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                    - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g)
            - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g)
            - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    tst = h * 60 + m + eqt + 4 * lon - 60 * tz_hours
    ha = math.radians(tst / 4 - 180)
    la = math.radians(lat)
    cz = math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha)
    el = math.asin(max(-1, min(1, cz)))
    az = math.atan2(-math.sin(ha) * math.cos(decl),
                    math.cos(la) * math.sin(decl) - math.sin(la) * math.cos(decl) * math.cos(ha))
    return math.degrees(az) % 360, math.degrees(el)


def site_sun(project, when):
    """[elevation, azimuth] of the sun over the project's site at `when`: "MM-DD HH:MM" (the year is `site.year`, else this
    year) or "YYYY-MM-DD HH:MM". Needs site.lat, site.lon and site.tz_hours in render.yaml."""
    missing = [k for k in ("lat", "lon", "tz_hours") if project.site.get(k) is None]
    if missing:
        sys.exit(f"{project.file.name}: a view with a time or a look needs site.{', site.'.join(missing)}")
    day, clock = str(when).split()
    if day.count("-") == 1:
        day = f"{project.site.get('year') or dt.date.today().year}-{day}"
    azimuth, elevation = sun_position(day, clock, float(project.site["lat"]), float(project.site["lon"]), float(project.site["tz_hours"]))
    return [round(elevation, 1), round(azimuth, 1)]


def ledger_add(project, row):
    """One row a generated picture, a failed call too. A new ledger starts with its header."""
    new = not project.ledger.exists()
    project.ledger.parent.mkdir(parents=True, exist_ok=True)
    with project.ledger.open("a", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, LEDGER_FIELDS)
        if new:
            writer.writeheader()
        writer.writerow({**dict.fromkeys(LEDGER_FIELDS, ""), **row})


def codex_row(subject, take, prompt_id, digest, started, finished, size, code, note=""):
    """The ledger row of one picture asked of the Codex CLI's image generation: inside its subscription, so 0 credits."""
    return {"shot_id": subject, "stage": "still", "take": take, "route": "codex", "model": "codex image_gen", "prompt_id": prompt_id,
            "input_hash": digest, "duration_s": 0, "credits": 0, "usd": 0, "started_at": started, "finished_at": finished,
            "result": "ok" if size else f"fail exit {code}", "fail_reason": note}


def now():
    return dt.datetime.now().isoformat(timespec="seconds")
