"""The arithmetic of a front: outlines, walls, regions with holes, pitched roofs. Metres, standard library only, no Rhino.

An outline runs with the building on its left: counter-clockwise for an outer ring, clockwise for a courtyard. So a wall's
x runs from its left end as a person in the street sees it, whatever way the street runs. A solid is a pair of matching loop
lists, (a, b): the outer loop first, then the holes; point i of a loop in `a` is joined to point i of the same loop in `b`."""
import math

EPS = 1e-6
WALL = 0.3                                               # a wall's thickness; only its outside is ever seen
THIN = 0.06                                              # no wall gets thinner than this near a corner


def area(ring):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) / 2.0


def clean(ring, hole=False, short=0.1, flat=0.03):
    """The ring without its closing point, without edges shorter than `short` and without points on a straight wall, turned
    the right way round and starting at its lowest point, so that the same outline always gets the same wall numbers."""
    pts = [(float(p[0]), float(p[1])) for p in ring]
    if len(pts) > 1 and math.dist(pts[0], pts[-1]) < EPS:
        pts.pop()
    changed = True
    while changed and len(pts) > 3:
        changed = False
        for i, b in enumerate(pts):
            a, c = pts[i - 1], pts[(i + 1) % len(pts)]
            ac = math.dist(a, c)
            off = abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / ac if ac > EPS else 0.0
            if math.dist(a, b) < short or off < flat:
                del pts[i]
                changed = True
                break
    if (area(pts) < 0) != hole:
        pts.reverse()
    k = min(range(len(pts)), key=lambda i: (round(pts[i][1], 2), round(pts[i][0], 2)))
    return pts[k:] + pts[:k]


def inside(p, ring):
    """Whether a line from p to the east crosses the ring an odd number of times."""
    crossings = 0
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        if (ay > p[1]) != (by > p[1]):
            crossings += ax + (bx - ax) * (p[1] - ay) / (by - ay) > p[0]
    return crossings % 2 == 1


def to_line(p, a, b):
    """Distance of p from the segment ab."""
    ux, uy = b[0] - a[0], b[1] - a[1]
    t = max(0.0, min(1.0, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / (ux * ux + uy * uy)))
    return math.dist(p, (a[0] + t * ux, a[1] + t * uy))


def within(ring, outer, tol=0.1):
    """Every point of ring lies in outer or on its edge."""
    return all(inside(p, outer) or min(to_line(p, a, b) for a, b in zip(outer, outer[1:] + outer[:1])) < tol for p in ring)


def inner_point(ring):
    """A point well inside the ring, also of an L: the middle of the widest stretch across it."""
    ys = sorted(p[1] for p in ring)
    best = (0.0, ring[0])
    for k in range(1, 8):
        y = ys[0] + (ys[-1] - ys[0]) * (k / 8.0 + 0.0007)
        xs = sorted(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
                    for a, b in zip(ring, ring[1:] + ring[:1]) if (a[1] > y) != (b[1] > y))
        for x0, x1 in zip(xs[::2], xs[1::2]):
            best = max(best, (x1 - x0, ((x0 + x1) / 2.0, y)))
    return best[1]


class Edge:
    """One wall. x: metres from its left end seen from outside; d: metres into the building (negative: out to the street)."""

    def __init__(self, name, before, p, q, after):
        self.id, self.p, self.q = name, p, q
        self.w = math.dist(p, q)
        self.u = ((q[0] - p[0]) / self.w, (q[1] - p[1]) / self.w)
        self.n = (self.u[1], -self.u[0])                 # out of the building
        self.bearing = math.degrees(math.atan2(self.n[0], self.n[1])) % 360.0
        self.left, self.right = self._tan(before, p, q), self._tan(p, q, after)

    @staticmethod
    def _tan(a, b, c):
        """Where the mitre at b runs: along the wall this many metres for each metre of depth."""
        turn = math.atan2(c[1] - b[1], c[0] - b[0]) - math.atan2(b[1] - a[1], b[0] - a[0])
        turn = (turn + math.pi) % (2 * math.pi) - math.pi
        return max(-3.0, min(3.0, math.tan(turn / 2.0)))

    def at(self, x, d=0.0, mitre=False):
        """The plan point. With mitre, the wall's two ends follow the corner, so that neighbours meet without a gap."""
        if mitre and x < EPS:
            x = d * self.left
        elif mitre and x > self.w - EPS:
            x = self.w - d * self.right
        return (self.p[0] + self.u[0] * x - self.n[0] * d, self.p[1] + self.u[1] * x - self.n[1] * d)


