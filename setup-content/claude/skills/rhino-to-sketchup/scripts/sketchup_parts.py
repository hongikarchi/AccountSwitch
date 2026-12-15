"""Outliner paths, tags and component names from a project's rule table (config `rules`).

Nothing here knows a project: layer paths, group names, tags and floor heights all come from the config."""
import fnmatch
import re

# Words that make a one-off piece a component anyway: a partner swaps or edits these by type.
COMPONENT_WORDS = [
    "column", "door", "window", "fixture", "product", "machine", "figure", "person", "people", "plant",
    "shrub", "tree", "shelf", "planter", "cabinet", "bollard", "rack", "chair", "bench", "table", "luminaire",
]
# Dense organic meshes are thinned to a third (at least 1000 faces) unless they carry a picture.
ORGANIC = r"person|figure|plant|shrub|tree|flower"


def slug(name):
    # Layer names in Korean stay readable: every letter is kept, not only a to z.
    return re.sub(r"[\W_]+", "-", name.lower()).strip("-")


def asset_name(name):
    # Rhino names imported definitions after the source file, including its detail
    # level. Tints are real material variants and stay distinct.
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    base = re.sub(r"(?<=-full) \d+$", "", base)
    base = re.sub(r"(-front)?-(full|light|lite|low|medium|high)(?=\.| |$)", "", base)
    base = re.sub(r"\.(glb|gltf|obj|fbx|3dm|skp)\b", "", base, flags=re.I)
    return slug(base) or "block"


def matches(name, patterns):
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns)


def floor_of(cfg, name, level, z_mm):
    """A floor key from the object's level or name, else from its height against config `floors.levels_mm`."""
    floors = cfg.get("floors")
    if not floors:
        return None
    levels = floors["levels_mm"]
    for text in (level, name):
        for key in levels:
            if text and re.search(rf"(?<![A-Za-z0-9]){re.escape(key)}(?![A-Za-z0-9])", text, re.I):
                return key
    if z_mm is None:
        return None
    # A slab's centre lies just under its level; count it with the floor it carries.
    below = floors.get("below_mm", 300)
    found = None
    for key, height in sorted(levels.items(), key=lambda item: item[1]):
        if z_mm >= height - below or found is None:
            found = key
    return found


def expand(template, path, at, floor):
    """Fill {floor}, {layer:N}, {user:key} and {name} in one group or type name."""
    layers = path.split("::")

    def one(match):
        kind, _, arg = match.group(1).partition(":")
        if kind == "floor":
            return floor or ""
        if kind == "layer":
            i = int(arg)
            return layers[i] if -len(layers) <= i < len(layers) else ""
        if kind == "user":
            return at.GetUserString(arg) or ""
        if kind == "name":
            return at.Name or ""
        raise ValueError(f"Unknown field {{{match.group(1)}}} in {template!r}")
    return re.sub(r"\{([^{}]+)\}", one, template).strip()


def rule_for(cfg, key, path, at):
    for rule in cfg["rules"]:
        if "model" in rule and rule["model"] != key:
            continue
        if not matches(path, [rule.get("layer", "*")]):
            continue
        if "name" in rule and not matches(at.Name or "", [rule["name"]]):
            continue
        return rule
    return None


def included(cfg, layer, at):
    if matches(layer.FullPath, cfg.get("skip_layers", [])):
        return False
    return not cfg.get("visible_only") or (layer.IsVisible and at.Visible)


def classify(cfg, key, path, at, z_mm=None):
    """Return hierarchy, tag, optional assembly placement ID, and type name, or None to leave it out.

    Call on top-level source objects. Definition members inherit their instance's
    category. Members sharing an assembly ID in the same hierarchy move together.
    """
    rule = rule_for(cfg, key, path, at)
    if rule is None or rule.get("skip"):
        return None
    if not rule.get("tag") or not rule.get("group"):
        raise ValueError(f"A rule needs a group and a tag: {rule}")
    floor = floor_of(cfg, at.Name or "", at.GetUserString("floor") or at.GetUserString("level"), z_mm)
    groups = tuple(g for g in (expand(t, path, at, floor) for t in rule["group"]) if g)
    if not groups:
        raise ValueError(f"Rule {rule} gives {path} no group")
    asset = at.GetUserString("asset")
    name = asset_name(asset) if asset else slug(expand(rule.get("type", "{user:part}"), path, at, floor)
                                                 or path.split("::")[-1])
    assembly = None
    source = rule.get("assembly")
    if source:
        kind, _, arg = source.partition(":")
        if kind == "user":
            assembly = at.GetUserString(arg) or None
        elif kind == "name":
            found = re.search(arg, at.Name or "")
            assembly = (found.group(1) if found and found.groups() else found and found.group(0)) or None
        else:
            raise ValueError(f"assembly must be user:<key> or name:<regex>, not {source!r}")
    return groups, rule["tag"], assembly, name


def keeps_textures(cfg, key, path, at):
    rule = rule_for(cfg, key, path, at)
    return rule is None or rule.get("textures", True)
