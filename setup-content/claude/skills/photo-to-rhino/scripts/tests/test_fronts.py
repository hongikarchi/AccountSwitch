"""The arithmetic, the readings and the photograph tool, on made-up data and without Rhino:

uv run --no-project --with pytest --with pillow python -X utf8 -B -m pytest -q -p no:cacheprovider "S/scripts/tests" """
import copy
import math
import os
import sys

import pytest

sys.dont_write_bytecode = True                           # no __pycache__ in the skill folder
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import make_example as ex                                # noqa: E402
import measure                                           # noqa: E402
import plates                                            # noqa: E402
import readings                                          # noqa: E402
import shapes as s                                       # noqa: E402
import street                                            # noqa: E402

PHOTOS = readings.check_photos(ex.PHOTOS)
SQUARE = [(0.0, 0.0), (9.0, 0.0), (9.0, 7.0), (0.0, 7.0)]


def turned(ring, deg, dx=0.0, dy=0.0):
    c, n = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return [(x * c - y * n + dx, x * n + y * c + dy) for x, y in ring]


def volume(solid):
    """The volume of a pair of loop lists by its triangles; for a convex cap or a cap with holes, by signed fans. It is right
    only when every loop is planar and the two sides run the same way."""
    total = 0.0
    a, b = solid
    for side, sign in ((a, -1), (b, 1)):
        for loop in side:
            for p, q in zip(loop[1:], loop[2:]):
                total += sign * det(loop[0], p, q)
    for la, lb in zip(a, b):
        for i in range(len(la)):
            j = (i + 1) % len(la)
            total += det(la[i], la[j], lb[j]) + det(la[i], lb[j], lb[i])
    return abs(total) / 6.0


def det(a, b, c):
    return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])


def blocks(*rings_heights):
    out, z = [], 0.0
    for n, (ring, top) in enumerate(rings_heights, 1):
        loops = [s.clean(ring)]
        out.append(dict(block=n, loops=loops, z0=z, z1=top, edges=s.edges(loops, n), kept=False))
        z = top
    return out


def one(elements=(), ring=SQUARE, top=10.0, roofs=(), **front):
    b = blocks((ring, top))
    r = dict(building="b", at=[1, 1], source="p1", fronts=[dict(edge="1.1", elements=list(elements), **front)], roofs=list(roofs))
    return readings.parts_of(r, b, PHOTOS)[0]


def layer(parts, name):
    return [p for p in parts if p["layer"] == name]


def test_same_outline_same_numbers_whatever_way_it_was_drawn():
    ring = turned(SQUARE, 23)
    want = s.clean(ring)
    for k in range(4):
        again = ring[k:] + ring[:k]
        assert s.clean(again + again[:1]) == want == s.clean(again[::-1])
    middle = [(4.0, 0.01)]
    assert len(s.clean(SQUARE[:1] + middle + SQUARE[1:])) == 4


@pytest.mark.parametrize("deg", [0, 23, 118, 251])
def test_x_runs_from_the_left_as_seen_from_the_street(deg):
    for e in s.edges([s.clean(turned(SQUARE, deg))], 1):
        out, right = e.n, (e.at(1.0)[0] - e.at(0.0)[0], e.at(1.0)[1] - e.at(0.0)[1])
        look = (-out[0], -out[1])                        # the person faces the wall; right of that look is (y, -x)
        assert right == pytest.approx((look[1], -look[0]))


def test_regions_with_a_window_a_door_and_a_glazed_corner():
    got = s.regions((0, 10, 0, 8), [(2, 4, 3, 5), (6, 7, 0, 2), (9, 10, 0, 3)])
    assert len(got) == 1 and len(got[0]) == 2
    assert s.area(got[0][0]) + s.area(got[0][1]) == pytest.approx(80 - 4 - 2 - 3)
    assert len(s.regions((0, 10, 0, 8), [(4, 5, 0, 8)])) == 2
    with pytest.raises(ValueError, match="one corner"):
        s.regions((0, 10, 0, 8), [(2, 4, 2, 4), (4, 6, 4, 6)])


