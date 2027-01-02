import { fuse } from "./profile-switch";

// Replays contact-shadow footprints instead of rasterizing them again.
// The contact map slides by whole texels, so a fixed rock or trunk covers
// the same world texels with the same falloff on every rebuild. Only the
// radial fade toward the map edge changes.

interface Print {
  x: number; z: number; radius: number; graded: boolean;
  i0: number; j0: number; width: number; rows: number;
  // Per row: first column and length inside the bounding box.
  start: Int32Array; length: Int32Array; offset: Int32Array;
  kernel: Float32Array;
  used: number; next: Print | null;
  // Callers visit their objects in a stable order.
  after: Print | null;
}

const LIMIT = 600_000; // Cached texels, about 3 MB.

export function stampCache(mobile: boolean, data: Uint8Array, size: number, step: number, stride: number,
  height: (x: number, z: number) => number, on = !mobile && fuse("stamps")) {
  if (!on) return null;
  const map: ContactMap = { data, stride, span: size / step, origin: 0 };
  const table = new Map<number, Print>();
  let stored = 0, clock = 0;
  let left = 0, top = 0;

  function build(x: number, z: number, radius: number, graded: boolean, r: number): Print {
    const u = x * step - .5, v = z * step - .5, inv = 1 / (r * r);
    const gx = graded ? 0 : (height(x + 1.5, z) - height(x - 1.5, z)) / 3;
    const gz = graded ? 0 : (height(x, z + 1.5) - height(x, z - 1.5)) / 3;
    const i0 = Math.ceil(u - r), i1 = Math.floor(u + r), j0 = Math.ceil(v - r), j1 = Math.floor(v + r);
    const width = Math.max(0, i1 - i0 + 1), rows = Math.max(0, j1 - j0 + 1);
    const start = new Int32Array(rows), length = new Int32Array(rows), offset = new Int32Array(rows);
    const kernel = new Float32Array(width * rows);
    let n = 0;
    for (let j = 0; j < rows; j++) {
      const dz = j0 + j - v;
      offset[j] = n;
      let first = -1, last = -1;
      for (let i = 0; i < width; i++) {
        const dx = i0 + i - u, dy = dx * gx + dz * gz;
        const d2 = (dx * dx + dz * dz + dy * dy) * inv;
        const k = d2 < 1 ? (1 - d2) ** 2 / (1 + 6 * d2) : 0;
        // Below this even a full-strength stamp writes zero.
        if (k * 256 >= 1) {
          if (first < 0) first = i;
          else for (let g = last + 1; g < i; g++) kernel[n++] = 0;
          last = i;
          kernel[n++] = k;
        }
      }
      start[j] = Math.max(first, 0);
      length[j] = n - offset[j];
    }
    stored += n + 16;
    return { x, z, radius, graded, i0, j0, width, rows, start, length, offset, kernel: kernel.slice(0, n),
      used: clock, next: null, after: null };
  }

  function sweep() {
    for (const [key, head] of table) {
      let kept: Print | null = null;
      for (let p: Print | null = head; p;) {
        const next: Print | null = p.next;
        if (clock - p.used < 120) { p.next = kept; kept = p; } else stored -= p.kernel.length + 16;
        p = next;
      }
      if (kept) table.set(key, kept); else table.delete(key);
    }
    if (stored > LIMIT * .75) { table.clear(); stored = 0; }
  }

  let prev: Print | null = null, head0: Print | null = null;
  function find(x: number, z: number, radius: number, graded: boolean, r: number) {
    const guess = prev ? prev.after : head0;
    if (guess && guess.x === x && guess.z === z && guess.radius === radius && guess.graded === graded) return prev = guess;
    const p = lookup(x, z, radius, graded, r);
    if (prev) prev.after = p; else head0 = p;
    return prev = p;
  }
  function lookup(x: number, z: number, radius: number, graded: boolean, r: number) {
    const key = Math.imul(Math.floor(x * 64), 73856093) ^ Math.imul(Math.floor(z * 64), 19349663);
    const head = table.get(key) ?? null;
    for (let p = head; p; p = p.next)
      if (p.x === x && p.z === z && p.radius === radius && p.graded === graded) return p;
    if (stored > LIMIT) { sweep(); prev = head0 = null; for (const q of table.values()) for (let e: Print | null = q; e; e = e.next) e.after = null; }
    const p = build(x, z, radius, graded, r);
    p.next = table.get(key) ?? null;
    table.set(key, p);
    return p;
  }

  return {
    // Call when the map moves. `x` and `z` are its origin in metres.
    move(x: number, z: number, texture?: object) {
      left = Math.round(x * step); top = Math.round(z * step);
      map.origin = (left + size * top) * stride;
      if (texture && !maps.has(texture)) maps.set(texture, map);
      clock++; prev = null;
    },
    // `value` is the peak, exactly as stamp() computes it.
    stamp(x: number, z: number, radius: number, graded: boolean, r: number, value: number) {
      const p = find(x, z, radius, graded, r);
      p.used = clock;
      const { kernel, start, length, offset, rows } = p;
      const bi = p.i0 - left, bj = p.j0 - top, last = size - 2;
      const inside = bi >= 1 && bj >= 1 && bi + p.width - 1 <= last && bj + rows - 1 <= last;
      for (let j = 0; j < rows; j++) {
        let n = length[j];
        if (!n) continue;
        const row = bj + j;
        let col = bi + start[j], k = offset[j];
        if (!inside) {
          if (row < 1 || row > last) continue;
          if (col < 1) { k += 1 - col; n -= 1 - col; col = 1; }
          if (col + n - 1 > last) n = last - col + 1;
        }
        let at = (col + row * size) * stride;
        const end = k + n;
        for (; k < end; k++, at += stride) { const b = (value * kernel[k]) | 0; if (b > data[at]) data[at] = b; }
      }
    },
  };
}

// Direct access to a contact map for callers that replay many small
// footprints from their own packed storage.
export interface ContactMap { data: Uint8Array; stride: number; span: number; origin: number }
const maps = new WeakMap<object, ContactMap>();
export const contactMap = (texture: object) => maps.get(texture);
