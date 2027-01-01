"""B5 sedan coachwork in metres.

Cross-sections measured on nmt-ltd’s 1998 Audi A4 Quattro, aligned at the hubs,
mirrored and adjusted for ride height. See public/b5/credits.txt for licensing.
"""

import itertools
from math import cos, exp, pi, sin, sqrt

from mathutils import Vector
from parts import black, box, chrome, mat, mesh, paint, sphere, tube

FRONT = -1.35
REAR = 1.26
RADIUS = 0.36
REAR_TUCK = 0.044
NOSE_CROWN = 0.028
HANDLES = [(0.045, 0.793), (0.945, 0.803)]
GAP = mat("Joint shadow", "#625b54", 0.05, 0.73)
TRIM = mat("Charcoal rub strip", "#28282b", 0.05, 0.48)
FELT = mat("Arch felt", "#100f10", 0, 0.93)
GLASS = mat("Glass • side", "#0a1b22", 0.20, 0.09, 0.79)
BACKLIGHT = mat("Glass • rear", "#171b1e", 0.19, 0.086, 0.88)
WINDSCREEN = mat("Glass • windscreen", "#18313a", 0.12, 0.08, 0.49)
SUN = mat("Glass • sliding roof", "#141d22", 0.31, 0.09, 0.96)
FRIT = mat("Ceramic glass border", "#090d10", 0.21, 0.15)


def mix(a, b, t):
    return a + (b - a) * t


def steps(a, b, n):
    return [mix(a, b, i / n) for i in range(n + 1)]


def clamp(t):
    return min(1, max(0, t))


def ease(t):
    t = clamp(t)
    return t * t * (3 - 2 * t)


def profile(keys, x):
    """Cubic Hermite interpolator; knots store x, height, slope."""
    for (x0, h0, m0), (x1, h1, m1) in itertools.pairwise(keys):
        if x <= x1:
            t = clamp((x - x0) / (x1 - x0))
            return mix(h0, h1, ease(t)) + (x1 - x0) * t * (1 - t) * mix(m0, -m1, t)
    return keys[-1][1]


def sheet(name, rows, finish=paint, parent=None, flip=False):
    columns = len(rows[0])
    faces = []
    for i in range(len(rows) - 1):
        for j in range(columns - 1):
            k = i * columns + j
            face = (k, k + columns, k + columns + 1, k + 1)
            faces.append(face[::-1] if flip else face)
    return mesh(name, [v for row in rows for v in row], faces, finish, parent)


def ring(rx, ry, r, n=6):
    return [
        (sx * (rx - r) + r * cos(a), sy * (ry - r) + r * sin(a))
        for k, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1)))
        for a in steps(k * pi / 2, (k + 1) * pi / 2, n)
    ]


# Belt line at y=.822. The two ends mate with the headlamp and tail lamp corners.
BELT = [
    (-1.86, 0.702, 0.76),
    (-1.786, 0.739, 0.30),
    (-1.67, 0.769, 0.21),
    (-1.33, 0.817, 0.135),
    (-0.84, 0.878, 0.035),
    (0.24, 0.897, 0.014),
    (1.38, 0.913, 0.011),
    (1.72, 0.916, 0.005),
    (1.89, 0.913, -0.084),
    (1.95, 0.901, -0.685),
    (1.97, 0.869, -3.5),
    (1.975, 0.823, -15),
]


def belt(x):
    return profile(BELT, x)


def side_width(x, z):
    drop = max(0, belt(x) - z)
    # Median half-widths of the two scan sides, excluding the bolt-on strip.
    # The broad contour runs below the belt, turns under the rub rail and
    # returns into the sill. The final upper roll also follows the glass fit.
    door = profile(
        [
            (0.16, 0.768, 0),
            (0.19, 0.789, 0.66),
            (0.23, 0.808, 0.21),
            (0.29, 0.823, 0.18),
            (0.335, 0.833, 0.32),
            (0.404, 0.852, 0.20),
            (0.465, 0.861, 0.052),
            (0.520, 0.861, -0.025),
            (0.60, 0.861, -0.01),
            (0.70, 0.854, -0.11),
            (0.773, 0.844, -0.105),
            (0.845, 0.821, -0.56),
            (0.916, 0.780, -0.68),
        ],
        z,
    )
    # Slightly fuller front door and a tucked rear return. Both contours
    # blend into the original wheel lips and the common shoulder datum.
    door -= (0.006 * ease((-x - 0.46) / 0.54) + 0.012 * ease((x + 0.30) / 1.26)) * ease(
        (z - 0.27) / 0.27
    )
    base = 0.851 - 0.20 * (z - 0.612) ** 2 - 0.021 * ease((0.29 - z) / 0.15)
    weight = ease((x + 1.17) / 0.31) * ease((1.18 - x) / 0.38)
    # Soft floor on the roll prevents the section from reversing where
    # it meets the top of the painted door below the quarter-light.
    if z > 0.62:
        limit = 0.822 + 0.5 * (door - 0.822 + sqrt((door - 0.822) ** 2 + 0.000036))
        door = mix(door, limit, ease((z - 0.62) / 0.10))
    base = mix(base, door, weight)
    # Shallow swage alongside the slightly inclined protective moulding.
    base -= 0.0016 * exp(-(((z - 0.534 - 0.006 * x) / 0.022) ** 2))
    distance = min(abs(x - FRONT), abs(x - REAR))
    arch = sqrt(distance**2 + max(0, z - 0.315) ** 2)
    # Keep the fender crown narrow over the tyre and flare it into the bumpers.
    flare = 0.866 - 0.013 * ease((z - 0.48) / 0.20)
    radius = 0.126 - 0.043 * ease((x - 0.49) / 0.42)
    base += (flare - base) * (1 - ease((arch - 0.36) / radius))
    # Roll the wing into the shoulder, preserving the lip around each tyre.
    shoulder = 0.041 - 0.019 * ease((x + 1.45) / 0.72)
    roll = sqrt(max(0, 1 - exp(-drop / shoulder)))
    width = 0.822 + (base - 0.822) * mix(roll, 1, 1 - ease((arch - 0.37) / 0.09))
    if x < -1.73:
        corner = 0.822 + 0.020 * sqrt(clamp(drop / (belt(x) - 0.58)))
        return mix(width, corner, ease((-1.73 - x) / 0.13))
    if x > 1.78:
        corner = 0.822 + 0.020 * sqrt(clamp(drop / (belt(x) - 0.56)))
        return mix(width, corner, ease((x - 1.78) / 0.195))
    return width


