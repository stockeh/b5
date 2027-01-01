"""Fair the B5 doors and rear quarters after the wheel and sill fit."""

import bmesh
import bpy
import numpy as np
from fender_fit import ease
from scipy.interpolate import CubicSpline, LinearNDInterpolator
from scipy.spatial import Delaunay


def roof_return(roof, crown, inner):
    """Bridge the rectangular cut to the radiused glass seal in the paint."""
    bm = bmesh.new()
    bm.from_mesh(roof)
    uv = bm.loops.layers.uv.active

    # Reuse every point on the original cut to keep the thin panel watertight.
    # At the cut, project the steel onto the same crown as the closed glass.
    border = []
    for v in bm.verts:
        x, y, z = v.co
        d = max(abs(x - 0.089) - 0.241, abs(y) - 0.410)
        if z > 1.24 and abs(d) < 1e-6:
            v.co.z = crown(x, y)
            border.append(v)
    # Stitch directly into the body, extending its paint UVs to the seal.
    # A separate untextured band leaves a rectangular outline around it.
    vertices = [bm.verts.new(p) for p in inner] + border
    points = np.array([v.co[:] for v in vertices])
    paint = LinearNDInterpolator(
        points[len(inner):, :2], [next(iter(v.link_loops))[uv].uv[:] for v in border]
    )
    tex = paint(points[:, :2])
    triangles = Delaunay(points[:, :2]).simplices
    # The inner ring is convex. Keep just the triangles between the rings.
    faces = triangles[np.any(triangles >= len(inner), axis=1)]
    for indices in faces:
        face = bm.faces.new([vertices[i] for i in indices])
        face.smooth = True
        for loop, i in zip(face.loops, indices):
            loop[uv].uv = tex[i]
    # The same outer shell has a UV split across the painted facet over
    # each tail lamp. Weld the coincident positions, keeping the separate
    # UV loops. This stops a moving highlight jumping across the seam.
    seam = [
        v for v in bm.verts
        if 1.90 < v.co.x < 2.025 and 0.58 < abs(v.co.y) < 0.70
        and 0.84 < v.co.z < 0.94
    ]
    bmesh.ops.remove_doubles(bm, verts=seam, dist=0.00001)
    bm.to_mesh(roof)
    bm.free()
    roof.update()


def _arch(p):
    # The S4 door moulding was shortened vertically for the A4. Its end
    # moved the neighbouring seam and lip too, leaving a kink in the arc.
    # Use two continuous curves through the undisturbed stations either
    # side of it. Measurements in mm in the near-profile view.
    x, y, z = p.T

    def correction(points):
        h, u = np.array(points).T
        keep = (h < 410) | (h > 536)
        original = CubicSpline(h, u)
        restored = CubicSpline(h[keep], u[keep])
        height = np.clip(z, h[0], h[-1])
        return original(height), restored(height) - original(height)

    lip, dl = correction([
        (345.4, 893.2), (363.9, 897.8), (382.2, 903.2), (400.2, 909.3),
        (422.5, 916.2), (446.7, 924.2), (458.3, 933.2), (470.2, 942.9),
        (484.7, 953.4), (500.5, 964.4), (515.6, 976.2), (529.8, 989.0),
        (543.0, 1002.8), (555.0, 1017.2), (565.6, 1031.3),
    ])
    seam, ds = correction([
        (349.7, 861.6), (369.6, 866.4), (389, 871.6), (408, 877.7),
        (436.3, 884.9), (458.8, 892.9), (469.3, 901.6), (479.8, 911),
        (491.3, 921.4), (510.4, 932.7), (528.9, 944.9), (545.6, 958.4),
        (561.1, 973.3), (575.5, 989), (588.1, 1004.5),
    ])
    # Move trim, liner, rolled sheet and dark reveal as a unit. Blend only
    # within the 30 mm land between the seam bevel and the folded edge.
    weight = ease(735, 792, abs(y)) * ease(-87, -18, x - seam) * ease(92, 21, x - lip)
    x += weight * (ds + (dl - ds) * ease(seam + 10, lip - 5, x))


