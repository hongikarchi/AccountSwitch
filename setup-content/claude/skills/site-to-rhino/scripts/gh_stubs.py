"""Stand-ins for Rhino and Grasshopper.

Fake modules that let the component sources run in plain Python, unchanged. Parsing, coordinates, counting and
texture coordinates are all tested this way, with Rhino closed.

    from gh_stubs import install, run
    install()
    g = run("<built>/1_importer.py", folder="<folder with .shp files>")
    print(g["info"])

What the stand-ins can NOT show (only a real Rhino and a live canvas can):
  - the true shape of a Brep, an extrusion or a triangulation (rhino_check.py runs the same sources on the real
    RhinoCommon, without a window)
  - how Grasshopper passes values into a script component (without a type hint geometry arrives as System.Guid:
    references/traps.md C1)
So passing here is not passing on the canvas. Both steps are needed.
"""
import collections
import math
import os
import sys
import types


# --- geometry -----------------------------------------------------------------------------------------------------
class Point3d:
    __slots__ = ("X", "Y", "Z")

    def __init__(self, x, y, z=0.0):
        self.X, self.Y, self.Z = x, y, z

    def DistanceTo(self, o):
        return math.sqrt((self.X - o.X) ** 2 + (self.Y - o.Y) ** 2 + (self.Z - o.Z) ** 2)

    def __repr__(self):
        return "Pt(%.1f,%.1f,%.1f)" % (self.X, self.Y, self.Z)


class Vector3d:
    def __init__(self, x, y, z):
        self.X, self.Y, self.Z = x, y, z


Vector3d.ZAxis = Vector3d(0, 0, 1)


class Plane:
    def __init__(self, o=None, n=None):
        self.Origin, self.Normal = o, n

    def __repr__(self):
        return "Plane(%s)" % (self.Origin,)


Plane.WorldXY = Plane()


class CurveOrientation:
    Clockwise = "CW"
    CounterClockwise = "CCW"
    Undefined = "?"


class ArchivableDictionary(dict):
    def Set(self, k, v):
        self[k] = v

    @property
    def Count(self):
        return len(self)

    @property
    def Keys(self):
        return list(self.keys())


class GeometryBase:
    def __init__(self):
        self.UserDictionary = ArchivableDictionary()


class Polyline:
    def __init__(self, pts=None):
        self._p = list(pts or [])

    def Add(self, p):
        self._p.append(p)

    @property
    def Count(self):
        return len(self._p)

    def __getitem__(self, i):
        return self._p[i]


def signed_area(ps):
    """Positive = counter-clockwise. A shapefile's outer ring comes in negative (clockwise)."""
    s = 0.0
    for i in range(len(ps) - 1):
        s += ps[i].X * ps[i + 1].Y - ps[i + 1].X * ps[i].Y
    return s / 2.0


class Curve(GeometryBase):
    pass


class PolylineCurve(Curve):
    def __init__(self, pl):
        super().__init__()
        self.pts = list(pl._p)

    def TryGetPolyline(self):
        return True, Polyline(self.pts)

    def DuplicateCurve(self):
        c = PolylineCurve(Polyline(self.pts))
        c.UserDictionary.update(self.UserDictionary)
        return c

    def Duplicate(self):
        return self.DuplicateCurve()

    def Reverse(self):
        self.pts.reverse()
        return True

    def ClosedCurveOrientation(self, plane=None):
        return (CurveOrientation.Clockwise if signed_area(self.pts) < 0
                else CurveOrientation.CounterClockwise)

    @property
    def IsClosed(self):
        return len(self.pts) > 2 and self.pts[0].DistanceTo(self.pts[-1]) < 1e-9


class _Brep:
    def __init__(self, pts, h):
        self.pts, self.h = pts, h

    @property
    def IsSolid(self):
        return True


