"""Shared fixtures: a made-up project folder copied from config.example, and a stand-in for the generator's program.

No test starts Rhino or Blender or calls a real generator. The stand-in is a small Python script that writes a picture where
the Codex CLI would, so the save-and-ledger path is proved without anything leaving this PC."""
import pathlib
import shutil
import subprocess
import sys

import pytest
import yaml

SKILL = pathlib.Path(__file__).resolve().parents[2]
SCRIPTS = SKILL / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.dont_write_bytecode = True

FAKE_CODEX = '''"""Stands in for `codex exec ... -C <folder> "<request>" -i <picture> ...`: writes the picture the request names."""
import pathlib, re, sys
from PIL import Image
args = sys.argv[1:]
folder = pathlib.Path(args[args.index("-C") + 1])
ask = args[args.index("-C") + 2]
attached = [args[i + 1] for i, a in enumerate(args) if a == "-i"]
(folder / "fake-codex-calls.txt").open("a", encoding="utf-8").write(repr(attached) + "\\n")
if "REFUSE" in ask:
    sys.exit(3)
name = re.search(r"current folder as (\\S+)\\.png", ask).group(1)
size = (300, 200) if "landscape" in ask else (320, 256)
source = folder / "input.png"
image = Image.open(source).convert("RGB").resize(size) if source.exists() else Image.new("RGB", size, (150, 140, 120))
image.save(folder / f"{name}.png")
print("saved", name, size)
'''


@pytest.fixture
def project(tmp_path):
    """The example config as a project folder, with the stand-in generator and no model."""
    base = tmp_path / "proj" / "render"
    shutil.copytree(SKILL / "config.example", base)
    fake = tmp_path / "fake_codex.py"
    fake.write_text(FAKE_CODEX, encoding="utf-8")
    config = yaml.safe_load((base / "render.yaml").read_text(encoding="utf-8"))
    config["generator"] = {"command": [sys.executable, str(fake)]}
    (base / "render.yaml").write_text(yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return base


def run_script(name, *args, cwd=None):
    """A script of the skill, started as a person would start it (from any folder), with this Python."""
    return subprocess.run([sys.executable, "-X", "utf8", "-B", str(SCRIPTS / name), *[str(a) for a in args]], capture_output=True, text=True,
                          encoding="utf-8", cwd=cwd)
