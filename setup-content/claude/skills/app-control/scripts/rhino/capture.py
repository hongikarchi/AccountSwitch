# Saves a picture of a viewport as PNG without changing the view or the document.
# SETTINGS (set by rhino.mjs): file, view (viewport name; None for the active one), width, height.
import System.Drawing
import Rhino

doc = Rhino.RhinoDoc.ActiveDoc
view = doc.Views.ActiveView
if SETTINGS["view"]:  # noqa: F821 - set by rhino.mjs
    wanted = SETTINGS["view"].lower()  # noqa: F821
    view = next((v for v in doc.Views if v.ActiveViewport.Name.lower() == wanted), None)
    if view is None:
        raise ValueError("no viewport named " + SETTINGS["view"])  # noqa: F821

capture = Rhino.Display.ViewCapture()
capture.Width = SETTINGS["width"]  # noqa: F821
capture.Height = SETTINGS["height"]  # noqa: F821
capture.ScaleScreenItems = False
capture.DrawAxes = False
capture.DrawGrid = False
capture.DrawGridAxes = False
capture.TransparentBackground = False
bitmap = capture.CaptureToBitmap(view)
if bitmap is None:
    raise RuntimeError("Rhino made no picture of " + view.ActiveViewport.Name)
bitmap.Save(SETTINGS["file"], System.Drawing.Imaging.ImageFormat.Png)  # noqa: F821
result = {"file": SETTINGS["file"], "view": view.ActiveViewport.Name, "size": [bitmap.Width, bitmap.Height]}  # noqa: F821
