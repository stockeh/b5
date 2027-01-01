"""Refit the A4 optics inside the two-piece coves, after donor.dimensions()."""

import bmesh
import bpy
import numpy as np
from parts import mat, mesh


def _insert(side, root):
    # Millimetres. Follow the compound sweep of the glass across the wing.
    def reflector(label, y0, z0, ry, rz, levels, finish, squareness=1.0, relief=0.0):
        a = np.arange(96) * np.pi / 48
        c, s = np.cos(a), np.sin(a)
        c = np.sign(c) * abs(c) ** squareness
        s = np.sign(s) * abs(s) ** squareness
        radius, offset = np.array(levels).T[:, :, None]
        y = y0 + ry * radius * c
        z = z0 + rz * radius * s
        x = np.interp(
            y,
            [
                370,
                400,
                440,
                460,
                500,
                540,
                560,
                580,
                600,
                620,
                640,
                660,
                680,
                700,
                720,
                740,
                760,
                780,
            ],
            [
                -2118,
                -2111,
                -2100.6,
                -2095.3,
                -2083.9,
                -2070.2,
                -2062.3,
                -2053.9,
                -2044.9,
                -2034.9,
                -2023.9,
                -2010.6,
                -1994.7,
                -1973.9,
                -1945,
                -1908.4,
                -1864.1,
                -1826.7,
            ],
        )
        x += 0.326 * (z - 630) + 0.00067 * (z - 630) ** 2 + offset
        # Small stepped changes in focus on the reflector, avoiding radial spokes.
        x += (
            relief
            * (np.sin((z - z0) * 0.44 + 0.15 * np.sin((y - y0) * 0.23)))
            * np.minimum(1, (1 - radius) * 5)
        )
        points = np.stack((x, side * y, z), axis=-1).reshape(-1, 3) * 0.001
        k = np.arange(len(points)).reshape(len(levels), -1)
        j = np.roll(k, -1, axis=1)
        faces = np.stack((k[:-1], j[:-1], j[1:], k[1:]), axis=-1).reshape(-1, 4)
        if side < 0:
            faces = faces[:, ::-1]
        ob = mesh(label, points.tolist(), faces.tolist(), finish, root)
        ob["part"] = "Lights"

    barrel = mat("A4 lamp barrel", "#24272c", 0.28, 0.31)
    dome = mat("A4 projector glass", "#253343", 0.58, 0.095)
    edge = mat("A4 projector rim", "#bfc1bd", 0.76, 0.24)
    bowl = mat("A4 beam facets", "#8a8d8e", 0.92, 0.21)
    socket = mat("A4 signal cup", "#aeb0b1", 0.85, 0.18)
    # The original chrome carrier sits 60-80 mm behind the glass. A shallow
    # graphite pressing recesses the bulbs and covers the old mounting bolts.
    reflector(
        "A4 lamp backplate",
        513,
        632,
        132,
        60,
        [(0.002, 52), (0.86, 52), (0.95, 48), (0.99, 39), (1, 30)],
        barrel,
        0.26,
    )
    # The bright annulus visible in the front view surrounds a dark plano-convex
    # objective. The axis faces forward even as the surrounding lamp curves.
    reflector(
        "A4 projector barrel",
        571,
        637,
        48,
        47,
        [(0.03, 47), (0.7, 46), (0.79, 19), (0.9, 16), (0.98, 18), (1, 26), (1.04, 54)],
        barrel,
    )
    reflector(
        "A4 low beam bezel",
        571,
        637,
        40,
        40,
        [
            (0.735, 24),
            (0.74, 17),
            (0.77, 13.6),
            (0.81, 12.3),
            (0.93, 12),
            (0.97, 12.5),
            (1, 14),
            (1.01, 18),
            (1.01, 27),
        ],
        edge,
    )
    reflector(
        "A4 dipped beam optic",
        571,
        637,
        30,
        30,
        [(r, 12.7 + 9.1 * r * r + 1.85 * r**4) for r in np.linspace(0.001, 1, 16)],
        dome,
    )
    # The high beam is a near-rectangular silvered reflector with its
    # bulb cap recessed into the bowl, separated from the projector.
    reflector(
        "A4 main beam reflector",
        463,
        633,
        60,
        44,
        [(r, 48 - 35 * r * r) for r in np.linspace(0.002, 1, 28)]
        + [(1.014, 12), (1.025, 13.7), (1.03, 28)],
        bowl,
        0.64,
        0.51,
    )
    reflector(
        "A4 high beam shield",
        463,
        633,
        12.2,
        12,
        [
            (0.001, 24),
            (0.44, 23.3),
            (0.72, 23),
            (0.92, 21.9),
            (1, 23.7),
            (1.015, 34),
            (0.88, 46),
        ],
        barrel,
    )
    reflector(
        "A4 shield rolled edge",
        463,
        633,
        12.2,
        12,
        [(0.87, 22.1), (0.91, 21.5), (0.97, 21.9), (1, 23.5)],
        socket,
    )
    reflector(
        "A4 signal reflector",
        706,
        626,
        23,
        26,
        [(r, 37 - 26 * r * r) for r in np.linspace(0.005, 1, 14)]
        + [(1.02, 12), (1.03, 18)],
        socket,
        0.56,
        0.43,
    )
    reflector(
        "A4 turn bulb socket",
        706,
        626,
        12,
        15,
        [(0.61, 27), (0.73, 19), (0.85, 17), (0.96, 18), (1, 24)],
        edge,
    )


