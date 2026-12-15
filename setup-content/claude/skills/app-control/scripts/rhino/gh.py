# ARGS comes from rhino.mjs. Never open an editor or switch documents.
import clr
clr.AddReference("Grasshopper")
import Grasshopper as gh
from Grasshopper.Kernel.Special import GH_NumberSlider
from System import Decimal
from System.Globalization import CultureInfo


def describe(obj):
    pivot = obj.Attributes.Pivot
    item = {"id": str(obj.InstanceGuid), "name": obj.Name, "nickname": obj.NickName,
            "position": [pivot.X, pivot.Y], "selected": obj.Attributes.Selected}
    if isinstance(obj, GH_NumberSlider):
        item["value"] = str(obj.CurrentValue)
    inputs = obj.Params.Input if hasattr(obj, "Params") else [obj]
    item["sources"] = [[str(source.Attributes.GetTopLevel.DocObject.InstanceGuid)
                        for source in getattr(port, "Sources", [])] for port in inputs]
    return item


def control(doc, args):
    if args == ["solve"]:
        if not doc.Enabled or not gh.Kernel.GH_Document.EnableSolutions:
            raise RuntimeError("Grasshopper solver disabled")
        doc.NewSolution(True)
    elif len(args) == 3 and args[0] == "set":
        slider = next((o for o in doc.Objects if str(o.InstanceGuid) == args[1]), None)
        if not isinstance(slider, GH_NumberSlider):
            raise ValueError("choose a number slider ID from gh")
        value = Decimal.Parse(args[2], CultureInfo.InvariantCulture)
        if value < slider.Slider.Minimum or value > slider.Slider.Maximum:
            raise ValueError("outside slider range")
        slider.RecordUndoEvent("Set slider")
        slider.SetSliderValue(value)
        slider.ExpireSolution(False)
    elif args:
        raise ValueError("usage: gh [set <slider-id> <value> | solve]")
    return {"document": doc.DisplayName, "objects": [describe(o) for o in doc.Objects]}


canvas = gh.Instances.ActiveCanvas
if canvas is not None and canvas.Document is None and not ARGS:
    result = {"document": None, "objects": []}
elif canvas is None or canvas.Document is None:
    raise RuntimeError("open a Grasshopper document first")
else:
    result = control(canvas.Document, ARGS)
