import * as THREE from "three";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";

// Local repairs to the shading of the B5 flanks and nose. Positions are
// in car metres (-X forward, +Y up, +Z left). Every rule works on the
// absolute lateral offset, so both sides receive the same correction.
// The showroom shares the decoded attributes, so edits go to copies.

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

const ease = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function table(xs: number[], ys: number[], x: number) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++)
    if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
}

function copyOf(attr: Attribute) {
  const Storage = attr.array.constructor as new (length: number) => THREE.TypedArray;
  if (attr instanceof THREE.BufferAttribute) return attr.clone();
  const copy = new THREE.BufferAttribute(new Storage(attr.count * attr.itemSize), attr.itemSize, attr.normalized);
  for (let i = 0; i < attr.count; i++)
    for (let c = 0; c < attr.itemSize; c++) copy.setComponent(i, c, attr.getComponent(i, c));
  return copy;
}

// A writable working set over one indexed mesh.
function surface(geometry: THREE.BufferGeometry) {
  const { index, attributes: { position, normal, color } } = geometry;
  if (!index || !position || !normal || !color || geometry.groups.length ||
      geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return;
  const count = position.count;
  const p = new Float32Array(count * 3), n = new Float32Array(count * 3), shade = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) {
      p[i * 3 + c] = position.getComponent(i, c);
      n[i * 3 + c] = normal.getComponent(i, c);
    }
    shade[i] = color.getX(i);
  }
  const faces = Uint32Array.from(index.array as ArrayLike<number>);
  const touched = new Uint8Array(count);
  let moved = false;
  const s = {
    count, p, n, shade, faces,
    x: (i: number) => p[i * 3],
    y: (i: number) => p[i * 3 + 1],
    out: (i: number) => Math.abs(p[i * 3 + 2]),
    side: (i: number) => p[i * 3 + 2] < 0 ? -1 : 1,
    nx: (i: number) => n[i * 3],
    ny: (i: number) => n[i * 3 + 1],
    nout: (i: number) => n[i * 3 + 2] * (p[i * 3 + 2] < 0 ? -1 : 1),
    // Blend toward a normal given with its lateral part facing outward.
    turn(i: number, x: number, y: number, out: number, weight = 1) {
      if (weight <= 0) return;
      const k = i * 3, side = s.side(i);
      const length = Math.hypot(x, y, out) || 1;
      const a = n[k] + (x / length - n[k]) * weight;
      const b = n[k + 1] + (y / length - n[k + 1]) * weight;
      const c = n[k + 2] + (side * out / length - n[k + 2]) * weight;
      const l = Math.hypot(a, b, c) || 1;
      n[k] = a / l; n[k + 1] = b / l; n[k + 2] = c / l;
      touched[i] |= 1;
    },
    light(i: number, value: number) {
      if (Math.abs(value - shade[i]) < .002) return;
      shade[i] = value;
      touched[i] |= 2;
    },
    shift(i: number, dx: number) {
      if (!dx) return;
      p[i * 3] += dx;
      touched[i] |= 4;
      moved = true;
    },
    commit() {
      const normals = copyOf(normal), colors = copyOf(color);
      const positions = moved ? copyOf(position) : undefined;
      for (let i = 0; i < count; i++) {
        if (touched[i] & 1) normals.setXYZ(i, n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
        if (touched[i] & 2) colors.setXYZ(i, shade[i], shade[i], shade[i]);
        if (touched[i] & 4) positions!.setX(i, p[i * 3]);
      }
      geometry.setAttribute("normal", normals);
      geometry.setAttribute("color", colors);
      if (positions) geometry.setAttribute("position", positions);
    },
  };
  return s;
}
type Surface = NonNullable<ReturnType<typeof surface>>;

type Island = { vertices: number[]; faces: number[]; min: THREE.Vector3; max: THREE.Vector3 };