def _close_prism_slots(data):
    """Bridge the 59 narrow openings in each donor lens, keeping its perimeter."""
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=0.00001)
    boundary = {edge for edge in bm.edges if edge.is_boundary}
    loops = []
    while boundary:
        first = boundary.pop()
        vertices = list(first.verts)
        while vertices[-1] != vertices[0]:
            edge = next(e for e in vertices[-1].link_edges if e in boundary)
            boundary.remove(edge)
            vertices.append(edge.other_vert(vertices[-1]))
        loops.append(vertices[:-1])

    perimeter = max(loops, key=len)
    for loop in loops:
        if loop is perimeter:
            continue
        # Choose opposite ends so the new quads follow the glass curvature.
        # Filling each loop as an ngon makes a long, twisted diagonal.
        n = len(loop) // 2

        def width(vs, n=n):
            return sum((vs[j].co - vs[-j - 1].co).length_squared for j in range(n))

        strip = min((loop[i:] + loop[:i] for i in range(n)), key=width)
        for i in range(n - 1):
            face = bm.faces.new([strip[i], strip[i + 1], strip[-i - 2], strip[-i - 1]])
            center = face.calc_center_median()
            face.material_index = int(
                abs(center.y) > 0.645 + 0.259 * (center.z - 0.692)
            )
            face.smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(data)
    bm.free()
    data.update()


def _split(ob):
    # The early A4 split is almost vertical in the front view. Keep its top at
    # the hood seam. Move the lower end along the curved glass by 16 mm.
    p = np.array([v.co[:] for v in ob.data.vertices])
    x, y, z = p.T
    h = np.clip(0.692 - z, 0, 0.126)
    u = abs(y) - (0.645 - 0.259 * h)
    t = np.clip((abs(u) - 0.007) / 0.060, 0, 1)
    delta = 0.132 * h * (1 - t * t * (3 - 2 * t))
    # First and second derivatives of the original glass sweep near the split.
    x += delta * (0.548 + 3.4 * (abs(y) - 0.635 + 0.5 * delta))
    y += np.sign(y) * delta
    ob.data.vertices.foreach_set("co", p.astype("f").ravel())
    ob.data.update()