@pytest.mark.parametrize("ring", [SQUARE, [(1.5, 0), (9, 0), (9, 7), (0, 7), (0, 1.5)], [(0, 0), (9, 0), (9, 3), (4, 3), (4, 7), (0, 7)]])
def test_walls_meet_at_corners_without_gap_or_overlap(ring):
    ring = s.clean(turned(ring, 37))
    walls = sum(volume(s.slab(e, [s.rect(0, e.w, 0, 5)], 0, .3, 0)) for e in s.edges([ring], 1))
    assert walls == pytest.approx((s.area(ring) - s.area(s.offset(ring, .3))) * 5, rel=1e-6)


def test_gable_hip_and_shed():
    ring = s.clean(SQUARE)
    walls = s.edges([ring], 1)
    long_ = [e for e in walls if e.w > 8]
    gable = s.Pitched(ring, long_, 45)
    assert gable.z((1.0, 3.5)) == pytest.approx(3.5)
    assert sum(volume(p) for p in gable.plates(0, .2, 5)) == pytest.approx(63 * .2)
    short = [e for e in walls if e.w < 8][0]
    top = gable.fill(short, 5, .3)
    assert max(p[2] for p in top[0][0]) == pytest.approx(8.5) and volume(top) > 0
    assert gable.fill(long_[0], 5, .3) is None
    hip = s.Pitched(ring, walls, 45)
    assert len(hip.plates(.4, .2, 5)) == 4 and hip.z((1.0, 3.5)) == pytest.approx(1.0)
    shed = s.Pitched(ring, long_[:1], 20)
    assert len(shed.plates(0, .2, 5)) == 1 and shed.fill(long_[1], 5, .3) is not None
    with pytest.raises(ValueError, match="inward"):
        s.Pitched([(0, 0), (9, 0), (9, 3), (4, 3), (4, 7), (0, 7)], walls, 30)


def test_a_wall_loses_its_openings_and_every_floor_gets_them():
    parts = one([dict(kind="opening", x_m=[1, 2.5], z_m=[1, 2.2], floors="2-", repeat=dict(n=3, pitch_m=2.2), colour="#102030")],
                top=52.0, floors_m=dict(first=4, others=3, count=16), colour="#aa5533")
    assert len(layer(parts, "glass")) == len(layer(parts, "frame")) == 3 * 15
    front = [p for p in layer(parts, "wall") if p["edge"] == "1.1"]
    assert len(front) == 1 and len(front[0]["solid"][0]) == 1 + 45
    assert {p["colour"] for p in layer(parts, "frame")} == {"#102030"}


def test_a_glazed_corner_keeps_its_post():
    frame = layer(one([dict(kind="opening", x_m=[0, 9], z_m=[0, 3], cols=3)]), "frame")[0]["solid"]
    for side in frame:                                   # no pane reaches into the mitred end
        xs = [p[0] for p in side[0]]
        assert all(min(xs) + .05 < p[0] < max(xs) - .05 for loop in side[1:] for p in loop)


def test_x_is_stretched_to_the_models_width_and_a_large_gap_is_told():
    r = dict(building="b", at=[1, 1], source="p1", fronts=[dict(edge="1.1", width_m=4.5, elements=[
        dict(kind="sign", x_m=[1, 2], z_m=[3, 4], colour="#112233")])])
    parts, notes, *_ = readings.parts_of(r, blocks((SQUARE, 10.0)), PHOTOS)
    xs = [p[0] for p in layer(parts, "sign")[0]["solid"][0][0]]
    assert (min(xs), max(xs)) == pytest.approx((2.0, 4.0))
    assert len(notes) == 1 and "4.50 m" in notes[0]


