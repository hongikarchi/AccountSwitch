"""Made-up objects in a made-up room, to prove this skill on a PC before a real one. No Rhino is started; no maker's product is copied.

    uv run --no-project --with rhino3dm python -X utf8 "S/make_example.py" <new folder>

Writes sources.json, objects/*.json (a glass-door cooler with a screen, a wooden shelf, a stool), places.json and room.3dm (a floor and
two walls, in metres, turned against the axes)."""
import json
import math
import os
import sys

TURN = math.radians(22.0)                                # the room against the model's axes
FLOOR = 0.15

SOURCES = [
    dict(id="sheet", kind="drawing", file="cooler-front-and-side.pdf", what="outer sizes, door, vents"),
    dict(id="front", kind="photo", file="cooler.jpg", what="front and right side"),
    dict(id="size", kind="told", said="the shelf is 1130 wide, 345 deep and 2060 high; the stool 395 across and 655 high"),
    dict(id="shelf", kind="photo", file="shelf.jpg", what="front"),
    dict(id="stool", kind="photo", file="stool.jpg", what="from above and the side"),
]

COOLER = dict(object="cooler", size_mm=[690, 735, 1985], size_source="sheet", source="sheet", parts=[
    dict(part="foot", shape="cylinder", centre_mm=[70, 80], dia_mm=38, span_mm=[0, 62], material="plastic", colour="#1d1f21", mirror="xy",
         source="guess"),
    dict(part="plinth", shape="box", from_mm=[12, 40, 60], to_mm=[678, 722, 265], material="metal", colour="#565b60", round_mm=4, round_edges="upright",
         source="front"),
    dict(part="vent", shape="box", from_mm=[95, 34, 96], to_mm=[595, 42, 106], material="plastic", colour="#15171a", repeat=dict(n=6, step_mm=[0, 0, 24]),
         source="front"),
    dict(part="side", shape="box", from_mm=[0, 45, 265], to_mm=[46, 735, 1985], round_mm=9, round_edges="front", colour="#e9ebea", mirror="x"),
    dict(part="back", shape="box", from_mm=[46, 690, 265], to_mm=[644, 734, 1984], colour="#f2f3f1", source="guess"),
    dict(part="bottom", shape="box", from_mm=[46, 62, 265], to_mm=[644, 690, 305], colour="#f2f3f1"),
    dict(part="head", shape="plate", axis="x", outline_mm=[[18, 1800], [690, 1800], [690, 1984], [58, 1984]], span_mm=[46, 644], corner_mm=14,
         material="plastic", colour="#23272b", source="front"),
    dict(part="screen", shape="plate", axis="x", outline_mm=[[22.6, 1835], [52, 1835], [77, 1950], [47.6, 1950]], span_mm=[225, 465], material="screen",
         source="front"),
    dict(part="rack", shape="box", from_mm=[46, 90, 620], to_mm=[644, 680, 632], material="metal", colour="#b9bec2", repeat=dict(n=4, step_mm=[0, 0, 285]),
         source="front", guessed=["from_mm"]),
    dict(part="light", shape="box", from_mm=[60, 84, 1782], to_mm=[630, 110, 1799], material="light", source="front", guessed=["from_mm"]),
    dict(part="door frame", shape="plate", axis="y", outline_mm=[[4, 275], [686, 275], [686, 1790], [4, 1790]],
         holes_mm=[[[54, 325], [636, 325], [636, 1740], [54, 1740]]], span_mm=[6, 44], corner_mm=22, round_mm=3, round_edges="front", material="metal",
         colour="#2b2f33"),
    dict(part="door glass", shape="box", from_mm=[50, 22, 321], to_mm=[640, 28, 1744], material="glass", source="front"),
    dict(part="handle", shape="plate", axis="z", outline_mm=[[596, 0], [626, 0], [626, 8], [596, 8]], span_mm=[760, 1240], material="metal",
         colour="#cbd2d8", round_mm=2, source="front"),
])

