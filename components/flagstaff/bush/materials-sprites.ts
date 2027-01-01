import { Canvas, nFine, nMid, type Leaf, type Surf } from "./materials-canvas";
import { mix, mix3, sat, scale3, smooth, type C3, type Rand } from "./materials-core";

// Painters for every card-borne part. Each fills a canvas whose base
// sits at the bottom centre.

export type Painter = (c: Canvas, r: Rand, v: number) => void;
const UP = Math.PI / 2;
const S = (c: C3, rough = .7, trans = 0): Surf => ({ c, rough, trans });
const jit = (r: Rand, a = 1) => (r() - .5) * 2 * a;

// ---- Outlines ---------------------------------------------------------

export const ovate = (p = .8, q = .7) => (t: number) => Math.pow(Math.sin(Math.PI * Math.pow(t, p)), q);
const obovate = (t: number) => t < .68 ? Math.pow(t / .68, .8) * .95 + .05 : Math.sqrt(Math.max(0, 1 - ((t - .68) / .32) ** 2));
export const lance = (t: number) => Math.pow(Math.sin(Math.PI * Math.pow(t, .75)), .9);
const lobed = (base: (t: number) => number, n: number, depth: number) => (t: number) =>
  base(t) * (1 - depth * Math.pow(Math.abs(Math.sin(t * Math.PI * n + .4)), 3) * smooth(.1, .3, t));
// Radius of a palmate blade by angle from the midrib.
const palm = (lobes: number, sp: number, depth: number, sharp: number, fall: number) => (a: number) => {
  const last = (lobes - 1) / 2, k = Math.min(last, Math.round(a / sp)), off = Math.abs(a - k * sp) / (sp * .5);
  // Rounded overall outline, notched between lobes, cordate at the base.
  const body = (1 - fall * a / sp * .6) * (1 - .72 * smooth(1.7, 3.1, a));
  const cut = Math.pow(Math.min(1, off), sharp) * (a > last * sp ? .5 : 1);
  return body * (1 - depth * cut);
};

export type Kind = Partial<Leaf> & { shape: (t: number) => number; c: C3; aspect: number; stalk?: number };

export const dry = (shape: Kind["shape"], aspect: number, c: C3, c2: C3, more: Partial<Kind> = {}): Kind => ({
  shape, aspect, c, c2, vein: scale3(mix3(c, [.3, .22, .14], .4), 1.05), rough: .78, trans: .55,
  curl: .65, wear: .35, mottle: .5, crinkle: .35, veins: 6, stalk: .14, rough2: .45, ...more,
});

export const kinds: Record<string, Kind> = {
  mahogany: dry(obovate, .55, [.2, .1, .045], [.13, .075, .045], { teeth: 6, tooth: .13, veins: 5, slope: 1.3, curl: .8 }),
  ovate: dry(ovate(.8, .75), .5, [.17, .1, .055], [.11, .075, .05], { teeth: 16, tooth: .07, veins: 8 }),
  lance: dry(lance, .2, [.22, .16, .09], [.15, .11, .07], { veins: 10, curl: .8, stalk: .06 }),
  cherry: dry(ovate(1.1, .7), .55, [.19, .12, .06], [.12, .08, .05], { teeth: 18, tooth: .06, veins: 9 }),
  currant: dry(obovate, 1, [.23, .115, .05], [.15, .085, .05], { polar: palm(5, .95, .3, 2.5, .2), palmate: 5, teeth: 24, tooth: .06, stalk: .2 }),
  maple: dry(obovate, 1, [.22, .15, .07], [.15, .1, .06], { polar: palm(3, 1.05, .5, 1.2, .3), palmate: 3, teeth: 26, tooth: .07, stalk: .22 }),
  aspen: dry(ovate(.8, .6), .8, [.22, .16, .075], [.13, .1, .065], { teeth: 14, tooth: .06, veins: 5, slope: 1.1, stalk: .25 }),
  small: dry(ovate(1, .7), .5, [.16, .12, .07], [.12, .1, .07], { veins: 3, stalk: .1 }),
  // Living winter foliage.
  ceanothus: { shape: ovate(1, .7), aspect: .45, c: [.1, .12, .065], c2: [.13, .13, .08], vein: [.16, .17, .11], rough: .6, trans: .3, curl: .35, veins: 3, slope: 2.2, mottle: .3, crinkle: .1, stalk: .08 },
};

function oneLeaf(c: Canvas, r: Rand, k: Kind, x: number, y: number, ang: number, len: number, z: number, more: Partial<Leaf> = {}, gain = 1) {
  const stalk = ((more as Partial<Kind>).stalk ?? k.stalk ?? .1) * len;
  const bx = x + Math.cos(ang) * stalk, by = y + Math.sin(ang) * stalk;
  if (stalk > 1) c.tube(x, y, bx + Math.cos(ang) * 2, by + Math.sin(ang) * 2, Math.max(.7, len * .018), Math.max(.6, len * .014), z - 1, z - 1, S(scale3(k.c, .8 * gain), .8));
  const L = len - stalk, g = gain * (.88 + .24 * r());
  c.leaf({
    rough: .7, trans: .3, ...k, x: bx, y: by, ang, len: L, wid: L * k.aspect * .5 * (.9 + .2 * r()), z,
    curl: (k.curl ?? .3) * (.6 + .7 * r()), twist: jit(r, .6), bend: jit(r, .35), seed: r() * 10,
    ...more, c: scale3(more.c ?? k.c, g), c2: scale3(more.c2 ?? more.c ?? k.c2 ?? k.c, g),
  });
}