def test_every_value_is_read_or_guessed():
    parts = one([dict(kind="sign", x_m=[1, 3], z_m=[3, 4], out_m=.4, colour="#112233", guessed=["out_m"])], colour="#445566")
    sign = layer(parts, "sign")[0]
    assert sign["read"] == "x_m, z_m, colour" and sign["guessed"] == "out_m, gap_m" and sign["source"] == "p1"
    assert all(p["source"] and (p["read"] or p["guessed"]) for p in parts)
    r = dict(building="b", at=[1, 1], source="p1", colour="#445566")
    assert readings.parts_of(r, blocks((SQUARE, 10.0)), PHOTOS)[2] == (1, len(readings.ROOF) - 3)   # the roof is all default
    plain = dict(r, fronts=[dict(edge="1.1")])           # a front that names no colour takes the building's, as a guess
    wall = layer(readings.parts_of(plain, blocks((SQUARE, 10.0)), PHOTOS)[0], "wall")[0]
    assert wall["colour"] == "#445566" and "colour" in wall["guessed"]
    blind = [p for p in layer(parts, "wall") if p["edge"] == "1.2"][0]
    assert blind["source"] == "guess" and not blind["read"]
    guess = one([dict(kind="sign", x_m=[1, 3], z_m=[3, 4], colour="#112233", source="guess")])
    assert layer(guess, "sign")[0]["read"] == ""
    high = one(roofs=[dict(height_m=12.5)])
    assert "height_m" in layer(high, "wall")[0]["read"] and "height_m" in layer(parts, "wall")[0]["guessed"]
    assert max(p[2] for p in layer(high, "wall")[0]["solid"][0][0]) == pytest.approx(12.5)


def test_heights_count_from_the_street_before_the_wall():
    r = dict(building="b", at=[1, 1], source="p1", fronts=[dict(edge="1.1", elements=[
        dict(kind="opening", x_m=[1, 2], z_m=[0, 2], fill="solid")])])
    parts, *_ = readings.parts_of(r, blocks((SQUARE, 10.0)), PHOTOS, lambda edge, x=None, d=-.5: 0.6)
    assert min(p[2] for p in layer(parts, "door")[0]["solid"][0][0]) == pytest.approx(0.6)


def test_tower_flush_with_its_podium_has_no_parapet_between():
    tower = [(2.0, 0.0), (9.0, 0.0), (9.0, 5.0), (2.0, 5.0)]
    r = dict(building="b", at=[3, 3], source="p1", roofs=[dict(block=1, parapet_m=1.0), dict(block=2, parapet_m=0.5)])
    parts, *_ = readings.parts_of(r, blocks((SQUARE, 6.0), (tower, 30.0)), PHOTOS)
    front = [p for p in layer(parts, "wall") if p["edge"] == "1.1"][0]["solid"][0][0]
    assert max(z for x, y, z in front if x > 2.1) == pytest.approx(6.0) and max(z for *_, z in front) == pytest.approx(7.0)
    assert len(layer(parts, "roof")) == 2


@pytest.mark.parametrize("change, says", [
    (dict(z_m=[9, 12]), "the wall runs"), (dict(x_m=[8, 12]), "9.00 m wide"), (dict(colour="red"), "#RRGGBB"),
    (dict(hight=3), "unknown key hight"), (dict(source="p9"), "list of photographs"), (dict(floors="2-3"), "1 floor"),
    (dict(x_m=[0.06, 2]), "from the corner"), (dict(kind="window"), "kind is one of")])
def test_a_wrong_reading_stops_and_says_where(change, says):
    el = dict(dict(kind="opening", x_m=[1, 2], z_m=[1, 2]), **change)
    with pytest.raises(readings.Wrong, match=says):
        one([el])


def test_photographs_and_street_view():
    ok = dict(id="a", date="2031-01", service="naver", seen_by="agent")
    assert readings.check_photos([ok])
    for row, says in ((dict(ok, service="kakao"), "only a person"), (dict(ok, service="google"), "only a person"),
                      (dict(ok, file="a.png"), "no picture of a map service"), (dict(id="b", date="2031", file="b.jpg"), "rights")):
        with pytest.raises(readings.Wrong, match=says):
            readings.check_photos([row])


def test_the_example_street_builds():
    for r in ex.fronts():
        name = r["building"]
        if name == "house":
            b = blocks((ex.ring("house"), ex.HOUSE[1]))
        elif name == "tower":
            b = blocks((ex.ring("podium"), ex.MASSES["podium"][1]), (ex.ring("tower"), ex.MASSES["tower"][1]))
        else:
            b = blocks((ex.ring(name), ex.MASSES[name][1]))
        parts, *_ = readings.parts_of(copy.deepcopy(r), b, PHOTOS)
        assert len(parts) > 5 and all(volume(p["solid"]) > 1e-6 for p in parts)


