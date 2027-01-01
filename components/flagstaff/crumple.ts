import * as THREE from "three";
import { crushShader } from "./crush-shader";
import type { Damage, Hit } from "./damage";
import { glassEnabled, glassRuntime } from "./glass/lead-runtime";

const { smoothstep, clamp } = THREE.MathUtils;

// A common displacement field keeps the skin, lamp internals, plate and
// dozens of individual pieces of trim together across their mesh seams.
// The grid is fixed to the undamaged car, in metres (-X nose, +Z left).
const resolution = 16;
const cols = 81, rows = 25, layers = 35;
const plane = cols * rows;
const size = layers * plane;
const centerX = (cols - 1) / 2, centerZ = (layers - 1) / 2;

function field() {
  const data = new Float32Array(4 * size);
  const grid = new THREE.Data3DTexture(data, cols, rows, layers);
  grid.type = THREE.FloatType;
  grid.needsUpdate = true;
  const bounds = new THREE.Box3();
  bounds.min.setScalar(1);
  bounds.max.setScalar(-1);
  const point = new THREE.Vector3();
  const transfer = new Float64Array(rows), vertical = new Float64Array(rows);
  const lidHeight = new Float64Array(rows), apron = new Float64Array(rows);
  for (let j = 0; j < rows; j++) {
    lidHeight[j] = smoothstep(j / resolution, .65, .84);
    apron[j] = .068 * (1 - smoothstep(j / resolution, .2, .47));
  }

  function apply(hit: Hit) {
    const { depth, side, nx, nz, width } = hit;
    if (!depth) return;
    const end = side === "front" || side === "rear";
    const front = side === "front";
    const beam = 1 - smoothstep(Math.abs(hit.y - .43), .06, .35);
    // At low energy only the cover and absorbers yield. Higher work
    // progressively engages the wheelhouses, then the stiffer bulkhead.
    const reach = end ? .21 + 1.18 * (1 - Math.exp(-3 * depth)) + .35 * depth : .26 + 1.25 * depth;
    const buckle = smoothstep(depth, end ? .085 : .025, end ? .42 : .2);
    // Height falloff is constant across a whole horizontal slice.
    for (let j = 0; j < rows; j++) {
      const h = Math.abs(j / resolution - hit.y);
      transfer[j] = end ? beam * (.26 + .38 * (1 - smoothstep(h, .1, .4))) : 0;
      vertical[j] = end ? 1 - smoothstep(h, .1 + .4 * depth, .38 + .82 * depth)
        : 1 - smoothstep(h, .15 + .58 * depth, .54 + 1.63 * depth);
    }
    for (let k = 0; k < layers; k++) {
      const z = (k - centerZ) / resolution;
      for (let i = 0; i < cols; i++) {
        const x = (i - centerX) / resolution;
        const inward = Math.max(0, end ? (x - hit.x) * Math.sign(nx) : (z - hit.z) * Math.sign(nz));
        if (inward >= reach) continue;
        const across = end ? z - hit.z : x - hit.x;
        const gap = Math.max(0, Math.abs(across) - width * .46);
        // The beam spreads some load beyond the contact patch, especially
        // near its two mounts. A post still leaves a deep local indentation.
        const local = 1 - smoothstep(gap, 0, .31 + .43 * depth + .16 * inward);
        const spread = end ? 1 - smoothstep(gap, 0, 1.05 + .24 * depth) : 0;
        if (!local && !spread) continue;
        const load = depth * (1 - inward / reach) ** 1.12;
        const shoulder = smoothstep(Math.abs(z), .5, .81);
        // The thin bonnet and deck lid lift around a transverse crease,
        // while the fender bows out around the corner of the wheelhouse.
        const lid = (Math.abs(x) - (front ? 1.1 : 1.6)) / (front ? 1.04 : .52);
        const hinge = Math.max(0, 1 - Math.abs(2 * lid - 1 + .24 * across + .08 * Math.sin(9 * z)));
        const crease = Math.max(0, 1 - 6 * Math.abs(lid - .32 - .16 * across));
        const ridge = Math.max(0, 1 - 8 * Math.abs(lid - .68 + .23 * across));
        const lift = depth * buckle * (.51 * hinge - .18 * crease + .135 * ridge)
          * (front ? 1 : .61) * (1 - .93 * shoulder);
        const wave = 1.3 * Math.sin(8 * across);
        let low = rows, high = -1;
        for (let j = 0; j < rows; j++) {
          const y = j / resolution;
          const lateral = local * (1 - transfer[j]) + spread * transfer[j];
          if (!vertical[j] || !lateral) continue;
          if (j < low) low = j;
          high = j;
          const dent = load * lateral * vertical[j];
          const fold = Math.sin(21 * inward + 6 * across + 4 * y + wave) * buckle;
          let amount = dent;
          if (!end) {
            const sill = (1 - smoothstep(y, .18, .44)) * (1 - buckle);
            const edge = Math.abs(across) - .5 * width - .17 * Math.abs(y - .6);
            const pinch = Math.max(0, 1 - 11 * Math.abs(edge - .11));
            amount *= 1 - .33 * sill + .14 * fold * (1 - local) - .14 * buckle * pinch;
          }
          const index = 4 * (i + j * cols + k * plane);
          const up = end
            ? lift * lateral * vertical[j] * lidHeight[j] + dent * (.067 * fold - apron[j])
            : dent * (.085 * fold - .08);
          const out = end ? Math.sign(z) * shoulder * dent * (.18 + .09 * fold) * buckle : 0;
          // Superimpose perpendicular blows. Overlapping dents on one
          // face are limited by the deepest intrusion at that point.
          const ax = nx * amount, az = nz * amount + out;
          if (Math.abs(ax) > Math.abs(data[index])) data[index] = ax;
          if (Math.abs(az) > Math.abs(data[index + 2])) data[index + 2] = az;
          if (Math.abs(up) > Math.abs(data[index + 1])) data[index + 1] = up;
        }
        if (high >= low) {
          bounds.expandByPoint(point.set(x, low / resolution, z));
          bounds.expandByPoint(point.set(x, high / resolution, z));
        }
      }
    }
  }

  // Interpolate a displacement and its three derivatives together. The
  // latter tilt the authored normal with the sheet, preserving hard edges
  // and the B5's smooth highlights even on its simplified driving mesh.
  const a = new THREE.Vector4(), b = new THREE.Vector4(), c = new THREE.Vector4();
  function sample(t: number, u: number, v: number, w: number, out: THREE.Vector4) {
    const p = data[t], q = data[t + 4 * cols], r = data[t + 4 * plane], s = data[t + 4 * (plane + cols)];
    const du0 = data[t + 4] - p, du1 = data[t + 4 * cols + 4] - q;
    const du2 = data[t + 4 * plane + 4] - r, du3 = data[t + 4 * (plane + cols) + 4] - s;
    const dp = p + u * du0, dq = q + u * du1, dr = r + u * du2, ds = s + u * du3;
    const near = dp + v * (dq - dp), far = dr + v * (ds - dr);
    out.set(
      resolution * ((1 - w) * (du0 + v * (du1 - du0)) + w * (du2 + v * (du3 - du2))),
      resolution * ((1 - w) * (dq - dp) + w * (ds - dr)),
      resolution * (far - near), near + w * (far - near),
    );
  }

  function bend(p: THREE.Vector3, normal: THREE.Vector3) {
    const x = clamp(p.x * resolution + centerX, 0, cols - 1.001);
    const y = clamp(p.y * resolution, 0, rows - 1.001);
    const z = clamp(p.z * resolution + centerZ, 0, layers - 1.001);
    const i = x | 0, j = y | 0, k = z | 0;
    const t = 4 * (i + j * cols + k * plane);
    sample(t, x - i, y - j, z - k, a);
    sample(t + 1, x - i, y - j, z - k, b);
    sample(t + 2, x - i, y - j, z - k, c);
    p.x += a.w;
    p.y += b.w;
    p.z += c.w;
    // Inverse transpose via cofactors. Normalization below cancels the
    // determinant's magnitude but its sign matters on a folded-over face.
    const ax = 1 + a.x, by = 1 + b.y, cz = 1 + c.z;
    const xx = by * cz - b.z * c.y, xy = b.z * c.x - b.x * cz, xz = b.x * c.y - by * c.x;
    const det = ax * xx + a.y * xy + a.z * xz;
    if (Math.abs(det) > 1e-6) {
      const { x, y, z } = normal;
      normal.set(
        xx*x + xy*y + xz*z,
        (a.z*c.y - a.y*cz)*x + (ax*cz - a.z*c.x)*y + (a.y*c.x - ax*c.y)*z,
        (a.y*b.z - a.z*by)*x + (a.z*b.x - ax*b.z)*y + (ax*by - a.y*b.x)*z,
      );
      if (det < 0) normal.negate();
    }
    return Math.max(-a.x, -c.z, .57 * Math.abs(b.x), .65 * Math.abs(a.z + c.x));
  }
  // When the tail swings into another obstacle, the settled front dent
  // doesn't need to be synthesized again for every step of the new pulse.
  // A strike may also deepen an existing patch or evict a small old one.
  let cached: Float32Array | undefined;
  const extent = new THREE.Box3();
  const prefix: { hit: Hit; time: number; depth: number }[] = [];
  function load(hits: Hit[]) {
    const last = hits.length - 1;
    const reuse = last > 0 && prefix.length === last && prefix.every(({ hit, time, depth }, i) =>
      hits[i] === hit && hit.time === time && hit.depth === depth);
    if (reuse && cached) {
      bounds.copy(extent);
      data.set(cached);
    } else {
      bounds.makeEmpty();
      data.fill(0);
      prefix.length = 0;
      for (let i = 0; i < last; i++) {
        const hit = hits[i];
        apply(hit);
        prefix.push({ hit, time: hit.time, depth: hit.depth });
      }
      if (last > 0) {
        cached ??= new Float32Array(data.length);
        cached.set(data);
        extent.copy(bounds);
      }
    }
    if (last >= 0) apply(hits[last]);
    bounds.expandByScalar(1 / resolution);
    if (bounds.isEmpty()) {
      bounds.min.setScalar(1);
      bounds.max.setScalar(-1);
    }
  }
  return { bend, bounds, grid, load };
}

