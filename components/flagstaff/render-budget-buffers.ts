import * as THREE from "three";

type Samples = Float32Array | Int16Array | Uint16Array | Uint32Array | Uint8Array | Int8Array;

export type Draw = (
  camera: THREE.Camera, scene: THREE.Scene, geometry: THREE.BufferGeometry,
  material: THREE.Material, object: THREE.Object3D, group: THREE.GeometryGroup,
) => void;

// What one render call, or one light's depth pass, can see.
export interface Pass {
  id: number;
  camera: THREE.Camera;
  shadow: boolean;
  main: boolean;
  ortho: boolean;
  // Six normalized planes, xyz + constant.
  planes: Float64Array;
  // Unit direction the light or camera looks along.
  forward: THREE.Vector3;
  // The blurred planar reflection under wet asphalt.
  wet: boolean;
}

// Whether a sphere's shadow along `ray` can reach anything inside the planes.
export function shadowReaches(p: Float64Array, x: number, y: number, z: number, r: number, ray: THREE.Vector3) {
  let start = 0, end = Infinity;
  for (let i = 0; i < 24; i += 4) {
    const d = p[i] * x + p[i + 1] * y + p[i + 2] * z + p[i + 3] + r;
    const rate = -(p[i] * ray.x + p[i + 1] * ray.y + p[i + 2] * ray.z);
    if (rate > 0) end = Math.min(end, d / rate);
    else if (rate < 0) start = Math.max(start, d / rate);
    else if (d < 0) return false;
    if (end < start) return false;
  }
  return true;
}

export function sphereVisible(p: Float64Array, x: number, y: number, z: number, r: number) {
  for (let i = 0; i < 24; i += 4) {
    if (p[i] * x + p[i + 1] * y + p[i + 2] * z + p[i + 3] < -r) return false;
  }
  return true;
}

export interface Stream<T extends Samples = Samples> {
  array: T;
  attribute: THREE.BufferAttribute;
  upload(start: number, count: number): void;
}

// Three uploads vertex attributes before it asks each object how many
// instances this camera needs. These buffers are allocated by Three
// during loading and then filled at draw time through the copy binding,
// which Three's WebGL renderer never uses.
export function bufferPool(renderer: THREE.WebGLRenderer) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const carrier = new THREE.BufferGeometry();
  const owned: THREE.BufferGeometry[] = [];
  type Stored = THREE.BufferAttribute | THREE.InterleavedBuffer;
  const handles = new Map<Stored, WebGLBuffer>();
  const watched: Stored[] = [];
  function uploader(key: Stored, array: Samples) {
    watched.push(key);
    return (start: number, length: number) => {
      const handle = handles.get(key);
      if (!handle || length <= 0) return;
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, handle);
      gl.bufferSubData(gl.COPY_WRITE_BUFFER, start * array.BYTES_PER_ELEMENT, array, start, length);
    };
  }
  let count = 0;

  function stream<T extends Samples>(array: T, size: number, normalized = false): Stream<T> {
    const attribute = new THREE.InstancedBufferAttribute(array, size, normalized);
    attribute.setUsage(THREE.DynamicDrawUsage);
    carrier.setAttribute("s" + count++, attribute);
    return { array, attribute, upload: uploader(attribute, array) };
  }

  function interleaved(array: Float32Array, stride: number) {
    const buffer = new THREE.InstancedInterleavedBuffer(array, stride, 1);
    buffer.setUsage(THREE.DynamicDrawUsage);
    carrier.setAttribute("s" + count++, new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    return { array, buffer, upload: uploader(buffer, array) };
  }

  // A second index range over the same vertices.
  function variant(source: THREE.BufferGeometry, index: THREE.BufferAttribute | null, keepInstances = true) {
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(source.attributes)) {
      const per = (attribute as THREE.InstancedBufferAttribute).isInstancedBufferAttribute &&
        (attribute as THREE.InstancedBufferAttribute).meshPerAttribute === 1;
      if (keepInstances || !per) geometry.setAttribute(name, attribute);
    }
    geometry.setIndex(index);
    geometry.boundingSphere = source.boundingSphere;
    geometry.boundingBox = source.boundingBox;
    owned.push(geometry);
    return geometry;
  }

  function allocate() {
    const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
    const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
    const scene = new THREE.Group();
    const position = new THREE.BufferAttribute(new Float32Array(9), 3);
    carrier.setAttribute("position", position);
    carrier.setDrawRange(0, 0);
    const mesh = new THREE.Mesh(carrier, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const create = gl.createBuffer;
    let last: WebGLBuffer | null = null;
    gl.createBuffer = () => (last = create.call(gl));
    for (const attribute of watched) attribute.onUpload(() => { if (last) handles.set(attribute, last); });
    const previous = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.render(scene, new THREE.Camera());
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous);
      delete (gl as { createBuffer?: unknown }).createBuffer;
      if (gl.createBuffer !== create) gl.createBuffer = create;
      for (const attribute of watched) attribute.onUpload(() => {});
      material.dispose();
      target.dispose();
    }
    owned.push(carrier);
    return watched.every(attribute => handles.has(attribute));
  }

  return {
    stream, interleaved, variant, allocate,
    dispose() {
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
      for (const geometry of owned) geometry.dispose();
      handles.clear();
    },
  };
}

