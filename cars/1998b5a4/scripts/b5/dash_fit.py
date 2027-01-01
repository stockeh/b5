"""Seat the upper dash against the inside of the lower windshield frit."""

import bmesh
import numpy as np
from mathutils.bvhtree import BVHTree
from parts import mat, mesh, tube


def parked_wipers(objects):
    """Seat the low-profile blades and spring arms on the finished windshield."""
    cowl = objects["aud_s4_00_lod0_body_plastic2_"].data
    band = objects["aud_s4_00_lod0_body_black_glass_"].data
    glass = BVHTree.FromPolygons([v.co for v in band.vertices], [p.vertices[:] for p in band.polygons])
    # Remove the articulated blade frames. Keep the original spindle feet,
    # cowl and rubber seals, including their shared texture coordinates.
    bm = bmesh.new()
    bm.from_mesh(cowl)
    keep = {v for v in bm.verts if v.co.z < 0.886}
    pending = list(keep)
    while pending:
        v = pending.pop()
        for edge in v.link_edges:
            other = edge.other_vert(v)
            if other not in keep:
                keep.add(other)
                pending.append(other)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v not in keep], context="VERTS")
    bm.to_mesh(cowl)
    bm.free()
    cowl.update()

    graphite = mat("B5 wiper graphite", "#25292c", metal=0.17, rough=0.45)
    rubber = mat("B5 wiper rubber", "#101214", rough=0.67)

    def loft(name, sections, material):
        verts, faces = [], []
        for x, y, z, profile in sections:
            start = len(verts)
            for dx, dz in profile:
                verts.append((x + dx / 1000, y, z + dz / 1000))
            count = len(profile)
            if start:
                for j in range(count):
                    a, b = start + j, start + (j + 1) % count
                    faces.append((a - count, a, b, b - count))
        faces.extend([tuple(range(count)), tuple(reversed(range(start, start + count)))])
        mesh(name, verts, faces, material, smooth=False)

    # Blade stations follow the two original sweep arcs. Project the
    # wiping lip onto the ceramic band rather than floating a straight bar.
    for stations, pivot in [
        ([(-0.377, -1.012), (-0.227, -1.034), (-0.142, -1.040),
          (-0.052, -1.047), (0.115, -1.058)], (-1.046, -0.504, 0.899)),
        ([(0.161, -1.065), (0.306, -1.028), (0.388, -1.008),
          (0.473, -0.986), (0.634, -0.926)], (-1.141, 0.016, 0.896)),
    ]:
        ys, xs = np.array(stations).T

        def contact(y):
            x = np.interp(y, ys, xs)
            return glass.ray_cast((x, y, 1.1), (0, 0, -1))[0]

        blade = [(-0.6, -1), (0.6, -0.3), (-1, 4), (4, 7), (3, 10),
                 (-4, 11), (-10, 4), (-9, 0), (-3, 2)]
        loft("Wiper blade", [(*contact(y), blade) for y in np.linspace(ys[0], ys[-1], 25)], rubber)
        x, y, z = contact(ys[2])
        sections = []
        for offset, height in [(-32, 19), (-24, 31), (23, 31), (33, 19)]:
            centre = contact(y + offset / 1000)
            sections.append((*centre, [(-16, 4), (1, 8), (1, height - 3),
                                       (-2, height), (-14, height), (-17, height - 3)]))
        loft("Wiper connector", sections, graphite)
        arm = [(-5, -3), (5, -3), (5, 2), (3, 3), (-4, 3), (-5, 2)]
        loft("Wiper arm", [
            (*pivot, arm),
            (0.65 * pivot[0] + 0.35 * x - 0.022, pivot[1] + 0.13, z + 0.007, arm),
            (x - 0.031, y - 0.102, z + 0.024, arm),
            (x - 0.011, y - 0.055, z + 0.028, arm),
            (x - 0.008, y, z + 0.027, arm),
        ], graphite)


