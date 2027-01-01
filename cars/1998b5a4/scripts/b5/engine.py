"""Longitudinal four-cylinder and surrounding hardware, based on the open-bonnet photo."""

from math import atan2, cos, pi, sin, tau

from body import deck, edge, sheet, shoulder_section, steps
from interior import label, loft
from mathutils import Matrix, Vector
from parts import black, box, chrome, cyl, group, mat, paint, sphere, tube

alloy = mat("Cast aluminium", "#a8a39c", 0.68, 0.55)
steel = mat("Galvanized steel", "#908e89", 0.82, 0.33)
iron = mat("Exhaust iron", "#655447", 0.65, 0.49)
poly = mat("Moulded polymer", "#353433", 0.0, 0.56)
rubber = mat("Coolant hose", "#17191b", 0, 0.61)
blue = mat("Washer blue", "#286cd0", 0.08, 0.37)
yellow = mat("Reservoir yellow", "#f5c332", 0.1, 0.51)
orange = mat("Dipstick", "#dd721e", 0.15, 0.29)
ivory = mat("Expansion vessel", "#d9ccb4", 0, 0.42)
coolant = mat("G12", "#914e4c", 0, 0.38)
graphite = mat("Graphite moulding", "#494846", 0.02, 0.61)
satin = mat("Satin lettering", "#deddd5", 0.45, 0.33)
amber = mat("Brake fluid", "#916834", 0.12, 0.32)
warning = mat("Warning red", "#b22d25", 0.1, 0.54)


def hose(name, curve, radius, material=rubber):
    # Sample a cubic Bezier hose, with swaged collars at each end.
    a, b, c, d = map(Vector, curve)
    path = [
        a * (1 - t) ** 3 + b * 3 * t * (1 - t) ** 2 + c * 3 * t * t * (1 - t) + d * t**3
        for t in steps(0, 1, 30)
    ]
    tube(name, path, radius, material, segments=16)
    if radius > 0.012 and material is rubber:
        for i in (2, 28):
            cyl(
                "Jubilee clip",
                path[i],
                radius + 0.0016,
                0.012,
                steel,
                path[i + 1] - path[i - 1],
                32,
                0.0008,
            )