// A single leaf filling its card.
export const single = (name: string, more: Partial<Leaf> = {}): Painter => (c, r, v) => {
  const k = kinds[name];
  const curl = (k.curl ?? .3) * [.7, 1.15, 1.5, .9][v % 4], twist = [.25, -.45, .55, -.3][v % 4];
  const squeeze = 1 - .3 * Math.min(1, Math.abs(curl));
  const len = c.h - 5, stalk = (k.stalk ?? .1) * len, L = len - stalk;
  // Fill the card: its proportions already describe the leaf.
  const wid = k.polar ? (c.w / 2 - 3) / (1 + Math.abs(twist) * .3) : (c.w / 2 - 3) / (squeeze * (1 + Math.abs(twist) * .35)) * (k.rough2 ? 1.08 : 1) * (v % 4 === 2 ? .9 : 1);
  oneLeaf(c, r, k, c.w / 2, 1, UP + jit(r, .03), len, 0, { curl, wid: Math.min(wid, k.polar ? 1e9 : L), wear: (k.wear ?? 0) * [.8, 1.2, 1, 1.5][v % 4], twist, bend: (v % 2 ? -1 : 1) * (.1 + .15 * r()) * (k.rough2 ? 1 : .3), rough2: (k.rough2 ?? 0) * [.7, 1.1, 1.2, .9][v % 4], ...more });
};

// Skunkbush: three wedge-shaped leaflets.
export const trifoliate: Painter = (c, r, v) => {
  const k = dry(lobed(obovate, 3, .22), .8, [.2, .1, .05], [.14, .08, .05], { stalk: 0, veins: 4, curl: .5, rough2: .4 });
  const x = c.w / 2, y = c.h * .28, L = c.h * .68;
  c.tube(x, 0, x, y + 2, 1.5, 1.2, -2, -2, S([.13, .08, .05], .8));
  oneLeaf(c, r, k, x, y, UP + jit(r, .12), L, 6, { wid: c.w * .22 });
  for (const s of [-1, 1]) if (!(v === 2 && s > 0)) oneLeaf(c, r, k, x, y, UP + s * (.8 + .25 * r()), L * .68, s * 3, { wid: c.w * .17 });
};

// Compound leaf of rose: a few surviving leaflets on a bare rachis.
export const pinnate: Painter = (c, r, v) => {
  const k = dry(ovate(1, .7), .62, [.17, .09, .05], [.12, .07, .05], { stalk: 0, teeth: 8, tooth: .1, rough2: .4 });
  let x = c.w / 2, y = 0, a = UP + jit(r, .1);
  for (let i = 0; i < 4; i++) {
    const st = c.h * (i ? .17 : .2), nx = x + Math.cos(a) * st, ny = y + Math.sin(a) * st;
    c.tube(x, y, nx, ny, 1.3, 1.1, -4, -4, S([.13, .07, .05], .75)); x = nx; y = ny; a += jit(r, .15);
    if (i === 3) oneLeaf(c, r, k, x, y, a, c.h * .27, 3);
    else for (const s of [-1, 1]) if (r() > .25 + .1 * v) oneLeaf(c, r, k, x, y, a + s * (.8 + .4 * r()), c.h * .27, jit(r, 5));
  }
};

// ---- Yucca ------------------------------------------------------------

