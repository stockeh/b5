"""Fit the original textured Quattro triangles to the A4.

Run scan_parts.py first. Uses the aligned, packed source in the local
quattro.py study. The web export uses the fitted scan and its original 8K UVs.
"""

import argparse
import subprocess
import tempfile
from pathlib import Path

import bpy
import decklid
import greenhouse
import grille
import lines
import nose
import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components


def fade(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def aligned(path):
    bpy.ops.wm.open_mainfile(filepath=str(path.resolve()), use_scripts=False)
    obj = bpy.data.objects["Quattro • aligned scan"]
    m = obj.data
    assert len(m.polygons) == 999948
    p = np.empty(len(m.vertices) * 3, "f")
    m.vertices.foreach_get("co", p)
    f = np.empty(len(m.loops), "i")
    m.loops.foreach_get("vertex_index", f)
    uv = np.empty(len(m.loops) * 2, "f")
    m.uv_layers.active.data.foreach_get("uv", uv)
    atlas = next(i for i in bpy.data.images if i.name.endswith("diffuse.jpg"))
    assert tuple(atlas.size) == (8192, 8192)
    return p.reshape(-1, 3), f.reshape(-1, 3), uv.reshape(-1, 3, 2), bytes(atlas.packed_file.data)


def arches(x, y, z):
    # The raw capture has a small left/right rake. Only correct its effect on
    # the openings. The rim, rubber and brake carriers have their own transforms.
    cx = np.where(x < 0, -1.35, 1.26)
    radius = np.where(x < 0, 0.396, 0.388) - 0.010 * y
    return np.hypot(x - cx, np.maximum(0, z - 0.315)) - radius


def crop(p, f, uv):
    x, y, z = p[f].mean(axis=1).T
    side = abs(y)
    lower = np.where(x < -1.35, 0.285, np.where(x > 1.26, 0.358, 0.301))
    keep = (z >= lower) & (arches(x, y, z) > 0)
    # Remove the ground, exhaust stub and occluded undercarriage triangles.
    keep &= (side > 0.69) | (z > 0.72) | (x < -1.88) | (x > 1.89)
    f = f[keep]
    uv = uv[keep]
    ids, idx = np.unique(f, return_inverse=True)
    f = idx.reshape(-1, 3).astype("i")
    p = p[ids]
    edges = np.stack([f.ravel(), np.roll(f, 1, axis=1).ravel()])
    graph = csr_matrix((np.ones(edges.shape[1], "f"), edges), shape=(len(p),) * 2)
    _, labels = connected_components(graph, directed=False)
    sel = np.bincount(labels)[labels[f[:, 0]]] > 120
    return p, f[sel], uv[sel]


def smooth(p, f):
    # Uniform Laplacian on the retained scan topology. Filter more strongly
    # on glass and the hood where reflected light created photogrammetry pits.
    i = f.ravel()
    j = np.roll(f, 1, axis=1).ravel()
    w = np.clip(0.008 / np.maximum(0.001, np.linalg.norm(p[i] - p[j], axis=1)), 0.2, 1.75)
    a = csr_matrix((w, (i, j)), shape=(len(p),) * 2)
    a = a + a.T
    a = a.multiply(1 / np.maximum(1e-7, a.sum(1))).tocsr()
    _, y, z = p.T
    r = abs(y)
    q = p.copy()
    for k in range(38):
        q += 0.52 * (a @ q - q)
        if k == 5:
            light = q.copy()
    flat = fade(0.68, 0.58, r) * fade(0.73, 0.87, z)
    flat = np.maximum(flat, 0.91 * fade(0.92, 1.08, z))
    flat = np.maximum(flat, 0.51 * fade(0.45, 0.61, z) * fade(0.9, 0.75, z))
    p = light + (q - light) * flat[:, None]
    return p, a


def convert(p):
    x, y, z = p.T
    r = abs(y)
    # Bring the reflective lamp and intake cavities back to the local front
    # surface. Keep the scan UVs, corner, indicator boundary and hood seam.
    nose = fade(-1.77, -1.92, x) * fade(0.815, 0.76, r)
    cover = np.interp(
        r,
        [0, 0.15, 0.3, 0.4, 0.5, 0.6, 0.7, 0.76, 0.8],
        [2.237, 2.23, 2.214, 2.197, 2.166, 2.13, 2.078, 2.01, 1.93],
    )
    bumper = cover + np.interp(
        z,
        [0.27, 0.32, 0.39, 0.45, 0.50, 0.53, 0.57, 0.61, 0.64],
        [-0.10, -0.056, -0.022, 0, 0.002, -0.003, -0.029, -0.068, -0.088],
    )
    x += nose * fade(0.63, 0.562, z) * (-bumper - x)
    lamp = np.interp(
        r,
        [0.34, 0.39, 0.45, 0.52, 0.6, 0.65, 0.70, 0.735, 0.765, 0.80],
        [2.12, 2.107, 2.09, 2.069, 2.04, 2.01, 1.971, 1.934, 1.881, 1.81],
    ) - 0.30 * (z - 0.679)
    x += (
        nose
        * fade(0.36, 0.423, r)
        * fade(0.565, 0.625, z)
        * fade(0.8, 0.735, z)
        * (-lamp - x)
        * 0.9
    )
    # Re-press the narrow US tag well into the wide Euro pocket. Preserve
    # the surrounding deck, four-ring emblem, shoulder and original lamps.
    m = fade(2.02, 2.11, x) * fade(0.631, 0.672, z) * fade(0.94, 0.882, z) * fade(0.405, 0.303, r)
    u = fade(0.302, 0.27, r) * fade(0.669, 0.69, z) * fade(0.86, 0.833, z)
    plane = 2.18 - 0.14 * (z - 0.665) - 0.149 * r * r
    x += m * (plane - 0.050 * u - x)
    # The unmodified axle elevations are identical in the two cars.
    z -= 0.045 + 0.030 * (x + 1.35) / 2.61 - 0.011 * y

    # Repair missing depth in the specular patches on the bonnet and the
    # driver's mirror shadow. Interpolate intact cross sections, leaving the
    # outer perimeter, lamp openings and UV seams alone.
    from scipy.interpolate import PchipInterpolator

    mid = PchipInterpolator(
        [-2.1, -2.0, -1.9, -1.8, -1.7, -1.4, -1.3, -1.2, -1.04],
        [0.749, 0.795, 0.825, 0.845, 0.864, 0.900, 0.909, 0.925, 0.941],
    )
    crown = mid(np.clip(x, -2.1, -1.04)) - 0.125 * r * r - 0.21 * r**6
    crease = 0.38 + 0.16 * (x + 2)
    crown += 0.008 * np.exp(-(((r - crease) / 0.047) ** 2))
    weight = (
        fade(-2.06, -1.75, x) * fade(-1.027, -1.12, x) * fade(0.586, 0.44, r) * fade(0.69, 0.735, z)
    )
    z += weight * (crown - z)
    door = (
        fade(-0.903, -0.79, x)
        * fade(-0.295, -0.49, x)
        * fade(0.578, 0.722, z)
        * fade(0.903, 0.846, z)
        * fade(0.62, 0.733, r)
    )
    y += door * (np.sign(y) * (0.848 - 0.179 * (z - 0.7)) + 0.007 - y)
    bottom = fade(0.372, 0.298, z) * fade(-0.974, -0.9, x) * fade(0.887, 0.818, x)
    y += bottom * (np.sign(y) * (0.842 + 0.21 * (z - 0.32)) + 0.005 - y)

    # The folded lip sits a few millimeters above the loaded tire.
    cx = np.where(x < 0, -1.35, 1.26)
    d = np.hypot(x - cx, np.maximum(0, z - 0.315))
    fl = fade(0.448, 0.36, d) * fade(0.69, 0.815, r)
    dz = np.maximum(0, z - 0.315)
    dx = x - cx
    edge = fade(0.485, 0.368, d) * fade(0.69, 0.807, r)
    x -= edge * dx * np.where(x < 0, 0.076, 0.061)
    z -= edge * dz * 0.008
    y += np.sign(y) * fl * (np.where(x < 0, 0.858, 0.851) - r) * 0.8


def regions(x, y, z):
    r = abs(y)
    # Retain the grille on the hinged panel, and the lamps on the fenders.
    width = lines.hood_width(x, y)
    top = (x < -1.111 + 0.413 * r**2) & (r < width) & (z > 0.731 - 0.021 * r)
    hood = top | (
        (x < -2.053)
        & (r < 0.372 + 0.015 * np.sign(y) + 0.036 * (z - 0.59) / 0.143)
        & (z > 0.57 - 0.012 * fade(0.37, 0.28, r))
    )
    lid = (x > 2.0) & (r < 0.47 + 0.08 * fade(0.56, 0.874, z)) & (z > 0.562)
    lamp = (x < -1.77) & (r > 0.365) & (z > 0.535) & (z < 0.754)
    rear = (x > 1.77) & (r > 0.425) & (z > 0.549) & (z < 0.855)
    glass = z > 0.871 + 0.016 * (x + 0.78)
    return np.select(
        [hood, lid, lamp, rear, glass, x < -1.69, x > 1.64], [1, 2, 3, 4, 5, 6, 7], default=0
    )


def normals(p, f, a):
    v = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    v /= np.maximum(1e-9, np.linalg.norm(v, axis=1, keepdims=True))
    n = np.zeros_like(p)
    for j in range(3):
        np.add.at(n, f[:, j], v)

    def unit(x):
        return x / np.maximum(1e-9, np.linalg.norm(x, axis=1, keepdims=True))

    n = unit(n)
    for k in range(86):
        n = unit(0.38 * n + 0.62 * (a @ n))
        if k == 8:
            short = n.copy()
    x, y, z = p.T
    weight = np.maximum(fade(0.47, 0.68, z) * fade(0.86, 0.67, abs(y)), fade(0.78, 0.98, z))
    weight = np.maximum(weight, 0.65 * fade(0.31, 0.47, z))
    weight = np.maximum(weight, 0.90 * fade(0.43, 0.54, z) * fade(0.918, 0.86, z))
    out = unit(short + (n - short) * weight[:, None])
    # Use the tangent of the spline through the doors so the highlight
    # travels through the post continuously. Retain the pressed finger cups.
    blend = (
        fade(-0.988, -0.81, x)
        * fade(1.16, 0.79, x)
        * fade(0.30, 0.39, z)
        * fade(lines.belt(x), lines.belt(x) - 0.068, z)
    )
    for u, v in lines.HANDLES:
        blend *= fade(0.058, 0.113, np.hypot(x - u, 1.25 * (z - v + 0.017)))
    side = np.sign(y)
    slope = (lines.side_width(x, z - 0.009, side) - lines.side_width(x, z + 0.009, side)) / 0.018
    fair = unit(np.stack([0.018 * (x + 0.24) + 0.056 * np.maximum(0, x - 0.72), side, slope], 1))
    return unit(out + (fair - out) * blend[:, None] * 0.84)


def geometry(name, p, f, material, uv=None, n=None):
    m = bpy.data.meshes.new(name)
    m.vertices.add(len(p))
    m.vertices.foreach_set("co", np.asarray(p, "f").ravel())
    m.loops.add(f.size)
    m.loops.foreach_set("vertex_index", np.asarray(f, "i").ravel())
    m.polygons.add(len(f))
    m.polygons.foreach_set("loop_start", np.arange(0, f.size, f.shape[1], dtype="i"))
    if uv is not None:
        layer = m.uv_layers.new()
        layer.data.foreach_set("uv", np.asarray(uv, "f").ravel())
    m.update()
    m.shade_smooth()
    if n is not None:
        m.normals_split_custom_set_from_vertices(n.tolist())
    m.materials.append(material)
    ob = bpy.data.objects.new(name, m)
    bpy.context.collection.objects.link(ob)
    return ob


def trim(p, f, adjacency):
    from parts import box, mat

    rubber = mat("Scan returns", "#17171b", 0.01, 0.66)
    # Return the open boundaries into the wheel wells and under the car.
    e = np.stack([f.ravel(), np.roll(f, -1, axis=1).ravel()], axis=1)
    code = e.min(axis=1).astype("int64") * len(p) + e.max(axis=1)
    _, ix, count = np.unique(code, return_index=True, return_counts=True)
    ends = e[ix[count == 1]]
    ids, edges = np.unique(ends, return_inverse=True)
    edges = edges.reshape(-1, 2)
    q = p[ids]
    x, y, z = q.T
    print("Open boundary", len(q), q.min(0), q.max(0))
    side = np.sign(y)
    cx = np.where(x < 0, -1.35, 1.26)
    radius = np.hypot(x - cx, np.maximum(0, z - 0.315))
    isarch = (radius < 0.393) & (abs(y) > 0.65)
    # Snap only open vertices to the measured arch and valance curves.
    th = np.arctan2(np.maximum(0, z - 0.315), abs(x - cx))
    rr = 1 / np.sqrt((np.cos(th) / 0.362) ** 2 + (np.sin(th) / np.where(x < 0, 0.351, 0.314)) ** 2)
    x[isarch] += ((rr - radius) * np.sign(x - cx) * np.cos(th))[isarch]
    z[isarch] += ((rr - radius) * np.sin(th))[isarch]
    y[isarch] = side[isarch] * np.where(x < 0, 0.858, 0.851)[isarch]
    line = np.where(x < -1.35, 0.242, np.where(x > 1.26, 0.295, 0.253))
    z[~isarch] = line[~isarch]
    # All surfaces must share a continuous lip around each tire.
    z[isarch] = np.maximum(line[isarch], z[isarch])
    # Carry the edge displacement into the first few rings. Moving only
    # the boundary folds the triangles over the wheel well at the rocker.
    change = q - p[ids]
    delta = np.zeros_like(p)
    for _ in range(48):
        delta[ids] = change
        delta = adjacency @ delta
    delta[ids] = change
    p += delta
    px, py, pz = p.T
    base = np.where(px < -1.35, 0.242, np.where(px > 1.26, 0.295, 0.253))
    pz[:] = np.maximum(base, pz)
    # Keep the stamped surface tangent to the arch. Old tire reflections
    # left dents just inboard of the boundary, especially on the rear quarter.
    hub = np.where(px < 0, -1.35, 1.26)
    span = np.where(px < 0, 0.351, 0.314)
    d = np.hypot((px - hub) / 0.362, np.maximum(0, pz - 0.315) / span)
    lip = np.where(px < 0, 0.858, 0.851)
    blend = fade(1.139, 1.022, d) * fade(0.705, 0.794, abs(py))
    py += blend * (np.sign(py) * lip - py)
    # Project any overhanging points back behind the cut.
    shift = np.maximum(0, 1.0004 / np.maximum(0.5, d) - 1) * fade(0.72, 0.79, abs(py))
    px += shift * (px - hub)
    pz += shift * np.maximum(0, pz - 0.315)
    p[ids] = q
    decklid.valance(p, adjacency, ids, edges)
    q[:] = nose.arch_returns(p, adjacency, ids, edges, isarch)
    xf = np.where(x < -1.35, 0.058, np.where(x > 1.26, -0.082, 0))
    floor = np.where(x < -1.35, 0.147, np.where(x > 1.26, 0.177, 0.171))
    # Lower cooling apertures sit in the dark chin below the painted bumper.
    # Fold the shell inwards to make a continuous recessed back and lower sill.
    chin = (x < -1.968) * fade(0.595, 0.574, abs(y))
    outlet = (x > 2.0) * fade(0.123, 0.079, abs(y + 0.414))
    floor += 0.08 * outlet
    loops = [q]
    for station, front, recess in (
        (0.11, 0.045, 0), (0.15, 0.073, 0.003), (0.19, 0.104, 0.021),
        (0.25, 0.15, 0.024), (0.48, 0.334, 0.022), (0.54, 0.39, 0.003),
        (0.59, 0.43, 0), (0.93, 0.93, 0), (1.0, 1.0, 0)
    ):
        t = station + (front - station) * chin
        strip = q.copy()
        strip[:, 1] -= side * np.where(isarch, 0.313 * t, 0.002 + 0.016 * t * t)
        strip[:, 0] += np.where(isarch, 0, xf * t * t)
        strip[:, 0] += recess * chin - 0.036 * outlet * t
        strip[:, 2] += np.where(isarch, 0.018 * t, (floor - z) * t)
        loops.append(strip)
    stations = q[(x < -2.0) & (abs(y) < 0.635)]
    stations = stations[stations[:, 1].argsort()]
    from parts import mat
    webs = mat("Air dam graphite", "#3a3b3e", 0.08, 0.45)
    for lateral in (-0.492, -0.403, -0.324, -0.216, -0.108, 0, 0.108, 0.216, 0.324, 0.403, 0.492):
        front = np.interp(lateral, stations[:, 1], stations[:, 0])
        box(
            "Air dam web",
            (front + 0.022, lateral, 0.221),
            (0.026, 0.021 if abs(lateral) == 0.324 else 0.008, 0.037),
            webs,
            0.002,
            rot=(0, -0.29, 0),
        )
    pts = np.vstack(loops)
    faces = []
    for j in range(len(loops) - 1):
        a, b = edges.T + j * len(q)
        faces.append(np.stack([b, a, a + len(q), b + len(q)], axis=1))
    geometry("Arch returns and lower trim", pts, np.vstack(faces), rubber)
    for center in (-1.35, 1.26):
        for s in (-1, 1):
            box("Inner wheel tub", (center, s * 0.514, 0.403), (0.72, 0.034, 0.536), rubber, 0.035)
    box("Front undertray", (-1.876, 0, 0.199), (0.33, 1.25, 0.047), rubber, 0.021)
    box("Rear undertray", (1.862, 0, 0.221), (0.42, 1.19, 0.041), rubber, 0.021)
    decklid.straight_lip()


def bonnet_returns(p, f, groups):
    """Dress the cut edge of the closed scan with folded steel and lamp backs."""
    from body import sheet
    from parts import black, box, mat

    enamel = mat("Bay enamel", "#e2dfd4", 0.16, 0.38)
    # Follow the actual boundary on both sides so the closed assembly stays continuous.
    faces = f[groups == 1]
    e = np.stack([faces.ravel(), np.roll(faces, -1, axis=1).ravel()], axis=1)
    code = e.min(axis=1).astype("int64") * len(p) + e.max(axis=1)
    _, ix, counts = np.unique(code, return_index=True, return_counts=True)
    ids, edges = np.unique(e[ix[counts == 1]], return_inverse=True)
    edges = edges.reshape(-1, 2)
    pts = p[ids]
    adj = csr_matrix((np.ones(len(edges)), edges.T), shape=(len(pts),) * 2)
    adj = adj + adj.T
    adj = adj.multiply(1 / np.maximum(1, adj.sum(1))).tocsr()
    for _ in range(5):
        pts += 0.42 * (adj @ pts - pts)
    p[ids] = pts
    # Sample the lip on each fender and blend it into the inner rail.
    for side in [-1, 1]:
        x, y, z = pts.T
        ok = (y * side > 0.635) & (x < -0.88) & (z > 0.703)
        curve = pts[ok]
        curve = curve[np.argsort(curve[:, 0])]
        rows = []
        for station in np.linspace(-1.96, -0.91, 95):
            height = np.interp(station, curve[:, 0], curve[:, 2])
            width = side * np.interp(station, curve[:, 0], curve[:, 1])
            rows.append(
                [
                    (station, side * (width + d), height + h)
                    for d, h in [
                        (0.043, -0.095),
                        (0.01, -0.024),
                        (0.003, -0.005),
                        (0, -0.003),
                        (-0.005, -0.005),
                        (-0.007, -0.013),
                        (-0.011, -0.021),
                        (-0.021, -0.025),
                        (-0.109, -0.038),
                        (-0.12, -0.049),
                        (-0.123, -0.18),
                    ]
                ]
            )
        sheet("Fender return", rows, enamel, flip=side > 0)
        box(
            "Lamp backing",
            (-1.918, side * 0.518, 0.634),
            (0.188, 0.294, 0.127),
            black,
            0.017,
            rot=(0, 0, -side * 0.36),
        )
        box(
            "Lamp top seal",
            (-1.931, side * 0.519, 0.699),
            (0.145, 0.304, 0.013),
            black,
            0.006,
            rot=(0, 0, -side * 0.36),
        )


def details(p, f):
    from body import accessories, sheet
    from mathutils.bvhtree import BVHTree
    from parts import box, paint

    ix = ((abs(p[f[:, 0], 1]) > 0.66) | (p[f[:, 0], 0] < -2.0)) & (p[f[:, 0], 2] < 0.92)
    ids, idx = np.unique(f[ix], return_inverse=True)
    tree = BVHTree.FromPolygons(p[ids].tolist(), idx.reshape(-1, 3).tolist(), all_triangles=True)
    for s in (-1, 1):

        def at(x, z, s=s):
            hit = tree.ray_cast((x, 1.3 * s, z), (0, -s, 0))[0]
            return hit.y if hit else s * 0.847

        def side_point(side, x, z, d):
            return x, side * (lines.side_width(x, z, side) + d), z

        accessories(s, "left" if s < 0 else "right", side_point, lines.HANDLES)
        for start, end in [(-0.951, -0.882), (-0.877, 0.174), (0.179, 0.91)]:
            rows = []
            for x in np.linspace(start, end, 72):
                z = 0.491 - 0.006 * x
                y = np.median([at(x + dx, z) for dx in (-0.006, 0, 0.006)])
                taper = fade(0, 0.018, min(x - start, end - x))
                rows.append(
                    [
                        (x, y + s * d * taper, z + dz)
                        for d, dz in [
                            (-0.005, -0.015),
                            (0.002, -0.017),
                            (0.005, -0.014),
                            (0.006, 0.009),
                            (0.005, 0.013),
                            (0.001, 0.016),
                            (-0.006, 0.016),
                        ]
                    ]
                )
            sheet("Pearl side moulding", rows, paint, flip=s > 0)
        # Sink the cap into the sloped bumper, keeping its rolled edge proud.
        surface = tree.ray_cast((-2.278, 0.501 * s, 0.692), (1, 0, -1))[0]
        box(
            "Washer cap",
            (surface.x + 0.002, surface.y, surface.z - 0.002),
            (0.048, 0.082, 0.011),
            paint,
            0.006,
            rot=(0, -0.72, -s * 0.19),
        )


def studio_material(ob, source):
    """Editable Cycles finish, using the same atlas and object axes as the WebGL shader."""
    material = source.copy()
    material.name = ob.name + " • pearl"
    ob.data.materials[0] = material
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    tex = next(node for node in tree.nodes if node.type == "TEX_IMAGE")
    tex.location = (-1650, 460)
    atlas = tex.outputs[0]
    pearl = (0.815, 0.776, 0.682, 1)
    ink = (0.006, 0.007, 0.01, 1)
    material.diffuse_color = pearl
    shader.inputs["Coat Weight"].default_value = 1.0
    shader.inputs["Coat Roughness"].default_value = 0.091
    shader.inputs["Metallic"].default_value = 0.145
    shader.inputs["Roughness"].default_value = 0.305

    def node(kind, x, y):
        item = tree.nodes.new("ShaderNode" + kind)
        item.location = x, y
        return item

    def feed(socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            tree.links.new(value, socket)
        else:
            socket.default_value = value

    def ramp(a, b, c1, c2, level=0):
        r = node("ValToRGB", -1250, 420 - level * 315)
        tree.links.new(atlas, r.inputs[0])
        for elem, pos, col in zip(r.color_ramp.elements, (a, b), (c1, c2)):
            elem.position = pos
            elem.color = col
        r.color_ramp.interpolation = "EASE"
        return r.outputs[0]

    coords = node("TexCoord", -1960, -530)
    axes = node("SeparateXYZ", -1740, -530)
    tree.links.new(coords.outputs["Object"], axes.inputs[0])
    _, y, z = axes.outputs
    rows = {}

    def math(op, a, b=0, column=0):
        rows[column] = rows.get(column, 0) + 1
        opnode = node("Math", -1430 + column * 195, -720 - 206 * rows[column])
        opnode.operation = op
        feed(opnode.inputs[0], a)
        feed(opnode.inputs[1], b)
        return opnode.outputs[0]

    r = math("ABSOLUTE", y)

    def region(*limits):
        mask = None
        for i, (axis, sign, threshold) in enumerate(limits):
            test = math("LESS_THAN" if sign == "<" else "GREATER_THAN", axis, threshold, 1)
            mask = test if mask is None else math("MULTIPLY", mask, test, i + 1)
        return mask

    layers = 0
    color = ramp(0.045, 0.39, ink, pearl)

    def overlay(mask, paint):
        nonlocal color, layers
        mix = node("MixRGB", -905 + layers * 200, 375)
        for i, v in enumerate((mask, color, paint)):
            feed(mix.inputs[i], v)
        color = mix.outputs[0]
        layers += 1

    name = ob.name
    if name.startswith("Scan Taillight"):
        color = ramp(0.008, 0.226, (0.104, 0.001, 0.003, 1), (0.46, 0.004, 0.012, 1))
        shader.inputs["Roughness"].default_value = 0.149
    elif name.startswith("Scan Headlight"):
        color = ramp(0.015, 0.39, ink, (0.56, 0.58, 0.56, 1))
        overlay(region((r, ">", 0.653)), ramp(0.015, 0.44, ink, (0.092, 0.11, 0.138, 1), 1))
        overlay(ramp(0.23, 0.44, (0, 0, 0, 1), (1, 1, 1, 1), 2), pearl)
        overlay(region((z, "<", 0.577)), pearl)

    elif name == "Scan Front bumper":
        overlay(region((z, "<", 0.576)), pearl)
        for lo, hi in [(0, 0.352), (0.37, 0.657)]:
            overlay(region((z, ">", 0.275), (z, "<", 0.371), (r, ">", lo), (r, "<", hi)), ink)
        overlay(region((z, "<", 0.26)), ink)

    else:
        overlay(1.0, pearl)
    if not name.startswith(("Scan Taillight", "Scan Headlight")):
        # The mica sits below the clearcoat. Use the same local metre scale
        # across doors and fenders, independent of their UV island size.
        flakes = node("TexNoise", -890, -425)
        flakes.label = "Pearl midcoat"
        feed(flakes.inputs["Vector"], coords.outputs["Object"])
        feed(flakes.inputs["Scale"], 1620.0)
        feed(flakes.inputs["Detail"], 1.0)
        rough = node("MapRange", -635, -425)
        feed(rough.inputs["Value"], flakes.outputs["Fac"])
        feed(rough.inputs["To Min"], 0.247)
        feed(rough.inputs["To Max"], 0.363)
        feed(shader.inputs["Roughness"], rough.outputs[0])
        angle = node("LayerWeight", -650, -100)
        flop = node("MixRGB", -430, -100)
        feed(flop.inputs[0], angle.outputs["Facing"])
        feed(flop.inputs[1], (1.01, 1.0, 0.97, 1))
        feed(flop.inputs[2], (0.917, 0.997, 1.144, 1))
        tint = node("MixRGB", -205, 95)
        tint.blend_type = "MULTIPLY"
        feed(tint.inputs[0], 1.0)
        feed(tint.inputs[1], color)
        feed(tint.inputs[2], flop.outputs[0])
        color = tint.outputs[0]
    tree.links.new(color, shader.inputs["Base Color"])


def studio_lighting():
    """Light the pearl and the window reflections with the viewer's workshop."""
    world = bpy.context.scene.world
    world.use_nodes = True
    tree = world.node_tree
    background = next(n for n in tree.nodes if n.type == "BACKGROUND")
    hdr = tree.nodes.new("ShaderNodeTexEnvironment")
    hdr.image = bpy.data.images.load(str(Path("public/b5/workshop.hdr").resolve()))
    hdr.image.pack()
    hdr.image.filepath = "//workshop.hdr"
    hdr.location = (-960, 100)
    ray = tree.nodes.new("ShaderNodeLightPath")
    ray.location = (-970, 470)
    mix = tree.nodes.new("ShaderNodeMixRGB")
    mix.location = (-590, 310)
    tree.links.new(ray.outputs["Is Camera Ray"], mix.inputs[0])
    tree.links.new(hdr.outputs[0], mix.inputs[1])
    mix.inputs[2].default_value = (0.18, 0.203, 0.242, 1.0)
    tree.links.new(mix.outputs[0], background.inputs["Color"])
    background.inputs["Strength"].default_value = 0.42
    # Avoid a bright hard horizon behind the car from the floor edge.
    floor = bpy.data.objects["Showroom floor"]
    floor.scale.x = floor.scale.y = 12
    floor.active_material.node_tree.nodes["Principled BSDF"].inputs[
        "Roughness"
    ].default_value = 0.46
    for ob in bpy.data.objects:
        if ob.type == "LIGHT":
            ob.data.energy *= 0.61
            ob.visible_glossy = False
    trim = bpy.data.materials["Pearl white"].node_tree.nodes["Principled BSDF"]
    trim.inputs["Base Color"].default_value = (0.815, 0.776, 0.682, 1.0)
    trim.inputs["Metallic"].default_value = 0.145
    trim.inputs["Roughness"].default_value = 0.305
    trim.inputs["Coat Weight"].default_value = 1.0
    trim.inputs["Coat Roughness"].default_value = 0.091
    glass = bpy.data.materials["Fitted glass"].node_tree.nodes["Principled BSDF"]
    for key, value in [
        ("Alpha", 1.0),
        ("Transmission Weight", 0.65),
        ("IOR", 1.46),
        ("Metallic", 0.02),
        ("Roughness", 0.068),
        ("Coat Weight", 0.24),
    ]:
        glass.inputs[key].default_value = value
    glass.inputs["Base Color"].default_value = (0.035, 0.074, 0.112, 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scan", type=Path, default=Path("build/B5-Quattro.blend"))
    args = parser.parse_args()
    p, f, uv, jpg = aligned(args.scan)
    p, f, uv = crop(p, f, uv)
    p, a = smooth(p, f)
    convert(p)
    lines.deck(p)
    lines.shoulders(p)
    greenhouse.fair(p, a)
    nose.fair(p, a)
    decklid.fair(p, f)
    lines.door_skin(p)
    grille.press(p)
    n = normals(p, f, a)
    nose.fair_normals(p, n)
    decklid.normals(p, n)
    groups = regions(*p[f].mean(axis=1).T)
    print("Retained triangles", len(f), np.bincount(groups), flush=True)
    bpy.ops.wm.open_mainfile(
        filepath=str(Path("build/scan/parts.blend").resolve()), use_scripts=False
    )
    bpy.context.preferences.filepaths.save_version = 0
    from parts import mat

    from build import collection

    bpy.ops.object.select_all(action="DESELECT")
    collection("1998 Quattro • scan")
    with tempfile.TemporaryDirectory() as tmp:
        atlas = Path(tmp) / "Quattro.jpg"
        atlas.write_bytes(jpg)
        image = bpy.data.images.load(str(atlas))
        image.pack()
        material = mat("Quattro scan", "#ffffff", 0.08, 0.41)
        nodes = material.node_tree.nodes
        base = nodes.new("ShaderNodeTexImage")
        base.image = image
        base.location = (-560, 240)
        material.node_tree.links.new(base.outputs[0], nodes["Principled BSDF"].inputs["Base Color"])
        trim(p, f, a)
        bonnet_returns(p, f, groups)
        details(p, f)
        decklid.details(p, f)
        grille.build()
        grille.ducts(p, f)
        lines.shell(p, f, n, uv, groups, material, geometry)
        bpy.ops.object.select_all(action="DESELECT")
        for ob in bpy.context.collection.objects:
            ob.select_set(True)
        raw = Path(tmp) / "shell.gltf"
        bpy.ops.export_scene.gltf(
            filepath=str(raw),
            export_format="GLTF_SEPARATE",
            export_animations=False,
            export_apply=True,
            use_selection=True,
            export_image_format="AUTO",
        )
        subprocess.run(
            [
                "node_modules/.bin/gltfpack",
                "-i",
                raw,
                "-o",
                "public/b5/quattro.glb",
                "-cc",
                "-kn",
                "-km",
                "-vpf",
                "-vt",
                "16",
                "-vn",
                "12",
            ],
            check=True,
        )
        for ob in bpy.context.collection.objects:
            if ob.type == "MESH" and ob.active_material == material:
                studio_material(ob, material)
        hood = bpy.data.objects["Hood"]
        for name in ("Scan Bonnet", "Hood edge shadow", "Grille carrier"):
            bonnet = bpy.data.objects[name]
            bonnet.parent = hood
            bonnet.matrix_parent_inverse = hood.matrix_world.inverted()
        for ob in bpy.data.objects["BonnetStrut"].children:
            ob.hide_render = True
            ob.hide_viewport = True
        bpy.ops.object.select_all(action="DESELECT")
        image.filepath = "//Quattro.jpg"
        studio_lighting()
        note = bpy.data.texts.get("Body reference") or bpy.data.texts.new("Body reference")
        note.clear()
        note.write(Path("public/b5/credits.txt").read_text())
        bpy.ops.wm.save_as_mainfile(
            filepath=str(Path("assets/B5-Scan.blend").resolve()), compress=True
        )


if __name__ == "__main__":
    main()