// Connected pieces of the index buffer, optionally limited to a region.
function islands(s: Surface, faces: ArrayLike<number>, keep: (i: number) => boolean = () => true) {
  const parent = new Int32Array(s.count).fill(-1);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const chosen: number[] = [];
  for (let t = 0; t < faces.length; t += 3) {
    const a = faces[t], b = faces[t + 1], c = faces[t + 2];
    if (!keep(a)) continue;
    if (parent[a] < 0) parent[a] = a;
    if (parent[b] < 0) parent[b] = b;
    if (parent[c] < 0) parent[c] = c;
    parent[find(b)] = find(a);
    parent[find(c)] = find(a);
    chosen.push(t);
  }
  const found = new Map<number, Island>();
  const v = new THREE.Vector3();
  for (const t of chosen) {
    const root = find(faces[t]);
    let island = found.get(root);
    if (!island) found.set(root, island = {
      vertices: [], faces: [], min: new THREE.Vector3(Infinity, Infinity, Infinity),
      max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
    });
    island.faces.push(faces[t], faces[t + 1], faces[t + 2]);
  }
  for (let i = 0; i < s.count; i++) {
    if (parent[i] < 0) continue;
    const island = found.get(find(i))!;
    island.vertices.push(i);
    v.set(s.x(i), s.y(i), s.out(i));
    island.min.min(v);
    island.max.max(v);
  }
  return [...found.values()];
}

// Vertices on faces that run a long way along the car.
function spanning(s: Surface, faces: ArrayLike<number>, length: number) {
  const found = new Set<number>();
  for (let t = 0; t < faces.length; t += 3) {
    const a = s.x(faces[t]), b = s.x(faces[t + 1]), c = s.x(faces[t + 2]);
    if (Math.max(a, b, c) - Math.min(a, b, c) > length)
      for (let k = 0; k < 3; k++) found.add(faces[t + k]);
  }
  return found;
}

// ---------------------------------------------------------------- sills

// The 1 mm reduction drops the support rings beside each end of the sill
// strips. The rolled end normals and their occlusion then run the whole
// length of a door. Give those corners the section of the nearest clean
// ring from the original strip. The triangle count stays the same.
function sillSections(geometry: THREE.BufferGeometry, original: THREE.BufferAttribute) {
  const s = surface(geometry);
  if (!s) return;
  const long = spanning(s, s.faces, .04);
  for (const strip of islands(s, original.array as ArrayLike<number>)) {
    const clean = strip.vertices.filter(i => Math.abs(s.nx(i)) < .05);
    if (clean.length < 6) continue;
    for (const i of strip.vertices) {
      if (!long.has(i) || Math.abs(s.nx(i)) < .05) continue;
      let best = -1, score = Infinity;
      for (const j of clean) {
        // The strips rise gently toward the nose.
        const along = s.x(j) - s.x(i);
        const d = Math.hypot(s.y(j) - s.y(i) + .009 * along, s.out(j) - s.out(i) + .006 * along) + .05 * Math.abs(along);
        if (d < score) { score = d; best = j; }
      }
      s.turn(i, s.nx(best), s.ny(best), s.nout(best));
      s.light(i, s.shade[best]);
    }
  }
  s.commit();
}

// --------------------------------------------------------------- bumper

// Position-only reduction folds the rolled top edge of the bumper and
// the ledge under its lower edge into the broad faces, which shows as
// teeth in the highlights. Weigh normals and occlusion as well, within
// the same triangle budget.
function reduceShaded(geometry: THREE.BufferGeometry) {
  const { index, attributes: { position, normal, color } } = geometry;
  if (!MeshoptSimplifier.supported || !index || index.count < 3000 || !normal ||
      !(position instanceof THREE.BufferAttribute) || !(position.array instanceof Float32Array)) return false;
  const attrs = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; i++) {
    attrs[i * 4] = normal.getX(i);
    attrs[i * 4 + 1] = normal.getY(i);
    attrs[i * 4 + 2] = normal.getZ(i);
    attrs[i * 4 + 3] = color ? color.getX(i) : 1;
  }
  const source = new Uint32Array(index.array);
  const [indices] = MeshoptSimplifier.simplifyWithAttributes(
    source, position.array, 3, attrs, 4, [.3, .3, .3, .2], null,
    3 * Math.floor(index.count / 15), .001, ["LockBorder", "ErrorAbsolute"],
  );
  if (indices.length < 3) return false;
  geometry.setIndex(new THREE.BufferAttribute(
    position.count < 65536 ? new Uint16Array(indices) : indices, 1,
  ));
  return true;
}