def carrier():
    box("Lock carrier", (-2.007, 0, 0.535), (0.065, 0.91, 0.397), black, 0.015)
    box("Condenser", (-2.065, 0, 0.535), (0.06, 0.698, 0.362), rubber, 0.006)
    for z in steps(0.368, 0.70, 48):
        box("Cooling fin", (-2.097, 0, z), (0.005, 0.688, 0.003), poly)
    for y in steps(-0.324, 0.324, 5):
        box("Core rib", (-2.1, y, 0.535), (0.005, 0.004, 0.352), black)
    for side in (-1, 1):
        box(
            "Condenser end tank", (-2.069, side * 0.344, 0.597), (0.064, 0.022, 0.233), black, 0.006
        )
        tube(
            "Core pipe",
            [
                (-2.098, 0.344 * side, 0.703),
                (-2.097, 0.364 * side, 0.695),
                (-2.097, 0.368 * side, 0.671),
                (-2.09, 0.367 * side, 0.644),
                (-2.061, 0.37 * side, 0.594),
            ],
            0.008,
            steel,
            segments=10,
        )
        sheet(
            "Side of lamp",
            [
                [
                    (-2.108, side * (0.344 + 0.035 * t), 0.548 + 0.177 * t),
                    (-2.032, side * (0.365 + 0.034 * t), 0.548 + 0.2 * t),
                ]
                for t in steps(0, 1, 6)
            ],
            poly,
            flip=side > 0,
        )
        box(
            "Carrier mounting tab",
            (-2.045, 0.378 * side, 0.719),
            (0.073, 0.055, 0.036),
            poly,
            0.008,
        )
        box("Carrier louvre", (-2.069, 0.239 * side, 0.721), (0.056, 0.19, 0.019), poly, 0.005)
        cyl("Lamp mount screw", (-2.045, 0.374 * side, 0.741), 0.009, 0.008, steel, segments=8)
        for z in (0.583, 0.627, 0.661):
            box("Core bracket", (-2.094, 0.354 * side, z), (0.022, 0.031, 0.015), black, 0.004)
            cyl("Core fastening", (-2.107, 0.351 * side, z), 0.006, 0.006, steel, "X", 6)
    box("Upper rail", (-1.995, 0, 0.742), (0.066, 0.928, 0.026), poly, 0.011)
    box("Catch recess", (-2.006, 0, 0.756), (0.077, 0.091, 0.006), rubber, 0.002)
    box("Latch well", (-2.005, 0, 0.76), (0.058, 0.056, 0.007), black, 0.002)
    for side in (-1, 1):
        box("Lock guide", (-2.006, 0.044 * side, 0.76), (0.075, 0.016, 0.022), poly, 0.006)
        cyl("Lock pivot", (-2.01, 0.032 * side, 0.766), 0.009, 0.012, steel, segments=6)
        box("Carrier brace", (-2.049, side * 0.163, 0.724), (0.026, 0.14, 0.038), poly, 0.007)
        box("Cooling slot", (-2.064, side * 0.163, 0.724), (0.006, 0.116, 0.018), black, 0.002)
        cyl(
            "Bonnet stop",
            (-2.016, side * 0.283, 0.749),
            0.017,
            0.018,
            black,
            segments=16,
            bevel=0.003,
        )
        for i in range(3):
            cyl(
                "Stop thread",
                (-2.016, side * 0.283, 0.759 + i * 0.004),
                0.013 - 0.002 * i,
                0.003,
                rubber,
                segments=16,
            )
    tube(
        "Release lever",
        [
            (-2.056, -0.012, 0.734),
            (-2.06, 0, 0.765),
            (-2.038, 0.008, 0.772),
            (-2.012, 0.007, 0.766),
            (-2.016, -0.013, 0.758),
        ],
        0.006,
        steel,
    )
    box("Release tab", (-2.063, -0.011, 0.735), (0.017, 0.038, 0.019), black, 0.004)
    for i in range(3):
        box("Release grip", (-2.072, -0.011, 0.729 + i * 0.006), (0.002, 0.034, 0.002), poly)
    box("AC label", (-1.993, -0.21, 0.756), (0.053, 0.115, 0.001), ivory)
    tube(
        "Warning rim",
        [(-1.995 + 0.013 * cos(t), -0.182 + 0.013 * sin(t), 0.757) for t in steps(0, tau, 24)],
        0.002,
        warning,
        cyclic=True,
    )
    tube("Warning stripe", [(-2.004, -0.191, 0.757), (-1.986, -0.173, 0.757)], 0.002, warning)
    for y in (-0.41, -0.31, -0.09, 0.09, 0.31, 0.41):
        cyl("Lock carrier bolt", (-1.985, y, 0.757), 0.011, 0.006, steel, segments=6)
    box("Plenum bulkhead", (-0.889, 0, 0.576), (0.12, 1.45, 0.573), black, 0.018)
    box("Windshield cowl", (-0.88, 0, 0.845), (0.247, 1.392, 0.039), poly, 0.012)
    for y in steps(-0.56, 0.56, 66):
        box("Plenum vent", (-0.93, y, 0.865), (0.085, 0.007, 0.002), black)
    box("Belly pan", (-1.45, 0, 0.182), (1.15, 1.03, 0.052), black, 0.021)
    for s in (-1, 1):
        rows = []
        for x in steps(-1.805, -0.84, 66):
            px, y, z = deck(True, x, s * edge(True, x))
            rows.append(
                [
                    (px, y, z - 0.04),
                    (px, y - 0.02 * s, z - 0.046),
                    (px, y - 0.022 * s, z - 0.076),
                    (px, y - 0.046 * s, z - 0.084),
                    (px, s * min(0.516, abs(y) - 0.046), 0.66),
                    (px, s * min(0.516, abs(y) - 0.046), 0.21),
                ]
            )
        sheet("Inner apron", rows, paint, flip=s > 0)
        tube("Apron seal", [row[1] for row in rows], 0.008, black)
        cyl("Suspension turret", (-1.33, s * 0.527, 0.724), 0.124, 0.078, paint, bevel=0.023)
        cyl("Top mount", (-1.33, s * 0.527, 0.766), 0.078, 0.022, poly, bevel=0.008)
        cyl("Mount dust cap", (-1.33, s * 0.527, 0.78), 0.053, 0.022, black, bevel=0.01)
        for i in range(3):
            a = i * 2 * pi / 3
            cyl(
                "Mount stud",
                (-1.33 + 0.092 * cos(a), s * 0.527 + 0.092 * sin(a), 0.765),
                0.012,
                0.011,
                steel,
                segments=6,
                bevel=0.001,
            )
        # The wheelhouse closes off the space behind the reservoirs. Its return
        # is spot welded to the inner wing, with reliefs for the strut tower.
        apron = [
            (-1.991, 0.373, 0.65),
            (-1.953, 0.389, 0.669),
            (-1.905, 0.419, 0.681),
            (-1.805, 0.432, 0.729),
            (-1.732, 0.445, 0.736),
            (-1.57, 0.449, 0.743),
            (-1.484, 0.432, 0.744),
            (-1.352, 0.401, 0.737),
            (-1.224, 0.411, 0.725),
            (-0.98, 0.431, 0.666),
        ]
        sheet(
            "Wheelhouse pressing",
            [
                [
                    (x, s * v, h)
                    for v, h in [
                        (d, 0.36),
                        (d, z - 0.065),
                        (d + 0.003, z - 0.042),
                        (d + 0.014, z - 0.023),
                        (d + 0.036, z - 0.01),
                        (d + 0.051, z - 0.007),
                        (0.547, z),
                        (0.565, z + 0.011),
                        (0.570, z + 0.028),
                        (0.578, z + 0.032),
                        (0.613, z + 0.032),
                    ]
                ]
                for x, d, z in apron
            ],
            paint,
            flip=s < 0,
        )
        tube(
            "Pressed return", [(x, s * (d + 0.048), z - 0.009) for x, d, z in apron], 0.0055, paint
        )
        tube(
            "Harness",
            [
                (-1.99, s * 0.34, 0.67),
                (-1.83, s * 0.372, 0.69),
                (-1.48, s * 0.408, 0.67),
                (-1.27, s * 0.38, 0.695),
                (-1.11, s * 0.52, 0.78),
                (-0.91, s * 0.55, 0.811),
            ],
            0.014,
            black,
        )


