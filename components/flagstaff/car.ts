import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { loadB5, paintB5 } from "@/cars/1998b5a4/app/b5/assembly";
import { bodywork } from "@/cars/1998b5a4/app/b5/finishes";
import { configuration } from "@/cars/1998b5a4/app/b5/variants";
import { selectedWheels, type WheelChoice } from "@/cars/1998b5a4/app/b5/wheel-choice";
import { vmrOffset, wheelFit } from "@/cars/1998b5a4/app/b5/wheel-fit";
import { automaticHeadlights, headlamps } from "./headlamps";
import { hubLayout } from "./contact-light";
import { cockpit } from "./cockpit";
import { carProbe } from "./car-probe";
import { carPanorama } from "./car-panorama";
import { carBody } from "./car-body";
import { carLod } from "./car-lod";
import { carMerge } from "./car-merge";
import { frameEnabled } from "./render-budget-switch";
import { carRealism } from "@/cars/1998b5a4/app/b5/realism-switch";
import type { sunshine } from "./lighting";
import type { Readings } from "./display";
import { chassis } from "./dynamics";
import type { Ground, VehicleState } from "./game";
import { breakaway } from "./breakaway";
import { cg, type Collisions } from "./collisions";
import { release } from "./release";
import type { AssetFetch } from "./loading";
import type { World } from "./world";

// Let the directional light through the windows. The roof, pillars,
// dashboard and seats determine which parts of the carpet it can reach.
const casters = new Set([
  "B5 body", "B5 undercarriage", "B5 tire", "A4 bumper", "A4 solar glass",
  "B5 bump_plastic", "B5 leather", "B5 vent graphite",
  "A4 lower door rubber", "A4 wheelhouse liner", "A4 floor liner",
  "B5 frame", "B5 bumper_frame", "B5 black_glass", "B5 headliner",
  "Tire tread", "Tire sidewalls", "Rim barrel", "Avus silver powder coat", "Scan returns",
  "Avus gunmetal", "V710 alloy • Hyper Silver", "Quattro scan", "Pearl white",
]);

// The donor export packs all four wheels into one primitive per finish.
// Partition only the index buffer. All four still use the original vertices.
function splitDonor(group: THREE.Object3D, wheels: THREE.Group[]) {
  const point = new THREE.Vector3();
  group.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const { index, attributes } = part.geometry;
    const faces: number[][] = [[], [], [], []];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      point.fromBufferAttribute(attributes.position, a).applyMatrix4(part.matrixWorld);
      const corner = (point.x < 0 ? 0 : 2) + (point.z < 0 ? 1 : 0);
      faces[corner].push(a, index.getX(i + 1), index.getX(i + 2));
    }
    for (const [i, triangles] of faces.entries()) {
      if (!triangles.length) continue;
      const mesh = part.clone(false);
      mesh.geometry = new THREE.BufferGeometry();
      mesh.geometry.attributes = attributes;
      mesh.geometry.setIndex(triangles);
      part.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
      wheels[i].attach(mesh);
    }
  });
  group.removeFromParent();
}

