"""Detail the shared cabin and the A4's longitudinal 1.8T from the underhood views."""

import itertools
from math import cos, sin, tau

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from parts import box, cyl, mat, mesh, tube


def cockpit(objects):
    # Feed the front belts into the B-pillar guides, keeping the floor anchors fixed.
    for seat, inward in (("L", 1), ("R", -1)):
        cloth = objects[f"aud_s4_00_cockpit_seat{seat}_cloth_"].data
        for v in cloth.vertices:
            if v.co.z > 1.1:
                v.co += Vector((0.070, inward * 0.008, 0.008))
            elif v.co.z > 0.9:
                v.co.x += 0.042
        cloth.update()

    # The S4's seat patches are not present on the ivory A4 upholstery.
    for name in list(objects):
        if name.startswith("aud_s4_00_cockpit_seat") and "_badge_" in name:
            bpy.data.objects.remove(objects.pop(name), do_unlink=True)

    # The digital readouts were sampling the radio legend on the donor atlas.
    display = objects["aud_s4_00_cockpit_interior_digital_gauge_"]
    lcd = mat("B5 FIS LCD", "#7d0614", 0.01, 0.32, emission=0.55)
    red = mat("B5 FIS digits", "#ff2034", 0, 0.39, emission=1.5)
    black = mat("B5 display filter", "#130f15", 0.02, 0.34)
    display.data.materials[0] = lcd
    display.data.materials.append(black)
    for p in display.data.polygons:
        if abs(p.center.y + 0.352) > 0.034:
            p.material_index = 1
    # Gauge face is tilted towards the driver's eye. Mask only the speedometer
    # donor logo, using the neutral black field from this same atlas.
    dial = objects["aud_s4_00_cockpit_interior_gauge_emissive_"]
    cover = mesh(
        "A4 speedometer face",
        [
            (-0.7473, -0.2778, 0.8207),
            (-0.7469, -0.254, 0.8209),
            (-0.7399, -0.2534, 0.8101),
            (-0.74, -0.2772, 0.8099),
        ],
        [(3, 2, 1, 0)],
        dial.active_material,
        smooth=False,
    )
    cover.location.x = 0.00087
    for loop in cover.data.uv_layers.new().data:
        loop.uv = (0.817, 0.673)

    # Render the visible trip zero rather than inventing an odometer reading.
    def segment(y, z, w, h):
        x = -0.729 + (0.7934 - z) * 0.646 + 0.00085
        box("Trip LCD segment", (x, y, z), (0.00024, w, h), red, rot=(0, -0.573, 0))

    for y in [-0.260, -0.255]:
        for s in [-1, 1]:
            segment(y + s * 0.00135, 0.8018, 0.00046, 0.0041)
            segment(y, 0.8018 + s * 0.00185, 0.00246, 0.00046)
    segment(-0.2575, 0.79995, 0.00056, 0.00056)

    # The original donor uses opaque rectangular horn decals. Trace the
    # raised icons directly on the sloping airbag pad instead.
    from interior import label

    badge = objects.pop("aud_s4_00_cockpit_steering_wheel_badge_")
    bpy.data.objects.remove(badge, do_unlink=True)
    leather = mat("Embossed horn", "#343538", 0.04, 0.45)
    label("AIRBAG", (-0.4718, -0.3506, 0.698), 0.0075, leather, None, -0.24)
    for side in (-1, 1):
        y0 = -0.3515 + 0.110 * side

        def horn(y, z, y0=y0, side=side):
            return (-0.4966 - 0.29 * z - 0.046 * y, y0 + y * side, 0.797 + z)

        outline = [
            (-0.005, -0.001),
            (0.001, -0.001),
            (0.005, -0.003),
            (0.005, 0.003),
            (0.001, 0.001),
            (-0.005, 0.001),
        ]
        tube("Horn icon", [horn(*a) for a in outline], 0.00043, leather, cyclic=True)
    # Ignition self-test as seen at 4.837 seconds. Keep lamps separate from
    # the unlit dial faces so the viewer can dim them independently.
    warning = mat("B5 FIS warning", "#ec0b14", 0, 0.39, emission=0.84)
    amber = mat("B5 FIS amber", "#fb7217", 0, 0.39, emission=0.84)
    for i, (y, z) in enumerate(
        [
            (-0.292, 0.831),
            (-0.280, 0.847),
            (-0.266, 0.852),
            (-0.252, 0.848),
            (-0.239, 0.832),
            (-0.462, 0.829),
        ]
    ):
        x = -0.75323 + (0.83039 - z) * 0.645 + 0.001
        if i == 5:
            x += 0.004
        lamp = amber if i in (1, 5) else warning
        cyl("Ignition telltale", (x, y, z), 0.00483, 0.00049, lamp, (1, 0, 0.645), 24)
        tube(
            "Telltale pictogram",
            [
                (
                    x + 0.00055 - 0.00146 * sin(j * tau / 20),
                    y + 0.0027 * cos(j * tau / 20),
                    z + 0.00226 * sin(j * tau / 20),
                )
                for j in range(20)
            ],
            0.00033,
            red,
            cyclic=True,
            segments=5,
        )
    # Horizontal breaks of the backlit driver information display.
    for z in (0.804, 0.823):
        box(
            "LCD divider",
            (-0.7232 + (0.785 - z) * 0.646, -0.351 - (z - 0.785) * 0.048, z),
            (0.00022, 0.046, 0.00079),
            black,
            rot=(0, -0.573, 0),
        )

    # Sample the actual wheel horn pad, keeping every dimple flush on the
    # curved annulus. A single mesh carries all stipples and bevel normals.
    wheel = objects["aud_s4_00_cockpit_steering_wheel_bump_plastic2_"].data
    tree = BVHTree.FromPolygons(
        [v.co for v in wheel.vertices], [p.vertices[:] for p in wheel.polygons]
    )
    verts = []
    faces = []
    for row in range(5):
        r = 0.0465 + row * 0.003
        n = round(tau * r / 0.00345)
        for i in range(n):
            a = tau * (i + 0.5 * (row % 2)) / n
            pt, normal, _, _ = tree.ray_cast(
                Vector((-0.41, -0.3515 + r * cos(a), 0.774 + r * 0.947 * sin(a))),
                Vector((-1, 0, 0)),
            )
            if pt is None:
                continue
            if normal.x < 0:
                normal = -normal
            u = normal.orthogonal().normalized()
            v = normal.cross(u)
            k = len(verts)
            verts.append(pt + normal * 0.00065)
            for j in range(7):
                b = tau * j / 7
                verts.append(
                    pt + 0.00088 * (u * cos(b) + v * sin(b)) - normal * 0.00005
                )
                faces.append((k, k + j + 1, k + (j + 1) % 7 + 1))
    if verts:
        mesh(
            "Embossed airbag bezel",
            verts,
            faces,
            mat("B5 horn embossing", "#35373a", 0, 0.39),
        )