// Yucca glauca: a stiff, narrow, channelled blade with pale margins.
// The card is only ~1.7 cm wide, so the blade fills most of it.
export const yuccaBlade = (dead: boolean): Painter => (c, r, v) => {
  const base: C3 = dead ? [.23, .195, .145] : [.1, .128, .08];
  const dryFrom = dead ? 0 : [.94, .86, .9][v % 3], half = c.w * .27, ph = r() * 6;
  for (let j = 0; j < c.h - 1; j++) {
    const t = j / (c.h - 2), x0 = c.w / 2 + (dead ? Math.sin(t * 5 + ph) * c.w * .05 : 0);
    // Narrow and nearly parallel, widest near the middle.
    const w = Math.max(.5, half * (.72 + .28 * Math.sin(Math.PI * Math.min(1, t * 1.1))) * Math.min(1, Math.pow(Math.max(0, 1 - t) * 3.2, .8)) * (dead ? .85 + .12 * Math.sin(t * 11 + ph) : 1));
    for (let i = 1; i < c.w - 1; i++) {
      const dx = i + .5 - x0, u = dx / w, cov = sat(w - Math.abs(dx) + .5);
      if (cov <= 0) continue;
      const fib = nFine(i * 5 + v * 40 + 300, (j >> 4) + 300), str = nMid(i * 4 + 400, (j >> 2) + v * 30 + 300);
      const d = dead ? 1 : smooth(dryFrom - .06, dryFrom + .03, t + str * .04);
      let col = dead ? mix3(base, [.17, .148, .118], sat(t * .8 + str * .5)) : mix3(mix3([.13, .14, .09], base, smooth(0, .2, t)), [.22, .18, .12], d);
      const margin = smooth(.7, .95, Math.abs(u));
      col = mix3(col, [.3, .285, .24], margin * .5);
      const g = 1 + fib * .1 + str * .14;
      c.put(j * c.w + i, cov, 0, col[0] * g, col[1] * g, col[2] * g, -u * .5 + fib * .08, 0, mix(.52, .8, d), (dead ? .2 : .12) + margin * .3);
    }
  }
  // Pale fibres peeling from the margins. Texels are about twice as
  // tall as wide on the card, so curls are drawn squat.
  const th = S([.36, .34, .3], .85, .4);
  for (let i = 0; i < 6; i++) {
    const s = i & 1 ? 1 : -1, y0 = c.h * (.08 + .55 * r()), len = c.h * (.05 + .08 * r()), out = c.w * (.1 + .1 * r()), turns = 1 + r() * 1.5;
    let x = c.w / 2 + s * half * .8, y = y0;
    for (let q = 1; q <= 10; q++) {
      const f = q / 10, nx = c.w / 2 + s * Math.min(c.w / 2 - 2, half * .8 + out * Math.sin(f * 2.6) * (.7 + .3 * Math.sin(f * turns * 6.28))), ny = y0 + len * f;
      c.tube(x, y, nx, ny, .6, .5, 2, 2, th, 1, .7); x = nx; y = ny;
    }
  }
};

// ---- Buds -------------------------------------------------------------

// One bud on a short collar of twig, filling a card of aspect ~0.45.
export const buds = (col: C3, edge: C3, o: { scales?: number; rough?: number; point?: number; fuzz?: number; wood?: C3; fill?: number } = {}): Painter => (c, r, v) => {
  const wood = o.wood ?? scale3(col, .85), rough = o.rough ?? .5, n = o.scales ?? 4, point = o.point ?? .6, fuzz = o.fuzz ?? 0;
  const W = (c.w / 2 - 1.5) * (o.fill ?? .95) * (v ? .88 : 1), y0 = c.h * .12, L = c.h - y0 - 3, lean = (v ? 1 : -1) * c.w * .06;
  const prof = (t: number) => t < .35 ? .62 + .38 * Math.sin(t / .35 * 1.5708) : Math.pow(Math.max(0, Math.cos((t - .35) / .65 * 1.5708)), .5 + point);
  for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) {
    const t = (j + .5 - y0) / L, x0 = c.w / 2 + lean * Math.max(0, t) ** 2;
    if (t < 0) {
      const w = W * .6, u = (i + .5 - x0) / w;
      c.put(j * c.w + i, sat(w - Math.abs(i + .5 - x0) + .5), 0, wood[0], wood[1], wood[2], Math.max(-1, Math.min(1, u)) * .9, 0, .65, 0);
      continue;
    }
    if (t >= 1) continue;
    const w = Math.max(.3, W * prof(t)), u = (i + .5 - x0) / w;
    const cov = sat(w - Math.abs(i + .5 - x0) + .5 + (fuzz ? nFine(i * 3 + 300, j * 3 + 300) * fuzz * 3 : 0));
    if (cov <= 0) continue;
    // Overlapping scales: chevron-shaped margins climbing the bud.
    let rim = 0, lift = 0, shade = 1;
    if (n > 1) {
      const k = Math.floor(t * n * .8 + Math.abs(u) * .9), sideU = u + (k & 1 ? .45 : -.45);
      const q = t * n * .8 + (sideU * sideU) * .8, f = q - Math.floor(q);
      rim = smooth(.72, .95, f); lift = f - .5; shade = .78 + .3 * f;
    } else shade = .85 + .25 * t;
    const g = shade * (1 + nFine(i * 2 + 300 + v * 50, j * 2 + 300) * (.1 + fuzz * .5));
    const cc = mix3(col, edge, rim * .75);
    c.put(j * c.w + i, cov, 1, cc[0] * g, cc[1] * g, cc[2] * g, Math.max(-.95, Math.min(.95, u)) * .9, (t - .35) * .7 + lift * .4, mix(rough, Math.min(1, rough + .25), rim), .04 + rim * .06);
  }
};

// Several buds crowded at a node or tip.
export const budCluster = (col: C3, edge: C3, n: number, slim: number, rough: number, spread: number): Painter => (c, r, v) => {
  const x = c.w / 2, y0 = c.h * .25, wood = S(mix3(col, [.12, .09, .075], .6), .65);
  c.tube(x, 0, x, y0 + 2, c.w * .09, c.w * .08, -6, -6, wood);
  for (let i = 0; i < n; i++) {
    const s = n === 1 ? 0 : i / (n - 1) * 2 - 1, a = UP - s * spread + jit(r, .1), L = c.h * (.36 - .08 * Math.abs(s)) * (.9 + .15 * r()), W = L * slim;
    const bx = x + s * c.w * .06 + Math.cos(a) * L, by = y0 - Math.abs(s) * 3 + Math.sin(a) * L, z = -Math.abs(s) * 4 + v;
    c.ball(bx, by, W, L, a, z, S(edge, rough + .15, .06), 1, 0, 1, .55);
    c.ball(bx - Math.cos(a) * L * .12, by - Math.sin(a) * L * .12, W * .95, L * .85, a, z + .5, S(col, rough, .04), .9 + .2 * r(), 0, 1, .55);
    c.ball(bx - Math.cos(a) * L * .5, by - Math.sin(a) * L * .5, W * .9, L * .45, a, z + W * .6, S(scale3(col, .8), rough, .04), 1, 0, 1, .4);
  }
};