// A few black liners and rubber strips span the entire panel on a single
// triangle. Bisect long edges before bending, or the sill stays stretched
// across a pole and the backing cuts through a folded hood.
function subdivide(source: THREE.BufferGeometry, spacing: number) {
  if (!source.index) return source;
  const positions: THREE.Vector3[] = [], faces: number[] = [];
  const midpoints = new Map<number, number>();
  const a: number[] = [], b: number[] = [];
  const p = source.attributes.position;
  for (let i = 0; i < p.count; i++) positions.push(new THREE.Vector3().fromBufferAttribute(p, i));
  function triangle(i: number, j: number, k: number) {
    const ab = positions[i].distanceToSquared(positions[j]);
    const bc = positions[j].distanceToSquared(positions[k]);
    const ca = positions[k].distanceToSquared(positions[i]);
    if (Math.max(ab, bc, ca) <= spacing * spacing) {
      faces.push(i, j, k);
      return;
    }
    if (bc > ab && bc >= ca) [i, j, k] = [j, k, i];
    else if (ca > ab) [i, j, k] = [k, i, j];
    const key = Math.min(i, j) * 65536 + Math.max(i, j);
    let m = midpoints.get(key);
    if (m === undefined) {
      m = positions.length;
      midpoints.set(key, m);
      positions.push(positions[i].clone().lerp(positions[j], .5));
      a.push(i);
      b.push(j);
    }
    triangle(i, m, k);
    triangle(m, j, k);
  }
  const index = source.index.array;
  for (let i = 0; i < index.length; i += 3) triangle(index[i], index[i + 1], index[i + 2]);
  const result = new THREE.BufferGeometry().setIndex(faces);
  for (const [name, attr] of Object.entries(source.attributes)) {
    const n = attr.itemSize;
    const values = new Float32Array(positions.length * n);
    for (let i = 0; i < attr.count; i++)
      for (let j = 0; j < n; j++) values[i*n+j] = attr.getComponent(i, j);
    for (let i = 0; i < a.length; i++)
      for (let j = 0; j < n; j++) values[(i+attr.count)*n+j] = .5 * (values[a[i]*n+j] + values[b[i]*n+j]);
    result.setAttribute(name, new THREE.BufferAttribute(values, n));
  }
  return result;
}

