import * as THREE from "three";
import { terrainBands } from "./r5/profile-terrain";
import { indexRows } from "./r5/profile-indices";
import type { World, Layer } from "./world";
import { gradeRoad, snowCover } from "./terrain-grade";
import { terrainMaterial } from "./terrain-material";
import { landform } from "./landform-switch";
import { snowField } from "./terrain-snow";
import { frameState } from "./smooth-state";
import { startGround } from "./r5/ground-terrain";

// Keep a vertex in its GPU slot while the grid advances. Rows and columns
// wrap independently. Blocks of 8 × 8 keep both a northbound update and an
// eastbound update to a handful of contiguous GPU transfers.
const stride = 19;
const block = 8;
const mask = block - 1;
const area = block * block;

// Metres inside the dedicated two-metre survey. The insert overlaps the
// moving terrain, keeping its edges below the clipmap and its interior above.
function inset(x: number, z: number) {
  return Math.min(x + 1024, 512 - x, z - 2816, 4352 - z);
}

// A stationary ridge keeps the First Flatiron's crest and the notch behind
// it from moving as a 32 or 64 m ring crosses the face. Concentrate vertices
// at the three slabs, then spread them out on the surrounding wooded slopes.
function flatirons(world: World, material: THREE.Material) {
  const axis = (start: number, lo: number, hi: number, tip: number, end: number) => {
    const points: number[] = [];
    const step = world.mobile ? 8 : 4;
    for (let p = start; p < start + 1536;) {
      points.push(p + 1);
      p += p >= tip && p < end ? step / 2 : p >= lo && p < hi ? step : 16;
    }
    return points;
  };
  const xs = axis(-1024, -352, 192, -192, -112), zs = axis(2816, 3120, 3744, 3232, 3328);
  const count = xs.length * zs.length;
  const points = new Float32Array(count * 3), surface = new Float32Array(count * 3);
  const indices = new Uint16Array(6 * (xs.length - 1) * (zs.length - 1));
  let k = 0;
  for (let j = 0; j < zs.length; ++j) {
    for (let i = 0; i < xs.length; ++i) {
      const x = xs[i], z = zs[j], id = j * xs.length + i;
      const skirt = 36 * (1 - THREE.MathUtils.smoothstep(inset(x, z), 16, 104));
      points.set([x, world.height(x, z) - skirt, z], 3 * id);
      surface.set([0, 1, 25], 3 * id);
      if (i && j) {
        const n = id - xs.length;
        indices.set([n - 1, id - 1, n, n, id - 1, id], k);
        k += 6;
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
  geometry.computeVertexNormals();
  geometry.setAttribute("surface", new THREE.BufferAttribute(surface, 3));
  // A zero transition scale selects the unmorphed position at all distances.
  geometry.setAttribute("parentCell", new THREE.BufferAttribute(new Uint8Array(count * 4), 4));
  geometry.setAttribute("parentNormal", geometry.getAttribute("normal"));
  geometry.setAttribute("parentSurface", geometry.getAttribute("surface"));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "First, Second and Third Flatirons";
  mesh.receiveShadow = true;
  world.scene.add(mesh);
}

interface Lattice {
  vertices: Float32Array;
  slot(x: number, z: number): number;
}

// Project the four corners onto the horizontal plane. This bounds the
// entire perspective frustum at ANY terrain height, including the tops
// of the cliffs. A steep look down can see all bearings.
function groundView(camera: THREE.PerspectiveCamera) {
  const forward = new THREE.Vector3(), corner = new THREE.Vector3();
  const left = new THREE.Vector2(), right = new THREE.Vector2();
  function update() {
    camera.getWorldDirection(forward);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 4; i++) {
      corner.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0).unproject(camera).sub(camera.position);
      const along = forward.x * corner.x + forward.z * corner.z;
      if (along <= 0) {
        left.set(0, 0);
        right.set(0, 0);
        return;
      }
      const across = (forward.x * corner.z - forward.z * corner.x) / along;
      lo = Math.min(lo, across);
      hi = Math.max(hi, across);
    }
    left.set(-forward.z - lo * forward.x, forward.x - lo * forward.z);
    right.set(forward.z + hi * forward.x, -forward.x + hi * forward.z);
  }
  function visible(x: number, z: number, w: number, h: number) {
    const dx = x - camera.position.x, dz = z - camera.position.z;
    return left.x * dx + left.y * dz >= -Math.abs(left.x) * w - Math.abs(left.y) * h &&
      right.x * dx + right.y * dz >= -Math.abs(right.x) * w - Math.abs(right.y) * h;
  }
  return { update, visible, forward };
}

function clipmap(
  world: World,
  view: ReturnType<typeof groundView>,
  anchor: THREE.Vector3,
  material: THREE.Material,
  depth: THREE.Material,
  step: number,
  radius: number,
  hole: number,
  baseRadius: number,
  snow?: (x: number, y: number, z: number, road: ReturnType<World["nearest"]>, step: number) => number,
) {
  const width = 2 * radius + 1;
  const pitch = Math.ceil((width + 2) / block) * block;
  const vertices = new Float32Array(pitch * pitch * stride);
  const buffer = new THREE.InterleavedBuffer(vertices, stride).setUsage(THREE.DynamicDrawUsage);
  const dirty = new Uint8Array((pitch * pitch) / area);
  const geometry = new THREE.BufferGeometry();
  function attribute(name: string, size: number, offset: number) {
    geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
  }
  attribute("position", 3, 0);
  attribute("normal", 3, 3);
  attribute("surface", 3, 6);
  attribute("parentCell", 4, 9);
  attribute("parentNormal", 3, 13);
  attribute("parentSurface", 3, 16);
  // The outer row reaches its coarser neighbour one step before recentering.
  // Scale the distance to share a shader even where the near rings are wider.
  const scale = (baseRadius - 1) / ((radius - 1) * step);
  geometry.userData.transitionRadius = baseRadius;
  const indices = new Uint16Array(24 * (radius * radius - hole * hole));
  const index = new THREE.BufferAttribute(indices, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(index);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.customDepthMaterial = depth;
  mesh.name = `Flagstaff terrain · ${step}m`;
  mesh.frustumCulled = false;
  mesh.castShadow = step <= 4;
  mesh.receiveShadow = true;
  // Let the car and opaque asphalt fill depth before shading the cut.
  mesh.renderOrder = 1;
  world.scene.add(mesh);

  // Keep one draw per ring. Order rectangular patches roughly front to
  // back only when the ring moves. A pan just changes the visible prefix.
  // Mirrors and shadows keep the entire ring, as does the warmup pass.
  const edge = hole || Math.floor(radius / 2);
  const cuts = [-radius, -edge, 0, edge, radius];
  const patches: {
    i0: number; i1: number; j0: number; j1: number;
    x: number; z: number; w: number; h: number; end: number; rank: number;
  }[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    if (hole && i > 0 && i < 3 && j > 0 && j < 3) continue;
    const x = (cuts[i] + cuts[i + 1]) / 2, z = (cuts[j] + cuts[j + 1]) / 2;
    patches.push({
      i0: cuts[i] + radius + 1, i1: cuts[i + 1] + radius + 1,
      j0: cuts[j] + radius + 1, j1: cuts[j + 1] + radius + 1,
      x, z, end: 0, rank: 0,
      // Add one cell for the morph to the coarser lattice.
      w: (x - cuts[i] + 1) * step, h: (z - cuts[j] + 1) * step,
    });
  }
  let full = Infinity;
  mesh.onBeforeRender = (_renderer, _scene, eye) => {
    full = geometry.drawRange.count;
    if (eye !== world.camera || full <= 3) return;
    let n = patches.length;
    while (n) {
      const p = patches[n - 1];
      if (view.visible((ox + p.x) * step, (oz + p.z) * step, p.w, p.h)) break;
      n--;
    }
    geometry.drawRange.count = n ? patches[n - 1].end : 0;
  };
  mesh.onAfterRender = () => { geometry.drawRange.count = full; };

  const column = (n: number) => (n & ~mask) * block + (n & mask);
  const row = (n: number) => (n & ~mask) * pitch + (n & mask) * block;
  const cols = new Uint16Array(width + 2),
    rows = new Uint16Array(width + 2);
  // The survey includes a one-sample gutter for central differences.
  const field = new Float32Array(pitch * pitch * 3);
  const ground = gradeRoad(world);
  const refill = indexRows(world.mobile, indices, patches, pitch, column, row);
  const bands = terrainBands(world, mesh, patches, vertices, stride, rows, cols, step, radius);
  let ox = Infinity,
    oz = Infinity;
  function slot(x: number, z: number) {
    return rows[z - oz + radius + 1] + cols[x - ox + radius + 1];
  }

  function update(coarse?: Lattice) {
    const cx = Math.floor(anchor.x / step);
    const cz = Math.floor(anchor.z / step);
    if (cx === ox && cz === oz) return;
    const shiftX = cx - ox,
      shiftZ = cz - oz;
    ox = cx;
    oz = cz;
    const left = cx - radius - 1,
      top = cz - radius - 1;
    const x0 = ((left % pitch) + pitch) % pitch,
      z0 = ((top % pitch) + pitch) % pitch;
    for (let n = 0; n < width + 2; n++) {
      cols[n] = column((x0 + n) % pitch);
      rows[n] = row((z0 + n) % pitch);
    }
    // Update only the two exposed strips, including a full refresh after
    // a long seek. Positions, normals and parent attributes are all fixed
    // in world space once surveyed.
    function exposed(start: number, span: (j: number, a: number, b: number) => void) {
      const end = width + 2 - start;
      const a = Math.min(end, Math.max(start, start - shiftX));
      const b = Math.max(start, Math.min(end, end - shiftX));
      for (let j = start; j < end; j++) {
        if (j + shiftZ < start || j + shiftZ >= end) span(j, start, end);
        else {
          if (a > start) span(j, start, a);
          if (b < end) span(j, b, end);
        }
      }
    }
    exposed(0, (j, a, b) => {
      const z = (top + j) * step;
      for (let i = a; i < b; i++) {
        const x = (left + i) * step;
        const road = step <= 8 ? world.nearest(x, z) : null;
        // Rocks sit on the fine survey. The one-metre grid can still
        // clear the road with the same ditch profile. Widening it here
        // would bury the foot of each rock as the car approaches.
        const y = road ? ground(x, z, road, step === 1 ? .5 : step) : world.height(x, z);
        const k = (rows[j] + cols[i]) * 3;
        field[k] = y - 48 * THREE.MathUtils.smoothstep(inset(x, z), 104, 240);
        field[k + 1] = step <= 16 ? (snow ? snow(x, y, z, road, step) : snowCover(world, x, y, z)) : 0;
        field[k + 2] = road?.distance ?? 25;
      }
    });
    exposed(1, (j, a, b) => {
      for (let i = a; i < b; i++) {
        const id = rows[j] + cols[i];
        const k = id * 3,
          v = id * stride;
        const y = field[k];
        const west = field[(rows[j] + cols[i - 1]) * 3],
          east = field[(rows[j] + cols[i + 1]) * 3];
        const north = field[(rows[j - 1] + cols[i]) * 3],
          south = field[(rows[j + 1] + cols[i]) * 3];
        const dx = west - east,
          dz = north - south;
        const len = Math.sqrt(dx * dx + dz * dz + 4 * step * step);
        const concavity = (west + east + north + south - 4 * y) / len;
        vertices[v] = (left + i) * step;
        vertices[v + 1] = y;
        vertices[v + 2] = (top + j) * step;
        vertices[v + 3] = dx / len;
        vertices[v + 4] = (2 * step) / len;
        vertices[v + 5] = dz / len;
        vertices[v + 6] = field[k + 1];
        vertices[v + 7] = Math.max(0.5, 1 - Math.max(0, concavity) * 0.64);
        vertices[v + 8] = field[k + 2];
        if (coarse) {
          const p = coarse.slot((left + i) >> 1, (top + j) >> 1) * stride;
          for (let m = 0; m < 3; m++) vertices[v + 9 + m] = coarse.vertices[p + m];
          vertices[v + 12] = scale;
          for (let m = 3; m < 9; m++) vertices[v + 10 + m] = coarse.vertices[p + m];
        }
        dirty[Math.floor(id / area)] = 1;
      }
    });

    buffer.clearUpdateRanges();
    if (Math.abs(shiftX) < width && Math.abs(shiftZ) < width) {
      const size = stride * area;
      for (let k = 0; k < dirty.length; k++) {
        if (dirty[k]) buffer.addUpdateRange(k * size, size);
      }
    }
    dirty.fill(0);
    buffer.needsUpdate = true;
    // Only the small index buffer changes for the retained triangles.
    for (const p of patches) p.rank = view.forward.x * p.x + view.forward.z * p.z;
    patches.sort((a, b) => b.rank - a.rank);
    let n = 0;
    if (refill) refill(x0, z0);
    else for (const p of patches) {
      for (let j = p.j0; j < p.j1; j++) {
        const t = rows[j], b = rows[j + 1];
        for (let i = p.i0; i < p.i1; i++) {
          const l = cols[i], r = cols[i + 1];
          indices[n++] = t + l;
          indices[n++] = b + l;
          indices[n++] = t + r;
          indices[n++] = t + r;
          indices[n++] = b + l;
          indices[n++] = b + r;
        }
      }
      p.end = n;
    }
    index.needsUpdate = true;
    bands?.moved(ox, oz);
  }
  return { vertices, slot, update, mesh, reach: radius * step };
}

export async function terrain(world: World, vehicle: THREE.Object3D, exposure: Uint8Array): Promise<Layer> {
  const radius = world.mobile ? 32 : 48;
  // The chase boom can extend 11.5 m. Centre the survey on the car so
  // the whole boom stays inside the fine grid and a parked camera orbit
  // never moves the roadside cut or triggers fresh terrain uploads.
  const anchor = new THREE.Vector3();
  const view = groundView(world.camera);
  const snowLoad = landform ? snowField(world).catch(() => null) : null;
  if (landform) startGround(world);
  const { material, depth, dispose, cache } = await terrainMaterial(world, radius, anchor, exposure);
  const snow = (await snowLoad)?.visual;
  // Keep the half-metre mesh under nearby desktop outcrops. Hold the
  // same road cut through the next ring, past the tree-shadow detail.
  // Each ring must fit inside its parent's unmorphed interior.
  const sizes = world.mobile ? [44, 36] : [112, 96, 76, 58];
  const rings: ReturnType<typeof clipmap>[] = [];
  let hole = 0;
  for (let step = 0.5; step * radius <= 24576; step *= 2) {
    const size = sizes[rings.length] ?? radius;
    rings.push(clipmap(world, view, anchor, material, depth, step, size, hole, radius, snow));
    hole = size / 2;
  }
  cache?.attach(rings.slice(0, 6));
  flatirons(world, material);
  return {
    update(_s, _rear, cut) {
      view.update();
      anchor.setFromMatrixPosition(vehicle.matrixWorld);
      for (let i = rings.length - 1; i >= 0; i--) rings[i].update(rings[i + 1]);
      cache?.update(cut && !frameState.held);
    },
    dispose,
  };
}
