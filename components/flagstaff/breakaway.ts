import * as THREE from "three";
import { crumple } from "./crumple";
import type { Collisions } from "./collisions";
import type { Damage, Hit } from "./damage";
import type { Ground, VehicleState } from "./game";

type Corner = { hub: THREE.Group; rim: THREE.Group; damper: THREE.Group };
type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
type Part = {
  name: string;
  meshes: Mesh[];
  fails: (h: Hit) => boolean;
  wheel?: number;
};

const { smoothstep, clamp } = THREE.MathUtils;
const vec = () => new THREE.Vector3();
const step = 1 / 120;

function meshes(root?: THREE.Object3D) {
  const result: Mesh[] = [];
  root?.traverse(o => { if (o instanceof THREE.Mesh && !Array.isArray(o.material)) result.push(o); });
  return result;
}

// The GLB packs left and right lamps into one primitive per finish. Split
// just the indices in the rest pose, before the first crush moves vertices
// across the centreline. The body and showroom still share vertex data.
function splitPairs(model: THREE.Group, sources: Mesh[]) {
  const sides: Mesh[][] = [[], []];
  const local = model.matrixWorld.clone().invert();
  const p = vec();
  for (const mesh of sources) {
    const g: THREE.BufferGeometry = mesh.geometry;
    const index = g.index;
    if (!index) continue;
    const frame = local.clone().multiply(mesh.matrixWorld);
    const faces: number[][] = [[], [], []];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      p.fromBufferAttribute(g.attributes.position, a).applyMatrix4(frame);
      // The high-mount brake light shares the outer taillamp primitive.
      const side = Math.abs(p.z) < .25 ? 2 : Number(p.z > 0);
      faces[side].push(a, index.getX(i+1), index.getX(i+2));
    }
    const first = faces.findIndex(indices => indices.length);
    faces.forEach((indices, side) => {
      if (!indices.length) return;
      const piece = side === first ? mesh : mesh.clone(false);
      if (piece !== mesh) {
        piece.geometry = new THREE.BufferGeometry();
        piece.geometry.attributes = { ...g.attributes };
        piece.geometry.setIndex(indices);
        piece.customDepthMaterial = mesh.customDepthMaterial;
        mesh.parent!.add(piece);
      } else if (indices.length !== index.count) {
        g.dispose();
        g.setIndex(indices);
      }
      if (side < 2) sides[side].push(piece);
    });
  }
  return sides;
}

