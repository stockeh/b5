"""1998 front trim on the aligned B5 donor. All positions are metres."""

import bmesh
import numpy as np


def _tag(obj, hinged=False):
    obj["part"] = "Nose"
    if hinged:
        obj["hinged"] = True
    return obj


def _slats(mesh):
    """Identify horizontal grille blades by their connected transverse extent.
    Keep the factory curved ends, vertical webs and original emblem mount.
    """
    from parts import mat
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components

    xyz = np.array([v.co[:] for v in mesh.vertices])
    # FBX duplicates vertices on hard edges. Weld only in the query graph.
    p, ix = np.unique(np.rint(xyz * 10000).astype(int), axis=0, return_inverse=True)
    edges = ix.ravel()[np.array([e.vertices[:] for e in mesh.edges])]
    graph = csr_matrix((np.ones(len(edges)), edges.T), shape=(len(p), len(p)))
    count, labels = connected_components(graph, directed=False)
    blades = []
    webs = []
    for i in range(count):
        ids = np.flatnonzero(labels[ix.ravel()] == i)
        if np.ptp(xyz[ids, 1]) > 0.60 and np.ptp(xyz[ids, 2]) < 0.008:
            blades.append((xyz[ids, 2].mean(), ids))
        elif np.ptp(xyz[ids, 1]) < 0.007 and np.ptp(xyz[ids, 2]) > 0.03:
            webs.append(ids)
    if len(blades) != 7:
        raise ValueError("Expected seven S4 grille blades")
    mesh.materials.append(mat("A4 blade graphite", "#43454a", 0.13, 0.41))
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    # On the A4 the vertical ribs sit in shadow behind the leading edges
    # of the blades. Leave the perimeter, crest sockets and hinge untouched.
    for ids in webs:
        mid = xyz[ids, 1].mean()
        for j in ids:
            v = bm.verts[j]
            v.co.y = mid + (v.co.y - mid) * 0.74
            v.co.x += 0.010
    remove = []
    for i, (height, ids) in enumerate(sorted(blades)):
        if i % 2:
            remove.extend(bm.verts[j] for j in ids)
            continue
        # Four thicker bars in the early A4 grille.
        center = 0.642 + (i - 3) * 0.012
        for j in ids:
            v = bm.verts[j]
            v.co.z = center + (v.co.z - height) * 1.77
            v.co.x += (center - height) * 0.25 + 0.004
            for face in v.link_faces:
                face.material_index = len(mesh.materials) - 1
    # Front12 shows the A4 crest nested in the grille. Recess the S4
    # boss and its blades together, holding their seats at the chrome rim.
    for v in bm.verts:
        t = np.clip((0.302 - abs(v.co.y)) / 0.157, 0, 1)
        v.co.x += 0.007 * t * t * (3 - 2 * t)
    bmesh.ops.delete(bm, geom=remove, context="VERTS")
    bm.to_mesh(mesh)
    bm.free()


def _carrier(objects):
    from body import sheet
    from parts import mat

    # The old S4 frame includes a flat radiator card ahead of the A4
    # condenser. Recess the support behind its fins (Clip09).
    frame = objects["aud_s4_00_lod0_body_frame_"].data
    for v in frame.vertices:
        x, y, z = v.co
        if x < -2.05 and abs(y) < 0.4 and z > 0.45:
            v.co.x += 0.084
    frame.update()

    # The detailed condenser is only present for the engine inspection.
    # Return the dark grille carrier behind the blades to shade the core
    # when the bonnet is closed. This liner rises with the grille.
    rows = []
    for u in np.linspace(-1, 1, 19):
        section = []
        for height in (0.568, 0.63, 0.704):
            y = u * (0.319 + 0.20 * (height - 0.568))
            x = -2.132 + 0.32 * (height - 0.568) + 0.36 * y * y
            section.append((x, y, height))
        rows.append(section)
    grille = mat("B5 A4 grille", "#2c2f32", 0.22, 0.34)
    _tag(sheet("A4 grille liner", rows, grille, flip=True), True)

    # The centre of the bonnet overhangs the bumper by a few mm. The
    # compression strip seats against its underside and lifts with it.
    # Coordinates here precede front_fit's 8.5 mm nose correction.
    from scipy.interpolate import PchipInterpolator

    y = np.linspace(-360, 360, 121)
    u = abs(y)
    rail = [0, 85, 163, 227, 275, 308, 328, 338, 345, 350, 355, 360]
    fore = [2183, 2180, 2171, 2162, 2153, 2146, 2142, 2140, 2139, 2137, 2135, 2131]
    seat = [541, 541.1, 541.5, 541.9, 542.7, 543.7, 544.9, 546, 548.2, 552, 557.4, 563]
    x = -PchipInterpolator(rail, fore)(u)
    z = PchipInterpolator(rail, seat)(u)
    # At the two inner corners, fold the back of the rubber up behind
    # the hem so angled views cannot see the painted shelf through it.
    profile = [
        (5, 0, -0.85),
        (0.4, 0, -0.85),
        (-1, 0.4, -0.85),
        (-1.5, 1.7, 0),
        (-1, 3.4, 0),
        (0, 4.5, 0),
        (4, 5.6, 7.5),
    ]
    rows = []
    for a, b, c in zip(x, y, z):
        contact = np.clip((abs(b) - 337) / 8, 0, 1)
        row = []
        for d, h, fold in profile:
            h += fold * contact
            row.append(((a + d) * 0.001, b * 0.001, (c + h + 8.5) * 0.001))
        rows.append(row)
    rubber = mat("B5 A4 lamp separator", "#141516", 0.06, 0.36)
    _tag(sheet("A4 bonnet weatherstrip", rows, rubber, flip=True), True)


