import * as THREE from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Layer, RearView, World } from "./world";
import { pavement } from "./road-material";
import { tireMarks } from "./tire-marks";
import { junctions, opening, throughRoad } from "./road-junctions";
import { roadBank } from "./road-bank";
import { looseGravel } from "./road-gravel";
import { pavementUpgrade } from "./road-switch";
import { planarReflection } from "./pavement-reflection";
import { bakeRoute } from "./pavement-route";

// Crossfall drains water away from a rounded crown. The inside edge of the
// shoulder drops over the broken lip of the asphalt, then meets the DEM cut.
const section = [0, 0.16, 0.8, 1.6, 2.4, 2.65, 3.18, 3.42, 3.53, 3.62, 3.8, 4.08, 4.25, 4.42, 4.6];
const offsets = [
  ...section
    .slice(1)
    .reverse()
    .map((x) => -x),
  ...section,
];

const sections = offsets.map((offset) => {
  const d = Math.abs(offset);
  const crown = 0.018 * Math.min(d, 3.55);
  const drop =
    crown +
    0.04 * THREE.MathUtils.smoothstep(d, 3.5, 3.65) +
    0.06 * Math.max(d - 3.65, 0) +
    1.25 * Math.max(d - 4.25, 0) ** 2;
  const edge = THREE.MathUtils.smoothstep(d, 3.18, 3.53) * (1 - THREE.MathUtils.smoothstep(d, 3.62, 4.08));
  const rut = d === 0.8 || d === 2.4 ? 0.004 : 0;
  const plow = THREE.MathUtils.smoothstep(d, 3.42, 3.8) * (1 - THREE.MathUtils.smoothstep(d, 4.08, 4.42));
  return { offset, drop: drop + rut, lip: crown + Math.max(d - 4.27, 0) ** 2, edge, plow };
});

// The aggregate is chipped along the lip of the pavement. Move the actual
// break in profile with the texture. The graded verge and paint stay fixed.
function lipOffset(s: number, side: number) {
  const x = s * 0.69 + side * 3911;
  const i = Math.floor(x);
  const hashed = (n: number) => {
    n = Math.imul(n ^ (n >>> 16), 0x85ebca6b);
    return (Math.imul(n ^ (n >>> 13), 0xc2b2ae35) >>> 0) / 4294967296 - 0.5;
  };
  return 0.15 * THREE.MathUtils.lerp(hashed(i), hashed(i + 1), THREE.MathUtils.smoothstep(x - i, 0, 1));
}

// All 96 m strips share one index buffer. At long range skip three rows in
// four, retaining the entire edge where a lower detail mesh meets a near one.
function topology(rows: number) {
  const stride = offsets.length;
  const full = rows * (stride - 1) * 6;
  const indices = new Uint16Array(full + full / 4);
  let index = 0;
  for (const step of [1, 4]) {
    for (let i = 0; i < rows; i += step) {
      for (let j = 0; j < stride - 1; j++) {
        const a = i * stride + j,
          b = a + step * stride;
        indices[index++] = a;
        indices[index++] = a + 1;
        indices[index++] = b;
        indices[index++] = b;
        indices[index++] = a + 1;
        indices[index++] = b + 1;
      }
    }
  }
  return {
    rows,
    stride,
    full,
    near: new THREE.BufferAttribute(indices.subarray(0, full), 1),
    both: new THREE.BufferAttribute(indices, 1),
  };
}

