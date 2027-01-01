"""Place the mapped guardrail runs and common traffic signs along the Blender road."""

import json
import subprocess
from math import ceil, cos, pi, sin
from pathlib import Path

import bpy
import numpy as np
from blender_land import PUBLIC, mesh, normalize, right
from blender_materials import SETS, Graph
from mathutils import Matrix, Vector


def paint(name, rgb, roughness=0.64, metal=0):
    graph = Graph(name)
    return graph.finish(
        graph.node(
            "BsdfPrincipled", {"Base Color": (*rgb, 1), "Metallic": metal, "Roughness": roughness}
        )[0]
    )


class Batch:
    def __init__(self):
        self.faces, self.points, self.uv, self.slots = [], [], [], []

    def quad(self, a, b, c, d, slot):
        n = len(self.points)
        self.points.extend([a, b, c, d])
        w, h = (b - a).length, (d - a).length
        self.uv.extend([(0, 0), (w, 0), (w, h), (0, h)])
        self.faces.extend([(n, n + 1, n + 2), (n + 2, n + 3, n)])
        self.slots.extend([slot, slot])

    def post(self, origin, u, v, z, slot):
        bottom = [origin - u - v, origin + u - v, origin + u + v, origin - u + v]
        for i, point in enumerate(bottom):
            previous = bottom[i - 1]
            self.quad(previous, point, point + z, previous + z, slot)
        self.quad(*(p + z for p in bottom), slot)

    def finish(self, group, name, materials):
        mesh(group, name, self.points, self.faces, self.uv, materials, self.slots)


def rails(world, group, materials):
    geometry = Batch()
    up = Vector((0, 0, 1))
    for rail in json.loads((PUBLIC / "rails.json").read_text()):
        if rail["type"] == "Other":
            if rail["side"] < 0:
                rail["end"] = 269
            else:
                rail.update(start=275, end=289, type="W-Beam Guardrail")
        length = rail["end"] - rail["start"]
        step_count = max(1, ceil(length / (2.16 if rail["type"] == "Concrete" else 1.9)))
        s = np.linspace(rail["start"], rail["end"], step_count * 3 + 1)
        centers = world.at(s)
        across = right(normalize(np.gradient(centers[:, :2], axis=0))) * rail["side"]
        offsets = np.full(len(centers), 4.11)
        if "offsets" in rail:
            offsets = np.maximum(offsets, np.interp(s, *np.asarray(rail["offsets"]).T))
        centers[:, :2] += across * offsets[:, None]
        centers[:, 2] += np.interp(s, world.s, world.bank) * rail["side"] * offsets
        flared = offsets > 4.5
        centers[flared, 2] = world.ground(centers[flared, :2] - across[flared] * 0.5) + 0.18
        concrete = rail["type"] != "W-Beam Guardrail"
        if concrete:
            profile = [(0, -0.34), (0, 0.40), (0.07, 0.60), (0.36, 0.60), (0.36, -0.34)]
        else:
            profile = [
                (0, 0.63),
                (-0.075, 0.57),
                (-0.075, 0.52),
                (0, 0.47),
                (-0.075, 0.42),
                (-0.075, 0.37),
                (0, 0.31),
            ]
        last = None
        for i, (center, delta) in enumerate(zip(centers, across)):
            dx = Vector((*delta, 0))
            root = Vector(center)
            positions = [root + u * dx + h * up for u, h in profile]
            if last:
                for k in range(1, len(profile)):
                    geometry.quad(
                        last[k - 1],
                        positions[k - 1],
                        positions[k],
                        last[k],
                        3 if rail["type"] == "Concrete" else int(concrete),
                    )
            if not concrete and i % 3 == 0:
                geometry.post(
                    root + dx * 0.1 - up * 0.45, dx * 0.1, up.cross(dx) * 0.075, up * 1.10, 2
                )
            if rail["type"] == "Concrete" and i % 3 == 0:
                for offset in (-0.066, 0.066):
                    pos = root + up * 0.449 - dx * 0.014 + up.cross(dx) * offset
                    geometry.post(pos, dx * 0.023, up.cross(dx) * 0.036, up * 0.07, 4)
            if not concrete and i % 6 == 0:
                geometry.post(
                    root - dx * 0.088 + up * 0.51, dx * 0.015, up.cross(dx) * 0.035, up * 0.055, 5
                )
            last = positions
    geometry.finish(
        group,
        "Guardrails and parapets",
        [
            materials["rust"],
            materials["rock"],
            materials["bark"],
            paint("Precast concrete", (0.37, 0.35, 0.32), 0.91),
            paint("Amber delineator", (0.97, 0.42, 0.024), 0.22),
            paint("Reflective tape", (0.80, 0.78, 0.71), 0.28),
        ],
    )