def _panels(p, normals, roof_normal):
    # The winding of a few very narrow triangles at the door ends gives a
    # false hollow on the wide adjoining skin. Carry the measured slopes
    # across the door fields, retaining the real edge radii and grip bowls.
    x, y, z = p.T
    nx, ny, nz = normals.T
    side = np.sign(y)
    lower = ease(302, 331, z) * ease(455, 433, z)
    upper = ease(493, 524, z) * ease(751, 696, z)
    w = (
        (lower + upper)
        * ease(-916, -854, x)
        * ease(981, 837, x)
        * ease(779, 813, abs(y))
        * ease(0.22, 0.125, abs(nx))
        * ease(0.89, 0.97, ny * side)
    )
    longitudinal = np.clip((x + 359) / 54000, -0.009, 0.024)
    aft = ease(50, 874, x)
    slope = np.interp(
        z, [305, 336, 378, 411, 451, 500, 550, 610, 663, 710, 750],
        [-0.38, -0.266, -0.132, -0.077, -0.025, 0.021, 0.039, 0.04, 0.049, 0.077, 0.11],
    )
    slope *= 1 - 0.18 * lower * aft
    slope += 0.018 * upper * aft * ease(597, 712, z)
    skin = np.column_stack([longitudinal, side, slope])
    skin /= np.linalg.norm(skin, axis=1, keepdims=True)
    normals += (skin - normals) * w[:, None]

    # Preserve the outer fold above each lamp. Average along the long
    # deck pressing, with little influence across the crease or gutter.
    i = np.flatnonzero(
        (x > 1480) & (x < 2040) & (abs(y) > 540) & (abs(y) < 765)
        & (z > 796) & (z < 996) & (side * ny > 0.08) & (nz > -0.04)
    )
    q = p[i] / (65, 32, 19)
    d = ((q[:, None] - q) ** 2).sum(axis=2)
    angle = 1 - normals[i] @ normals[i].T
    kernel = np.exp(-0.5 * d - angle / 0.027)
    fair = (kernel @ normals[i]) / kernel.sum(axis=1)[:, None]
    blend = ease(1520, 1710, x[i]) * ease(2040, 2010, x[i]) * ease(820, 849, z[i])
    normals[i] += (fair - normals[i]) * blend[:, None]
    # Share tangents through the painted return and the rounded reveal.
    roof = (abs(x - 89) < 242) & (abs(y) < 411) & (z > 1250)
    for j in np.flatnonzero(roof):
        normals[j] = roof_normal(x[j] * 0.001, y[j] * 0.001)
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-8)


def _lens(mesh):
    # Along the wrap of the lens, the sparse last row blends into a
    # submillimetre bevel. Keep its pitch as smooth as the broad face.
    p = np.array([v.co[:] for v in mesh.vertices]) * 1000
    n = np.array([v.normal[:] for v in mesh.vertices])
    x, y, z = p.T
    i = np.flatnonzero((x > 1880) & (z > 754) & (n[:, 2] > 0.10) & (n[:, 2] < 0.55))
    q = p[i] / (23, 25, 33)
    d = ((q[:, None] - q) ** 2).sum(axis=2)
    kernel = np.exp(-0.5 * d)
    average = (kernel @ n[i]) / kernel.sum(axis=1)[:, None]
    w = ease(1884, 1930, x[i]) * ease(542, 572, abs(y[i])) * ease(760, 803, z[i])
    n[i] += (average - n[i]) * w[:, None]
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-8)
    mesh.normals_split_custom_set_from_vertices(n.tolist())


def fit(roof_normal):
    scene = bpy.context.scene
    for side in ("L", "R"):
        _lens(scene.objects[f"aud_s4_00_lod0_glass{side}TL_detail_glass_red_"].data)
    body = scene.objects["aud_s4_00_lod0_body_body_"]
    parts = [
        body, scene.objects["aud_s4_00_lod0_body_black_"],
        scene.objects["Arch returns and lower trim"],
        *(o for o in scene.objects if o.name.startswith("Rubbing strip lower edge")),
    ]
    for obj in parts:
        mesh = obj.data
        p = np.array([v.co[:] for v in mesh.vertices]) * 1000
        _arch(p)
        mesh.vertices.foreach_set("co", (p * 0.001).astype("f").ravel())
        mesh.update()
        if obj == body:
            # Keep the existing custom normals on the front wings.
            corners = np.array([loop.vertex_index for loop in mesh.loops])
            normals = np.array([n.vector[:] for n in mesh.corner_normals])
            values, first, inverse = np.unique(corners, return_index=True, return_inverse=True)
            targets = normals[first].copy()
            _panels(p[values], targets, roof_normal)
            normals += (targets - normals[first])[inverse]
            mesh.normals_split_custom_set(normals.tolist())
