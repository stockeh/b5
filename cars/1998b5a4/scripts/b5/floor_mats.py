"""B5 front rubber mats. Cut lines in mm, measured from the car centreline."""

from mathutils import Matrix
from mathutils.bvhtree import BVHTree
from parts import cyl, mat, mesh, tube

# Front to rear, tunnel edge to sill edge. Leave the driver's footrest
# uncovered and stop just ahead of the seat tracks on both sides.
DRIVER = [
    (-891, 239, 501), (-888, 228, 513), (-880, 220, 521), (-870, 217, 523),
    (-860, 213, 526), (-850, 210, 529), (-840, 207, 535), (-830, 203, 548),
    (-820, 200, 575), (-810, 198, 595), (-800, 196, 607), (-785, 194, 615),
    (-745, 187, 623), (-650, 178, 626), (-540, 174, 626),
    (-478, 174, 626), (-467, 177, 623), (-459, 185, 615), (-456, 196, 604),
]
PASSENGER = [
    (-918, 260, 570), (-915, 248, 583), (-909, 240, 592), (-900, 236, 598),
    (-885, 231, 606), (-870, 227, 611), (-850, 222, 616), (-830, 219, 620),
    (-810, 216, 623), (-795, 214, 625), (-760, 210, 628), (-650, 202, 630),
    (-540, 198, 630), (-478, 198, 630), (-467, 201, 627), (-459, 209, 619),
    (-456, 220, 608),
]


def fit(carpet):
    floor = BVHTree.FromPolygons(
        [v.co for v in carpet.vertices], [f.vertices[:] for f in carpet.polygons]
    )
    base = mat("A4 all-weather rubber", "#191a1c", rough=0.65)
    tread = mat("A4 raised ribs", "#262729", rough=0.54)
    emblem = mat("A4 mat lettering", "#a5a59f", rough=0.48)
    for side, cut in [(-1, DRIVER), (1, PASSENGER)]:
        def point(x, y, lift, surface=floor):
            p, _, _, _ = surface.ray_cast((x / 1000, side * y / 1000, 0.6), (0, 0, -1))
            if p is None or not 0.18 < p.z < 0.36:
                raise ValueError(f"Mat outside footwell at {x}, {side * y}")
            return (p.x, p.y, p.z + lift / 1000)

        def button(x, y, lift, radius, depth, finish, segments):
            # Bake the offset so gltfpack batches the grips and snaps by material.
            obj = cyl("Mat grip", point(x, y, lift), radius / 1000, depth / 1000,
                      finish, segments=segments)
            obj.data.transform(obj.matrix_basis)
            obj.matrix_basis = Matrix.Identity(4)

        # Sample the carpet through the toe-board bend. Drop the outer wall
        # into the pile so there is no air gap when viewed from the sill.
        verts, faces = [], []
        for i, (x, inner, outer) in enumerate(cut):
            for j in range(9):
                k = len(verts)
                verts.append(point(x, inner + (outer - inner) * j / 8, 5))
                if i and j:
                    faces.append((k - 10, k - 1, k, k - 9))
        tray = BVHTree.FromPolygons(verts, faces)
        last = len(verts) - 1
        rim = [*range(0, last - 8, 9), *range(last - 8, last),
               *range(last, 8, -9), *range(8, 0, -1)]
        for i, k in enumerate(rim):
            x, y, z = verts[k]
            verts.append((x, y, z - (0.014 if x < -0.76 else 0.006)))
            faces.append((rim[i - 1], last + 1 + (i - 1) % len(rim), last + 1 + i, k))
        mesh("Fitted rubber mat", verts, [face[::side] for face in faces], base, smooth=False)
        outline = [(x, a) for x, a, b in cut] + [(x, b) for x, a, b in reversed(cut)]
        tube("Water lip", [point(x, y, 7) for x, y in outline], 0.004, tread, cyclic=True)

        def rib(path, loop=False):
            # Follow the moulded surface across creases in the underlying floor.
            tube("Moulded rib", [point(x, y, 1, tray) for x, y in path],
                 0.0028, tread, cyclic=loop, segments=8)

        # Longitudinal grooves climb the firewall. The outer ones are cut
        # short where the driver's dead pedal projects into the footwell.
        for y in range(220, 610, 15):
            path = [(x, y) for x, a, b in cut[2:] if x < -758 and a + 12 < y < b - 12]
            if path:
                end = -742 if side < 0 else -742 + 0.28 * abs(y - 410)
                path.append((end, y))
                rib(path)

        # Nested chevrons with a flat, studded heel area on the driver's side.
        for x in range(-757 if side < 0 else -727, -510, 15):
            start = 110 if side < 0 and x < -569 else 6
            # Leave clearance around the two snaps and the model inscription.
            end = 198 if x <= -577 else min(126, (-502 - x) / 0.28)
            for direction in [-1, 1]:
                rib([(x + 0.28 * u, 410 + direction * u) for u in (start, end)])
        if side == -1:
            rib([(-729, 310), (-729, 510), (-577, 510), (-577, 310)], loop=True)
            for x in range(-715, -585, 18):
                for y in range(322, 502, 18):
                    button(x, y, 6, 3.6, 3, tread, 8)

        for y in (254, 566):
            button(-499, y, 7, 16, 6, tread, 24)
            button(-499, y, 10, 11, 2.5, base, 24)
            for offset in [-42, -28, 28, 42]:
                rib([(-501, y + offset), (-471, y + offset)])
        # A4 insert along the rear edge. Read left to right from either seat.
        for stroke in [
            [(-37, 0), (-22, 21), (-20, 21), (-5, 0)], [(-31, 7), (-11, 7)],
            [(27, 0), (27, 18)], [(27, 17), (1, 6)], [(1, 6), (33, 6)],
        ]:
            tube("A4 insert", [point(-471 - h, 467 + side * u, 7) for u, h in stroke],
                 0.002, emblem, segments=8)