function ribbon(world: World, start: number, end: number, trailhead: number, grid: ReturnType<typeof topology>) {
  const { rows, stride, full } = grid;
  const positions = new Float32Array((rows + 1) * stride * 3);
  const uvs = new Float32Array((rows + 1) * stride * 2);
  // At Walker Ranch the tyre tracks leave the painted centreline. Pack
  // both the material blend and the original cross-section offset into
  // the same four bytes so the two routes can diverge independently.
  const finish = new Int16Array((rows + 1) * stride * 2);

  for (let i = 0; i <= rows; i++) {
    const s = start + ((end - start) * i) / rows;
    const p = world.sample(s);
    const bank = roadBank(world, s);
    const turnout =
      THREE.MathUtils.smoothstep(s, trailhead - 17, trailhead - 12) *
      (1 - THREE.MathUtils.smoothstep(s, trailhead + 13, trailhead + 18));
    const gravel = THREE.MathUtils.smoothstep(s, trailhead + 6, trailhead + 12);
    const leftLip = lipOffset(s, 0);
    const rightLip = lipOffset(s, 1);
    // A plough has piled a narrow ridge on the shaded bend around 03:07.
    // Both ends taper into the existing grade and stay clear of the line.
    const hollow = THREE.MathUtils.smoothstep(s, 1710, 1727) * (1 - THREE.MathUtils.smoothstep(s, 1754, 1774));
    const leftBank = hollow * (0.11 + leftLip + 0.33 * rightLip);
    const rightBank = hollow * (0.2 + rightLip - 0.56 * leftLip);
    // The survey smooths away short waves. Restore millimetre-scale heave
    // and independent ruts on each wheel path, fading to the cut at 4.4 m.
    // Bake this into the shared mesh so the contact patch and image agree.
    const heave = 0.1 * lipOffset(s * 0.23, 2) + 0.04 * lipOffset(s * 0.6, 3);
    const repair = 1 - THREE.MathUtils.smoothstep(Math.min(Math.abs(s - 2500), Math.abs(s - 7740)), 60, 184);
    for (let j = 0; j < stride; j++) {
      const { offset: d, drop, lip, edge, plow } = sections[j];
      const v = i * stride + j;
      const width = d + edge * (d < 0 ? leftLip : rightLip) * (1 - turnout) * (1 - gravel);
      positions[3 * v] = p.x - width * p.dz;
      positions[3 * v + 2] = p.z + width * p.dx;
      const x = positions[3 * v],
        z = positions[3 * v + 2];
      const spur = Math.abs(d) < 2.6 || turnout > 0 ? 0 : opening(x, z);
      const ridge = plow * (d < 0 ? leftBank : rightBank) * (1 - Math.abs(spur));
      const rut = lipOffset(s, j + 4) * (0.045 + 0.044 * repair + 0.09 * Math.max(plow, gravel));
      const texture = (heave + rut) * (1 - THREE.MathUtils.smoothstep(Math.abs(d), 3.8, 4.4));
      positions[3 * v + 1] =
        p.y + bank * width + ridge + texture - THREE.MathUtils.lerp(drop, lip, Math.max(Math.abs(spur), turnout));
      finish[2 * v] = Math.round((spur * (1 - gravel) - gravel) * 32767);
      finish[2 * v + 1] = Math.round((d / 5) * 32767);
      // UV in physical metres, continuous even across chunk boundaries.
      uvs[2 * v] = turnout ? THREE.MathUtils.lerp(d, throughRoad(x, z), turnout) : d;
      uvs[2 * v + 1] = s;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("finish", new THREE.BufferAttribute(finish, 2, true));
  geometry.setIndex(grid.near);
  geometry.computeVertexNormals();
  geometry.setIndex(grid.both);
  // A buried skirt should not darken the visible gravel as it drops away.
  const normals = geometry.getAttribute("normal");
  for (let i = 0; i <= rows; i++) {
    for (const j of [0, 1, 2, stride - 3, stride - 2, stride - 1]) {
      const v = i * stride + j;
      const k = i * stride + (j < 3 ? 3 : stride - 4);
      normals.setXYZ(v, normals.getX(k), normals.getY(k), normals.getZ(k));
    }
  }
  geometry.setDrawRange(0, full);
  geometry.computeBoundingSphere();
  return geometry;
}

// Three's oblique-clipped reflection pass provides local sky, trees and cut
// faces for the wet clearcoat. The tangent plane follows the grade. Reflections
// fade to the sky probe further away, where the road curves out of that plane.
function reflection(world: World, road: THREE.Group) {
  const { renderer, camera, scene } = world;
  const matrix = new THREE.Matrix4();
  const mirror = new Reflector(new THREE.BufferGeometry(), {
    textureWidth: 768,
    textureHeight: 512,
    multisample: 0,
  });
  const target = mirror.getRenderTarget();
  target.texture.generateMipmaps = true;
  target.texture.minFilter = THREE.LinearMipmapLinearFilter;
  const normal = new THREE.Vector3();
  const axis = new THREE.Vector3(0, 0, 1);
  const group = new THREE.Group();
  return {
    matrix,
    texture: target.texture,
    update(s: number) {
      const { x, y, z, dx, dz, grade } = world.sample(s);
      mirror.position.set(x, y, z);
      const crossfall = roadBank(world, s) - 0.018;
      normal.set(-grade * dx + crossfall * dz, 1, -grade * dz - crossfall * dx).normalize();
      mirror.quaternion.setFromUnitVectors(axis, normal);
      mirror.updateMatrixWorld();
      camera.updateMatrixWorld();
      road.visible = false;
      try {
        mirror.onBeforeRender(renderer, scene, camera, mirror.geometry, mirror.material as THREE.Material, group);
      } finally {
        road.visible = true;
      }
      const reflected = mirror.getReflectionCamera(camera);
      matrix.multiplyMatrices(reflected.projectionMatrix, reflected.matrixWorldInverse);
    },
    dispose() {
      mirror.geometry.dispose();
      mirror.dispose();
    },
  };
}

function buildRoad(world: World) {
  const ribbons: THREE.BufferGeometry[] = [];
  const grid = topology(world.mobile ? 96 : 176);
  const ribbonCount = Math.ceil(world.length / 96);
  const span = world.length / ribbonCount;
  const trailhead = world.nearest(-3852, 7300)?.s ?? Infinity;
  for (let i = 0; i < ribbonCount; i++) {
    const geometry = ribbon(world, span * i, span * (i + 1), trailhead, grid);
    const previous = ribbons.at(-1);
    if (previous) {
      // Share the normals at each join so sun glints do not reveal the seam.
      const a = previous.getAttribute("normal");
      const b = geometry.getAttribute("normal");
      const vector = new THREE.Vector3();
      for (let j = 0; j < offsets.length; j++) {
        const k = a.count - offsets.length + j;
        vector.set(a.getX(k) + b.getX(j), a.getY(k) + b.getY(j), a.getZ(k) + b.getZ(j)).normalize();
        a.setXYZ(k, vector.x, vector.y, vector.z);
        b.setXYZ(j, vector.x, vector.y, vector.z);
      }
    }
    ribbons.push(geometry);
  }
  return { ribbons, grid, span, offsets, junctions: junctions(world) };
}

const roads = new WeakMap<World, ReturnType<typeof buildRoad>>();

// Rendering and wheel contacts share a single survey and mesh per world.
export function roadGeometry(world: World) {
  let geometry = roads.get(world);
  if (!geometry) {
    geometry = buildRoad(world);
    roads.set(world, geometry);
  }
  return geometry;
}

// The mobile side roads have many small, sparse tiles. Pack their static
// vertices once, and upload only the visible index list when it changes.
// Keep the original tiles intact for wheel contacts and ground queries.
function mobileJunctions(tiles: THREE.BufferGeometry[], material: THREE.Material, distance: number) {
  const geometry = mergeGeometries(tiles);
  const index = geometry.index!.setUsage(THREE.DynamicDrawUsage);
  const source = index.array.slice();
  let start = 0;
  const parts = tiles.map(tile => {
    const faces = source.subarray(start, start + tile.index!.count);
    start += faces.length;
    return { faces, bounds: tile.boundingSphere!, visible: false };
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.visible = false;
  function update(camera: THREE.Camera, view: THREE.Frustum, rear?: RearView) {
    let changed = false;
    for (const part of parts) {
      const { bounds } = part;
      const visible = bounds.distanceToPoint(camera.position) < distance &&
        (view.intersectsSphere(bounds) || !!rear?.intersectsSphere(bounds));
      if (visible !== part.visible) changed = true;
      part.visible = visible;
    }
    if (!changed) return;
    let count = 0;
    for (const part of parts) {
      if (!part.visible) continue;
      index.array.set(part.faces, count);
      count += part.faces.length;
    }
    mesh.visible = count > 0;
    geometry.setDrawRange(0, count);
    if (count) {
      index.clearUpdateRanges();
      index.addUpdateRange(0, count);
      index.needsUpdate = true;
    }
  }
  return { mesh, update };
}

// Eight rows per block align with both index strides. Include the shared
// boundary row and the scan displacement in every block's culling bounds.
function ribbonBounds(geometry: THREE.BufferGeometry, grid: ReturnType<typeof topology>) {
  const point = new THREE.Vector3();
  const { position } = geometry.attributes;
  const rows = 8;
  return Array.from({ length: grid.rows / rows }, (_, i) => {
    const box = new THREE.Box3();
    const first = i * rows * grid.stride;
    for (let v = first; v < first + (rows + 1) * grid.stride; v++) {
      box.expandByPoint(point.fromBufferAttribute(position, v));
    }
    return box.expandByScalar(.02);
  });
}

export function road(world: World, samples = 0): Layer & { mark: ReturnType<typeof tireMarks>["update"]; reflect(): boolean } {
  const group = new THREE.Group();
  group.name = "Flagstaff Road";
  const reflective = !world.mobile && world.wetness.value > 0 && world.renderer.extensions.has("EXT_color_buffer_float");
  const planar = reflective && pavementUpgrade ? planarReflection(world, group) : null;
  const mirror = planar ?? (reflective ? reflection(world, group) : null);
  const marks = tireMarks(world);
  const material = pavement(world, mirror, marks);
  const { ribbons, junctions, grid, span } = roadGeometry(world);
  const ribbonCount = ribbons.length;
  if (pavementUpgrade) bakeRoute(world, ribbons);
  const tiles = Array.from(junctions.tiles.values(), tile => tile.geometry);
  const distance = world.mobile ? 480 : 1100;
  const batch = world.mobile ? mobileJunctions(tiles, material, distance) : null;
  const blocks = world.mobile ? ribbons.map(geometry => ribbonBounds(geometry, grid)) : null;
  const view = new THREE.Frustum(), clip = new THREE.Matrix4();
  const chunks = (batch ? ribbons : [...ribbons, ...tiles]).map((geometry) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  });
  if (batch) group.add(batch.mesh);
  const stones = looseGravel(world, chunks, grid.rows, span, offsets, samples);
  group.add(stones.bed);
  world.scene.add(group);
  return {
    mark: marks.update,
    reflect: () => planar?.flush() ?? false,
    update(s: number, rear?: RearView, cut?: boolean) {
      if (batch) {
        const { camera } = world;
        view.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        batch.update(camera, view, rear);
      }
      for (let i = 0; i < chunks.length; i++) {
        const mesh = chunks[i];
        const bounds = mesh.geometry.boundingSphere!;
        const range = bounds.distanceToPoint(world.camera.position);
        mesh.visible = range < distance;
        if (i < ribbonCount && mesh.visible) {
          const first = range > 100 ? grid.full : 0;
          const count = range > 100 ? grid.full / 4 : grid.full;
          if (blocks && !rear) {
            const boxes = blocks[i];
            let low = 0, high = boxes.length;
            while (low < high && !view.intersectsBox(boxes[low])) low++;
            while (high > low && !view.intersectsBox(boxes[high - 1])) high--;
            const size = count / boxes.length;
            mesh.visible = high > low;
            mesh.geometry.setDrawRange(first + low * size, (high - low) * size);
          } else mesh.geometry.setDrawRange(first, count);
        }
      }
      stones.update(s);
      if (world.wetness.value > 0) mirror?.update(s, rear, cut);
    },
    dispose() {
      marks.dispose();
      mirror?.dispose();
    },
  };
}