class Extrusion:
    def __init__(self, pts, h):
        self.pts, self.h = pts, h

    def ToBrep(self):
        return _Brep(self.pts, self.h)

    @staticmethod
    def Create(crv, h, cap):
        if not isinstance(crv, PolylineCurve) or len(crv.pts) < 4:
            return None
        # The direction mistake is caught here: pushed while still clockwise, a mass goes underground (traps B1)
        assert crv.ClosedCurveOrientation() == CurveOrientation.CounterClockwise, \
            "turn the curve counter-clockwise before Extrusion.Create (traps B1)"
        return Extrusion(crv.pts, h)


class AreaMassProperties:
    def __init__(self, a):
        self.Area = a

    @staticmethod
    def Compute(crv, tol=None):
        return AreaMassProperties(abs(signed_area(getattr(crv, "pts", []))))


class BoundingBox:
    Empty = None

    def __init__(self):
        self.lo = [1e30, 1e30, 1e30]
        self.hi = [-1e30, -1e30, -1e30]


class Point3dList(list):
    def Add(self, *a):
        self.append(a[0] if len(a) == 1 else Point3d(*a))

    @property
    def Count(self):
        return len(self)


class _Rows(list):
    @property
    def Count(self):
        return len(self)

    def Clear(self):
        del self[:]


class _Vertices(_Rows):
    def Add(self, x, y, z):
        self.append(Point3d(x, y, z))
        return len(self) - 1

    def SetVertex(self, i, x, y, z):
        self[i] = Point3d(x, y, z)
        return True


MeshFace = collections.namedtuple("MeshFace", "A B C D")


class _Faces(_Rows):
    def AddFace(self, a, b, c):
        self.append(MeshFace(a, b, c, c))                # D equal to C: a triangle, as in Rhino
        return len(self) - 1


class _TextureCoordinates(_Rows):
    def Add(self, u, v):
        self.append((u, v))
        return len(self) - 1


class _Normals:
    def ComputeNormals(self):
        return True


def delaunay(pts):
    """Bowyer-Watson on (x, y): a plain stand-in for Rhino's triangulation, good for a few thousand points."""
    n = len(pts)
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    span = max(max(xs) - min(xs), max(ys) - min(ys), 1.0)
    cx, cy = (max(xs) + min(xs)) / 2.0, (max(ys) + min(ys)) / 2.0
    p = list(pts) + [(cx - 20.0 * span, cy - span), (cx + 20.0 * span, cy - span), (cx, cy + 20.0 * span)]

    def circle(a, b, c):
        ax, ay, bx, by, qx, qy = p[a][0], p[a][1], p[b][0], p[b][1], p[c][0], p[c][1]
        d = 2.0 * (ax * (by - qy) + bx * (qy - ay) + qx * (ay - by))
        if abs(d) < 1e-18:
            return (0.0, 0.0, -1.0)
        ux = ((ax * ax + ay * ay) * (by - qy) + (bx * bx + by * by) * (qy - ay) + (qx * qx + qy * qy) * (ay - by)) / d
        uy = ((ax * ax + ay * ay) * (qx - bx) + (bx * bx + by * by) * (ax - qx) + (qx * qx + qy * qy) * (bx - ax)) / d
        return (ux, uy, (ax - ux) ** 2 + (ay - uy) ** 2)

    tris = {(n, n + 1, n + 2): circle(n, n + 1, n + 2)}
    for i in sorted(range(n), key=lambda k: p[k][0]):
        x, y = p[i]
        bad = [t for t, (ux, uy, r2) in tris.items() if (x - ux) ** 2 + (y - uy) ** 2 < r2]
        edges = collections.Counter()
        for t in bad:
            del tris[t]
            for e in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                edges[tuple(sorted(e))] += 1
        for (a, b), cnt in edges.items():
            if cnt == 1:
                tris[(a, b, i)] = circle(a, b, i)
    out = []
    for a, b, c in tris:
        if max(a, b, c) >= n:
            continue
        area = (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[c][0] - p[a][0]) * (p[b][1] - p[a][1])
        out.append((a, b, c) if area > 0 else (a, c, b))
    return out