SHELF = dict(object="shelf", size_mm=[1130, 345, 2060], size_source="size", source="shelf", parts=[
    dict(part="upright", shape="box", from_mm=[0, 0, 0], to_mm=[27, 345, 2060], material="wood", colour="#b58a5c", round_mm=3, mirror="x"),
    dict(part="board", shape="box", from_mm=[27, 6, 85], to_mm=[1103, 333, 112], material="wood", colour="#b58a5c", round_mm=2.5, round_edges="front",
         repeat=dict(n=6, step_mm=[0, 0, 384])),
    dict(part="back", shape="box", from_mm=[27, 333, 85], to_mm=[1103, 343, 2032], material="wood", colour="#9c7449", source="guess"),
    dict(part="toe", shape="box", from_mm=[27, 34, 0], to_mm=[1103, 52, 85], material="wood", colour="#8a6540"),
    dict(part="tray", shape="box", from_mm=[160, 40, 496], to_mm=[430, 290, 610], round_mm=12, material="plastic", colour="#2f7f86", repeat=dict(n=3, step_mm=[280, 0, 0])),
])

STOOL = dict(object="stool", size_mm=[395, 395, 655], size_source="size", source="stool", parts=[
    dict(part="seat", shape="turned", centre_mm=[197.5, 197.5], profile_mm=[[150, 596], [190, 600], [197.5, 612], [197.5, 640], [188, 655], [0, 655]], corner_mm=6,
         material="fabric", colour="#b4532e"),
    dict(part="leg", shape="tube", path_mm=[[125, 125, 600], [125, 125, 340], [70, 70, 300], [70, 70, 0]], dia_mm=21, bend_mm=28, material="metal",
         colour="#33373a", mirror="xy", guessed=["dia_mm"]),
    dict(part="ring", shape="cylinder", centre_mm=[197.5, 197.5], dia_mm=240, span_mm=[584, 597], material="metal", colour="#33373a", source="guess"),
])


def place(s, d):
    """A point of the room: s along the long wall, d out from it, in metres."""
    return [round(4.0 + s * math.cos(TURN) - d * math.sin(TURN), 4), round(2.0 + s * math.sin(TURN) + d * math.cos(TURN), 4), FLOOR]


FACES = round((360.0 - math.degrees(TURN)) % 360, 3)     # with the back to the long wall
PLACES = [
    dict(object="cooler", at_m=place(0.5, 0.4), faces_deg=FACES, source="size"),
    dict(object="shelf", at_m=place(1.6, 0.18), to_m=place(1.6 + 9 * 1.14, 0.18), n=10, faces_deg=FACES, source="size", guessed=["to_m"]),
    dict(object="stool", at_m=place(1.8, 1.5), to_m=place(5.4, 1.7), n=4, faces_deg=FACES, source="guess"),
]


def write_room(path):
    import rhino3dm as r
    model = r.File3dm()
    model.Settings.ModelUnitSystem = r.UnitSystem.Meters
    for k, (name, colour) in enumerate((("floor", (150, 148, 142)), ("wall", (232, 231, 226)))):
        lay = r.Layer()
        lay.Name, lay.Color = name, (*colour, 255)
        model.Layers.Add(lay)
    for k, s0, s1, d0, d1, z0, z1 in ((0, -0.4, 13.0, -0.2, 5.0, FLOOR - 0.15, FLOOR), (1, -0.4, 13.0, -0.2, 0.0, FLOOR, 3.1),
                                      (1, 12.8, 13.0, 0.0, 5.0, FLOOR, 3.1)):
        ring = [place(s, d)[:2] for s, d in ((s0, d0), (s1, d0), (s1, d1), (s0, d1))]
        pl = r.Polyline([r.Point3d(*p, z0) for p in ring + ring[:1]])
        body = r.Extrusion.Create(r.PolylineCurve(pl), z1 - z0, True)
        if abs(body.GetBoundingBox(True).Min.Z - z0) > 0.001:
            body = r.Extrusion.Create(r.PolylineCurve(pl), z0 - z1, True)
        at = r.ObjectAttributes()
        at.LayerIndex = k
        model.Objects.AddExtrusion(body, at)
    if not model.Write(path, 8):
        sys.exit("could not write %s" % path)


def main():
    if len(sys.argv) != 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        sys.exit(0 if sys.argv[1:2] in (["-h"], ["--help"]) else 2)
    out, skill = os.path.abspath(sys.argv[1]), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if out == skill or out.startswith(skill + os.sep) or (os.path.isdir(out) and os.listdir(out)):
        sys.exit("give a new or empty folder outside the skill")
    os.makedirs(os.path.join(out, "objects"))

    def put(name, data):
        with open(os.path.join(out, name), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    put("sources.json", SOURCES)
    put("places.json", PLACES)
    for thing in (COOLER, SHELF, STOOL):
        put(os.path.join("objects", thing["object"] + ".json"), thing)
    write_room(os.path.join(out, "room.3dm"))
    print("made up in %s" % out)


if __name__ == "__main__":
    main()