def signs(world, group):
    steel = paint("Galvanized post", (0.33, 0.29, 0.26), 0.57, 0.48)
    yellow = paint("Warning yellow", (0.86, 0.47, 0.018))
    cream = paint("White reflector", (0.74, 0.72, 0.65))
    black = paint("Sign lettering", (0.012, 0.012, 0.012))
    red = paint("Parking restriction", (0.42, 0.022, 0.011))
    up = Vector((0, 0, 1))
    geometry = Batch()
    for panel in json.loads((PUBLIC / "signs.json").read_text()):
        code = panel["code"]
        if not (code.startswith(("R2-1", "R7", "W13-")) or code in ("W1-8", "W1-1L", "W1-1R")):
            continue
        center = np.array((panel["x"], -panel["z"]))
        distance, i = world.tree.query(center)
        side = np.sign(np.dot(center - world.xyz[i, :2], world.across[i]))
        xy = world.xyz[i, :2] + world.across[i] * side * np.clip(distance, 4.52, 7.6)
        base = Vector((*xy, max(world.ground(xy[None, :])[0], world.xyz[i, 2] - 0.03)))
        dx, dy = world.axis[i]
        face = {"North": -dy, "South": dy, "East": -dx, "West": dx}.get(panel["face"], side)
        direction = -1 if face < 0 else 1
        outward = Vector((-dx, -dy, 0)) * direction
        horizontal = up.cross(outward)
        w, h = panel["w"] * 0.0254, panel["h"] * 0.0254
        low = code.startswith("W13")
        height = 1.18 if low else 1.14 if code == "W1-8" else 1.96
        # Some advisory speed panels have no matching warning sign record.
        geometry.post(
            base - up,
            horizontal * (0.024 if low else 0.025),
            outward * (0.019 if low else 0.020),
            up * (height + h * 0.42 + 1),
            0,
        )
        front = base + up * height + outward * 0.03
        a, b = horizontal * (w / 2), up * (h / 2)
        if code in ("W1-1L", "W1-1R"):
            u, v = a * 1.41, b * 1.41
            geometry.quad(front - u, front - v, front + u, front + v, 1)
            origin = front + outward * 0.003
            u *= 1 if code.endswith("R") else -1
            for vertices in (
                [(-0.28, -0.56), (-0.09, -0.56), (-0.09, 0.21), (-0.28, 0.21)],
                [(-0.10, 0.02), (0.17, 0.02), (0.17, 0.21), (-0.10, 0.21)],
                [(0.15, -0.13), (0.55, 0.10), (0.55, 0.13), (0.15, 0.36)],
            ):
                geometry.quad(*(origin + u * x + v * y for x, y in vertices), 3)
            continue
        geometry.quad(
            front - a - b,
            front + a - b,
            front + a + b,
            front - a + b,
            1 if code.startswith("W") else 2,
        )
        if code == "W1-8":
            ahead = world.axis[np.clip(i + direction * 16, 0, len(world.axis) - 1)]
            turn = 1 if np.dot(ahead, world.across[i]) > 0 else -1
            front += outward * 0.002
            tip = front + a * turn * 0.96
            mid = front + a * turn * 0.12
            for sign in (-1, 1):
                geometry.quad(
                    tip,
                    mid,
                    front - a * turn * 0.92 + b * sign,
                    front - a * turn * 0.08 + b * sign,
                    3,
                )
            continue
        lines = (
            "NO\nPARKING\nANY TIME"
            if code.startswith("R7")
            else f"{code[-2:]}\nMPH"
            if low
            else f"SPEED\nLIMIT\n{code[-2:]}"
        )
        text = bpy.data.curves.new(code, "FONT")
        text.body = lines
        text.align_x = text.align_y = "CENTER"
        text.size = w * (0.19 if code.startswith("R7") else 0.34 if low else 0.29)
        text.materials.append(red if code.startswith("R7") else black)
        item = bpy.data.objects.new(code, text)
        item.location = front + outward * 0.002
        item.rotation_euler = Matrix((horizontal, up, outward)).transposed().to_euler()
        group.objects.link(item)
    geometry.finish(group, "Roadside panels", [steel, yellow, cream, black])


