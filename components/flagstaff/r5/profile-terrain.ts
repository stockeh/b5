import * as THREE from "three";
import type { World } from "../world";
import { fuseDraws } from "./profile-switch";

// Submits only the bands of a terrain ring that a camera can see. The
// ring's index buffer already stores each patch row by row, so a band is
// a contiguous range of it: nothing is copied or uploaded. Mirrors used
// to draw every ring whole, and the main view kept hidden patches that
// sat ahead of a visible one.

interface Patch { i0: number; i1: number; j0: number; j1: number; end: number }
const BAND = 8; // Rows per band.
const GAP = 6000; // Bridge hidden gaps shorter than this many indices.

const frustum = new THREE.Frustum(), clip = new THREE.Matrix4(), planes = new Float64Array(24);
const starts = new Int32Array(256), counts = new Int32Array(256);
let runs = 0;

function aim(camera: THREE.Camera) {
  frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  for (let i = 0; i < 6; i++) {
    const { normal, constant } = frustum.planes[i];
    planes[4 * i] = normal.x; planes[4 * i + 1] = normal.y; planes[4 * i + 2] = normal.z; planes[4 * i + 3] = constant;
  }
}
function seen(b: Float64Array, o: number) {
  for (let i = 0; i < 24; i += 4) {
    const x = planes[i], y = planes[i + 1], z = planes[i + 2];
    if (x * b[x > 0 ? o + 3 : o] + y * b[y > 0 ? o + 4 : o + 1] + z * b[z > 0 ? o + 5 : o + 2] + planes[i + 3] < 0) return false;
  }
  return true;
}