// Local mount displacement. A narrow post can pop one headlight while
// leaving its mate attached. The fascia peels more readily in shear than
// when squeezed squarely between the beam and a full-width wall.
function parts(model: THREE.Group, corners: Corner[]) {
  const group = (name: string) => model.getObjectByName("A4" + name) ?? model.getObjectByName("S4" + name);
  const shell = meshes(model.getObjectByName("B5Shell"));
  const rear = /^B5 (tail_light_lod0|detail_glass_clear|detail_glass_red|reverse_light_lod0|textured_reflector)$/;
  const frontLamps = splitPairs(model, meshes(group("Lights")).filter(m => m.material.name !== "B5 A4 repeater"));
  const rearLamps = splitPairs(model, shell.filter(m => rear.test(m.material.name)));
  const mirrors = splitPairs(model, meshes(group("Mirrors")));
  const registration = meshes(group("Front")?.getObjectByName("FrontRegistration")?.parent ?? undefined);
  const beam = (h: Hit, front: boolean) => {
    if (h.side === (front ? "front" : "rear"))
      return h.depth > .64 - .26 * smoothstep(Math.abs(h.z), .05, .48);
    return Math.abs(h.nz) > .6 && h.depth > .23 && (front ? -h.x : h.x) + h.width/2 > 1.76;
  };
  const list: Part[] = [
    { name: "Front plate", meshes: registration,
      fails: h => h.side === "front" && h.depth > .23 && Math.abs(h.z) < .18 + h.width/2 },
    { name: "Front bumper", meshes: meshes(group("Front")).filter(m =>
      !/cooler|stay fittings|intake brace|bumper_frame/.test(m.material.name)), fails: h => beam(h, true) },
    { name: "Rear bumper", meshes: meshes(group("Rear")).filter(m =>
      !/exhaust|Tailpipe|bumper_frame/.test(m.material.name)), fails: h => beam(h, false) },
    { name: "Bonnet", meshes: [...meshes(group("Bonnet")), ...meshes(model.getObjectByName("Hood"))],
      fails: h => h.side === "front" && h.depth > .9 - .1 * smoothstep(Math.abs(h.z), .1, .6) },
    { name: "Deck lid", meshes: meshes(group("Tail")).filter(m => m.material.name !== "Window vinyl"),
      fails: h => h.side === "rear" && h.depth > .79 },
  ];
  for (const [i, sign] of [-1, 1].entries()) {
    const side = sign > 0 ? "left" : "right";
    const lamp = (h: Hit, front: boolean) => {
      if (h.side === (front ? "front" : "rear")) {
        const gap = Math.abs(h.z - sign * .57) - h.width/2;
        return h.depth * (1 - smoothstep(gap, .06, .56)) > (front ? .22 : .27);
      }
      return h.side === side && h.depth > .16 && (front ? -h.x : h.x) + h.width/2 > 1.65;
    };
    list.push(
      { name: side + " headlamp", meshes: frontLamps[i], fails: h => lamp(h, true) },
      { name: side + " taillamp", meshes: rearLamps[i], fails: h => lamp(h, false) },
      { name: side + " mirror", meshes: mirrors[i],
        fails: h => h.side === side && h.depth * (1 - smoothstep(Math.abs(h.x + .63) - h.width/2, 0, .37)) > .065 },
    );
  }
  // The spinning assembly can shear off the upright. Keep the non-spinning
  // caliper and strut on the car, bent into the damaged wheelhouse.
  corners.forEach(({ hub, rim }, i) => list.push({
    name: hub.name, meshes: meshes(rim), wheel: i, fails: () => false,
  }));
  return list;
}

// Decimate to one contact per occupied voxel of the folded sheet. A box
// would let a bent lid balance in mid-air or catch on an unoccupied corner.
function sample(points: Map<number, THREE.Vector3>, p: THREE.Vector3, scale: number) {
  const key = Math.floor(p.x * scale) + 256 * Math.floor(p.y * scale) + 65536 * Math.floor(p.z * scale);
  if (!points.has(key)) points.set(key, p.clone());
}

// Many triangles share a vertex. Keep the same sample order and density
// but only transform/test each unique index once when a mount fails.
function contacts(g: THREE.BufferGeometry) {
  const count = g.index?.count ?? g.attributes.position.count;
  const stride = Math.max(1, Math.floor(count / 7500));
  const unique = new Set<number>();
  for (let i = 0; i < count; i += stride) unique.add(g.index?.getX(i) ?? i);
  return Uint32Array.from(unique);
}

