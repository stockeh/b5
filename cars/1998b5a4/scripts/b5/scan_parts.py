"""Transfer just the A4 assemblies to the scan. Run after build.py."""

from pathlib import Path
from tempfile import TemporaryDirectory

import bpy

from build import export


def keep(ob):
    name = ob.name
    if name.startswith("Side of lamp"):
        return False
    while ob.parent:
        ob = ob.parent
    root = ob.name
    if root in {"Front plate", "Rear plate"}:
        return True
    if root == "Decklid":
        # Rebuild the badges, lock and pull directly on the fitted lid.
        return name == "Decklid" or name.startswith(("Trunk lock", "Keyway", "Plate plinth"))
    if root == "Hood":
        return name.startswith(
            (
                "Hood",
                "Bonnet inner skin",
                "Bonnet cross",
                "Bonnet side reinforcement",
                "Diagonal brace",
                "Bonnet hinge",
                "Label print",
                "Underhood",
                "Pressing",
                "Rubber stop",
                "Latch striker",
                "Washer loom",
                "Loom clip",
            )
        )
    if root in {"Front bumper", "Rear bumper"}:
        return name == root
    if name.startswith(
        (
            "A-pillar",
            "B-pillar",
            "C-pillar",
            "Roof side",
            "Roof skin",
            "Upper door frame",
            "Lower glass seal",
            "Windshield seal",
            "Quarter bar",
            "Windshield pillar",
            "Heated rear glass pillar",
            "Drip rail",
            "Wiper",
            "Glass edge",
            "Ceramic",
            "Windshield frit",
            "Shoulder",
        )
    ):
        return True
    if root in {"FrontWindows", "RearWindows", "Sunroof"}:
        return False
    if name.startswith(
        (
            "Floor pan",
            "Boot pan",
            "Engine splash",
            "Transmission tunnel",
            "Longitudinal rail",
            "Crossmember",
        )
    ):
        return True
    return any(
        c.name in {"Interior", "Wheels", "Engine", "Studio"} for c in ob.users_collection
    )


def _carrier(plate):
    """Moulded ribs and countersunk sockets under the removable front tag."""
    from parts import box, cyl, mat

    composite = mat("Carrier graphite", "#333337", 0.02, 0.5)
    rubber = mat("Socket insert", "#111115", 0, 0.66)
    for ob in plate.children:
        if ob.name.startswith("Plate fastener"):
            ob.location.x += 0.003
    box("Tag mounting pad", (-2.256, 0, 0.431), (0.003, 0.258, 0.113), composite, 0.001, plate)
    for side in (-1, 1):
        for dz in (-0.059, 0.058):
            cyl(
                "Mounting boss",
                (-2.258, side * 0.09, 0.432 + dz),
                0.011,
                0.004,
                rubber,
                "X",
                24,
                0.001,
                plate,
            )
        for y in (0.031, 0.112):
            box(
                "Stiffening rib",
                (-2.258, side * y, 0.467),
                (0.002, 0.009, 0.055),
                rubber,
                0.001,
                plate,
            )
        box(
            "Plate clip",
            (-2.258, side * 0.123, 0.434),
            (0.003, 0.038, 0.012),
            rubber,
            0.001,
            plate,
        )
    box("Carrier moulding", (-2.258, 0, 0.416), (0.0025, 0.222, 0.009), rubber, 0.001, plate)