class Mesh(GeometryBase):
    def __init__(self):
        super().__init__()
        self.Vertices = _Vertices()
        self.Faces = _Faces()
        self.TextureCoordinates = _TextureCoordinates()
        self.Normals = _Normals()

    def Compact(self):
        return True

    @staticmethod
    def CreateFromTessellation(points, edges, plane, allow_new_vertices):
        pts = list(points)
        if len(pts) < 3:
            return None
        m = Mesh()
        for q in pts:
            m.Vertices.Add(q.X, q.Y, 0.0)          # flat, as if the heights were lost: the component restores them
        for a, b, c in delaunay([(q.X, q.Y) for q in pts]):
            m.Faces.AddFace(a, b, c)
        return m


# --- Grasshopper ----------------------------------------------------------------------------------------------------
class GH_Path:
    def __init__(self, *i):
        self.idx = tuple(i)

    def __hash__(self):
        return hash(self.idx)

    def __eq__(self, o):
        return isinstance(o, GH_Path) and self.idx == o.idx

    def __repr__(self):
        return "{%s}" % ";".join(map(str, self.idx))


class _DataTree:
    def __init__(self):
        self.d = collections.OrderedDict()

    def Add(self, item, path):
        self.d.setdefault(path, []).append(item)

    @property
    def Paths(self):
        return list(self.d.keys())

    def Branch(self, p):
        return self.d[p]

    def count(self):
        return sum(len(v) for v in self.d.values())


class _DataTreeMeta(type):
    def __getitem__(cls, _t):
        return _DataTree


class DataTree(metaclass=_DataTreeMeta):
    pass


class _Level:
    Warning = "Warning"
    Error = "Error"
    Remark = "Remark"


class _Component:
    InstanceGuid = "stub-component"

    def __init__(self):
        self.messages = []

    def AddRuntimeMessage(self, level, msg):
        self.messages.append((level, msg))

    def OnPingDocument(self):
        return None


class GhEnv:
    def __init__(self):
        self.Component = _Component()


# --- document -------------------------------------------------------------------------------------------------------
class _UnitSystem:
    Meters = "Meters"
    Millimeters = "Millimeters"
    Centimeters = "Centimeters"


class _RhinoMath:
    @staticmethod
    def UnitScale(frm, to):
        return {"Millimeters": 1000.0, "Centimeters": 100.0, "Meters": 1.0}[to]


class _Doc:
    ModelUnitSystem = "Millimeters"
    ModelAbsoluteTolerance = 0.001


DOC = _Doc()


class Layer:
    def __init__(self):
        self.Name, self.ParentLayerId, self.Id = "", None, None


class ObjectAttributes:
    def __init__(self):
        self.LayerIndex, self.Name, self.MaterialIndex, self.MaterialSource = -1, "", -1, None


class Material:
    def __init__(self):
        self.Name, self.bitmap = "", None

    def SetBitmapTexture(self, path):
        self.bitmap = path
        return True


class ObjectMaterialSource:
    MaterialFromLayer = "layer"
    MaterialFromObject = "object"


class _Layers(list):
    def path(self, i):
        lay = self[i]
        up = [k for k, l in enumerate(self) if l.Id == lay.ParentLayerId and lay.ParentLayerId is not None]
        return (self.path(up[0]) + "::" if up else "") + lay.Name

    def FindByFullPath(self, full, default):
        for i in range(len(self)):
            if self.path(i) == full:
                return i
        return default

    def Add(self, lay):
        lay.Id = "layer-%d" % len(self)
        self.append(lay)
        return len(self) - 1


class _Materials(list):
    def Add(self, m):
        self.append(m)
        return len(self) - 1


class _Objects(dict):
    def AddMesh(self, mesh, attr):
        oid = "object-%d" % (len(self) + getattr(self, "deleted", 0))
        self[oid] = (mesh, attr)
        return oid

    def Delete(self, oid, quiet):
        self.deleted = getattr(self, "deleted", 0) + 1
        return self.pop(oid, None) is not None