def recess(x, z):
    # Stamped finger cups behind each flush paddle.
    for cx, cz in HANDLES:
        if abs(x - cx) < 0.065 and abs(z - cz) < 0.066:
            r = ((x - cx) / 0.060) ** 4 + ((z - cz + 0.017) / 0.043) ** 2
            return 0.019 * (1 - ease((r - 0.05) / 0.95))
    return 0


def lower_edge(x):
    d = min(abs(x - FRONT), abs(x - REAR))
    if d <= RADIUS + 1e-6:
        z = arch_height(x, 0.315 + sqrt(max(0, RADIUS**2 - d * d)))
    else:
        z = 0.285
    if x < FRONT:
        z = max(z, 0.58)
    if x > REAR:
        z = max(z, 0.56)
    return z


def arch_height(x, z):
    # A little more tyre tuck at the rear. Retain the quarter-to-bumper seam.
    depth = REAR_TUCK if x > 0 else 0.007
    t = max(0, (z - 0.56) / 0.115)
    # Retain some curvature through the apex and a smooth transition at the bumper.
    return z - depth * t**2 * (1.85 - 0.85 * t)


def panel_point(side, x, z, depth=0):
    return x, side * (side_width(x, z) + depth), z


def arches(side, suffix):
    for center, direction, name, top in [
        (FRONT, -1, "Front", 0.58),
        (REAR, 1, "Rear", 0.56),
    ]:
        label = name + " wheel housing " + suffix

        def arc(radius, angle, center=center):
            x = center + radius * cos(angle)
            return x, arch_height(x, 0.315 + radius * sin(angle))

        def path(radius, center=center, arc=arc):
            start = (center + radius, 0.285)
            end = (center - radius, 0.285)
            return [start] + [arc(radius, a) for a in steps(0, pi, 84)] + [end]

        # The dark return goes right across the inner tub behind the tyre.
        liner = [(center + 0.358, 0.16)] + path(0.358) + [(center - 0.358, 0.16)]
        # Only the lip tucks over the rear tyre. Leave room for the tread inboard.
        rows = []
        for x, z in liner:
            rise = 0.024 * ease((z - 0.55) / 0.08) if center == REAR else 0
            rows.append(
                [
                    (x, side * 0.533, z + rise),
                    (x, side * 0.824, z + rise),
                    (x, side * 0.839, z + rise * 0.58),
                    (x, side * 0.849, z),
                ]
            )
        sheet(label, rows, FELT, flip=side < 0)
        mesh(
            label + " liner",
            [row[0] for row in rows],
            [tuple(range(len(rows)))[::-side]],
            FELT,
            smooth=False,
        )
        rows = []
        for radius, offset in [
            (0.357, -0.008 if center == REAR else -0.018),
            (0.357, -0.004),
            (0.359, 0.0003),
            (0.362, 0.0009),
            (0.368, 0.0003),
        ]:
            row = []
            for x, z in path(radius):
                if (x - center) * direction > 0 and z < top:
                    y = 0.866 if z >= 0.28 else 0.85
                else:
                    y = side_width(x, z)
                row.append((x, side * (y + offset), z))
            rows.append(row)
        sheet(label + " rolled lip", rows, flip=side > 0)


