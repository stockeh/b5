import * as THREE from "three";
import type { World } from "./world";
import { scatterCoverage } from "./scatter-coverage";

// Uneven fracture planes on a buried chip. The base ring falls below the
// surveyed pavement triangle, and darkens towards the contact with the soil.
function fracturedChip() {
  const points: number[] = [],
    colors: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const lower = [1, 0.89, 0.97, 0.74, 0.98, 0.82, 1.04];
  const upper = [0.73, 0.59, 0.78, 0.45, 0.87, 0.54, 0.78];
  const height = [0.71, 0.84, 0.94, 0.68, 0.58, 0.61, 0.52];
  function point(i: number, band: number) {
    const angle = (i * Math.PI * 2) / lower.length + (band === 1 ? 0.146 : 0);
    const radius = band === 2 ? 0 : band === 1 ? upper[i] : lower[i];
    const x = Math.cos(angle) * radius,
      z = Math.sin(angle) * radius;
    const y = band === 2 ? 0.88 : band === 1 ? height[i] : -0.27;
    const light = band === 2 ? 1 : band === 1 ? 0.96 : 0.31;
    points.push(x, y, z);
    colors.push(light, light, light);
    uv.push(0.41 + 0.053 * x, 0.64 + 0.045 * z + 0.021 * y);
  }
  // Share both rings and the peak. Flat shading preserves the fractured
  // faces without transforming three separate vertices for every triangle.
  const peak = 2 * lower.length;
  for (let i = 0; i < lower.length; i++) {
    point(i, 0);
    point(i, 1);
    const a = 2 * i, b = (a + 2) % peak;
    indices.push(a, a + 1, b, b, a + 1, b + 1, peak, b + 1, a + 1);
  }
  point(0, 2);
  const chip = new THREE.BufferGeometry();
  chip.setIndex(indices);
  chip.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  chip.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  chip.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  chip.computeVertexNormals();
  return chip;
}