def houses(group, materials):
    root = Path(__file__).resolve().parents[2]
    subprocess.run(["node", "scripts/flagstaff/blender-houses.mjs"], cwd=root, check=True)
    parts = json.loads((root / "build/flagstaff/blender-houses.json").read_text())
    for part in parts:
        g = Graph("Gregory Canyon")
        color = g.node("Attribute", attribute_name="Paint")["Color"]
        shade = g.node(
            "BsdfPrincipled",
            {"Base Color": color, "Roughness": part["roughness"], "Metallic": part["metalness"]},
        )[0]
        mat = materials[part["surface"]] if "surface" in part else g.finish(shade)
        xyz = np.array(part["xyz"]).reshape(-1, 3)[:, [0, 2, 1]] * (1, -1, 1)
        faces = np.array(part["faces"]).reshape(-1, 3)
        uv = np.array(part["uv"]).reshape(-1, 2)
        item = mesh(
            group,
            part["name"],
            xyz,
            faces,
            uv * (SETS[part["surface"]][1] if "surface" in part else 1),
            [mat],
        )
        rgb = np.array(part["rgb"]).reshape(-1, 3)
        rgba = np.column_stack((rgb, np.ones(len(rgb))))
        paint = item.data.color_attributes.new("Paint", "FLOAT_COLOR", "POINT")
        paint.data.foreach_set("color", rgba.astype("f").ravel())


