"""Bake contact shadows into the glTF vertex colors before quantization."""

import json
from collections import defaultdict
from math import cos, pi, sin, sqrt

import numpy as np
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene
from mathutils import Matrix, Quaternion, Vector


def trace(triangles, points, normals, *, reach=0.12):
    scene = EmbreeScene()
    geometry = TriangleMesh(scene, np.concatenate(triangles).astype("f"))
    # Two-sided panels can face inward. Integrate both hemispheres, then
    # take the more exposed face. By default only bake close contacts.
    front = np.zeros(len(points), "f")
    back = np.zeros_like(front)
    weight = np.zeros_like(front)
    count = 44
    for i in range(count):
        y = (i + 0.5) / count
        a = i * pi * (3 - sqrt(5))
        direction = np.array([cos(a) * sqrt(1 - y * y), y, sin(a) * sqrt(1 - y * y)], "f")
        alignment = normals @ direction
        weight += np.abs(alignment)
        for sign in (-1, 1):
            rays = np.broadcast_to(sign * direction, points.shape).copy()
            distance = scene.run(points + rays * 0.0014, rays, query="DISTANCE")
            shade = reach / (reach + 2.8 * distance)
            front += shade * np.maximum(0, sign * alignment)
            back += shade * np.maximum(0, -sign * alignment)
    del geometry
    occluded = np.minimum(front, back) / np.maximum(weight, 0.001)
    return np.clip(1 - 1.29 * occluded, 0.12, 1) ** 1.6


def bake(source):
    doc = json.loads(source.read_text())
    file = source.parent / doc["buffers"][0]["uri"]
    data = file.read_bytes()

    def read(index):
        accessor = doc["accessors"][index]
        view = doc["bufferViews"][accessor["bufferView"]]
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        dtype = {5126: "f", 5125: "I", 5123: "H", 5121: "B"}[accessor["componentType"]]
        return np.frombuffer(data, dtype, accessor["count"] * (3 if dtype == "f" else 1), offset)

    batches = defaultdict(list)

    def collect(index, parent, assembly="Body"):
        node = doc["nodes"][index]
        x, y, z, w = node.get("rotation", (0, 0, 0, 1))
        transform = parent @ Matrix.LocRotScale(
            Vector(node.get("translation", (0, 0, 0))),
            Quaternion((w, x, y, z)),
            Vector(node.get("scale", (1, 1, 1))),
        )
        assembly = node.get("name", assembly)
        for child in node.get("children", []):
            collect(child, transform, assembly)
        if "mesh" not in node:
            return
        matrix = np.array(transform, "f")
        for primitive in doc["meshes"][node["mesh"]]["primitives"]:
            attributes = primitive["attributes"]
            vertices = (
                read(attributes["POSITION"]).reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3]
            )
            normals = read(attributes["NORMAL"]).reshape(-1, 3) @ np.linalg.inv(matrix[:3, :3])
            normals /= np.maximum(1e-6, np.linalg.norm(normals, axis=1, keepdims=True))
            indices = read(primitive["indices"]).reshape(-1, 3).astype("I")
            if transform.is_negative:
                indices = indices[:, ::-1]
            batches[assembly, primitive["material"]].append((vertices, normals, indices))

    for root in doc["scenes"][0]["nodes"]:
        collect(root, Matrix.Identity(4))

    # Batch by movable assembly and finish. Store all coordinates in the same
    # frame so the contact shadows account for each neighbouring part.
    merged = {}
    triangles = []
    for key, pieces in batches.items():
        assembly, material = key
        offset = 0
        for vertices, _, indices in pieces:
            indices += offset
            offset += len(vertices)
        points, normals, faces = (np.concatenate(values) for values in zip(*pieces))
        merged[key] = points, normals, faces
        # Include the fixed interior and powertrain in the contact pass.
        # Wheels, plate and hood can move independently in inspection views.
        if assembly in {"Body", "Cabin", "Powertrain"} and (
            doc["materials"][material].get("alphaMode") != "BLEND"
        ):
            triangles.append(points[faces])

    positions, normals = (np.concatenate(values) for values in list(zip(*merged.values()))[:2])
    print("Baking", len(positions), "vertices", flush=True)
    shade = trace(triangles, positions, normals)
    doc.update(accessors=[], bufferViews=[], meshes=[], nodes=[], scenes=[{"nodes": []}], scene=0)
    assemblies = {}

    def write(array, kind, component=5126):
        accessor = {
            "bufferView": len(doc["bufferViews"]),
            "componentType": component,
            "count": len(array),
            "type": kind,
        }
        if component == 5121:
            accessor["normalized"] = True
        if kind == "VEC3":
            accessor.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        doc["accessors"].append(accessor)
        doc["bufferViews"].append(
            {"buffer": 0, "byteOffset": output.tell(), "byteLength": array.nbytes}
        )
        output.write(array.tobytes())
        return len(doc["accessors"]) - 1

    start = 0
    with file.open("wb") as output:
        for (assembly, material), (vertices, normals, faces) in merged.items():
            if assembly not in assemblies:
                index = len(doc["meshes"])
                assemblies[assembly] = []
                doc["nodes"].append({"name": assembly, "mesh": index})
                doc["meshes"].append({"primitives": assemblies[assembly]})
                doc["scenes"][0]["nodes"].append(index)
            count = len(vertices)
            factor = shade[start : start + count]
            finish = doc["materials"][material]
            if assembly.startswith("Wheel"):
                depth = np.clip((0.862 - np.abs(vertices[:, 2])) / 0.15, 0, 1)
                factor *= 1 - 0.85 * depth
                # The tread sits inside the dark liner, even when the sun
                # strikes the exposed sidewall at the lower edge of the arch.
                if finish["name"].startswith("Tire"):
                    top = 0.62 if assembly.startswith("WheelF") else 0.59
                    t = np.clip((vertices[:, 1] - top + 0.12) / 0.12, 0, 1)
                    factor *= 1 - 0.88 * t * t * (3 - 2 * t)
            if finish["name"] == "Pearl white":
                factor = 0.80 + 0.20 * factor
            if finish["name"] in (
                "Deep blue carpet",
                "Velour floor mats",
                "Ivory Nappa",
                "Ivory piping",
            ):
                factor *= 0.25 + 0.55 * np.clip(vertices[:, 1], 0, 1)
            attributes = {"POSITION": write(vertices, "VEC3"), "NORMAL": write(normals, "VEC3")}
            if finish.get("alphaMode") != "BLEND":
                colors = np.full((count, 4), 255, "B")
                colors[:, :3] = (factor[:, None] * 255).round()
                attributes["COLOR_0"] = write(colors, "VEC4", 5121)
            start += count
            assemblies[assembly].append(
                {
                    "attributes": attributes,
                    "indices": write(faces.ravel(), "SCALAR", 5125),
                    "material": material,
                }
            )
        doc["buffers"][0]["byteLength"] = output.tell()
    source.write_text(json.dumps(doc))
    return source