function runningGear(model: THREE.Group) {
  const corners = ["FL", "FR", "RL", "RR"].map((name, i) => {
    const front = i < 2;
    const side = i % 2 === 0 ? 1 : -1;
    const hub = new THREE.Group();
    hub.name = "Hub" + name;
    // Pivot around the A4 mesh centres even with the wider S4 simulation
    // track. The brake assemblies are matched to these physical mesh origins.
    hub.position.set(
      front ? -hubLayout.front : hubLayout.rear,
      chassis.radius,
      side * (front ? hubLayout.leftFront : hubLayout.leftRear),
    );
    const damper = new THREE.Group();
    damper.name = "Damper" + name;
    const rim = new THREE.Group();
    hub.add(rim);
    model.add(hub, damper);
    let spring: THREE.Mesh | undefined;
    const wheel = model.getObjectByName("Wheel" + name);
    if (wheel) {
      // The A4 has separate non-spinning assemblies at each hub. The
      // exporter retains the wheel names but strips the brake group names.
      const brake = wheel.parent!.children.find(
        (child) => child !== wheel && child.position.distanceToSquared(hub.position) < 0.0001,
      );
      if (brake) {
        // Keep the spring top on the tower and the lower perch on the
        // moving suspension. Only the caliper and knuckle turn with the
        // upright. The disc turns with the wheel. Leave the microscopic
        // retaining screws and CV boot details to brake inspection.
        for (const part of [...brake.children]) {
          if (!(part instanceof THREE.Mesh)) continue;
          const material = part.material.name;
          const lowerPerch = material === "Satin black" && Math.abs(part.position.y - 0.142) < 0.001;
          if (material === "Spring enamel" && part.position.y === 0) spring = part;
          else if (material === "Rotor friction faces") rim.attach(part);
          else if (material === "Damper paint" || lowerPerch) damper.attach(part);
          else if (material === "Caliper casting" && part.position.y < 0.1 && part.geometry.index.count > 900)
            hub.attach(part);
          else if (material !== "A4 strut mount" && material !== "Satin black" && material !== "Chrome.002")
            part.removeFromParent();
        }
      }
      rim.attach(wheel);
    }
    return { hub, rim, spring, damper };
  });
  const donor = model.getObjectByName("S4Rolling");
  if (donor) splitDonor(donor, corners.map(({ rim }) => rim));
  return corners;
}

// The showroom supports macro inspection down to engraved fasteners. From
// the road camera a millimetre is subpixel. Preserve seams, material IDs,
// UVs and authored normals while coarsening heavily subdivided surfaces.
function simplify(geometry: THREE.BufferGeometry, tolerance: number) {
  const { index, attributes: { position } } = geometry;
  if (!MeshoptSimplifier.supported || !index || index.count < 3000 ||
      !(position instanceof THREE.BufferAttribute) ||
      !(position.array instanceof Float32Array)) return;
  const [indices] = MeshoptSimplifier.simplify(
    new Uint32Array(index.array), position.array, 3,
    3 * Math.floor(index.count / 15), tolerance,
    ["LockBorder", "ErrorAbsolute"],
  );
  geometry.setIndex(new THREE.BufferAttribute(
    position.count < 65536 ? new Uint16Array(indices) : indices, 1,
  ));
}

// Simplification can remove the 1 mm support rings beside each groove.
// Without them the wall normals shade an entire rib like a rounded tube.
// Ease only the top edges back toward the crown, preserving the recessed
// floors. The showroom shares the original attributes, so work on a copy.
function treadNormals(geometry: THREE.BufferGeometry) {
  const { position, normal } = geometry.attributes;
  const adjusted = normal.clone();
  const n = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    const width = Math.abs(position.getZ(i));
    const gap = Math.min(Math.abs(width - .020), Math.abs(width - .056));
    if (gap < .003 || gap > .0045) continue;
    n.fromBufferAttribute(normal, i);
    n.z *= .12;
    n.normalize();
    adjusted.setXYZ(i, n.x, n.y, n.z);
  }
  geometry.setAttribute("normal", adjusted);
}