def cam_shield():
    # The valve cover tapers at both ends, with a recessed oil cap in the upper moulding.
    loft(
        "Valve cover",
        [
            (-1.493, 0.046, 0.680, 0.265, 0.137),
            (-1.493, 0.046, 0.685, 0.286, 0.148),
            (-1.493, 0.046, 0.735, 0.286, 0.148),
            (-1.493, 0.046, 0.747, 0.282, 0.146),
            (-1.493, 0.046, 0.752, 0.273, 0.141),
            (-1.493, 0.046, 0.756, 0.258, 0.116),
            (-1.493, 0.046, 0.759, 0.244, 0.108),
        ],
        graphite,
        None,
        0.21,
    )
    for y in (-0.076, 0.168):
        for x in (-1.689, -1.292):
            cyl("Cover recess", (x, y, 0.753), 0.012, 0.004, poly, segments=24)
            cyl("Quarter turn fixing", (x, y, 0.755), 0.0085, 0.003, graphite, segments=20)
            box("Screw slot", (x, y, 0.757), (0.013, 0.0018, 0.001), black)
    box("Timing belt lip", (-1.774, 0.047, 0.758), (0.051, 0.26, 0.019), poly, 0.009)
    ox, oy = -1.614, 0.018
    x0, x1, y0, y1 = -1.751, -1.255, -0.052, 0.145
    angles = sorted(
        [i * tau / 64 for i in range(64)]
        + [atan2(y - oy, x - ox) % tau for x in (x0, x1) for y in (y0, y1)]
    )
    rows = []
    for a in [*angles, tau]:
        ca, sa = cos(a), sin(a)
        r = min(
            (x1 - ox if ca > 0 else x0 - ox) / ca,
            (y1 - oy if sa > 0 else y0 - oy) / sa if sa else 1,
        )
        rows.append(
            [
                (ox + ca * d, oy + sa * d, z)
                for d, z in [
                    (0.048, 0.758),
                    (0.048, 0.769),
                    (0.05, 0.775),
                    (0.055, 0.779),
                    (r - 0.012, 0.779),
                    (r - 0.007, 0.778),
                    (r - 0.003, 0.775),
                    (r, 0.762),
                    (r, 0.756),
                ]
            ]
        )
    sheet("Recessed coil shield", rows, graphite, flip=True)
    for y in steps(-0.004, 0.096, 4):
        tube(
            "Raised four rings",
            [(-1.489 + 0.024 * cos(a), y + 0.024 * sin(a), 0.782) for a in steps(0, tau, 40)],
            0.00255,
            satin,
            cyclic=True,
        )
    # The original raised lettering faces the radiator.
    group("Engine lettering").rotation_euler.z = pi
    label("5V TURBO", (1.706, -0.047, 0.780), 0.031, satin, "Engine lettering", -pi / 2)
    cyl("Oil cap well", (ox, oy, 0.760), 0.047, 0.003, black, segments=40)
    cyl("Oil filler cap", (ox, oy, 0.768), 0.038, 0.014, rubber, bevel=0.003)
    box("Oil filler grip", (ox, oy, 0.779), (0.016, 0.066, 0.014), black, 0.005)
    tube(
        "Oil can",
        [
            (ox + dx, oy + dy, 0.776)
            for dx, dy in [
                (0.012, -0.009),
                (0.012, 0.006),
                (0.019, 0.014),
                (0.019, 0.004),
                (0.021, -0.009),
                (0.012, -0.009),
            ]
        ],
        0.001,
        yellow,
        segments=6,
    )
    label("OIL", (-ox + 0.019, -oy, 0.776), 0.009, satin, "Engine lettering", -pi / 2)


def powertrain():
    box("Cylinder block", (-1.48, 0.04, 0.434), (0.55, 0.315, 0.383), iron, 0.036)
    box("Sump", (-1.525, 0.04, 0.238), (0.467, 0.32, 0.095), black, 0.022)
    cyl("Bell housing", (-1.09, 0.04, 0.378), 0.177, 0.318, alloy, "X", bevel=0.025)
    box("20 valve head", (-1.484, 0.046, 0.626), (0.558, 0.322, 0.137), alloy, 0.019)
    box("Cam cover", (-1.492, 0.05, 0.697), (0.581, 0.317, 0.061), black, 0.026)
    box("Timing cover", (-1.793, 0.054, 0.572), (0.064, 0.315, 0.381), black, 0.029)
    cam_shield()
    for x in steps(-1.672, -1.302, 4):
        hose(
            "Cast intake runner",
            [(x, -0.087, 0.618), (x, -0.175, 0.622), (x, -0.172, 0.718), (x, -0.273, 0.697)],
            0.035,
            alloy,
        )
        hose(
            "Exhaust runner",
            [(x, 0.196, 0.592), (x, 0.283, 0.595), (x, 0.278, 0.511), (-1.37, 0.301, 0.456)],
            0.027,
            iron,
        )
    box("Intake plenum", (-1.522, -0.265, 0.654), (0.42, 0.112, 0.14), alloy, 0.045)
    loft(
        "Cast manifold",
        [
            (-1.544, -0.224, 0.683, 0.188, 0.087),
            (-1.544, -0.224, 0.692, 0.201, 0.093),
            (-1.544, -0.224, 0.724, 0.198, 0.09),
            (-1.544, -0.224, 0.731, 0.192, 0.082),
            (-1.544, -0.224, 0.740, 0.181, 0.079),
        ],
        alloy,
        None,
        0.26,
    )
    for x in steps(-1.715, -1.39, 5):
        cyl("Manifold bolt", (x, -0.149, 0.739), 0.006, 0.004, steel, segments=6)
    cyl("Throttle linkage", (-1.758, -0.318, 0.655), 0.031, 0.044, alloy, "Y", bevel=0.005)
    box("Throttle position sensor", (-1.759, -0.334, 0.694), (0.059, 0.035, 0.039), black, 0.005)
    for x in (-1.778, -1.74):
        cyl("Sensor bolt", (x, -0.334, 0.714), 0.005, 0.005, steel, segments=6)
    hose(
        "Breather",
        [
            (-1.704, -0.091, 0.708),
            (-1.835, -0.115, 0.754),
            (-1.851, -0.236, 0.714),
            (-1.855, -0.255, 0.604),
        ],
        0.016,
    )
    hose(
        "Pressure line",
        [
            (-1.333, -0.096, 0.706),
            (-1.454, -0.113, 0.789),
            (-1.606, -0.272, 0.774),
            (-1.432, -0.205, 0.728),
        ],
        0.009,
    )
    hose(
        "Throttle harness",
        [
            (-1.772, -0.34, 0.697),
            (-1.937, -0.393, 0.716),
            (-1.83, -0.3, 0.509),
            (-1.67, -0.312, 0.512),
        ],
        0.008,
    )

    cyl("Throttle body", (-1.758, -0.26, 0.655), 0.062, 0.118, alloy, "X", bevel=0.009)
    cyl("Boost coupling", (-1.806, -0.26, 0.655), 0.059, 0.021, steel, "X", bevel=0.004)
    hose(
        "Boost hose",
        [
            (-1.81, -0.26, 0.655),
            (-1.98, -0.26, 0.642),
            (-1.895, -0.351, 0.332),
            (-1.857, -0.39, 0.31),
        ],
        0.046,
    )
    tube(
        "Dipstick tube",
        [(-1.668, -0.12, 0.412), (-1.58, -0.148, 0.689), (-1.55, -0.125, 0.747)],
        0.007,
        iron,
    )
    tube(
        "Oil check ring",
        [
            (-1.55 + 0.019 * cos(a), -0.125 + 0.01 * sin(a), 0.764 + 0.019 * sin(a))
            for a in steps(0, 2 * pi, 32)
        ],
        0.005,
        orange,
        cyclic=True,
    )
    cyl("Turbine", (-1.374, 0.309, 0.442), 0.098, 0.103, iron, "X", bevel=0.026)
    cyl("Compressor", (-1.476, 0.309, 0.442), 0.093, 0.09, alloy, "X", bevel=0.027)
    hose(
        "Charge pipe",
        [
            (-1.514, 0.309, 0.442),
            (-1.9, 0.32, 0.441),
            (-1.954, 0.234, 0.31),
            (-1.86, -0.349, 0.326),
        ],
        0.038,
        steel,
    )
    for y, z, r in ((0.042, 0.39, 0.102), (0.171, 0.562, 0.059), (-0.096, 0.508, 0.061)):
        cyl("Accessory pulley", (-1.859, y, z), r, 0.055, black, "X", bevel=0.002)
        cyl("Pulley hub", (-1.889, y, z), r * 0.62, 0.015, steel, "X", bevel=0.004)
    hose(
        "Radiator hose",
        [
            (-1.98, 0.174, 0.694),
            (-1.78, 0.134, 0.692),
            (-1.847, 0.251, 0.542),
            (-1.695, 0.192, 0.559),
        ],
        0.026,
    )


