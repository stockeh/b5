"""Pre-facelift A4 side details carried on the imported B5 door skins."""

import bpy
import numpy as np
from body import ring
from mathutils.bvhtree import BVHTree
from parts import mat, mesh, tube


def reshape(data):
    # Dimensions from the near-profile view. Reshape both sides
    # of the original open boundaries, keeping the trim registered.
    for vertex in data.vertices:
        p = vertex.co
        x, y, z = p
        if abs(y) < 0.78:
            continue
        if -1.06 < x < 0.957 and 0.410 < z < 0.548:
            weight = min(1, (x + 1.06) / 0.068, (0.957 - x) / 0.045)
            p.z += weight * (
                np.interp(z, [0.410, 0.438, 0.498, 0.548], [0.410, 0.455, 0.491, 0.548])
                - z
            )
        if abs(x + 0.976) < 0.064 and abs(z - 0.667) < 0.054:
            # Short black repeater, carried through the reflector, lens and
            # inner bezel. The shared fender is used by both lighting sets.
            t = min(
                1, (0.064 - abs(x + 0.976)) / 0.022, (0.054 - abs(z - 0.667)) / 0.030
            )
            p.x += t * (0.011 - 0.45 * (x + 0.976))
            p.z += t * (0.004 + 0.115 * (z - 0.667))
            p.y -= np.copysign((p.z - z) * 0.11, y)
    data.update()


def grip(tree, side, rear, paint, joint):
    suffix = ("rear " if rear else "front ") + ("left" if side < 0 else "right")
    a, b = (0.895, 0.785) if rear else (0.021, 0.7615)

    def point(u, v, h):
        x = a + u
        z = b + v + 0.012 * u
        hit = tree.ray_cast((x, 1.2 * side, z), (0, -side, 0))[0]
        # Use the skin of the old lever even right at the open bottom edge.
        depth = abs(hit.y)
        if abs(u) < 0.068:
            depth = max(
                depth, (0.829 - 0.065 * u if rear else 0.852) - 0.18 * v - 0.50 * u * u
            )
        return x, side * (depth + h), z

    # Independent flush lever with a soft radiused lip and a dark hinge slot.
    lever = -0.008 if not rear else 0

    def outline(width, height, radius, off):
        curve = ring(width, height, radius, 5)
        path = []
        for start, end in zip(curve, curve[1:] + curve[:1]):
            size = 1 + int(abs(end[0] - start[0]) / 0.012)
            for u, v in np.linspace(start, end, size, endpoint=False):
                path.append(point(lever + u, 0.0128 + v, off))
        return path

    rows = [outline(0.053, 0.012, 0.0024, h) for h in (0.0001, 0.0014, 0.0026)]
    rows.append(outline(0.0524, 0.0114, 0.0018, 0.0033))
    n = len(rows[0])
    faces = []
    for j in range(len(rows) - 1):
        for i in range(n):
            a0, b0 = j * n + i, j * n + (i + 1) % n
            faces.append((a0, b0, b0 + n, a0 + n))
    faces.append(tuple(range(3 * n, 4 * n)))
    mesh(
        "Door pull " + suffix,
        [p for row in rows for p in row],
        [f[::-1] if side > 0 else f for f in faces],
        paint,
        smooth=False,
    )
    tube(
        "Pull lever reveal " + suffix,
        outline(0.0537, 0.0125, 0.0029, 0.00145),
        0.00114,
        joint,
        cyclic=True,
    )
    path = []
    border = ring(0.086, 0.0178, 0.0085, 6)
    for start, end in zip(border, border[1:] + border[:1]):
        for u, v in np.linspace(
            start, end, 1 + int(abs(end[0] - start[0]) / 0.01), endpoint=False
        ):
            path.append(point(u, v + 0.0182, 0.00043))
    tube("Handle surround " + suffix, path, 0.00069, joint, cyclic=True)


def shade_grips(points, rgba):
    """Directional occlusion from the pull into the finger bowl, in viewer metres."""
    x, z, y = points.T
    for cx, cz, width, slope in [
        (0.021, 0.7615, 0.852, 0.0),
        (0.895, 0.785, 0.832, -0.061),
    ]:
        u = x - cx
        h = z - cz - 0.012 * u
        mask = (np.abs(u) < 0.081) & (h > -0.05) & (h < 0.001) & (np.abs(y) > 0.766)
        # The final track correction varies with the local door curvature.
        skin = width + slope * u - 0.077 * h
        t = np.clip((skin - 0.69) / 0.19, 0, 1)
        relief = skin - 0.01353 * t * t * (3 - 2 * t) - np.abs(y) - 0.0008
        amount = np.clip(relief / 0.014, 0, 1) * np.clip((0.050 + h) / 0.031, 0, 1)
        rgba[mask, :3] = np.rint(rgba[mask, :3] * (1 - 0.945 * amount[mask, None]))