// The driving rig simplifies by replacing the index alone. Compact the
// active vertices for each breakaway mesh. This also separates each lamp
// from its opposite-side sibling, which shares its original attributes.
function writable(source: THREE.BufferGeometry) {
  const geometry = new THREE.BufferGeometry();
  const pos = source.attributes.position;
  const map = new Uint32Array(pos.count);
  const active = new Uint32Array(pos.count);
  let count = 0;
  if (source.index) {
    const index = source.index.clone();
    for (let i = 0; i < index.count; i++) {
      const vertex = index.getX(i);
      if (!map[vertex]) {
        active[count] = vertex;
        map[vertex] = ++count;
      }
      index.setX(i, map[vertex] - 1);
    }
    geometry.setIndex(index);
  } else {
    for (; count < pos.count; count++) active[count] = count;
  }
  for (const [name, attr] of Object.entries(source.attributes)) {
    const copy = name === "normal" || name === "position"
      ? new THREE.BufferAttribute(new Float32Array(3 * count), 3)
      : new THREE.BufferAttribute(attr.array.slice(0, count * attr.itemSize), attr.itemSize, attr.normalized);
    if (name !== "normal" && name !== "position") {
      for (let i = 0; i < count; i++) {
        if (attr instanceof THREE.BufferAttribute) copy.copyAt(i, attr, active[i]);
        else for (let j = 0; j < attr.itemSize; j++) copy.setComponent(i, j, attr.getComponent(active[i], j));
      }
    }
    geometry.setAttribute(name, copy);
  }
  return { geometry, active: active.subarray(0, count) };
}

