import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { editAll, poppingActive } from "./popping";

// Geomorphing for outcrops. Each level of detail slides its vertices
// onto the surface of the next coarser level over the last stretch
// before the switch, so the swap between meshes changes almost nothing.
// One mesh still draws each rock: no second pass and no dither.

// Share of the switch distance over which a level morphs.
const BAND = .3;
const FAR = 38; // rocks.ts switches to the distant mesh at 38 radii

type Attr = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

// Weld split vertices by position.
function weld(position: Attr) {
  const ids = new Map<string, number>(), of = new Int32Array(position.count), first: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const key = `${position.getX(i)},${position.getY(i)},${position.getZ(i)}`;
    let id = ids.get(key);
    if (id === undefined) { id = first.length; ids.set(key, id); first.push(i); }
    of[i] = id;
  }
  return { of, first };
}

// A middle level that keeps every vertex of the distant one, so the
// two can be morphed into each other.
export function nestedMiddle(source: THREE.BufferGeometry, far: THREE.BufferGeometry) {
  const { index, attributes: { position, normal } } = source;
  if (!MeshoptSimplifier.supported || !index || !far.index || !normal || !(position instanceof THREE.BufferAttribute) ||
      !(position.array instanceof Float32Array) || position.itemSize !== 3) return null;
  const { of } = weld(position);
  const kept = new Set<number>();
  for (const i of far.index.array) kept.add(of[i]);
  const lock = new Uint8Array(position.count);
  for (let i = 0; i < lock.length; i++) lock[i] = kept.has(of[i]) ? 1 : 0;
  const attrs = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) { attrs[3 * i] = normal.getX(i); attrs[3 * i + 1] = normal.getY(i); attrs[3 * i + 2] = normal.getZ(i); }
  const [indices, relative] = MeshoptSimplifier.simplifyWithAttributes(
    new Uint32Array(index.array), position.array, 3, attrs, 3, [0, 0, 0], lock, 3 * Math.floor(index.count / 6), .03, []);
  if (indices.length > index.count * .8) return null;
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes))
    if (name !== "retention") geometry.setAttribute(name, attribute);
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geometry.boundingSphere = source.boundingSphere;
  geometry.boundingBox = source.boundingBox;
  const size = source.boundingBox!.getSize(new THREE.Vector3());
  // Same switch rule as landform-lod.ts.
  const perScale = Math.max(relative, .004) * Math.max(size.x, size.y, size.z) * 300;
  return { geometry, perScale, reach: (matrix: THREE.Matrix4) => perScale * matrix.getMaxScaleOnAxis() };
}

// Target position, normal and occlusion of every vertex of `fine` on
// the surface of `coarse`.
export function morphTargets(fine: THREE.BufferGeometry, coarse: THREE.BufferGeometry) {
  const { position, normal, color } = fine.attributes;
  const n = position.count;
  const { of, first } = weld(position);
  const P = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
  const N = (i: number) => new THREE.Vector3().fromBufferAttribute(normal, i);
  const idx = coarse.index!.array;
  const tris: { t: THREE.Triangle; i: number[]; f: THREE.Vector3; c: THREE.Vector3; r: number }[] = [];
  const survivors = new Map<number, Set<number>>();
  for (let k = 0; k < idx.length; k += 3) {
    const i = [idx[k], idx[k + 1], idx[k + 2]];
    const t = new THREE.Triangle(P(i[0]), P(i[1]), P(i[2]));
    const c = t.getMidpoint(new THREE.Vector3());
    const r = Math.sqrt(Math.max(c.distanceToSquared(t.a), c.distanceToSquared(t.b), c.distanceToSquared(t.c)));
    tris.push({ t, i, f: t.getNormal(new THREE.Vector3()), c, r });
    for (const v of i) { let s = survivors.get(of[v]); if (!s) survivors.set(of[v], s = new Set()); s.add(v); }
  }
  // Bucket the coarse faces on a coarse grid to keep the search short.
  const box = new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute);
  const G = 6, ext = box.getSize(new THREE.Vector3()), pad = .06 * Math.max(ext.x, ext.y, ext.z);
  const cell = (x: number, a: "x" | "y" | "z") => Math.min(G - 1, Math.max(0, Math.floor((x - box.min[a]) / Math.max(ext[a], 1e-6) * G)));
  const grid: (typeof tris)[] = Array.from({ length: G * G * G }, () => []);
  for (const tri of tris) {
    const { c, r } = tri, e = r + pad;
    for (let x = cell(c.x - e, "x"); x <= cell(c.x + e, "x"); x++) for (let y = cell(c.y - e, "y"); y <= cell(c.y + e, "y"); y++)
      for (let z = cell(c.z - e, "z"); z <= cell(c.z + e, "z"); z++) grid[(x * G + y) * G + z].push(tri);
  }
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), ao = new Float32Array(n);
  const hit = new THREE.Vector3(), bary = new THREE.Vector3();
  const used = new Set<number>(fine.index!.array);
  // One landing point per welded vertex keeps hard seams closed.
  const landing = new Map<number, { at: THREE.Vector3; near: typeof tris }>();
  for (const v of used) {
    const w = of[v];
    if (survivors.has(w) || landing.has(w)) continue;
    const p = P(first[w]), at = p.clone();
    let best = Infinity;
    const near: typeof tris = [];
    const search = (list: typeof tris) => { for (const tri of list) {
      const gap = tri.c.distanceTo(p) - tri.r;
      if (gap > 0 && gap * gap > best + 1e-4) continue;
      tri.t.closestPointToPoint(p, hit);
      const d = hit.distanceToSquared(p);
      if (d < best) { best = d; at.copy(hit); }
      if (d <= best + 1e-4) near.push(tri);
    } };
    search(grid[(cell(p.x, "x") * G + cell(p.y, "y")) * G + cell(p.z, "z")]);
    if (best > pad * pad) { best = Infinity; near.length = 0; search(tris); }
    landing.set(w, { at, near });
  }
  for (const v of used) {
    const w = of[v], own = N(v), out = new THREE.Vector3();
    const same = survivors.get(w);
    let shade = 0;
    if (same) {
      // Of the copies at this point, take the closest in direction.
      let pick = v, score = -Infinity;
      for (const c of same) { const s = c === v ? 2 : N(c).dot(own); if (s > score) { score = s; pick = c; } }
      out.copy(N(pick)); shade = color.getX(pick);
      P(v).toArray(pos, 3 * v);
    } else {
      const { at, near } = landing.get(w)!;
      let best = Infinity, face = near[0] ?? tris[0];
      for (const tri of near) {
        tri.t.closestPointToPoint(at, hit);
        // Among faces touching the point prefer the one facing alike.
        const d = hit.distanceToSquared(at) + 1e-6 * (1 - tri.f.dot(own));
        if (d < best) { best = d; face = tri; }
      }
      face.t.closestPointToPoint(at, hit);
      if (!face.t.getBarycoord(hit, bary)) bary.set(1, 0, 0);
      const wt = [bary.x, bary.y, bary.z];
      face.i.forEach((c, j) => { out.addScaledVector(N(c), wt[j]); shade += color.getX(c) * wt[j]; });
      if (out.lengthSq() < 1e-8) out.copy(own); else out.normalize();
      at.toArray(pos, 3 * v);
    }
    out.toArray(nor, 3 * v); ao[v] = shade;
  }
  return { pos, nor, ao };
}