class _Views:
    def Redraw(self):
        pass


class ActiveDoc:
    """The Rhino document that a bake writes into."""

    def __init__(self):
        self.Layers, self.Materials, self.Objects, self.Views = _Layers(), _Materials(), _Objects(), _Views()


class _RhinoDoc:
    ActiveDoc = None


def install(unit_system="Millimeters"):
    """Put the fake Rhino and Grasshopper modules into sys.modules."""
    DOC.ModelUnitSystem = unit_system
    _RhinoDoc.ActiveDoc = ActiveDoc()

    rhino = types.ModuleType("Rhino")
    rhino.RhinoMath = _RhinoMath
    rhino.UnitSystem = _UnitSystem
    rhino.RhinoDoc = _RhinoDoc

    geom = types.ModuleType("Rhino.Geometry")
    for n, v in (("Point3d", Point3d), ("Vector3d", Vector3d), ("Plane", Plane),
                 ("Polyline", Polyline), ("Curve", Curve),
                 ("PolylineCurve", PolylineCurve), ("GeometryBase", GeometryBase),
                 ("Extrusion", Extrusion), ("AreaMassProperties", AreaMassProperties),
                 ("CurveOrientation", CurveOrientation), ("BoundingBox", BoundingBox), ("Mesh", Mesh)):
        setattr(geom, n, v)
    rhino.Geometry = geom

    coll = types.ModuleType("Rhino.Collections")
    coll.Point3dList = Point3dList
    rhino.Collections = coll

    dobj = types.ModuleType("Rhino.DocObjects")
    for n, v in (("Layer", Layer), ("ObjectAttributes", ObjectAttributes), ("Material", Material),
                 ("ObjectMaterialSource", ObjectMaterialSource)):
        setattr(dobj, n, v)
    rhino.DocObjects = dobj

    sctx = types.ModuleType("scriptcontext")
    sctx.doc = DOC
    sctx.sticky = {}

    ghm = types.ModuleType("Grasshopper")
    ghm.DataTree = DataTree
    ghk = types.ModuleType("Grasshopper.Kernel")
    ghk.GH_RuntimeMessageLevel = _Level
    ghkd = types.ModuleType("Grasshopper.Kernel.Data")
    ghkd.GH_Path = GH_Path
    ghks = types.ModuleType("Grasshopper.Kernel.Special")
    ghk.Data, ghk.Special = ghkd, ghks
    ghm.Kernel = ghk

    sys.modules.update({
        "Rhino": rhino, "Rhino.Geometry": geom, "Rhino.Collections": coll, "Rhino.DocObjects": dobj,
        "scriptcontext": sctx,
        "Grasshopper": ghm, "Grasshopper.Kernel": ghk,
        "Grasshopper.Kernel.Data": ghkd, "Grasshopper.Kernel.Special": ghks,
    })


# Default value of every input of a component (a name that was never declared would raise NameError)
DEFAULT_INPUTS = {
    "1_importer": dict(folder=None, pick=None, crs=None, anchor=None,
                       decode=None, doc_units=None, make_list=False),
    "2_site": dict(parcel=None, parcel_attr=None, topo=None, topo_attr=None,
                   query=None, radius=None),
    "3_mass": dict(bldg=None, attr=None, floor_h=None, min_h=None, rules=None),
    "4_terrain": dict(topo=None, topo_attr=None, site=None, radius=None, step=None,
                      ortho=None, anchor=None, crs=None, bake=False),
}


def run(path, **inputs):
    """Run a component source and return its global namespace.

    path is a file such as components/2_site.py. Its name without the ending picks the row of DEFAULT_INPUTS,
    which inputs then override.
    """
    key = os.path.splitext(os.path.basename(path))[0]
    g = dict(DEFAULT_INPUTS.get(key, {}))
    g["ghenv"] = GhEnv()
    g.update(inputs)
    with open(path, "r", encoding="utf-8") as f:
        src = f.read()
    exec(compile(src, path, "exec"), g)
    return g
