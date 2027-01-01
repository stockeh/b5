"""Fit window and panel boundaries on the aligned B5 scan. Dimensions in metres.

Coordinates follow the source Blender car (+X rear, Z up). Window and door
stations were read from the atlas in car coordinates and reconciled across the
two sides, including the rear three-quarter and front-left reference views.
"""

import numpy as np
from scipy.interpolate import CubicSpline, PchipInterpolator


def ease(lo, hi, x):
    u = np.clip((x - lo) / (hi - lo), 0, 1)
    return u * u * (3 - 2 * u)


def curve(x, stations, values, smooth=False):
    fit = CubicSpline if smooth else PchipInterpolator
    return fit(stations, values)(np.clip(x, stations[0], stations[-1]))


def deck(p):
    """Provide a straight landing for the lip while retaining the quarter shoulders."""
    x, y, z = p.T
    r = abs(y)
    # The deck rolls into a radiused rear face. Unbow only the top 80 mm.
    # Translate along the length before grading the deck into the window sill.
    crown = 2.137 - 0.20 * r * r
    across = ease(0.72, 0.553, r)
    x += (2.117 - crown) * ease(0.82, 0.915, z) * ease(1.79, 2.085, x) * across
    flat = ease(1.61, 1.76, x) * ease(0.853, 0.896, z) * ease(2.123, 2.098, x)
    target = 0.936 + (2.103 - x) * 0.058
    z += (target - z) * flat * across
    # Round over just the last few mm before the crease.
    edge = ease(2.093, 2.11, x) * ease(0.908, 0.933, z) * across
    z += (0.936 - 0.007 * ease(2.099, 2.117, x) - z) * edge


def simplify(obj, ratio):
    """Re-tessellate each fitted patch, locking all seam and contact vertices."""
    import bmesh
    import bpy

    def boundary(mesh):
        bm = bmesh.new()
        bm.from_mesh(mesh)
        result = {v.index: tuple(v.co) for v in bm.verts if v.is_boundary}
        bm.free()
        return result

    before = boundary(obj.data)
    initial = len(obj.data.polygons)
    interior = obj.vertex_groups.new(name="Fixed border reduction")
    interior.add(list(set(range(len(obj.data.vertices))) - before.keys()), 1.0, "REPLACE")
    modifier = obj.modifiers.new("Patch interior", "DECIMATE")
    modifier.ratio = ratio
    modifier.vertex_group = interior.name
    modifier.vertex_group_factor = 1
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    after = boundary(obj.data)
    if set(before.values()) != set(after.values()):
        raise RuntimeError(f"Simplifying {obj.name} changed a panel border")
    print(
        obj.name,
        initial,
        "->",
        len(obj.data.polygons),
        "fixed vertices",
        len(after),
        flush=True,
    )


def fair_screens(p):
    """Blend each screen into its cowl or parcel shelf across the scan's wiper ridges."""
    x, y, z = p.T
    r = abs(y)
    t = x + 1.103 - 0.413 * r * r
    weight = (
        ease(-0.147, -0.055, t)
        * ease(0.22, 0.06, t)
        * ease(0.751, 0.67, r)
        * ease(0.813, 0.856, z)
    )
    level = 0.929 - 0.088 * r * r + 0.116 * t + 0.398 * np.maximum(t, 0)
    z += weight * (level - z)

    t = x - 1.774 + 0.527 * r * r
    weight = (
        ease(-0.212, -0.065, t)
        * ease(0.66, 0.563, r)
        * ease(0.844, 0.892, z)
        * ease(2.109, 2.048, x)
    )
    level = 0.986 - 0.065 * r * r - 0.49 * t + 0.363 * np.maximum(t, 0)
    level += (0.936 + 0.058 * (2.103 - x) - level) * ease(1.68, 1.866, x)
    z += weight * (level - z)