def _cove(data, chrome=False):
    # The bright frame of the A4 runs close to the bonnet return at the
    # sides. Carry the bezel, pressing and graphite surround together.
    p = np.array([v.co[:] for v in data.vertices])
    x, y, z = p.T
    u = abs(y)
    flank = np.clip((0.385 + 0.24 * (z - 0.69) - u) / 0.026, 0, 1)
    width = flank * np.clip((u - 0.205) / 0.100, 0, 1)
    height = np.clip((0.752 - z) / 0.041, 0, 1)
    shift = 0.005 * width * height * np.clip((-x - 2.035) / 0.062, 0, 1)
    # Hold the painted lower hem against the bumper.
    shift *= np.clip((z - 0.560) / 0.020, 0, 1)
    y += np.sign(y) * shift
    x += 0.25 * shift
    if chrome:
        # Deepen the rolled inside lip on the two transverse rails.
        lower = np.clip((z - 0.570) / 0.011, 0, 1) * np.clip((0.609 - z) / 0.021, 0, 1)
        upper = np.clip((0.713 - z) / 0.011, 0, 1) * np.clip((z - 0.66) / 0.026, 0, 1)
        z += (0.0029 * lower - 0.0023 * upper) * np.clip((0.318 - u) / 0.032, 0, 1)
    data.vertices.foreach_set("co", p.astype("f").ravel())
    data.update()


def _grille(objects):
    from fascia import lettering
    from parts import box, mat
    from rings_refine import grille_rings

    grille = mat("B5 A4 grille", "#2c2f32", 0.22, 0.34)
    for name, obj in objects.items():
        if "_hooda_" not in name:
            continue
        obj["hinged"] = True
        if "_emblem_" in name:
            # The S4 emblem is a separate mesh with a red backing.
            obj.data.clear_geometry()
        elif "_plastic2_" in name:
            _slats(obj.data)
            obj.data.materials[0] = grille
        elif "_chrome_" in name:
            # Read the factory ring seats before separating them from the bezel.
            for ring in grille_rings(obj.data):
                ring.location.x += 0.007
                _tag(ring, True)
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            rings = [
                v for v in bm.verts if abs(v.co.y) < 0.146 and 0.59 < v.co.z < 0.692
            ]
            bmesh.ops.delete(bm, geom=rings, context="VERTS")
            bm.to_mesh(obj.data)
            bm.free()
        if obj.data.vertices:
            _cove(obj.data, "_chrome_" in name)
    _carrier(objects)
    # The plaque sits on the passenger side, between the lower blades.
    enamel = mat("B5 plaque enamel", "#15161a", 0.16, 0.30)
    satin = mat("B5 plaque alloy", "#bdc1c4", 0.58, 0.36)
    badge = _tag(
        box(
            "B5 quattro insert",
            (-2.167, 0.237, 0.618),
            (0.008, 0.078, 0.013),
            satin,
            0.0015,
            rot=(0, -0.22, -0.21),
        ),
        True,
    )
    label = lettering(
        badge, "quattro", (-0.0042, 0, 0), 0.065, 0.008, enamel, -1, 0.00026
    )
    _tag(label, True)