def flanks(side, suffix):
    def rear_cut(z):
        # Curled trailing shut line of the rear door, tangent to the wheel opening.
        return profile(
            [
                (0.285, 0.86, 0),
                (0.47, 0.895, 0.41),
                (0.59, 0.995, 1.36),
                (0.660, 1.094, 1.19),
                (0.709, 1.128, 0.03),
                (0.93, 1.095, -0.35),
            ],
            z,
        )

    def front_cut(z):
        return -0.877 + 0.036 * ((z - 0.61) / 0.31) ** 2

    def middle_cut(z):
        return 0.218 + 0.034 * ((z - 0.47) / 0.44) ** 2

    def point(x, z):
        origin = x
        for mid, cut, span in ((-0.852, front_cut, 0.112), (0.23, middle_cut, 0.12)):
            if abs(x - mid) < span:
                x += (cut(z) - mid) * (1 - ease(abs(x - mid) / span))
        # Compress the quarter panel between the door seam and the wheel opening.
        if 0.4 < x < 1.48:
            rise = max(0, z - 0.315)
            # Invert the subtle arch drop before evaluating the horizontal clearance.
            if z > 0.56:
                crown = 0.315 + RADIUS
                if z >= arch_height(REAR, crown):
                    rise += REAR_TUCK
                else:
                    for _ in range(12):
                        rise += z - arch_height(REAR, 0.315 + rise)
            # Continue along the tangent above the arch to avoid folding the loft.
            limit = REAR - sqrt(RADIUS**2 - min(rise, 0.332) ** 2)
            limit = min(1.48, limit + 2.386 * max(0, rise - 0.332))
            weight = clamp((x - 0.4) / 0.46) * clamp((limit - x) / (limit - 0.86))
            x += (rear_cut(z) - 0.86) * weight
        z += (belt(x) - belt(origin)) * ease((z - 0.76) / 0.123)
        clearance = min(abs(origin - joint) for joint in (-0.852, 0.23, 0.86))
        rolled_edge = 0.004 * max(0, 1 - clearance / 0.0055) ** 2
        rolled_edge *= ease((belt(x) - z) / 0.006)
        return panel_point(side, x, z, -recess(x, z) - rolled_edge)

    # Follow each wheel arc precisely, without the polygonal steps of a rectangular grid.
    xs = steps(-1.86, -1.64, 15) + steps(-0.99, 0.9, 62) + steps(1.548, 1.975, 25)
    xs += steps(-0.031, 0.122, 25) + steps(0.675, 0.81, 31)
    for cx in [FRONT, REAR]:
        xs += [cx + RADIUS * cos(a) for a in steps(0, pi, 72)]
    xs += [FRONT - sqrt(RADIUS**2 - 0.265**2), REAR + sqrt(RADIUS**2 - 0.245**2)]
    # Support loops on each edge of the door openings form a stamped
    # radius into the dark shut line, including the swept rear door cut.
    for joint in (-0.852, 0.23, 0.86):
        for offset in (0.0013, 0.0035, 0.007, 0.012):
            xs.extend((joint - offset, joint + offset))
    xs = sorted({round(x, 7) for x in xs if -1.86 <= x <= 1.975})
    for label, left, right in [
        ("Front wing", -1.86, -0.852),
        ("Front door", -0.852, 0.23),
        ("Rear door", 0.23, 0.86),
        ("Quarter panel", 0.86, 1.975),
    ]:
        rows = []
        for x in [left] + [u for u in xs if left < u < right] + [right]:
            bottom = lower_edge(x)
            # At the arch edge a tiny vertical return meets the sill.
            if x in (-0.99, 0.9):
                bottom = 0.285
            row = []
            height_samples = steps(0, 1, 40)
            if "door" in label:
                height_samples = sorted(set(height_samples + steps(0.455, 0.69, 31)))
            for t in height_samples:
                z = mix(bottom, belt(x), 1 - (1 - t) ** 2)
                if label == "Quarter panel" and x < REAR:
                    # Level the rows above the nearly vertical start of the
                    # opening, where they pass through the narrow door return.
                    lift = bottom - 0.285
                    u = 1 - (1 - t) ** 2
                    local = lift * max(0, 1 - u * 0.28 / max(lift, 1e-5)) ** 2
                    z += (local - lift * (1 - u)) * (1 - ease((lift - 0.12) / 0.16))
                row.append(point(x, z))
            rows.append(row)
        sheet(label + " " + suffix, rows, flip=side > 0)
    for cut, x0, end in [
        (front_cut, -0.852, 0.284),
        (middle_cut, 0.23, 0.284),
        (rear_cut, 1.1, 0.284),
    ]:
        points = [
            panel_point(side, cut(z), z, -0.00135) for z in steps(end, belt(x0) - 0.002, 80)
        ]
        points += [
            (cut(belt(x0)), side * y, belt(x0) + 0.051 * (1 - (y / 0.822) ** 3))
            for y in (0.822, 0.804, 0.787)
        ]
        tube("Panel gap " + suffix, points, 0.00145, GAP)
    # Rocker follows the lower edge and returns underneath.
    for label, x1, x2 in [("Sill front", -0.99, 0.23), ("Sill rear", 0.23, 0.9)]:
        rows = []
        for x in steps(x1, x2, 40):
            rows.append(
                [
                    panel_point(side, x, z, d)
                    for z, d in [
                        (0.16, -0.12),
                        (0.16, -0.016),
                        (0.17, 0.003),
                        (0.188, 0.008),
                        (0.202, 0.005),
                        (0.215, 0.002),
                        (0.228, 0.002),
                        (0.231, 0.000),
                        (0.236, 0.002),
                        (0.243, 0.009),
                        (0.259, 0.012),
                        (0.291, 0.007),
                        (0.300, 0.003),
                        (0.301, -0.001),
                    ]
                ]
            )
        sheet(label + " " + suffix, rows, TRIM, flip=side > 0)
    for x1, x2 in [(-0.99, -0.872), (-0.868, 0.216), (0.220, 0.884)]:
        rows = []
        for x in sorted(steps(x1, x2, 28) + [x1 + 0.003, x2 - 0.003, x1 + 0.012, x2 - 0.012]):
            end = ease(min(x - x1, x2 - x) / 0.013)
            rows.append(
                [
                    panel_point(side, x, z + 0.006 * x, offset * end)
                    for z, offset in [
                        (0.470, -0.001),
                        (0.472, 0.005),
                        (0.477, 0.008),
                        (0.495, 0.009),
                        (0.501, 0.007),
                        (0.503, 0.003),
                        (0.503, -0.001),
                    ]
                ]
            )
        sheet("Painted door protector " + suffix, rows, flip=side > 0)
    marker = panel_point(side, -0.942, 0.692, 0.003)
    box("Smoked side indicator " + suffix, marker, (0.038, 0.024, 0.039), FRIT, 0.012)
    if side == 1:
        # Follow the quarter's curvature through the straight runs too.
        flap = ring(0.092, 0.071, 0.035, 10)
        tube(
            "Fuel filler joint",
            [
                panel_point(side, 1.504 + mix(x, u, t), 0.782 + mix(z, v, t), 0.00045)
                for (x, z), (u, v) in itertools.pairwise(flap + [flap[0]])
                for t in steps(0, 1, 1 + int(max(abs(u - x), abs(v - z)) / 0.005))[:-1]
            ],
            0.0015,
            GAP,
            cyclic=True,
        )
    arches(side, suffix)


def edge(front, x):
    # The hood opens above the whole main lens, up to the indicator joint.
    return 0.661 + 0.064 * ((x + 1.86) / 1.02) if front else 0.537


def boot_edge(r):
    return 2.151 - 0.065 * r**2 - 0.111 * r**12 - 0.055 * (1 - r**8)


# Bonnet centreline in world coordinates, fitted to the intact scan sections.
# Use the undamaged side for the deep photogrammetry defects on the right.
HOOD_CROWN = [
    (-2.152, 0.702 + NOSE_CROWN, 0.87),
    (-2.05, 0.778, 0.398),
    (-1.90, 0.825, 0.242),
    (-1.70, 0.864, 0.169),
    (-1.40, 0.900, 0.103),
    (-1.15, 0.925, 0.079),
    (-1.00, 0.935, 0.052),
]