def shoulders(p):
    """Remove reflected scenery dents at shut lines, preserving the scan
    outside the narrow bands along the hood, doors and quarter windows."""
    x, y, z = p.T
    r = abs(y)
    s = np.sign(y)
    # Continuous height along the hood-to-fender join on both sides.
    distance = r - hood_width(x, y)
    level = curve(
        x,
        [-1.98, -1.93, -1.84, -1.7, -1.55, -1.4, -1.24, -1.1, -1.0, -0.92, -0.85],
        [0.709, 0.737, 0.762, 0.791, 0.817, 0.835, 0.85, 0.861, 0.871, 0.879, 0.89],
        True,
    )
    level -= 0.42 * distance + 1.75 * distance**2
    blend = (
        ease(-2.00, -1.915, x)
        * ease(-0.81, -0.891, x)
        * ease(0.079, 0.022, abs(distance))
        * ease(0.65, 0.721, z)
    )
    z += blend * (level - z)
    # The side surfaces roll in under the base of the glass. Fit the
    # cross-sections here, leaving room under the mirror housing.
    waist = belt(x)
    offset = 0.010 * s
    taper = 0.010 * (x + 0.2) ** 2 + 0.032 * np.maximum(0, x - 0.70) ** 2
    section = curve(
        z,
        [0.29, 0.41, 0.50, 0.61, 0.69, 0.76, 0.80, 0.84, 0.87, 0.895, 0.92, 0.96, 1.0, 1.1],
        [
            0.832,
            0.854,
            0.862,
            0.861,
            0.856,
            0.844,
            0.830,
            0.810,
            0.790,
            0.772,
            0.758,
            0.734,
            0.713,
            0.67,
        ],
    )
    glass_width = 0.759 - 0.45 * (z - 0.892) - 0.025 * (x - 0.10) ** 2
    width = section - taper + 0.008 * x
    width += (glass_width - width) * ease(waist + 0.004, waist + 0.098, z)
    blend = (
        ease(-0.892, -0.736, x)
        * ease(1.312, 1.136, x)
        * ease(0.525, 0.72, z)
        * ease(1.066, 0.939, z)
    )
    blend *= ease(0.612, 0.693, r) * ease(0.907, 0.872, r)
    blend *= 1.0 - ease(0.835, 0.883, z) * ease(-0.84, -0.768, x) * ease(-0.33, -0.429, x)
    y += blend * (s * width + offset - y)


def straight_lip():
    from parts import box, mat

    box(
        "Euro deck spoiler",
        (2.090, 0, 0.941),
        (0.031, 1.098, 0.011),
        mat("Satin deck lip", "#18191c", 0.16, 0.34),
        0.0035,
    )


def rounded(a, b, radius):
    """Rounded intersection of two interior-positive distance fields."""
    u, v = radius - a, radius - b
    return (
        radius - np.hypot(np.maximum(u, 0), np.maximum(v, 0)) - np.minimum(np.maximum(u, v), 0)
    )


def belt(x):
    return 0.896 + 0.031 * x - 0.009 * x * x


def hood_width(x, y):
    return (
        curve(
            x,
            [-2.1, -1.94, -1.68, -1.4, -1.16, -0.91],
            [0.645, 0.669, 0.694, 0.712, 0.72, 0.710],
            True,
        )
        + 0.018 * y
    )


HANDLES = [(0.024, 0.788), (0.906, 0.804)]


def side_width(x, z, side):
    # Gauge sections from the sill to the shoulder. Keep a continuous
    # curvature past both door gaps to prevent discontinuous reflections.
    station = curve(
        z,
        [
            0.235,
            0.301,
            0.38,
            0.445,
            0.489,
            0.505,
            0.565,
            0.632,
            0.72,
            0.78,
            0.82,
            0.854,
            0.886,
            0.925,
        ],
        [
            0.815,
            0.83,
            0.845,
            0.856,
            0.858,
            0.857,
            0.859,
            0.856,
            0.85,
            0.839,
            0.822,
            0.801,
            0.778,
            0.757,
        ],
        True,
    )
    shape = 0.009 * (x + 0.24) ** 2 + 0.028 * np.maximum(x - 0.72, 0) ** 2
    return station - shape + side * (0.005 + 0.003 * ease(0.55, 0.82, z))