def _lamps(objects):
    from mathutils.bvhtree import BVHTree
    from parts import mat, tube

    lens = mat("B5 A4 lens", "#cadddf", 0.055, 0.075, 0.245)
    smoked = mat("B5 A4 corner lens", "#242835", 0.08, 0.093, 0.49)
    flutes = mat("B5 A4 prisms", "#d9dfe2", 0.28, 0.23, 0.18)
    reflector = mat("B5 A4 corner reflector", "#343639", 0.52, 0.33)
    repeater = mat("B5 A4 repeater", "#19191d", 0.26, 0.16)
    filament = mat("B5 A4 amber filament", "#fa982e", 0.28, 0.28)
    rubber = mat("B5 A4 lamp separator", "#141516", 0.06, 0.36)
    edge = mat("B5 A4 lens rim", "#878d94", 0.62, 0.26)
    for name, obj in objects.items():
        m = obj.data
        if "_body_detail_glass_clear_" in name or "_body_reflector_" in name:
            # Retain the side marker and the actual inner low beam glass.
            m.materials.append(repeater)
            side = len(m.materials) - 1
            m.materials.append(flutes if "detail_glass" in name else reflector)
            for poly in m.polygons:
                x, y, z = poly.center
                if x > -1.44:
                    poly.material_index = side
                elif abs(y) > 0.64 or x < -1.983:
                    poly.material_index = side + 1
        if "_body_textured_reflector_" in name:
            # The captured S4 turn-signal texture is red. Keep its silver
            # socket and refinish only the small bulb centered at |Y|=.706.
            m.materials.append(filament)
            for poly in m.polygons:
                x, y, z = poly.center
                if (
                    -1.915 < x < -1.887
                    and abs(abs(y) - 0.706) < 0.010
                    and abs(z - 0.633) < 0.010
                ):
                    poly.material_index = len(m.materials) - 1
        if "_body_detail_glass_amber_" in name:
            m.materials[0] = repeater
        if not ("_glassLHL_" in name or "_glassRHL_" in name):
            continue
        sign = -1 if "_glassLHL_" in name else 1
        m.materials[0] = lens
        m.materials.append(smoked)
        # Cut the wraparound donor cover into an early A4 two-piece lens.
        # Its junction starts on the actual hood/fender shut line at |Y|=.645.
        slope = 0.259

        def split(z, slope=slope):
            return 0.645 + slope * (z - 0.692)

        bm = bmesh.new()
        bm.from_mesh(m)
        bmesh.ops.bisect_plane(
            bm,
            geom=list(bm.verts) + list(bm.edges) + list(bm.faces),
            plane_co=(0, sign * 0.645, 0.692),
            plane_no=(0, sign, -slope),
            dist=1e-6,
        )
        for f in bm.faces:
            c = f.calc_center_median()
            f.material_index = int(sign * c.y > split(c.z))
        bm.to_mesh(m)
        bm.free()
        m.update()
        tree = BVHTree.FromPolygons(
            [v.co[:] for v in m.vertices], [p.vertices[:] for p in m.polygons]
        )
        line = []
        for z in np.linspace(0.567, 0.690, 60):
            y = sign * split(z)
            hit = tree.ray_cast((-2.28, y, z), (1, 0, 0))[0]
            if hit is not None:
                line.append((hit.x - 0.0005, y, z))
        if len(line) > 3:
            _projector(sign, line, rubber, edge)
            _tag(tube("B5 lamp gasket", line, 0.0023, rubber, segments=10))
            _tag(
                tube(
                    "B5 prism edge",
                    [(x - 0.0008, y - sign * 0.0031, z) for x, y, z in line],
                    0.00095,
                    edge,
                )
            )


def fit(objects):
    """Apply after the shared 33 mm nose correction, before exporting."""
    _grille(objects)
    _lamps(objects)


