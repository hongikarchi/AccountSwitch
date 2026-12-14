"""Rhino 8 inside this Python process, without a window, and the component sources run in it unchanged.

Used by site_model.py (the model in one command) and rhino_check.py (the checks on the real RhinoCommon). It needs
Rhino 8 on this PC and uses its licence. It opens no document of the user's and touches no Rhino that is running.

    host = Host(rhino_system)
    doc = host.new_document("mm")
    A = host.run("<built>/1_importer.py", folder="...")       # the component's global names, outputs included
    host.leave(code)                                          # the only safe way out of the process
"""
import os
import sys
import types

from gh_stubs import DEFAULT_INPUTS

DEFAULT_RHINO = r"C:\Program Files\Rhino 8\System"
UNITS = {"mm": ("Millimeters", 1000.0), "m": ("Meters", 1.0)}


class Host:
    def __init__(self, rhino_system=DEFAULT_RHINO):
        if not os.path.isdir(rhino_system):
            raise SystemExit("Rhino 8 is not at %s: give its System folder with --rhino-system" % rhino_system)
        import rhinoinside
        rhinoinside.load(rhino_system)
        import clr
        import Rhino
        import System
        clr.AddReference(os.path.join(os.path.dirname(rhino_system.rstrip("\\/")), "Plug-ins", "Grasshopper",
                                      "Grasshopper.dll"))
        import Grasshopper as real_gh
        import Grasshopper.Kernel.Data                   # noqa: F401  (loaded now, found by name later)
        import Grasshopper.Kernel.Special                # noqa: F401

        # Rhino's own Python reads DataTree[object] as a tree of System.Object; plain pythonnet does not. A module
        # that stands in front of Grasshopper answers that one name, so that the sources still run unchanged.
        class DataTree:
            def __class_getitem__(cls, t):
                return real_gh.DataTree[System.Object if t is object else t]

        front = types.ModuleType("Grasshopper")
        front.__path__ = []
        front.__getattr__ = lambda name: getattr(real_gh, name)
        front.DataTree = DataTree
        sys.modules["Grasshopper"] = front
        self.sc = types.ModuleType("scriptcontext")
        sys.modules["scriptcontext"] = self.sc

        self.Rhino, self.System, self.DataTree = Rhino, System, DataTree
        self.GH_Path = real_gh.Kernel.Data.GH_Path
        self.version = str(Rhino.RhinoApp.Version)
        self.warnings = []
        host = self

        class Component:
            InstanceGuid = "site-to-rhino"

            def AddRuntimeMessage(self, level, msg):
                host.warnings.append(str(msg))
                print("   (warning from the component) %s" % msg)

            def OnPingDocument(self):
                return None

        self.env = types.SimpleNamespace(Component=Component())

    def new_document(self, unit):
        """A headless document; the components work in it from now on."""
        doc = self.Rhino.RhinoDoc.CreateHeadless(None)
        doc.ModelUnitSystem = getattr(self.Rhino.UnitSystem, UNITS[unit][0])
        self.sc.doc, self.sc.sticky = doc, {}
        return doc

    def run(self, path, **inputs):
        key = os.path.splitext(os.path.basename(path))[0]
        g = dict(DEFAULT_INPUTS.get(key, {}))
        g["ghenv"] = self.env
        g.update(inputs)
        with open(path, "r", encoding="utf-8") as f:
            exec(compile(f.read(), path, "exec"), g)
        return g

    def tree(self, things):
        """A list as a tree of one branch, as Grasshopper makes it for a tree input."""
        t = self.DataTree[object]()
        for x in things:
            t.Add(x, self.GH_Path(0))
        return t

    @staticmethod
    def items(tree):
        return [x for p in tree.Paths for x in tree.Branch(p)]

    def layer(self, full, colour):
        """Index of the layer 'parent::child', made when it is not there."""
        doc, parent, index = self.sc.doc, None, -1
        names = full.split("::")
        for k in range(len(names)):
            index = doc.Layers.FindByFullPath("::".join(names[:k + 1]), -1)
            if index < 0:
                lay = self.Rhino.DocObjects.Layer()
                lay.Name = names[k]
                lay.Color = self.System.Drawing.Color.FromArgb(*colour)
                if parent is not None:
                    lay.ParentLayerId = parent
                index = doc.Layers.Add(lay)
            parent = doc.Layers[index].Id
        return index

    @staticmethod
    def leave(code):
        """End the process. With Rhino loaded, pythonnet's finalizer otherwise throws at Python's shutdown ("GIL
        must always be released") and the exit code is lost. Everything must be written before."""
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(code)