export function terrainBands(world: World, mesh: THREE.Mesh, patches: Patch[], vertices: Float32Array, stride: number,
  rows: Uint16Array, cols: Uint16Array, step: number, radius: number, on = fuseDraws("terrain", world)) {
  if (!on) return null;
  const geometry = mesh.geometry;
  const gl = world.renderer.getContext() as WebGL2RenderingContext;
  const most = patches.reduce((n, p) => n + Math.ceil((p.j1 - p.j0) / BAND), 0);
  if (most > starts.length) return null;
  const box = new Float64Array(most * 6), from = new Int32Array(most), size = new Int32Array(most);
  let bands = 0, unbuilt = true, total = 0;
  // Morphing moves a vertex up to one cell, and relief lifts it 7 cm.
  const pad = 2 * step + .5;

  // Height range of each fixed 8x8 cell of vertices, kept while the ring
  // slides over it. `held` has one bit per column seen in each row of the
  // cell. Vertices that have left the ring stay in the range, which only
  // loosens the bounds.
  const side = 64, tags = new Float64Array(side * side).fill(NaN), range = new Float32Array(side * side * 2);
  const held = new Uint8Array(side * side * 8), whole = new Uint8Array(side * side);
  const last = 2 * radius + 1; // Vertices exist for samples 1..last.
  let gx = 0, gz = 0;
  function cell(cx: number, cz: number) {
    const k = (cx & 63) + (cz & 63) * side, tag = cx * 1048576 + cz;
    if (tags[k] !== tag) {
      tags[k] = tag; whole[k] = 0; held.fill(0, 8 * k, 8 * k + 8);
      range[2 * k] = Infinity; range[2 * k + 1] = -Infinity;
    } else if (whole[k]) return 2 * k;
    const x = cx * BAND, z = cz * BAND;
    const a0 = Math.max(0, gx + 1 - x), a1 = Math.min(7, gx + last - x);
    const b0 = Math.max(0, gz + 1 - z), b1 = Math.min(7, gz + last - z);
    const want = (0xff >> (7 - a1)) & (0xff << a0);
    let lo = range[2 * k], hi = range[2 * k + 1];
    for (let b = b0; b <= b1; b++) {
      const have = held[8 * k + b];
      if ((have & want) === want) continue;
      held[8 * k + b] = have | want;
      const row = rows[z + b - gz];
      for (let a = a0; a <= a1; a++) {
        if (have & (1 << a)) continue;
        const v = (row + cols[x + a - gx]) * stride, y = vertices[v + 1];
        if (y < lo) lo = y; if (y > hi) hi = y;
        if (vertices[v + 12] !== 0) { const q = vertices[v + 10]; if (q < lo) lo = q; if (q > hi) hi = q; }
      }
    }
    range[2 * k] = lo; range[2 * k + 1] = hi;
    let all = 0xff;
    for (let b = 0; b < 8; b++) all &= held[8 * k + b];
    if (all === 0xff) whole[k] = 1;
    return 2 * k;
  }
  function layout(ox: number, oz: number) {
    bands = 0;
    let at = 0;
    gx = ox - radius - 1; gz = oz - radius - 1;
    for (let n = 0; n < patches.length; n++) {
      const p = patches[n], x0 = gx + p.i0, x1 = gx + p.i1;
      const c0 = x0 >> 3, c1 = x1 >> 3;
      for (let j = p.j0; j < p.j1; j += BAND) {
        const j1 = Math.min(p.j1, j + BAND), o = bands * 6;
        const z0 = gz + j, z1 = gz + j1;
        let lo = Infinity, hi = -Infinity;
        for (let cz = z0 >> 3, e = z1 >> 3; cz <= e; cz++) for (let cx = c0; cx <= c1; cx++) {
          const k = cell(cx, cz);
          if (range[k] < lo) lo = range[k]; if (range[k + 1] > hi) hi = range[k + 1];
        }
        box[o] = x0 * step - pad; box[o + 1] = lo - .5; box[o + 2] = z0 * step - pad;
        box[o + 3] = x1 * step + pad; box[o + 4] = hi + .5; box[o + 5] = z1 * step + pad;
        from[bands] = at; size[bands] = (j1 - j) * (p.i1 - p.i0) * 6;
        at += size[bands++];
      }
    }
    total = at;
  }

  let own = false, draw = gl.drawElements, hooked = false, mine = false;
  const submit = (mode: number, _count: number, type: number) => {
    for (let i = 0; i < runs; i++) draw.call(gl, mode, counts[i], type, starts[i] * 2);
  };
  const before = mesh.onBeforeRender, after = mesh.onAfterRender;
  mesh.onBeforeRender = function (renderer, scene, camera, g, material, group) {
    // Respect the one-triangle warmup. The wet reflection clips obliquely.
    if (unbuilt || geometry.drawRange.count !== Infinity || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera ||
        (world.wetness.value > 0 && camera !== world.camera)) return before.call(this, renderer, scene, camera, g, material, group);
    aim(camera);
    runs = 0;
    let sum = 0;
    for (let b = 0; b < bands; b++) {
      if (!seen(box, b * 6)) continue;
      const s = from[b], n = size[b];
      if (runs && s - (starts[runs - 1] + counts[runs - 1]) < GAP) {
        const grown = s + n - starts[runs - 1];
        sum += grown - counts[runs - 1]; counts[runs - 1] = grown;
      } else { starts[runs] = s; counts[runs++] = n; sum += n; }
    }
    mine = true;
    if (sum > total * .9) return;
    if (runs <= 1) { geometry.setDrawRange(runs ? starts[0] : 0, sum); return; }
    own = Object.prototype.hasOwnProperty.call(gl, "drawElements");
    draw = gl.drawElements;
    gl.drawElements = submit; hooked = true;
    geometry.setDrawRange(0, sum);
  };
  mesh.onAfterRender = function (renderer, scene, camera, g, material, group) {
    if (!mine) return after.call(this, renderer, scene, camera, g, material, group);
    mine = false;
    if (hooked) {
      hooked = false;
      if (own) gl.drawElements = draw; else Reflect.deleteProperty(gl, "drawElements");
    }
    geometry.setDrawRange(0, Infinity);
  };
  return { moved(x: number, z: number) { layout(x, z); unbuilt = false; } };
}
