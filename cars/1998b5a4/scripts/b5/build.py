"""Run from repository root after pnpm install:
uv run --python 3.11 --with 'numpy<2' --with bpy==4.5.4 --with embreex python scripts/b5/build.py
"""

import argparse
import importlib
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy
from mathutils import Vector


def studio():
    from parts import cyl, mat

    scene = bpy.context.scene
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.17, 0.19, 0.24)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 64
    scene.cycles.use_denoising = True
    cyl(
        "Showroom floor",
        (0, 0, -0.023),
        28,
        0.04,
        mat("Concrete", "#58595c", 0.12, 0.31),
        segments=96,
    )
    for pos, size, width, power in [
        ((-2, -2, 4), 5, 1.5, 245),
        ((1, 3, 3), 6, 0.65, 390),
        ((-5, 0, 2.2), 3, 1, 150),
        ((2, -3, 1.7), 3, 0.6, 100),
    ]:
        light = bpy.data.lights.new("Softbox", "AREA")
        light.shape = "RECTANGLE"
        light.energy = power
        light.size, light.size_y = size, width
        obj = bpy.data.objects.new("Softbox", light)
        bpy.context.collection.objects.link(obj)
        obj.location = pos
        obj.rotation_euler = (-Vector(pos)).to_track_quat("-Z", "Y").to_euler()
    camera = bpy.data.objects.new("Showroom", bpy.data.cameras.new("Showroom"))
    bpy.context.collection.objects.link(camera)
    camera.location = (-6.7, -5.8, 2.15)
    camera.rotation_euler = (
        (Vector((0, 0, 0.65)) - camera.location).to_track_quat("-Z", "Y").to_euler()
    )
    camera.data.lens = 56
    scene.camera = camera


def collection(name):
    layer = bpy.context.view_layer
    container = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(container)
    layer.active_layer_collection = layer.layer_collection.children[name]


def movable_panels():
    """Retain the vent glass and removable tag when batching for the viewer."""
    from parts import group

    panel = group("Sunroof")
    for name in ("Sliding glass sunroof", "Sunroof seal", "Tinted roof panel"):
        bpy.data.objects[name].parent = panel
    for part in list(bpy.data.objects):
        if part.name.startswith("Front door glass"):
            part.parent = group("FrontWindows")
        elif part.name.startswith("Rear glass"):
            part.parent = group("RearWindows")
    plate = bpy.data.objects["Front plate"]
    tag = group("FrontRegistration", plate)
    for part in list(plate.children):
        if part != tag and not part.name.startswith(("Frame", "Plate", "berg")):
            part.parent = tag


def export(folder, preview, destination="public/b5/a4.glb"):
    source = folder / "a4.gltf"
    bpy.ops.export_scene.gltf(
        filepath=str(source),
        export_format="GLTF_SEPARATE",
        export_animations=False,
        export_apply=True,
    )
    document = json.loads(source.read_text())
    # Retain independent parts in the .blend, batch static surfaces for WebGL.
    for node in document["nodes"]:
        if node.get("name") not in (
            "Hood",
            "WheelFL",
            "WheelFR",
            "WheelRL",
            "WheelRR",
            "BonnetStrut",
            "Sunroof",
            "FrontWindows",
            "RearWindows",
            "FrontRegistration",
            "Cabin",
            "Powertrain",
        ):
            node.pop("name", None)
    for item in document["meshes"]:
        item.pop("name", None)
    source.write_text(json.dumps(document))
    if not preview:
        from occlusion import bake

        source = bake(source)
    subprocess.run(
        [
            "node_modules/.bin/gltfpack",
            "-i",
            source,
            "-o",
            destination,
            "-cc",
            "-kn",
            "-km",
            "-vp",
            "16",
            "-vn",
            "12",
        ],
        check=True,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview", action="store_true")
    parser.add_argument(
        "sections", nargs="*", default=["body", "fascia", "interior", "wheels", "engine"]
    )
    args = parser.parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    for section in args.sections:
        collection(section.title())
        importlib.import_module(section).build()
        print(section, len(bpy.data.objects), flush=True)
    if {"body", "fascia"}.intersection(args.sections):
        from body import fit_shoulders, taper_quarters

        bpy.context.view_layer.update()
        for section in ("body", "fascia", "interior"):
            if section in args.sections:
                taper_quarters(bpy.data.collections[section.title()])
        for section in ("body", "fascia", "interior", "engine"):
            if section in args.sections:
                fit_shoulders(bpy.data.collections[section.title()])
    if {"body", "interior", "fascia"}.issubset(args.sections):
        movable_panels()
    with TemporaryDirectory() as temp:
        export(Path(temp), args.preview)
    if not args.preview:
        collection("Studio")
        studio()
        hood = bpy.data.objects.get("Hood")
        if hood:
            hinge = Vector((-0.87, 0, 0.905))
            for part in hood.children:
                part.location -= hinge
            hood.location = hinge
        support = bpy.data.objects.get("BonnetStrut")
        if support:
            for part in support.children:
                part.hide_render = True
                part.hide_viewport = True
        bpy.data.texts.new("Body reference").write(Path("public/b5/credits.txt").read_text())
        bpy.ops.wm.save_as_mainfile(filepath=str(Path("assets/B5.blend").resolve()), compress=True)


if __name__ == "__main__":
    main()