def edges(loops, block):
    """The walls of a block, numbered `<block>.<n>` through the outer ring and then the courtyards."""
    out = []
    for ring in loops:
        for i, p in enumerate(ring):
            out.append(Edge("%d.%d" % (block, len(out) + 1), ring[i - 1], p, ring[(i + 1) % len(ring)],
                            ring[(i + 2) % len(ring)]))
    return out


def regions(rect, holes):
    """rect (x0, x1, z0, z1) less the rectangles in holes -> [[outer, hole, ...], ...], loops of (x, z).

    A hole may reach the rectangle's side (a door, a glazed corner) and holes may overlap."""
    def stops(lo, hi, values):
        out = [lo]
        for v in sorted(values):
            if out[-1] + 1e-4 < v < hi - 1e-4:
                out.append(v)
        return out + [hi]

    x0, x1, z0, z1 = rect
    xs = stops(x0, x1, [v for h in holes for v in h[:2]])
    zs = stops(z0, z1, [v for h in holes for v in h[2:]])
    n, m = len(xs) - 1, len(zs) - 1

    def solid(i, j):
        if not (0 <= i < n and 0 <= j < m):
            return False
        x, z = (xs[i] + xs[i + 1]) / 2.0, (zs[j] + zs[j + 1]) / 2.0
        return not any(h[0] < x < h[1] and h[2] < z < h[3] for h in holes)

    full = [[solid(i, j) for j in range(-1, m + 1)] for i in range(-1, n + 1)]
    nxt = {}
    for i in range(n):
        for j in range(m):
            if not full[i + 1][j + 1]:
                continue
            for di, dj, a, b in ((0, -1, (i, j), (i + 1, j)), (1, 0, (i + 1, j), (i + 1, j + 1)),
                                 (0, 1, (i + 1, j + 1), (i, j + 1)), (-1, 0, (i, j + 1), (i, j))):
                if not full[i + 1 + di][j + 1 + dj]:
                    if a in nxt:
                        raise ValueError("two openings touch at one corner only, at x %.2f, z %.2f: move one by 2 cm"
                                         % (xs[a[0]], zs[a[1]]))
                    nxt[a] = b
    outer, inner = [], []
    while nxt:
        p = start = next(iter(nxt))
        loop = []
        while True:
            loop.append(p)
            p = nxt.pop(p)
            if p == start:
                break
        loop = [b for a, b, c in zip(loop[-1:] + loop[:-1], loop, loop[1:] + loop[:1])
                if (b[0] - a[0]) * (c[1] - b[1]) != (b[1] - a[1]) * (c[0] - b[0])]
        loop = [(xs[i], zs[j]) for i, j in loop]
        (outer if area(loop) > 0 else inner).append(loop)
    out = [[o] for o in outer]
    for h in inner:                                      # the smallest outer loop around it
        home = [r for r in out if within(h, r[0], 1e-3)]
        min(home, key=lambda r: area(r[0])).append(h)
    return out


def slab(edge, loops, d0, d1, base, mitre=True):
    """A plate lying in the wall: the (x, z) loops between the depths d0 (nearer the street) and d1. base: the z of z = 0."""
    return tuple([[edge.at(x, d, mitre) + (base + z,) for x, z in loop] for loop in loops] for d in (d0, d1))


def rect(x0, x1, z0, z1):
    return [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]