def deck(front, x, y):
    # Fore and aft overhangs sweep back into the sides. Convex crown flattens at the boot lip.
    r = abs(y) / 0.822
    if front:
        t = clamp((x + 1.86) / 1.02)
        # The top edges of the grille and lights stay fixed. The other end
        # follows the windscreen right out to the base of the A-pillar.
        u = min(1, abs(y) / pillar_y(profile(ROOF, -0.84)))
        glass_x, _, glass_z = canopy(-0.84, u)
        nose = (-0.292 + 0.09 * r * r + 0.202 * r**12) * (1 - t) ** 3
        dx = nose + (glass_x + 0.84) * t**3
        centre = x - 0.292 * (1 - t) ** 3 - COWL_SWEEP * t**3
        crown = profile(HOOD_CROWN, centre) - belt(x)
        # A soft transverse radius rolls away from the twin creases to the
        # lamp corners. The crease itself widens and fades toward the glass.
        dz = crown * (1 - mix(r**3, r**2, ease(t / 0.09)))
        line = abs(y) - (0.369 + 0.184 * t)
        dz += 0.009 * exp(-((line / (0.032 + 0.043 * t)) ** 2)) * sin(pi * t) ** 0.72
        roll = ease((r - 0.42) / 0.25) * ease((1 - r) / 0.16)
        dz -= 0.014 * roll * (1 - exp(-t / 0.05)) * (1 - ease((t - 0.06) / 0.34))
        # Lift the shoulder above the arch before the last tight radius.
        dz += (
            0.006 * exp(-(((r - 0.88) / 0.096) ** 2)) * ease((1 - r) / 0.09) * sin(pi * t) ** 2
        )
        end = profile(HOOD_CROWN, -0.84 - COWL_SWEEP) - belt(-0.84)
        join = glass_z - belt(-0.84) if u < 1 else 0.051 * (1 - r**3)
        dz += (join - end * (1 - r**2)) * ease((t - 0.65) / 0.35)
    else:
        t = (x - 1.72) / 0.255
        # Keep the lid flat to the trailing spoiler, then roll down to the lamp.
        # The outer shoulder rolls earlier, beside the edge of the lid.
        dx = (boot_edge(r) - 1.975) * ease(t * 1.35)
        # Share the exact curved edge of the rear glass and its pillars.
        base = min(1, abs(y) / pillar_y(profile(ROOF, 1.72)))
        glass_x, _, glass_z = canopy(1.72, base)
        dx += (glass_x - 1.72) * (1 - t) ** 2
        dx += (1.975 - x) * (1 - r**8) * ease((t - 0.67) / 0.32)
        # The scan falls by 18 mm on centre between glass and lip.
        # More of that fall happens early, at the base of the window.
        crown = 0.056 - 0.023 * t - 0.003 * sin(pi * t)
        dz = crown * (1 - r**2.45) * (1 - ease((t - 0.78) / 0.22))
        join = glass_z - belt(1.72) if base < 1 else 0.052 * (1 - r**3)
        dz += (join - 0.056 * (1 - r**2.45)) * (1 - t) ** 2
    return x + dx, y, belt(x) + dz


def decks():
    for front in [True, False]:
        xs = steps(-1.86, -0.84, 65) if front else steps(1.72, 1.975, 48)
        parent = "Hood" if front else None
        name = "Bonnet" if front else "Boot lid"
        rows = [[deck(front, x, t * edge(front, x)) for t in steps(-1, 1, 96)] for x in xs]
        sheet(name, rows, paint, parent)
        if front:
            underside = [[(x, y, z - 0.013) for x, y, z in row] for row in rows]
            sheet("Bonnet inner skin", underside, paint, parent, True)
            for k in (0, -1):
                sheet("Bonnet flange", [rows[k], underside[k]], paint, parent, flip=k == 0)
                sheet(
                    "Bonnet side return",
                    [[a[k], b[k]] for a, b in zip(rows, underside, strict=True)],
                    paint,
                    parent,
                    flip=k == 0,
                )
        for side in (-1, 1):
            wing = [
                [deck(front, x, side * y) for y in steps(edge(front, x), 0.822, 28)] for x in xs
            ]
            sheet(name + " wing", wing, flip=side < 0)
            tube(name + " gap", [row[0] for row in wing], 0.00115, GAP)
            if front:
                sheet(
                    "Wing return",
                    [[row[0], (row[0][0], row[0][1], row[0][2] - 0.042)] for row in wing],
                    flip=side > 0,
                )
    lip = []
    for y in steps(-0.532, 0.532, 72):
        taper = 1 - 0.75 * ease((abs(y) - 0.475) / 0.057)
        x, _, z = deck(False, 1.933, y)
        lip.append(
            [
                (x + dx * taper, y, z + dz * taper)
                for dx, dz in [
                    (-0.038, 0.011),
                    (-0.033, 0.015),
                    (-0.01, 0.017),
                    (0.014, 0.021),
                    (0.022, 0.022),
                    (0.024, 0.017),
                    (0.014, -0.006),
                    (-0.032, 0.003),
                ]
            ]
        )
    sheet("Rear deck lip", lip, black, flip=True)
    for y in (-0.171, 0.171):
        x, _, z = deck(True, -0.975, y)
        sphere("Washer jet", (x, y, z), (0.016, 0.013, 0.008), black, "Hood", 16)


COWL_SWEEP = 0.210

# Heights at the drip rails. The wider crowns allow a smooth downturn
# where the roof meets the upper window channel.
ROOF = [
    (-0.84, 0.884, 0.678),
    (-0.435, 1.154, 0.567),
    (-0.248, 1.245, 0.395),
    (-0.138, 1.275, 0.193),
    (0.02, 1.289, 0.072),
    (0.417, 1.303, 0.003),
    (0.72, 1.286, -0.110),
    (0.852, 1.265, -0.216),
    (1.11, 1.172, -0.429),
    (1.72, 0.922, -0.356),
]

