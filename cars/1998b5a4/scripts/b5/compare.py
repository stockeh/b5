"""Compare body station readings with the original, hub-aligned scan.

Run from the repository root after quattro.py. Pass an optional before .blend
and current .blend, in that order, to check the protected parts and deltas.
"""

import argparse
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

# Rectangles in longitudinal and lateral (or vertical) metres. Exclude
# mirrors, running gear, bumper attachments and the model-specific trunk face.
FIELDS = [
    ("Hood and wings", False, -1.89, -1.08, 0, 0.75),
    ("Windshield", False, -0.96, -0.26, 0, 0.51),
    ("Roof", False, -0.15, 0.84, 0, 0.55),
    ("Rear glass", False, 1.01, 1.69, 0, 0.51),
    ("Front shoulders", True, -1.68, -0.94, 0.69, 0.76),
    ("Door skins", True, -0.77, 0.77, 0.33, 0.87),
    ("Side windows", True, -0.28, 0.87, 0.94, 1.21),
    ("Rear quarters", True, 1.13, 1.89, 0.68, 0.89),
]


def load(path):
    bpy.ops.wm.open_mainfile(filepath=str(path.resolve()), use_scripts=False, load_ui=False)
    bpy.context.view_layer.update()


def raw(path):
    load(path)
    bpy.context.window.view_layer = bpy.context.scene.view_layers["02  Quattro scan"]
    bpy.context.view_layer.update()
    obj = bpy.data.objects["Quattro • aligned scan"]
    return BVHTree.FromObject(obj, bpy.context.evaluated_depsgraph_get())


def panel_surface():
    vertices, faces = [], []
    for ob in bpy.data.collections["Body"].objects:
        if ob.type != "MESH" or not ob.name.startswith(
            (
                "Front wing",
                "Front door",
                "Rear door",
                "Quarter panel",
                "Boot lid",
                "Bonnet",
                "Windshield",
                "Heated rear glass",
                "Roof ",
                "Sliding glass",
                "Upper door frame",
                "A-pillar",
                "B-pillar",
                "C-pillar",
                "Rear glass",
                "Quarter bar",
                "Quarter glass",
                "Shoulder",
                "Lower glass seal",
            )
        ):
            continue
        offset = len(vertices)
        vertices.extend(ob.matrix_world @ v.co for v in ob.data.vertices)
        faces.extend(tuple(offset + i for i in poly.vertices) for poly in ob.data.polygons)
    return BVHTree.FromPolygons(vertices, faces)


def protected():
    objects = bpy.data.objects
    parts = {}
    for name in ["Left headlight", "Right headlight"] + [
        group + side for group in ("Wheel", "Brake") for side in ("FL", "FR", "RL", "RR")
    ]:
        coords = []
        for obj in sorted(objects[name].children_recursive, key=lambda ob: ob.name):
            if obj.type != "MESH":
                continue
            vertices = np.empty(3 * len(obj.data.vertices), dtype=np.float32)
            obj.data.vertices.foreach_get("co", vertices)
            matrix = np.array(obj.matrix_world)
            coords.append(vertices.reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3])
        parts[name] = np.concatenate(coords)
    for side in ("L", "R"):
        for pos in ("Front", "Rear"):
            ob = objects[f"{pos} wheel housing {side} rolled lip"]
            parts[f"{pos} arch {side}"] = np.array(
                [max((ob.matrix_world @ v.co).z for v in ob.data.vertices)]
            )
    return parts


def ray(tree, x, u, lateral, scan=False, sign=-1):
    # Same longitudinal shape key as the Blender body study, applied only to
    # the reference. Do not change the showroom wheel hubs or spring lengths.
    drop = 0.045 + 0.030 * (x + 1.35) / 2.61 if scan else 0
    if lateral:
        point = tree.ray_cast((x, 2 * sign, u + drop), (0, -sign, 0))[0]
        return sign * point.y if point and sign * point.y > 0.38 else np.nan
    point = tree.ray_cast((x, sign * u, 2), (0, 0, -1))[0]
    return point.z - drop if point and point.z > 0.60 else np.nan