// Smooth a patch of dense authored normals with a Gaussian kernel that
// ignores neighbours facing another way. `weight` selects the patch.
function relax(s: Surface, weight: (i: number) => number, reach: [number, number, number], spread = .04, every = 1) {
  const chosen: number[] = [], w: number[] = [];
  const seen = new Uint8Array(s.count);
  for (const i of s.faces) {
    if (seen[i]) continue;
    seen[i] = 1;
    const k = weight(i);
    if (k >= 0) { chosen.push(i); w.push(k); }
  }
  const cell = Math.max(...reach) * 2;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number, z: number) => (x + 512) * 1048576 + (y + 512) * 1024 + z + 512;
  const at = (i: number, c: number) => Math.floor(s.p[i * 3 + c] / cell);
  for (const i of chosen) {
    if (i % every) continue;
    const k = key(at(i, 0), at(i, 1), at(i, 2));
    const bin = grid.get(k);
    if (bin) bin.push(i); else grid.set(k, [i]);
  }
  const before = s.n.slice();
  const [rx, ry, rz] = reach;
  chosen.forEach((i, q) => {
    if (w[q] <= 0) return;
    const a = i * 3, cx = at(i, 0), cy = at(i, 1), cz = at(i, 2);
    let x = 0, y = 0, z = 0;
    for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (let o = -1; o <= 1; o++) {
      for (const j of grid.get(key(cx + u, cy + v, cz + o)) ?? []) {
        const b = j * 3;
        const dx = (s.p[a] - s.p[b]) / rx, dy = (s.p[a + 1] - s.p[b + 1]) / ry, dz = (s.p[a + 2] - s.p[b + 2]) / rz;
        const d = dx * dx + dy * dy + dz * dz;
        if (d > 9) continue;
        const angle = 1 - (before[a] * before[b] + before[a + 1] * before[b + 1] + before[a + 2] * before[b + 2]);
        const k = Math.exp(-.5 * d - angle / spread);
        x += before[b] * k; y += before[b + 1] * k; z += before[b + 2] * k;
      }
    }
    s.turn(i, x, y, z * s.side(i), w[q]);
  });
}

// Just below the fender joint and ahead of the arch, the fitted bumper
// corner carries a shallow dent in its normals.
function bumperCorner(geometry: THREE.BufferGeometry) {
  const s = surface(geometry);
  if (!s) return;
  relax(s, i => {
    const x = s.x(i), y = s.y(i);
    if (x < -1.8 || y < .49 || y > .5681 || s.out(i) < .76 || s.nout(i) < .8) return -1;
    return ease(-1.76, -1.71, x) * ease(.5, .53, y);
  }, [.02, .012, .02], .08, 4);
  intakeCorner(s);
  s.commit();
}

// Above the outer end of the lower intake the authored bumper turns
// about 15 degrees within 3 cm, and the tuck over the intake ends at
// that same crease. Spread both over a wider, even sweep. Angles are
// measured around a centre inside the corner, 0 ahead and pi/2 outward.
const sweepAt = [.1, .2, .3, .4, .5, .6, .7, .8, .9, 1, 1.1, 1.2, 1.3];
const sweepTo = [.3, .32, .4, .52, .66, .8, .92, 1.02, 1.1, 1.17, 1.22, 1.27, 1.33];

function intakeCorner(s: Surface) {
  const seen = new Uint8Array(s.count);
  for (const i of s.faces) {
    if (seen[i]) continue;
    seen[i] = 1;
    const ahead = -1.75 - s.x(i), out = s.out(i) - .45, y = s.y(i);
    if (ahead < .05 || out < 0 || y < .3 || y > .54) continue;
    const radius = Math.hypot(ahead, out), angle = Math.atan2(out, ahead);
    if (radius < .36 || angle < .2 || angle > 1.25) continue;
    const nx = s.nx(i), ny = s.ny(i), no = s.nout(i), flat = Math.hypot(nx, no);
    // Leave the rolled lip of the intake and the inner faces alone.
    const facing = (-nx * ahead + no * out) / (radius * (flat || 1));
    const weight = ease(.2, .4, angle) * ease(1.25, 1.05, angle) * ease(.3, .36, y) *
      ease(.54, .51, y) * ease(.8, .9, facing) * ease(-.75, -.6, ny);
    if (weight <= 0) continue;
    const lean = table(sweepAt, sweepTo, angle);
    // Below the crease the surface already turns more gently.
    const now = Math.atan2(no, -nx);
    const heading = now + (lean - now) * ease(.36, .43, y);
    const tuck = -.4 * ease(1.15, .5, angle);
    const pitch = tuck * ease(.465, .395, y) + .04 * ease(.46, .485, y);
    const lift = ny + (pitch - ny) * ease(.36, .39, y) * ease(.495, .475, y);
    const h = Math.sqrt(1 - lift * lift);
    s.turn(i, -Math.cos(heading) * h, lift, Math.sin(heading) * h, weight);
  }
}