def _projector(sign, line, rubber, edge):
    """Seat the early reflector and separate indicator inside the measured outer glass."""
    from body import sheet
    from parts import cyl, mat, sphere, tube

    silver = mat("A4 mirror silver", "#e7e5dd", 0.89, 0.163)
    satin = mat("A4 inner diffuser", "#dad8ce", 0.56, 0.268)
    pearl = mat("A4 bulb capsule", "#f6f5ee", 0.28, 0.124)
    brass = mat("A4 indicator filament", "#ffa030", 0.46, 0.18)
    dark = mat("A4 indicator recess", "#23252b", 0.32, 0.32)
    frame = mat("A4 headlight mount", "#37383b", 0.15, 0.415)

    # The two reflectors curve away from the car's centre at very different rates.
    # Interpolate the measured inner surface to bridge gaps in the FBX glass.
    def depth(y, z):
        return (
            np.interp(
                y,
                [
                    0.37,
                    0.40,
                    0.44,
                    0.46,
                    0.50,
                    0.54,
                    0.56,
                    0.58,
                    0.60,
                    0.62,
                    0.64,
                    0.66,
                    0.68,
                    0.70,
                    0.72,
                    0.74,
                    0.76,
                    0.78,
                ],
                [
                    -2.118,
                    -2.111,
                    -2.1006,
                    -2.0953,
                    -2.0839,
                    -2.0702,
                    -2.0623,
                    -2.0539,
                    -2.0449,
                    -2.0349,
                    -2.0239,
                    -2.0106,
                    -1.9947,
                    -1.9739,
                    -1.945,
                    -1.9084,
                    -1.8641,
                    -1.8267,
                ],
            )
            + 0.326 * (z - 0.63)
            + 0.67 * (z - 0.63) ** 2
        )

    # The black septum extends back to the housing. This masks the S4
    # projector through the clear indicator when viewed at a grazing angle.
    rows = [[(x + d, y, z) for d in (0.001, 0.040, 0.119)] for x, y, z in line]
    divider = _tag(sheet("A4 bulb partition", rows, rubber))
    divider.modifiers.new("Moulded partition", "SOLIDIFY").thickness = 0.002
    rows = []
    for z in np.linspace(0.574, 0.685, 23):
        start = 0.644 + 0.259 * (z - 0.692)
        end = np.interp(
            z, [0.57, 0.61, 0.64, 0.665, 0.685], [0.767, 0.764, 0.754, 0.739, 0.707]
        )
        rows.append(
            [(depth(y, z) + 0.044, sign * y, z) for y in np.linspace(start, end, 30)]
        )
    _tag(sheet("A4 dark turn signal cup", rows, dark, flip=sign < 0))

    # Reflector seats and stepped annular bezels. A shallow fluted parabolic
    # bowl replaces the exposed S4 high beam bulb and projector retaining bolts.
    def bowl(name, yc, zc, ry, rz, profile, metal, ridges=0):
        rows = []
        a = np.linspace(0, 2 * np.pi, 97)
        for r, d in profile:
            y = yc + ry * r * np.cos(a)
            z = zc + rz * r * np.sin(a)
            x = depth(y, z) + d + ridges * r * np.cos(a * 24)
            rows.append(list(zip(x, y * sign, z)))
        _tag(sheet(name, rows, metal, flip=sign > 0))

    bowl(
        "A4 main beam reflector",
        0.461,
        0.629,
        0.068,
        0.048,
        [
            (0.001, 0.047),
            (0.2, 0.046),
            (0.44, 0.040),
            (0.71, 0.028),
            (0.91, 0.016),
            (0.98, 0.011),
            (1, 0.014),
        ],
        silver,
        0.00093,
    )
    bowl(
        "A4 low beam bezel",
        0.568,
        0.636,
        0.048,
        0.046,
        [
            (0.001, 0.025),
            (0.62, 0.026),
            (0.75, 0.023),
            (0.79, 0.015),
            (0.81, 0.009),
            (0.85, 0.007),
            (0.89, 0.008),
            (0.95, 0.014),
            (1, 0.013),
        ],
        silver,
    )
    bowl(
        "A4 dipped beam optic",
        0.568,
        0.636,
        0.036,
        0.035,
        [
            (0.001, 0.006),
            (0.23, 0.0064),
            (0.52, 0.008),
            (0.78, 0.011),
            (0.93, 0.015),
            (1, 0.019),
        ],
        satin,
    )
    bowl(
        "A4 faceted signal reflector",
        0.706,
        0.626,
        0.020,
        0.025,
        [
            (0.001, 0.036),
            (0.32, 0.034),
            (0.58, 0.028),
            (0.82, 0.019),
            (0.97, 0.012),
            (1, 0.016),
        ],
        silver,
        0.00165,
    )
    for y, z, d, r, finish in [
        (0.461, 0.629, 0.026, 0.010, satin),
        (0.706, 0.626, 0.017, 0.009, pearl),
        (0.717, 0.618, 0.012, 0.0045, brass),
    ]:
        _tag(
            sphere(
                "A4 lamp capsule",
                (depth(y, z) + d, sign * y, z),
                (r * 0.9, r * 0.85, r),
                finish,
                segments=24,
            )
        )

    # Seat the folded glass lip directly on the housing and terminate it
    # with the rubber seal that runs beneath the hood.
    rows = []
    # Carry the rolled edge round the inner heel to the grille seal.
    corner = [
        (0.411 - 0.020 * np.cos(t), 0.679 + 0.013 * np.sin(t))
        for t in np.linspace(0, np.pi / 2, 11)[:-1]
    ]
    for y, z in corner + [(y, 0.692) for y in np.linspace(0.411, 0.642, 48)]:
        x = depth(y, z)
        rows.append(
            [
                (x + d, sign * y, z + h)
                for d, h in [
                    (-0.001, -0.002),
                    (0.001, 0.001),
                    (0.01, 0.002),
                    (0.016, 0.002),
                    (0.021, 0.001),
                    (0.032, 0.002),
                    (0.035, 0.001),
                ]
            ]
        )
    _tag(sheet("A4 glass return", rows, edge, flip=sign > 0))
    _tag(
        tube("A4 housing seal", [row[-1] for row in rows], 0.0041, rubber, segments=12)
    )
    _tag(
        tube(
            "A4 upper glass bead", [row[1] for row in rows], 0.00095, edge, segments=10
        )
    )
    rows = []
    for y in np.linspace(0.412, 0.638, 46):
        x = depth(y, 0.692)
        rows.append(
            [
                (x + d, sign * y, 0.693 + 0.046 * d + h)
                for d, h in [
                    (0.036, -0.004),
                    (0.039, 0.001),
                    (0.044, 0.002),
                    (0.109, 0.003),
                    (0.127, 0.002),
                    (0.13, -0.005),
                ]
            ]
        )
    _tag(sheet("A4 upper housing", rows, frame, flip=sign > 0))
    for y in (0.445, 0.59):
        x = depth(y, 0.692) + 0.081
        _tag(
            tube(
                "A4 mounting rib",
                [(x + d, sign * y, 0.700 + 0.048 * d) for d in (-0.037, 0.01, 0.04)],
                0.003,
                rubber,
            )
        )
        _tag(
            cyl(
                "A4 mounting washer",
                (x, sign * y, 0.702),
                0.010,
                0.004,
                edge,
                segments=24,
                bevel=0.001,
            )
        )
        _tag(
            cyl(
                "A4 housing fastener",
                (x, sign * y, 0.705),
                0.006,
                0.004,
                frame,
                segments=6,
                bevel=0.0005,
            )
        )


