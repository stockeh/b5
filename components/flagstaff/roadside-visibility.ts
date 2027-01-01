import * as THREE from "three";

// These triangles or instances run in order along the road. Trim
// off-camera blocks for each view, including the sun and headlamps,
// without splitting draws or rewriting GPU buffers.
export function trimRoadside(mesh: THREE.Mesh, triangles = 768) {
  const hardware = mesh instanceof THREE.InstancedMesh ? mesh : null;
  const { geometry } = mesh;
  const { index, attributes: { position } } = geometry;
  const total = hardware ? hardware.count : index?.count ?? 0;
  const block = hardware ? 16 : 3 * triangles;
  if (total < block * 4) return;
  const boxes: THREE.Box3[] = [];
  const matrix = new THREE.Matrix4();
  if (hardware) {
    const instance = new THREE.Box3();
    geometry.computeBoundingBox();
    for (let i = 0; i < total; i++) {
      if (i % block === 0) boxes.push(new THREE.Box3());
      hardware.getMatrixAt(i, matrix);
      instance.copy(geometry.boundingBox!).applyMatrix4(matrix);
      boxes[boxes.length - 1].union(instance);
    }
  } else if (index) {
    const point = new THREE.Vector3();
    for (let i = 0; i < total; i++) {
      if (i % block === 0) boxes.push(new THREE.Box3());
      boxes[boxes.length - 1].expandByPoint(point.fromBufferAttribute(position, index.getX(i)));
    }
  }
  const view = new THREE.Frustum();
  function select(camera: THREE.Camera) {
    // Route warmup temporarily overrides the draw range on every mesh.
    if (!mesh.frustumCulled) return;
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    view.setFromProjectionMatrix(matrix);
    let end = boxes.length;
    while (end && !view.intersectsBox(boxes[end - 1])) end--;
    if (hardware) {
      // WebGL 2 instancing only supports a prefix of the instance stream.
      hardware.count = Math.min(total, end * block);
    } else {
      let start = 0;
      while (start < end && !view.intersectsBox(boxes[start])) start++;
      geometry.setDrawRange(start * block, Math.min(total, end * block) - start * block);
    }
  }
  mesh.onBeforeRender = (_renderer, _scene, camera) => select(camera);
  mesh.onBeforeShadow = (_renderer, _scene, _eye, camera) => select(camera);
  mesh.onAfterRender = mesh.onAfterShadow = () => {
    if (hardware) hardware.count = total;
    else if (mesh.frustumCulled) geometry.setDrawRange(0, Infinity);
  };
}