# Lateral section of the B-post from the mirrored scan, before the
# whole-body shoulder correction. Rear glass tucks in towards the boot.
PILLAR = [
    (0.884, 0.789, -0.29),
    (0.92, 0.771, -0.38),
    (1.0, 0.747, -0.32),
    (1.10, 0.706, -0.464),
    (1.15, 0.685, -0.451),
    (1.2, 0.660, -0.529),
    (1.25, 0.629, -0.730),
    (1.3, 0.594, -0.82),
    (1.32, 0.575, -0.91),
]


def pillar_y(z, x=None):
    t = (z - 0.9) / 0.44
    foot = 0.786 - 0.072 * t - 0.072 * t * t
    mid = profile(PILLAR, z)
    if x is None:
        return mix(foot, mid, ease((z - 0.923) / 0.07))
    # Blend at the front and rear screen seals to meet the two decks.
    rear = ease((x - 0.29) / 1.36)
    mid -= 0.008 * ease((0.07 - x) / 0.51)
    mid -= rear * (0.008 + 0.044 * ease((z - 0.92) / 0.23))
    mid -= 0.007 * exp(-(((x - 0.74) / 0.24) ** 2))
    # The quarter light joins the rolled shoulder further outboard
    # than the top of the C-pillar.
    mid += 0.021 * exp(-(((x - 1.302) / 0.239) ** 2)) * (1 - ease((z - 0.95) / 0.105))
    return mix(foot, mid, ease((x + 0.84) / 0.34) * ease((1.72 - x) / 0.25))


def canopy(x, t, h=0):
    z = profile(ROOF, x)
    y = pillar_y(z, x) * t
    front = 1 - ease((x + 0.84) / 1.02)
    rear = ease((x - 0.48) / 1.24)
    dx = -COWL_SWEEP * front + 0.128 * rear
    wrap = ease((x + 0.84) / 0.62) * ease((1.72 - x) / 0.72)
    # Front glass bulges through its middle third. The backlight rolls
    # strongly at both corners, becoming flatter at the boot seal.
    wind = sin(pi * clamp((x + 0.84) / 0.81)) ** 2
    back = sin(pi * clamp((x - 0.65) / 1.07)) ** 2
    crown = 0.05 + 0.003 * wrap - 0.006 * wind + 0.025 * back
    roll = 0.008 + 0.020 * wrap - 0.011 * back + 0.003 * wind
    z += crown * (1 - t**2) + roll * (t**2 - t**14)
    bow = sin(pi * clamp((x + 0.84) / 0.53)) ** 2
    dx += 0.023 * bow
    dx -= 0.072 * t**2 * sin(pi * clamp((x + 0.84) / 0.47)) ** 2
    z -= 0.058 * t**2 * (1 - t**4) * sin(pi * clamp((x - 1.30) / 0.42)) ** 2
    # Roll the edge down to meet the C-pillar without a hard ridge.
    z += 0.084 * back * t**24 * (1 - t**4)
    return x + dx * (1 - t * t), y, z + h


def roof_panel(start, end):
    # Cut a rounded opening in the roof and fit the glass and rubber seal.
    def sunroof_width(x):
        d = max(0, abs(x - 0.1325) - 0.1625)
        width = 0.317 + sqrt(max(0, 0.080**2 - d * d))
        return width / pillar_y(profile(ROOF, x), x)

    opening = [0.1325 - 0.2425 * cos(a) for a in steps(0, pi, 64)]
    glass = [
        [canopy(x, t, 0.001) for t in steps(-sunroof_width(x), sunroof_width(x), 30)]
        for x in opening
    ]
    sheet("Sliding glass sunroof", glass, SUN)
    tube(
        "Sunroof seal",
        glass[0]
        + [r[-1] for r in glass[1:-1]]
        + glass[-1][::-1]
        + [r[0] for r in glass[-2:0:-1]],
        0.004,
        black,
        cyclic=True,
    )
    for side in (-1, 1):
        sheet(
            "Roof side",
            [[canopy(x, side * t) for t in steps(sunroof_width(x), 1, 14)] for x in opening],
            flip=side < 0,
        )
    for a, b in [(start, -0.11), (0.375, end)]:
        sheet(
            "Roof skin",
            [[canopy(x, t) for t in steps(-1, 1, 60)] for x in steps(a, b, 22)],
        )


def windscreen_pass():
    # Pale service slip behind the rear-view mirror and a small tinted corner label.
    paper = mat("Service slip", "#e6f1e9", 0, 0.81)
    print_ink = mat("Service stamp", "#1f3331", 0, 0.64)
    tape = mat("Tint marker", "#009695", 0, 0.42)

    def decal(name, x, y, w, h, depth, finish):
        sheet(
            name,
            [
                [canopy(u, v, depth) for v in steps(y - w, y + w, 6)]
                for u in steps(x - h, x + h, 6)
            ],
            finish,
        )

    decal("Service slip", -0.329, -0.095, 0.053, 0.038, -0.008, paper)
    for i, length in enumerate([0.031, 0.041, 0.024, 0.04]):
        decal(
            "Service marks",
            -0.353 + i * 0.015,
            -0.095,
            length,
            0.003,
            -0.006,
            print_ink,
        )
    decal("Tint marker", -0.259, 0.817, 0.04, 0.022, -0.006, tape)


