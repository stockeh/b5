"""A4 front cover, bonnet hardware and wheelhouse closeouts in body space."""

import bmesh
import bpy
import numpy as np
from mathutils.bvhtree import BVHTree
from parts import mat, mesh
from scipy.interpolate import CubicSpline, PchipInterpolator


def _fade(lo, hi, t):
    a = np.clip((t - lo) / (hi - lo), 0, 1)
    return a * a * (3 - 2 * a)


def _move(obj, transform):
    data = obj.data
    p = np.empty((len(data.vertices), 3), "f")
    data.vertices.foreach_get("co", p.ravel())
    m = np.array(obj.matrix_world)
    q = p @ m[:3, :3].T + m[:3, 3]
    transform(*q.T)
    p[:] = (q - m[:3, 3]) @ np.linalg.inv(m[:3, :3]).T
    data.vertices.foreach_set("co", p.ravel())
    data.update()


def _nose(x, y, z):
    # Lower the nose and all its attached pieces as one. Fade out before
    # the lamp seals and the leading edge of the hood's stiffener.
    w = _fade(-1.963, -2.107, x) * _fade(0.412, 0.342, abs(y))
    z -= w * 0.0085 * _fade(0.771, 0.712, z)


def _jets(group):
    # The two small black jets are visible on the cowl side of the front view.
    # Seat the flexible gaskets on the actual (sloping) donor skin.
    hood = bpy.context.scene.objects["aud_s4_00_cockpit_hooda_body_"]
    surface = BVHTree.FromPolygons(
        [hood.matrix_world @ v.co for v in hood.data.vertices],
        [p.vertices[:] for p in hood.data.polygons],
    )
    rubber = mat("A4 spray nozzle", "#272930", 0.04, 0.53)
    for side in (-1, 1):
        x, y = -1.278, side * 0.153
        hit, n, _, _ = surface.ray_cast((x, y, 1.25), (0, 0, -1))
        if hit is None:
            raise ValueError("Washer jet missed bonnet")
        # Oval base, short leading ramp, flat rear orifice face.
        rows = []
        t = np.arange(32) * np.pi / 16
        for h, r, shift in (
            (-2, 1, 0),
            (1.2, 1, 0),
            (2, 0.9, 0),
            (2, 0.8, 0),
            (6, 0.68, 1.3),
            (7.6, 0.48, 2.1),
            (8, 0.01, 2.6),
        ):
            a = 0.011 * r * np.cos(t) + shift * 0.001
            b = 0.0093 * r * np.sin(t)
            rows.extend(
                zip(x + a, y + b, hit.z + h * 0.001 - (a * n.x + b * n.y) / n.z)
            )
        faces = [
            (j, k, k + 32, j + 32)
            for j in range(len(rows) - 32)
            for k in [j + 1 if j % 32 != 31 else j - 31]
        ]
        faces.append(tuple(range(len(rows) - 32, len(rows))))
        mesh("A4 screen washer", rows, faces, rubber, group)