def fuel(data, joint):
    # Follow the actual seam of the donor insert, including panel crown
    # and the varying corner radii. Find its connected island by position.
    links = [set() for _ in data.vertices]
    for edge in data.edges:
        a, b = edge.vertices
        links[a].add(b)
        links[b].add(a)
    seed = min(
        data.vertices,
        key=lambda v: (
            (v.co.x - 1.443) ** 2 + (v.co.y - 0.781) ** 2 + (v.co.z - 0.804) ** 2
        ),
    )
    stack = [seed.index]
    island = set(stack)
    while stack:
        for i in links[stack.pop()] - island:
            stack.append(i)
            island.add(i)
    counts = {}
    for poly in data.polygons:
        if poly.vertices[0] in island:
            for a, b in poly.edge_keys:
                counts[(a, b)] = counts.get((a, b), 0) + 1
    border = {i for pair, count in counts.items() if count == 1 for i in pair}
    if len(border) > 120 or len(border) < 10:
        raise ValueError("Fuel door boundary not found")
    points = [data.vertices[i].co.copy() for i in border]
    points.sort(key=lambda v: np.arctan2(v.z - 0.810, v.x - 1.443))
    for p in points:
        p.y += 0.00155
    tube("Fuel door shut line", points, 0.00137, joint, cyclic=True)


def rocker(side):
    # Upper two rubber blades join over the A-pillar and B-pillar gaps.
    trim = mat("A4 lower door rubber", "#242528", 0.075, 0.48)
    seal = mat("A4 sill seal", "#101114", 0.06, 0.61)
    for idx, (left, right) in enumerate(
        [(-0.963, -0.883), (-0.88, 0.168), (0.172, 0.854)]
    ):
        profile = [
            (0.827, 0.293),
            (0.841, 0.295),
            (0.846, 0.292),
            (0.849, 0.279),
            (0.850, 0.270),
            (0.848, 0.260),
            (0.845, 0.257),
            (0.839, 0.255),
            (0.832, 0.256),
        ]

        def pt(x, y, z):
            return x, side * (y - 0.006 * x), z + 0.007 - 0.009 * x

        verts = []
        xs = [left, left + 0.002, left + 0.008, right - 0.008, right - 0.002, right]
        for x in xs:
            r = max(0, 0.005 - min(x - left, right - x))
            for y, z in profile:
                verts.append(pt(x, y - r, z))
        n = len(profile)
        faces = [
            (j, j + n, j + n + 1, j + 1)
            for j in range(n * (len(xs) - 1))
            if (j + 1) % n
        ]
        faces += [tuple(range(n)), tuple(reversed(range(len(verts) - n, len(verts))))]
        if side < 0:
            faces = [f[::-1] for f in faces]
        ob = mesh("Door bottom strip " + str(idx), verts, faces, trim)
        ob["part"] = "Sills"
        ob = tube("Lower strip seam", [pt(x, 0.845, 0.255) for x in xs], 0.00185, seal)
        ob["part"] = "Sills"


def fit(objects):
    data = objects["aud_s4_00_lod0_body_body_"].data
    # Both lamp alternatives share the same fender aperture.
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and (
            obj.data == data
            or any(
                key in obj.name
                for key in (
                    "body_black_",
                    "body_detail_glass_",
                    "body_reflector_",
                    "body_textured_reflector_",
                )
            )
        ):
            reshape(obj.data)
    joint = mat("Door panel reveal", "#444244", 0.045, 0.58)
    tree = BVHTree.FromPolygons(
        [v.co for v in data.vertices], [p.vertices[:] for p in data.polygons]
    )
    for side in (-1, 1):
        for rear in (True, False):
            grip(tree, side, rear, mat("Door pull pearl", "#efe9de", 0.14, 0.27), joint)
        rocker(side)
        # The rubbing strip is in three individual panels. Preserve the
        # shadow at its clipped rear edge and the gap between the doors.
        for lo, hi in [(-0.980, -0.905), (-0.889, 0.162), (0.181, 0.882)]:
            path = []
            for x in np.linspace(lo, hi, 2 + int((hi - lo) / 0.013)):
                hit = tree.ray_cast((x, side * 1.2, 0.4568), (0, -side, 0))[0]
                path.append((x, hit.y, 0.4564))
            tube(
                "Rubbing strip lower edge",
                path,
                0.0009,
                mat("Trim recess", "#786f67", 0.05, 0.5),
            )
    fuel(data, joint)
