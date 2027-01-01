import * as THREE from "three";
import type { VehicleState } from "./game";
import { powertrain } from "./powertrain";
import { display, type Readings } from "./display";

const movingTrim = new Set([
  "B5 plastic", "B5 metal", "B5 chrome",
  "B5 rubber", "B5 leather", "B5 gauge_needle",
]);

function pivot(name: string, x: number, y: number, z: number) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(x, y, z);
  return group;
}

// The 01E gates run R 1 3 5 across the front, with 2 4 6 behind.
// In model space +Z is the driver's left and -X is forward.
const lane = (gear: number) => gear < 0 ? 1.8 : 1 - Math.floor((gear - 1) / 2);
const row = (gear: number) => gear % 2 ? 1 : -1;
// Preserve the lateral gate spacing. Shorten the fore/aft distance at
// the knob, measured from the model's original 0.18 rad engagement angle.
const throwAngle = Math.asin(Math.sin(.18) * (1 - powertrain.shifter.reduction));

function selector(lever: THREE.Group, boot: THREE.Group) {
  // Only the collar follows the knob. Leave the folds anchored at the
  // console bezel, and keep the original vertex data for the seats.
  const collar: { index: number; local: THREE.Vector3 }[] = [];
  const leather = boot.children[0];
  const geometry = leather instanceof THREE.Mesh ? leather.geometry as THREE.BufferGeometry : undefined;
  const toLocal = leather?.matrix.clone().invert();
  if (geometry?.index) {
    for (const index of new Set(geometry.index.array)) {
      const v = new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, index);
      v.applyMatrix4(leather.matrix);
      if (v.y > .51) collar.push({ index, local: v.sub(lever.position) });
    }
  }
  let lastGear = 0, lastProgress = -1;
  const point = new THREE.Vector3();
  return ({ previousGear, gear, shiftProgress: t }: VehicleState) => {
    if (gear === lastGear && t === lastProgress) return;
    lastGear = gear;
    lastProgress = t;
    const { smoothstep, lerp } = THREE.MathUtils;
    const from = lane(previousGear), to = lane(gear);
    // Cross the neutral slot before entering another rail.
    const fore = from === to ? lerp(row(previousGear), row(gear), smoothstep(t, 0, 1))
      : row(previousGear) * (1 - smoothstep(t, 0, .34)) + row(gear) * smoothstep(t, .66, 1);
    lever.rotation.set(.12 * lerp(from, to, smoothstep(t, .34, .66)), 0, throwAngle * fore);
    lever.updateMatrix();
    if (!geometry || !toLocal) return;
    const position = geometry.attributes.position;
    for (const { index, local } of collar) {
      point.copy(local).applyMatrix4(lever.matrix).applyMatrix4(toLocal);
      position.setXYZ(index, point.x, point.y, point.z);
    }
    position.needsUpdate = true;
  };
}