def trailheads(world, group, materials):
    """Native signs with drilled bolts, edge trim and editable lettering."""
    timber = materials["timber"]
    cream = paint("Trailhead type", (0.88, 0.82, 0.67))
    panel = paint("Park brown", (0.072, 0.028, 0.017))
    edge = paint("Enamel border", (0.49, 0.41, 0.26))
    bolts = paint("Recessed fasteners", (0.29, 0.26, 0.22), 0.4, 0.64)
    badge = paint("Open space green", (0.085, 0.23, 0.084))
    reflective = paint("Regulatory sign", (0.75, 0.74, 0.68))
    black = paint("Panel lettering", (0.019, 0.019, 0.016))
    geometry = Batch()
    up = Vector((0, 0, 1))
    font = bpy.data.fonts.load(str(PUBLIC.parents[1] / "assets/fonts/schibsted-grotesk-600.ttf"))

    def face(point, horizontal, outward, label, size, material, italic=False):
        text = bpy.data.curves.new(label, "FONT")
        text.body = label
        text.font = font
        text.align_x = text.align_y = "CENTER"
        text.size = size
        text.extrude = 0.0006
        text.shear = 0.21 if italic else 0
        text.materials.append(material)
        item = bpy.data.objects.new(label, text)
        item.location = point
        item.rotation_euler = Matrix((horizontal, up, outward)).transposed().to_euler()
        group.objects.link(item)

    def disc(origin, horizontal, outward, radius, slot):
        # Short cylindrical ferrules set slightly proud of the backplate.
        points = [
            origin + radius * (cos(i * pi / 8) * horizontal + sin(i * pi / 8) * up)
            for i in range(16)
        ]
        for i in range(8):
            j = 2 * i
            geometry.quad(origin, points[j], points[j + 1], points[(j + 2) % 16], slot)
        for i, a in enumerate(points):
            b = points[i - 1]
            geometry.quad(a, b, b - outward * 0.004, a - outward * 0.004, slot)

    for walker in (False, True):
        if walker:
            xy = np.array([-3834.46, -7334.95])
            outward = Vector((sin(0.22), cos(0.22), 0))
            width, height, bottom = 1.20, 0.70, 0.92
        else:
            s = 270.5
            xy = world.at(s)[:2] - 6.4 * world.across[np.searchsorted(world.s, s)]
            outward = Vector((*(world.at(s - 14)[:2] - xy), 0)).normalized()
            width, height, bottom = 2, 0.75, 1.2
        root = Vector((*xy, world.ground(xy[None])[0]))
        horizontal = up.cross(outward)
        for shift in [0] if walker else [-0.72, 0.72]:
            base = root + horizontal * shift - up * 0.4 - outward * 0.13
            geometry.post(
                base,
                horizontal * (0.23 if walker else 0.07),
                outward * 0.08,
                up * (bottom + height + 0.38),
                0,
            )
        geometry.post(root + up * bottom, horizontal * (width / 2), outward * 0.053, up * height, 1)
        pos = root + up * (bottom + height / 2) + outward * 0.056
        for sign in [-1, 1]:
            u = 0.482 * width * sign
            v = (0.5 * height - 0.022) * sign
            geometry.post(
                pos + up * v, horizontal * (0.482 * width), up * 0.004, outward * 0.001, 2
            )
            geometry.post(
                pos + horizontal * u,
                horizontal * 0.004,
                up * (0.5 * height - 0.022),
                outward * 0.001,
                2,
            )
            for h in [-1, 1]:
                disc(
                    pos
                    + up * (0.5 * height - 0.054) * h
                    + horizontal * sign * (0.19 if walker else 0.72)
                    + outward * 0.005,
                    horizontal,
                    outward,
                    0.012,
                    3,
                )
        lines = (
            [
                ("Walker Ranch", 0.207, 0.19, 0),
                ("Loop", 0.172, 0.02, 0),
                ("T R A I L H E A D", 0.089, -0.126, 0),
                ("Boulder County Parks and Open Space", 0.05, -0.26, 0.083),
            ]
            if walker
            else [("Gregory Canyon", 0.199, 0, 0)]
        )
        for label, size, v, u in lines:
            face(
                pos + up * v + horizontal * u,
                horizontal,
                outward,
                label,
                size,
                cream,
                walker and v >= 0,
            )
        if walker:
            center = pos - horizontal * 0.464 - up * 0.246
            disc(center, horizontal, outward, 0.062, 2)
            disc(center + outward * 0.001, horizontal, outward, 0.057, 4)
            for u, height in [(-0.012, 0.021), (0.012, 0.01)]:
                axis = center + horizontal * u + outward * 0.003
                for side in (-1, 1):
                    a = axis + up * height
                    b = axis + horizontal * 0.027 * side - up * 0.014
                    geometry.quad(a, b, b - up * 0.007, a - up * 0.007, 5)

    utility = json.loads((PUBLIC.parents[1] / "build/flagstaff/blender-utilities.json").read_text())
    for board in utility["boards"]:
        x, y, z = board["position"]
        pos = Vector((x, -z, y))
        outward = Vector((sin(board["angle"]), -cos(board["angle"]), 0))
        horizontal = up.cross(outward)
        geometry.post(
            pos - up * 0.35,
            horizontal * 0.35,
            outward * 0.012,
            up * 0.70,
            6 if board["stop"] else 4,
        )
        face(
            pos + outward * 0.014,
            horizontal,
            outward,
            "STOP" if board["stop"] else "P",
            0.17 if board["stop"] else 0.43,
            cream,
        )

    # The separate visitor notice on a galvanized post beside the overhead line.
    xy = np.array([-3827.75, -7334.81])
    root = Vector((*xy, world.ground(xy[None])[0]))
    outward = Vector((-sin(0.36), cos(0.36), 0))
    horizontal = up.cross(outward)
    center = root + up * 1.42 + outward * 0.032
    geometry.post(
        root - up * 0.38 - outward * 0.019, horizontal * 0.037, outward * 0.038, up * 2.24, 3
    )
    geometry.post(center - up * 0.58, horizontal * 0.395, outward * 0.009, up * 1.16, 7)
    center += outward * 0.010
    for side in (-1, 1):
        geometry.post(center + up * 0.554 * side, horizontal * 0.37, up * 0.003, outward * 0.001, 6)
        geometry.post(
            center + horizontal * 0.37 * side, up * 0.554, horizontal * 0.003, outward * 0.001, 6
        )
        disc(center + up * 0.524 * side + outward * 0.006, horizontal, outward, 0.010, 3)
    red = paint("Notice red", (0.42, 0.038, 0.021))
    for row, lines in enumerate(
        (
            ("AREA CLOSED", "AT SUNSET", "OPENS AT SUNRISE"),
            ("PARKING IN", "DESIGNATED", "SPACES ONLY"),
            ("DOGS MUST BE", "ON LEASH"),
        )
    ):
        row_center = center + up * (0.438 - row * 0.365)
        if row:
            geometry.post(
                row_center + up * 0.08, horizontal * 0.321, up * 0.0025, outward * 0.001, 6
            )
        for i, line in enumerate(lines):
            face(
                row_center - up * (i * 0.081) + outward * 0.003,
                horizontal,
                outward,
                line,
                0.067 if len(line) > 13 else 0.079,
                red,
            )

    geometry.finish(
        group,
        "Trailhead panels",
        [
            timber,
            panel,
            edge,
            bolts,
            badge,
            cream,
            paint("Stop red", (0.45, 0.022, 0.018)),
            reflective,
            black,
        ],
    )
    curve = bpy.data.curves.new("Distribution cables", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.011
    curve.bevel_resolution = 1
    curve.materials.append(paint("Weathered aluminium", (0.061, 0.062, 0.058), 0.59, 0.3))
    for line in utility["cables"]:
        spline = curve.splines.new("POLY")
        spline.points.add(len(line) - 1)
        for point, (x, y, z) in zip(spline.points, line):
            point.co = (x, -z, y, 1)
    group.objects.link(bpy.data.objects.new("Distribution cables", curve))