function release(
  part: Part, frame: THREE.Object3D, hit: Hit, state: VehicleState, sledSpeed: number,
  detach: (mesh: Mesh, damage: Damage) => Mesh, vertices: Map<Mesh, Uint32Array>,
) {
  const clock = state.damage!.clock;
  const body = new THREE.Group();
  body.name = part.name;
  const wheel = part.wheel !== undefined;
  const local = frame.matrixWorld.clone().invert();
  const samples = new Map<number, THREE.Vector3>();
  const probes = new Map<number, THREE.Vector3>();
  const p = vec();
  const selected = new Set<THREE.Object3D>();
  if (wheel) frame.traverseVisible(o => selected.add(o));
  for (const mesh of part.meshes) {
    if (!mesh.layers.mask) continue; // e.g. the plate already left the bumper
    if (wheel && !selected.has(mesh)) continue;
    const copy = wheel ? mesh.clone(false) : detach(mesh, state.damage!);
    const relative = local.clone().multiply(mesh.matrixWorld);
    relative.decompose(copy.position, copy.quaternion, copy.scale);
    body.add(copy);
    // Tires don't deform. Keep the selected rim and skip its hidden variants.
    if (wheel) continue;
    const position = copy.geometry.attributes.position.array;
    const indices = vertices.get(copy)!;
    for (let i = 0; i < indices.length; i++) {
      p.fromArray(position, 3 * indices[i]).applyMatrix4(relative);
      sample(samples, p, 40);
    }
  }
  const hull = [...samples.values()];
  const bounds = new THREE.Box3().setFromPoints(hull);
  const center = bounds.getCenter(vec());
  for (const mesh of body.children) mesh.position.sub(center);
  for (const point of hull) sample(probes, point.sub(center), 8);
  if (wheel) probes.set(0, vec());
  body.position.copy(center).applyMatrix4(frame.matrixWorld);
  frame.getWorldQuaternion(body.quaternion);
  const inertia = wheel ? .054 : Math.max(.006, bounds.getSize(vec()).lengthSq() / 12);
  const velocity = new THREE.Vector3(hit.vx, hit.vy, hit.vz);
  const normal = new THREE.Vector3(hit.nx, 0, hit.nz);
  const frameRotation = frame.parent && wheel ? frame.parent.getWorldQuaternion(new THREE.Quaternion()) : body.quaternion;
  normal.applyQuaternion(frameRotation);
  // Retain tangential speed. The initial normal impulse is supplied by the
  // crushing panel or upright, with a small release of elastic energy.
  velocity.addScaledVector(normal, -.95 * Math.min(0, velocity.dot(normal) - sledSpeed * normal.z));
  velocity.lerp(p.set(state.vx, state.vy, state.vz), .32);
  const spin = vec();
  const side = Math.sign(wheel ? frame.position.z : center.z);
  const kick = Math.min(4, .14 * hit.speed);
  if (wheel) {
    const forward = vec().set(-1, 0, 0).applyQuaternion(body.quaternion);
    const rolling = forward.x * hit.vx + forward.z * hit.vz;
    spin.set(.9 * side, -.45 * side, clamp(rolling / .315, -95, 95)).applyQuaternion(body.quaternion);
    p.set(0, 0, side).applyQuaternion(frameRotation);
    // A sheared wheel cannot travel through the engine bay. The remaining
    // upright deflects the tire out of the opening as the links separate.
    velocity.addScaledVector(p, Math.max(0, kick - velocity.dot(p)));
  } else {
    spin.set(hit.x, hit.y, hit.z).sub(center).applyQuaternion(frameRotation).cross(normal);
    spin.multiplyScalar(.2 * kick / inertia).clampLength(0, 8);
    velocity.addScaledVector(p.set(0, 0, clamp(center.z * 2, -1, 1)).applyQuaternion(frameRotation), .65*kick);
  }
  velocity.y = clamp(velocity.y + .45 * kick, -4, 3);
  return { body, wheel, hull, probes, inertia, velocity, spin, clock, born: clock,
    asleep: false, inward: normal, sled: sledSpeed > 0 ? hit : undefined };
}

type Fragment = ReturnType<typeof release>;

// Point impulses per unit mass. Include angular velocity at the contact
// patch so a spinning tire can roll away and a lid can land on one edge.
const lever = vec(), normal = vec(), speed = vec(), torque = vec(), tangent = vec(), axle = vec(), disc = vec();
const probe = vec(), turn = new THREE.Quaternion();
function bounce(f: Fragment, restitution: number) {
  speed.crossVectors(f.spin, lever).add(f.velocity);
  const vn = speed.dot(normal);
  if (vn >= 0) return;
  torque.crossVectors(lever, normal);
  const j = -vn * (vn < -1 ? 1 + restitution : 1) / (1 + torque.lengthSq() / f.inertia);
  f.velocity.addScaledVector(normal, j);
  f.spin.addScaledVector(torque, j / f.inertia);
  speed.crossVectors(f.spin, lever).add(f.velocity);
  tangent.copy(speed).addScaledVector(normal, -speed.dot(normal));
  const slip = tangent.length();
  if (!slip) return;
  tangent.divideScalar(slip);
  torque.crossVectors(lever, tangent);
  const drag = Math.min(j * (f.wheel ? .78 : .55), slip / (1 + torque.lengthSq() / f.inertia));
  f.velocity.addScaledVector(tangent, -drag);
  f.spin.addScaledVector(torque, -drag / f.inertia);
}

