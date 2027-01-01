import * as THREE from "three";
import { pineMeshRange } from "./forest-shadows";
import { bufferPool, shadowReaches, type Draw, type Pass } from "./render-budget-buffers";
import { cullInstances, modelSphere, type Handler } from "./render-budget-instances";
import type { Layer, RearView, World } from "./world";

export { frameEnabled, renderBudgetEnabled } from "./render-budget-switch";

// Three allocates an RGBA8 colour target beside every shadow depth map.
// PCF and basic shadows only ever read depth, so give it one channel.
export function compactShadowMaps(renderer: THREE.WebGLRenderer, ...lights: (THREE.DirectionalLight | THREE.SpotLight)[]) {
  const type = renderer.shadowMap.type;
  if (type !== THREE.PCFShadowMap && type !== THREE.BasicShadowMap) return;
  if (type === THREE.BasicShadowMap && renderer.shadowMap.enabled) {
    // Three discards existing maps the first time it sees a changed type.
    const idle = new THREE.DirectionalLight();
    idle.shadow.autoUpdate = false;
    const pending = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = true;
    renderer.shadowMap.render([idle], new THREE.Scene(), idle.shadow.camera);
    renderer.shadowMap.needsUpdate = pending;
  }
  for (const light of lights) {
    const shadow = light.shadow;
    const { x, y } = shadow.mapSize;
    if (shadow.map || !light.castShadow || Math.max(x, y) > renderer.capabilities.maxTextureSize) continue;
    const depth = new THREE.DepthTexture(x, y, THREE.UnsignedIntType);
    depth.name = light.name + ".shadowMap";
    depth.format = THREE.DepthFormat;
    const pcf = type === THREE.PCFShadowMap;
    depth.compareFunction = pcf ? THREE.LessEqualCompare : null;
    depth.minFilter = depth.magFilter = pcf ? THREE.LinearFilter : THREE.NearestFilter;
    shadow.map = new THREE.WebGLRenderTarget(x, y, { format: THREE.RedFormat, depthTexture: depth });
    shadow.camera.updateProjectionMatrix();
    // Lighting skips the first pass on a moonless night once a map exists.
    shadow.needsUpdate = true;
  }
}

export interface RenderBudget extends Layer {
  enabled: boolean;
  dispose(): void;
}

