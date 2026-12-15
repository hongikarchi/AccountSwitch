"""Saved views in the 2021-compatible file format, written with SDK 2025+: config `views`, then one plan cut per `floors.plans`."""

import ctypes as C
import math


def scene_names(cfg):
    floors = cfg.get("floors") or {}
    return [v["name"] for v in cfg.get("views", [])] + [f"{f} plan" for f in floors.get("plans", [])]


def add_scenes(api, model, cfg):
    """Snapshot the model camera and the active cut together into each scene."""
    if not hasattr(api.su, "SUSceneGetActiveSectionPlanes"):
        raise ValueError("Floor scenes require the SketchUp 2025+ SDK")
    entities = api.get("ModelGetEntities", model)
    camera = api.get("ModelGetCamera", model)
    options = api.get("ModelGetRenderingOptions", model)
    setting = api.get("TypedValueCreate")
    for option, value in ((b"DisplaySectionPlanes", False), (b"DisplaySectionCuts", True)):
        api.call("TypedValueSetBool", setting, value)
        api.call("RenderingOptionsSetValue", options, option, setting)
    api.call("TypedValueRelease", api.out(setting))

    floors = cfg.get("floors") or {}
    shots = [(view, None) for view in cfg.get("views", [])] + [(floors, f) for f in floors.get("plans", [])]
    front = None
    for view, floor in shots:
        if floor:
            z = floors["levels_mm"][floor] + floors["cut_above_mm"]
            target = floors["plan_target_mm"]
            plane = api.get("SectionPlaneCreate")
            equation = (C.c_double * 4)(0, 0, -1, z / 25.4)
            api.call("SectionPlaneSetPlane", plane, api.out(equation))
            api.call("SectionPlaneSetName", plane, f"{floor} plan cut".encode())
            api.call("EntitiesAddSectionPlanes", entities, 1, api.out(plane))
            api.call("EntitiesSetActiveSectionPlane", entities, plane)
            name = f"{floor} plan"
            eye = (*target[:2], z + 30000)
            up = api.Point(0, 1, 0)
            api.call("CameraSetPerspective", camera, False)
            api.call("CameraSetOrthographicFrustumHeight", camera, C.c_double(floors["plan_height_mm"] / 25.4))
        else:
            name = view["name"]
            target = view["target"]
            eye = view["eye"]
            up = api.Point(0, 0, 1)
            api.call("CameraSetPerspective", camera, True)
            api.call("CameraSetFOVIsHeight", camera, False)
            # lens in mm on a 36 mm wide picture
            api.call("CameraSetPerspectiveFrustumFOV", camera, C.c_double(math.degrees(2 * math.atan(18 / view["lens"]))))
        eye, target = (api.Point(*(x / 25.4 for x in p)) for p in (eye, target))
        api.call("CameraSetOrientation", camera, api.out(eye), api.out(target), api.out(up))
        scene = api.get("SceneCreate")
        api.call("SceneSetName", scene, name.encode())
        api.call("SceneSetFlags", scene, 0)
        api.call("SceneSetUseCamera", scene, True)
        api.call("SceneSetUseSectionPlanes", scene, True)
        api.call("ModelAddScenes", model, 1, api.out(scene))
        if api.number("SceneGetNumActiveSectionPlanes", scene) != int(bool(floor)):
            raise RuntimeError(f"Incorrect saved section in {name}")
        if front is None:
            front = scene
    if front is not None:
        api.call("ModelSetActiveScene", model, front)
        api.call("SceneActivate", front)
