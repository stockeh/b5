import { inspectionPose } from "./inspection";
import { b5URL } from "./asset-url";
import walkaround from "./walkaround.json";
import frontclip from "./frontclip.json";
import { loadB5, paintB5, type View } from "./assembly";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { bodywork } from "./finishes";
import { studio } from "./studio";
import { batchStudio, hiddenHardware } from "./studio-batch";
import { carRealism } from "./realism-switch";
import { rearView } from "./rear-view";
import { wheelFit, vmrOffset } from "./wheel-fit";
import { defaultWheels, type WheelChoice } from "./wheel-choice";

export type { View } from "./assembly";

// Calibrated eye positions in metres for links from the local comparison sheet.
// Keep the horizon level during orbit and allow space for the controls.
const angles = new Map<string, [number, number, number]>([
  ["4419", [4.754, 0.801, 3.341]],
  ["4423", [9.157, 0.806, 6.155]],
  ["3444", [9.293, 1.083, 5.707]],
  ["4417", [4.056, 1.659, 3.041]],
  ["4418", [7.337, 0.678, 1.673]],
  ["2180", [4.973, 1.804, -3.561]],
  ["3457", [-1.029, 1.075, 15.81]],
  ["3463", [-14.641, 1.74, 10.661]],
  ["3443", [-10.342, 1.603, -8.645]],
  ["3449", [12.545, 0.741, 10.229]],
  ["5613", [-5.082, 4.15, 5.214]],
  ["mountains", [3.157, 1.222, -5.837]],
]);