def outlets(data, layout):
    """Rebuild the five registers on their curved frames and retain the original tabs."""
    # The vertical direction vanes sit inside the housing, behind the
    # horizontal louvres. Avoid moving the divider walls or adjusters.
    part, low, high = layout
    fins = set()
    for i, (lo, hi) in enumerate(zip(low, high)):
        x, y, z = (lo + hi) / 2
        length, width, height = hi - lo
        inner = min(abs(y - centre) for centre in (-0.087, -0.008, 0.073)) < 0.031
        outer = -0.656 < y < -0.582 or 0.598 < y < 0.665
        if (inner or outer) and -0.7 < x < -0.62 and 0.82 < z < 0.84:
            if 0.024 < length < 0.034 and width < 0.014 and 0.057 < height < 0.068:
                fins.add(i)
    for v in data.vertices:
        if part[v.index] in fins:
            v.co.x -= 0.012

    graphite = mat("B5 vent graphite", "#121519", rough=0.49)
    slot = len(data.materials)
    data.materials.append(graphite)
    bm = bmesh.new()
    bm.from_mesh(data)
    ends = []
    for face in bm.faces:
        x, y, z = face.calc_center_median()
        register = (-0.733 < x < -0.607 and 0.790 < z < 0.872
                    and (abs(y) < 0.147 or 0.566 < abs(y) < 0.69))
        demister = -1 < x < -0.93 and abs(y) < 0.24 and 0.904 < z < 0.919
        corner = -0.73 < x < -0.675 and 0.59 < abs(y) < 0.66 and 0.87 < z < 0.895
        if (register or demister or corner) and face.material_index == 0:
            face.material_index = slot
        # Each original blade is a triangular wedge with separate end caps.
        # The long faces share positions, but not vertex IDs, with the caps.
        if register and len(face.verts) == 3 and all(len(v.link_faces) == 1 for v in face.verts):
            if all(-0.695 < v.co.x < -0.610 and 0.790 < v.co.z < 0.865 for v in face.verts):
                ends.append([v.co.copy() for v in face.verts])
    assert len(ends) == 5 * 8 * 2, "Unexpected donor outlet layout"
    points = {p[:] for cap in ends for p in cap}
    old = [f for f in bm.faces if all(v.co[:] in points for v in f.verts)]
    bmesh.ops.delete(bm, geom=old, context="FACES")

    # The driver should see between the blades. Leave a thin rounded nose
    # to catch the sun instead of a large, almost vertical reflecting face.
    profile = [(-12, -3.6), (-0.5, -1), (0, -0.5), (0, 0.6), (-0.5, 1.1), (-12, -1.6)]
    ends.sort(key=lambda cap: sum(p.y for p in cap))
    for vent in range(5):
        rows = []
        for side in range(2):
            start = (vent * 2 + side) * 8
            caps = sorted(ends[start:start + 8], key=lambda cap: sum(p.z for p in cap))
            row = []
            for cap in caps:
                x = max(p.x for p in cap)
                y = sum(p.y for p in cap) / 3
                z = sum(p.z for p in cap) / 3
                row.append([bm.verts.new((x + dx / 1000, y, z + dz / 1000)) for dx, dz in profile])
            rows.append(row)
        for a, b in zip(*rows):
            for i in range(len(profile)):
                face = bm.faces.new([a[i - 1], b[i - 1], b[i], a[i]])
                face.material_index = slot
    bm.normal_update()
    bm.to_mesh(data)
    bm.free()
    data.update()
    demister_grid(graphite)


def demister_grid(graphite):
    """Complete the cross grid just below the curved lip of the demister."""
    def point(x, y):
        return x, y, 0.9134 - 0.006 * y - 0.03 * (x + 0.988)

    # Interleave shallow webs with the existing deeper vanes. Follow the
    # cutout as it narrows on either side of the sun sensor.
    edges = [(-0.213, -0.966), (-0.175, -0.952), (-0.114, -0.943), (0, -0.938),
             (0.071, -0.940), (0.117, -0.944), (0.148, -0.952), (0.178, -0.965)]
    ys, xs = np.array(edges).T
    for y in [-0.193, -0.155, -0.124, -0.095, -0.057, 0.023, 0.062, 0.098, 0.129, 0.158]:
        end = np.interp(y, ys, xs)
        tube("Demister web", [point(-0.987, y), point(end, y)], 0.00076, graphite, segments=5)
    for x, a, b in [(-0.974, -0.221, 0.191), (-0.957, -0.188, 0.160)]:
        tube("Demister rail", [point(x, a), point(x, b)], 0.00085, graphite, segments=6)