// The exporter groups by finish. Isolate complete islands of the original
// upholstery, trim and dials before batching. Share their vertex attributes.
export function cockpit(model: THREE.Group) {
  const wheel = model.getObjectByName("Steering wheel") ?? new THREE.Group();
  wheel.removeFromParent();
  const tach = pivot("Tachometer", -.7499, .8245, .439);
  const speed = pivot("Speedometer", -.7532, .8304, .2664);
  const fuel = pivot("Fuel gauge", -.7703, .8601, .33125);
  const gas = pivot("Accelerator", -.870, .548, .207);
  const brake = pivot("Brake pedal", -.880, .544, .334);
  const lever = pivot("Gear lever", -.453, .37, -.001);
  const boot = pivot("Shift boot", 0, 0, 0);
  const column = new THREE.Vector3(1, .308, 0).normalize();
  const dial = new THREE.Vector3(1, .646, 0).normalize();
  const point = new THREE.Vector3();
  function joint(name: string, vertex: THREE.Vector3) {
    const { x, y, z } = vertex;
    // The hub and short black sleeve form one island at the fuel pointer.
    if (name === "B5 plastic" && vertex.distanceToSquared(fuel.position) < .008 ** 2) return fuel;
    if ((name === "B5 metal" || name === "B5 rubber") &&
        x > -.96 && x < -.80 && y > .35 && y < .56) {
      if (z > .18 && z < .24) return gas;
      if (z > .30 && z < .37) return brake;
    }
    if ((name === "B5 plastic" || name === "B5 chrome") &&
        x > -.48 && x < -.42 && y > .52 && y < .60 && Math.abs(z) < .03) return lever;
    if (name === "B5 leather") {
      if (x > -.54 && x < -.36 && y > .43 && y < .53 && Math.abs(z) < .065) return boot;
    } else if (name === "B5 gauge_needle") {
      if (z > .33 && z < .35) return fuel;
      if (z > .44 && z < .49) return tach;
      if (z > .27 && z < .31) return speed;
    }
  }
  const replaced: THREE.Mesh[] = [];
  const readouts: ((readings: Readings) => void)[] = [];
  model.traverse(part => {
    if (!(part instanceof THREE.Mesh)) return;
    const name = part.material.name;
    if (name === "B5 FIS LCD" || name === "B5 display filter" || name === "B5 FIS digits") {
      const bounds = new THREE.Box3().setFromObject(part, true);
      // Only the baked trip segments sit below the telltales. The two
      // mileage windows share one mesh, distinct from the LCD dividers.
      if (name === "B5 FIS digits") {
        if (bounds.max.y < .81) replaced.push(part);
      } else if (name === "B5 FIS LCD" || bounds.min.y < .8) {
        readouts.push(display(part, name === "B5 FIS LCD"));
      }
      return;
    }
    if (name === "B5 glass") {
      // The recessed cluster cover shares a finish with the S4 lamps.
      // Keep a small reflection under the visor without diffusing daylight
      // across the dials or changing the exterior lenses.
      const center = new THREE.Box3().setFromObject(part, true).getCenter(point);
      if (center.distanceToSquared(speed.position) < .2 ** 2) {
        const cover = part.material.clone();
        cover.color.setRGB(.03, .04, .05);
        cover.roughness = .28;
        cover.opacity = .045;
        part.material = cover;
      }
    }
    if (!movingTrim.has(name)) return;
    const { index, attributes } = part.geometry;
    const bins = new Map<THREE.Group | undefined, number[]>();
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const target = joint(name, point.fromBufferAttribute(attributes.position, a).applyMatrix4(part.matrixWorld));
      let indices = bins.get(target);
      if (!indices) bins.set(target, indices = []);
      indices.push(a, index.getX(i + 1), index.getX(i + 2));
    }
    if (bins.size === 1 && bins.has(undefined)) return;
    for (const [target, indices] of bins) {
      if (!target) continue;
      const mesh = part.clone(false);
      mesh.geometry = new THREE.BufferGeometry();
      mesh.geometry.attributes = target === boot
        ? { ...attributes, position: attributes.position.clone() } : attributes;
      mesh.geometry.setIndex(indices);
      part.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
      target.attach(mesh);
    }
    const fixed = bins.get(undefined);
    if (fixed) part.geometry.setIndex(fixed);
    else replaced.push(part);
  });
  for (const part of replaced) part.removeFromParent();
  // Tilt about the column below the dash. Steering still turns around the
  // original shaft in this frame, keeping the hub concentric at full lock.
  const tilt = pivot("Column tilt", -.8, .691, .3513);
  tilt.attach(wheel);
  tilt.rotation.z = THREE.MathUtils.degToRad(6);
  // Leave room for the pad to sweep forward without entering the carpet.
  gas.position.x += .024;
  // From the exported empty stop to the third tick on the printed face.
  // This is fixed trim, independent of the simulated car's mass.
  fuel.quaternion.setFromAxisAngle(dial, -THREE.MathUtils.degToRad(74.5));
  model.add(tilt, speed, tach, fuel, gas, brake, lever, boot);
  const shift = selector(lever, boot);

  return (state: VehicleState, readings?: Readings) => {
    if (readings) for (const update of readouts) update(readings);
    const { wheels, vx, vz, rpm } = state;
    gas.rotation.z = -.29 * state.accelerator;
    brake.rotation.z = -.26 * state.brakePedal;
    shift(state);
    // Undo Ackermann at the rack centre. The B5 S4 rack is 16.2:1.
    // Positive steer is clockwise.
    const left = Math.tan(wheels[0].steer), right = Math.tan(wheels[1].steer);
    const rack = (left + right) ? Math.atan(2 * left * right / (left + right)) : 0;
    wheel.quaternion.setFromAxisAngle(column, -16.2 * rack);
    // Calibrated to the printed faces, regardless of the HUD unit setting.
    const mph = Math.min(170, Math.hypot(vx, vz) * 2.236936);
    speed.quaternion.setFromAxisAngle(dial, -THREE.MathUtils.degToRad(
      mph < 20 ? mph * 1.25 : 25 + (mph - 20) * 1.57,
    ));
    tach.quaternion.setFromAxisAngle(dial, -THREE.MathUtils.degToRad(Math.min(rpm, powertrain.gaugeMax) * .033));
  };
}