def test_a_drawn_photograph_gives_back_metres_and_colours():
    reading = ex.fronts()[0]
    front = reading["fronts"][0]
    size = (front["width_m"], reading["roofs"][0]["height_m"])
    photo = ex.draw(reading)
    to_photo = measure.homography([(0, 0), (size[0], 0), size, (0, size[1])], ex.CORNERS)
    back = measure.homography(ex.CORNERS, [(0, 0), (size[0], 0), size, (0, size[1])])
    for p in ((2.5, 5.0), (10.1, 9.6)):
        assert measure.through(back, measure.through(to_photo, p)) == pytest.approx(p, abs=1e-6)
    flat = measure.flatten(photo, ex.CORNERS, size)

    def near(a, b):
        return all(abs(int(a[i:i + 2], 16) - int(b[i:i + 2], 16)) < 6 for i in (1, 3, 5))
    assert near(measure.colour(flat, (2, 3.3, 8, 3.8), size[1]), "#1f6fd1")
    assert near(measure.colour(flat, (0.2, 7.5, 0.7, 12), size[1]), front["colour"])
    assert measure.grid(flat, size).size == flat.size


def papered(tmp_path, **change):
    """The long front of the example's corner building with its picture, written to a folder: (plates, notes, parts, folder)."""
    reading = ex.fronts()[0]
    reading["fronts"] = reading["fronts"][:1]
    reading["fronts"][0]["picture"].update(change)
    ex.draw(reading).save(tmp_path / "photo-1.png")
    parts, _, _, paper = readings.parts_of(reading, blocks((ex.ring("corner"), ex.MASSES["corner"][1])), PHOTOS)
    rows, notes = plates.write(paper, str(tmp_path / "photos.json"), str(tmp_path / "walls"), "m.3dm")
    return rows, notes, parts, tmp_path / "walls"


def like(a, b, by=14):
    return all(abs(i - j) <= by for i, j in zip(a, b))


def test_a_picture_shows_the_plain_wall_and_nothing_that_was_covered(tmp_path):
    from PIL import Image, ImageColor
    rows, notes, parts, folder = papered(tmp_path)
    assert notes == [] and len(rows) == 1
    w, h = 10.8, 18.4
    with Image.open(folder / rows[0]["image"]) as im:
        assert im.mode == "RGBA" and plates.MARK in im.text["Comment"]
        im.load()
        k = im.width / math.dist((0, 0), rows[0]["width"][:2])

        def at(x, z):
            return im.getpixel((round(x * k), round((h - z) * k)))
        assert at(5.4, 12.5)[3] == 255 and like(at(5.4, 12.5), ImageColor.getrgb("#7d3a20"))      # a rain mark between the windows
        for x, z in ((1.5, 6.0), (5.0, 3.5), (10.2, 7.0), (10.35, 1.5)):                          # window, sign, blade sign, passer-by
            assert at(x, z)[3] == 0 and at(x, z)[:3] == ImageColor.getrgb("#b9552f")
        assert at(2.0, 0.12)[3] > 200
        x0, z0, x1, z1 = ex.PASSER                       # nor is anything of the passer-by left under the see-through part
        under = im.crop((round(x0 * k), round((h - z1) * k), round(x1 * k), round((h - z0) * k))).convert("RGB")
        assert [c for _, c in under.getcolors()] == [ImageColor.getrgb("#b9552f")]
    mine = [p for p in parts if p["layer"].startswith("photo wall")]
    assert {p["layer"] for p in mine} == {rows[0]["layer"]} and {p["name"] for p in mine} == {"wall", "pale base"}
    assert all(p["picture"] == "p1" for p in mine)
    assert (folder / ".gitignore").read_text() == "*\n"


def test_a_picture_nobody_looked_at_is_not_used(tmp_path):
    rows, notes, parts, folder = papered(tmp_path, private=None)
    assert rows == [] and "faces, car numbers" in notes[0] and not (folder / "walls.json").exists()
    assert [p.name for p in folder.glob("*.png")] == ["corner-" + ex.fronts()[0]["fronts"][0]["edge"] + "-check.png"]
    assert not [p for p in parts if p["layer"].startswith("photo wall")]
    papered(tmp_path)                                    # looked at: the sheet with the uncovered people goes away
    assert not list(folder.glob("*-check.png"))