def door_skin(p):
    x, y, z = p.T
    mask = (abs(y) > 0.673) & (x > -1.036) & (x < 1.372) & (z < 0.96)
    x, y, z = p[mask].T
    side = np.sign(y)
    width = side_width(x, z, side)
    for a, b in HANDLES:
        r = ((x - a) / 0.060) ** 4 + ((z - b + 0.017) / 0.043) ** 2
        width -= 0.019 * ease(1, 0.05, r)
    d = np.minimum(
        np.hypot((x + 1.35) / 0.362, np.maximum(z - 0.315, 0) / 0.351),
        np.hypot((x - 1.26) / 0.362, np.maximum(z - 0.315, 0) / 0.314),
    )
    weight = ease(-1.036, -0.865, x) * ease(1.372, 1.08, x) * ease(1.01, 1.129, d)
    weight *= ease(belt(x), belt(x) - 0.072, z)
    p[mask, 1] = y + weight * (side * width - y)


def door_lines(x, y, z):
    front = curve(
        z,
        [0.29, 0.38, 0.49, 0.64, 0.74, 0.819, 0.854, 0.88],
        [-0.868, -0.877, -0.88, -0.878, -0.872, -0.861, -0.846, -0.823],
        True,
    )
    post = curve(
        z,
        [0.288, 0.39, 0.5, 0.66, 0.8, 0.916],
        [0.186, 0.177, 0.176, 0.182, 0.194, 0.210],
        True,
    )
    end = curve(
        z,
        [0.275, 0.385, 0.46, 0.53, 0.58, 0.62, 0.657, 0.69, 0.787, 0.862, 0.93],
        [0.871, 0.876, 0.902, 0.954, 0.998, 1.055, 1.096, 1.103, 1.092, 1.07, 1.04],
        True,
    )
    return (
        x - front,
        x - post,
        (x - end) / np.sqrt(1 + (1.28 * np.exp(-(((z - 0.612) / 0.06) ** 2))) ** 2),
    )


def cut(tris, d):
    """Clip triangles at the zero contour, preserving winding, per-corner
    UVs and shading normals. Interpolate each crossing once for both halves."""
    pos = d >= 0
    positive = pos.all(axis=1)
    negative = ~pos.any(axis=1)
    mixed = ~(positive | negative)
    if not mixed.any():
        return tris[negative], tris[positive]
    t = tris[mixed]
    dist = d[mixed]
    only = pos[mixed].sum(1) == 1
    index = np.argmax(pos[mixed] == only[:, None], 1)
    order = (index[:, None] + np.arange(3)) % 3
    rows = np.arange(len(order))[:, None]
    a, b, c = t[rows, order].transpose(1, 0, 2)
    da, db, dc = dist[rows, order].T.astype(float)
    ab = (a + (b - a) * (da / (da - db))[:, None]).astype(tris.dtype)
    ac = (a + (c - a) * (da / (da - dc))[:, None]).astype(tris.dtype)
    tip = np.stack([a, ab, ac], 1)
    q1 = np.stack([ab, b, c], 1)
    q2 = np.stack([ab, c, ac], 1)
    return (
        np.concatenate([tris[negative], tip[~only], q1[only], q2[only]]),
        np.concatenate([tris[positive], tip[only], q1[~only], q2[~only]]),
    )


def channel(tris, d, width=0.0035, depth=0.00035):
    """Form two rolled edges and a recessed dark floor. Clip the linear
    interpolant on each original face, including faces wider than the gap."""
    half = width / 2
    radius = half + 0.00085
    affected = (d.min(1) < radius) & (d.max(1) > -radius)
    if not affected.any():
        return tris, tris[:0]
    section = np.concatenate([tris[affected], d[affected, :, None]], axis=2)
    neg, part = cut(section, section[:, :, -1] + radius)
    part, pos = cut(part, part[:, :, -1] - radius)
    a, part = cut(part, part[:, :, -1] + half)
    floor, b = cut(part, part[:, :, -1] - half)
    for strip in (a, floor, b):
        inset = np.clip((radius - abs(strip[:, :, -1])) / 0.00085, 0.0, 1.0)
        strip[:, :, :3] -= depth * inset[:, :, None] * strip[:, :, 3:6]
    return np.concatenate(
        [tris[~affected], neg[:, :, :-1], pos[:, :, :-1], a[:, :, :-1], b[:, :, :-1]]
    ), floor[:, :, :-1]


