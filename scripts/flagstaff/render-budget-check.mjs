import assert from "node:assert/strict";
import * as THREE from "three";
import { source } from "./test-source.mjs";

const { frameEnabled, renderBudgetEnabled } = await source("render-budget-switch");
const { bufferPool, shadowReaches, sphereVisible } = await source("render-budget-buffers");
const { cullInstances, modelSphere } = await source("render-budget-instances");

assert.equal(renderBudgetEnabled(""), true);
assert.equal(renderBudgetEnabled("?wet=.7&performance=1"), true);
assert.equal(renderBudgetEnabled("?performance=0"), false);
assert.equal(renderBudgetEnabled("?gfx=0"), false);
assert.equal(frameEnabled("?performance=0"), true);
assert.equal(frameEnabled("?frame=0"), false);
assert.equal(frameEnabled("?gfx=0"), false);

// A stand-in renderer that only "allocates" buffers.
const gl = { COPY_WRITE_BUFFER: 1, createBuffer: () => ({}), bindBuffer() {}, bufferSubData() {} };
const renderer = {
  autoClear: true,
  getContext: () => gl,
  getRenderTarget: () => null,
  setRenderTarget() {},
  render(root) {
    root.traverse(o => {
      if (!o.geometry) return;
      for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) {
        const stored = a?.data ?? a;
        if (stored && !stored.seen) { stored.seen = true; gl.createBuffer(); stored.onUploadCallback(); }
      }
    });
  },
};
const pool = bufferPool(renderer);

function pass(camera, extra = {}) {
  camera.updateMatrixWorld();
  const f = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  return {
    id: Math.random(), camera, shadow: false, main: true, ortho: false, wet: false, focal: 500,
    planes: Float64Array.from(f.planes.flatMap(p => [p.normal.x, p.normal.y, p.normal.z, p.constant])),
    eye: camera.position.clone(), forward: camera.getWorldDirection(new THREE.Vector3()), ...extra,
  };
}
const camera = new THREE.PerspectiveCamera(60, 16 / 9, .25, 500);
camera.position.set(0, 2, 0);
camera.lookAt(0, 2, -10);
const view = pass(camera);
assert.ok(sphereVisible(view.planes, 0, 2, -10, 1));
assert.ok(!sphereVisible(view.planes, 0, 2, 10, 1));
// A caster behind the eye still shades the view when light travels forward.
assert.ok(shadowReaches(view.planes, 0, 10, 10, 1, new THREE.Vector3(0, -.3, -1).normalize()));
assert.ok(!shadowReaches(view.planes, 0, 10, 10, 1, new THREE.Vector3(0, -.3, 1).normalize()));

// Instance subsets keep order and restore the owner's count.
{
  const geometry = new THREE.SphereGeometry(1, 24, 24);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 6);
  [-20, 20, -30, 30, -40, 40].forEach((z, i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 2, z)));
  const cull = cullInstances(pool, mesh, { model: modelSphere(geometry), applies: () => true });
  let seen;
  cull((_c, _s, g) => { seen = [mesh.count, [0, 1, 2].map(i => g.attributes.instanceMatrix.array[i * 16 + 14])]; },
    view, camera, null, mesh.material, mesh, null, geometry);
  assert.deepEqual(seen, [3, [-20, -30, -40]]);
  assert.equal(mesh.count, 6);
}

assert.ok(pool.allocate());
console.log("render budget checks passed");
