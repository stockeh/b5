import * as THREE from "three";
import type { Ground, VehicleState } from "./game";
import type { World } from "./world";

export type CameraView = "chase" | "hood" | "driver";
type Mode = "home" | "play";
// Resting vertical field of view in landscape, on the original Far boom.
export const DEFAULT_FOV = 60;
export const DEFAULT_DRIVER_FOV = 48;
export const MIN_FOV = 35;
export const MAX_FOV = 75;
const { clamp, smoothstep, lerp, radToDeg } = THREE.MathUtils;
const chaseTilt = THREE.MathUtils.degToRad(7);
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

// All angles are vehicle-relative. The camera never reads the road heading,
// including in a slide or after the car has turned around.
export function chase({ camera, mobile }: World, ground: Ground, model: THREE.Object3D) {
  const pivot = new THREE.Vector3();
  const eye = camera.position;
  const previousEye = new THREE.Vector3();
  const previousRotation = new THREE.Quaternion();
  const near = camera.near;
  let last: "home" | CameraView | undefined;
  let heading = 0;
  let turnFollow = 0;
  let grade = 0;
  let bank = 0;
  let lift = 0;
  let lastVx = 0, lastVz = 0, lastYaw = 0;
  let head = 0;
  let headRate = 0;

  function update(
    state: VehicleState, mode: Mode, dt: number, azimuth = 0, elevation = 0, baseFov = DEFAULT_FOV,
    viewHeight = Infinity, view: CameraView = "chase", extraTop = 0, extraHeight = 0, reducedMotion = false,
  ) {
    const { x, y, z, vx, vz, yaw, pitch } = state;
    const home = mode === "home";
    const shot = home ? "home" : view;
    const snap = !dt || shot !== last;
    last = shot;
    const speed = Math.hypot(vx, vz);
    const fast = smoothstep(speed, 4, 45);
    const landscape = smoothstep(camera.aspect, 0.63, 1.78);
    const portrait = 1 - smoothstep(camera.aspect, 0.46, 1.06);

    // Extend the frustum past the playable viewport without changing the
    // scale or placement of anything inside it, including the Home offset.
    function project(x = 0, y = 0) {
      if (extraHeight || x || y) {
        const aspect = camera.aspect;
        camera.setViewOffset(aspect, 1, x * aspect, y - extraTop / viewHeight,
          aspect, 1 + extraHeight / viewHeight);
      } else if (camera.view?.enabled) camera.clearViewOffset();
      else camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    }

    camera.near = shot === "driver" ? 0.085 : near;
    if (shot === "hood" || shot === "driver") {
      // Use the rendered body frame, including heave, pitch and roll. In
      // the B5 asset -X faces forward and +Z is the driver's side.
      model.updateWorldMatrix(true, false);
      const seated = shot === "driver";
      // Duck far enough to see both pads below the wheel even at full
      // pedal travel. Ease the pitch as the eye drops to keep them in shot.
      const lean = seated ? smoothstep(elevation, .29, .65) * (1 - smoothstep(Math.abs(azimuth), .18, .9)) : 0;
      if (seated) {
        // Project the velocity change onto the heading halfway through
        // the frame. A steady turn or a spin alone adds no fore/aft motion.
        // Reversing the car automatically reverses the braking response.
        const bearing = lastYaw + .5 * wrap(yaw - lastYaw);
        const change = (vx - lastVx) * Math.sin(bearing) - (vz - lastVz) * Math.cos(bearing);
        lastVx = vx;
        lastVz = vz;
        lastYaw = yaw;
        // Seeks, pause and camera changes use zero dt. Discard a long
        // frame or discontinuous speed instead of treating it as braking.
        if (snap || reducedMotion || dt >= .12 || Math.abs(change) > 3) {
          head = headRate = 0;
        } else {
          // Exact critically damped step. Limit travel to 14 mm and
          // suppress small changes of speed from the suspension.
          const acceleration = change / dt;
          const target = clamp(.00155 * acceleration, -.014, .014) *
            smoothstep(Math.abs(acceleration), .2, .8);
          const offset = head - target;
          const rate = 15;
          const decay = Math.exp(-rate * dt);
          const delta = (headRate + rate * offset) * dt;
          head = target + (offset + delta) * decay;
          headRate = (headRate - rate * delta) * decay;
        }
        // Eyes move back toward the neck pivot when looking overhead.
        const reach = .075 * Math.cos(Math.min(0, elevation + .165));
        eye.set(.089 - reach * Math.cos(azimuth) + .075 * lean + head, 1.12 - .29 * lean,
          .3515 - reach * Math.sin(azimuth));
      } else {
        eye.set(-1.22, 1.085, 0);
      }
      eye.applyMatrix4(model.matrixWorld);
      camera.quaternion.setFromRotationMatrix(model.matrixWorld);
      // Nod with the car, before applying the driver's look direction.
      if (seated && head) camera.rotateZ(-.18 * head);
      camera.rotateY(Math.PI / 2 - azimuth);
      camera.rotateX(-(seated ? .165 : .085) - elevation + .22 * lean);
      camera.focus = 0;
      camera.fov = baseFov + (seated ? 14 : 3) + 7 * (1 - landscape) + 18 * portrait;
      project();
      return false;
    }

    // Let the rear step out under the camera, without swinging the whole
    // view sideways during a spin or looking backwards on a hill start.
    const slip = wrap(Math.atan2(vx, -vz) - yaw);
    const drift = clamp(slip, -0.54, 0.54) * (1 - smoothstep(Math.abs(slip), 1, 2));
    const aim = yaw + drift * 0.42 * smoothstep(speed, 2, 9);
    // Follow the body more closely in sustained turns at speed. Ease back
    // to the usual lag as the car starts sliding so the driver can see it.
    const turn = smoothstep(Math.abs(state.yawRate), .12, .54) * smoothstep(speed, 5, 10)
      * (1 - smoothstep(Math.abs(slip), .09, .32));
    turnFollow = snap ? turn : lerp(turnFollow, turn, 1 - Math.exp(-8 * dt));
    const headingRate = home ? 9 : 9 + 10 * turnFollow;
    heading = snap ? yaw : heading + wrap(aim - heading) * (1 - Math.exp(-headingRate * dt));
    const limit = lerp(0.43, 0.22, portrait);
    heading = yaw + clamp(wrap(heading - yaw), -limit, limit);
    // Keep the horizon level over camber and filter spring movement.
    grade = clamp(snap ? pitch : lerp(grade, pitch, 1 - Math.exp(-6 * dt)), -0.32, 0.32);
    bank = clamp(snap ? state.roll : lerp(bank, state.roll, 1 - Math.exp(-6 * dt)), -0.16, 0.16);

    // Orbit around the middle of the body. Project the grade and crossfall
    // along the boom so circling on a hill doesn't drop the eye underground.
    const around = smoothstep(Math.abs(Math.sin(azimuth / 2)), 0, 0.6);
    const orbit = home ? 0 : Math.max(around, smoothstep(Math.abs(elevation), 0, 0.55));
    const angle = home ? heading + azimuth : heading + Math.PI + azimuth;
    const incline = bank * Math.sin(azimuth) - grade * Math.cos(azimuth);
    const tilt = home ? 0.06 - incline + elevation : clamp(chaseTilt + incline + elevation, -0.36, 1.32);
    const fov = baseFov + 11 * (1 - landscape) + 8 * portrait + 4 * fast;
    // Side-on the car is 4.5 m wide in the picture. Ease back on phones
    // as the driver drags around, leaving space at both ends of the car.
    const normal = 8.45 + 1.05 * portrait + 0.42 * smoothstep(elevation, 0.35, 0.76);
    const side = 3.06 / (camera.aspect * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    // Keep the rolling camera over the opposite lane as it passes broadside.
    const profile = home ? smoothstep(Math.abs(Math.sin(azimuth)), 0.54, 1) : 0;
    const length = home ? lerp(7.4, 4.55, profile) : lerp(normal, clamp(side, normal, 11.5), orbit);
    const offset = 0.254 * (home ? 1 : orbit);
    pivot.set(x - offset * Math.sin(yaw), y + (home ? 0.65 : 1.13 - 0.32 * orbit), z + offset * Math.cos(yaw));
    function pose(extra: number) {
      const r = length * Math.cos(tilt + extra);
      eye.set(
        pivot.x + Math.sin(angle) * r,
        pivot.y + length * Math.sin(tilt + extra),
        pivot.z - Math.cos(angle) * r,
      );
    }

    // Follow cut slopes, but let roadside objects pass through the shot
    // without pitching the camera up and down as the car passes them.
    pose(0);
    let required = 0;
    const run = length * Math.cos(tilt);
    const samples = Math.ceil(run / 1.25);
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const floor = ground(lerp(pivot.x, eye.x, t), lerp(pivot.z, eye.z, t)).height + 0.42;
      required = Math.max(required, Math.atan2(floor - pivot.y, t * run) - tilt);
    }
    const maxLift = 1.44 - tilt;
    required = Math.min(required, maxLift);
    lift = snap || required >= lift ? required : Math.min(maxLift, lerp(required, lift, Math.exp(-5 * dt)));
    const easing = Math.abs(lift - required) > 0.0005;
    if (!easing) lift = required;
    pose(lift);
    camera.lookAt(pivot);
    // Suspension settling on grass can shift the eye by micrometres.
    // At survey coordinates the GPU rounds that to a visible step.
    // Compare with the last displayed pose so real motion accumulates.
    if (!snap && !home && !easing && speed < .01 &&
        eye.distanceToSquared(previousEye) < 1e-8 && camera.quaternion.angleTo(previousRotation) < .000005) {
      eye.copy(previousEye);
      camera.quaternion.copy(previousRotation);
    } else {
      previousEye.copy(eye);
      previousRotation.copy(camera.quaternion);
    }
    camera.focus = home ? length : 0;
    if (home) {
      // Widen the shot in profile and shift the lens toward the nearer
      // bumper to keep both ends of the car in frame, even on phones.
      const span = lerp(5.55, 6.5, landscape) + 1.15 * profile;
      const aspect = camera.aspect;
      // Preserve the full orbit at the narrow end of the slider.
      const zoom = baseFov < DEFAULT_FOV
        ? (baseFov - DEFAULT_FOV) / (DEFAULT_FOV - MIN_FOV) * .22
        : (baseFov - DEFAULT_FOV) / DEFAULT_FOV;
      const scale = 1 + zoom * lerp(0.4, 1, landscape);
      // Leave clearance for the taller mobile Play button on short landscape screens.
      const room = landscape * clamp(125 / viewHeight - 0.2, 0, mobile ? 0.2 : 0.15);
      // Looking down brings the nearer bumper toward the bottom edge.
      const vertical = 3.16 + 3 * room + 4.5 * Math.max(0, elevation);
      camera.fov = radToDeg(2 * Math.atan(scale * Math.max(vertical, span / aspect) / (2 * length)));
      const shift = 0.03 - 0.04 * landscape + room + .35 * Math.max(0, elevation);
      project(0.055 * Math.cos(azimuth) * clamp(2 * Math.sin(azimuth), -1, 1), shift);
    } else {
      camera.fov = fov;
      project();
    }
    return easing;
  }
  return { update };
}