def fit(objects):
    from body import sheet

    band = objects["aud_s4_00_lod0_body_black_glass_"].data
    glass = BVHTree.FromPolygons(
        [v.co for v in band.vertices], [p.vertices[:] for p in band.polygons]
    )
    # Follow both arcs of the ceramic band as they taper into the pillars.
    low = sorted(
        (v.co.y, v.co.x, v.co.z) for v in band.vertices if v.co.x < 0 and v.co.z < 0.90
    )
    ys, xs, zs = np.asarray(low).T
    pane = objects["aud_s4_00_cockpit_glassF_window_"].data
    clear = sorted(
        (v.co.y, v.co.x) for v in pane.vertices if v.co.z < 0.949 and v.co.x < -0.89
    )
    py, px = np.asarray(clear).T

    seam = {}
    for finish in ("bump_plastic", "plastic", "solid"):
        data = objects[f"aud_s4_00_cockpit_interior_{finish}_"].data
        for v in data.vertices:
            x, y, z = v.co
            if x > -0.88 or z < 0.86 or abs(y) > 0.66:
                continue
            front = np.interp(y, ys, xs)
            reach = (0.72 - 0.16 * (y / 0.60) ** 2) * min(1, (0.686 - abs(y)) / 0.10)
            offset = reach * (np.interp(y, py, px) - front)
            contact = glass.ray_cast((front + offset, y, 1.1), (0, 0, -1))[0]
            lift = contact.z - 0.001 - np.interp(y, ys, zs)

            # Move the centre demister, its frame and recess rigidly as a
            # unit. Fade into the original binnacle, airbag and pillar trim.
            depth = (x + 0.88) / (front + 0.88)
            vent = 0
            if abs(y) < 0.39:
                vent = min(1, (-x - 0.88) / 0.084, (x - front) / (-1.021 - front))
                vent *= min(1, (0.39 - abs(y)) / 0.15)
            v.co.x += 0.029 * vent + (1 - vent) * depth * offset
            v.co.z += 0.026 * vent + (1 - vent) * depth * lift
            if abs(x - front) < 0.0005:
                seam[y] = ((x, y, z - 0.001), v.co[:])
        data.update()
        if finish == "bump_plastic":
            # The raised screen return overlaps the crown of the dash.
            # Blend the two slopes across their joint, preserving the
            # sharp edges of the demister, airbag seam and instrument hood.
            normals = [n.vector.copy() for n in data.corner_normals]
            for loop, normal in zip(data.loops, normals):
                x, y, z = data.vertices[loop.vertex_index].co
                if not (-0.94 < x < -0.75 and -0.25 < y < 0.07 and z > 0.886 and normal.z > 0.7):
                    continue
                weight = min(1, (x + 0.94) / 0.03, (-0.75 - x) / 0.05,
                             (y + 0.25) / 0.07, (0.07 - y) / 0.05)
                normal.x += weight * (0.06 - 0.8 * (x + 0.78) - normal.x)
                normal.y *= 1 - weight
                normal.normalize()
            data.normals_split_custom_set(normals)

    # Turn the lip down to the original cowl joint under the opaque band.
    # Recess the fold so the trim cannot flash through the outer glass.
    rows = []
    for y in sorted(seam):
        base, top = seam[y]
        fold = ((base[0] + top[0]) / 2, y, (base[2] + top[2]) / 2 - 0.005)
        rows.append([base, fold, top])
    rubber = objects["aud_s4_00_lod0_body_rubber_trim_"].active_material
    sheet("Dash to windshield seal", rows, rubber)