// ---- Catkins ----------------------------------------------------------

// Pussy willow: silky hairs bursting from a dark cap scale.
export const pussyWillow: Painter = (c, r, v) => {
  const x = c.w / 2, y0 = c.h * .1, L = c.h * .8, W = Math.min(c.w * .36, c.h * .19) * (.92 + .08 * (v % 3)), bendA = jit(r, .15);
  const ctr = (t: number) => [x + bendA * L * t * t * .6, y0 + L * t];
  const rad = (t: number) => W * Math.pow(Math.sin(Math.PI * (.08 + .9 * t)), .6);
  c.tube(x, 0, x, y0 + 4, W * .35, W * .4, -5, -5, S([.18, .1, .05], .45));
  for (let i = 0; i < 14; i++) { const t = (i + .5) / 14, [px, py] = ctr(t); c.ball(px, py, rad(t) * .85, L / 10, UP, 0, S([.3, .29, .28], .95, .3)); }
  const hair = S(v === 2 ? [.46, .44, .37] : [.48, .47, .45], .95, .5);
  for (let i = 0; i < 320; i++) {
    const t = r(), [px, py] = ctr(t), R = rad(t), ph = r() * 6.283, q = Math.sqrt(r()) * .9;
    const ox = Math.cos(ph) * R * q * .8, oz = Math.sin(ph) * R * q, hl = R * (.2 + .25 * r());
    const a = UP - Math.cos(ph) * q * .8 + jit(r, .5);
    c.tube(px + ox, py, px + ox + Math.cos(a) * hl, py + Math.sin(a) * hl, .7, .4, oz, oz + 2, hair, .8 + .3 * r(), .7);
  }
  if (v === 2) for (let i = 0; i < 14; i++) { const t = .2 + .7 * r(), [px, py] = ctr(t); c.ball(px + jit(r, rad(t)), py, 1.3, 1.3, 0, W + 4, S([.5, .36, .06], .7, .3)); }
  c.ball(x - W * .25, y0 + L * .06, W * .6, L * .13, UP + .25, W, S([.1, .055, .035], .4), 1, 0, 1, .6);
};

// Scaly catkin of birch, alder, hazel, aspen or skunkbush.
export const scalyCatkin = (col: C3, edge: C3, n: number, slim: number, rough = .7): Painter => (c, r, v) => {
  const count = n > 1 ? n + (v % 2) : n, x = c.w / 2, y0 = c.h * (n > 1 ? .18 : .1);
  c.tube(x, 0, x, y0 + 2, c.w * .12, c.w * .1, -5, -5, S(scale3(col, .8), .6));
  for (let k = 0; k < count; k++) {
    const s = count === 1 ? 0 : k / (count - 1) * 2 - 1;
    let a = UP - s * .5 + (count > 1 ? jit(r, .1) : (v ? .08 : -.05)), px = x + s * 2, py = y0 + c.w * .12;
    const L = (c.h - y0 - c.w * .4) * (.95 - .2 * Math.abs(s)), W = count > 1 ? Math.min(L * slim, c.w / (count * 2.4 + .6)) : c.w * .36, z = jit(r, 6) + (1 - Math.abs(s)) * 4;
    const rows = Math.max(6, Math.round(L / (W * .55))), turn = count > 1 ? s * .03 + jit(r, .02) : (v ? -.012 : .008);
    for (let i = 0; i < rows; i++) {
      const t = i / rows, w = W * (.55 + .45 * Math.sin(Math.PI * Math.min(1, .15 + t * .95)));
      c.ball(px, py, w * .85, w, a, z - 2, S(scale3(col, .6), rough, .05));
      for (let q = -1; q <= 1; q++) {
        const off = (q + (i & 1 ? .5 : 0) - .25) * w * .62; if (Math.abs(off) > w) continue;
        const bx = px - Math.sin(a) * off, by = py + Math.cos(a) * off, zz = z + Math.sqrt(Math.max(0, w * w - off * off));
        c.ball(bx, by, w * .45, w * .5, a, zz, S(edge, rough, .12), .9 + .2 * r(), .1, 1, .3);
        c.ball(bx - Math.cos(a) * w * .08, by - Math.sin(a) * w * .08, w * .42, w * .44, a, zz + .3, S(col, rough, .08), .85 + .3 * r(), .1, 1, .3);
      }
      px += Math.cos(a) * L / rows; py += Math.sin(a) * L / rows; a += turn;
    }
  }
};

// ---- Plumes -----------------------------------------------------------

