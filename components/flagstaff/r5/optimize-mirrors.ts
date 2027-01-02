import * as THREE from "three";
import { bufferPool, type Draw, type Pass } from "../render-budget-buffers";
import { cullInstances, modelSphere, type Handler } from "../render-budget-instances";
import type { Layer, RearView, World } from "../world";
import { r5Active } from "./optimize-switch";

// Trims what the cockpit mirrors draw without changing their picture.
//
// Car: about thirty parts of the body and running gear pass frustum
// culling in each mirror yet never show a pixel, because the shell or
// the cabin hides them. The lists below come from an ID render of the
// stock car over the whole range of head movement while seated upright.
// They apply only while the merged trim is drawn, which means the car is
// intact. Shadow passes are untouched.
//
// Rocks: outcrops are gathered once for the main view and all mirrors,
// so each mirror also drew the full-detail blocks ahead of the car.

// 1: hidden from every mirror. 2: hidden from the interior mirror only.
const groups = /^(Hub[FR][LR]|Damper[FR][LR]|A4(Bonnet|Lights|Front|Sills|Rear|Tail|Mirrors|Rolling)|Shift boot|Column tilt|Steering wheel|Tachometer|Speedometer|Fuel gauge|Accelerator|Brake pedal|Gear lever)$/;
const everywhere = /^B5 (undercarriage|tail_light_lod0|textured_reflector|frame|detail_glass_red|reverse_light_lod0|detail_glass_clear|black_glass|windshield backing|bump_plastic3|plastic2|tweeters)$/;
const inside = /^(B5 body|B5 matte_colors|Door pull pearl)$/;
const stock = ["Bonnet", "Lights", "Front", "Sills", "Rear", "Tail", "Mirrors", "Rolling"];
// Merged trim that stays below the beltline.
const BELTLINE = 1;

// Where the driver's eye travels in model space while seated upright,
// including the sway under braking. Leaning toward the pedals leaves
// this box and uncovers more of the cabin.
export function upright({ x, y, z }: THREE.Vector3) {
  return Math.abs(y - 1.12) < .002 && x > -.005 && x < .12 && z > .27 && z < .435;
}

export function hiddenParts(model: THREE.Object3D) {
  const hidden = new Map<THREE.Object3D, number>();
  let trim: THREE.Object3D | undefined;
  let donor = false;
  model.traverse(o => { if (o.name.startsWith("S4") && stock.includes(o.name.slice(2))) donor = true; });
  if (donor || !model.getObjectByName("B5Shell") || !model.getObjectByName("A4Mirrors")) return { hidden, trim };
  const box = new THREE.Box3();
  const visit = (o: THREE.Object3D, covered: boolean, shell: boolean) => {
    covered ||= groups.test(o.name);
    shell ||= o.name === "B5Shell";
    const mesh = o as THREE.Mesh, m = mesh.material as THREE.Material | undefined;
    if (mesh.isMesh && m && !Array.isArray(m)) {
      if (covered) hidden.set(o, 1);
      else if (o.name === "Merged trim" && o.parent === model) {
        trim ??= o;
        box.setFromBufferAttribute(mesh.geometry.attributes.position as THREE.BufferAttribute);
        if (box.max.y < BELTLINE) hidden.set(o, 1);
      } else if (shell && everywhere.test(m.name)) hidden.set(o, 1);
      else if (shell && inside.test(m.name)) hidden.set(o, 2);
    }
    for (const child of o.children) visit(child, covered, shell);
  };
  visit(model, false, false);
  return { hidden, trim };
}

export function mirrorTrim(world: Pick<World, "mobile" | "renderer" | "scene" | "camera">, model: THREE.Object3D,
  on = r5Active("optimize", world)): Layer | null {
  if (!on) return null;
  const { renderer, scene } = world;
  const { hidden, trim } = hiddenParts(model);

  const pool = bufferPool(renderer);
  const rocks = new Map<THREE.Object3D, Handler>();
  const identity = new THREE.Matrix4();
  scene.updateMatrixWorld();
  for (const o of scene.children) {
    const batch = o as THREE.InstancedMesh;
    if (!batch.isInstancedMesh || batch.castShadow || !batch.geometry.attributes.retention ||
        !batch.instanceMatrix.count || !batch.matrixWorld.equals(identity)) continue;
    // Distant rocks fade through this attribute while their matrices hold still.
    const fade = batch.geometry.attributes.retention as THREE.InstancedBufferAttribute;
    rocks.set(batch, cullInstances(pool, batch, { model: modelSphere(batch.geometry), grow: 1.1, pad: .5,
      applies: () => true, version: () => fade.version }));
  }
  if (rocks.size && !pool.allocate()) rocks.clear();
  if (!trim && !rocks.size) return null;

  let mirrors: RearView | undefined;
  const head = new THREE.Vector3();
  const pass: Pass = { id: 0, camera: world.camera, shadow: false, main: false, ortho: false,
    planes: new Float64Array(24), forward: new THREE.Vector3(), wet: false };
  let draw = renderer.renderBufferDirect as Draw;
  let limit = 3;
  const submit: Draw = (cam, sc, geometry, material, object, group) => {
    // Shadow draws arrive without a scene.
    if (sc && cam === pass.camera) {
      const h = hidden.get(object);
      if (h !== undefined && h <= limit) return;
      const rock = rocks.get(object);
      if (rock) { rock(draw, pass, cam, sc, material, object, group, geometry); return; }
    }
    draw(cam, sc, geometry, material, object, group);
  };
  const render = renderer.render;
  const wrapped: typeof render = function (root, cam) {
    const view = root === scene && cam !== world.camera ? mirrors?.views.find(v => v.camera === cam) : undefined;
    if (!view) { render.call(renderer, root, cam); return; }
    const target = renderer.getRenderTarget();
    // Only the interior mirror is wider than three to one.
    limit = trim?.visible && upright(model.worldToLocal(head.copy(world.camera.position))) ? 1 : 0;
    if (limit && target && target.width > 3 * target.height) limit = 2;
    pass.id++; pass.camera = cam;
    view.frustum.planes.forEach(({ normal, constant }, i) => {
      pass.planes[4 * i] = normal.x; pass.planes[4 * i + 1] = normal.y; pass.planes[4 * i + 2] = normal.z; pass.planes[4 * i + 3] = constant;
    });
    // Wet weather installs its own filter after this one.
    const outer = renderer.renderBufferDirect;
    draw = outer as Draw;
    renderer.renderBufferDirect = submit;
    try { render.call(renderer, root, cam); } finally { renderer.renderBufferDirect = outer; }
  };
  renderer.render = wrapped;
  return {
    update(_s, rear) { mirrors = rear; },
    dispose() {
      mirrors = undefined;
      if (renderer.render === wrapped) renderer.render = render;
      pool.dispose();
    },
  };
}
