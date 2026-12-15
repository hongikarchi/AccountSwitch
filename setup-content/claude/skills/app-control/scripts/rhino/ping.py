import Rhino

doc = Rhino.RhinoDoc.ActiveDoc
result = {
    "rhino": str(Rhino.RhinoApp.Version),
    "document": doc.Name if doc else None,
    "path": doc.Path if doc else None,
    "modified": doc.Modified if doc else None,
    "units": str(doc.ModelUnitSystem) if doc else None,
    "objects": doc.Objects.Count if doc else None,
}