def _seal(ob, root):
    """Press the gasket onto the actual, closed A4 lens boundary."""
    from numpy.polynomial import polynomial

    data = ob.data
    p = np.array([v.co[:] for v in data.vertices])
    x, y, z = p.T
    side = np.sign(y.mean())
    # Fair the reflection over the old prism slots. Use diagonal coordinates
    # so the turned corner and the front are both single-valued surfaces.
    u = (x + side * y) / np.sqrt(2)
    depth = (x - side * y) / np.sqrt(2)
    # Isolate the rolled lip. The last 4 mm of glass double back at the
    # perimeter and must not pull the centre of the cover out of true.
    a, b = (u - u.mean()) / 0.20, (z - 0.63) / 0.06
    basis = polynomial.polyvander2d(a, b, [6, 2])
    mask = (z > 0.568) & (z < 0.690)
    for _ in range(3):
        fit = np.linalg.lstsq(basis[mask], depth[mask], rcond=None)[0]
        mask = depth - basis @ fit < 0.002
    surface = fit.reshape(7, 3)
    du = polynomial.polyval2d(a, b, polynomial.polyder(surface, axis=0)) / 0.20
    dz = polynomial.polyval2d(a, b, polynomial.polyder(surface, axis=1)) / 0.06
    normal = np.column_stack((du - 1, side * (du + 1), np.sqrt(2) * dz))
    normal /= np.linalg.norm(normal, axis=1, keepdims=True)
    lip = np.clip((depth - basis @ fit - 0.0012) / 0.002, 0, 1)[:, None]
    rolled = np.array([v.normal[:] for v in data.vertices])
    shade = normal + lip * (rolled - normal)
    shade /= np.linalg.norm(shade, axis=1, keepdims=True)
    data.normals_split_custom_set_from_vertices(shade.tolist())

    # The old hardcoded strip missed the two inner corners and ended in
    # the middle of the header. Follow the folded glass on all four sides.
    bm = bmesh.new()
    bm.from_mesh(data)
    edges = {e for e in bm.edges if e.is_boundary}
    first = edges.pop()
    path = list(first.verts)
    while path[-1] != path[0]:
        edge = next(e for e in path[-1].link_edges if e in edges)
        edges.remove(edge)
        path.append(edge.other_vert(path[-1]))
    ids = [v.index for v in path[:-1]]
    bm.free()
    rim, n = p[ids], normal[ids]
    along = np.roll(rim, -1, axis=0) - np.roll(rim, 1, axis=0)
    outward = np.cross(along, n)
    outward /= np.linalg.norm(outward, axis=1, keepdims=True)
    if np.mean((rim - rim.mean(axis=0)) * outward) < 0:
        rim, n, outward = rim[::-1], n[::-1], -outward[::-1]
    # A narrow rubber bead seals against the bumper shelf. Return the
    # carrier into the cove to mask the mounting tabs from oblique angles.
    # Let the inner flange tuck under the bonnet shut. Above the main
    # lamp the transparent return sits over the seal and carries on back
    # to the housing, so keep the rubber below it.
    inner = np.clip((0.406 - abs(rim[:, 1])) / 0.012, 0, 1)[:, None]
    top = np.clip((rim[:, 2] - 0.680) / 0.009, 0, 1)[:, None]
    header = top * np.clip((0.658 - abs(rim[:, 1])) / 0.016, 0, 1)[:, None]
    rows = []
    for spread, lift, fold in [
        (-1.5, -0.4, 0),
        (-1.2, 0.4, 0),
        (-0.3, 0.85, 0),
        (1.1, 0.7, 0),
        (2.1, 0, 0),
        (2.6, -1.4, 0),
        (2.6, -6, 1),
        (1.8, -27, 1),
    ]:
        lateral = spread + inner * (1 - top) * (1 + 6 * fold)
        lateral -= header * (1.4 + fold)
        rows.append(rim + (outward * lateral + n * lift) * 0.001)
    vertices = np.stack(rows, axis=1).reshape(-1, 3)
    a = np.arange(len(vertices)).reshape(len(ids), -1)
    b = np.roll(a, -1, axis=0)
    faces = np.stack((a[:, 1:], b[:, 1:], b[:, :-1], a[:, :-1]), axis=-1)
    mesh(
        "A4 lens weatherstrip",
        vertices,
        faces.reshape(-1, 4),
        bpy.data.materials["B5 A4 lamp separator"],
        root,
    )


def fit():
    root = bpy.context.scene.objects["A4Lights"]
    trim = mat("A4 graphite shroud", "#24272c", 0.17, 0.37)
    for ob in tuple(root.children):
        if ob.name.startswith(
            (
                "A4 main beam reflector",
                "A4 low beam bezel",
                "A4 dipped beam optic",
                "A4 faceted signal reflector",
            )
        ) or (ob.name.startswith("A4 lamp capsule") and abs(ob.location.y) < 0.52):
            bpy.data.objects.remove(ob, do_unlink=True)
            continue
        elif "_glassLHL_" in ob.name or "_glassRHL_" in ob.name:
            _close_prism_slots(ob.data)
            _split(ob)
            _seal(ob, root)
        elif "_body_detail_glass_clear_" in ob.name:
            # The S4 detail glass has a second, overlapping projector.
            # The repeater shares this mesh and stays on the front wing.
            bm = bmesh.new()
            bm.from_mesh(ob.data)
            bmesh.ops.delete(
                bm, geom=[v for v in bm.verts if v.co.x < -1.60], context="VERTS"
            )
            bm.to_mesh(ob.data)
            bm.free()
            ob.data.update()
        elif "_body_textured_reflector_" in ob.name or "_body_reflector_" in ob.name:
            ob.data.materials.append(trim)
            for face in ob.data.polygons:
                if face.center.x < -1.6:
                    face.material_index = len(ob.data.materials) - 1
        elif ob.name.startswith(
            (
                "B5 lamp gasket",
                "B5 prism edge",
                "A4 bulb partition",
                "A4 dark turn signal cup",
            )
        ):
            _split(ob)
        if ob.name.startswith("B5 lamp gasket"):
            # Keep the seal visible against the darkened corner lens.
            ob.location.x -= 0.0011
    for sign in (-1, 1):
        _insert(sign, root)
    bpy.context.view_layer.update()