def _headlamp_caps(cover):
    # In the calibrated front view the two cap centres fall at
    # (289,732) and (1087,718). Build identical rounded outlines and
    # project each onto its own seat after the bumper has been fitted.
    surface = BVHTree.FromPolygons(
        [v.co for v in cover.data.vertices], [p.vertices[:] for p in cover.data.polygons]
    )
    arc = np.linspace(0, np.pi / 2, 6)
    # The shelf rises ~0.62 mm per mm along the cap. Keep the long edges
    # parallel to the lamp and sweep the short edges around the shoulder.
    outline = []
    for corner in range(4):
        t = arc + corner * np.pi / 2
        dy = 29 * np.sign(np.cos(t.mean())) + 9 * np.cos(t)
        dz = 12 * np.sign(np.sin(t.mean())) + 9 * np.sin(t)
        outline.extend(zip(dy, dz * 0.62))
    n = len(outline)
    for side in (-1, 1):
        def seat(dy, dz):
            y = side * 0.518 + dy * 0.001
            z = 0.526 + dz * 0.001
            hit = surface.ray_cast((-2.3, y, z), (1, 0, 0))[0]
            if hit is None:
                raise ValueError("Headlamp washer missed bumper")
            return np.array(hit)

        rows, faces = [], []
        for scale, lift in (
            (0.98, -0.002), (1, 0.0008), (0.994, 0.0022),
            (0.96, 0.0037), (0.90, 0.0042), (0.56, 0.0049),
        ):
            for dy, dz in outline:
                point = seat(dy * scale, dz * scale)
                point[0] -= lift
                i = len(rows)
                if i >= n:
                    j = i + 1 if (i + 1) % n else i + 1 - n
                    faces.append((i - n, i, j, j - n))
                rows.append(point)
        center = len(rows)
        rows.append(seat(0, 0) - [0.0054, 0, 0])
        for k in range(n):
            i = center - n + k
            j = center - n + (k + 1) % n
            faces.append((i, center, j))
        mesh("Headlamp washer cap", rows, faces, cover.active_material, cover.parent)


def _liners():
    from fender_fit import cover_inset

    scene = bpy.context.scene
    for obj in list(scene.objects):
        if (
            obj.name.startswith(("Upper spring perch", "Strut tower"))
            and obj.parent
            and obj.parent.name in ("BrakeFL", "BrakeFR")
        ):
            obj.data.materials[0] = mat("A4 strut mount", "#1e2022", 0.22, 0.56)
        if obj.name.startswith("Wheel arch end seal") and obj.parent.name in (
            "BrakeFL",
            "BrakeFR",
        ):
            bpy.data.objects.remove(obj, do_unlink=True)
    liner = mat("A4 wheelhouse liner", "#242528", 0.03, 0.79)
    for side in (-1, 1):
        # Thin moulded extensions turn under the sill and behind the
        # bumper. The high edge is buried in the existing arch return.
        for front in (True, False):
            s = 1 if front else -1
            base = -1.731 if front else -0.973
            rows = []
            for y in (
                0.514,
                0.529,
                0.552,
                0.59,
                0.65,
                0.706,
                0.747,
                0.786,
                0.798,
                0.802,
            ):
                t = (y - 0.514) / 0.288
                low = (0.187 - 0.034 * t) if front else (0.178 - 0.006 * t)
                inset = 0.019 * (1 - t) ** 2
                rows.append(
                    [
                        (base + s * (dx - inset), side * y, z)
                        for dx, z in (
                            (-0.022, low + 0.004),
                            (-0.010, low),
                            (-0.003, low + 0.002),
                            (0.001, low + 0.007),
                            (0.0025, 0.218),
                            (0.0015, 0.235),
                            (-0.003, 0.253),
                            (-0.009, 0.273),
                            (-0.011, 0.328),
                        )
                    ]
                )
            if front:
                # Carry the outer shield behind the tucked-in lower corner.
                # Keep its inner edge on the existing wheel tub.
                rows = np.asarray(rows)
                x, y, z = rows.transpose(2, 0, 1)
                y -= side * 0.001 * cover_inset(1000 * x, 1000 * z) * _fade(
                    0.514, 0.802, abs(y)
                )
            k = np.arange(len(rows) * len(rows[0])).reshape(len(rows), -1)
            faces = np.stack(
                (k[:-1, :-1], k[1:, :-1], k[1:, 1:], k[:-1, 1:]), -1
            ).reshape(-1, 4)
            if s * side < 0:
                faces = faces[:, ::-1]
            mesh(
                "A4 wheelhouse extension",
                np.vstack(rows).tolist(),
                faces.tolist(),
                liner,
                scene.objects["A4Sills"],
            )