def accessories():
    box("Air box", (-1.602, 0.339, 0.574), (0.43, 0.209, 0.244), black, 0.027)
    box("Filter housing lid", (-1.602, 0.339, 0.7), (0.433, 0.218, 0.061), poly, 0.025)
    box("Airbox seam", (-1.602, 0.339, 0.68), (0.441, 0.223, 0.009), black, 0.004)
    for x in (-1.742, -1.45):
        box("Airbox latch", (x, 0.226, 0.686), (0.024, 0.008, 0.038), steel, 0.003)
    # Flattened snorkel widens into the airbox ahead of the passenger turret.
    loft(
        "Intake snorkel",
        [
            (y, z, x, w, h)
            for x, y, z, w, h in [
                (-1.968, 0.301, 0.714, 0.059, 0.026),
                (-1.931, 0.309, 0.716, 0.064, 0.028),
                (-1.852, 0.320, 0.728, 0.071, 0.030),
                (-1.805, 0.342, 0.738, 0.090, 0.030),
                (-1.769, 0.347, 0.736, 0.093, 0.031),
                (-1.704, 0.346, 0.728, 0.093, 0.029),
                (-1.559, 0.342, 0.722, 0.087, 0.018),
                (-1.503, 0.342, 0.714, 0.081, 0.011),
            ]
        ],
        graphite,
        None,
        0.32,
        lambda y, z, x: (x, y, z),
    )
    tube(
        "Snorkel overlap",
        [
            (-1.815, 0.255, 0.723),
            (-1.815, 0.258, 0.751),
            (-1.815, 0.264, 0.761),
            (-1.815, 0.281, 0.765),
            (-1.815, 0.396, 0.765),
            (-1.815, 0.415, 0.760),
            (-1.815, 0.424, 0.751),
            (-1.815, 0.428, 0.721),
        ],
        0.003,
        poly,
    )
    hose(
        "Intake duct",
        [
            (-1.992, 0.295, 0.697),
            (-1.8, 0.32, 0.690),
            (-1.804, 0.287, 0.704),
            (-1.667, 0.286, 0.706),
        ],
        0.043,
        black,
    )
    hose(
        "MAF tube",
        [
            (-1.412, 0.338, 0.674),
            (-1.134, 0.336, 0.676),
            (-1.171, 0.304, 0.468),
            (-1.35, 0.302, 0.443),
        ],
        0.05,
    )
    box("Battery", (-1.108, 0.133, 0.7), (0.205, 0.335, 0.231), black, 0.012)
    box("Battery lid", (-1.108, 0.133, 0.816), (0.213, 0.342, 0.028), poly, 0.008)
    for y in (0.013, 0.25):
        cyl("Terminal", (-1.164, y, 0.839), 0.015, 0.026, steel, bevel=0.003)
        hose(
            "Battery cable",
            [(-1.164, y, 0.847), (-1.31, y, 0.842), (-1.2, y - 0.08, 0.65), (-1.3, y - 0.08, 0.37)],
            0.011,
        )
    for y in (0.047, 0.228):
        box("Battery tie", (-1.109, y, 0.832), (0.216, 0.016, 0.012), black, 0.003)
        box("Tie return", (-1.214, y, 0.777), (0.011, 0.016, 0.114), black, 0.002)
    box("Battery label", (-1.049, 0.133, 0.831), (0.055, 0.144, 0.001), satin)
    for text, x, size in [
        ("DANGER    POISON", -1.033, 0.012),
        ("SULFURIC  ACID", -1.048, 0.009),
        ("KEEP  OUT  OF  REACH  OF  CHILDREN", -1.061, 0.0055),
    ]:
        label(text, (-x, -0.133, 0.832), size, poly, "Engine lettering", -pi / 2)
    for y, letter in [(0.013, "+"), (0.250, "-")]:
        label(letter, (1.119, -y, 0.8307), 0.021, alloy, "Engine lettering", -pi / 2)
        cyl("Pole collar", (-1.164, y, 0.843), 0.018, 0.011, steel, segments=20)
        box("Terminal clamp", (-1.165, y - 0.014, 0.845), (0.021, 0.036, 0.010), steel, 0.002)
        cyl("Clamp nut", (-1.165, y - 0.025, 0.853), 0.006, 0.008, steel, segments=6)
    box("Battery handle", (-1.139, 0.128, 0.843), (0.034, 0.182, 0.013), black, 0.005)
    for y in (0.05, 0.206):
        box("Battery pivot", (-1.115, y, 0.841), (0.077, 0.016, 0.019), black, 0.003)
    for y in steps(0.049, 0.212, 6):
        cyl("Cell", (-1.094, y, 0.832), 0.013, 0.005, black)
    box("ECU housing", (-1.109, -0.486, 0.73), (0.212, 0.219, 0.194), black, 0.017)
    box("ECU cover", (-1.109, -0.486, 0.827), (0.216, 0.225, 0.041), poly, 0.016)
    box("ECU flange", (-1.109, -0.486, 0.807), (0.224, 0.233, 0.012), black, 0.005)
    for y in (-0.55, -0.411):
        box("ECU clasp", (-1.218, y, 0.804), (0.014, 0.032, 0.046), black, 0.005)
        box("Latch clip", (-1.226, y, 0.815), (0.005, 0.036, 0.008), steel, 0.002)
    for y in (-0.496, -0.457, -0.418):
        hose(
            "ECU loom",
            [(-1.209, y, 0.749), (-1.248, y, 0.738), (-1.327, y, 0.709), (-1.37, y, 0.536)],
            0.009,
        )
    box("Pollen filter tray", (-1.102, 0.476, 0.72), (0.199, 0.242, 0.16), black, 0.011)
    box("Pollen filter", (-1.102, 0.476, 0.804), (0.187, 0.229, 0.044), poly, 0.021)
    box("Pollen filter retainer", (-1.102, 0.486, 0.829), (0.184, 0.023, 0.011), black, 0.004)
    loft(
        "Coolant level",
        [
            (-1.46, -0.345, z, dx + 0.01, dy)
            for z, dx, dy in [
                (0.652, 0.073, 0.039),
                (0.669, 0.087, 0.054),
                (0.75, 0.116, 0.077),
                (0.78, 0.117, 0.079),
            ]
        ],
        coolant,
        None,
        0.4,
    )
    loft(
        "Tank seam",
        [
            (-1.461, -0.345, z, 0.132 + d, 0.083 + d)
            for z, d in [(0.77, -0.002), (0.772, 0), (0.780, 0), (0.782, -0.002)]
        ],
        ivory,
        None,
        0.45,
    )
    loft(
        "Expansion tank cover",
        [
            (-1.461, -0.345, 0.781, 0.126, 0.077),
            (-1.461, -0.345, 0.803, 0.124, 0.075),
            (-1.461, -0.345, 0.816, 0.119, 0.071),
            (-1.45, -0.345, 0.823, 0.098, 0.065),
            (-1.441, -0.345, 0.828, 0.086, 0.052),
            (-1.393, -0.345, 0.832, 0.05, 0.045),
        ],
        ivory,
        None,
        0.5,
    )
    for x in (-1.506, -1.431):
        tube(
            "Expansion tank rib",
            [
                (x, y, z)
                for y, z in [
                    (-0.422, 0.776),
                    (-0.419, 0.802),
                    (-0.413, 0.815),
                    (-0.4, 0.826),
                    (-0.36, 0.829),
                    (-0.323, 0.829),
                    (-0.295, 0.825),
                    (-0.28, 0.814),
                    (-0.27, 0.791),
                    (-0.269, 0.774),
                ]
            ],
            0.003,
            ivory,
        )
    for x, y in [(-1.593, -0.345), (-1.41, -0.426)]:
        cyl("Reservoir tab", (x, y, 0.778), 0.015, 0.011, ivory, segments=16)
        cyl("Reservoir rivet", (x, y, 0.784), 0.006, 0.004, steel, segments=8)
    hose(
        "Coolant feed",
        [
            (-1.583, -0.344, 0.773),
            (-1.619, -0.376, 0.692),
            (-1.712, -0.376, 0.533),
            (-1.728, -0.305, 0.404),
        ],
        0.014,
    )
    for x, y, z in [(-1.383, -0.345, 0.851), (-1.759, -0.46, 0.787)]:
        for offset in [-0.0045, 0.0045]:
            box(
                "Cap fin", (x + offset, y, z), (0.006, 0.062, 0.012), blue, 0.0027, rot=(0, 0, 0.28)
            )
    label("DOT 4", (1.141, 0.244, 0.856), 0.012, poly, "Engine lettering", -pi / 2)
    label("G12", (1.464, 0.346, 0.8286), 0.013, graphite, "Engine lettering", -pi / 2)
    hose(
        "Coolant return",
        [
            (-1.55, -0.371, 0.787),
            (-1.76, -0.428, 0.751),
            (-1.875, -0.22, 0.747),
            (-1.988, -0.289, 0.689),
        ],
        0.012,
    )
    cyl("Brake booster", (-1.031, -0.246, 0.605), 0.125, 0.121, black, "X", bevel=0.022)
    cyl("Master cylinder", (-1.146, -0.246, 0.66), 0.039, 0.153, steel, "X", bevel=0.008)
    loft(
        "Brake fluid",
        [(-1.144, -0.244, z, r, r) for z, r in [(0.704, 0.032), (0.722, 0.063), (0.767, 0.076)]],
        amber,
        None,
        1,
    )
    loft(
        "Brake fluid bowl",
        [
            (-1.144, -0.244, z, r, r)
            for z, r in [
                (0.762, 0.076),
                (0.766, 0.081),
                (0.775, 0.081),
                (0.777, 0.076),
                (0.804, 0.068),
                (0.811, 0.056),
                (0.814, 0.03),
            ]
        ],
        ivory,
        None,
        1,
    )
    tube(
        "Reservoir brim",
        [(-1.144 + 0.079 * cos(a), -0.244 + 0.079 * sin(a), 0.772) for a in steps(0, tau, 40)],
        0.003,
        ivory,
        cyclic=True,
    )
    box("Washer bottle", (-1.793, -0.421, 0.547), (0.174, 0.131, 0.289), ivory, 0.026)
    for name, x, y, z, r, finish in [
        ("Coolant", -1.383, -0.345, 0.819, 0.041, blue),
        ("Brake fluid", -1.141, -0.244, 0.824, 0.034, yellow),
        ("Washer", -1.759, -0.46, 0.755, 0.034, blue),
    ]:
        cyl(name + " neck", (x, y, z - 0.029), r * 0.85, 0.085, ivory, bevel=0.005)
        cyl(name + " cap", (x, y, z + 0.019), r, 0.024, finish, bevel=0.004)
        for a in steps(0, 2 * pi, 24)[:-1]:
            cyl(
                "Cap grip",
                (x + r * cos(a), y + r * sin(a), z + 0.019),
                0.0018,
                0.017,
                finish,
                segments=6,
            )
    box("ABS valve block", (-1.637, -0.387, 0.634), (0.148, 0.093, 0.137), alloy, 0.014)
    cyl("ABS pump", (-1.685, -0.334, 0.586), 0.055, 0.115, black, "Y", bevel=0.009)
    for x in (-1.521, -1.45):
        for side in (-1, 1):
            box(
                "Tank ridge",
                (x, -0.345 + side * 0.071, 0.8),
                (0.005, 0.007, 0.038),
                ivory,
                0.002,
                rot=(0.308 * side, 0, 0),
            )
    for i in range(4):
        offset = 0.018 * i
        x = -1.679 + offset
        cyl("Union nut", (x, -0.391, 0.709), 0.008, 0.018, steel, segments=6)
        hose(
            "Brake line",
            [
                (x, -0.391, 0.716),
                (x, -0.398, 0.771 + i * 0.009),
                (x + 0.031, -0.455, 0.788 + i * 0.009),
                (-1.54, -0.458, 0.761 + i * 0.01),
            ],
            0.0032,
            steel,
        )
        tube(
            "Brake line return",
            [
                (-1.54, -0.458, 0.761 + i * 0.01),
                (-1.493, -0.457, 0.764 + i * 0.01),
                (-1.388, -0.456, 0.775 + i * 0.01),
                (-1.331, -0.455, 0.775 + i * 0.01),
                (-1.298, -0.457, 0.768 + i * 0.01),
                (-1.27, -0.471, 0.707),
            ],
            0.0032,
            steel,
        )
        hose(
            "ABS hard line",
            [
                (-1.179, -0.246 + offset, 0.677),
                (-1.266, -0.282 + offset, 0.786),
                (-1.252, -0.505 + offset, 0.733),
                (-1.74, -0.39 + offset, 0.478),
            ],
            0.0048,
            steel,
        )


