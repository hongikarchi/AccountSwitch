# Reads the open document without changing it: layers, object counts by layer and type, selection.
# OBJECTS (set by rhino.mjs) adds one line per object: id, type, layer, name, bounding box.
import Rhino

doc = Rhino.RhinoDoc.ActiveDoc
settings = Rhino.DocObjects.ObjectEnumeratorSettings()
settings.HiddenObjects = True
settings.LockedObjects = True
objects = list(doc.Objects.GetObjectList(settings))


def box(obj):
    b = obj.Geometry.GetBoundingBox(True)
    return [[b.Min.X, b.Min.Y, b.Min.Z], [b.Max.X, b.Max.Y, b.Max.Z]] if b.IsValid else None


def describe(obj):
    return {
        "id": str(obj.Id),
        "type": str(obj.ObjectType),
        "layer": doc.Layers[obj.Attributes.LayerIndex].FullPath,
        "name": obj.Attributes.Name,
        "box": box(obj),
    }


counts = {}
for obj in objects:
    layer = counts.setdefault(obj.Attributes.LayerIndex, {})
    kind = str(obj.ObjectType)
    layer[kind] = layer.get(kind, 0) + 1

result = {
    "document": doc.Name,
    "path": doc.Path,
    "units": str(doc.ModelUnitSystem),
    "objects": len(objects),
    "layers": [
        {
            "path": layer.FullPath,
            "visible": layer.IsVisible,
            "locked": layer.IsLocked,
            "current": layer.Index == doc.Layers.CurrentLayerIndex,
            "objects": counts.get(layer.Index, {}),
        }
        for layer in doc.Layers
        if not layer.IsDeleted
    ],
    "selected": [describe(obj) for obj in doc.Objects.GetSelectedObjects(False, False)],
    "views": [view.ActiveViewport.Name for view in doc.Views],
    "named_views": [doc.NamedViews[i].Name for i in range(doc.NamedViews.Count)],
}
if OBJECTS:  # noqa: F821 - set by rhino.mjs
    result["list"] = [describe(obj) for obj in objects]