// Mahogany achene: a twisted style fringed with silky hairs.
export const plume: Painter = (c, r, v) => {
  const n = v === 2 ? 2 : 1, hair = S([.42, .39, .345], .8, .7), style = S([.28, .24, .2], .7, .3);
  for (let k = 0; k < n; k++) {
    let x = c.w / 2 + (n > 1 ? (k ? 3 : -3) : 0), y = 0;
    const top = c.h * .1, lean = n > 1 ? (k ? 1 : -1) : 0;
    c.tube(x, y, x + lean * 3, top, 2.4, 1.8, k, k, S([.16, .12, .09], .8));
    x += lean * 3; y = top;
    const steps = 40, st = (c.h - top - 10) / steps, ph = r() * 6.28, amp = c.w * (n > 1 ? .07 : .13 + .05 * v), fr = 4 + 3 * r();
    for (let i = 0; i < steps; i++) {
      const t = (i + 1) / steps, nx = c.w / 2 + lean * c.w * .17 * Math.sqrt(t) + Math.sin(t * fr + ph) * amp * Math.sin(Math.PI * Math.min(1, t * 1.1)), ny = y + st;
      const a = Math.atan2(ny - y, nx - x);
      c.tube(x, y, nx, ny, 1 - .5 * t, 1 - .5 * t, k * 3, k * 3, style);
      const hl = c.h * .075 * Math.pow(Math.sin(Math.PI * Math.min(1, t + .05)), .6);
      for (let q = 0; q < 6; q++) {
        const s = q & 1 ? 1 : -1, ha = a + s * (.6 + .6 * r()), l = hl * (.6 + .6 * r()), f = r(), hx = mix(x, nx, f), hy = mix(y, ny, f);
        c.tube(hx, hy, hx + Math.cos(ha) * l, hy + Math.sin(ha) * l, .55, .35, k * 3 + jit(r, 2), k * 3, hair, .8 + .3 * r(), .75);
      }
      x = nx; y = ny;
    }
  }
};

// ---- Fruit and seed heads ---------------------------------------------

const stalkTo = (c: Canvas, x0: number, y0: number, x1: number, y1: number, w: number, col: C3, z = -4) => c.tube(x0, y0, x1, y1, w, w * .8, z, z, S(col, .75));

interface Fruit { col: C3; rough: number; n: number; size: number; wood?: C3; sepal?: boolean; trans?: number; bloom?: C3; shrivel?: number; spread?: number; long?: number }

// Overwintered fruit: dull, darkened and somewhat shrivelled. One fruit
// fills a small card; several share a larger one.
export const berries = (o: Fruit): Painter => (c, r, v) => {
  const x = c.w / 2, wood = o.wood ?? [.13, .095, .075], n = o.n === 1 ? 1 : Math.max(1, o.n - (v % 2)), R0 = c.w * o.size;
  const hub = n === 1 ? c.h * .2 : c.h * .3, shr = o.shrivel ?? .5, lg = o.long ?? 1;
  stalkTo(c, x, 0, x, hub + 2, Math.max(1.1, c.w * .035), wood, -20);
  const owner = new Int16Array(c.w * c.h).fill(-1), list: number[][] = [];
  for (let i = 0; i < n; i++) {
    const R = R0 * (.85 + .25 * r()) * (n === 1 && o.n > 1 ? 1.25 : 1), ry = R * lg * (.92 + .16 * r());
    let a = UP + jit(r, .3), bx = x, by = Math.min(c.h - ry * (o.sepal ? 1.6 : 1.1) - 2, hub + ry * .9);
    if (n > 1) {
      a = UP + ((i + .5) / n - .5) * (o.spread ?? 2.2) + jit(r, .25);
      const d = Math.max(R * 1.3, (c.h - hub) * (i % 2 ? .5 : .72) * (.85 + .3 * r())), lim = R * 1.15 + 2;
      bx = Math.min(c.w - lim, Math.max(lim, x + Math.cos(a) * d)); by = Math.min(c.h - ry * 1.3 - 2, Math.max(lim, hub + Math.sin(a) * d + R * .4));
    }
    const z = n > 1 ? jit(r, R) : 0, k = .75 + .4 * r(), age = r();
    list.push([bx, by, R, ry, k, age, r() * 200]);
    stalkTo(c, x, hub, bx, by, Math.max(.8, c.w * .022), wood, z - R - 2);
    // Lumpy body from a few overlapping lobes.
    const before = c.z.slice();
    const col = mix3(o.col, scale3(mix3(o.col, [.08, .05, .04], .5), .7), age * shr);
    const sf = S(col, o.rough, o.trans ?? .08);
    c.ball(bx, by, R * .94, ry * .94, a, z, sf, k, .1 + shr * .25);
    for (let q = 0; q < 4; q++) { const b = r() * 6.28; c.ball(bx + Math.cos(b) * R * .22, by + Math.sin(b) * R * .22, R * .74, ry * .74, a + b, z - R * .1 + r() * R * .25 * shr, sf, k, .1); }
    for (let p = 0; p < before.length; p++) if (c.z[p] !== before[p]) owner[p] = i;
    if (o.sepal) for (let q = 0; q < 5; q++) {
      const tx = bx + Math.cos(a) * ry * .9, ty = by + Math.sin(a) * ry * .9, sa = a + (q - 2) * .6 + jit(r, .2), l = R * (.4 + .35 * r());
      c.tube(tx, ty, Math.min(c.w - 2, Math.max(2, tx + Math.cos(sa) * l)), Math.min(c.h - 2, ty + Math.sin(sa) * l), Math.max(.7, R * .14), .5, z + R, z + R, S([.07, .05, .04], .85));
    }
  }
  for (let p = 0; p < owner.length; p++) {
    if (owner[p] < 0) continue;
    const L6 = list[owner[p]], bx = L6[0], by = L6[1], R = L6[2], ry = L6[3], age = L6[5], sd = L6[6], i = p % c.w, j = (p / c.w) | 0;
    const u = (i - bx) / R, w = (j - by) / ry, wr = Math.sin(Math.atan2(w, u) * 7 + nMid(i * 2 + sd + 300, j * 2 + 300) * 5) * shr * (.5 + age);
    const m = nMid(i * 3 + sd + 500, j * 3 + 400);
    // Keep the overall roundness under the wrinkles.
    let nx = mix(c.n[p * 2], u * .9, .5) + wr * .25 - m * .2, ny = mix(c.n[p * 2 + 1], w * .9, .5) + m * .25;
    const l = Math.hypot(nx, ny); if (l > .95) { nx *= .95 / l; ny *= .95 / l; }
    c.n[p * 2] = nx; c.n[p * 2 + 1] = ny;
    const g = 1 + wr * .15 + m * .2;
    for (let q = 0; q < 3; q++) { let val = c.c[p * 3 + q] * g; if (o.bloom) val = mix(val, o.bloom[q], sat(.4 + m * .8) * .6); c.c[p * 3 + q] = val; }
  }
};