// Only parts that actually separate need a frozen copy. Prepare the index
// remap at load and reuse the output buffers across impacts and replays.
function panel(mesh: THREE.Mesh, toCar: THREE.Matrix4, rest: THREE.BufferGeometry) {
  const { geometry, active } = writable(rest);
  const finish = (mesh.material as THREE.Material).name;
  const paint = rest.attributes.color && (finish === "B5 body" || finish === "A4 bumper");
  const lining = finish === "B5 plastic" || finish === "B5 bump_plastic";
  const toLocal = toCar.clone().invert();
  const normals = new THREE.Matrix3().getNormalMatrix(toCar);
  const inverse = new THREE.Matrix3().setFromMatrix4(toCar).transpose();
  // Resolve the GLB's normalized and interleaved attributes once. The
  // compact rest pose is in metres, shared by all replays of this part.
  const origin = new Float32Array(active.length * 6);
  const v = new THREE.Vector3();
  for (let i = 0; i < active.length; i++) {
    v.fromBufferAttribute(rest.attributes.position, active[i]).applyMatrix4(toCar).toArray(origin, 6*i);
    v.fromBufferAttribute(rest.attributes.normal, active[i]).applyMatrix3(normals).toArray(origin, 6*i+3);
  }
  const { position, normal: direction } = geometry.attributes;
  const base = paint ? geometry.attributes.color.clone() : undefined;
  mesh.geometry = geometry;
  return {
    geometry,
    update(deformation: ReturnType<typeof field>, point: THREE.Vector3, normal: THREE.Vector3) {
      for (let i = 0; i < position.count; i++) {
        point.fromArray(origin, 6*i);
        normal.fromArray(origin, 6*i+3);
        const side = point.z;
        const stress = deformation.bend(point, normal);
        // The thin door card gives way before the outer pressing. Keep its
        // coarse triangles inside the skin where the two folds meet.
        if (lining && Math.abs(side) > .54 && Math.abs(point.z) < Math.abs(side))
          point.z += .14 * (point.z - side);
        if (base) {
          // Scuff the lacquer at high compression and sharp changes in
          // slope. Reapply to the baked colour to avoid darkening on replay.
          const wear = 1 - .55 * smoothstep(stress, .53, 1.12);
          geometry.attributes.color.setXYZ(i, base.getX(i) * wear, base.getY(i) * wear, base.getZ(i) * wear);
        }
        point.applyMatrix4(toLocal);
        normal.applyNormalMatrix(inverse);
        point.toArray(position.array, i * 3);
        normal.toArray(direction.array, i * 3);
      }
      position.needsUpdate = direction.needsUpdate = true;
      if (paint) geometry.attributes.color.needsUpdate = true;
      geometry.boundingBox = geometry.boundingSphere = null;
    },
  };
}

