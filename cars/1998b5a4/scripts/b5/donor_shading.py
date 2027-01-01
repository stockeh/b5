"""Short-range occlusion for the switchable B5, preserving UVs and named parts."""

import json
from pathlib import Path

import numpy as np
from mathutils import Matrix, Quaternion, Vector
from occlusion import trace


def contacts(path: Path):
    doc = json.loads(path.read_text())
    buffer = path.parent / doc["buffers"][0]["uri"]
    data = buffer.read_bytes()

    def read(index):
        accessor = doc["accessors"][index]
        view = doc["bufferViews"][accessor["bufferView"]]
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        size = 3 if accessor["type"] == "VEC3" else 1
        return np.frombuffer(
            data,
            {5126: "f", 5125: "I", 5123: "H", 5121: "B"}[accessor["componentType"]],
            size * accessor["count"],
            start,
        ).reshape(-1, 3)

    jobs = []
    seen = set()
    triangles = []

    def walk(index, transform, assembly=""):
        node = doc["nodes"][index]
        x, y, z, w = node.get("rotation", (0, 0, 0, 1))
        matrix = transform @ Matrix.LocRotScale(
            Vector(node.get("translation", (0, 0, 0))),
            Quaternion((w, x, y, z)),
            Vector(node.get("scale", (1, 1, 1))),
        )
        part = node.get("name", assembly)
        for child in node.get("children", []):
            walk(child, matrix, part)
        if (
            "mesh" not in node
            or part.startswith(("S4", "Sticker"))
            or part in ("Hood", "BonnetStrut")
        ):
            return
        world = np.array(matrix, "f")
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            material = doc["materials"][primitive["material"]]
            if material.get("alphaMode") == "BLEND":
                continue
            attrs = primitive["attributes"]
            p = read(attrs["POSITION"]) @ world[:3, :3].T + world[:3, 3]
            triangles.append(p[read(primitive["indices"])])
            if id(primitive) in seen or "COLOR_0" in attrs:
                continue
            seen.add(id(primitive))
            # Keep the exposed hub bright after the inspection wheel comes off.
            if (
                part == "A4Rolling"
                or part == "Powertrain"
                or "silver" in material["name"]
            ):
                continue
            n = read(attrs["NORMAL"]) @ np.linalg.inv(world[:3, :3])
            n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-8)
            jobs.append((p, n, attrs, material["name"]))

    for root in doc["scenes"][0]["nodes"]:
        walk(root, Matrix.Identity(4))
    pos, normals = [np.concatenate(seq) for seq in list(zip(*jobs))[:2]]
    print("Contact pass", len(pos), "vertices", len(triangles), "occluders", flush=True)
    shade = trace(triangles, pos, normals)
    # Trace the trim and mats at cabin scale. The dash and seats screen the
    # footwells, but light can still enter through the transparent panes.
    # Keep this separate from contact colour so sunlight stays dynamic.
    finishes = {
        "B5 mottled", "B5 bump_plastic", "B5 blue inlay", "B5 cloth",
        "B5 vent graphite", "B5 headliner",
        "A4 all-weather rubber", "A4 raised ribs", "A4 mat lettering",
    }
    cabin = np.concatenate([np.full(len(p), name in finishes) for p, _, _, name in jobs])
    ambient = np.ones(len(pos), "f")
    if cabin.any():
        visibility = trace(triangles, pos[cabin], normals[cabin], reach=0.90)
        # Leave some diffuse bounce from the light upholstery in deep recesses.
        ambient[cabin] = 0.32 + 0.68 * visibility
    i = 0
    with buffer.open("ab") as out:
        out.write(bytes(-len(data) % 4))
        for points, directions, attrs, name in jobs:
            n = len(points)
            vertices = slice(i, i + n)
            factor = shade[vertices]
            i += n
            # Broad triangles on the donor panels share corners with bevels.
            # Limit the darkening that can bleed onto the middle of a panel.
            strength = 0.32 if name in ("A4 bumper", "B5 body", "Pearl white") else 0.72
            # Thin printed layers share the tag's return. Sampling the four
            # hidden corners as the whole enamel face would darken its centre.
            if name.startswith(
                ("Beaded enamel", "Printed forest", "Granite ", "Pressed ", "State ink")
            ):
                strength = 0.095
            if name.startswith("Tire"):
                strength = 0.94
            rgba = np.full((n, 4), 255, "B")
            rgba[:, :3] = np.rint((1 - strength + strength * factor[:, None]) * 255)
            rgba[:, 3] = np.rint(ambient[vertices] * 255)
            if name == "B5 body":
                from donor_flank import shade_grips

                # Do not stretch the contact shadow from the lever and
                # rubbing strip over the long triangles on the door skin.
                x, z, y = points.T
                doors = (
                    (x > -0.91) & (x < 1.095) & (abs(y) > 0.795)
                    & (z > 0.304) & (z < 0.848)
                    & (abs(directions[:, 2]) > 0.965)
                )
                rgba[doors, :3] = np.maximum(rgba[doors, :3], 251)
                shade_grips(points, rgba)
            attrs["COLOR_0"] = len(doc["accessors"])
            doc["accessors"].append(
                {
                    "bufferView": len(doc["bufferViews"]),
                    "componentType": 5121,
                    "normalized": True,
                    "count": n,
                    "type": "VEC4",
                }
            )
            doc["bufferViews"].append(
                {
                    "buffer": 0,
                    "byteOffset": out.tell(),
                    "byteLength": rgba.nbytes,
                    "target": 34962,
                }
            )
            out.write(rgba.tobytes())
        doc["buffers"][0]["byteLength"] = out.tell()
    path.write_text(json.dumps(doc))