export async function createViewer(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  pending: { view?: View; spinning?: boolean; wheels?: WheelChoice },
  onMotion: (spinning: boolean) => void,
) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const loading = loadB5(signal, false, false, (url, options) => fetch(b5URL(url), options));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(25, 1, 0.008, 70);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.11;
  controls.panSpeed = 0.6;
  controls.rotateSpeed = 0.55;
  controls.zoomSpeed = 0.8;

  const bodyFrame = new THREE.Matrix4();
  const room = studio(renderer, scene, bodyFrame);
  let releaseModel = () => {};
  function dispose() {
    releaseModel();
    controls.dispose();
    room.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  signal.addEventListener("abort", dispose, { once: true });
  const { model, applyBuild } = await loading;
  signal.throwIfAborted();

  // The four cameras share one A4, one light rig and one shader cache.
  // Exclude unused parts from the shader warmup, including hidden meshes.
  const a4 = { scan: false, donor: [] };
  applyBuild(a4, "Exterior");
  const unused: THREE.Object3D[] = [];
  model.traverse((part) => {
    if (!part.visible && part.name.startsWith("S4")) unused.push(part);
  });
  for (const part of unused) part.removeFromParent();
  const fit = wheelFit(model);
  scene.add(model);
  const trim = bodywork(bodyFrame, true);
  const materials = paintB5(model, trim.finish);
  for (const material of materials) {
    // The headliner shields the seats from the overhead ring.
    if (material.name === "B5 leather") material.color.multiplyScalar(0.28);
    if (material.name.endsWith("mirror silver") || material.name === "Rear-view silver") {
      material.metalness = 1;
      material.roughness = 0.08;
      material.color.set(0xb9ccd6);
    }
  }

  if (carRealism()) batchStudio(model);
  const hardware = carRealism() ? hiddenHardware(model) : undefined;
  const mirror = rearView(model, renderer);
  const params = new URLSearchParams(location.search);
  let photo = params.get("detail") ?? params.get("photo") ?? "";
  const preset = inspectionPose(photo);
  const closeUp = Object.hasOwn(frontclip, photo);
  const linkedView: View =
    preset?.cabin || (closeUp && Number(photo.slice(-2)) < 6)
      ? "Cockpit"
      : photo === "5613" || closeUp
        ? "Engine"
        : "Exterior";
  let view: View = linkedView;
  let spinning = false;
  let previousTime = 0;
  let frame = 0;
  let canvasWidth = 0;
  let canvasHeight = 0;
  let initialized = false;
  function requestFrame() {
    if (initialized && !frame) frame = requestAnimationFrame(draw);
  }
  function equip(wheels: WheelChoice) {
    fit(wheels);
    room.wheelOffset.value = wheels === "v710" ? vmrOffset : 0;
    canvas.dataset.wheels = wheels;
    requestFrame();
  }
  function rotate(active: boolean) {
    spinning = active;
    previousTime = 0;
    onMotion(active);
    requestFrame();
  }
  controls.addEventListener("start", () => {
    if (view === "Exterior" && spinning) rotate(false);
  });
  function draw(time: number) {
    frame = 0;
    controls.update();
    if (view === "Exterior") {
      if (controls.target.y < 0.1) {
        controls.target.y = 0.1;
        controls.update();
      }
      if (spinning) {
        // A slow turn independent of display refresh, without a large
        // jump when coming back to a previously hidden tab.
        if (previousTime) model.rotation.y -= THREE.MathUtils.clamp(time - previousTime, 0, 100) * 0.000095;
        previousTime = time;
        requestFrame();
      }
      // Preserve print and enamel layers at telephoto distances.
      const near = Math.max(0.012, (camera.position.length() - 3) * 0.17);
      if (camera.near !== near) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
    }
    model.updateMatrix();
    bodyFrame.copy(model.matrix);
    room.shell.position.copy(camera.position);
    mirror?.aim(camera, view === "Cockpit")?.render(scene);
    renderer.render(scene, camera);
  }
  controls.addEventListener("change", requestFrame);
  function select(next: View, reference = "") {
    photo = reference;
    view = next;
    model.rotation.y = 0;
    previousTime = 0;
    trim.ignition.value = Number(photo !== "Clip01" && photo !== "Clip02");
    trim.telltales.value = Number(/^Clip0[2-5]$/.test(photo));
    renderer.toneMappingExposure =
      view === "Cockpit" ? 1.08 : view === "Brakes" ? 1.05 : 0.94;
    camera.near = view === "Exterior" ? 0.09 : 0.008;
    trim.inspection.value = Number(view === "Brakes" || photo === "5613");
    room.brakes.value = !!trim.inspection.value;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    controls.enableZoom = view !== "Cockpit";
    controls.enablePan = view === "Exterior";
    controls.maxTargetRadius = 1.65;
    controls.rotateSpeed = view === "Cockpit" ? -0.34 : 0.55;
    controls.minAzimuthAngle = -Infinity;
    controls.maxAzimuthAngle = Infinity;
    controls.minPolarAngle = 0.035;
    controls.maxPolarAngle = Math.PI / 2 - 0.001;
    controls.minDistance = 0.28;
    controls.maxDistance = 8;
    const portrait = camera.aspect < 1;
    const fit = (width: number, height: number, distance: number) =>
      THREE.MathUtils.radToDeg(
        2 * Math.atan(Math.max(width / camera.aspect, height) / (2 * distance)),
      );
    trim.vented.value = Number(photo === "mountains" || photo === "5613");
    applyBuild(a4, view, photo);
    hardware?.(view !== "Exterior" || !!trim.inspection.value);
    if (view === "Exterior") {
      controls.target.set(0, 1.01, 0);
      camera.position.set(-7.45, 1.32, 8.6);
      camera.fov = fit(5.54, 3.96, camera.position.distanceTo(controls.target));
      controls.minDistance = 2.55;
      controls.maxDistance = 29;
    } else if (view === "Engine") {
      controls.target.set(-1.48, 0.66, 0);
      camera.position.set(-3.4, 2.45, 0.82);
      camera.fov = fit(2.46, canvasHeight < 540 ? 2.66 : 2.45, 2.65);
      controls.minDistance = 0.8;
      controls.minAzimuthAngle = -2.7;
      controls.maxAzimuthAngle = -0.45;
      controls.maxPolarAngle = 1.35;
    } else if (view === "Brakes") {
      controls.target.set(-1.35, 0.34, 0.72);
      camera.position.set(-1.58, 0.451, 1.68);
      camera.fov = fit(0.734, 0.79, 1.18);
      controls.minAzimuthAngle = -1;
      controls.maxAzimuthAngle = 1;
      controls.minPolarAngle = 0.85;
      controls.maxPolarAngle = 1.83;
    } else {
      const eye = new THREE.Vector3(0.028, 1.126, 0.38);
      const direction = new THREE.Vector3(-0.64, 0.697, portrait ? 0.36 : 0.184)
        .sub(eye)
        .normalize();
      controls.target.copy(eye);
      camera.position.copy(eye).addScaledVector(direction, -0.001);
      controls.minDistance = 0.001;
      controls.maxDistance = 0.001;
      controls.maxPolarAngle = Math.PI - 0.05;
      camera.fov = portrait ? 85 : 69;
    }
    const position = angles.get(photo);
    const pose = inspectionPose(photo);
    camera.up.set(0, 1, 0);
    if (photo === "front") {
      // Match the crop and small phone roll in the head-on reference.
      const rotation = new THREE.Quaternion(
        0.02138834,
        0.70881411,
        0.03426556,
        -0.70423786,
      ).normalize();
      camera.position.set(-8.977823, 1.242665, -0.037603);
      camera.up.applyQuaternion(rotation);
      controls.target
        .set(0, 0, -6.91)
        .applyQuaternion(rotation)
        .add(camera.position);
      camera.fov = fit(1374, 1178, 5287.48);
      controls.minDistance = 0.28;
      controls.maxDistance = 20;
      controls.maxPolarAngle = Math.PI * 0.65;
    } else if (Object.hasOwn(walkaround, photo) || Object.hasOwn(frontclip, photo)) {
      // Preserve the phone's roll and
      // vertical field of view when opening them on a wider monitor.
      const front = Object.hasOwn(frontclip, photo);
      const data = front
        ? frontclip[photo as keyof typeof frontclip]
        : walkaround[photo as keyof typeof walkaround];
      const rotation = new THREE.Quaternion().fromArray(data, 3);
      camera.position.fromArray(data);
      camera.up.applyQuaternion(rotation);
      controls.target
        .set(0, 0, front ? (view === "Cockpit" ? -0.33 : -0.88) : -1.3)
        .applyQuaternion(rotation)
        .add(camera.position);
      camera.near = 0.012;
      camera.fov = front ? fit(322, 572, data[7]) : fit(270, 480, data[7]);
      controls.minDistance = 0.065;
      controls.maxDistance = 8;
      controls.maxPolarAngle = Math.PI - 0.01;
      controls.minAzimuthAngle = -Infinity;
      controls.maxAzimuthAngle = Infinity;
      controls.rotateSpeed = 0.37;
    } else if (pose) {
      controls.target.fromArray(pose.at);
      camera.position.fromArray(pose.eye);
      camera.near = 0.016;
      camera.fov = fit(pose.width, pose.width * (photo === "Steering" ? 0.95 : 0.575), pose.distance);
      controls.minDistance = 0.17;
      controls.maxDistance = pose.cabin ? 0.89 : 15;
      controls.maxPolarAngle = Math.PI * 0.65;
      controls.rotateSpeed = 0.4;
    } else if (position) {
      camera.position.fromArray(position);
      if (view === "Engine") {
        controls.target.set(-1.36, 0.808, 0.085);
        controls.maxDistance = 11;
        camera.fov = fit(
          3.48,
          2.68,
          camera.position.distanceTo(controls.target),
        );
      } else {
        controls.target.set(
          photo === "4417"
            ? 0.53
            : photo === "4418"
              ? 0.4
              : photo === "mountains"
                ? 0.036
                : -0.065,
          0.66,
          0,
        );
        camera.fov = fit(
          photo === "4418" ? 3.55 : portrait ? 5.06 : 5.55,
          photo === "4418" ? 2.25 : 3.0,
          camera.position.distanceTo(controls.target),
        );
      }
    }
    if (view !== "Exterior" || photo) {
      camera.position.y += model.position.y;
      controls.target.y += model.position.y;
    }
    controls.cursor.copy(controls.target);
    camera.updateProjectionMatrix();
    controls.update();
    requestFrame();
  }
  function zoom(steps: number) {
    if (view === "Cockpit") {
      camera.fov = THREE.MathUtils.clamp(
        camera.fov + 5 * steps,
        inspectionPose(photo) ? 9 : 28,
        95,
      );
      camera.updateProjectionMatrix();
    } else {
      camera.position
        .sub(controls.target)
        .multiplyScalar(Math.pow(1.18, steps))
        .add(controls.target);
    }
    controls.update();
    requestFrame();
  }
  function wheelZoom(event: WheelEvent) {
    if (view !== "Cockpit") return;
    event.preventDefault();
    zoom(THREE.MathUtils.clamp(event.deltaY / 70, -1, 1));
  }
  canvas.addEventListener("wheel", wheelZoom, { passive: false });
  function sizeCanvas() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height || (canvasWidth === width && canvasHeight === height)) return;
    canvasWidth = width;
    canvasHeight = height;
    camera.aspect = width / height;
    const ratio = Math.min(Math.max(devicePixelRatio, 1.25), 2, Math.sqrt(2500000 / (width * height)));
    renderer.setDrawingBufferSize(width, height, ratio);
    select(view, photo);
  }
  const resize = new ResizeObserver(sizeCanvas);
  releaseModel = () => {
    mirror?.dispose();
    resize.disconnect();
    canvas.removeEventListener("wheel", wheelZoom);
    cancelAnimationFrame(frame);
    model.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
    const textures = new Set<THREE.Texture>();
    materials.forEach((material) => {
      for (const item of Object.values(material))
        if (item instanceof THREE.Texture) textures.add(item);
      material.dispose();
    });
    textures.forEach((tex) => tex.dispose());
  };
  // The mirrors also render the car into linear offscreen targets. Prepare
  // that shader variant as well as the glass before the first camera switch.
  if (mirror) {
    const target = new THREE.WebGLRenderTarget(1, 1);
    renderer.setRenderTarget(target);
    try {
      await renderer.compileAsync(scene, camera);
    } finally {
      renderer.setRenderTarget(null);
      target.dispose();
    }
    signal.throwIfAborted();
    await renderer.compileAsync(mirror.prepare(), camera, scene);
    signal.throwIfAborted();
  }
  await renderer.compileAsync(scene, camera);
  signal.throwIfAborted();
  if (pending.view) {
    view = pending.view;
    photo = "";
  }
  equip(pending.wheels ?? defaultWheels);
  sizeCanvas();
  resize.observe(canvas);
  rotate(pending.spinning ?? (!photo && !matchMedia("(prefers-reduced-motion: reduce)").matches));
  initialized = true;
  draw(performance.now());
  return { select, zoom, rotate, equip, initialView: view };
}