@pytest.mark.parametrize("change, says", [
    (dict(photo="p3"), "never laid on a wall"), (dict(photo="p9"), "not in the list"), (dict(private="yes"), "private is"),
    (dict(private="covered", cover=[]), "private is"), (dict(corners=[[1, 2], [3, 4]]), "four pixels"), (dict(on=[4, 0, 2, 3]), "x from"),
    (dict(corners=[[152, 868], [1060, 118], [1105, 790], [212, 60]]), "corners are not in the order")])
def test_a_wrong_picture_stops(tmp_path, change, says):
    with pytest.raises(readings.Wrong, match=says):
        papered(tmp_path, **change)


@pytest.mark.parametrize("rights, asked, says", [("look only", True, "may lie on a wall"), ("unknown", True, "may lie on a wall"),
                                                 ("own", False, "ask the user once")])
def test_only_photographs_the_user_may_use(rights, asked, says):
    rows = [dict(id="p1", file="a.png", date="2031", rights=rights)]
    photos = readings.check_photos(dict(asked=dict(whose="us", date="2031"), photos=rows) if asked else rows)
    picture = dict(photo="p1", corners=[[0, 9], [9, 9], [9, 0], [0, 0]], on=[0, 0, 9, 10], private="none")
    r = dict(building="b", at=[1, 1], source="p1", fronts=[dict(edge="1.1", picture=picture)])
    with pytest.raises(readings.Wrong, match=says):
        readings.parts_of(r, blocks((SQUARE, 10.0)), photos)


