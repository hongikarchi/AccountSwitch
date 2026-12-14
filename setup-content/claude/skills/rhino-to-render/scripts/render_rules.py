"""The render's rules that need no Blender: which material kind a Rhino layer gets, the mask colour of each material group, and
the picture's size and lens fit. Imported by render_views_3dm.py inside Blender (whose Python has no YAML reader, hence the
line reader below) and by the tests outside it. Standard library only."""
import pathlib
import re
import sys

TIMBER = ("timber", (0.32, 0.18, 0.09), 0.55, 0.0, 0.0)
CONCRETE = ("concrete", (0.42, 0.41, 0.38), 0.85, 0.0, 0.0)
STONE = ("stone", (0.22, 0.21, 0.2), 0.9, 0.0, 0.0)
STONEPAVE = ("stonepave", (0.45, 0.43, 0.4), 0.8, 0.0, 0.0)
ASPHALT = ("paving", (0.2, 0.2, 0.2), 0.9, 0.0, 0.0)
TURF = ("turf", (0.188, 0.352, 0.08), 0.9, 0.0, 0.0)
MEADOW = ("meadow", (0.16, 0.15, 0.06), 0.95, 0.0, 0.0)
# A generator reads the render's colours as they are: a near-black hill came back as a roof, a dark grey deck as asphalt. So ground
# colours stay light and plainly green.
FOREST = ("forest", (0.141, 0.262, 0.084), 0.95, 0.0, 0.0)
GARDEN_TOP = ("garden_top", (0.305, 0.376, 0.114), 0.95, 0.0, 0.0)  # a deck whose top is a garden: upward faces planted, the rest stone
MASS = ("mass", (0.55, 0.53, 0.5), 0.8, 0.0, 0.0)  # a building part no word names: plain and light, so a generator reads form, not colour

KINDS = {  # kind (a rule's second value, or a layer's own last name) -> (material key, colour, roughness, metallic, transmission)
    "roof": ("roof", (0.018, 0.018, 0.02), 0.65, 0.0, 0.0),
    "glass": ("glass", (0.85, 0.9, 0.92), 0.02, 0.0, 1.0),
    "timber": TIMBER, "beam": TIMBER, "column": TIMBER, "mullion": TIMBER,
    "timber_frame": ("timber_frame", (0.36, 0.24, 0.13), 0.55, 0.0, 0.0),  # rafters, beams, columns
    "wall": ("wall", (0.40, 0.30, 0.20), 0.7, 0.0, 0.0),
    "concrete": CONCRETE, "slab": CONCRETE, "base": CONCRETE,
    "mass": MASS,
    "stone": STONE, "retaining": STONE,
    "stone_wall": ("stone_wall", (0.2, 0.2, 0.2), 0.9, 0.0, 0.0),        # a retaining wall or a platform's face
    "stone_boulder": ("stone_boulder", (0.4, 0.4, 0.39), 0.95, 0.0, 0.0),  # stacked natural stone, loose boulders
    "stonepave": STONEPAVE, "paving": STONEPAVE, "crossing": STONEPAVE,
    "asphalt": ASPHALT, "drive": ASPHALT,
    "gravel": ("gravel", (0.52, 0.48, 0.42), 0.95, 0.0, 0.0),    # a garden path's or a roof's loose stone
    "metal": ("metal", (0.03, 0.03, 0.035), 0.45, 1.0, 0.0),     # dark frames and rails
    "water": ("water", (0.02, 0.035, 0.04), 0.05, 0.0, 0.0),
    "sand": ("sand", (0.6, 0.52, 0.4), 0.9, 0.0, 0.0),
    "turf": TURF, "lawn": TURF,
    "rough": ("rough", (0.305, 0.328, 0.114), 0.95, 0.0, 0.0),
    "meadow": MEADOW, "planting": MEADOW,
    "garden": ("perennial", (0.22, 0.14, 0.07), 0.95, 0.0, 0.0),
    "garden_top": GARDEN_TOP,
    "forest": FOREST,
    "tree": ("tree", (0.12, 0.1, 0.05), 0.9, 0.0, 0.0),
    "lamp": ("lamp", (1.0, 0.72, 0.42), 0.5, 0.0, 0.0),          # a lit lamp in a room: it glows
    "furniture": ("furniture", (0.2, 0.15, 0.11), 0.6, 0.0, 0.0),
    "fabric": ("fabric", (0.75, 0.72, 0.66), 0.9, 0.0, 0.0),
    "skip": ("skip", (1.0, 0.0, 1.0), 0.5, 0.0, 0.0),            # not rendered at all
}