def coords(tris):
    return tris[:, :, :3].transpose(2, 0, 1)


def retrace(obj):
    """Replace the doubled mirror reflection with a constrained triangulation.
    The skin is a graph in X,Z here. Every boundary edge must be reused.
    """
    import bmesh
    from mathutils import Vector
    from mathutils.geometry import delaunay_2d_cdt

    cx, cz, rx, rz = -0.583, 0.723, 0.195, 0.078
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    patch = set()
    for face in bm.faces:
        x, y, z = face.calc_center_median()
        if y < -0.70 and ((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2 < 1:
            patch.add(face)
    edges = {e for f in patch for e in f.edges}
    fixed = {e for e in edges if sum(f in patch for f in e.link_faces) == 1}
    vertices = sorted({v for f in patch for v in f.verts}, key=lambda v: v.index)
    index = {v: i for i, v in enumerate(vertices)}
    outer = {tuple(sorted([index[v] for v in e.verts])) for e in fixed}
    coords = [Vector((v.co.x, v.co.z)) for v in vertices]
    _, _, triangles, original, _, _ = delaunay_2d_cdt(coords, sorted(outer), [], 1, 1e-8)
    if not all(len(origin) == 1 for origin in original):
        raise RuntimeError("Mirror patch requires an additional vertex")
    filled = []
    boundary = set()
    for tri in triangles:
        face = [original[i][0] for i in tri]
        filled.append([vertices[i] for i in face])
        for i, j in zip(face, face[1:] + face[:1]):
            boundary.symmetric_difference_update({(min(i, j), max(i, j))})
    if outer != boundary:
        raise RuntimeError("Mirror patch changed a fixed boundary")
    else:
        bmesh.ops.delete(bm, geom=list(patch), context="FACES_ONLY")
        for e in edges - fixed:
            bm.edges.remove(e)
        for vs in filled:
            bm.faces.new(vs)
        bm.to_mesh(obj.data)
        obj.data.update()
    bm.free()


def shoulder_field(p, n):
    """Interpolate the fitted normals in coordinates along the beltline.
    Filter farther along the car than across the short width of each fold.
    Pair opposite sides to avoid reproducing dents from reflected scenery.
    """
    from scipy.ndimage import gaussian_filter, map_coordinates

    def chart(x, z):
        return np.stack(((x + 2.6) / 0.007, (z - belt(x) + 1.0) / 0.007))

    x, y, z = p.T
    region = (abs(y) > 0.57) & (z > 0.24) & (z < 1.08)
    pts = chart(x[region], z[region])
    grid = np.zeros((776, 231, 4))
    heights = np.rint(pts).astype(int)
    field = n[region].copy()
    field[:, 1] *= np.sign(y[region])
    np.add.at(grid, tuple(heights), np.column_stack((field, np.ones(len(field)))))
    grid = gaussian_filter(grid, (10.0, 3.6, 0))
    grid = grid[:, :, :3] / np.maximum(1e-7, grid[:, :, 3:4])

    def apply(q, normals):
        x, y, z = q.T
        coords = chart(x, z)
        ref = np.column_stack(
            [map_coordinates(c, coords, order=1) for c in grid.transpose(2, 0, 1)]
        )
        ref[:, 1] *= np.sign(y)
        edge = abs(y)
        rear = (
            ease(0.987, 1.128, x)
            * ease(2.094, 1.92, x)
            * ease(0.61, 0.742, edge)
            * ease(0.965, 0.908, z)
        )
        front = (
            ease(-0.806, -0.991, x)
            * ease(-2.002, -1.77, x)
            * ease(0.656, 0.786, edge)
            * ease(0.91, 0.83, z)
        )
        radius = np.hypot(x - np.where(x < 0, -1.35, 1.26), np.maximum(0, z - 0.315))
        blend = np.maximum(rear, front) * ease(0.34, 0.425, radius) * ease(0.266, 0.362, z)
        normals += 0.86 * blend[:, None] * (ref - normals)
        normals /= np.maximum(1.0e-9, np.linalg.norm(normals, axis=1, keepdims=True))

    return apply


def shell(p, f, n, uv, groups, material, geometry):
    from parts import mat

    rubber = mat("Glazing seal", "#10131a", 0.11, 0.39)
    glass = mat("Fitted glass", "#132333", 0.19, 0.13, 0.895)
    shadow = mat("Shut line", "#282625", 0.0, 0.69)
    source = "1998 Audi A4 Quattro by nmt-ltd, CC BY 4.0"
    from scipy.spatial import cKDTree

    cloud = cKDTree(p)
    soften = shoulder_field(p, n)

    def resample(obj):
        # Blender's collapse operation discards custom normals. Interpolate
        # the fitted field in car space, with one common reference on either
        # side of any panel gap. The shading is independent of the atlas seams.
        surface = obj.data
        q = np.empty(3 * len(surface.vertices), dtype="f")
        surface.vertices.foreach_get("co", q)
        q = q.reshape(-1, 3)
        d, index = cloud.query(q, k=24)
        weight = np.exp(-((d / 0.014) ** 2))
        field = np.einsum("ij,ijk->ik", weight, n[index])
        field /= np.maximum(np.linalg.norm(field, axis=1, keepdims=True), 1.0e-9)
        if obj.name.startswith(
            ("Scan Rear quarter", "Scan Euro trunk", "Scan Rear bumper", "Scan Taillight")
        ):
            import decklid

            decklid.normals(q, field)
        if obj.name.startswith(
            (
                "Scan Front fender",
                "Scan Rear quarter",
                "Scan Front door",
                "Scan Rear door",
                "Scan Rear bumper",
                "Scan Front bumper",
                "Scan Fuel door",
                "Scan Canopy",
            )
        ):
            soften(q, field)
        surface.shade_smooth()
        surface.normals_split_custom_set_from_vertices(field.tolist())

    def emit(name, tri, finish=material, ratio=None):
        # Weld coincident intersections, retaining the independent UV loops.
        pts = tri[:, :, :3].reshape(-1, 3).astype("f")
        keys = np.ascontiguousarray(np.rint(pts * 1.0e6).astype("i")).view("V12").ravel()
        _, ids, idx = np.unique(keys, return_index=True, return_inverse=True)
        faces = idx.reshape(-1, 3)
        valid = (faces != np.roll(faces, 1, axis=1)).all(axis=1)
        # Drop coincident triangles from the few folded areas in the scan.
        _, unique = np.unique(
            np.ascontiguousarray(np.sort(faces, axis=1).astype("i")).view("V12"),
            return_index=True,
        )
        keep = np.zeros(len(valid), bool)
        keep[unique] = True
        valid &= keep
        normals = tri[:, :, 3:6].reshape(-1, 3)[ids]
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1.0e-8)
        obj = geometry(
            name,
            pts[ids],
            faces[valid],
            finish,
            tri[valid, :, 6:8] if finish == material else None,
            normals,
        )
        obj.data.validate(verbose=True)
        if ratio is not None:
            simplify(obj, ratio)
            if name == "Scan Front door left":
                retrace(obj)
            if name == "Scan Euro trunk":
                import decklid

                decklid.recess(obj)
            resample(obj)
        obj["Source"] = source
        return obj

    gaps = []

    def groove(tri, d, width=0.0035):
        tri, strip = channel(tri, d, width)
        gaps.append(strip)
        return tri

    # The crown, glass and side stampings share triangles on the source car.
    # Work across those artificial object boundaries before re-partitioning.
    def get(selection):
        return np.concatenate([p[f[selection]], n[f[selection]], uv[selection]], axis=2).astype(
            "f"
        )

    shell = get(groups != 1)
    upper = shell[:, :, 2].max(1) > 0.844
    body, roof = shell[~upper], shell[upper]
    from greenhouse import window_fields

    outer, inner = window_fields(*coords(roof))
    paint, windows = cut(np.concatenate([roof, inner[:, :, None]], 2), outer)
    seals, panes = cut(windows, windows[:, :, -1])
    emit("Glazing seals and pillars", seals, rubber, 0.54)
    print("Original pane triangles", len(panes))
    # Preserve the independent optical surfaces so that a single pane can
    # be isolated in Blender without selecting by a raster material mask.
    x, y, z = panes[:, :, :3].mean(1).T
    r = abs(y - 0.010)
    pane_id = np.select(
        [
            (z > 1.305) & (r < 0.415) & (x > -0.17) & (x < 0.35),
            (x < -0.25) & (r < 0.691 - 0.408 * (z - 0.90)),
            (x > 0.94) & (r < 0.597 - 0.321 * (z - 0.961)),
            x < 0.207 + 0.175 * (z - 0.90),
            x < 1.045 - 0.44 * (z - 0.916),
        ],
        [0, 1, 2, 3, 4],
        default=5,
    )
    for i, name in enumerate(
        ["Sunroof", "Windshield", "Backlight", "Front side", "Rear side", "Quarter"]
    ):
        for sign, label in [(0, "")] if i < 3 else [(-1, " left"), (1, " right")]:
            select = (pane_id == i) & ((sign == 0) | (sign * y > 0))
            emit("Glass " + name + label, panes[select], glass, 0.165)
    body = np.concatenate([body, paint[:, :, :8]])
    x, y, z = coords(body)
    mid = (
        (abs(x - 0.07) < 1.236).any(1)
        & (z.max(1) > 0.282)
        & (z.min(1) < 0.95)
        & (abs(y).max(1) > 0.66)
    )
    doors, rest = body[mid], body[~mid]
    for i in range(3):
        x, y, z = coords(doors)
        d = door_lines(x, y, z)[i]
        within = (z.mean(1) <= belt(x.mean(1)) + 0.006) & (z.mean(1) >= 0.298)
        doors = np.concatenate([doors[~within], groove(doors[within], d[within])])
    x, y, z = coords(doors)
    doors = groove(doors, z + 0.003 * x - 0.30, 0.003)
    body = np.concatenate([rest, doors])
    # Fuel door on the passenger quarter.
    x, y, z = coords(body)
    near = (
        (y.max(1) > 0.7)
        & (x.max(1) > 1.33)
        & (x.min(1) < 1.63)
        & (z.max(1) > 0.664)
        & (z.min(1) < 0.895)
    )
    t = body[near]
    x, y, z = coords(t)
    t = groove(
        t,
        rounded(0.092 - abs(x - 1.475 + 0.041 * (z - 0.776)), 0.073 - abs(z - 0.777), 0.026),
        0.003,
    )
    body = np.concatenate([body[~near], t])
    x, y, z = coords(body)
    fore = x.mean(1) < -1.50
    aft = x.mean(1) > 1.46
    center = body[~(fore | aft)]
    front = body[fore]
    rear = body[aft]
    x, y, z = coords(front)
    from nose import lens

    front = groove(front, z - 0.568 + 0.01 * ease(0.65, 0.37, abs(y)), 0.0035)
    front = groove(front, lens(*coords(front)), 0.0032)
    x, y, z = coords(rear)
    rear = groove(rear, z - 0.567 + 0.011 * ease(0.51, 0.47, abs(y)), 0.0039)
    x, y, z = coords(rear)
    lid = curve(z, [0.55, 0.585, 0.72, 0.828, 0.937], [0.487, 0.498, 0.534, 0.559, 0.564])
    d = abs(y) - lid
    t = (z.mean(1) > 0.562) & (x.mean(1) > 1.585)
    lid_side = groove(rear[t], d[t])
    rear = np.concatenate([rear[~t], lid_side])
    x, y, z = coords(rear)
    # The outer lens wraps around the quarter and ends above a short
    # vertical joint between the painted surround and the rear fender.
    perimeter = rounded(0.101 - abs(z - 0.716), x - 1.896, 0.054)
    surround = (
        (x.mean(1) > 1.88)
        & (abs(y).mean(1) > 0.498 + 0.257 * (z.mean(1) - 0.585))
        & (z.mean(1) < 0.85)
    )
    lamp = groove(rear[surround], perimeter[surround], 0.0024)
    rear = np.concatenate([rear[~surround], lamp])
    x, y, z = coords(rear)
    joint = (z.mean(1) > 0.566) & (z.mean(1) < 0.615) & (x.mean(1) > 1.91)
    rear = np.concatenate([rear[~joint], groove(rear[joint], x[joint] - 1.956, 0.0031)])
    body = np.concatenate([center, front, rear])
    # Keep the scan's hinged bonnet as a separate assembly.
    bonnet = get(groups == 1)
    for tri, is_lid in [(bonnet, True), (body, False)]:
        x, y, z = coords(tri)
        m = (
            (x.mean(1) < -0.865)
            & (x.mean(1) > -2.03)
            & (z.mean(1) > 0.693)
            & (abs(y).mean(1) > 0.598)
        )
        q = tri[m]
        x, y, z = coords(q)
        if is_lid:
            q, strip = channel(q, abs(y) - hood_width(x, y), 0.0036)
            emit("Hood edge shadow", strip, shadow)
        else:
            q = groove(q, abs(y) - hood_width(x, y), 0.0036)
        combined = np.concatenate([tri[~m], q])
        if is_lid:
            emit("Scan Bonnet", combined, ratio=0.61)
        else:
            body = combined
    emit("Recessed panel gaps", np.concatenate(gaps), shadow)
    split_panels(body, emit)


def split_panels(body, emit):
    """Separate the actual stampings at the channels traced on the scan."""
    from nose import lens
    from parts import mat

    x, y, z = body[:, :, :3].mean(1).T
    r = abs(y)
    first, post, end = door_lines(x, y, z)
    flap = rounded(0.092 - abs(x - 1.475 + 0.041 * (z - 0.776)), 0.073 - abs(z - 0.777), 0.026)
    lid = curve(z, [0.55, 0.585, 0.72, 0.828, 0.937], [0.487, 0.498, 0.534, 0.559, 0.564])
    doors = (z <= belt(x) + 0.001) & (first >= 0) & (end <= 0)
    outer = (x > 1.88) & (r > lid) & (rounded(0.101 - abs(z - 0.716), x - 1.896, 0.054) > 0)
    taken = np.zeros(len(x), bool)

    def part(name, mask, ratio=0.25, side=False, finish=None):
        for sign, label in [(-1, " left"), (1, " right")] if side else [(0, "")]:
            section = mask & ~taken & ((sign == 0) | (sign * y > 0))
            if not section.any():
                raise ValueError(f"Missing panel {name + label}")
            args = [] if finish is None else [finish]
            emit("Scan " + name + label, body[section], *args, ratio=ratio)
            taken[section] = True

    part("Front bumper", (x < -1.50) & (z < 0.568 - 0.01 * ease(0.65, 0.37, r)), 0.37)
    part("Rear bumper", (x > 1.46) & (z < 0.567 - 0.011 * ease(0.51, 0.47, r)), 0.29)
    part(
        "Rocker",
        (abs(x) < 1.1) & (z + 0.003 * x < 0.300),
        0.35,
        True,
        mat("Rocker rubber", "#181a1e", 0.06, 0.5),
    )
    part("Front door", doors & (post < 0), 0.18, True)
    part("Rear door", doors & (post >= 0), 0.18, True)
    part("Fuel door", (y > 0.70) & (flap > 0), 0.29)
    part("Headlight", lens(x, y, z) > 0, 0.85, True)
    part("Taillight", outer, 0.80, True)
    part("Euro trunk", (x > 1.58) & (r < lid), 0.36)
    part(
        "Canopy",
        (z > belt(x)) & (x > -1.113 + 0.413 * r * r) & (x < 1.78 - 0.526 * r * r),
        0.245,
    )
    part("Front fender", x < 0, 0.29, True)
    part("Rear quarter", ~taken, 0.28, True)
