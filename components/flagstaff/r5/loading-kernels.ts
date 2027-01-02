import * as THREE from "three";

// Fused versions of Three's per-vertex geometry passes. They work on the
// raw float arrays in the same order and with the same rounding as the
// originals, so results are bit-identical. Anything unusual (interleaved,
// quantized, morphed or non-finite input) takes the original path.

type Attr = THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
function plain(a: Attr): Float32Array | null {
  const b = a as THREE.BufferAttribute | undefined;
  return b && b.isBufferAttribute && b.itemSize === 3 && !b.normalized && b.array instanceof Float32Array &&
    b.array.length === b.count * 3 ? b.array : null;
}

function normalize(n: Float32Array) {
  for (let i = 0; i < n.length; i += 3) {
    const x = n[i], y = n[i + 1], z = n[i + 2];
    const k = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * k; n[i + 1] = y * k; n[i + 2] = z * k;
  }
}

export function vertexNormals(p: Float32Array, n: Float32Array, index: ArrayLike<number> | null) {
  if (index) {
    n.fill(0);
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
      const bx = p[b], by = p[b + 1], bz = p[b + 2];
      const ux = p[c] - bx, uy = p[c + 1] - by, uz = p[c + 2] - bz;
      const vx = p[a] - bx, vy = p[a + 1] - by, vz = p[a + 2] - bz;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      n[a] += x; n[a + 1] += y; n[a + 2] += z;
      n[b] += x; n[b + 1] += y; n[b + 2] += z;
      n[c] += x; n[c + 1] += y; n[c + 2] += z;
    }
  } else {
    for (let a = 0; a < p.length; a += 9) {
      const bx = p[a + 3], by = p[a + 4], bz = p[a + 5];
      const ux = p[a + 6] - bx, uy = p[a + 7] - by, uz = p[a + 8] - bz;
      const vx = p[a] - bx, vy = p[a + 1] - by, vz = p[a + 2] - bz;
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
      for (let k = a; k < a + 9; k += 3) { n[k] = x; n[k + 1] = y; n[k + 2] = z; }
    }
  }
  normalize(n);
}

// Returns false when the input has non-finite values.
export function boundingSphere(p: Float32Array, out: THREE.Sphere) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); z0 = Math.min(z0, z);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y); z1 = Math.max(z1, z);
  }
  const cx = (x0 + x1) * .5, cy = (y0 + y1) * .5, cz = (z0 + z1) * .5;
  let r = 0;
  for (let i = 0; i < p.length; i += 3) {
    const dx = cx - p[i], dy = cy - p[i + 1], dz = cz - p[i + 2];
    r = Math.max(r, dx * dx + dy * dy + dz * dz);
  }
  if (!Number.isFinite(r)) return false;
  out.center.set(cx, cy, cz);
  out.radius = Math.sqrt(r);
  return true;
}

const proto = THREE.BufferGeometry.prototype;
const original = { normals: proto.computeVertexNormals, normalize: proto.normalizeNormals, sphere: proto.computeBoundingSphere };
const scratch = new THREE.Sphere();

function computeVertexNormals(this: THREE.BufferGeometry) {
  const p = plain(this.attributes.position), index = this.index;
  let normal = this.attributes.normal as THREE.BufferAttribute | undefined;
  const fresh = !normal || normal.count !== this.attributes.position?.count;
  if (!p || (!fresh && !plain(normal)) || this.normalizeNormals !== normalizeNormals ||
      (index ? !index.isBufferAttribute || index.count % 3 || index.array.length !== index.count : p.length % 9))
    return original.normals.call(this);
  if (fresh) this.setAttribute("normal", normal = new THREE.BufferAttribute(new Float32Array(p.length), 3));
  vertexNormals(p, normal!.array as Float32Array, index ? index.array : null);
  normal!.needsUpdate = true;
}
function normalizeNormals(this: THREE.BufferGeometry) {
  const n = plain(this.attributes.normal);
  if (n) normalize(n); else original.normalize.call(this);
}
function computeBoundingSphere(this: THREE.BufferGeometry) {
  const p = plain(this.attributes.position);
  if (!p || !p.length || this.morphAttributes.position || !boundingSphere(p, scratch)) return original.sphere.call(this);
  if (this.boundingSphere === null) this.boundingSphere = new THREE.Sphere();
  this.boundingSphere.center.copy(scratch.center);
  this.boundingSphere.radius = scratch.radius;
}

// Installs the kernels and returns the function that removes them.
export function fuseGeometry() {
  proto.computeVertexNormals = computeVertexNormals;
  proto.normalizeNormals = normalizeNormals;
  proto.computeBoundingSphere = computeBoundingSphere;
  return () => {
    proto.computeVertexNormals = original.normals;
    proto.normalizeNormals = original.normalize;
    proto.computeBoundingSphere = original.sphere;
  };
}