// Batch repeated opaque pieces within each rigid part, never across hub
// pivots. Examples include the grille, plate frame, calipers and wheel bolts.
function batch(model: THREE.Group, body?: ReturnType<typeof carBody>) {
  const reduced = new Set<THREE.BufferGeometry>();
  const bins = new Map<string, THREE.Mesh[]>();
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    const geometry: THREE.BufferGeometry = part.geometry;
    // Narrow return edges carry a tuned normal field around the side
    // indicators, door shut lines and deck. Preserve every vertex there.
    if (!reduced.has(geometry) && part.parent?.name !== "Steering wheel" &&
        !/^(B5 body|B5 tail_light_lod0|B5 gauge_emissive)$/.test(part.material.name)) {
      // Millimetre simplification facets the projector bezel.
      const fine = part.material.name === "A4 projector rim";
      // The narrow bevels on the rings and 1.8T script carry a moving
      // reflection. A millimetre of error makes it skip across facets.
      const badge = part.parent?.name === "A4Tail" && part.material.name === "Chrome.001";
      const original = geometry.index;
      const reduce = () => simplify(geometry, badge ? .00003 : fine ? .000125 : .001);
      if (!body?.(geometry, reduce)) reduce();
      if (part.material.name === "Tire tread" && geometry.index !== original) treadNormals(geometry);
      reduced.add(geometry);
    }
    if (part.material.transparent || part.children.length || part.matrix.determinant() < 0) return;
    const layout = Object.values(geometry.attributes)
      .map((attr) => attr.array.constructor.name + attr.itemSize).join("-");
    const id = [part.parent!.id, part.material.id, Object.keys(geometry.attributes), layout].join("/");
    const bin = bins.get(id);
    if (bin) bin.push(part);
    else bins.set(id, [part]);
  });
  for (const meshes of bins.values()) {
    if (meshes.length < 2) continue;
    const geometry = mergeGeometries(
      meshes.map((part) => part.geometry.clone().applyMatrix4(part.matrix)),
    );
    if (!geometry) continue;
    const merged = meshes[0].clone(false);
    merged.geometry = geometry;
    merged.customDepthMaterial = meshes[0].customDepthMaterial;
    merged.position.setScalar(0);
    merged.scale.setScalar(1);
    merged.quaternion.identity();
    meshes[0].parent!.add(merged);
    for (const mesh of meshes) mesh.removeFromParent();
  }
}

// Keep the original paint and trim for every camera. At 11 cm per
// shadow texel the sun cannot resolve panel returns and wheel bevels.
// Put both ranges in one index buffer so depth and colour share the rig,
// the deformation shader, the upload and the geometry's disposal path.
function mobileCarShadows(model: THREE.Group) {
  if (!MeshoptSimplifier.supported) return;
  const ranges = new Map<THREE.BufferGeometry, number>();
  model.traverse((part) => {
    if (!(part instanceof THREE.Mesh) || !part.castShadow) return;
    const geometry: THREE.BufferGeometry = part.geometry;
    const { index, attributes: { position } } = geometry;
    if (!index || index.count < 6000 || !(position instanceof THREE.BufferAttribute) ||
        !(position.array instanceof Float32Array)) return;
    let full = ranges.get(geometry);
    if (full === undefined) {
      full = index.count;
      const [shadow] = MeshoptSimplifier.simplify(
        new Uint32Array(index.array), position.array, 3,
        3 * Math.ceil(full / 30), .012, ["Permissive", "ErrorAbsolute"],
      );
      if (!shadow.length || shadow.length >= full) return;
      const both = position.count < 65536 ? new Uint16Array(full + shadow.length)
        : new Uint32Array(full + shadow.length);
      both.set(index.array);
      both.set(shadow, full);
      geometry.setIndex(new THREE.BufferAttribute(both, 1));
      geometry.setDrawRange(0, full);
      ranges.set(geometry, full);
    }
    const count = full;
    part.onBeforeShadow = () => {
      // Respect the three-index warmup and any replacement damage mesh.
      if (part.geometry === geometry && geometry.drawRange.count === count)
        geometry.setDrawRange(count, geometry.index!.count - count);
    };
    part.onAfterShadow = () => {
      if (geometry.drawRange.start === count) geometry.setDrawRange(0, count);
    };
  });
}