def test_under_the_streets_level_the_wall_keeps_its_colour(tmp_path):
    from PIL import Image
    reading = ex.fronts()[0]
    reading["fronts"], reading["roofs"], reading["on_roof"] = reading["fronts"][:1], [], []
    ex.draw(ex.fronts()[0]).save(tmp_path / "photo-1.png")
    paper = readings.parts_of(reading, blocks((ex.ring("corner"), 19.0)), PHOTOS, lambda edge, x=None, d=-.5: 0.5)[3]
    rows, _ = plates.write(paper, str(tmp_path / "photos.json"), str(tmp_path / "walls"), "m.3dm")
    with Image.open(tmp_path / "walls" / rows[0]["image"]) as im:
        assert im.getpixel((im.width // 5, im.height - 20))[3] == 0 and im.getpixel((im.width // 5, im.height - 62))[3] > 200
    assert rows[0]["origin"][2] == pytest.approx(0.0)


def test_the_sidecar_places_the_picture_on_the_wall(tmp_path):
    rows, *_ = papered(tmp_path)
    edge = [e for e in s.edges([ex.ring("corner")], 1) if e.id == ex.fronts()[0]["fronts"][0]["edge"]][0]
    r = rows[0]
    end = [o + w for o, w in zip(r["origin"], r["width"])]
    assert r["origin"][:2] == pytest.approx(edge.p) and end[:2] == pytest.approx(edge.q) and r["normal"][:2] == pytest.approx(edge.n)
    assert r["height"] == pytest.approx([0, 0, 18.4])


def flat_ground(p):
    return 0.0


def street_parts(*things, **more):
    return street.parts_of([dict(dict(source="p1", stands=[0, 0], faces_deg=0), **t) for t in things], more.get("buildings", {}), PHOTOS,
                           more.get("ground", flat_ground), more.get("taken", lambda p: False))


def points(part):
    return [p for loop in (part["rings"] if "rings" in part else [loop for side in part["solid"] for loop in side]) for p in loop]


@pytest.mark.parametrize("kind", [k for k in street.KINDS if k != "rail"])
def test_every_kind_stands_on_the_ground_and_keeps_its_height(kind):
    want = {"tree": 4.0, "shrub": 1.2, "planter": 1.0, "lamp": 6.0, "pole": 4.0, "bollard": 1.0, "bench": 0.5, "box": 1.5, "shelter": 2.6}[kind]
    given = dict(kind=kind, height_m=want, **(dict(crown_from_m=1.5) if kind == "tree" else {}), **(dict(plant_m=0.0) if kind == "planter" else {}))
    parts, notes, _ = street_parts(given, ground=lambda p: 7.0)
    zs = [p[2] for part in parts for p in points(part)]
    assert 6.85 <= min(zs) <= 7.0 and max(zs) == pytest.approx(7.0 + want, abs=0.06) and not notes
    for p in parts:
        assert p["kind"] == kind and "height_m" in p["read"] and "stands" in p["read"] and "colour" in p["guessed"]
        assert "solid" not in p or volume(p["solid"]) > 1e-6


def test_a_thing_turns_to_where_it_faces():
    for faces, way in ((0, (0, 1)), (90, (1, 0)), (180, (0, -1))):
        head = [p for p in street_parts(dict(kind="lamp", arm_m=2.0, faces_deg=faces))[0] if p["name"] == "head"][0]
        mid = [sum(c) / len(points(head)) for c in zip(*points(head))]
        assert mid[0] * way[0] + mid[1] * way[1] > 1.9 and abs(mid[0] * way[1] - mid[1] * way[0]) < 1e-6


def test_a_place_before_a_wall_and_a_row():
    b = blocks((SQUARE, 10.0))
    stands = dict(building="b", edge="1.1", x_m=2.0, out_m=3.0)
    parts, notes, _ = street_parts(dict(kind="bollard", stands=stands, to=[8, -3], n=4, faces_deg=None), buildings={"b": b})
    feet = sorted({tuple(round(sum(c) / len(points(p)), 6) for c in list(zip(*points(p)))[:2]) for p in parts if p["name"] == "post"})
    assert feet == [(2, -3), (4, -3), (6, -3), (8, -3)] and len({p["group"] for p in parts}) == 4


def test_a_rail_follows_the_ground():
    parts, *_ = street_parts(dict(kind="rail", to=[0, 8], post_every_m=2.0, height_m=1.0), ground=lambda p: p[1] * 0.1)
    tops = sorted(max(q[2] for q in points(p)) for p in parts if p["name"] == "post")
    assert tops == pytest.approx([1.0, 1.2, 1.4, 1.6, 1.8]) and all(volume(p["solid"]) > 0 for p in parts)


def test_leaves_stay_within_the_width_that_was_read():
    crown = [p for p in street_parts(dict(kind="tree", crown_m=4.0, stands=[3, 5]))[0] if p["layer"] == "street::leaves"][0]
    r = [math.dist(p[:2], (3, 5)) for p in points(crown)]
    assert 1.8 < max(r) <= 2.0


@pytest.mark.parametrize("change, says", [
    (dict(kind="car"), "kind is one of"), (dict(n=3), "both to and n"), (dict(to=[3, 3]), "both to and n"), (dict(stands=[1]), "a place is"),
    (dict(stands=dict(building="x", edge="1.1", x_m=1, out_m=1)), "no wall 1.1"), (dict(height_m=-1), "length in metres"),
    (dict(kind="rail"), "from stands to to"), (dict(kind="tree", crown_from_m=9), "crown_from_m"), (dict(source="p7"), "list of photographs")])
def test_a_wrong_thing_stops_and_says_where(change, says):
    with pytest.raises(readings.Wrong, match=says):
        street_parts(dict(dict(kind="bollard"), **change))


def test_nothing_stands_inside_a_building_or_without_ground():
    with pytest.raises(readings.Wrong, match="inside a building"):
        street_parts(dict(kind="tree"), taken=lambda p: True)
    with pytest.raises(readings.Wrong, match="no ground"):
        street_parts(dict(kind="tree"), ground=lambda p: None)
    assert "faces north" in street_parts(dict(kind="bench", faces_deg=None))[1][0]


def test_the_place_of_a_foot_from_four_points_on_the_ground():
    """A made-up camera over an even street: what it sees of four corners gives back where a fifth point stands."""
    def seen(x, y):
        deep = 12.0 + 0.6 * x + 0.8 * y
        return 640 + 900 * (0.8 * x - 0.6 * y) / deep, 480 + 900 * 4.5 / deep
    known = [(0, 0), (14, 1), (15, 9), (-1, 8)]
    back = measure.homography([seen(*p) for p in known], known)
    assert measure.through(back, seen(6.3, 4.4)) == pytest.approx((6.3, 4.4))