// Approximate the cabin and cowl in model metres (-X forward, +Z left).
// Unit planes give comparable distances at the raked glass and pillars.
const cabinBounds = new THREE.Box3(vec().set(-1.49, .22, -.85), vec().set(1.64, 1.36, .85));
const { min, max } = cabinBounds;
const cabin = [
  [0, 1, 0, -max.y], [0, -1, 0, min.y],
  [-1, 0, 0, min.x], [1, 0, 0, -max.x],
  [0, 0, -1, min.z], [0, 0, 1, -max.z],
  [-.58, 1, 0, -1.51], [.48, 1, 0, -1.84],
  [0, .44, 1, -1.16], [0, .44, -1, -1.16],
].map(([x, y, z, d]) => new THREE.Plane().setComponents(x, y, z, d).normalize());

const toWorld = new THREE.Matrix3(), chassisSpeed = vec(), chassisSpin = vec(), arm = vec();
function catchLid(f: Fragment, local: THREE.Matrix4, state: VehicleState) {
  let depth = 0;
  let contact: THREE.Plane | undefined;
  for (const point of f.probes.values()) {
    probe.copy(point).applyQuaternion(f.body.quaternion).add(f.body.position).applyMatrix4(local);
    if (!cabinBounds.containsPoint(probe)) continue;
    // Resolve the deepest probe along its nearest exit. A lip brushing
    // a door slides out sideways instead of being lifted onto the roof.
    let nearest = Infinity;
    let surface = cabin[0];
    for (const plane of cabin) {
      const inset = -plane.distanceToPoint(probe);
      if (inset < nearest) {
        nearest = inset;
        surface = plane;
      }
      if (nearest <= depth) break;
    }
    if (nearest > depth) {
      depth = nearest;
      contact = surface;
      lever.copy(point).applyQuaternion(f.body.quaternion);
    }
  }
  if (!contact) return;
  normal.copy(contact.normal).applyMatrix3(toWorld);
  // Keep penetration recovery separate from the impulse. A bent corner
  // can start inside the cowl when the hinges tear away.
  f.body.position.addScaledVector(normal, Math.min(depth, .025));
  // Use the surface velocity at the point of contact, including the
  // car's rotation. A spinning car can sweep a lid off the windscreen.
  arm.copy(f.body.position).add(lever).sub(probe.set(state.x, state.y, state.z));
  chassisSpeed.crossVectors(chassisSpin, arm).add(probe.set(state.vx, state.vy, state.vz));
  f.velocity.sub(chassisSpeed);
  bounce(f, .04);
  f.velocity.add(chassisSpeed);
}