def cabin():
    windscreen_pass()
    starts = [-0.84, -0.209, 0.924, 1.72]
    for index, (start, end) in enumerate(itertools.pairwise(starts)):
        if index == 1:
            roof_panel(start, end)
            continue
        name = "Windshield" if index == 0 else "Heated rear glass"
        finish = WINDSCREEN if index == 0 else BACKLIGHT
        # The top radius of each screen follows the painted channel.
        xs = [mix(start, end, 0.5 - 0.5 * cos(a)) for a in steps(0, pi, 56)]

        def glass_width(x, lo=start, hi=end, front=index == 0):
            f = (x - lo) / (hi - lo)
            width = mix(0.933, 0.951, f) if front else mix(0.859, 0.904, f)
            radius = 0.045 if front else 0.060
            d = max(0, radius - min(x - lo, hi - x))
            return width - (radius - sqrt(max(0, radius**2 - d * d))) / 0.65

        sheet(
            name,
            [[canopy(x, t * glass_width(x)) for t in steps(-1, 1, 64)] for x in xs],
            finish,
        )
        for side in [-1, 1]:
            sheet(
                name + " pillar",
                [[canopy(x, t * side) for t in steps(glass_width(x), 1, 10)] for x in xs],
                flip=side < 0,
            )
            sheet(
                name + " frit",
                [
                    [canopy(x, (glass_width(x) + t) * side, 0.001) for t in (-0.021, 0.002)]
                    for x in xs
                ],
                FRIT,
                flip=side < 0,
            )
            tube(
                name + " seal",
                [canopy(x, glass_width(x) * side) for x in xs],
                0.005,
                black,
            )
        for x in (start, end):
            tube(
                name + " seal",
                [canopy(x, t) for t in steps(-glass_width(x), glass_width(x), 64)],
                0.005,
                FRIT,
            )
        if index == 0:
            shade = mat("Glass • visor tint", "#00515b", 0.09, 0.12, 0.41)
            sheet(
                "Sun band",
                [
                    [canopy(x, t, -0.002) for t in steps(-glass_width(x), glass_width(x), 46)]
                    for x in steps(-0.29, -0.209, 7)
                ],
                shade,
            )
    for side in (-1, 1):
        xs = steps(-0.84, 1.72, 95)
        sheet(
            "Shoulder",
            [
                [
                    (x, side * y, belt(x) + 0.051 * (1 - (y / 0.822) ** 3))
                    for y in steps(pillar_y(belt(x), x) - 0.012, 0.822, 7)
                ]
                for x in xs
            ],
            flip=side < 0,
        )
        tube(
            "Drip rail",
            [
                canopy(x, side, -0.004 * ease((x - 0.80) / 0.12))
                for x in steps(-0.84, 0.924, 90)
            ],
            0.0025,
            paint,
        )

        def window(x, t, depth=0, side=side):
            z = mix(belt(x) + 0.005, profile(ROOF, x), t)
            return x, side * (pillar_y(z, x) + depth), z

        def bottom(x):
            return belt(x) + 0.013

        def top(x):
            # The rear quarter light ends at a rounded point above the fuel door.
            tail = clamp((x - 0.805) / 0.493)
            return profile(ROOF, x) - 0.016 - 0.138 * tail**1.8

        def at(x, z, d=0, side=side):
            # Incline the centre post aft, and rake the quarter light divider forward.
            t = clamp((z - bottom(x)) / (profile(ROOF, x) - bottom(x)))
            offset = 0.052 * (1 - ease((abs(x - 0.245) - 0.055) / 0.37))
            offset -= 0.168 * (
                1 - ease((abs(x - 1.05) - 0.023) / (0.46 if x < 1.05 else 0.220))
            )
            new_x = x + t * offset
            if z < top(x):
                v = clamp((z - bottom(x)) / (top(x) - bottom(x)))
                z += v * (top(new_x) - top(x))
            else:
                v = clamp((z - top(x)) / (profile(ROOF, x) - top(x)))
                z = mix(top(new_x), profile(ROOF, new_x), v)
            x = new_x
            return x, side * (pillar_y(z, x) + d), z

        for a, b, name, finish in [
            (-0.84, -0.795, "A-pillar", paint),
            (-0.795, 0.182, "Front door glass", GLASS),
            (0.182, 0.282, "B-pillar", FRIT),
            (0.282, 1.031, "Rear glass", GLASS),
            (1.031, 1.073, "Quarter bar", FRIT),
            (1.073, 1.298, "Quarter glass", GLASS),
            (1.298, 1.72, "C-pillar", paint),
        ]:
            xx = steps(a, b, max(5, int((b - a) * 50)))
            if finish == paint:
                sheet(
                    name,
                    [[window(x, t) for t in steps(0, 1, 13)] for x in xx],
                    finish,
                    flip=side > 0,
                )
                continue
            sheet(
                name,
                [[at(x, z) for z in steps(bottom(x), top(x), 12)] for x in xx],
                finish,
                flip=side > 0,
            )
            sheet(
                "Upper door frame",
                [[at(x, z) for z in steps(top(x), profile(ROOF, x), 8)] for x in xx],
                paint,
                flip=side > 0,
            )
            sheet(
                "Lower glass seal",
                [[at(x, z) for z in (belt(x), bottom(x))] for x in xx],
                black,
                flip=side > 0,
            )
            for line in (top, bottom):
                tube("Rubber trim", [at(x, line(x), 0.001) for x in xx], 0.006, FRIT)
            for x in (a, b):
                tube(
                    "Glass edge",
                    [at(x, z, 0.001) for z in steps(bottom(x), top(x), 12)],
                    0.006,
                    black,
                )
        for x in (0.252, 1.095):
            tube(
                "Door frame joint",
                [at(x, z, 0.002) for z in steps(belt(x), profile(ROOF, x), 24)],
                0.0015,
                GAP,
            )