// Scatter just the near field. A fixed seed per metre keeps every stone
// registered in both directions, including jumps around hairpins. Interpolate
// the exact high-detail triangle under each instance to avoid floating grain.
export function looseGravel(world: World, sections: THREE.Mesh[], rows: number, span: number, offsets: number[], samples = 0) {
  const map = world.texture("gravel", "color");
  const stone = new THREE.MeshStandardMaterial({ map, roughness: 0.91, vertexColors: true, flatShading: true });
  // Keep the contact point and full chip size throughout the fade. In the
  // chase view the eye is about nine metres behind the car, so centre the
  // moving window on the eye and leave room for the entire transition.
  stone.defines = { ...stone.defines, GROUND_CONTACT: 1 };
  scatterCoverage(stone, samples, `1. - smoothstep(${world.mobile ? "7., 11." : "13., 22."},
    distance(cameraPosition, (modelMatrix * instanceMatrix[3]).xyz))`);
  const amount = world.mobile ? 11 : 26;
  const length = world.mobile ? 32 : 56;
  const bed = new THREE.InstancedMesh(fracturedChip(), stone, 2 * amount * length);
  // Declare the per-stone tint before shader compilation, even on a bare stretch.
  bed.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3 * bed.count), 3);
  bed.instanceColor.setUsage(THREE.DynamicDrawUsage);
  bed.name = "Loose shoulder aggregate";
  bed.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bed.receiveShadow = true;
  bed.frustumCulled = false;
  const scale = new THREE.Vector3();
  const pos = new THREE.Vector3(),
    a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0),
    normal = new THREE.Vector3();
  const orientation = new THREE.Quaternion(),
    yaw = new THREE.Quaternion();
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const stride = offsets.length;
  const center = (stride - 1) / 2;
  // A ring of four-metre sections keeps driving in either direction cheap.
  // Each retained section only needs a contiguous copy into the draw list.
  const block = 4;
  const slots = Array.from({ length: length / block }, () => ({
    start: Infinity, count: 0,
    transforms: new Float32Array(block * 2 * amount * 16),
    colors: new Float32Array(block * 2 * amount * 3),
  }));
  function fill(slot: typeof slots[number], start: number) {
    slot.start = start;
    let count = 0;
    for (let m = start; m < start + block; m++) {
      if (m < 0 || m + 1 >= world.length) continue;
      let state = Math.imul(m + 1, 0xbe76b51d) >>> 0;
      function random() {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
      }
      for (const sign of [-1, 1]) {
        // Small debris fans bunch along the broken lip of the pavement.
        const spread = 3.51 + 0.56 * random();
        const n = Math.ceil(amount * (0.15 + 0.85 * random() ** 2));
        for (let i = 0; i < n; i++) {
          const station = m + random();
          const at = Math.floor(station / span);
          const row = (station / span - at) * rows;
          const strip = Math.floor(row);
          const t = row - strip;
          const dist = THREE.MathUtils.clamp(spread + 0.41 * (random() + random() - 1), 3.31, 4.23);
          let k = center;
          while (offsets[k + 1] < dist) k++;
          if (sign < 0) k = stride - 2 - k;
          const u = (sign * dist - offsets[k]) / (offsets[k + 1] - offsets[k]);
          const v = strip * stride + k;
          const { position, finish } = sections[at].geometry.attributes;
          const radius = (0.006 + 0.028 * random() ** 2) * (dist < 3.5 ? 0.69 : 1);
          const light = (0.57 + 1.35 * random()) * (1 - 0.32 * world.wetness.value);
          const angle = random() * Math.PI * 2;
          scale.set(radius, radius * (0.26 + 0.54 * random()), radius * (0.6 + 0.62 * random()));
          // The displaced gravel scan carries the fines. Keep the larger
          // silhouettes and the chips spilled onto asphalt. Consume all
          // random values first so the remaining stones never move.
          if (dist >= 3.65 && radius < .011) continue;
          if (finish.getX(v) > 0.15 || (station > 11888 && station < 11923)) continue;
          if (t + u < 1) {
            a.fromBufferAttribute(position, v);
            b.fromBufferAttribute(position, v + 1);
            c.fromBufferAttribute(position, v + stride);
            pos
              .copy(a)
              .multiplyScalar(1 - u - t)
              .addScaledVector(b, u)
              .addScaledVector(c, t);
          } else {
            a.fromBufferAttribute(position, v + 1 + stride);
            b.fromBufferAttribute(position, v + stride);
            c.fromBufferAttribute(position, v + 1);
            pos
              .copy(a)
              .multiplyScalar(u + t - 1)
              .addScaledVector(b, 1 - u)
              .addScaledVector(c, 1 - t);
          }
          normal.crossVectors(b.sub(a), c.sub(a)).normalize();
          orientation.setFromUnitVectors(up, normal).multiply(yaw.setFromAxisAngle(up, angle));
          matrix.compose(pos, orientation, scale).toArray(slot.transforms, count * 16);
          // Mix rust-coloured fragments with grey, quartz-rich chips. Draw
          // from a separate hash so the seeded placement sequence is stable.
          const mineral = (Math.imul(state, 0x9e3779b1) >>> 0) / 4294967296;
          color.setRGB(
            light * (1.11 - 0.3 * mineral),
            light * (0.9 + 0.14 * mineral),
            light * (0.71 + 0.52 * mineral),
          ).toArray(slot.colors, count++ * 3);
        }
      }
    }
    slot.count = count;
  }
  let previous = Infinity;
  return {
    bed,
    update(s: number) {
      const { x, z } = world.camera.position;
      const eye = world.nearest(x, z)?.s ?? s;
      const start = Math.floor(eye / block) * block - length / 2;
      if (start === previous) return;
      previous = start;
      let count = 0;
      for (let m = start; m < start + length; m += block) {
        const slot = slots[((m / block) % slots.length + slots.length) % slots.length];
        if (slot.start !== m) fill(slot, m);
        bed.instanceMatrix.array.set(slot.transforms.subarray(0, slot.count * 16), count * 16);
        bed.instanceColor!.array.set(slot.colors.subarray(0, slot.count * 3), count * 3);
        count += slot.count;
      }
      bed.count = count;
      for (const attribute of [bed.instanceMatrix, bed.instanceColor!]) {
        attribute.clearUpdateRanges();
        if (!count) continue;
        attribute.addUpdateRange(0, count * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    },
  };
}