function integrate(f: Fragment, ground: Ground, collisions: Collisions, local: THREE.Matrix4, state: VehicleState) {
  const { body, velocity, spin, wheel } = f;
  const { position, quaternion } = body;
  f.clock += step;
  velocity.y -= 9.81 * step;
  position.addScaledVector(velocity, step);
  const rate = spin.length();
  if (rate) quaternion.premultiply(turn.setFromAxisAngle(axle.copy(spin).divideScalar(rate), rate * step));
  // Initially sample from the car side of the barrier. The plate sticks
  // out beyond the collision plane and can already be inside a thin wall.
  const bias = !wheel && f.clock - f.born < step * 1.5 ? .12 : 0;
  const radius = wheel ? .307 : .034;
  // The sled is already at the end of the render frame. Rewind its pose
  // for each 120 Hz contact query so small parts can't pass through it.
  const shift = (state.damage!.clock - f.clock) * collisions.sledSpeed;
  let depth = 0, wallSpeed = 0;
  for (const point of f.probes.values()) {
    probe.copy(point).applyQuaternion(quaternion).add(position).addScaledVector(f.inward, bias);
    probe.z += shift;
    const wall = collisions.debris(probe, radius + bias);
    if (wall && wall.depth > depth) {
      depth = wall.depth;
      wallSpeed = wall.vz;
      normal.set(wall.x, 0, wall.z);
      lever.copy(point).applyQuaternion(quaternion).addScaledVector(normal, -radius);
    }
  }
  if (depth) {
    position.addScaledVector(normal, depth);
    velocity.z -= wallSpeed;
    bounce(f, wheel ? .34 : .11);
    velocity.z += wallSpeed;
  }
  if (f.sled) {
    // When the struck car brakes the torn fascia can overtake it. Arrest
    // that relative motion at the crushed tail until it clears a corner.
    probe.copy(position).applyMatrix4(local);
    const end = 2.1 - f.sled.depth;
    if (Math.abs(probe.z) < .89 && probe.x < end) {
      normal.set(-Math.sin(state.yaw), 0, Math.cos(state.yaw));
      position.addScaledVector(normal, end - probe.x);
      const closing = (state.vx - velocity.x) * normal.x + (state.vz - velocity.z) * normal.z;
      if (closing > 0) velocity.addScaledVector(normal, closing);
    }
  }
  if (body.name === "Bonnet" || body.name === "Deck lid") catchLid(f, local, state);
  const bed = ground(position.x, position.z);
  normal.set(-(bed.slopeX ?? 0), 1, -(bed.slopeZ ?? 0)).normalize();
  const height = (position.y - bed.height) * normal.y;
  let penetration = -Infinity;
  if (wheel) {
    axle.set(0, 0, 1).applyQuaternion(quaternion);
    const tilt = axle.dot(normal);
    disc.copy(normal).addScaledVector(axle, -tilt).normalize();
    // Rounded tread shoulders. As the wheel tips onto a sidewall the
    // supporting point moves continuously from tread to rim.
    lever.copy(disc).multiplyScalar(-.27).addScaledVector(normal, -.036)
      .addScaledVector(axle, -Math.sign(tilt) * .074);
    penetration = -height - lever.dot(normal);
  } else {
    axle.copy(normal).applyQuaternion(turn.copy(quaternion).invert());
    for (const point of f.hull) {
      const d = -height - axle.dot(point);
      if (d > penetration) {
        penetration = d;
        lever.copy(point);
      }
    }
    lever.applyQuaternion(quaternion);
  }
  if (penetration < 0) return;
  position.addScaledVector(normal, penetration);
  bounce(f, wheel ? .43 : .17);
  spin.multiplyScalar(wheel ? .994 : .973);
  if (velocity.lengthSq() < .01 && spin.lengthSq() < .045 && f.clock - f.born > .55)
    f.asleep = true;
}