// From the narrow rear chase cone the opaque shell hides the front
// plate, intake and projector details. The wheel wells also hide the
// suspension. Keep every caster in the shadow passes and restore the
// details as soon as the camera swings around.
function rearOcclusion(model: THREE.Group, camera: THREE.Camera, mobile: boolean, hubs: THREE.Vector4[]) {
  const covered: THREE.Mesh[] = [];
  const behindTires: THREE.Mesh[] = [];
  const eye = new THREE.Vector3();
  const behindSeats = new Set([
    "Tachometer", "Speedometer", "Fuel gauge", "Accelerator", "Brake pedal",
    "Gear lever", "Shift boot", "Steering wheel",
  ]);
  model.traverse(part => {
    if (!(part instanceof THREE.Mesh) || part.castShadow || !part.visible || part.children.length) return;
    // The joint and the side repeaters wrap past the bumper corners.
    if (part.material.name === "A4 front joint liner" || part.material.name === "B5 A4 repeater") return;
    // Only hide details behind the seats or on the other side of the
    // bonnet. Keep the seats, upholstery, rear glass and all casters.
    if (mobile && /^(B5 FIS |B5 display filter|B5 gauge_|A4 mat lettering|Bay enamel|A4 bonnet seal)/.test(part.material.name)) {
      covered.push(part);
      return;
    }
    for (let p = part.parent; p && p !== model; p = p.parent) {
      if (p.name === "A4Front" || p.name === "A4Lights" ||
          (mobile && (p.name === "A4Rolling" || p.name === "A4Bonnet" ||
            p.name.startsWith("Damper") || behindSeats.has(p.name)))) {
        covered.push(part);
        break;
      }
      // Mobile has no planar asphalt reflection looking under the car.
      if (mobile && (p.name === "HubFL" || p.name === "HubFR")) {
        behindTires.push(part);
        break;
      }
    }
  });
  let hidden = false, straight = false;
  return (damaged: boolean) => {
    model.worldToLocal(eye.copy(camera.position));
    const rear = !damaged && eye.x > 4 && Math.abs(eye.z) < .28 * eye.x &&
      eye.y > .65 && eye.y < .6 + .34 * eye.x;
    // A narrow, straight chase angle also conceals the front discs and
    // calipers behind the rear tires. Steering can expose the inside hub.
    const aligned = rear && Math.abs(eye.z) < .05 * eye.x &&
      Math.max(Math.abs(hubs[0].w), Math.abs(hubs[1].w)) < .08;
    if (straight !== aligned) {
      straight = aligned;
      for (const part of behindTires) part.visible = !aligned;
    }
    if (hidden === rear) return;
    hidden = rear;
    for (const part of covered) part.visible = !rear;
  };
}

export async function loadCarModel(signal: AbortSignal, request: AssetFetch) {
  const build = configuration(new URLSearchParams(location.search));
  const [{ model, applyBuild }] = await Promise.all([
    loadB5(signal, build.scan, true, request),
    MeshoptSimplifier.ready,
  ]);
  signal.throwIfAborted();
  applyBuild(build, "Exterior");
  // Drop unselected variants before batching and compiling materials.
  const hidden: THREE.Object3D[] = [];
  // Keep the bay and the underside of the hood for a failed latch.
  model.traverse((part) => {
    if (!part.visible && part.name !== "Powertrain" && part.name !== "Hood") hidden.push(part);
  });
  for (const part of hidden) part.removeFromParent();
  return model;
}

