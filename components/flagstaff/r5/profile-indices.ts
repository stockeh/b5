import { fuse } from "./profile-switch";

// Refills a terrain ring's index buffer by copying whole rows. The six
// indices of a quad depend only on its wrapped slot in the ring, so one
// table per ring size serves every ring of that size. Each table row
// repeats its start, which keeps any run of quads contiguous.

interface Patch { i0: number; i1: number; j0: number; j1: number; end: number }

const tables = new Map<number, Uint16Array>();

function table(pitch: number, span: number, column: (n: number) => number, row: (n: number) => number) {
  const key = pitch * 65536 + span;
  let t = tables.get(key);
  if (t) return t;
  t = new Uint16Array(6 * span * pitch);
  let o = 0;
  for (let z = 0; z < pitch; z++) {
    const top = row(z), bottom = row((z + 1) % pitch);
    for (let x = 0; x < pitch; x++, o += 6) {
      const l = column(x), r = column((x + 1) % pitch);
      t[o] = top + l; t[o + 1] = bottom + l; t[o + 2] = top + r;
      t[o + 3] = top + r; t[o + 4] = bottom + l; t[o + 5] = bottom + r;
    }
    t.copyWithin(o, o - 6 * pitch, o - 6 * pitch + 6 * (span - pitch));
    o += 6 * (span - pitch);
  }
  tables.set(key, t);
  return t;
}

export function indexRows(mobile: boolean, indices: Uint16Array, patches: Patch[], pitch: number,
  column: (n: number) => number, row: (n: number) => number, on = !mobile && fuse("indices")) {
  if (!on) return null;
  const span = pitch + Math.min(pitch, Math.max(...patches.map(p => p.i1 - p.i0)));
  const t = table(pitch, span, column, row);
  // `x0` and `z0` are the wrapped slot of the ring's first sample.
  return (x0: number, z0: number) => {
    let n = 0;
    for (let k = 0; k < patches.length; k++) {
      const p = patches[k], len = 6 * (p.i1 - p.i0), x = 6 * ((x0 + p.i0) % pitch);
      let z = (z0 + p.j0) % pitch;
      for (let j = p.j0; j < p.j1; j++, n += len) {
        const s = 6 * span * z + x;
        indices.set(t.subarray(s, s + len), n);
        if (++z === pitch) z = 0;
      }
      p.end = n;
    }
  };
}
