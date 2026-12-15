"""Orient the faces in one leaf collection after SketchUp has welded its edges."""
import ctypes as C
from collections import defaultdict
from math import cos, radians

COPLANAR_COSINE = cos(radians(0.1))


def repair(api, entities):
    """Return counts of flipped faces and islands with contradictory winding.

    A shared two-face edge fixes their relative orientation. An open patch keeps
    the majority of its existing front faces. Only a closed, orientable shell
    has an objectively distinguishable outside, measured by its signed volume.
    """
    faces = api.many("Entities", "Faces", entities)
    if not faces:
        return 0, 0
    face_ids = [f.value for f in faces]
    planes = {}
    plane = (C.c_double * 4)()
    for face in faces:
        api.call("FaceGetPlane", face, api.out(plane))
        planes[face.value] = tuple(plane)
    neighbours = defaultdict(list)
    boundary = set()
    count = api.number("EntitiesGetNumEdges", entities, False)
    edges = (api.Ref * count)()
    used = api.Size()
    api.call("EntitiesGetEdges", entities, False, count, edges, api.out(used))
    pair = (api.Ref * 2)()
    first, second = C.c_bool(), C.c_bool()
    for ptr in edges[:used.value]:
        edge = api.Ref(ptr)
        n = api.number("EdgeGetNumFaces", edge)
        if n == 0:
            continue
        attached = pair if n <= 2 else (api.Ref * n)()
        api.call("EdgeGetFaces", edge, n, attached, api.out(used))
        if n != 2:
            boundary.update(attached[:n])
            continue
        a, b = pair
        api.call("EdgeReversedInFace", edge, api.Ref(a), api.out(first))
        api.call("EdgeReversedInFace", edge, api.Ref(b), api.out(second))
        invert = first.value == second.value
        # Compare normals in the consistent winding. A folded-back or
        # double-sided sheet should retain its crease, even when its faces
        # lie in the same mathematical plane.
        normal_a, normal_b = planes[a], planes[b]
        dot = sum(normal_a[i] * normal_b[i] for i in range(3))
        if (-dot if invert else dot) >= COPLANAR_COSINE:
            api.call("EdgeSetSoft", edge, True)
            api.call("EdgeSetSmooth", edge, True)
        neighbours[a].append((b, invert))
        neighbours[b].append((a, invert))

    flipped = conflicts = 0
    seen = {}
    area = C.c_double()
    for seed in face_ids:
        if seed in seen:
            continue
        seen[seed] = False
        stack = [seed]
        island = []
        consistent = True
        while stack:
            current = stack.pop()
            island.append(current)
            for other, invert in neighbours[current]:
                orientation = seen[current] ^ invert
                if other in seen:
                    if seen[other] != orientation:
                        consistent = False
                else:
                    seen[other] = orientation
                    stack.append(other)
        if not consistent:
            conflicts += 1
            continue

        reverse_island = sum(seen[i] for i in island) > len(island) / 2
        if boundary.isdisjoint(island):
            volume_times_three = 0.0
            for ptr in island:
                face = api.Ref(ptr)
                api.call("FaceGetArea", face, api.out(area))
                volume_times_three += (1 if seen[ptr] else -1) * planes[ptr][3] * area.value
            if abs(volume_times_three) > 1e-10:
                reverse_island = volume_times_three < 0
        for ptr in island:
            if seen[ptr] ^ reverse_island:
                api.call("FaceReverse", api.Ref(ptr))
                flipped += 1
    return flipped, conflicts