// Prepare the shared road and crash-room rig after batching, before
// compilation, so the first impact needs no new shader variants.
function vehicleRig(scene: THREE.Scene, model: THREE.Group, corners: ReturnType<typeof runningGear>) {
  const pose = new THREE.Group();
  model.position.x = cg;
  pose.add(model);
  scene.add(pose);
  const wheelPose = corners.map(() => new THREE.Vector4());
  let loose: ReturnType<typeof breakaway> | undefined;
  let last: VehicleState["damage"];
  let revision = -1;

  return {
    wheelPose,
    prepare() { loose = breakaway(model, corners, scene); },
    update(state: VehicleState, ground: Ground, collisions: Collisions, offset: number, present = true) {
      pose.position.set(state.x, state.y, state.z);
      pose.rotation.set(-state.roll, -Math.PI / 2 - state.yaw, -state.pitch, "YZX");
      for (let i = 0; i < 4; i++) {
        const { hub, rim, spring, damper } = corners[i];
        const { steer, spin, travel } = state.wheels[i];
        hub.position.y = chassis.radius + travel;
        hub.rotation.y = -steer;
        const outward = i % 2 ? -offset : offset;
        wheelPose[i].set(hub.position.x - outward * Math.sin(steer),
          hub.position.y, hub.position.z + outward * Math.cos(steer), steer);
        rim.rotation.z = spin;
        damper.position.y = travel;
        if (spring) {
          // GLB spring coils run from 144 to 316 mm above the hub.
          spring.scale.y = Math.max(0.25, 1 - travel / 0.172);
          spring.position.y = 0.316 * (1 - spring.scale.y);
        }
      }
      const damage = state.damage;
      if (present && loose && (last !== damage || revision !== (damage?.revision ?? -1))) {
        loose.skin.update(damage);
        last = damage;
        revision = damage?.revision ?? -1;
      }
      loose?.update(state, ground, collisions);
      if (damage) {
        for (let i = 0; i < 4; i++) {
          if (damage.wheels[i] === 1) wheelPose[i].y = -50;
        }
      }
      return pose.quaternion;
    },
    dispose() {
      loose?.dispose();
    },
  };
}

export async function crashCar(scene: THREE.Scene, signal: AbortSignal) {
  const model = await loadCarModel(signal, fetch);
  const fit = wheelFit(model);
  model.updateMatrixWorld();
  const trim = bodywork(model.matrixWorld, true);
  paintB5(model, trim.finish);
  const corners = runningGear(model);
  const choice = selectedWheels();
  fit(choice);
  const rig = vehicleRig(scene, model, corners);
  batch(model);
  rig.prepare();
  return {
    update(state: VehicleState, ground: Ground, collisions: Collisions, present = true) {
      trim.brake.value = Number(state.braking);
      rig.update(state, ground, collisions, choice === "v710" ? vmrOffset : 0, present);
    },
    dispose() {
      rig.dispose();
      const pose = model.parent!;
      pose.removeFromParent();
      release(pose);
    },
  };
}