function attach(fine: THREE.BufferGeometry, coarse: THREE.BufferGeometry | null, perScale: number) {
  const n = fine.attributes.position.count;
  const a = new Float32Array(n * 4), b = new Float32Array(n * 4);
  if (coarse) {
    const { pos, nor, ao } = morphTargets(fine, coarse);
    for (let i = 0; i < n; i++) {
      a.set([pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], perScale], 4 * i);
      b.set([nor[3 * i], nor[3 * i + 1], nor[3 * i + 2], ao[i]], 4 * i);
    }
  }
  fine.setAttribute("r5Morph", new THREE.BufferAttribute(a, 4));
  fine.setAttribute("r5MorphN", new THREE.BufferAttribute(b, 4));
}

const vertex: [string, string][] = [
  ["#include <common>", `#include <common>
attribute vec4 r5Morph;   // target position, switch distance per unit scale
attribute vec4 r5MorphN;  // target normal and occlusion
uniform vec4 r5Eye;       // main camera and its focal scale`],
  ["#include <color_vertex>", `#include <color_vertex>
float r5T = 0.;
if (r5Morph.w > 0.) {
  float r5S = sqrt(max(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), max(dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz))));
  float r5End = max(r5Morph.w * r5S * r5Eye.w, 1e-3);
  r5T = smoothstep(${(1 - BAND).toFixed(2)} * r5End, r5End, distance(instanceMatrix[3].xyz, r5Eye.xyz));
  #ifdef USE_COLOR_ALPHA
  vColor.rgb *= mix(1., r5MorphN.w / max(color.r, 1e-3), r5T);
  #endif
}`],
  ["#include <beginnormal_vertex>", `#include <beginnormal_vertex>
if (r5T > 0.) { vec3 r5N = mix(objectNormal, r5MorphN.xyz, r5T); if (dot(r5N, r5N) > 1e-6) objectNormal = normalize(r5N); }`],
  ["#include <begin_vertex>", `#include <begin_vertex>
transformed = mix(transformed, r5Morph.xyz, r5T);`],
];

export const morphVertex = (source: string) => editAll(source, vertex);

type Group = { mesh: THREE.InstancedMesh; lod: THREE.BufferGeometry | null; mid: { geometry: THREE.BufferGeometry; reach: (m: THREE.Matrix4) => number } | null };

export const rockMorphOn = (world: { mobile?: boolean; renderer?: unknown }) => poppingActive(world);

// Installs the morph on the shared outcrop material. Call before the
// first compile, with the batches of all three levels.
export function morphRocks(camera: THREE.PerspectiveCamera, material: THREE.Material, groups: Group[],
  middle: { mesh: THREE.InstancedMesh }[] | null, distant: { mesh: THREE.InstancedMesh }[] | null) {
  if (!middle || !distant) return;
  groups.forEach((group, i) => {
    const far = distant[i].mesh.geometry, mid = middle[i].mesh.geometry;
    const farScale = FAR * group.mesh.geometry.boundingSphere!.radius;
    const midScale = Math.min(group.mid!.reach(new THREE.Matrix4()), farScale);
    attach(group.mesh.geometry, mid, midScale);
    attach(mid, far, farScale);
    attach(far, null, 0);
  });
  const eye = new THREE.Vector4();
  const follow = () => { eye.set(camera.position.x, camera.position.y, camera.position.z, camera.projectionMatrix.elements[5]); };
  for (const { mesh } of [...groups, ...middle]) mesh.onBeforeRender = follow;
  const prior = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + "/r5morph";
  material.onBeforeCompile = function (shader, renderer) {
    prior.call(this, shader, renderer);
    const code = morphVertex(shader.vertexShader);
    if (!code) return;
    shader.uniforms.r5Eye = { value: eye };
    shader.vertexShader = code;
  };
}