// --------------------------------------------------------------- flanks

// The faired door field of flank_fit.py, carried through the bands
// beside the moulding and down to the lower edge of each door.
const heights = [.289, .305, .336, .378, .411, .451, .5, .55, .61, .663, .71, .75];
const slopes = [-.37, -.36, -.266, -.132, -.077, -.025, .021, .039, .04, .049, .077, .11];
function doorField(x: number, y: number): [number, number] {
  const aft = ease(.05, .874, x);
  const lower = ease(.47, .43, y), upper = ease(.49, .52, y);
  let slope = table(heights, slopes, y);
  slope *= 1 - .18 * lower * aft * ease(.29, .33, y);
  slope += .018 * upper * aft * ease(.597, .712, y);
  return [Math.min(.024, Math.max(-.009, (x + .359) / 54)), slope];
}

// Rear door shut line around the arch, as (height, x).
const arch = [
  [.29, .851], [.33, .857], [.37, .866], [.408, .878], [.436, .888], [.47, .904], [.491, .917],
  [.51, .93], [.546, .958], [.575, .989], [.6, 1.02], [.622, 1.052], [.647, 1.082], [.665, 1.097],
  [.69, 1.102], [.76, 1.1],
];
function fromArch(x: number, y: number) {
  let best = Infinity, dx = -1, dy = 0;
  for (let k = 1; k < arch.length; k++) {
    const [y0, x0] = arch[k - 1], [y1, x1] = arch[k];
    const ex = x1 - x0, ey = y1 - y0, l = ex * ex + ey * ey;
    const t = Math.min(1, Math.max(0, ((x - x0) * ex + (y - y0) * ey) / l));
    const d = Math.hypot(x - x0 - t * ex, y - y0 - t * ey);
    if (d < best) { best = d; const r = Math.sqrt(l); dx = -ey / r; dy = ex / r; }
  }
  return { d: best, dx, dy };
}

// Vertices of the broad skin, leaving out the narrow rolled edges.
function skinOf(s: Surface, panel: Island, width: number) {
  const skin = new Set<number>();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const f = panel.faces;
  for (let t = 0; t < f.length; t += 3) {
    a.fromArray(s.p, f[t] * 3); b.fromArray(s.p, f[t + 1] * 3); c.fromArray(s.p, f[t + 2] * 3);
    const longest = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
    b.sub(a); c.sub(a); b.cross(c);
    const area = b.length();
    // Altitude over the longest edge rejects slivers along the seams.
    if (area / longest < width || Math.abs(b.z) / area < .93) continue;
    for (let k = 0; k < 3; k++) skin.add(f[t + k]);
  }
  return skin;
}

function doors(s: Surface, panel: Island, rear: boolean) {
  const skin = skinOf(s, panel, .004);
  for (const i of skin) {
    const x = s.x(i), y = s.y(i);
    if (y < .28 || y > .74 || s.out(i) < .8 || s.nout(i) < .8) continue;
    let [fx, fy] = doorField(x, y);
    let weight = ease(.62, .56, y), edge = 0;
    if (rear && x > .7) {
      // The flare around the arch was left out of the fairing in a hard
      // vertical band. Replace it with one even swell that follows the
      // shut line, gentle below the moulding as on the real door.
      const { d, dx, dy } = fromArch(x, y);
      const strength = .025 + .1 * ease(.4, .6, y);
      const swell = strength * ease(.09, .03, d) * (.6 + .4 * ease(0, .025, d)) * ease(.72, .62, y);
      // Keep the narrow roll into the shut line.
      const lean = -(s.nx(i) * dx + s.ny(i) * dy);
      if (d < .007 && lean > .1) edge = Math.min(.4, lean);
      fx += dx * (swell - edge);
      fy += dy * (swell - edge) + .14 * ease(.6, .69, y) * ease(.9, 1.06, x);
      weight = Math.max(weight, ease(.7, .8, x) * ease(.73, .66, y));
    }
    s.turn(i, fx, fy, 1, weight);
    if (y > .32 && !edge && s.shade[i] < .98) s.light(i, s.shade[i] + (.98 - s.shade[i]) * weight);
  }
}