def accessories(side, suffix, surface=panel_point, handles=HANDLES):
    def paddle(name, local, rx, rz, radius, center, depth):
        # Follow the changing door section across the entire pressed face.
        # A flat box would either float above the shoulder or sink at the lip.
        rows = []
        for inset, offset in [
            (0.0, depth - 0.009),
            (0.0, depth - 0.003),
            (0.0007, depth - 0.001),
            (0.003, depth),
            (0.007, depth),
            (0.011, depth),
            (rz - 0.0002, depth),
        ]:
            contour = ring(rx - inset, rz - inset, max(0.0001, radius - inset))
            row = [local(dx, center + dz, offset) for dx, dz in contour]
            rows.append(row + [row[0]])
        sheet(name + " " + suffix, rows, flip=side < 0)
        mesh(
            name + " face " + suffix,
            rows[-1][:-1],
            [tuple(range(len(rows[-1]) - 1))[::-side]],
            paint,
        )

    for x, z in handles:
        # Inset pull recess with the flush upper paddle fitted to pre-facelift cars.
        def local(dx, dz, d=0, x=x, z=z):
            return surface(side, x + dx, z + dz, d)

        surround = [local(dx, dz, 0.0001) for dx, dz in ring(0.085, 0.021, 0.012)]
        tube("Handle joint " + suffix, surround, 0.0012, GAP, cyclic=True)
        # A rubber grip behind the paddle follows the contour of the finger cup.
        cup = []
        for t in steps(-1, 1, 24):
            dx = 0.048 * t
            lip = -0.022 - 0.014 * (1 - t**4)
            cup.append(
                [local(dx, dz, 0.0018 - recess(x + dx, z + dz)) for dz in steps(lip, -0.012, 6)]
            )
        sheet("Grip backing " + suffix, cup, TRIM, flip=side > 0)
        paddle("Handle escutcheon", local, 0.084, 0.020, 0.011, 0, 0.0036)
        tube(
            "Paddle gap " + suffix,
            [local(dx, dz - 0.006, 0.005) for dx, dz in ring(0.056, 0.016, 0.006)],
            0.0011,
            GAP,
            cyclic=True,
        )
        paddle("Handle", local, 0.055, 0.0145, 0.006, -0.006, 0.0075)
        if x < 0.2:
            sphere(
                "Lock barrel " + suffix,
                local(0.069, 0.001, 0.005),
                (0.008, 0.003, 0.008),
                chrome,
            )
            sphere(
                "Key slot " + suffix,
                local(0.069, 0.001, 0.008),
                (0.001, 0.0007, 0.005),
                black,
            )

    from sidemirrors import build as mirror

    mirror(side, suffix)


def wipers():
    for center in (-0.395, 0.374):

        def place(x, y, d):
            return canopy(x, y / pillar_y(profile(ROOF, x)), d)

        blade = [place(-0.819 - 0.009 * t, center + t * 0.277, 0.006) for t in steps(-1, 1, 25)]
        tube("Wiper blade", blade, 0.0055, black)
        tube(
            "Wiper spring",
            [
                place(-0.819 - 0.009 * t, center + t * 0.247, 0.008 + 0.012 * (1 - t * t))
                for t in steps(-1, 1, 16)
            ],
            0.004,
            TRIM,
        )
        tube(
            "Wiper arm",
            [
                place(-0.831, center + 0.227, 0.009),
                place(-0.825, center + 0.168, 0.018),
                place(-0.819, center, 0.022),
            ],
            0.006,
            TRIM,
        )


def underbody():
    box("Floor pan", (-0.065, 0, 0.182), (1.846, 1.578, 0.064), FELT, 0.028)
    box("Engine splash shield", (-1.48, 0, 0.192), (1.197, 1.05, 0.06), TRIM, 0.032)
    box("Boot pan", (1.785, 0, 0.263), (0.648, 1.06, 0.11), FELT, 0.042)
    box("Transmission tunnel", (0.105, 0, 0.167), (2.805, 0.381, 0.075), TRIM, 0.031)
    for side in (-1, 1):
        box(
            "Longitudinal rail",
            (-0.074, side * 0.566, 0.16),
            (1.897, 0.082, 0.043),
            TRIM,
            0.012,
        )
    for x in (-0.817, -0.15, 0.82):
        box("Crossmember", (x, 0, 0.166), (0.084, 1.488, 0.041), TRIM, 0.008)


def bonnet_pressings():
    def under(u, v, d):
        x = mix(-1.86, -0.84, u)
        px, y, z = deck(True, x, v * edge(True, x))
        return px, y, z - 0.013 - d

    for side in (-1, 1):
        for label, coords in [
            (
                "Bonnet side reinforcement",
                [(t, side * 0.895) for t in steps(0.06, 0.955, 30)],
            ),
            (
                "Diagonal brace",
                [(t, side * (0.763 - 0.66 * (t - 0.126))) for t in steps(0.126, 0.86, 36)],
            ),
        ]:
            rows = [
                [
                    under(u, v + dv, d)
                    for dv, d in [
                        (-0.064, -0.001),
                        (-0.051, 0.004),
                        (-0.036, 0.012),
                        (-0.03, 0.013),
                        (0.03, 0.013),
                        (0.036, 0.012),
                        (0.051, 0.004),
                        (0.064, -0.001),
                    ]
                ]
                for u, v in coords
            ]
            sheet(label, rows, paint, "Hood", flip=True)
    for u in (0.077, 0.898):
        rows = [
            [
                under(u + du, v, d)
                for du, d in [(-0.032, 0), (-0.02, 0.013), (0.02, 0.013), (0.032, 0)]
            ]
            for v in steps(-0.916, 0.916, 50)
        ]
        sheet("Bonnet cross brace", rows, paint, "Hood")
    for side in (-1, 1):
        for u in (0.168, 0.382, 0.605, 0.827):
            sphere(
                "Pressing aperture",
                under(u, side * 0.895, 0.013),
                (0.011, 0.008, 0.003),
                FELT,
                "Hood",
                segments=12,
            )
        sphere(
            "Rubber stop",
            under(0.128, side * 0.866, 0.014),
            (0.012, 0.012, 0.014),
            black,
            "Hood",
            16,
        )
    tube(
        "Latch striker",
        [
            under(u, v, d)
            for u, v, d in [
                (0.065, -0.041, 0.011),
                (0.065, -0.041, 0.045),
                (0.065, 0.041, 0.045),
                (0.065, 0.041, 0.011),
            ]
        ],
        0.004,
        chrome,
        "Hood",
    )