// Upright cone of fuzzy drupelets (smooth sumac).
export const sumacCone: Painter = (c, r, v) => {
  const x = c.w / 2, y0 = c.h * .08, L = c.h * .84, W = c.w * .36, u = c.h / 160;
  stalkTo(c, x, 0, x, y0 + L * .8, 2.5, [.13, .085, .075]);
  for (let i = 0; i < 44; i++) {
    const t = i / 44, R = W * Math.pow(1 - t, .75) * (.55 + .45 * smooth(0, .2, t)) * (.85 + .25 * r()), s = i & 1 ? 1 : -1;
    if (v === 1 && r() < .15) continue;
    const ex = x + s * R * (.6 + .4 * r()), ey = y0 + L * t + R * .45;
    stalkTo(c, x, y0 + L * t, ex, ey, 1.2, [.12, .06, .05]);
    for (let q = 0; q < 16; q++) {
      const f = .2 + .8 * r(), px = mix(x, ex, f) + jit(r, 5 * u), py = mix(y0 + L * t, ey, f) + jit(r, 6 * u);
      c.ball(px, py, 3.4 * u, 3.2 * u, r() * 3, Math.sqrt(Math.max(0, 1 - ((px - x) / (R + 6)) ** 2)) * R * .6 + jit(r, 5), S([.13, .03, .024], .85, .08), .7 + .6 * r(), .3);
    }
  }
};

// Branching cluster of dry capsules (ninebark, cliffbush, ceanothus).
export const capsules = (col: C3, n: number, size: number, open = 1.1): Painter => (c, r, v) => {
  const wood = S(scale3(col, .8), .8), x = c.w / 2, hub = c.h * .22, R = c.w * size;
  c.tube(x, 0, x, hub, c.w * .03, c.w * .025, -6, -6, wood);
  for (let i = 0; i < n; i++) {
    const a = UP + ((i + r()) / n - .5) * 2 * open, d = (c.h - hub - R * 2.2) * (.5 + .5 * r());
    const lim = c.w / 2 - R * 1.8 - 2;
    const ex = x + Math.max(-lim, Math.min(lim, Math.cos(a) * d * 1.1)), ey = hub + Math.sin(a) * d;
    const mx = mix(x, ex, .6), my = mix(hub, ey, .45), z = jit(r, R * 1.5), b0 = Math.atan2(ey - my, ex - mx);
    c.tube(x, hub, mx, my, c.w * .014, c.w * .012, -6, z, wood); c.tube(mx, my, ex, ey, c.w * .012, c.w * .01, z, z, wood);
    if (v && r() < .25) continue;
    const parts = 3 + (i % 2) * 2;
    for (let q = 0; q < parts; q++) {
      const b = b0 + (q / (parts - 1) - .5) * 2 + jit(r, .2);
      c.ball(ex + Math.cos(b) * R * .7, ey + Math.sin(b) * R * .7, R * .55, R * .95, b, z + q * .5, S(col, .8, .15), .75 + .5 * r(), .15, 1, .7);
    }
  }
};