def curve(keys):
    keys = list(map(Vector, keys))
    points = []
    for i, (a, b) in enumerate(itertools.pairwise(keys)):
        m = (b - keys[max(i - 1, 0)]) * 0.5
        n = (keys[min(i + 2, len(keys) - 1)] - a) * 0.5
        for j in range(8):
            t = j / 8
            points.append(
                a
                + (b - a) * (3 - 2 * t) * t * t
                + m * t * (1 - t) ** 2
                - n * t * t * (1 - t)
            )
    return points + [keys[-1]]


def fit(objects):
    cockpit(objects)
    power = bpy.context.scene.objects["Powertrain"]
    materials = bpy.data.materials
    alloy = materials["Cast aluminium"]
    steel = materials["Galvanized steel"]
    rubber = materials["Coolant hose"]
    satin = materials["Satin lettering"]
    poly = materials["Moulded polymer"]
    dark = mat("Fuel rail coating", "#242526", 0.17, 0.5)
    # The older sampling helper counted both endpoints (five rings, five
    # tubes). Preserve the head pitch. Remove only the surplus end pair.
    replace = {
        "Cast intake runner.004",
        "Exhaust runner.004",
        "Breather",
        "Jubilee clip",
        "Jubilee clip.001",
        "Jubilee clip.002",
        "Jubilee clip.003",
        "Coolant return",
        "Pressure line",
        "Cast manifold",
        "Intake plenum",
        "Boost coupling",
        "Boost hose",
        "Accelerator cable",
        "Cable quadrant",
        "Spindle nut",
        "Coolant feed",
        "Jubilee clip.008",
        "Jubilee clip.009",
    }
    obsolete = []
    for ob in power.children_recursive:
        if ob.name in replace or ob.name.startswith(
            ("Raised four rings", "Throttle ", "Manifold bolt", "Sensor bolt")
        ):
            obsolete.append(ob)
        # Shift the reservoir group together to clear the relocated throttle
        # elbow and make room for the ABS lines below the expansion tank.
        elif ob.name.startswith(
            (
                "ABS valve",
                "ABS pump",
                "Union nut",
                "Brake line",
                "Hydraulic line saddle",
                "Hydraulic retaining screw",
            )
        ):
            ob.location.y -= 0.071
        elif ob.name.startswith(
            (
                "Coolant level",
                "Coolant neck",
                "Coolant cap",
                "Tank seam",
                "Tank ridge",
                "Expansion tank",
                "Reservoir tab",
                "Reservoir rivet",
            )
        ) or (
            ob.name.startswith(("Cap grip", "Cap fin"))
            and abs(ob.location.x + 1.383) < 0.049
        ):
            ob.location.x += 0.062
        elif ob.name.startswith("G12"):
            ob.location.x -= 0.062
        elif ob.name == "Washer bottle":
            ob.scale.y *= 0.55
            ob.location.y -= 0.029
        elif ob.name == "Battery lid":
            ob.data.materials[0] = mat("Battery green", "#227740", 0.01, 0.51)
    bpy.data.batch_remove(obsolete)
    # Longitudinal ribbed insert and raised four-ring casting, frames 625–940.
    for i in range(4):
        y = 0.046 + (i - 1.5) * 0.042
        tube(
            "Cam cover insignia",
            [
                (
                    -1.489 + 0.031 * cos(a * tau / 52),
                    y + 0.031 * sin(a * tau / 52),
                    0.7824,
                )
                for a in range(52)
            ],
            0.00315,
            satin,
            power,
            True,
            12,
        )
    box(
        "5V lettering inset",
        (-1.706, 0.047, 0.7793),
        (0.036, 0.159, 0.00087),
        dark,
        0.00032,
        power,
    )
    for i in range(66):
        x = -1.679 + i * 0.006
        box(
            "Coil shield fluting",
            (x, 0.104, 0.7794),
            (0.003, 0.052, 0.00124),
            poly,
            0.00051,
            power,
        )

    tube(
        "Coolant feed",
        curve(
            [
                (-1.519, -0.344, 0.771),
                (-1.554, -0.35, 0.766),
                (-1.566, -0.37, 0.729),
                (-1.542, -0.39, 0.640),
                (-1.438, -0.38, 0.502),
            ]
        ),
        0.011,
        rubber,
        power,
        segments=16,
    )
    # Cast cable quadrant on the face of the side-mounted throttle.
    cyl(
        "Cable quadrant",
        (-1.65, -0.313, 0.685),
        0.031,
        0.014,
        dark,
        "X",
        40,
        0.0015,
        power,
    )
    cyl(
        "Throttle spindle",
        (-1.658, -0.313, 0.685),
        0.009,
        0.013,
        steel,
        "X",
        6,
        0.0006,
        power,
    )
    tube(
        "Throttle cable",
        curve(
            [
                (-1.652, -0.313, 0.715),
                (-1.669, -0.374, 0.724),
                (-1.58, -0.413, 0.711),
                (-1.296, -0.415, 0.692),
            ]
        ),
        0.0038,
        rubber,
        power,
    )
    # The cast manifold has a neck projecting sideways to the throttle,
    # leaving the alternator visible beside the leading intake runner.
    plan = [
        (-1.744, -0.155),
        (-1.744, -0.225),
        (-1.68, -0.225),
        (-1.661, -0.231),
        (-1.649, -0.249),
        (-1.649, -0.282),
        (-1.515, -0.282),
        (-1.515, -0.258),
        (-1.501, -0.24),
        (-1.377, -0.226),
        (-1.354, -0.213),
        (-1.354, -0.155),
    ]
    count = len(plan)
    mesh(
        "Cast A4 intake",
        [(x, y, z) for z in [0.646, 0.743] for x, y in plan],
        [tuple(reversed(range(count))), tuple(range(count, 2 * count))]
        + [
            (i, (i + 1) % count, count + (i + 1) % count, count + i)
            for i in range(count)
        ],
        alloy,
        power,
        bevel=0.012,
    )
    for x in [-1.67, -1.58, -1.486, -1.394]:
        cyl(
            "Intake flange nut",
            (x, -0.154, 0.736),
            0.007,
            0.012,
            steel,
            "Z",
            6,
            0.0006,
            power,
        )
    cyl(
        "Throttle butterfly",
        (-1.582, -0.312, 0.687),
        0.051,
        0.078,
        alloy,
        "Y",
        48,
        0.004,
        power,
    )
    for y in [-0.284, -0.345]:
        cyl(
            "Throttle casting lip",
            (-1.582, y, 0.687),
            0.056,
            0.009,
            steel,
            "Y",
            48,
            0.002,
            power,
        )
    for x in [-1.627, -1.537]:
        cyl(
            "Throttle pivot",
            (x, -0.315, 0.692),
            0.019,
            0.056,
            alloy,
            "X",
            24,
            0.002,
            power,
        )
        cyl(
            "Throttle screw",
            (x, -0.315, 0.713),
            0.006,
            0.009,
            steel,
            "Z",
            6,
            0.001,
            power,
        )
    box(
        "Throttle plug",
        (-1.544, -0.326, 0.725),
        (0.035, 0.028, 0.021),
        dark,
        0.004,
        power,
    )
    tube(
        "Charge elbow",
        curve(
            [
                (-1.582, -0.343, 0.687),
                (-1.593, -0.366, 0.674),
                (-1.611, -0.355, 0.622),
                (-1.725, -0.300, 0.479),
                (-1.86, -0.35, 0.327),
            ]
        ),
        0.044,
        rubber,
        power,
        segments=24,
    )
    cyl(
        "Charge pipe clamp",
        (-1.587, -0.358, 0.682),
        0.0455,
        0.012,
        steel,
        "Y",
        48,
        0.001,
        power,
    )
    tube(
        "Throttle loom",
        curve(
            [
                (-1.546, -0.324, 0.725),
                (-1.551, -0.35, 0.73),
                (-1.54, -0.374, 0.698),
                (-1.518, -0.37, 0.532),
            ]
        ),
        0.005,
        rubber,
        power,
    )
    tube(
        "Breather elbow",
        curve(
            [
                (-1.391, -0.08, 0.708),
                (-1.392, -0.128, 0.752),
                (-1.413, -0.19, 0.774),
                (-1.479, -0.203, 0.775),
                (-1.48, -0.246, 0.77),
                (-1.448, -0.264, 0.775),
                (-1.413, -0.266, 0.751),
                (-1.403, -0.278, 0.714),
            ]
        ),
        0.011,
        rubber,
        power,
        segments=16,
    )

    path = curve(
        [
            (-1.704, -0.091, 0.708),
            (-1.803, -0.099, 0.734),
            (-1.836, -0.138, 0.743),
            (-1.844, -0.235, 0.727),
            (-1.869, -0.317, 0.714),
            (-1.913, -0.336, 0.689),
            (-1.994, -0.322, 0.664),
        ]
    )
    tube("Upper radiator hose", path, 0.020, rubber, power, segments=20)
    for i in [11, 43]:
        cyl(
            "Upper hose clamp",
            path[i],
            0.0214,
            0.013,
            steel,
            path[i + 1] - path[i - 1],
            36,
            0.0008,
            power,
        )
    cyl(
        "Alternator casing",
        (-1.768, -0.179, 0.622),
        0.064,
        0.118,
        alloy,
        "X",
        48,
        0.006,
        power,
    )
    cyl(
        "Alternator stator",
        (-1.77, -0.179, 0.622),
        0.065,
        0.059,
        dark,
        "X",
        48,
        0.002,
        power,
    )
    for i in range(22):
        a = tau * i / 22
        box(
            "Alternator cooling rib",
            (-1.77, -0.179 + 0.065 * cos(a), 0.622 + 0.065 * sin(a)),
            (0.074, 0.008, 0.009),
            alloy,
            0.0016,
            power,
            rot=(a, 0, 0),
        )
    cyl(
        "Alternator pulley",
        (-1.852, -0.179, 0.622),
        0.033,
        0.052,
        steel,
        "X",
        40,
        0.003,
        power,
    )
    for i in range(5):
        cyl(
            "Pulley groove",
            (-1.84 - i * 0.005, -0.179, 0.622),
            0.0335,
            0.0025,
            dark,
            "X",
            40,
            parent=power,
        )

    # Belt on the same plane as the accessory pulley. Two narrow rubber
    # faces wrap around both tangent points of the alternator drive.
    for j in range(4):
        path = []
        for y, z, r, start in [
            (-0.179, 0.622, 0.034, 0.101),
            (-0.096, 0.508, 0.062, 0.601),
        ]:
            path.extend(
                [
                    (
                        -1.855 + 0.0044 * j,
                        y + r * cos((start + k / 56) * tau),
                        z + r * sin((start + k / 56) * tau),
                    )
                    for k in range(29)
                ]
            )
        tube("Alternator drive belt", path, 0.0025, rubber, power, True, 8)
    # Driver-side reservoir immediately inboard of the blue washer flap.
    box(
        "Hydraulic reservoir",
        (-1.800, -0.361, 0.618),
        (0.144, 0.088, 0.165),
        poly,
        0.015,
        power,
    )
    box(
        "Reservoir top",
        (-1.800, -0.361, 0.698),
        (0.146, 0.09, 0.018),
        dark,
        0.007,
        power,
    )
    box(
        "Reservoir neck",
        (-1.799, -0.38, 0.71),
        (0.066, 0.062, 0.026),
        materials["Expansion vessel"],
        0.006,
        power,
    )
    cyl(
        "Hydraulic cap",
        (-1.799, -0.38, 0.728),
        0.027,
        0.021,
        mat("Hydraulic green", "#225c40", 0.01, 0.43),
        bevel=0.003,
        parent=power,
    )
    cyl(
        "Hydraulic cap plug",
        (-1.799, -0.38, 0.741),
        0.021,
        0.006,
        poly,
        bevel=0.002,
        parent=power,
    )
    box(
        "Washer tab",
        (-1.787, -0.46, 0.783),
        (0.059, 0.052, 0.009),
        materials["Washer blue"],
        0.004,
        power,
    )
    # The lock-carrier seal follows the folded panel over each lamp. Its
    # painted support is hidden below the dark, moulded service cover.
    for side in (-1, 1):
        verts, faces, rim = [], [], []
        for i in range(29):
            a = i * tau / 112
            x = -1.79 - 0.146 * cos(a)
            y = 0.34 + 0.216 * sin(a)
            z = 0.767 + 0.003 * sin(a) - 0.014 * sin(2 * a)
            rim.append((x, side * y, z - 0.009))
            for offset, dz in (
                (-0.004, -0.066),
                (-0.004, -0.01),
                (0.008, -0.006),
                (0.018, -0.014),
                (0.079, -0.021),
                (0.085, -0.051),
                (0.085, -0.104),
            ):
                verts.append(
                    (x - offset * cos(a), side * (y + offset * sin(a)), z + dz)
                )
            if i:
                for j in range(6):
                    k = 7 * i + j
                    face = (k - 7, k - 6, k + 1, k)
                    faces.append(face if side == 1 else face[::-1])
        mesh("Headlamp service return", verts, faces, poly, power)
        tube("Headlamp seal seat", rim, 0.0086, dark, power)
        for k in (9, 21):
            a = k * tau / 112
            x, y, z = rim[k]
            pt = (x - 0.046 * cos(a), y + side * 0.046 * sin(a), z - 0.008)
            cyl(
                "Headlight fixing flange", pt, 0.014, 0.007, dark, "Z", 32, 0.001, power
            )
            cyl(
                "Headlight adjuster",
                (pt[0], pt[1], pt[2] + 0.0035),
                0.008,
                0.006,
                steel,
                "Z",
                6,
                0.0008,
                power,
            )
    # Two side bosses, the throttle quadrant and worm-drive band are
    # visible between the intake and the header tank in frame 625.
    for x in (-1.62, -1.544):
        cyl(
            "Throttle stud shoulder",
            (x, -0.304, 0.727),
            0.009,
            0.021,
            alloy,
            "Z",
            20,
            0.0015,
            power,
        )
        cyl(
            "Throttle shoulder bolt",
            (x, -0.304, 0.740),
            0.0058,
            0.006,
            steel,
            "Z",
            6,
            0.0005,
            power,
        )
    for x in (-1.622, -1.542):
        box(
            "Throttle body web",
            (x, -0.314, 0.694),
            (0.008, 0.06, 0.046),
            alloy,
            0.002,
            power,
        )
    box(
        "Band screw casing",
        (-1.591, -0.362, 0.727),
        (0.042, 0.013, 0.011),
        steel,
        0.0025,
        power,
    )
    cyl(
        "Band screw",
        (-1.571, -0.362, 0.727),
        0.0057,
        0.011,
        steel,
        "X",
        6,
        0.0005,
        power,
    )
    for y in (-0.351, -0.364):
        tube(
            "Clamp hem",
            [
                (
                    -1.587 + 0.0457 * cos(a * tau / 40),
                    y,
                    0.682 + 0.0457 * sin(a * tau / 40),
                )
                for a in range(40)
            ],
            0.00135,
            steel,
            power,
            True,
            8,
        )
    bpy.context.view_layer.update()