def plumbing():
    # Diverging lines to the fuel rail, heater and rear of the intake.
    paths = [
        (
            0.011,
            [
                (-1.331, 0.231, 0.677),
                (-1.198, 0.204, 0.815),
                (-1.197, -0.246, 0.811),
                (-1.365, -0.21, 0.729),
            ],
        ),
        (
            0.008,
            [
                (-1.374, 0.244, 0.678),
                (-1.214, 0.184, 0.782),
                (-1.201, -0.121, 0.781),
                (-1.316, -0.165, 0.677),
            ],
        ),
        (
            0.006,
            [
                (-1.293, 0.33, 0.702),
                (-1.232, 0.254, 0.767),
                (-1.271, 0.163, 0.801),
                (-1.21, 0.102, 0.708),
            ],
        ),
        (
            0.009,
            [
                (-1.291, 0.193, 0.68),
                (-1.205, 0.072, 0.747),
                (-1.183, -0.118, 0.754),
                (-1.243, -0.197, 0.689),
            ],
        ),
        (
            0.006,
            [
                (-1.675, 0.21, 0.694),
                (-1.558, 0.244, 0.801),
                (-1.348, 0.193, 0.726),
                (-1.268, 0.224, 0.664),
            ],
        ),
        (
            0.013,
            [
                (-1.418, -0.289, 0.796),
                (-1.425, -0.221, 0.823),
                (-1.244, -0.309, 0.769),
                (-1.188, -0.31, 0.559),
            ],
        ),
    ]
    for r, path in paths:
        hose("Breather and vacuum lines", path, r)
    for x, z in [(-1.487, 0.779), (-1.326, 0.791)]:
        box("Hydraulic line saddle", (x, -0.457, z), (0.019, 0.016, 0.045), black, 0.003)
        cyl("Hydraulic retaining screw", (x, -0.457, z + 0.023), 0.005, 0.003, steel, segments=8)
    # Bent heater pipe, wrapped in a corrugated gaiter at the union.
    curve = [
        Vector(p)
        for p in [
            (-1.295, -0.135, 0.682),
            (-1.263, -0.121, 0.706),
            (-1.216, -0.119, 0.721),
            (-1.18, -0.125, 0.726),
            (-1.031, -0.147, 0.733),
        ]
    ]
    tube("Heater pipe", curve, 0.016, rubber, segments=12)
    for f in steps(0.04, 0.94, 9):
        cyl(
            "Accordion boot",
            curve[3].lerp(curve[4], f),
            0.019,
            0.009,
            poly,
            curve[4] - curve[3],
            segments=12,
            bevel=0.001,
        )
    # Cast throttle flange and cable quadrant.
    for x, r in [(-1.728, 0.066), (-1.741, 0.065), (-1.796, 0.058)]:
        cyl("Throttle flange", (x, -0.26, 0.655), r, 0.008, alloy, "X", 32, 0.001)
    for y in (-0.308, -0.213):
        cyl("Throttle stud", (-1.743, y, 0.699), 0.007, 0.041, steel, "X", 6)
    cyl("Cable quadrant", (-1.758, -0.355, 0.655), 0.032, 0.016, graphite, "Y", 24, 0.002)
    cyl("Spindle nut", (-1.758, -0.365, 0.655), 0.007, 0.008, steel, "Y", 6)
    hose(
        "Accelerator cable",
        [
            (-1.758, -0.358, 0.682),
            (-1.686, -0.428, 0.754),
            (-1.494, -0.395, 0.688),
            (-1.107, -0.423, 0.653),
        ],
        0.0045,
    )
    # Cooling fan housing and shroud behind the radiator.
    for y, r in [(-0.185, 0.145), (0.144, 0.166)]:
        cyl("Fan shroud", (-1.961, y, 0.528), r, 0.047, poly, "X", 48, 0.004)
        cyl("Axial fan hub", (-1.929, y, 0.528), 0.052, 0.031, black, "X", 24, 0.004)
        for i in range(7):
            a = i * tau / 7
            box(
                "Fan blade",
                (-1.931, y + r * 0.55 * cos(a), 0.528 + r * 0.55 * sin(a)),
                (0.005, r * 0.81, 0.037),
                black,
                0.002,
                rot=(a, 0.21, 0),
            )
    for x in (-1.392, -1.351):
        cyl("MAF flange", (x, 0.339, 0.672), 0.059, 0.009, steel, "X", 28, 0.002)
    box("Air meter", (-1.374, 0.338, 0.725), (0.053, 0.075, 0.029), poly, 0.005)
    box("MAF connector", (-1.372, 0.292, 0.726), (0.031, 0.026, 0.018), black, 0.002)
    hose(
        "MAF signal lead",
        [
            (-1.372, 0.286, 0.726),
            (-1.348, 0.214, 0.75),
            (-1.217, 0.326, 0.692),
            (-1.092, 0.39, 0.695),
        ],
        0.006,
    )