// Paired maple keys hanging in a narrow V.
export const samaras: Painter = (c, r, v) => {
  const x = c.w / 2, y = c.h * .25;
  stalkTo(c, x, 0, x, y, 1.3, [.15, .09, .07]);
  for (const s of [-1, 1]) {
    if (v === 2 && s > 0) continue;
    const wide = c.w / c.h > .7, a = UP + s * ((wide ? .42 : .2) + .15 * r()), L = c.h * .7;
    c.leaf({ x, y, ang: a, len: L, wid: L * .17, z: s * 2, shape: t => .25 + .75 * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.5)), .8),
      c: [.25, .18, .11], c2: [.19, .13, .085], vein: [.16, .11, .07], rough: .7, trans: .6, veins: 8, slope: 3, curl: .2, twist: s * .5, bend: s * .3, wear: .15 + .25 * v, seed: r() * 9, mottle: .4 });
    c.ball(x + Math.cos(a) * 5, y + Math.sin(a) * 5, L * .09, L * .12, a, 6, S([.16, .1, .065], .7));
  }
};

// One dry yucca capsule splitting into three valves.
export const yuccaPod: Painter = (c, r, v) => {
  const x = c.w / 2, y0 = c.h * .1, L = c.h * .43, W = c.w * .2;
  stalkTo(c, x, 0, x, y0 + 6, c.w * .07, [.22, .18, .13]);
  const gap = v ? .2 : .1;
  c.ball(x, y0 + L, W * 1.3, L * .9, UP, -W, S([.05, .04, .035], .9));
  for (let q = -1; q <= 1; q++) {
    const a = UP - q * gap, cx = x + Math.cos(a) * L + q * W * .55, cy = y0 + Math.sin(a) * L;
    c.ball(cx, cy, W * (q ? .95 : 1.1), L, a, q ? 0 : W * .6, S([.2, .165, .125], .85, .05), .85 + .25 * r(), .18, 1, .35);
  }
  // Transverse wrinkles of the dry wall.
  for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) {
    const k = j * c.w + i; if (c.a[k] <= 0 || c.z[k] < -W * .5) continue;
    const w = Math.sin(j * .9 + nMid(i * 2 + 300, j + 300) * 6) * .5 + nMid(i * 2 + 400, j * 4 + 300);
    c.n[k * 2 + 1] = Math.max(-.9, Math.min(.9, c.n[k * 2 + 1] * .8 + w * .2));
    for (let q = 0; q < 3; q++) c.c[k * 3 + q] *= 1 + w * .12;
  }
};

function pod(c: Canvas, r: Rand, x: number, y: number, a: number, L: number, W: number, z: number, gap: number) {
  const ca = Math.cos(a), sa = Math.sin(a);
  c.ball(x + ca * L, y + sa * L, W * 1.2, L * .9, a, z - W, S([.05, .04, .035], .9));
  for (let q = -1; q <= 1; q++) {
    const b = a - q * gap;
    c.ball(x + Math.cos(b) * L + sa * q * W * .55, y + Math.sin(b) * L - ca * q * W * .55, W, L, b, z + (q ? 0 : W * .6), S([.19, .158, .12], .85, .05), .8 + .3 * r(), .18, 1, .35);
  }
}
// A whole dry raceme of capsules, about 40 cm tall.
export const yuccaRaceme: Painter = (c, r) => {
  const x = c.w / 2, wood = S([.2, .17, .13], .85), u = c.h / .42;
  let px = x;
  const N = 14;
  for (let i = 0; i < N; i++) {
    const t = i / N, y = c.h * (.04 + .86 * t), nx = x + Math.sin(t * 3) * 2;
    c.tube(px, i ? y - c.h * .86 / N : 0, nx, y + (i === N - 1 ? c.h * .06 : 0), 3.2 * (1 - t * .6), 3 * (1 - t * .6), -8, -8, wood); px = nx;
    if (r() < .2) continue;
    const s = i & 1 ? 1 : -1, fore = .45 + .55 * r(), a = UP - s * (.25 + .45 * r()) * fore, L = .028 * u * (1 - .25 * t), W = .011 * u;
    const bx = nx + s * W * 1.3 * fore, by = y + L * .3;
    c.tube(nx, y, bx, by + 2, 1.5, 1.3, -6, -6, wood);
    pod(c, r, bx, by, a, L, W, (fore - .7) * -20 + jit(r, 4), .08 + .15 * r());
  }
};

// Black knot: a rough, charcoal swelling along a chokecherry twig.
export const gall: Painter = (c, r, v) => {
  const x = c.w / 2;
  for (let i = 0; i < 70; i++) {
    const t = .08 + .84 * r(), env = Math.pow(Math.sin(Math.PI * t), .6), w = c.w * .3 * env;
    const off = (v ? .3 : -.2) * w + Math.sin(t * 7 + v) * w * .2;
    c.ball(x + off + jit(r, w * .55), c.h * t, w * .45 + 1.5, w * .6 + 2, UP + jit(r, .6), jit(r, w * .5), S([.04, .036, .034], .92), .6 + 1.1 * r(), .5);
  }
};

// ---- Snow -------------------------------------------------------------

