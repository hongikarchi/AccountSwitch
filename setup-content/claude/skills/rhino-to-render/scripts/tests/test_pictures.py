"""The picture steps that run on this PC alone: the alignment check, the grade, the enlargement's crop and save."""
import numpy as np
import pytest
from PIL import Image, ImageDraw

import align_check
import gen_photo_scenes
import grade_still
import upscale_still
from conftest import run_script


def line_drawing(size=(600, 400), box=(180, 120, 430, 300), shift=(0, 0), scale=1.0):
    """A building's outline, black on white, and a picture of the same building: its box filled, on a plain ground."""
    w, h = size
    cx, cy = w / 2, h / 2
    x0, y0, x1, y1 = ((v - c) * scale + c + d for v, c, d in zip(box, (cx, cy, cx, cy), shift * 2))
    line = Image.new("L", size, 255)
    ImageDraw.Draw(line).rectangle((x0, y0, x1, y1), outline=0, width=2)
    picture = Image.new("RGB", size, (150, 170, 190))
    draw = ImageDraw.Draw(picture)
    draw.rectangle((0, y1, w, h), fill=(90, 110, 60))
    draw.rectangle((x0, y0, x1, y1), fill=(200, 195, 185))
    draw.rectangle((x0 + 30, y0 + 40, x1 - 30, y1 - 20), fill=(60, 70, 80))
    # A photograph is never flat, and the check ranks edges against the picture's own texture: soft mottling, fixed by a seed.
    mottle = Image.fromarray(np.random.default_rng(5).integers(0, 255, (h // 8, w // 8), dtype=np.uint8)).resize(size, Image.BICUBIC)
    soft = (np.asarray(mottle, np.float32)[..., None] - 127) * 0.06
    picture = Image.fromarray(np.clip(np.asarray(picture, np.float32) + soft, 0, 255).astype(np.uint8))
    return line, picture


def test_a_picture_that_stays_on_the_models_edges_passes_and_one_that_slid_or_grew_fails(tmp_path):
    line, same = line_drawing()
    line.save(tmp_path / "line.png")
    same.save(tmp_path / "same.png")
    fit = align_check.align(tmp_path / "line.png", tmp_path / "same.png")
    assert fit["pass"] is True and fit["scale"] == 1.0 and fit["dx"] == 0 and fit["dy"] == 0 and fit["score"] > 0.5
    line_drawing(shift=(12, 0))[1].save(tmp_path / "slid.png")
    slid = align_check.align(tmp_path / "line.png", tmp_path / "slid.png")
    assert slid["pass"] is False and slid["dx"] > 0.01
    line_drawing(scale=1.08)[1].save(tmp_path / "grown.png")
    grown = align_check.align(tmp_path / "line.png", tmp_path / "grown.png")
    assert grown["pass"] is False and grown["scale"] > 1.02
    Image.new("L", (600, 400), 255).save(tmp_path / "blank.png")
    assert align_check.align(tmp_path / "blank.png", tmp_path / "same.png") == {"pass": False, "reason": "no lines"}


def test_a_second_pass_is_laid_over_the_picture_it_started_from(tmp_path):
    _, before = line_drawing()
    before.save(tmp_path / "before.png")
    after = Image.eval(before, lambda v: int(v * 0.7))                              # the same picture under another light
    after.save(tmp_path / "after.png")
    assert align_check.align(tmp_path / "before.png", tmp_path / "after.png", picture_before=True)["pass"] is True


def test_the_grade_keeps_the_size_and_the_range_and_does_what_each_setting_says():
    rng = np.random.default_rng(3)
    ramp = np.linspace(0.15, 0.75, 96, dtype=np.float32)[None, :, None] * np.ones((64, 96, 3), np.float32)
    picture = np.clip(ramp + rng.normal(0, 0.01, ramp.shape).astype(np.float32), 0, 1)
    plain = dict.fromkeys(grade_still.DEFAULTS, 0.0)
    out = grade_still.grade(picture, {**plain, "keep_black": 1.0})
    assert out.shape == picture.shape and out.min() >= 0 and out.max() <= 1
    assert np.argmax(out.mean(axis=(0, 2))) > 80 and np.argmin(out.mean(axis=(0, 2))) < 16   # dark stays left, light stays right
    stretched = grade_still.grade(picture, plain)                                     # keep_black 0: the darkest 1 % goes to black
    assert stretched.min() < out.min() and stretched.min() < 0.03
    curved = grade_still.grade(picture, {**plain, "curve": 1.0})
    assert curved[:, :16].mean() < stretched[:, :16].mean() and curved[:, -16:].mean() > stretched[:, -16:].mean()
    dimmed = grade_still.grade(picture, {**plain, "vignette": 0.5})
    assert dimmed[0, 0].mean() < stretched[0, 0].mean() and dimmed[32, 48].mean() == pytest.approx(stretched[32, 48].mean(), abs=1e-3)
    warm = grade_still.grade(picture, {**plain, "warm": 1.0})
    assert warm[:, -8:, 0].mean() > warm[:, -8:, 2].mean() and warm[:, :8, 2].mean() > warm[:, :8, 0].mean()   # lights warm, shadows cool


def test_grade_settings_come_from_defaults_then_the_file_then_the_set_then_the_command(project):
    file = project / "render_grade.yaml"
    assert grade_still.settings(project / "none.yaml") == grade_still.DEFAULTS
    s = grade_still.settings(file)
    assert s["warm"] == 0.5 and s["min_white"] == 0.0
    snow = grade_still.settings(file, "snow", ["vignette=0.2"])
    assert (snow["warm"], snow["curve"], snow["keep_black"], snow["vignette"]) == (-0.3, 0.2, 0.35, 0.2)
    with pytest.raises(SystemExit, match="has no set dusk"):
        grade_still.settings(file, "dusk")
    with pytest.raises(SystemExit, match="unknown setting grain"):
        grade_still.settings(file, pairs=["grain=1"])


def test_grade_still_runs_from_any_folder_and_writes_a_tagged_picture_into_the_project(project, tmp_path):
    source = tmp_path / "take.png"
    Image.effect_noise((480, 320), 40).convert("RGB").save(source)
    out = project / "work" / "deliver" / "take_graded.jpg"
    done = run_script("grade_still.py", project, source, out, "--set", "snow", "warm=0.1", cwd=tmp_path)
    assert done.returncode == 0, done.stderr
    assert "480x320, set snow" in done.stdout
    with Image.open(out) as im:
        assert im.size == (480, 320) and im.format == "JPEG" and im.info.get("icc_profile") and round(im.info["dpi"][0]) == 300
    done = run_script("grade_still.py", project, source, out.with_suffix(".png"))
    assert done.returncode == 0 and Image.open(out.with_suffix(".png")).format == "PNG"
    done = run_script("grade_still.py", project, source, out, "glow=2")
    assert done.returncode != 0 and "unknown setting glow" in done.stderr


def test_the_enlargements_crop_and_save_need_no_torch(tmp_path):
    wide = Image.new("RGB", (1672, 941), (120, 130, 140))
    assert upscale_still.crop_to(wide, 3 / 2).size == (1412, 941)                  # the sides are cut, the height stays
    assert upscale_still.crop_to(Image.new("RGB", (1000, 1000)), 3 / 2).size == (1000, 667)
    noisy = Image.effect_noise((900, 600), 80).convert("RGB")
    quality, size = upscale_still.save_jpeg(noisy, tmp_path / "big.jpg", 10)
    assert quality == 92 and size == (tmp_path / "big.jpg").stat().st_size
    quality, size = upscale_still.save_jpeg(noisy, tmp_path / "small.jpg", 0.05)   # a limit it cannot meet: the lowest quality is kept
    assert quality == 80 and size > 0.05 * 1024 * 1024
    with Image.open(tmp_path / "big.jpg") as im:
        assert im.info.get("icc_profile") and round(im.info["dpi"][0]) == 300


def test_a_site_photo_is_cropped_to_the_box_then_to_the_ratio():
    photo = Image.new("RGB", (4000, 3000))
    assert gen_photo_scenes.crop(photo, "3:2", None).size == (4000, 2667)
    assert gen_photo_scenes.crop(photo, "1:1", None).size == (3000, 3000)
    assert gen_photo_scenes.crop(photo, "3:2", [0.0, 0.5, 0.5, 1.0]).size == (2000, 1333)