def hardware():
    # Driver side lift support in the raised inspection position.
    lower = Vector((-1.331, -0.61, 0.808))
    x = -1.565
    px, y, z = deck(True, x, -0.895 * edge(True, x))
    # The operating endpoints follow the fitted wing and hood stampings.
    # Keep the piston straight in world space when the panel is lifted.
    pivot = Vector((-0.87, 0, 0.905))
    lug = shoulder_section(Vector((px, y, z - 0.027)))
    upper = pivot + Matrix.Rotation(0.995, 3, "Y") @ (lug - pivot)
    box("Strut pedestal", lower, (0.066, 0.044, 0.058), black, 0.006)
    lower = shoulder_section(lower)
    for point in (upper, lower):
        sphere("Ball joint", point, (0.012, 0.015, 0.012), black, "BonnetStrut", 16)
    sleeve = lower.lerp(upper, 0.42)
    tube("Gas spring", [upper, sleeve], 0.011, black, "BonnetStrut", segments=16)
    tube("Piston", [sleeve, lower], 0.005, chrome, "BonnetStrut", segments=16)
    for side in (-1, 1):
        box("Light mount", (-2.051, side * 0.393, 0.641), (0.137, 0.077, 0.154), black, 0.01)
        box("Hinge bracket", (-0.955, side * 0.607, 0.815), (0.144, 0.043, 0.105), paint, 0.006)
        for x in (-0.933, -0.989):
            cyl("Hinge fastener", (x, side * 0.607, 0.869), 0.011, 0.009, steel, segments=6)
        for y in steps(0.113, 0.313, 5):
            box("Bridge clip", (-1.957, side * y, 0.741), (0.022, 0.012, 0.022), black, 0.003)
        for z in steps(0.668, 0.79, 3):
            hose(
                "Scuttle loom",
                [
                    (-0.98, 0.45 * side, z),
                    (-1.034, 0.369 * side, z + 0.04),
                    (-1.001, 0.289 * side, z + 0.06),
                    (-1.032, 0.18 * side, z + 0.01),
                ],
                0.009,
            )
    for y in steps(-0.248, -0.207, 7):
        box("Service label rule", (-1.996, y, 0.757), (0.033, 0.0014, 0.0005), black)
    for side in (-1, 1):
        box("Scuttle rub rail", (-0.976, 0.394 * side, 0.86), (0.029, 0.519, 0.021), black, 0.008)
        for y in (0.152, 0.346, 0.597):
            cyl("Scuttle fastener", (-0.95, side * y, 0.865), 0.009, 0.005, poly, segments=8)
    box("Plenum weather strip", (-0.982, 0, 0.863), (0.015, 1.286, 0.014), black, 0.006)
    for side in (-1, 1):
        box(
            "Rear bulkhead liner", (-1.037, side * 0.36, 0.639), (0.078, 0.575, 0.278), rubber, 0.02
        )
    for z in steps(0.518, 0.798, 10):
        box("Heat shield rib", (-1.079, 0.352, z), (0.009, 0.438, 0.007), poly, 0.003)