// A soft, lumpy clump of settled snow with feathered edges.
export const snowClump: Painter = (c, r, v) => {
  const ph = r() * 100 + 300, lumps: number[][] = [], n = 16;
  for (let i = 0; i < n; i++) {
    const t = (i < 6 ? .25 + .5 * i / 5 : .15 + .7 * r()), env = Math.sin(Math.PI * t), big = i < 6;
    lumps.push([c.w * (.5 + jit(r, big ? .08 : .2) * env), c.h * t, c.w * (big ? .13 + .1 * env : .06 + .06 * r()) * (.8 + .4 * r()) * (v ? .9 : 1)]);
  }
  const H = new Float32Array(c.w * c.h);
  for (let j = 0; j < c.h; j++) for (let i = 0; i < c.w; i++) {
    let f = 0;
    for (let q = 0; q < n; q++) { const l = lumps[q], dx = (i - l[0]) / l[2], dy = (j - l[1]) / (l[2] * 1.3), d = dx * dx + dy * dy; if (d < 6) f += Math.exp(-d); }
    const edge = sat(Math.min(i, j, c.w - 1 - i, c.h - 1 - j) / 8), g = Math.min(1, f * 2);
    H[j * c.w + i] = (f + (nMid(i * 1.3 + ph, j * 1.3 + 300) * .45 + nFine(i + ph, j + 300) * .15) * g) * edge;
  }
  const at = (i: number, j: number) => Math.sqrt(Math.max(0, H[Math.min(c.h - 1, Math.max(0, j)) * c.w + Math.min(c.w - 1, Math.max(0, i))] - .3));
  for (let j = 1; j < c.h - 1; j++) for (let i = 1; i < c.w - 1; i++) {
    const h = H[j * c.w + i], cov = smooth(.3, 1.1, h) * .97;
    if (cov <= 0) continue;
    const g = nFine(i + 300, j + 300), g2 = nFine(j + 400, i + 500);
    let nx = (at(i - 3, j) - at(i + 3, j)) * 1.1 + g * .1, ny = (at(i, j - 3) - at(i, j + 3)) * 1.1 + g2 * .1;
    const l = Math.hypot(nx, ny); if (l > .8) { nx *= .8 / l; ny *= .8 / l; }
    const k = .93 + g * .06, sparkle = nFine(i * 7 + 300, j * 3 + 300) > .6;
    c.put(j * c.w + i, cov, h, .8 * k, .83 * k, .87 * k, nx, ny, sparkle ? .3 : .72, .25 + .3 * (1 - sat(h - .4)));
  }
};

// ---- Litter -----------------------------------------------------------

// A few weathered leaves, or a pinch of needles, on a card ~10 cm long.
export const litter = (names: string[], o: { leaves: number; twigs: number; needles?: number; size?: number; long?: number }): Painter => (c, r, v) => {
  const aged = (k: C3): C3 => mix3(scale3(k, .72), [.1, .082, .064], .3 + .35 * r());
  const S0 = Math.min(c.w, c.h);
  for (let i = 0; i < o.leaves; i++) {
    const k = kinds[names[(i + v) % names.length]], L = c.h * (o.size ?? .8) * (.8 + .25 * r());
    const a = o.leaves === 1 ? UP + jit(r, .25) : r() * 6.283, spread = o.leaves === 1 ? 0 : S0 * .2, b = r() * 6.283, d = spread * Math.sqrt(r());
    const x = c.w / 2 + Math.cos(b) * d, y = c.h / 2 + Math.sin(b) * d;
    const col = aged(k.c);
    oneLeaf(c, r, k, x - Math.cos(a) * L / 2, y - Math.sin(a) * L / 2, a, L, i * 4,
      { c: col, c2: scale3(aged(k.c2 ?? k.c), .8), vein: scale3(col, 1.25), wear: .45 + .3 * r(), trans: .08, rough: .86, curl: .3 + .4 * r(), wid: Math.min(L * k.aspect * .5, (c.w / 2 - 4) * (o.leaves === 1 ? 1 : .6)) });
  }
  const inside = (x: number, y: number) => x > 3 && y > 3 && x < c.w - 3 && y < c.h - 3;
  for (let i = 0; i < (o.needles ?? 0) + o.twigs; i++) {
    const tw = i >= (o.needles ?? 0), L = c.h * (tw ? .5 + .35 * r() : (o.long ?? .22) * (.6 + .8 * r()));
    let a = o.long && o.long > .5 ? UP + jit(r, .5) : r() * 6.283;
    const b = r() * 6.283, d = S0 * .26 * Math.sqrt(r()) * (tw ? .4 : 1), w = tw ? 1.6 + r() : o.long && o.long > .5 ? 2.6 : 1.1;
    let x = c.w / 2 + Math.cos(b) * d - Math.cos(a) * L / 2, y = c.h / 2 + Math.sin(b) * d - Math.sin(a) * L / 2;
    const s = S(tw ? mix3([.1, .085, .07], [.17, .155, .14], r()) : mix3([.13, .09, .058], [.19, .165, .13], r()), .86), z = 20 + r() * 10, bend = jit(r, .12);
    for (let q = 0; q < 5; q++) {
      const nx = x + Math.cos(a) * L / 5, ny = y + Math.sin(a) * L / 5;
      if (inside(x, y) && inside(nx, ny)) c.tube(x, y, nx, ny, w * (1 - q * .1), w * (.9 - q * .1), z, z, s);
      x = nx; y = ny; a += tw ? jit(r, .3) : bend;
    }
  }
};
