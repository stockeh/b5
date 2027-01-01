# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.4", "numpy==1.26.4", "scipy==1.17.1"]
# ///
"""Open the packed default scene and verify it against the reference poses.

    uv run scripts/flagstaff/blender_verify.py --wet 33

Checks the animation against the derived alignment, not the original
location uncertainty of the video. The optional render does not save changes.
"""

import argparse
import json

import bpy
import numpy as np
from blender_land import PUBLIC, World, normalize, right
from blender_timeline import observations, view_directions
from mathutils import Vector

OUTPUT = PUBLIC.parents[1] / "build" / "flagstaff"


def verify():
    bpy.ops.wm.open_mainfile(filepath=str(OUTPUT / "Flagstaff.blend"))
    scene = bpy.context.scene
    images = [img for img in bpy.data.images if img.type == "IMAGE"]
    missing = [img.name for img in images if not img.packed_file]
    fonts = [f for f in bpy.data.fonts if f.filepath and not f.filepath.startswith("<")]
    missing += [f.name for f in fonts if not f.packed_file]
    if missing:
        raise ValueError(f"Missing packed assets {missing}")
    world = World()
    stations = observations()
    stored = json.loads(bpy.data.texts["Matched video observations.json"].as_string())
    if stored != stations:
        raise ValueError("Scene built against an outdated station set")
    assert scene.frame_end == len(scene.timeline_markers) == len(stations)
    path = scene.camera.animation_data.action.fcurves[0].keyframe_points
    print(len(stations), "stations,", len(path), "camera keys,", len(images), "packed textures")
    distance = np.array([station["s"] for station in stations])
    pose = world.at(distance)
    tangent = normalize((world.at(distance + 1) - world.at(distance - 1))[:, :2])
    fade = np.clip((197 - distance) / 77, 0, 1)
    lane = 1.52 - 0.51 * fade**2 * (3 - 2 * fade)
    pose[:, :2] += right(tangent) * lane[:, None]
    pose[:, 2] += 1.52 + lane * np.interp(distance, world.s, world.bank)
    actual, forward = [], []
    for frame in range(1, len(stations) + 1):
        scene.frame_set(frame)
        actual.append(tuple(scene.camera.location))
        forward.append(tuple(scene.camera.rotation_quaternion @ Vector((0, 0, -1))))
    error = np.max(np.linalg.norm(pose - np.array(actual), axis=1))
    print("Max camera deviation from derived lane trajectory (m)", error)
    if error > 0.005:
        raise ValueError("Reference frame drift")
    times = np.array([row["seconds"] for row in stations])
    expected = normalize(view_directions(world, distance, times))
    error = np.degrees(
        np.arccos(np.clip((normalize(np.array(forward)) * expected).sum(axis=1), -1, 1))
    ).max()
    print("Max gaze deviation in degrees", error, "packed fonts", len(fonts))
    if error > 0.001:
        raise ValueError("Reference orientation drift")
    for name in (
        "Lidar canopy",
        "Roadside talus",
        "Winter grass",
        "Shoulder gravel",
        "Gregory Creek",
        "Winter aspens",
        "Leafless scrub",
        "Frosted pasture",
    ):
        count = len(bpy.data.objects[name].data.vertices)
        assert count > 0
        print(name, count)
    return scene


def wet(scene, frame):
    assert scene.frame_start <= frame <= scene.frame_end
    scene.frame_set(frame)
    controls = bpy.data.materials["Asphalt"].node_tree.nodes
    rain = next(n for n in controls if n.label.startswith("Wetness"))
    rain.outputs[0].default_value = 0.82
    scene.render.resolution_x = 1080
    scene.render.resolution_y = 608
    scene.render.threads = 6
    scene.cycles.samples = 12
    scene.render.filepath = str(OUTPUT / "cycles" / f"wet-{frame:03d}.png")
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wet", type=int, help="Render an optional rain comparison at this station"
    )
    args = parser.parse_args()
    scene = verify()
    if args.wet is not None:
        wet(scene, args.wet)