# Plan-view pull-in, in metres per side. Measured at the arch shoulder
# and at the belt line from paired rays on the lowered, hub-aligned scan.
REAR_FLANK = [
    (0.75, 0, 0),
    (1.3, 0.027, 0.086),
    (1.7, 0.069, 0.127),
    (1.98, 0.106, 0.125),
    (2.15, 0.118, 0),
]
REAR_SHOULDER = [
    (0.75, 0, 0),
    (1.0, 0.013, 0.090),
    (1.3, 0.048, 0.118),
    (1.55, 0.077, 0.119),
    (1.75, 0.101, 0.156),
    (1.95, 0.151, 0.095),
    (2.10, 0.113, 0),
]


def rear_section(x, y, z):
    """Wrap the quarter, lamps, deck and bumper around a common section."""
    if x <= 0.75:
        return x, y, z
    r = abs(y)
    flank = profile(REAR_FLANK, x)
    # Keep the opening wrapped around the lowered wheel. The stock scan's
    # arch lies higher than our wheel, and cuts into its upper sidewall.
    arch = sqrt((x - REAR) ** 2 + max(0, z - 0.315) ** 2)
    flank *= ease((arch - 0.36) / 0.077)
    flank -= (
        (0.011 + 0.005 * ease((x - 1.90) / 0.14))
        * ease((x - 1.55) / 0.16)
        * ease((0.71 - z) / 0.24)
    )
    flank += 0.019 * ease((x - 1.62) / 0.25) * ease((0.43 - z) / 0.145)
    flank -= 0.007 * ease((x - 1.99) / 0.095)
    shoulder = profile(REAR_SHOULDER, x)
    pull = mix(flank, shoulder, ease((z - 0.69) / 0.24) ** 1.45)
    # The last facet of the shoulder rolls over sharply into the glass.
    pull += (
        0.018 * ease((z - 0.852) / 0.07) * ease((x - 0.86) / 0.55) * ease((1.986 - x) / 0.09)
    )
    pull *= 1 - ease((z - 0.924) / 0.369)
    pull *= ease((r - 0.40) / 0.36)
    # The upper face rolls out beneath the lip and is more rounded in
    # plan than the bumper. Move all trim with it, including the wide Euro recess.
    end = ease((x - 1.765) / 0.305)
    extension = profile(
        [
            (0.26, 0, 0),
            (0.41, 0.010, 0),
            (0.49, 0.006, 0),
            (0.56, 0.024, 0.025),
            (0.81, 0.030, 0.025),
            (0.90, 0.044, 0),
        ],
        z,
    )
    extension *= 1 - ease((r - 0.22) / 0.58)
    extension -= (
        0.013 * ease((r - 0.22) / 0.24) * ease((0.79 - r) / 0.175) * ease((0.625 - z) / 0.09)
    )
    return x + end * extension, y - (pull if y > 0 else -pull), z


def taper_quarters(collection):
    """Deform all registered parts together, preserving their local origins."""
    for obj in collection.objects:
        if obj.type != "MESH":
            continue
        world = obj.matrix_world
        if max((world @ Vector(p)).x for p in obj.bound_box) <= 0.75:
            continue
        local = world.inverted()
        for vertex in obj.data.vertices:
            p = world @ vertex.co
            if p.x > 0.75:
                vertex.co = local @ Vector(rear_section(*p))
        obj.data.update()


# Change in half-width measured at the shoulder, glass and drip rail.
# These stations are common to the outer skin, seals and interior trim.
TUMBLEHOME = [
    (0.70, 0, 0),
    (0.81, 0.013, 0.25),
    (0.89, 0.028, 0.105),
    (0.96, 0.032, 0.075),
    (1.15, 0.043, 0.098),
    (1.27, 0.056, 0.13),
    (1.37, 0.065, 0),
]


def shoulder_section(point):
    """Return the shared lateral section, including the front wing roll."""
    x, y, z = point
    if z <= 0.676 or abs(y) <= 0.40 or not -1.86 < x < 2.07:
        return point
    side = ease((abs(y) - 0.40) / 0.29)
    ends = ease((x + 1.86) / 0.30) * ease((2.07 - x) / 0.42)
    shift = profile(TUMBLEHOME, z) * side * ends
    if x < -0.51:
        # The shoulder tightens toward the indicator but the last section
        # must still land on the fixed outer corner of the original lamp.
        arch = ease((x + 1.86) / 0.26) * ease((-0.80 - x) / 0.48)
        nose = ease((x + 1.86) / 0.20) * ease((-1.38 - x) / 0.29)
        base = ease((x + 1.53) / 0.46) * ease((-0.51 - x) / 0.37)
        wing = 0.035 * arch * ease((z - 0.676) / 0.117)
        wing += 0.028 * nose * ease((z - 0.676) / 0.097)
        wing += 0.022 * base * ease((z - 0.739) / 0.104)
        shift += wing * ease((abs(y) - 0.56) / 0.205)
    return Vector((x, y - (shift if y > 0 else -shift), z))


def fit_shoulders(collection):
    """Blend scan cross-sections into the existing lamp and tail boundaries."""
    for obj in collection.objects:
        if obj.type != "MESH" or (obj.parent and obj.parent.name == "BonnetStrut"):
            continue
        world = obj.matrix_world
        bounds = [world @ Vector(p) for p in obj.bound_box]
        if not (
            max(abs(p.y) for p in bounds) > 0.40
            and max(p.z for p in bounds) > 0.676
            and max(p.x for p in bounds) > -1.86
            and min(p.x for p in bounds) < 2.07
        ):
            continue
        local = world.inverted()
        for vertex in obj.data.vertices:
            vertex.co = local @ shoulder_section(world @ vertex.co)
        obj.data.update()


def build():
    decks()
    bonnet_pressings()
    cabin()
    wipers()
    underbody()
    for side, label in [(-1, "L"), (1, "R")]:
        flanks(side, label)
        accessories(side, label)