export type BufferPool = ReturnType<typeof bufferPool>;

// A private copy of an InstancedMesh's per-instance attributes. Float
// channels share one interleaved buffer, so a refill is a single upload.
export function instanceSubset(pool: BufferPool, mesh: THREE.InstancedMesh, capacity: number) {
  const sources: [string, THREE.InstancedBufferAttribute][] = [["instanceMatrix", mesh.instanceMatrix]];
  if (mesh.instanceColor) sources.push(["instanceColor", mesh.instanceColor]);
  for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) {
    const per = attribute as THREE.InstancedBufferAttribute;
    if (per.isInstancedBufferAttribute && per.meshPerAttribute === 1) sources.push([name, per]);
  }
  const views: [string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute][] = [];
  const floats = sources.filter(([, a]) => a.array instanceof Float32Array);
  const stride = floats.reduce((n, [, a]) => n + a.itemSize, 0);
  const packed = pool.interleaved(new Float32Array(capacity * stride), stride);
  const out = packed.array;
  const channels: { from: Float32Array; size: number; at: number }[] = [];
  let at = 0;
  for (const [name, a] of floats) {
    views.push([name, new THREE.InterleavedBufferAttribute(packed.buffer, a.itemSize, at, a.normalized)]);
    channels.push({ from: a.array as Float32Array, size: a.itemSize, at });
    at += a.itemSize;
  }
  const others = sources.filter(([, a]) => !(a.array instanceof Float32Array)).map(([name, a]) => {
    const Kind = a.array.constructor as new (n: number) => Samples;
    const to = pool.stream(new Kind(capacity * a.itemSize), a.itemSize, a.normalized);
    views.push([name, to.attribute]);
    return { from: a.array, size: a.itemSize, to };
  });
  return {
    capacity,
    geometry(index: THREE.BufferAttribute | null) {
      const geometry = pool.variant(mesh.geometry, index, false);
      for (const [name, view] of views) geometry.setAttribute(name, view);
      return geometry;
    },
    copy(from: number, to: number) {
      const base = to * stride;
      for (let c = 0; c < channels.length; c++) {
        const channel = channels[c], src = channel.from, size = channel.size;
        const a = from * size, b = base + channel.at;
        for (let k = 0; k < size; k++) out[b + k] = src[a + k];
      }
      for (let c = 0; c < others.length; c++) {
        const other = others[c], src = other.from, size = other.size, dst = other.to;
        for (let k = 0; k < size; k++) dst.array[to * size + k] = src[from * size + k];
      }
    },
    flush(count: number) {
      packed.upload(0, count * stride);
      for (const { size, to } of others) to.upload(0, count * size);
    },
  };
}