def box(edge, x0, x1, z0, z1, d0, d1, base, mitre=False):
    return slab(edge, [rect(x0, x1, z0, z1)], d0, d1, base, mitre)


def prism(loops, z0, z1):
    """Plan loops between two heights."""
    return tuple([[p + (z,) for p in loop] for loop in loops] for z in (z0, z1))


def profile(edge, pts, x0, x1, base):
    """A section [(d, z), ...] drawn along the wall from x0 to x1."""
    return tuple([[edge.at(x, d) + (base + z,) for d, z in pts]] for x in (x0, x1))


def offset(ring, d):
    """The ring moved into the building by d (out of it: negative)."""
    walls = [Edge("", ring[i - 1], p, ring[(i + 1) % len(ring)], ring[(i + 2) % len(ring)]) for i, p in enumerate(ring)]
    return [e.at(0.0, d, True) for e in walls]


def convex(ring):
    return all((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > -EPS
               for a, b, c in zip(ring, ring[1:] + ring[:1], ring[2:] + ring[:2]))


def clip(poly, f):
    """A convex polygon cut down to the side on which the linear f is not positive."""
    out = []
    for a, b in zip(poly, poly[1:] + poly[:1]):
        fa, fb = f(a), f(b)
        if fa <= EPS:
            out.append(a)
        if (fa < -EPS and fb > EPS) or (fa > EPS and fb < -EPS):
            t = fa / (fa - fb)
            out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    return out


class Pitched:
    """A roof that rises from the walls named as eaves, each at the same pitch, and is everywhere the lowest of those planes.

    One eaves wall gives a shed roof, two opposite ones a gable, all of them a hip. Only for an outline without an inward
    corner: there the lowest plane is the true roof."""

    def __init__(self, ring, eaves, pitch_deg):
        if not convex(ring):
            raise ValueError("a pitched roof needs an outline without an inward corner")
        self.ring, self.eaves, self.k = ring, eaves, math.tan(math.radians(pitch_deg))

    def plane(self, e, p):
        return -self.k * ((p[0] - e.p[0]) * e.n[0] + (p[1] - e.p[1]) * e.n[1])

    def z(self, p):
        """The roof's height over the top of the wall."""
        return min(self.plane(e, p) for e in self.eaves)

    def plates(self, overhang, thick, top):
        out = []
        for e in self.eaves:
            poly = offset(self.ring, -overhang) if overhang > EPS else list(self.ring)
            for other in self.eaves:
                if other is not e and len(poly) > 2:
                    poly = clip(poly, lambda p: self.plane(e, p) - self.plane(other, p))
            if len(poly) > 2 and area(poly) > 0.01:
                out.append(tuple([[p + (top + self.plane(e, p) + up,) for p in poly]] for up in (0.0, thick)))
        return out

    def fill(self, e, top, t):
        """The wall between its top and the roof over a wall that is no eaves (a gable's triangle), or None."""
        stops = {0.0, e.w}
        for a in self.eaves:
            for b in self.eaves:                         # where two roof planes meet over this wall
                f0, f1 = (self.plane(a, e.at(x)) - self.plane(b, e.at(x)) for x in (0.0, e.w))
                if f0 * f1 < -EPS:
                    stops.add(e.w * f0 / (f0 - f1))
        xs = sorted(stops)
        if max(self.z(e.at(x)) for x in xs) < 0.02:
            return None
        if self.z(e.at(xs[0])) > 0.02:                   # a high end: stop short of the neighbour, which fills the corner
            xs[0] = min(t * 1.02, e.w / 4.0)
        if self.z(e.at(xs[-1])) > 0.02:
            xs[-1] = max(e.w - t * 1.02, e.w * 0.75)
        ends = [(xs[0], False), (xs[-1], False)]
        crown = [(x, True) for x in reversed(xs) if self.z(e.at(x)) > 0.02]
        return tuple([[e.at(x, d) + (top + (max(0.005, self.z(e.at(x, d))) if up else 0.0),) for x, up in ends + crown]]
                     for d in (0.0, t))