# Kinds that only a project's rule gives. They are kept out of KINDS because a layer whose last name is a kind takes it without any
# rule: a layer called `screen` or `plastic` in an older project is rendered as it always was.
BY_RULE = {
    "plastic": ("plastic", (0.3, 0.3, 0.3), 0.32, 0.0, 0.0),     # moulded parts: smooth, not a mirror
    "screen": ("screen", (0.35, 0.47, 0.6), 0.25, 0.0, 0.0),     # a display that is on: it shines in its own colour, much less than a lamp
}
RULE_KINDS = {**KINDS, **BY_RULE}

BY_MATERIAL = {"concrete": "concrete", "timber": "beam", "glass": "glass", "roof": "roof", "planting": "planting", "paving": "paving"}

# Words in a layer's path, in order: the first word found in a part names its kind (a KINDS key). Parts are read from the last
# up, so "...::세로 석재::목재" is timber and "슬레이트 지붕/하부 목구조 노출" a roof (roof words come before timber). A project's own
# rules (render_materials.yaml) are read before these, so a word that misreads a project's layers is put right there.
WORDS = [  # longer words before the shorter ones inside them (건물 before 물, 보도 before none: 보 alone is left out, as in 보조선)
    ("지붕", "roof"), ("슬레이트", "roof"), ("유리", "glass"), ("커튼월", "glass"), ("창호", "mullion"), ("멀리온", "mullion"),
    ("석재", "stone"), ("옹벽", "retaining"), ("목재", "timber"), ("목구조", "timber"), ("기둥", "column"),
    ("콘크리트", "concrete"), ("슬래브", "slab"), ("플랫폼", "concrete"), ("계단", "concrete"), ("벽", "wall"),
    ("건물", "mass"), ("매스", "mass"), ("구조물", "mass"), ("시설물", "mass"),
    ("보도", "stonepave"), ("주차장", "drive"), ("도로", "drive"), ("포장", "paving"), ("잔디", "lawn"), ("식재", "planting"),
    ("조경", "tree"), ("나무", "tree"), ("수목", "tree"),
    ("연못", "water"), ("수면", "water"), ("물", "water"), ("돌", "stone"),
    ("녹지", "forest"), ("수림", "forest"),
]
TERRAIN = ("context", "terrain", "지형", "지반")   # a layer no word names is forest ground under such a path, else a plain mass

GROUPS = {  # mask colour a material group: name in the prompt, sRGB, what it is
    "glass": ("MAGENTA", (255, 0, 255), "glass: clear glazing with thin dark frames"),
    "roof": ("CYAN", (0, 255, 255), "roof surface"),
    "stone": ("YELLOW", (255, 255, 0), "natural stone"),
    "timber": ("BLUE", (0, 0, 255), "warm natural timber"),
    "concrete": ("WHITE", (255, 255, 255), "concrete, or a building part whose material is not named"),
    "garden": ("ORANGE", (255, 128, 0), "planted garden: perennials and grasses, nothing paved"),
    "lawn": ("GREEN", (0, 255, 0), "mown grass"),
    "rough": ("OLIVE", (128, 128, 0), "rough grass and meadow"),
    "forest": ("DARK GREEN", (0, 96, 0), "forest and trees"),
    "paving": ("RED", (255, 0, 0), "asphalt road or lane"),
    "stonepave": ("TEAL", (0, 128, 128), "stone paving"),
    "water": ("VIOLET", (128, 0, 255), "water"),
    "sand": ("PINK", (255, 160, 200), "sand"),
    "stonewall": ("PALE YELLOW", (255, 255, 150), "a stone retaining wall or platform face"),
    "boulder": ("TAN", (200, 170, 110), "natural boulders, loose or dry-stacked"),
    "timberframe": ("LIGHT BLUE", (140, 180, 255), "timber structure: rafters, beams, columns"),
    "metal": ("GREY", (128, 128, 128), "dark metal: thin frames and rails"),
    "gravel": ("BROWN", (150, 90, 40), "loose pale gravel: a garden path, or a roof's ballast"),
}
GROUP_OF = {"roof": "roof", "glass": "glass", "timber": "timber", "wall": "concrete", "concrete": "concrete", "mass": "concrete",
            "water": "water", "sand": "sand", "paving": "paving", "turf": "lawn", "rough": "rough", "stone": "stone", "meadow": "garden",
            "perennial": "garden", "stonepave": "stonepave", "tree": "forest", "forest": "forest",
            "metal": "metal", "gravel": "gravel", "stone_wall": "stonewall", "stone_boulder": "boulder", "timber_frame": "timberframe"}