def fit():
    scene = bpy.context.scene
    for ob in scene.objects["A4Bonnet"].children_recursive:
        if ob.type == "MESH":
            _move(ob, _nose)
    _jets(scene.objects["A4Bonnet"])
    _liners()
    # Keep the physical ducts in Cycles. The old scan material baked in
    # a second set of lower openings at the original scan coordinates.
    bumper = scene.objects["Scan Front bumper"]
    if "cycles" in bumper:
        del bumper["cycles"]
    _apron(bumper)
    rear = scene.objects["Scan Rear bumper"]
    scene["Bumper length (m)"] = max(
        (rear.matrix_world @ v.co).x for v in rear.data.vertices
    ) - min((bumper.matrix_world @ v.co).x for v in bumper.data.vertices)
    _headlamp_caps(bumper)
    _inserts()


def _shoulder(cover, rail, fender, skin):
    """Loft the A4 cover and its top return as a single continuous skin."""
    from fender_fit import BAND, CUT, LOWER, RETURN, ROLL, shoulder_height

    # Work in mm on one half. The sections follow the measured bumper at
    # the intake, widest band and lamp shelf. The first derivative at the
    # centreline is zero. The side view constrains the upright front between
    # the lower radius and the roll under the washer caps.
    y = np.unique(np.r_[np.arange(0, 711, 10), np.arange(315, 381, 2.5)])
    run = np.linspace(0, 1, 21)[1:]

    def section(keys, depths):
        return CubicSpline(keys, depths, bc_type=((1, 0), "natural"))(y)

    crown = section(
        [0, 100, 200, 300, 400, 500, 580, 620, 660, 690, 710],
        [2254.4, 2251.7, 2243.8, 2230.3, 2211.7, 2183.4, 2156, 2138, 2117, 2098, 2082],
    )
    seat = section(
        [0, 80, 165, 225, 275, 320, 355, 400, 460, 520, 580, 620, 660, 690, 710],
        [2190, 2187, 2178.7, 2169.5, 2160.6, 2150, 2141.5, 2131, 2116, 2099,
         2077, 2056, 2031, 2006, 1983],
    )
    # The painted bottom of the grille sweeps up at the last 40 mm.
    # Carry that relief only into the back of the shelf so it doesn't
    # interrupt the long horizontal highlight across the front of the car.
    top = PchipInterpolator(
        [0, 150, 240, 300, 323, 338, 345, 350, 356, 363, 375, 590, 710],
        [541, 541.4, 542, 543.4, 544.5, 546, 548.2, 552, 558.7, 563, 563.6, 563.7, 564],
    )(y)
    lip = top - 2
    rows = []

    def row(x, z, slope):
        # Hermite continuation around to the side cover. Constrain both
        # end tangents to avoid a crease under the indicator at grazing view.
        z = np.broadcast_to(z, x.shape)
        width = fender.ev(CUT, z[-1])
        end = 1 / fender.ev(CUT, z[-1], dx=1)
        bend = x[-1] + (CUT - x[-1]) * run**2 * (3 - 2 * run)
        bend += (width - y[-1]) * run * (1 - run) * ((1 - run) * slope - run * end)
        side = y[-1] + (width - y[-1]) * run
        rows.append(np.column_stack((np.r_[x, bend], np.r_[y, side], np.r_[z, np.full_like(run, z[-1])])))

    for h in LOWER:
        x = skin(0.001 * y, 0.001 * h) * 1000
        row(x, h, -rail.derivative()(0.710))

    # Round off the underside above the ducts. Blend from the measured
    # slope of the opening into the almost vertical, gently convex band.
    base = -x
    depth = CubicSpline(
        [403, 417, 440, 470, 487, 495],
        [base, base + 0.64 * (crown - base), crown - 0.48, crown - 0.32, crown - 1.15, crown - 2.35],
        bc_type=((1, np.full_like(y, 0.483)), (1, np.full_like(y, -0.24))),
    )
    for h in BAND:
        x = -depth(h)
        row(x, h, (x[-1] - x[-2]) / (y[-1] - y[-2]))

    # A compound curve over the top. Use distance round the shoulder
    # rather than height, so a horizontal tangent at the lip is possible.
    t = ROLL[:, None]
    inv = 1 - t
    broad = 539 + 23 * _fade(245, 462, y)
    rise = broad + (lip - broad) * _fade(0.47, 1, t)
    for x, z in zip(
        -(crown - 2.35) + 3 * inv**2 * t * 4 + (3 * inv * t**2 * 0.62 + t**3) * (crown - 2.35 - seat),
        shoulder_height(t, rise),
    ):
        row(x, z, (x[-1] - x[-2]) / (y[-1] - y[-2]))

    # Roll under the headlamps and continue to the radiator opening.
    # At the lateral junction use the same folded edge as fender_fit.
    edge = rows[-1]
    turn = _fade(550, 738, edge[:, 1])
    for inset, lift in RETURN:
        reach = inset + (44 if inset == 28 else 0) * _fade(368, 305, edge[:, 1])
        rows.append(edge + np.column_stack((
            (1 - turn) * reach, -turn * inset, np.full_like(turn, lift),
        )))

    # Share every centre vertex and reflect the diagonals when tessellating.
    grid = np.stack(rows)
    grid = np.concatenate((grid[:, :0:-1] * [1, -1, 1], grid), axis=1)
    m, n, _ = grid.shape
    mid = n // 2
    k = np.arange(m * n).reshape(m, n)
    i = k[:-1, mid:-1]
    keep = (i // n >= len(LOWER) - 1) | (i % n >= mid + len(y) - 1)
    i = i[keep]
    faces = np.stack([i, i + n, i + n + 1, i + n + 1, i + 1, i], -1).reshape(-1, 3)
    reflected = (faces // n) * n + n - 1 - faces % n
    ids, indices = np.unique(np.vstack((faces, reflected[:, ::-1])), return_inverse=True)
    points = grid.reshape(-1, 3)[ids] * 0.001
    data = bpy.data.meshes.new("A4 continuous nose")
    data.from_pydata(points.tolist(), [], indices.reshape(-1, 3).tolist())
    data.materials.append(cover.active_material)
    data.materials.append(bpy.data.materials["A4 front joint liner"])
    for poly in data.polygons:
        if poly.index % len(faces) >= len(faces) - 2 * mid and abs(poly.center.y) > 0.370:
            poly.material_index = 1
    data.shade_smooth()
    data.update()
    cover.data = data
    vertical, transverse = np.gradient(grid, axis=(0, 1))
    normal = np.cross(vertical, transverse).reshape(-1, 3)[ids]
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    data.normals_split_custom_set_from_vertices(normal.tolist())

    # The lower insert meets this skin point-for-point along three sides.
    border = np.vstack((
        grid[len(LOWER) - 1, mid - len(y) + 1 : mid + len(y)],
        grid[:len(LOWER) - 1, mid - len(y) + 1],
        grid[:len(LOWER) - 1, mid + len(y) - 1],
        grid[0, mid - len(y) + 2 : mid + len(y) - 1],
    ))
    return border * 0.001


def _opening(corners, radii):
    # Sample the straight edges and the four tangent blends. The outermost
    # lower corner sweeps up slowly, well before the bumper rounds the side.
    points = []
    c = np.array(corners) * 0.001
    for j, r in enumerate(radii):
        p = c[j]

        def at(k, dist, p=p):
            d = c[k % 4] - p
            return p + d * (dist * 0.001 / np.linalg.norm(d))

        a = at(j - 1, r)
        b = at(j + 1, r)
        for t in np.linspace(0.0, 1.0, 12, endpoint=False):
            points.append(a * (1.0 - t) ** 2 + 2.0 * p * t * (1.0 - t) + b * t * t)
        end = c[(j + 1) % 4] - at(j + 1, radii[(j + 1) % 4]) + p
        points.extend(
            np.linspace(
                b, end, int(np.linalg.norm(b - end) / 0.009) + 2, endpoint=False
            )
        )
    return np.array(points)


def _apron(cover):
    """Build actual recessed intakes, including the ungrilled cooler opening."""
    from fender_fit import cover_surface
    from scipy.spatial import ConvexHull, Delaunay

    # Depth profile from the fitted scan, shared by the three rolled lips.
    rail = CubicSpline(
        [0, 0.15, 0.30, 0.40, 0.50, 0.60, 0.66, 0.72, 0.80],
        [2.239, 2.232, 2.216, 2.1975, 2.168, 2.132, 2.101, 2.054, 1.932],
        bc_type=((1, 0), "natural"),
    )

    def skin(y, z):
        return -rail(abs(y)) + 0.0148 + 0.483 * (0.365 - z)

    def xyz(yz, depth=0):
        return np.column_stack((skin(*yz.T) + depth, yz))

    # Continue round the front corners at the tangent to the side cover.
    fender = cover_surface()

    def corner(y, z):
        a = 0.710
        b = fender.ev(z * 0 - 1942, z * 1000) * 0.001
        t = np.clip((abs(y) - a) / (b - a), 0.0, 1.0)
        m = 1.0 / np.maximum(0.19, fender.ev(z * 0 - 1942, z * 1000, dx=1))
        x0 = skin(a, z)
        return (
            x0
            + (-1.942 - x0) * t * t * (3.0 - 2.0 * t)
            + (b - a) * t * (1.0 - t) * ((1.0 - t) * -rail.derivative()(a) - t * m)
        )

    def face(y, z):
        return np.where(abs(y) > 0.710, corner(y, z), skin(y, z))

    border = _shoulder(cover, rail, fender, skin)
    center = _opening([(-322, 294), (322, 294), (343, 382), (-343, 382)], (9, 9, 9, 9))
    end = _opening([(339, 293), (680, 293), (698, 384), (356, 384)], (11, 64, 24, 9))
    mouths = [center, end, end[::-1] * [-1.0, 1.0]]
    # Fill up to the three convex perimeters. Keep all aperture vertices
    # in the triangulation so the lips meet the cover point for point.
    y, z = np.meshgrid(np.linspace(-0.705, 0.705, 180), np.linspace(0.250, 0.397, 22))
    grid = np.stack((y, z), -1).reshape(-1, 2)

    def inside(points, loop, margin=0.0):
        normals = ConvexHull(loop).equations
        return np.max(points @ normals[:, :2].T + normals[:, 2], axis=1) < margin

    for loop in mouths:
        grid = grid[~inside(grid, loop, 0.004)]
    q = np.vstack([border[:, 1:], grid, *mouths])

    def triangulate(profile):
        # On a straight run between rounded corners, Qhull can add faces
        # with zero area in the YZ projection. On the swept 3D part those
        # would form backward-facing slivers overlapping the duct wall.
        faces = Delaunay(profile).simplices
        a, b, c = profile[faces].transpose(1, 0, 2)
        area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (
            b[:, 1] - a[:, 1]
        )
        return faces[area > 1.0e-12]

    tris = triangulate(q)
    for loop in mouths:
        tris = tris[~inside(q[tris].mean(axis=1), loop, -1.0e-8)]
    p = xyz(q)
    p[: len(border)] = border
    painted = cover.active_material
    shadow = mat("A4 intake well", "#080a0d", 0.0, 0.93)
    parent = cover.parent
    skin_faces = tris[:, ::-1].tolist()
    layers = [p]
    start = len(grid) + len(border)
    for loop in mouths:
        n = len(loop)
        tangent = np.roll(loop, -1, axis=0) - loop
        tangent /= np.linalg.norm(tangent, axis=1)[:, None]
        inward = tangent + np.roll(tangent, 1, axis=0)
        inward = inward[:, ::-1] * [-1.0, 1.0]
        inward /= np.linalg.norm(inward, axis=1)[:, None]
        last = start + np.arange(n)
        for inset, depth in (
            (0.001, 0.00015),
            (0.002, 0.00065),
            (0.0028, 0.0015),
            (0.0032, 0.003),
            (0.0035, 0.007),
            (0.0037, 0.013),
        ):
            new = sum(map(len, layers)) + np.arange(n)
            layers.append(xyz(loop + inset * inward, depth))
            skin_faces.extend(
                np.stack(
                    [last, new, np.roll(new, -1), np.roll(last, -1)], axis=1
                ).tolist()
            )
            last = new
        # A dark, recessed duct wall sits behind the rolled painted edge.
        back = xyz(loop + 0.0037 * inward, 0.062)
        ids = np.arange(n)
        walls = np.stack(
            [ids, ids + n, np.roll(ids, -1) + n, np.roll(ids, -1)], axis=1
        ).tolist()
        walls.extend((triangulate(loop)[:, ::-1] + n).tolist())
        mesh(
            "A4 inlet duct",
            np.vstack([layers[-1], back]).tolist(),
            walls,
            shadow,
            parent,
            False,
        )
        start += n
    cover_panel = mesh(
        "A4 intake surround", np.vstack(layers).tolist(), skin_faces, painted, parent
    )
    if cover_panel.data.validate() or any(p.normal.x > 0 for p in cover_panel.data.polygons):
        raise ValueError("Invalid lower grille surface")

    # The side view shows a nearly level paint line and a raked underside.
    # Keep the full depth at the arch, taper toward the forward openings.
    floor = PchipInterpolator(
        [1.731, 1.942, 2.060, 2.115, 2.25],
        [0.153, 0.197, 0.210, 0.212, 0.212],
    )

    seam = 0.277

    def chin(x, y, z):
        base = floor(np.clip(-x, 1.731, 2.25))
        t = np.clip((0.242 - z) / 0.095, 0, 1)
        # Preserve room for the horizontal vent and its vertical webs
        # in the upper half, taking more height from the lower return.
        t *= 1 + 0.78 * (1 - t) * _fade(-1.942, -2.056, x)
        lip = seam + (base - seam) * t
        paint = z + (seam - 0.242) * np.clip((0.294 - z) / 0.052, 0, 1)
        z += _fade(-1.64, -1.71, x) * (np.where(z < 0.242, lip, paint) - z)

    # Replace the scan extrusion between the two fender splices. Its strips
    # fold through one another at the centreline and again under the cooler.
    # Use one transverse grid with matching stations on both sides instead.
    arch = bpy.context.scene.objects["Arch returns and lower trim"]
    bm = bmesh.new()
    bm.from_mesh(arch.data)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.x < -1.94], context="VERTS")
    bm.to_mesh(arch.data)
    bm.free()
    arch.data.update()

    lateral = np.r_[np.linspace(0, 0.60, 44, endpoint=False), np.linspace(0.60, 0.76, 33)]
    u = np.r_[-lateral[:0:-1], lateral]
    rim = face(u, np.full_like(u, 0.242))
    turn = _fade(0.58, 0.76, abs(u))
    opening = _fade(0.641, 0.606, abs(u))
    strips = []
    for station, slot, recess in (
        (0, 0, 0), (0.11, 0.045, 0), (0.15, 0.073, 0.002),
        (0.19, 0.104, 0.021), (0.25, 0.150, 0.024), (0.48, 0.334, 0.022),
        (0.54, 0.390, 0.002), (0.59, 0.430, 0), (0.93, 0.93, 0), (1, 1, 0),
    ):
        t = station + (slot - station) * opening
        x = rim + (1 - turn) * 0.042 * t**2 + recess * opening
        # Match the side's tucked-in moulding section at x = -1.942 m.
        y = u - np.sign(u) * turn * (0.057 * t**2 + 0.002 * _fade(0, 0.073, t))
        z = 0.242 - 0.095 * t
        chin(x, y, z)
        strips.append(np.column_stack((x, y, z)))
    i = np.arange(len(u) * len(strips)).reshape(len(strips), -1)
    # Opposing diagonals on the two ends of the slot preserve symmetry
    # through the conversion from quads to the triangles used by glTF.
    faces = np.stack((i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]), -1)
    left = faces[:, : len(u) // 2]
    left[:] = np.roll(left, 1, axis=-1)
    triangles = faces[:, :, [0, 1, 2, 2, 3, 0]].reshape(-1, 3)
    mesh(
        "A4 chin vent", np.vstack(strips).tolist(), triangles.tolist(),
        arch.active_material, arch.parent,
    )

    def web(x, y, z):
        # Set the leading edges inside the vent so even the inclined webs
        # clear the small rolled radius of the lower lip.
        depth = skin(y, 0.242)
        x += depth - x.mean() + 0.022
        chin(x, y, z)

    # Move the pressed cover, its returns and the dark vent webs with the
    # same mapping. Both sides of the fender splice must stay coincident.
    for obj in bpy.context.scene.objects:
        if obj.name.startswith("Air dam web"):
            _move(obj, web)
        elif obj == cover or obj.name.startswith("Front wing closure"):
            # Keep a continuous tangent field across the raised lip.
            normals = [loop.vector.copy() for loop in obj.data.corner_normals]
            _move(obj, chin)
            obj.data.normals_split_custom_set(normals)
        elif obj == cover_panel or obj.name.startswith(
            (
                "Front lip turnover",
                "Chin return",
                "Chin arch return",
                "A4 front shield",
            )
        ):
            _move(obj, chin)

    def tray(x, y, z):
        # Keep the undertray tucked behind the valance along the whole rake.
        x += 0.060 * _fade(-1.866, -2.036, x) * _fade(0.484, 0.625, abs(y))
        z += np.maximum(0, floor(np.clip(-x, 1.731, 2.25)) - 0.171)

    _move(bpy.context.scene.objects["Front undertray"], tray)

    # The rolled openings retain their own normals. Continue the face
    # tangent up to the first ring so light can travel across the joint.
    data = cover_panel.data
    normal = np.array([v.normal[:] for v in data.vertices])
    y = q[:, 0]
    normal[:len(q)] = np.column_stack(
        (-np.ones(len(y)), -np.sign(y) * rail.derivative()(abs(y)), np.full_like(y, -0.483))
    )
    normal /= np.maximum(1e-6, np.linalg.norm(normal, axis=1)[:, None])
    data.normals_split_custom_set_from_vertices(normal.tolist())


def _inserts():
    obs = bpy.context.scene.objects

    def reposition(x, y, z):
        # Recess the blades behind the new rim. Sweep the ends to meet the
        # tapered dividers. The diagonal stay remains inside the open side.
        h = abs(y)
        shift = 0.015 - (z - 0.324) * 0.10
        r = np.interp(
            h,
            [0, 0.300, 0.345, 0.377, 0.55, 0.636, 0.66],
            [0, 0.292, 0.339, 0.351, 0.55, 0.661, 0.676],
        )
        r += 0.22 * (z - 0.324) * _fade(0.295, 0.343, h) * _fade(0.463, 0.38, h)
        x += (
            0.013
            - 0.483 * shift
            + np.interp(h, [0, 0.36, 0.52, 0.63, 0.69], [0, 0.196, 0.353, 0.54, 0.72])
            * (r - h)
        )
        y[:] = np.sign(y) * r
        z += shift

    for ob in obs["A4Front"].children_recursive:
        if ob.type == "MESH" and ob.name.startswith(
            (
                "Bumper slat",
                "Grille brace",
                "Intake blade edge",
                "Intercooler",
                "Foil fin",
                "Folded bracket",
                "Intake bridge",
            )
        ):
            _move(ob, reposition)
    obs["Front plate"].location.z += 0.011