// The tail of the front wing behind the arch. Its normals were left
// uneven around the moulding and tilted at the shut line.
function wingTail(s: Surface, panel: Island) {
  const skin = skinOf(s, panel, .0025);
  for (const i of skin) {
    const x = s.x(i), y = s.y(i);
    if (x < -1.12 || y < .3 || y > .64 || s.nout(i) < .95) continue;
    const weight = ease(.3, .33, y) * ease(.64, .58, y) * ease(-1.12, -1.05, x);
    const [, fy] = doorField(-.9, y);
    // A soft flare toward the arch, easing flat into the door.
    const fx = -.005 + .07 * ease(-.91, -1.0, x) * ease(.36, .5, y);
    s.turn(i, fx, fy + .03 * ease(.5, .6, y) * ease(-.92, -1.0, x), 1, weight);
    if (y > .34 && s.shade[i] < .98) s.light(i, s.shade[i] + (.98 - s.shade[i]) * weight);
  }
}

// The nose of the wing above the bumper joint.
function wingNose(s: Surface, panel: Island) {
  const skin = skinOf(s, panel, .004);
  relax(s, i => {
    const x = s.x(i), y = s.y(i);
    if (!skin.has(i) || x > -1.5 || y < .578 || y > .76 || s.nout(i) < .85 || s.ny(i) < 0) return -1;
    return ease(-1.56, -1.64, x) * ease(.72, .66, y);
  }, [.03, .02, .04], .06);
}

// Cross-section of the moulding on a clean station: height, relief
// above the skin, and the normal there.
type Section = { y: number; h: number; nx: number; ny: number; nout: number; shade: number }[];

function section(s: Surface, strip: Island): Section {
  const middle = (strip.min.x + strip.max.x) / 2;
  let station = Infinity;
  for (const i of strip.vertices) if (Math.abs(s.x(i) - middle) < Math.abs(station - middle)) station = s.x(i);
  const ring = strip.vertices.filter(i => Math.abs(s.x(i) - station) < .004);
  const base = Math.min(...ring.map(s.out));
  return ring.map(i => ({ y: s.y(i), h: s.out(i) - base, nx: s.nx(i), ny: s.ny(i), nout: s.nout(i), shade: s.shade[i] }));
}

// Skin depth under the strip, from the vertices where it meets the door.
function footing(s: Surface, strip: Island) {
  const edge = strip.vertices.filter(i => s.y(i) < .4562 || s.y(i) > .4905);
  return (x: number) => {
    let low = Infinity;
    for (const i of edge) if (Math.abs(s.x(i) - x) < .016) low = Math.min(low, s.out(i));
    if (low < Infinity) return low;
    let best = edge[0];
    for (const i of edge) if (Math.abs(s.x(i) - x) < Math.abs(s.x(best) - x)) best = i;
    return best === undefined ? 0 : s.out(best);
  };
}

function moulding(s: Surface, strip: Island, profile: Section) {
  const base = footing(s, strip);
  const top = Math.max(...profile.map(q => q.h));
  const long = spanning(s, strip.faces, .012);
  const nose = strip.max.x < -.9, tail = strip.min.x > 0;
  for (const i of long) {
    const x = s.x(i), y = s.y(i), foot = base(x);
    // The strip flattens toward both outer ends.
    let crown = 0;
    for (const j of strip.vertices) if (Math.abs(s.x(j) - x) < .016) crown = Math.max(crown, s.out(j) - foot);
    const h = (s.out(i) - foot) * top / Math.max(crown, .003);
    let best = profile[0], score = Infinity;
    for (const q of profile) {
      const d = Math.hypot(q.y - y, (q.h - h) * (y > .46 && y < .486 ? .5 : 1.5));
      if (d < score) { score = d; best = q; }
    }
    let lean = doorField(x, .47)[0] * best.nout;
    // A slight roll where the strip ends on open panel.
    if (tail && x > .8) lean = (-.03 * ease(.8, .9, x) + .1 * ease(-.012, -.004, x - table(archY, archX, y))) * best.nout;
    if (nose) lean = (.03 - .12 * ease(.006, 0, x - cutAt(y))) * best.nout;
    s.turn(i, lean, best.ny, best.nout);
    s.light(i, best.shade);
  }
}

const archY = arch.map(q => q[0]), archX = arch.map(q => q[1]);