BUILT = ("glass", "roof", "stone", "timber", "concrete", "stonepave", "metal", "stonewall", "timberframe")  # groups whose creases are drawn as lines


COLOUR_SOURCES = ("object", "layer", "user:<key>")   # where a rule's third value takes the base colour from (SKILL.md)


def read_rules(path):
    """`- [<text>, <kind>]` or `- [<text>, <kind>, <colour source>]` lines of a small YAML file, read line by line. A rule is
    (text, kind, source); source is None, "object", "layer" or "user:<key>"."""
    rules = []
    for line in pathlib.Path(path).read_text(encoding="utf-8").splitlines():
        m = re.match(r"""\s*-\s*\[\s*["']?(.+?)["']?\s*,\s*["']?([\w-]+)["']?\s*(?:,\s*["']?(.+?)["']?\s*)?\]""", line)
        if m:
            if m.group(2) not in RULE_KINDS:
                sys.exit(f"{path}: unknown kind {m.group(2)}; kinds: {', '.join(sorted(RULE_KINDS))}")
            source = m.group(3)
            if source is not None and source not in ("object", "layer") and not (source.startswith("user:") and source[5:].strip()):
                sys.exit(f"{path}: unknown colour source {source}; sources: {', '.join(COLOUR_SOURCES)}")
            rules.append((m.group(1), m.group(2), source))
    return rules


def colour_source(layer, rules):
    """The colour source of the rule that decides this mesh layer's kind, or None: a rule without one, or a layer decided by its
    object's own material name before any rule (as in kind_for)."""
    path, _, own = layer.partition("@")
    if own and own.split()[-1] in BY_MATERIAL:
        return None
    for text, _kind, *source in rules:
        if text in path:
            return source[0] if source else None
    return None


def parse_colour(value):
    """A colour written as `#RRGGBB`, or as three numbers 0 to 255 split by commas or spaces; None when it is neither."""
    value = (value or "").strip()
    if re.fullmatch(r"#?[0-9a-fA-F]{6}", value):
        h = value.lstrip("#")
        return [int(h[i:i + 2], 16) for i in (0, 2, 4)]
    parts = [p for p in re.split(r"[,\s]+", value) if p]
    if len(parts) == 3 and all(re.fullmatch(r"\d{1,3}", p) and int(p) <= 255 for p in parts):
        return [int(p) for p in parts]
    return None


def glass_tint(rgb):
    """The base colour of a tinted glass from an sRGB colour: light crosses a pane's two faces and takes the tint at each, so
    each face takes the square root of the colour's linear value, and the pane shows the colour once."""
    return tuple(c ** 0.5 for c in linear(rgb))


def kind_for(layer, rules=(), terrain=TERRAIN, defaulted=None):
    """The KINDS entry for a mesh layer: the object's own material, the project's rules, a last name that is a kind, then words
    from the last part up. A layer nothing names is forest ground under a terrain path, else a plain mass, and is added to
    `defaulted`."""
    path, _, own = layer.partition("@")
    if own and own.split()[-1] in BY_MATERIAL:
        return KINDS[BY_MATERIAL[own.split()[-1]]]
    for text, kind, *_ in rules:
        if text in path:
            return RULE_KINDS[kind]
    parts = path.split("::")
    if parts[-1] in KINDS:
        return KINDS[parts[-1]]
    if own in KINDS:
        return KINDS[own]
    for part in reversed(parts):
        for word, kind in WORDS:
            if word in part:
                return KINDS[kind]
    if defaulted is not None:
        defaulted.append(layer)
    return FOREST if any(t in path for t in terrain) else MASS


def linear(c):
    """An sRGB colour (0 to 255) as the linear values a shader takes."""
    return tuple(((v / 255 + 0.055) / 1.055) ** 2.4 if v / 255 > 0.04045 else v / 255 / 12.92 for v in c)


def picture_size(width, aspect):
    """Pixels of a picture `width` wide at width over height `aspect`."""
    return width, max(1, round(width / aspect))


def sensor_fit(aspect):
    """Rhino's 35 mm lens length puts the frame's 24 mm side on the picture's shorter side; with a 24 mm sensor this fit does the same."""
    return "VERTICAL" if aspect >= 1 else "HORIZONTAL"


def mesh_stamp(rules):
    """What of the rules decides how the meshing step splits a layer: the whole rule list when a rule takes its colour from the
    object or a user-text key (those split a layer by colour), else nothing. Kept beside the meshes; another stamp remeshes."""
    if any(len(r) > 2 and r[2] and r[2] != "layer" for r in rules):
        return [list(r) for r in rules]
    return []