// The engine and its mounts displace as a unit under the folding bonnet.
// The visible assembly includes the radiator pack and front accessories,
// so shorten their envelope as the space ahead of the block runs out.
function engine(model: THREE.Group) {
  const power = model.getObjectByName("Powertrain");
  if (!power) return;
  const position = power.position.clone(), scale = power.scale.clone(), angle = power.rotation.y;
  return (hits: Hit[]) => {
    let crush = 0, skew = 0;
    for (const hit of hits) {
      if (hit.side !== "front") continue;
      const gap = Math.abs(hit.z) - hit.width / 2;
      const stroke = Math.max(0, hit.depth - .12) * (1 - smoothstep(gap, .08, .81));
      if (stroke > crush) {
        crush = stroke;
        skew = hit.z * crush;
      }
    }
    power.scale.x = scale.x * (1 - .54 * crush);
    power.rotation.y = angle + .17 * skew;
    power.position.copy(position);
    power.position.x -= .18 * crush;
    power.position.y -= .067 * crush;
    power.position.z -= .27 * skew;
  };
}

// The export packs all the glass into one mesh in car coordinates. Cast
// against the bent pane itself, so cracks follow the curvature and stop
// at the seals. A branch that misses the pane terminates at that edge.
function glazing(window: THREE.Mesh, pool?: THREE.Group) {
  const face = new THREE.Triangle();
  const ray = new THREE.Ray();
  const point = new THREE.Vector3();
  const material = new THREE.LineBasicMaterial({
    color: 0xd7ecf2, transparent: true, opacity: .52, depthWrite: false,
    blending: THREE.CustomBlending, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(), material);
  lines.name = "Glass fractures";
  lines.renderOrder = 4;
  // 13 branches, each with eight segments and two possible forks, per hit.
  const positions = new THREE.BufferAttribute(new Float32Array(10 * 13 * 10 * 6), 3);
  positions.setUsage(THREE.DynamicDrawUsage);
  lines.geometry.setAttribute("position", positions);
  lines.frustumCulled = false;
  const vertices: number[] = [];
  function fracture(hit: Hit) {
    const end = hit.side === "front" || hit.side === "rear";
    const front = hit.side === "front";
    const stress = end ? hit.depth - (front ? .44 : .37) : hit.depth - .15;
    if (stress <= 0 || (!end && Math.abs(hit.x - .32) > .94 + hit.width / 2)) return;
    const cx = end ? clamp(hit.z || .33, -.43, .43) : clamp(hit.x, -.44, 1.04);
    const cy = front ? 1.004 : 1.045;
    const sign = Math.sign(end ? hit.x : hit.z);
    const reach = Math.min(.52, .1 + 1.3 * stress);
    const { index, attributes } = window.geometry;
    if (!index) return;
    // Project the pane onto the two axes perpendicular to the ray.
    // Reject each triangle by its extents before the exact intersection.
    // This avoids rebuilding a mesh and gathering UVs/normals for each ray.
    const tiles: { a: number; b: number; c: number; left: number; right: number; bottom: number; top: number }[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      const pos = attributes.position;
      const x = pos.getX(a), z = pos.getZ(a);
      if ((end ? x : z) * sign < .26 || Math.abs((end ? z : x) - cx) > reach + .13) continue;
      const u = end ? z : x, v = end ? pos.getZ(b) : pos.getX(b), w = end ? pos.getZ(c) : pos.getX(c);
      const ya = pos.getY(a), yb = pos.getY(b), yc = pos.getY(c);
      tiles.push({ a, b, c, left: Math.min(u, v, w), right: Math.max(u, v, w),
        bottom: Math.min(ya, yb, yc), top: Math.max(ya, yb, yc) });
    }
    ray.direction.set(end ? -sign : 0, 0, end ? 0 : -sign);
    const trace = (x: number, y: number) => {
      ray.origin.set(end ? sign * 2 : x, y, end ? x : sign * 1.3);
      let nearest = 1.65;
      for (const tile of tiles) {
        if (x < tile.left || x > tile.right || y < tile.bottom || y > tile.top) continue;
        face.setFromAttributeAndIndices(attributes.position, tile.a, tile.b, tile.c);
        if (ray.intersectTriangle(face.a, face.b, face.c, false, point))
          nearest = Math.min(nearest, ray.origin.distanceTo(point));
      }
      return nearest < 1.65 ? ray.at(nearest, new THREE.Vector3()) : undefined;
    };
    const center = trace(cx, cy);
    if (!center) return;
    for (let i = 0; i < 13; i++) {
      // Each branch grows along the same path even if an adjacent one
      // reaches the seal during an earlier stage of compression.
      let seed = 913 + i * 21701;
      const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
      let p = center;
      const angle = (i + random() * .67) * 2 * Math.PI / 13;
      const length = reach * (.42 + random() * .58);
      for (let j = 1; j <= 8; j++) {
        const t = length * (j / 8) ** 1.46;
        const a = angle + (random() - .5) * .128;
        const q = trace(cx + t * Math.cos(a), cy + t * Math.sin(a) * (end ? .48 : 1));
        if (!q) break;
        vertices.push(p.x, p.y, p.z, q.x, q.y, q.z);
        if ((j === 3 || j === 5) && random() > .33) {
          const branch = a + .28 + random() * .23;
          const tip = trace(cx + t * Math.cos(branch), cy + t * Math.sin(branch) * (end ? .48 : 1));
          if (tip) vertices.push(q.x, q.y, q.z, tip.x, tip.y, tip.z);
        }
        p = q;
      }
    }
  }
  function reset() {
    lines.removeFromParent();
    lines.geometry.setDrawRange(0, 0);
    pool?.add(lines);
  }
  reset();
  return {
    update(hits: Hit[]) {
      vertices.length = 0;
      for (const hit of hits) fracture(hit);
      if (!vertices.length) return reset();
      positions.array.set(vertices);
      positions.clearUpdateRanges();
      positions.addUpdateRange(0, vertices.length);
      positions.needsUpdate = true;
      lines.geometry.setDrawRange(0, vertices.length / 3);
      if (lines.parent !== window) window.add(lines);
    },
    reset,
    dispose() {
      lines.removeFromParent();
      lines.geometry.dispose();
      material.dispose();
    },
  };
}

export function crumple(model: THREE.Group, pool?: THREE.Group) {
  const deformation = field();
  const shader = pool && crushShader(deformation.grid, deformation.bounds, resolution);
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  const moveEngine = engine(model);
  const panels = new Map<THREE.Mesh, { frame: THREE.Matrix4; rest: THREE.BufferGeometry }>();
  const copies = new Map<THREE.Mesh, ReturnType<typeof panel>>();
  const restore: (() => void)[] = [];
  let glass: ReturnType<typeof glazing> | undefined;
  let panes: ReturnType<typeof glassRuntime>;
  let windscreen: THREE.Mesh | undefined;
  let previous: Damage | undefined, revision = -1;
  model.updateWorldMatrix(true, true);
  const frame = model.matrixWorld.clone().invert();
  function visit(part: THREE.Object3D) {
    // Hubs and dampers have independent motion. Capture panel transforms
    // only once, before the latch lets go and the hood hinge rotates.
    if (/^(?:(?:Hub|Damper|Wheel)[FR][LR]|[AS]4Rolling|Powertrain)$/.test(part.name)) return;
    if (part instanceof THREE.Mesh && part.geometry.attributes.normal && !Array.isArray(part.material)) {
      const original = part.geometry as THREE.BufferGeometry;
      const finish = part.material.name;
      const rest = /^(A4 lower door rubber|A4 sill seal|Sill stone guard|B5 black)$/.test(finish)
        ? subdivide(original, .13) : original;
      const local = frame.clone().multiply(part.matrixWorld);
      panels.set(part, { frame: local, rest });
      if (finish === "B5 window") {
        if (shader && glassEnabled()) windscreen = part;
        else glass = glazing(part, pool);
      }
      // Glass needs CPU-visible positions for crack tracing and the
      // driver's live mirrors swap materials. These are small meshes.
      const pane = /^(B5 window|.*mirror silver|B5 mirrorLeft|B5 mirrorRight)$/.test(finish);
      if (shader && !pane) {
        part.geometry = rest;
        shader.bind(part, local, finish === "B5 body" || finish === "A4 bumper",
          finish === "B5 plastic" || finish === "B5 bump_plastic");
      } else {
        if (!rest.boundingBox) rest.computeBoundingBox();
        const box = rest.boundingBox!.clone().applyMatrix4(local);
        cpu.push({ mesh: part, original, box });
      }
      if (rest !== original) restore.push(() => { part.geometry = original; rest.dispose(); });
    }
    for (const child of part.children) visit(child);
  }
  const cpu: { mesh: THREE.Mesh; original: THREE.BufferGeometry; box: THREE.Box3 }[] = [];
  visit(model);

  function prepare(source: THREE.Mesh, target: THREE.Mesh) {
    const info = panels.get(source);
    if (!info) return;
    const copy = panel(target, info.frame, info.rest);
    copies.set(target, copy);
    if (target !== source) copy.update(deformation, point, normal);
    return copy;
  }
  function load(damage: Damage) {
    if (previous === damage && revision === damage.revision) return;
    deformation.load(damage.hits);
    previous = damage;
    revision = damage.revision;
  }
  function freeze(target: THREE.Mesh, damage: Damage) {
    load(damage);
    copies.get(target)?.update(deformation, point, normal);
  }
  function reset() {
    glass?.reset();
    panes?.reset();
    if (shader) deformation.load([]);
    for (const { mesh, original } of cpu) {
      if (shader) copies.get(mesh)!.update(deformation, point, normal);
      else mesh.geometry = original;
    }
    moveEngine?.([]);
    deformation.bounds.min.setScalar(1);
    deformation.bounds.max.setScalar(-1);
    previous = undefined;
    revision = -1;
  }
  // Bind the pane buffers during the same upload as the rest of the car.
  // A repair reuses these CPU-visible positions for the next set of cracks.
  if (shader) {
    for (const { mesh, original } of cpu) {
      const copy = prepare(mesh, mesh)!;
      copy.update(deformation, point, normal);
      restore.push(() => { mesh.geometry = original; });
    }
    if (windscreen) {
      panes = glassRuntime(model, windscreen, pool?.parent?.parent ?? undefined);
      if (!panes) glass = glazing(windscreen, pool);
    }
  }
  function update(damage: Damage | undefined) {
    if (!damage?.hits.length) return reset();
    load(damage);
    if (!deformation.bounds.isEmpty()) deformation.grid.needsUpdate = true;
    moveEngine?.(damage.hits);
    for (const { mesh, box } of cpu) {
      if (!box.intersectsBox(deformation.bounds)) continue;
      const copy = copies.get(mesh) ?? prepare(mesh, mesh)!;
      mesh.geometry = copy.geometry;
      copy.update(deformation, point, normal);
    }
    glass?.update(damage.hits);
    panes?.update(damage.hits, damage);
  }
  return {
    update, prepare, freeze, glass: panes,
    dispose() {
      reset();
      for (const copy of copies.values()) copy.geometry.dispose();
      glass?.dispose();
      panes?.dispose();
      shader?.dispose();
      deformation.grid.dispose();
      for (const release of restore) release();
    },
  };
}