// The donor's moulding ends in a long diagonal on the front wing. On
// the A4 that end is only slightly raked. Draw the lower corner forward
// with a smooth warp shared by strip and wing, so no gap opens.
const cutAt = (y: number) => -.993 + (.4905 - y) * (.0255 / .035);

function rake(x: number, y: number) {
  if (x < -1.03 || x > -.91 || y < .4 || y > .495) return 0;
  const cut = cutAt(y);
  const along = x - cut;
  const reach = along < 0 ? ease(-.03, 0, along) : ease(-.912 - cut, 0, along);
  const drop = Math.min(1, Math.max(0, (.4905 - y) / .035));
  return -.014 * drop * reach * ease(.405, .45, y);
}

function shell(geometry: THREE.BufferGeometry) {
  const s = surface(geometry);
  if (!s) return false;
  const parts = islands(s, s.faces, i => s.out(i) > .55);
  const strips = parts.filter(q => q.min.y > .45 && q.max.y < .495 && q.min.z > .83);
  const main = strips.find(q => q.max.x - q.min.x > 1 && s.side(q.vertices[0]) > 0);
  if (main) {
    const profile = section(s, main);
    if (profile.length >= 8) for (const strip of strips) moulding(s, strip, profile);
  }
  for (const q of parts) {
    if (q.vertices.length < 400 || q.max.z < .84 || q.min.y > .3) continue;
    if (q.max.x < -.8) { wingTail(s, q); wingNose(s, q); }
    else if (q.max.x < .3) doors(s, q, false);
    else if (q.max.x < 1.2) doors(s, q, true);
  }
  if (main) for (let i = 0; i < s.count; i++) if (s.out(i) > .8) s.shift(i, rake(s.x(i), s.y(i)));
  s.commit();
  return !!main;
}

// The shadow line under the moulding began ahead of its lower corner.
function recess(geometry: THREE.BufferGeometry, warped: boolean) {
  const s = surface(geometry);
  if (!s) return;
  const end = -.9665 + (warped ? rake(-.9665, .4564) : 0) + .002;
  for (let i = 0; i < s.count; i++) {
    const x = s.x(i);
    if (x < -.95) s.shift(i, Math.max(0, (end + .98) * (-.95 - x) / .03));
  }
  s.commit();
}

function group(part: THREE.Object3D, model: THREE.Object3D) {
  for (let p = part.parent; p && p !== model; p = p.parent)
    if (/^(B5Shell|A4Front|A4Sills)$/.test(p.name)) return p.name;
  return "";
}

const identity = new THREE.Matrix4();

// Call before batching. Returns a hook that replaces the plain reduction
// for the affected meshes and reports whether it handled one.
export function carBody(model: THREE.Group) {
  model.updateWorldMatrix(true, true);
  const toCar = model.matrixWorld.clone().invert(), frame = new THREE.Matrix4();
  const handled = new Map<THREE.BufferGeometry, string>();
  const lines: THREE.BufferGeometry[] = [];
  let warped = false;
  model.traverse(part => {
    if (!(part instanceof THREE.Mesh) || Array.isArray(part.material)) return;
    const geometry = part.geometry as THREE.BufferGeometry, name = part.material.name as string;
    if (handled.has(geometry)) return;
    const where = group(part, model) + "/" + name;
    if (!/^(B5Shell\/(B5 body|Trim recess)|A4Front\/A4 bumper|A4Sills\/(Scan returns|A4 lower door rubber|Sill stone guard))$/.test(where)) return;
    frame.multiplyMatrices(toCar, part.matrixWorld);
    if (frame.elements.some((v, k) => Math.abs(v - identity.elements[k]) > 1e-5)) return;
    handled.set(geometry, name);
    try {
      if (name === "B5 body") warped = shell(geometry);
      else if (name === "Trim recess") lines.push(geometry);
      else if (name === "A4 bumper") bumperCorner(geometry);
    } catch (error) {
      console.warn("Car body shading skipped for " + name + ":", error);
    }
  });
  for (const geometry of lines) recess(geometry, warped);
  return (geometry: THREE.BufferGeometry, reduce: () => void) => {
    const name = handled.get(geometry);
    if (name === "A4 bumper" || name === "Scan returns") {
      try { return reduceShaded(geometry); } catch { return false; }
    }
    if (name !== "A4 lower door rubber" && name !== "Sill stone guard") return false;
    const original = geometry.index;
    reduce();
    if (original && geometry.index !== original) sillSections(geometry, original);
    return true;
  };
}