// Per-view tree culling for wet weather, applied where Three submits each
// draw. Scene objects, their counts and their buffers stay untouched, so
// the layers that own them keep working unchanged. Install after warmup.
// Only the wet road keeps every shadow caster, which is where culling
// pays for itself. In the dry it costs more CPU time than it saves.
export function renderBudget(world: World): RenderBudget {
  const { renderer, scene, camera } = world;
  const pool = bufferPool(renderer);
  const handlers = new Map<THREE.Object3D, Handler>();
  let mirrors: RearView | undefined;
  const eye = camera.position;
  const receiving = Array.from({ length: 5 }, () => new Float64Array(24));
  let receivers = 0, reflected = false;
  const reflection = new Float64Array(24);
  const middle = pineMeshRange(world.mobile);
  const identity = new THREE.Matrix4();

  scene.updateMatrixWorld();
  scene.traverse(object => {
    const batch = object as THREE.InstancedMesh;
    if (!batch.isInstancedMesh || Array.isArray(batch.material) || !batch.matrixWorld.equals(identity)) return;
    if (!batch.instanceMatrix.count || batch.morphTexture) return;
    const geometry = batch.geometry, attributes = geometry.attributes;
    if (attributes.treeModel) {
      if (!batch.receiveShadow) return;
      const tier = attributes.treeModel.getX(0);
      const far = tier === 1 || tier === 5 ? middle + 14.05 : tier === 3 ? 175.05 : Infinity;
      const near = tier === 6 ? middle - 14.05 : 0;
      handlers.set(batch, cullInstances(pool, batch, {
        model: modelSphere(geometry, "branchOffset"), grow: 1.1, pad: .6,
        applies: () => true,
        reject: (_i, m, k, pass, s, o) => {
          const dx = m[k + 12] - eye.x, dz = m[k + 14] - eye.z, d = dx * dx + dz * dz;
          if (d > far * far || d < near * near) return true;
          // In the wet the forest keeps every caster. Drop those whose
          // shadow reaches none of this frame's views.
          if (!pass.shadow || !pass.ortho) return false;
          for (let v = 0; v < receivers; v++)
            if (shadowReaches(receiving[v], s[o], s[o + 1], s[o + 2], s[o + 3] + 1, pass.forward)) return false;
          return receivers > 0;
        },
      }));
    }
  });

  const ready = handlers.size > 0 && pool.allocate();

  const make = (): Pass => ({
    id: 0, camera, shadow: false, main: false, ortho: false, planes: new Float64Array(24),
    forward: new THREE.Vector3(), wet: false,
  });
  const view = make(), light = make();
  const clip = new THREE.Matrix4(), frustum = new THREE.Frustum();
  let serial = 0, active = false, lightId = 0;

  function aim(pass: Pass, cam: THREE.Camera) {
    pass.id = ++serial;
    pass.camera = cam;
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    frustum.planes.forEach(({ normal, constant }, i) => pass.planes.set([normal.x, normal.y, normal.z, constant], 4 * i));
    const e = cam.matrixWorld.elements;
    pass.forward.set(-e[8], -e[9], -e[10]).normalize();
    pass.ortho = !!(cam as THREE.OrthographicCamera).isOrthographicCamera;
  }

  const before = scene.onBeforeRender;
  scene.onBeforeRender = function (...args) {
    before.apply(this, args);
    const cam = args[2], target = renderer.getRenderTarget();
    // The mobile detail pass renders only the car on its own layer.
    active = ready && budget.enabled && cam.layers.isEnabled(0);
    if (!active) return;
    aim(view, cam);
    view.main = cam === camera;
    // The wet-road reflection is read through blurred mips.
    view.wet = !view.main && !!target?.texture.generateMipmaps;
    receivers = 0;
    const keep = (matrix: THREE.Matrix4) => {
      if (receivers === receiving.length) return;
      const out = receiving[receivers++];
      frustum.setFromProjectionMatrix(matrix);
      for (let i = 0; i < 6; i++) {
        const { normal, constant } = frustum.planes[i];
        out[4 * i] = normal.x; out[4 * i + 1] = normal.y; out[4 * i + 2] = normal.z; out[4 * i + 3] = constant;
      }
    };
    keep(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (view.wet) { reflection.set(view.planes); reflected = true; }
    if (reflected) receiving[receivers++].set(reflection);
    if (mirrors) for (const mirror of mirrors.views)
      keep(clip.multiplyMatrices(mirror.camera.projectionMatrix, mirror.camera.matrixWorldInverse));
    // A later view this frame would miss casters chosen for this one.
    if (!view.main && !view.wet) receivers = 0;
  };

  const original = renderer.renderBufferDirect;
  const draw = original as Draw;
  const submit: Draw = (cam, sc, geometry, material, object, group) => {
    if (!active) { draw(cam, sc, geometry, material, object, group); return; }
    const shadow = sc === null;
    if (!shadow && cam !== view.camera) { draw(cam, sc, geometry, material, object, group); return; }
    // Empty batches still cost a program and uniform setup.
    if ((object as THREE.InstancedMesh).isInstancedMesh && (object as THREE.InstancedMesh).count === 0) return;
    const handler = handlers.get(object);
    if (!handler) { draw(cam, sc, geometry, material, object, group); return; }
    if (!shadow) { handler(draw, view, cam, sc, material, object, group, geometry); return; }
    if (lightId !== view.id || light.camera !== cam) {
      lightId = view.id;
      aim(light, cam);
      light.shadow = true;
    }
    handler(draw, light, cam, sc, material, object, group, geometry);
  };
  if (ready) renderer.renderBufferDirect = submit;

  const render = renderer.render;
  renderer.render = function (root, cam) {
    const outer = active;
    active = false;
    try { render.call(this, root, cam); } finally { active = outer; }
  };

  const budget: RenderBudget = {
    enabled: true,
    update(_s, rear) { mirrors = rear; },
    dispose() {
      renderer.renderBufferDirect = original;
      renderer.render = render;
      scene.onBeforeRender = before;
      pool.dispose();
    },
  };
  scene.userData.renderBudget = budget;
  return budget;
}