def main():
    bpy.ops.wm.open_mainfile(filepath=str(Path("assets/B5.blend").resolve()), use_scripts=False)
    bpy.context.preferences.filepaths.save_version = 0
    parts = bpy.data.objects
    # Keep the actual tag and frame on the front bumper.
    extras = {
        part
        for name in ("Front plate", "Rear plate")
        for part in [parts[name], *parts[name].children_recursive]
    }
    bpy.data.batch_remove([o for o in parts if not keep(o) and o not in extras])
    # The source opens with the lighting collection active. Link all new
    # hardware to the scene so it survives removal of the studio for glTF.
    bpy.context.view_layer.active_layer_collection = bpy.context.view_layer.layer_collection
    for part in parts["BonnetStrut"].children:
        part.hide_render = False
        part.hide_viewport = False
    parts["Rear plate"].location.x += 0.013
    parts["Rear plate"].location.z -= 0.015
    parts["Front plate"].location.x += 0.002
    parts["Front plate"].location.z -= 0.024
    for part in parts["Decklid"].children:
        if part.name.startswith("Plate plinth"):
            part.location.x += 0.013
            part.location.z -= 0.015
        elif part.name.startswith(("Trunk lock", "Keyway")):
            # The tapered donor has already swept the cylinder back 29.6 mm.
            part.location.x += 0.0184
            part.location.z -= 0.010
    from fascia import lettering
    from parts import mat

    for part in parts["Rear plate"].children:
        if part.name.startswith("Tag"):
            # Orange renewal decal on the lower right in the rear views.
            part.data.materials[0] = mat("Renewal decal", "#ed7829")
            part.location.z += 0.006
            part.scale.y *= 0.87
            part.scale.z *= 1.32
            face = max((part.matrix_basis @ v.co).x for v in part.data.vertices)
            lettering(
                parts["Rear plate"],
                "25",
                (face + 0.00022, part.location.y, -0.061),
                0.022,
                0.018,
                mat("Decal ink", "#1d1111"),
                depth=0.00012,
            )
        elif part.name.startswith("Plate fastener"):
            part.scale.y *= 0.76
            part.scale.x *= 0.76
        elif part.name.startswith(("Frame tab", "berg lettering")):
            part.location.y += 0.036
            part.location.z -= 0.008
        elif part.name.startswith("COLORADO"):
            part.location.z += 0.009
        elif part.name.startswith("Registration glyph "):
            part.scale.y *= 0.88
    _carrier(parts["Front plate"])
    # Keep the leading edge behind the return of the scanned chin.
    parts["Engine splash shield"].location.x += 0.08
    # The scan's body tapers toward the axles. Tuck the hubs under the arch returns.
    for axle in ["F", "R"]:
        for s, side in [(-1, "L"), (1, "R")]:
            for label in ["Wheel", "Brake"]:
                parts[label + axle + side].location.y -= s * (0.013 if axle == "F" else 0.019)
    from cabin_mirror import fit
    from parts import black, box, group

    cabin = group("Cabin")
    power = group("Powertrain")
    for part in list(bpy.data.collections["Interior"].objects):
        if part.parent is None:
            part.parent = cabin
    for part in list(bpy.data.collections["Engine"].objects):
        if part.parent is None and part.name not in ("BonnetStrut", "Cabin", "Powertrain"):
            part.parent = power
    cabin.scale.y = 0.96
    cabin.location.z = -0.014
    fit(parts["Rear-view mirror"])
    power.scale = (0.981, 0.966, 1.0)
    power.location = (-0.001, 0, -0.023)
    for ob in parts["Hood"].children:
        ob.location.z -= 0.029
        ob.location.x += 0.027
        ob.location.y *= 0.94
        ob.scale.y *= 0.94
    for ob in list(bpy.data.collections["Body"].objects):
        if not ob.parent and ob.name.startswith(
            (
                "A-pillar",
                "B-pillar",
                "C-pillar",
                "Roof side",
                "Roof skin",
                "Upper door frame",
                "Lower glass seal",
                "Windshield seal",
                "Quarter bar",
                "Windshield pillar",
                "Heated rear glass pillar",
                "Drip rail",
                "Wiper",
                "Glass edge",
                "Ceramic",
                "Windshield frit",
                "Shoulder",
            )
        ):
            ob.parent = cabin
    box("Bumper plate spacer", (-2.221, 0, 0.437), (0.055, 0.311, 0.115), black, 0.006)
    bpy.context.view_layer.update()
    Path("build/scan").mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(
        filepath=str(Path("build/scan/parts.blend").resolve()), compress=True
    )
    bpy.data.batch_remove(list(bpy.data.collections["Studio"].objects))
    with TemporaryDirectory() as tmp:
        export(Path(tmp), False, "public/b5/assemblies.glb")


if __name__ == "__main__":
    main()
