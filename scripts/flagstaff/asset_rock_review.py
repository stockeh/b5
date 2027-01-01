# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.4", "numpy==1.26.4", "scipy==1.17.1", "pillow"]
# ///
"""Render rock libraries in Cycles and score them against the dense sculpts.

    uv run scripts/flagstaff/asset_rock_review.py out.png rocks.glb [--mode baked|clay|ao|dense|lod]
    uv run scripts/flagstaff/asset_rock_review.py score.json rocks.glb --mode score
"""
import argparse
import json
import struct
from math import radians
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "build/flagstaff/assets"


def read_glb(path):
    b = Path(path).read_bytes()
    n = struct.unpack_from("<I", b, 12)[0]
    doc = json.loads(b[20:20 + n])
    blob = b[28 + n:]

    def acc(i):
        a = doc["accessors"][i]
        bv = doc["bufferViews"][a["bufferView"]]
        dt = {5126: "<f4", 5123: "<u2", 5121: "u1", 5125: "<u4"}[a["componentType"]]
        k = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
        x = np.frombuffer(blob, dt, a["count"] * k, bv.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, k)
        return x / np.iinfo(dt).max if a.get("normalized") else x.astype("f8") if dt == "<f4" else x.astype("i4")

    out = []
    for node in sorted(doc["nodes"], key=lambda q: q["name"]):
        p = doc["meshes"][node["mesh"]]["primitives"][0]
        at = p["attributes"]
        out.append((acc(at["POSITION"]), acc(at["NORMAL"]), acc(at["COLOR_0"])[:, 0], acc(p["indices"]).reshape(-1, 3),
                    np.array(node.get("extras", {}).get("lod", []), "i4").reshape(-1, 3)))
    return out


def to_blender(v):
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)


def add(name, v, f, n=None, ao=None, mat=None, x=0.):
    me = bpy.data.meshes.new(name)
    me.from_pydata(to_blender(v).tolist(), [], f.tolist())
    me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    if n is not None:
        me.normals_split_custom_set_from_vertices(to_blender(n).tolist())
    attr = me.color_attributes.new("ao", "FLOAT_COLOR", "POINT")
    c = np.ones((len(v), 4), "f4")
    if ao is not None:
        c[:, :3] = ao[:, None]
    attr.data.foreach_set("color", c.ravel())
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    ob.location.x = x
    ob.rotation_euler.z = radians(25)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def scene(w, h, samples):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        for d in prefs.get_devices_for_type("METAL"):
            d.use = d.type == "METAL"
        sc.cycles.device = "GPU"
    except TypeError:
        pass
    sc.cycles.samples = samples
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.view_settings.view_transform = "AgX"
    sc.world = bpy.data.worlds.new("w")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs[0].default_value = (.55, .65, .8, 1)
    sc.world.node_tree.nodes["Background"].inputs[1].default_value = .7
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy, sun.data.angle = 4, .03
    sun.rotation_euler = (radians(55), 0, radians(-50))
    sc.collection.objects.link(sun)
    return sc


def mat(name, colour, baked=False, emit=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*colour, 1)
    bsdf.inputs["Roughness"].default_value = .85
    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = "ao"
    if emit:
        e = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(vc.outputs[0], e.inputs[0])
        nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs[0])
    elif baked:
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        mix.inputs[0].default_value = 1
        mix.inputs[6].default_value = (*colour, 1)
        nt.links.new(vc.outputs[0], mix.inputs[7])
        nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return m


def camera(sc, loc, aim, scale):
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type, cam.data.ortho_scale = "ORTHO", scale
    cam.location = loc
    cam.rotation_euler = (Vector(aim) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    sc.collection.objects.link(cam)
    sc.camera = cam


def shoot(sc, path):
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def lineup(path, rocks, mode):
    sc = scene(1600, 900, 64)
    m = mat("stone", (.42, .36, .31), baked=mode == "baked", emit=mode == "ao")
    for i, r in enumerate(rocks):
        add(f"r{i}", *r, mat=m, x=(i - 1.5) * 1.45)
    if mode != "ao":
        g = bpy.data.meshes.new("g")
        g.from_pydata([(-20, -20, -.05), (20, -20, -.05), (20, 20, -.05), (-20, 20, -.05)], [], [(0, 1, 2, 3)])
        g.materials.append(mat("g", (.25, .22, .18)))
        sc.collection.objects.link(bpy.data.objects.new("g", g))
    camera(sc, (0, -8, 2.6), (0, 0, .25), 6.0)
    shoot(sc, path)


def score(rocks):
    """Silhouette IoU and shading error of each mesh against its dense sculpt."""
    from PIL import Image
    res = []
    sc = scene(256, 256, 16)
    sc.render.film_transparent = True
    sc.cycles.use_denoising = False
    m = mat("clay", (.6, .6, .6))
    camera(sc, (0, -5, .2), (0, 0, .2), 1.6)

    def grab(ob):
        imgs = []
        for k in range(6):
            ob.rotation_euler.z = k * 1.047
            shoot(sc, WORK / "tmp.png")
            imgs.append(np.asarray(Image.open(WORK / "tmp.png")).astype(float) / 255)
        bpy.data.objects.remove(ob)
        return np.stack(imgs)

    for i, (v, n, ao, f, lf) in enumerate(rocks):
        d = np.load(WORK / f"rock{i}.npz")
        ref = grab(add("ref", d["hv"], d["hf"], mat=m))
        row = {}
        for name, faces in (("near", f), ("lod", lf)):
            if not len(faces):
                continue
            img = grab(add("t", v, faces, n, mat=m))
            A, B = ref[..., 3] > .5, img[..., 3] > .5
            both = A & B
            row[name] = {"tris": len(faces), "iou": round(float((A & B).sum() / (A | B).sum()), 4),
                         "shade_rmse": round(float(np.sqrt(((ref[..., 0] - img[..., 0])[both] ** 2).mean())), 4)}
        res.append(row)
        print("SCORE", i, row, flush=True)
    return res


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("glb")
    ap.add_argument("--mode", default="baked", choices=["baked", "clay", "ao", "dense", "lod", "score"])
    a = ap.parse_args()
    rocks = read_glb(a.glb)
    if a.mode == "score":
        Path(a.out).write_text(json.dumps(score(rocks), indent=1))
    elif a.mode == "dense":
        lineup(a.out, [(np.load(WORK / f"rock{i}.npz")["hv"], np.load(WORK / f"rock{i}.npz")["hf"]) for i in range(4)], "clay")
    elif a.mode == "lod":
        lineup(a.out, [(v, lf, n, ao) for v, n, ao, f, lf in rocks], "baked")
    else:
        lineup(a.out, [(v, f, n, ao) for v, n, ao, f, lf in rocks], a.mode)