def seals():
    # A continuous rubber lip runs above the carrier and around the airbox corners.
    across = [
        (-1.965 + 0.029 * (y / 0.34) ** 2, y, 0.765 + 0.003 * cos(y * 6))
        for y in steps(-0.34, 0.34, 48)
    ]

    def corner(side):
        return [
            (
                -1.936 + 0.146 * (1 - cos(a)),
                side * (0.34 + 0.216 * sin(a)),
                0.767 + 0.003 * sin(a) - 0.014 * sin(2 * a),
            )
            for a in steps(0.04, pi / 2, 14)
        ]

    lip = corner(-1)[::-1] + across + corner(1)
    tube("Carrier seal", lip, 0.011, rubber, segments=12)
    tube("Carrier bulb", [(x - 0.01, y, z - 0.004) for x, y, z in lip], 0.006, graphite)
    for side in (-1, 1):
        channel = [
            (-1.79, 0.556 * side, 0.770),
            (-1.702, 0.561 * side, 0.789),
            (-1.54, 0.573 * side, 0.811),
            (-1.395, 0.582 * side, 0.83),
            (-1.29, 0.588 * side, 0.845),
        ]
        tube("Upper side seal", channel, 0.011, rubber)
        sheet(
            "Upper seal flange",
            [
                [
                    (x, y - side * 0.008, z - 0.058),
                    (x, y, z - 0.005),
                    (x, y + side * 0.046, z - 0.011),
                    (x, side * (edge(True, x) - 0.012), z - 0.028),
                    (x, side * (edge(True, x) - 0.01), z - 0.074),
                ]
                for x, y, z in channel
            ],
            paint,
            flip=side < 0,
        )
        for x, y, z in channel[1:-1]:
            cyl("Wing fixing", (x, y + side * 0.027, z - 0.008), 0.008, 0.004, steel, segments=6)
        for y in (0.371, 0.416):
            cyl("Bracket washer", (-2.008, y * side, 0.757), 0.016, 0.003, black, segments=20)
            cyl("Bracket bolt", (-2.008, y * side, 0.76), 0.009, 0.005, steel, segments=6)
    bulkhead = [
        (-1.274, 0.588, 0.847),
        (-1.241, 0.495, 0.837),
        (-1.222, 0.442, 0.834),
        (-1.227, 0.34, 0.845),
        (-1.235, 0.219, 0.85),
        (-1.246, 0.08, 0.854),
        (-1.263, -0.057, 0.856),
        (-1.266, -0.158, 0.851),
        (-1.25, -0.272, 0.832),
        (-1.248, -0.389, 0.812),
        (-1.251, -0.477, 0.818),
        (-1.274, -0.588, 0.843),
    ]
    sheet(
        "Plenum partition",
        [[(x, y, z - h) for h in (0, 0.022, 0.055)] for x, y, z in bulkhead],
        poly,
    )
    for side in (-1, 1):
        tube(
            "Seal return",
            [
                (-1.274, 0.588 * side, 0.841),
                (-1.247, 0.591 * side, 0.854),
                (-1.181, 0.607 * side, 0.857),
                (-1.146, 0.623 * side, 0.86),
            ],
            0.011,
            rubber,
        )
    tube("Plenum seal", bulkhead, 0.013, rubber, segments=16)
    tube("Edge bead", [(x - 0.012, y, z - 0.003) for x, y, z in bulkhead], 0.004, poly)
    for side in (-1, 1):
        for i in range(3):
            tube(
                "Airbox harness",
                [
                    (-1.156, side * 0.415, 0.755 - i * 0.012),
                    (-1.24, side * 0.439, 0.71 - i * 0.012),
                    (-1.37, side * 0.419, 0.71 - i * 0.012),
                    (-1.559, side * 0.444, 0.674 - i * 0.012),
                    (-1.84, side * 0.387, 0.658 - i * 0.012),
                ],
                0.005,
                black,
            )