export function mountCar(world: World, model: THREE.Group, sun: ReturnType<typeof sunshine>) {
  const fit = wheelFit(model);
  let offset = 0;
  let lod: ReturnType<typeof carLod> | undefined;
  let merged: ReturnType<typeof carMerge> | undefined;
  function equip(choice: WheelChoice) {
    fit(choice);
    offset = choice === "v710" ? vmrOffset : 0;
    world.renderer.domElement.dataset.wheels = choice;
    lod?.refresh();
  }
  model.updateMatrixWorld();
  const probe = carProbe(world, sun);
  const revised = carRealism();
  const panorama = revised ? carPanorama(world, sun, probe, model.matrixWorld) : undefined;
  const trim = bodywork(model.matrixWorld, false, panorama ?? probe);
  // Reserve zero alpha in the linear render target for the tracked car.
  // NoBlending lets opaque materials write their opacity verbatim. Glass
  // still uses its optical alpha for RGB, but also writes the car mask.
  const windows: THREE.Material[] = [];
  for (const material of paintB5(model, trim.finish)) {
    if (material.transparent) {
      material.blending = THREE.CustomBlending;
      material.blendSrcAlpha = material.blendDstAlpha = THREE.ZeroFactor;
    } else {
      material.blending = THREE.NoBlending;
      material.opacity = 0;
    }
  }
  const corners = runningGear(model);
  const instruments = cockpit(model);
  const shadedLens = !!panorama?.fragment.includes("CAR_FINISH");
  model.traverse((part) => {
    if (part instanceof THREE.Mesh) part.castShadow = casters.has(part.material.name);
    // The revised tail lamp lens is shaded by the sun and its shadows.
    if (shadedLens && part instanceof THREE.Mesh && part.material.name === "B5 detail_glass_red") part.receiveShadow = true;
  });

  // Model coordinates are -X forward, +Z left. Match dynamics.sample's
  // reference point on the road plane directly under the static CG.
  let checkVisibility: ((damaged: boolean) => void) | undefined;
  let damaged = false;
  const forward = new THREE.Vector3();
  const lights = headlamps(model, world.mobile);
  // The V710 tires lower the body. Apply that offset only after extracting
  // pivots and projecting the instruments in the original model coordinates.
  equip(selectedWheels());
  const body = shadedLens ? carBody(model) : undefined;
  const rig = vehicleRig(world.scene, model, corners);
  return {
    model, wheelPose: rig.wheelPose, equip, lamp: lights.lamp,
    rolling: { hubs: corners.map(({ hub }) => hub), get offset() { return offset; } },
    batch() {
      this.assemble();
      this.detail();
    },
    assemble() {
      batch(model, body);
      rig.prepare();
      if (world.mobile) trim.indexFinishes(world.scene);
    },
    detail() {
      if (revised && world.camera) lod = carLod(model, world.camera, world.renderer, world.mobile);
      if (!lod && world.mobile) mobileCarShadows(model);
      model.traverse(part => {
        if (part instanceof THREE.Mesh && /^(B5 window|B5 defrost_lines|A4 solar glass)$/.test(part.material.name))
          windows.push(part.material);
      });
      checkVisibility = rearOcclusion(model, world.camera, world.mobile, rig.wheelPose);
      // The phone detail pass moves car meshes between layers itself.
      if (revised && !world.mobile && world.camera && frameEnabled()) merged = carMerge(model, world.renderer, lod);
    },
    updateVisibility() {
      lod?.restore();
      checkVisibility?.(damaged);
      lod?.update(damaged, probe.uniforms.drivingSeat.value);
      merged?.update(!damaged, probe.uniforms.drivingSeat.value);
    },
    bake(cut?: boolean) {
      if (!panorama) return;
      model.updateWorldMatrix(true, false);
      panorama.bake(cut);
    },
    update(state: VehicleState, ground: Ground, seated: boolean, readings: Readings, headlights = automaticHeadlights(world.sky.minutes)) {
      // From inside, pass the pane's optical transmission to the haze
      // pass. Zero still marks the car, even behind glass. The rear
      // heater spans the whole pane, so carry it through the wires too.
      for (const pane of windows) pane.blendDstAlpha = seated ? THREE.OneMinusSrcAlphaFactor : THREE.ZeroFactor;
      probe.uniforms.drivingSeat.value = seated;
      instruments(state, readings);
      if (panorama) panorama.update(state.x, state.y, state.z, ground);
      else probe.update(state.x, state.y, state.z);
      damaged = !!state.damage?.hits.length;
      if (damaged) {
        lod?.restore();
        lod?.update(true, seated);
        checkVisibility?.(true);
        merged?.set(false);
      }
      const rotation = rig.update(state, ground, world.collisions, offset);
      const sun = world.sky.sun;
      forward.set(-1, 0, 0).applyQuaternion(rotation);
      trim.lensSun.value = Math.max(0, forward.dot(sun)) * THREE.MathUtils.smoothstep(sun.y, 0, .45) * .3;
      trim.dusk.value = 1 - THREE.MathUtils.smoothstep(sun.y, -.09, .1);
      trim.runningLights.value = lights.update(headlights, state.braking, state.gear < 0);
      if (state.damage?.hits.some(h => h.side === "front" && h.depth > .22)) {
        lights.lamp.intensity *= state.damage.hits.some(h => h.side === "front" && h.width > 1) ? 0 : .5;
      }
      trim.brake.value = Number(state.braking);
      trim.reverse.value = Number(state.gear < 0);
    },
    // The viewer releases all attached meshes, materials and textures.
    dispose() {
      merged?.dispose();
      rig.dispose();
      lights.dispose();
      panorama?.dispose();
    },
  };
}