def intake():
    """Adjust only the transplanted A4 front accessories, in world space."""
    import bpy
    from parts import mat

    shadow = mat("A4 folded cooler stay", "#202328", 0.49, 0.34)
    fastener = mat("A4 stay fittings", "#767a7d", 0.69, 0.31)
    for o in bpy.context.scene.objects:
        if o.name.startswith("Fender return"):
            # The old scan's long inner wing runs right through the clear
            # indicator. End it behind the socket on both sides.
            matrix = o.matrix_world.copy()
            inv = matrix.inverted()
            for v in o.data.vertices:
                p = matrix @ v.co
                if p.x < -1.79:
                    p.x = -1.79 + 0.20 * (p.x + 1.79)
                    v.co = inv @ p
            o.data.update()
            continue
        if o.get("part") != "Front":
            continue
        if not o.name.startswith(
            ("Intercooler", "Folded bracket", "Foil fin", "Intake bridge")
        ):
            continue
        verts = o.data.vertices
        world = o.matrix_world.copy()
        inv = world.inverted()
        center = np.mean([(world @ v.co).y for v in verts])
        core = o.name == "Intercooler" or o.name.startswith("Foil fin")
        bridge = o.name.startswith("Intake bridge")
        # Offset the outside leg of the bracket and keep its fastenings
        # separate from the bright diagonal stay visible from the front.
        outside = center < -0.572 and not bridge
        inside = center > -0.40
        if inside or outside:
            o.data.materials[0] = shadow
        if bridge or o.name.startswith("Intercooler hex"):
            o.data.materials[0] = fastener
        for v in verts:
            p = world @ v.co
            if core:
                drop = 0.004 + 0.058 * (abs(p.y) - 0.40)
                p.z -= drop
                p.x += 0.483 * drop
                dy = 0.030 * max(0, (-p.y - 0.40) / 0.15)
            elif outside:
                dy = 0.016 - 0.33 * (p.z - 0.32)
            elif inside:
                dy = 0.002
            elif bridge:
                dy = 0.023
            else:
                dy = 0.022 + 0.144 * (p.z - 0.32)
            p.y += dy
            p.x -= 0.404 * dy
            v.co = inv @ p
        o.data.update()
    bpy.context.view_layer.update()