def hinges():
    for side in (-1, 1):
        y = 0.603 * side
        box(
            "Pivot upright",
            (-0.918, y, 0.829),
            (0.034, 0.031, 0.075),
            paint,
            0.008,
            rot=(0, 0.13, 0),
        )
        cyl("Hinge pin cover", (-0.921, y, 0.862), 0.015, 0.046, steel, "Y", 16, 0.003)
        cyl("Hinge pivot", (-0.895, y, 0.86), 0.016, 0.068, steel, "Y", 24, 0.002)
        for offset in (-0.026, 0.026):
            cyl("Hinge pin", (-0.895, y + offset, 0.86), 0.012, 0.016, paint, "Y", 6, 0.002)
        box(
            "Bonnet hinge",
            (-0.963, y, 0.848),
            (0.168, 0.031, 0.019),
            paint,
            0.005,
            "Hood",
            (0, 0.052, 0),
        )
        for x in (-1.002, -0.95):
            cyl("Bonnet fixing", (x, y, 0.835), 0.009, 0.012, steel, "Z", 6, 0.001, "Hood")

    # Washer tubes clip to the transverse bonnet pressing.
    def route(y):
        x, y, z = deck(True, -0.941, y)
        return x, y, z - 0.03

    tube("Washer loom", [route(y) for y in steps(-0.59, 0.171, 39)], 0.004, black, "Hood")
    for y in (-0.522, -0.416, -0.31, -0.171, 0, 0.171):
        cyl("Loom clip", route(y), 0.007, 0.024, black, "Y", 12, 0.001, "Hood")
    for y in (-0.171, 0.171):
        x, y, z = deck(True, -0.975, y)
        tube("Washer feed", [route(y), (x, y, z - 0.033), (x, y, z - 0.004)], 0.005, black, "Hood")
    for y in (-0.31, 0.31):
        x, y, z = deck(True, -1.061, y)
        box(
            "Underhood label",
            (x, y, z - 0.016),
            (0.103, 0.16, 0.001),
            alloy,
            parent="Hood",
            rot=(0, -0.05, 0),
        )
        for dy in steps(-0.057, 0.058, 9):
            box(
                "Label print",
                (x, y + dy, z - 0.017),
                (0.077, 0.002, 0.001),
                poly,
                parent="Hood",
                rot=(0, -0.05, 0),
            )


def build():
    carrier()
    powertrain()
    accessories()
    plumbing()
    hardware()
    seals()
    hinges()