export function breakaway(
  model: THREE.Group, corners: Corner[], scene: THREE.Scene,
) {
  model.updateWorldMatrix(true, true);
  const mounts = parts(model, corners);
  // Prepare once, after batching. Keep spare meshes in the compile traversal
  // so exposing the engine or disconnecting a lamp never links a new shader.
  const pool = new THREE.Group();
  pool.visible = false;
  model.parent!.add(pool);
  const copies = new Map<Mesh, Mesh>();
  const finishes = new Map<THREE.Material, THREE.Material>();
  for (const part of mounts) {
    if (part.wheel !== undefined) continue;
    for (const mesh of part.meshes) {
      if (copies.has(mesh)) continue;
      const copy = mesh.clone(false);
      copy.customDepthMaterial = mesh.customDepthMaterial;
      // Lose the car-space paint masks and live bulbs when the harness tears.
      if (part.name.endsWith("lamp") || mesh.material instanceof THREE.MeshPhysicalMaterial) {
        if (!finishes.has(mesh.material)) finishes.set(mesh.material, mesh.material.clone());
        copy.material = finishes.get(mesh.material)!;
      }
      copies.set(mesh, copy);
      pool.add(copy);
    }
  }
  const skin = crumple(model, pool);
  const vertices = new Map<Mesh, Uint32Array>();
  for (const [mesh, copy] of copies) {
    skin.prepare(mesh, copy);
    vertices.set(copy, contacts(copy.geometry));
  }
  function detach(mesh: Mesh, damage: Damage) {
    const copy = copies.get(mesh)!;
    skin.freeze(copy, damage);
    return copy;
  }
  const hubs = corners.map(c => c.hub.position.clone());
  const power = model.getObjectByName("Powertrain");
  const inner = model.getObjectByName("Hood");
  const hinge = inner?.parent;
  const loose = new Map<Part, Fragment>();
  const local = new THREE.Matrix4();
  let current: Damage | undefined;
  let revision = -1;

  function hide() {
    for (const [part, { body }] of loose) {
      for (const mesh of part.meshes) mesh.layers.enable(0);
      body.removeFromParent();
    }
    if (inner) inner.visible = false;
    if (power) power.visible = false;
    if (hinge) hinge.rotation.z = 0;
    corners.forEach(({ hub, damper }, i) => {
      hub.position.x = hubs[i].x;
      hub.position.z = hubs[i].z;
      hub.rotation.x = 0;
      damper.position.x = damper.position.z = 0;
    });
    revision = -1;
  }

  function clear() {
    hide();
    loose.clear();
    current = undefined;
  }

  function dispose() {
    clear();
    skin.dispose();
    for (const material of finishes.values()) material.dispose();
    pool.removeFromParent();
  }

  function update(state: VehicleState, ground: Ground, collisions: Collisions) {
    const damage = state.damage;
    skin.glass?.frame(state, ground);
    // Home borrows the same meshes for an undamaged car. Keep one paused
    // set of fragments so resuming doesn't tear the parts off all over again.
    if (!damage?.hits.length) {
      if (revision !== -1) hide();
      return;
    }
    if (current && current !== damage) clear();
    current = damage;
    if (revision === -1) {
      for (const [part, { body }] of loose) {
        for (const mesh of part.meshes) mesh.layers.disableAll();
        scene.add(body);
      }
    }
    if (revision !== damage.revision) {
      revision = damage.revision;
      const frontal = Math.max(0, ...damage.hits.map(h => h.side === "front" ? h.depth : 0));
      if (power) power.visible = frontal > .12;
      if (inner) inner.visible = frontal > .12;
      if (hinge) hinge.rotation.z = -.26 * smoothstep(frontal, .34, .72);
      corners.forEach(({ hub, damper }, i) => {
        const severity = damage.wheels[i];
        const side = Math.sign(hubs[i].z);
        damper.position.x = (i < 2 ? .23 : -.18) * severity;
        damper.position.z = side * .066 * severity;
        hub.position.x = hubs[i].x + damper.position.x;
        hub.position.z = hubs[i].z + damper.position.z;
        hub.rotation.x = -.43 * side * severity;
      });
      model.updateWorldMatrix(true, true);
      for (const part of mounts) {
        if (loose.has(part) || !part.meshes.length) continue;
        const i = part.wheel;
        const hit = i === undefined ? damage.hits.find(part.fails) :
          damage.wheels[i] === 1 ? damage.hits.reduce((a,b) => a.time > b.time ? a : b) : undefined;
        if (!hit || !part.meshes.some(mesh => mesh.layers.mask)) continue;
        const root = i === undefined ? model : corners[i].hub;
        const f = release(part, root, hit, state, collisions.sledSpeed, detach, vertices);
        collisions.partReleased();
        loose.set(part, f);
        for (const mesh of part.meshes) mesh.layers.disableAll();
        scene.add(f.body);
      }
    }
    if (loose.size) {
      model.updateWorldMatrix(true, false);
      local.copy(model.matrixWorld).invert();
      toWorld.setFromMatrix4(model.matrixWorld);
      // The pose uses YZX order, so pitch rotates around the yawed Z
      // axis, and roll around the car's current X axis.
      chassisSpin.setFromMatrixColumn(model.matrixWorld, 0).multiplyScalar(-state.rollRate);
      chassisSpin.x += Math.cos(state.yaw) * state.pitchRate;
      chassisSpin.y -= state.yawRate;
      chassisSpin.z -= Math.sin(state.yaw) * state.pitchRate;
      for (const f of loose.values()) {
        while (!f.asleep && f.clock + step <= damage.clock) integrate(f, ground, collisions, local, state);
      }
    }
  }
  return { update, dispose, skin };
}