def measure(ref, models):
    rows = []
    for label, side, a, b, c, d in FIELDS:
        stations = [
            (x, u) for x in np.arange(a, b + 1e-7, 0.025) for u in np.arange(c, d + 1e-7, 0.025)
        ]
        # Avoid bias from one-sided holes and noise in the photogrammetry.
        target = np.nanmedian(
            [
                [
                    ray(ref, x + dx, u + du, side, True, sign)
                    for sign in (-1, 1)
                    for dx in (-0.005, 0.0, 0.005)
                    for du in (-0.005, 0.0, 0.005)
                ]
                for x, u in stations
            ],
            axis=1,
        )
        fits = np.array([[ray(tree, x, u, side) for x, u in stations] for tree in models])
        keep = np.isfinite(target) & (np.isfinite(fits).all(axis=0))
        delta = 1000 * (fits[:, keep] - target[keep])
        mae = abs(delta).mean(axis=1)
        print(
            label,
            keep.sum(),
            "mean absolute error (mm)",
            mae.round(2),
            "bias",
            delta.mean(axis=1).round(2),
        )
        rows.append([label, int(keep.sum()), *mae.tolist()])
    return rows


def cross_sections(scan, models):
    """Transverse slices for the local comparison, measured in millimetres."""
    sections = []
    for label, x in [
        ("Front wheel", -1.35),
        ("Windshield", -0.45),
        ("Front door", 0.0),
        ("Rear door", 0.70),
        ("Rear wheel", 1.26),
        ("Rear quarter", 1.67),
    ]:
        data = []
        for tree in (scan, models[0], models[-1]):
            drop = 0.045 + 0.030 * (x + 1.35) / 2.61 if tree == scan else 0.0
            curve = []
            for angle in np.linspace(-0.32, np.pi + 0.32, 501):
                y, z = np.cos(angle), np.sin(angle)
                a = tree.ray_cast((x, 1.6 * y, 0.59 + drop + 1.6 * z), (0, -y, -z))[0]
                if a is None or a.y * y + (a.z - 0.59 - drop) * z <= 0:
                    curve.append(None)
                else:
                    curve.append([round(a.y * 1000, 1), round((a.z - drop) * 1000, 1)])
            data.append(curve)
        sections.append({"label": label, "x": x, "data": data})
    return sections


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scan", type=Path, default=Path("build/B5-Quattro.blend"))
    parser.add_argument("--output", type=Path, default=Path("build/B5-fit.json"))
    parser.add_argument("models", nargs="*", type=Path, default=[Path("assets/B5.blend")])
    args = parser.parse_args()
    ref = raw(args.scan)
    models = []
    baseline = {}
    changes = []
    for path in args.models:
        load(path)
        models.append(panel_surface())
        current = protected()
        if baseline:
            for name, points in current.items():
                if not np.array_equal(points, baseline[name]):
                    changes.append(name)
                    print(
                        "Changed",
                        name,
                        np.max(abs(points - baseline[name]))
                        if points.shape == baseline[name].shape
                        else "topology",
                    )
        else:
            baseline = current
    print("Arch heights", [p.item() for k, p in baseline.items() if "arch" in k])
    print("Protected vertices", sum(len(p) for k, p in baseline.items() if "arch" not in k))
    rows = measure(ref, models)
    counts = np.array([row[1] for row in rows])
    avg = np.average([row[2:] for row in rows], axis=0, weights=counts)
    print("Overall", counts.sum(), avg.round(2))
    args.output.write_text(
        json.dumps(rows + [["All samples", int(counts.sum()), *avg.tolist()]], indent=2) + "\n"
    )
    slices = args.output.with_name(args.output.stem + "-slices.json")
    slices.write_text(json.dumps(cross_sections(ref, models)) + "\n")
    if changes:
        raise RuntimeError(f"Protected geometry changed in {changes}")


if __name__ == "__main__":
    main()
