// Grown winter brush and dry grass, rasterised once into a shared atlas.
// Every form is a list of tapered 3D segments. A small software rasteriser
// projects them with exact sub-texel coverage, so twigs far thinner than a
// texel still contribute their true area.

export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const TAU = Math.PI * 2;
const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// x0 y0 z0 x1 y1 z1 r0 r1 shade hue
const STRIDE = 10;
class Segments {
  data: number[] = [];
  add(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number,
      r0: number, r1: number, shade: number, hue: number) {
    this.data.push(x0, y0, z0, x1, y1, z1, r0, r1, shade, hue);
  }
  get count() { return this.data.length / STRIDE; }
}

// ---- Woody forms ------------------------------------------------------

interface Habit {
  height: number;      // metres
  spread: number;      // crown radius
  base: number;        // height where the crown opens
  stems: number;
  collar: number;      // radius of the root collar
  attractors: number;
  step: number;        // growth per iteration
  reach: number;       // attraction radius
  kill: number;
  lift: number;        // phototropism
  wander: number;      // gnarl
  inertia: number;
  tip: number;         // twig radius
  pipe: number;        // da Vinci exponent
  spurs: number;       // fine shoots per terminal node
  spurLength: number;
  fine?: number;       // twig radius relative to `tip`
  spurAngle: number;
  lobes: number;       // sub-crowns in the envelope
  hue: number;         // 0 weathered grey, 1 young red wood
  profile: number;     // <1 vase, >1 dome
}

export const habits: Record<string, Habit> = {
  // Cercocarpus montanus: stiff vase of many stems, crowded short spurs.
  mahogany: { height: 1.6, spread: .95, base: .25, stems: 9, collar: .1, attractors: 700, step: .07,
    reach: .55, kill: .13, lift: .3, wander: .3, inertia: .6, tip: 0.0044, pipe: 2.30,
    spurs: 2.7, spurLength: .14, spurAngle: .7, lobes: 5, hue: .4, profile: .7 },
  // Quercus gambelii: clonal thicket of crooked grey stems.
  oak: { height: 2.5, spread: 1.3, base: .55, stems: 7, collar: .3, attractors: 700, step: .1,
    reach: .8, kill: .2, lift: .25, wander: .45, inertia: .45, tip: 0.0062, pipe: 2.15,
    spurs: 2.3, spurLength: .18, spurAngle: .9, lobes: 6, hue: .2, profile: 1.1 },
  // Prunus virginiana or a young elm: a few trunks and an open, arching crown.
  tree: { height: 4.4, spread: 2.0, base: 1.0, stems: 4, collar: .18, attractors: 1000, step: .14,
    reach: 1.2, kill: .3, lift: .2, wander: .3, inertia: .7, tip: 0.0082, pipe: 2.05,
    spurs: 5, spurLength: .3, fine: .62, spurAngle: .75, lobes: 7, hue: .32, profile: 1.0 },
  // Rhus trilobata: low, wide, densely twiggy mound.
  sumac: { height: 1.1, spread: .85, base: .1, stems: 12, collar: .2, attractors: 600, step: .055,
    reach: .45, kill: .1, lift: .15, wander: .4, inertia: .5, tip: 0.0044, pipe: 2.40,
    spurs: 2.9, spurLength: .12, spurAngle: .9, lobes: 5, hue: .6, profile: 1.3 },
  // A taller, leaning single-trunked tree.
  sapling: { height: 5.0, spread: 1.9, base: 1.2, stems: 2, collar: .12, attractors: 1000, step: .15,
    reach: 1.3, kill: .3, lift: .3, wander: .28, inertia: .7, tip: 0.0082, pipe: 2.05,
    spurs: 5, spurLength: .3, fine: .62, spurAngle: .7, lobes: 7, hue: .5, profile: .9 },
};

function gauss(r: Rand) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(TAU * r());
}

// Space colonisation (Runions et al. 2007) over a lobed crown envelope,
// followed by pipe-model radii and a fringe of terminal shoots.
export function growBrush(h: Habit, seed: number) {
  const r = random(seed);
  const px: number[] = [], py: number[] = [], pz: number[] = [], parent: number[] = [];
  const node = (x: number, y: number, z: number, p: number) => {
    px.push(x); py.push(y); pz.push(z); parent.push(p);
    return px.length - 1;
  };
  const crown = h.height - h.base;
  // Lobes give the outline its irregular masses.
  const lobes: number[][] = [];
  for (let i = 0; i < h.lobes; i++) {
    const a = i * 2.39996 + r(), t = (i + .5) / h.lobes;
    const d = h.spread * (.25 + .4 * r()) * (1 - .5 * t * t);
    const size = h.spread * (.42 + .2 * r());
    lobes.push([Math.cos(a) * d, h.base + crown * (.3 + .5 * t) + (r() - .5) * .15 * crown, Math.sin(a) * d,
      size, Math.max(size, crown * .3) * (.8 + .3 * r())]);
  }
  const ax = new Float32Array(h.attractors), ay = new Float32Array(h.attractors), az = new Float32Array(h.attractors);
  for (let i = 0; i < h.attractors; i++) {
    let x: number, y: number, z: number;
    if (r() < .7) {
      const [cx, cy, cz, s, v] = lobes[i % lobes.length];
      const u = r() * 2 - 1, a = r() * TAU, q = Math.cbrt(.25 + .75 * r()), w = Math.sqrt(1 - u * u);
      x = cx + Math.cos(a) * w * q * s; y = cy + u * q * v; z = cz + Math.sin(a) * w * q * s;
    } else {
      const t = r(), a = r() * TAU;
      const env = h.profile < 1 ? .35 + .65 * Math.sin(Math.PI * (.15 + .7 * t)) : Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2 * .9));
      const d = h.spread * env * Math.sqrt(r());
      x = Math.cos(a) * d; z = Math.sin(a) * d; y = h.base + t * crown;
    }
    const d = Math.hypot(x, z), lim = h.spread * 1.05;
    if (d > lim) { x *= lim / d; z *= lim / d; }
    ax[i] = x; az[i] = z; ay[i] = Math.min(h.height, Math.max(h.base * .8 + .05, y));
  }
  // Leaders climb from the collar toward their own lobe.
  for (let i = 0; i < h.stems; i++) {
    const a = i * 2.39996 + r() * .5, d = h.collar * Math.sqrt(r());
    let x = Math.cos(a) * d, y = -.1, z = Math.sin(a) * d;
    let p = node(x, y, z, -1);
    const [lx, ly, lz] = lobes[i % lobes.length];
    const goal = h.base + crown * (.05 + .3 * r());
    // Stems splay out of the collar and then turn upward.
    const splay = h.stems > 2 ? .5 + .5 * r() : .2;
    let dx = (lx - x) / ly + Math.cos(a) * splay, dy = 1, dz = (lz - z) / ly + Math.sin(a) * splay;
    while (y < goal) {
      dx += (r() - .5) * h.wander * .6; dz += (r() - .5) * h.wander * .6;
      dx += ((lx - x) / Math.max(.3, ly - y) * .8 - dx) * .12; dz += ((lz - z) / Math.max(.3, ly - y) * .8 - dz) * .12;
      const n = Math.hypot(dx, dy, dz);
      dx /= n; dy /= n; dz /= n;
      x += dx * h.step; y += dy * h.step; z += dz * h.step;
      p = node(x, y, z, p);
    }
  }
  // Incremental nearest-node search keeps colonisation linear per step.
  const nearest = new Int32Array(h.attractors).fill(-1), best = new Float32Array(h.attractors).fill(h.reach * h.reach);
  const alive = new Uint8Array(h.attractors).fill(1);
  const kill2 = h.kill * h.kill;
  let seen = 0, live = h.attractors;
  const gx: number[] = [], gy: number[] = [], gz: number[] = [], gn: number[] = [];
  const forks = new Uint8Array(6000);
  for (let iter = 0; iter < 70 && live > 0 && px.length < 4000; iter++) {
    const total = px.length;
    for (let n = seen; n < total; n++) {
      if (py[n] < h.base * .6) continue;
      const x = px[n], y = py[n], z = pz[n];
      for (let i = 0; i < h.attractors; i++) {
        if (!alive[i]) continue;
        const ddx = ax[i] - x, ddy = ay[i] - y, ddz = az[i] - z, d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < kill2) { alive[i] = 0; live--; }
        else if (d2 < best[i]) { best[i] = d2; nearest[i] = n; }
      }
    }
    seen = total;
    const active: number[] = [];
    for (let i = 0; i < h.attractors; i++) {
      const n = nearest[i];
      if (!alive[i] || n < 0) continue;
      if (!gn[n]) { gn[n] = 0; gx[n] = gy[n] = gz[n] = 0; active.push(n); }
      const inv = 1 / Math.sqrt(best[i]);
      gx[n] += (ax[i] - px[n]) * inv; gy[n] += (ay[i] - py[n]) * inv; gz[n] += (az[i] - pz[n]) * inv;
      gn[n]++;
    }
    let grown = 0;
    for (const n of active) {
      let dx = gx[n], dy = gy[n], dz = gz[n];
      gn[n] = 0;
      if (forks[n]++ > 2) continue;
      let l = Math.hypot(dx, dy, dz) || 1;
      dx /= l; dy /= l; dz /= l;
      const p = parent[n];
      if (p >= 0) {
        const ix = px[n] - px[p], iy = py[n] - py[p], iz = pz[n] - pz[p], il = Math.hypot(ix, iy, iz) || 1;
        dx += ix / il * h.inertia; dy += iy / il * h.inertia; dz += iz / il * h.inertia;
      }
      dy += h.lift;
      dx += (r() - .5) * 2 * h.wander; dy += (r() - .5) * h.wander; dz += (r() - .5) * 2 * h.wander;
      l = Math.hypot(dx, dy, dz) || 1;
      node(px[n] + dx / l * h.step, py[n] + dy / l * h.step, pz[n] + dz / l * h.step, n);
      grown++;
    }
    if (!grown) break;
  }
  // Pipe model: r^e = sum of children's r^e.
  const count = px.length;
  const flow = new Float32Array(count), kids = new Uint8Array(count);
  for (let n = count - 1; n >= 0; n--) {
    if (!kids[n]) flow[n] = 1;
    const p = parent[n];
    if (p >= 0) { flow[p] += flow[n]; kids[p]++; }
  }
  const radius = (n: number) => h.tip * Math.pow(flow[n], 1 / h.pipe);
  // Light reaching each node: sky visibility through a coarse density grid.
  const G = 10, grid = new Float32Array(G * G * G), ext = h.spread * 1.3;
  const cellOf = (x: number, y: number, z: number) => {
    const i = Math.min(G - 1, Math.max(0, Math.floor((x / ext * .5 + .5) * G)));
    const j = Math.min(G - 1, Math.max(0, Math.floor(y / (h.height * 1.1) * G)));
    const k = Math.min(G - 1, Math.max(0, Math.floor((z / ext * .5 + .5) * G)));
    return i + G * (k + G * j);
  };
  for (let n = 0; n < count; n++) grid[cellOf(px[n], py[n], pz[n])] += 1;
  const mean = count / (G * G * G) * 3;
  const sky = (x: number, y: number, z: number) => {
    let depth = 0;
    const c = cellOf(x, y, z);
    for (let q = c + G * G; q < grid.length; q += G * G) depth += grid[q];
    depth += grid[c] * .5;
    return Math.exp(-.22 * depth / mean);
  };
  const out = new Segments();
  const twig = h.tip * (h.fine ?? 1), taper = h.fine ? .7 : .5;
  const tone = new Float32Array(count);
  for (let n = 0; n < count; n++) {
    const p = parent[n];
    if (p < 0) { tone[n] = (r() - .5) * .3; continue; }
    tone[n] = tone[p] + (r() - .5) * .04;
    const r0 = radius(p), r1 = radius(n);
    const age = clamp01(Math.log(flow[n]) / 5);
    let light = (.35 + .7 * sky(px[n], py[n], pz[n])) * (.65 + .35 * smooth(py[n], 0, h.height * .5));
    // Outer limbs of a tree crown see more light than its heart.
    if (h.fine) light *= mix(1, .85 + .35 * smooth(Math.hypot(px[n], pz[n]) / h.spread, .15, .95), smooth(py[n], h.base, h.base + 1));
    const thin = (f: number, rad: number) => h.fine ? rad * mix(h.fine * 1.2, 1, smooth(f, 1, 8)) : rad;
    out.add(px[p], py[p], pz[p], px[n], py[n], pz[n], thin(flow[p], Math.min(r0, r1 * 1.25)), thin(flow[n], r1),
      light * (.8 + .4 * r()) * (1 + .15 * age), clamp01(h.hue + tone[n] + .2 - .7 * age));
    // Terminal shoots and short spurs along the younger wood.
    if (flow[n] > 8) continue;
    const want = h.spurs * (kids[n] ? .6 : 1.3);
    let shoots = Math.floor(want + r());
    let ux = px[n] - px[p], uy = py[n] - py[p], uz = pz[n] - pz[p];
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    while (shoots-- > 0) {
      let dx = ux + gauss(r) * h.spurAngle * .55, dy = uy + gauss(r) * h.spurAngle * .55 + .2, dz = uz + gauss(r) * h.spurAngle * .55;
      let l = Math.hypot(dx, dy, dz) || 1;
      dx /= l; dy /= l; dz /= l;
      const t = kids[n] ? r() : 1;
      let x = mix(px[p], px[n], t), y = mix(py[p], py[n], t), z = mix(pz[p], pz[n], t);
      const len = h.spurLength * (.4 + 1.3 * r() ** 1.5), parts = 3;
      const bx = (r() - .5) * .5, bz = (r() - .5) * .5;
      const shade = light * (.8 + .4 * r()), hue = clamp01(h.hue + tone[n] + .3 + (r() - .5) * .3);
      for (let s = 0; s < parts; s++) {
        const seg = len / parts;
        const nx = x + dx * seg, ny = y + dy * seg, nz = z + dz * seg;
        out.add(x, y, z, nx, ny, nz, twig * (1 - taper * s / parts), twig * (1 - taper * (s + 1) / parts), shade, hue);
        x = nx; y = ny; z = nz;
        if ((s === 1 || (h.fine && s === 0)) && r() < (h.fine ? .8 : .5)) {
          const fx = dx + (r() - .5) * 1.6, fy = dy + (r() - .3) * .8, fz = dz + (r() - .5) * 1.6;
          out.add(x, y, z, x + fx * seg, y + fy * seg, z + fz * seg, twig * .7, twig * .4, shade, hue);
        }
        dx += bx + (r() - .5) * h.wander; dy += .15 + (r() - .5) * h.wander * .5; dz += bz + (r() - .5) * h.wander;
        l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      }
    }
  }
  return out;
}

// Salix exigua grows as a sheaf of nearly straight whips with a few
// ascending side shoots, so it is traced directly.
export function growWillow(seed: number) {
  const r = random(seed), out = new Segments();
  const whip = (x: number, y: number, z: number, dx: number, dy: number, dz: number, len: number,
                rad: number, parts: number, shade: number, hue: number, kids: number) => {
    const seg = len / parts;
    for (let i = 0; i < parts; i++) {
      const l = Math.hypot(dx, dy, dz);
      const nx = x + dx / l * seg, ny = y + dy / l * seg, nz = z + dz / l * seg;
      const t = i / parts, r0 = rad * (1 - .75 * t), r1 = rad * (1 - .75 * (i + 1) / parts);
      out.add(x, y, z, nx, ny, nz, r0, r1, shade * (.6 + .4 * smooth(ny, 0, 1.6)), clamp01(hue + .3 * t - (kids ? .3 : 0)));
      if (kids && t > .25) for (let k = 0; k < kids; k++) if (r() < .9) {
        const a = r() * TAU, o = .25 + .35 * r();
        whip(nx, ny, nz, dx / l + Math.cos(a) * o, dy / l, dz / l + Math.sin(a) * o, len * (.15 + .3 * r()) * (1.1 - .6 * t),
          Math.max(.0025, r1 * .6), 3, shade * (.85 + .3 * r()), hue + (r() - .5) * .2, 0);
      }
      x = nx; y = ny; z = nz;
      dx += (r() - .5) * .12; dz += (r() - .5) * .12; dy += .02;
    }
  };
  for (let i = 0; i < 44; i++) {
    const a = r() * TAU, d = Math.sqrt(r()), open = .08 + .42 * d * (.6 + .6 * r());
    whip(Math.cos(a) * d * .4, -.1, Math.sin(a) * d * .4, Math.cos(a) * open, 1, Math.sin(a) * open,
      (1.5 + 1.1 * r()) * (1 - .3 * d), .007 + .005 * r(), 10, .75 + .35 * r() + .1 * d, .6 + .3 * r(), 2);
  }
  return out;
}

// ---- Grass ------------------------------------------------------------

interface Sward {
  width: number; height: number; depth: number;
  clumps: number; blades: number;
  tall: number;      // typical blade height
  lean: number;      // shared wind lean
  droop: number;
  culms: number;     // seed stalks per clump
  blade: number;     // half width
  spread: number;    // how far blades fan from a clump
  mat: number;       // low thatch blades
  floor: number;     // light left at the foot of the sward
}

export const swards: Record<string, Sward> = {
  // Blue grama and little bluestem on the foothill banks.
  bunch: { width: 1.0, height: .75, depth: .5, clumps: 5, blades: 26, tall: .42, lean: .06, droop: .3,
    culms: 6, blade: .0055, spread: .5, mat: 12, floor: .28 },
  // Taller, looser brome in the ditch.
  brome: { width: 1.0, height: .85, depth: .5, clumps: 5, blades: 24, tall: .52, lean: .1, droop: .4,
    culms: 8, blade: .0055, spread: .45, mat: 12, floor: .28 },
  // Snow-pressed hay on the Walker pasture.
  hay: { width: 1.0, height: .6, depth: .6, clumps: 6, blades: 20, tall: .26, lean: .25, droop: .55,
    culms: 5, blade: .0055, spread: .7, mat: 30, floor: .55 },
  // Sparse, short cover between stones.
  sparse: { width: 1.0, height: .6, depth: .5, clumps: 3, blades: 20, tall: .34, lean: .08, droop: .3,
    culms: 4, blade: .0055, spread: .55, mat: 8, floor: .32 },
};

export function growSward(s: Sward, seed: number) {
  const r = random(seed);
  const out = new Segments();
  const half = s.width / 2;
  const blade = (x: number, z: number, len: number, heading: number, fan: number, droop: number,
                 width: number, tone: number, hue: number, head = false) => {
    let px = x, py = -.03, pz = z;
    const parts = len > .25 ? 4 : 3;
    const cx = Math.cos(heading), cz = Math.sin(heading);
    const kink = .4 + .4 * r(), bend = r() < .25 ? 1.8 : 1;
    for (let i = 0; i < parts; i++) {
      const t = (i + .5) / parts;
      // Angle from vertical grows along the blade.
      const a = fan + droop * (t > kink ? bend : 1) * t * t * 1.6;
      const seg = len / parts;
      const nx = px + (Math.sin(a) * cx + s.lean * t) * seg, ny = Math.max(.005, py + Math.cos(a) * seg),
        nz = pz + Math.sin(a) * cz * seg;
      const w0 = width * (1 - .6 * (i / parts) ** 2), w1 = width * (1 - .7 * ((i + 1) / parts) ** 2);
      const shade = tone * (s.floor + (1.1 - s.floor) * Math.sqrt(clamp01((py + ny) * .5 / (s.tall * .85)))) * (.85 + .3 * clamp01(z / s.depth + .5));
      out.add(px, py, pz, nx, ny, nz, w0, head && i === parts - 1 ? width * 1.5 : w1, shade, clamp01(hue + .25 * t));
      px = nx; py = ny; pz = nz;
    }
  };
  // Taper density toward the ends so neighbouring slices interleave.
  const envelope = (x: number) => smooth(1 - Math.abs(x) / half, 0, .6);
  for (let c = 0; c < s.clumps; c++) {
    const x = ((c + r()) / s.clumps * 2 - 1) * half * .7, z = (r() - .5) * s.depth;
    const vigour = (.45 + .85 * r()) * (.45 + .55 * envelope(x));
    const hue = r() * .75, tone = .9 + (r() - .5) * (s.floor > .5 ? .25 : .5);
    const n = Math.round(s.blades * (.6 + .5 * vigour));
    for (let i = 0; i < n; i++) {
      const a = r() * TAU, d = .1 * Math.sqrt(r());
      const fan = s.spread * (.1 + .8 * r() ** 1.3);
      blade(x + Math.cos(a) * d, z + Math.sin(a) * d, s.tall * vigour * (.5 + .7 * r()), a, fan,
        s.droop * (.3 + r()), s.blade * (.7 + .6 * r()), tone * (.55 + .8 * r()), hue + (r() - .5) * .5);
    }
    const culms = Math.round(s.culms * r() * 1.6);
    for (let i = 0; i < culms; i++)
      blade(x + (r() - .5) * .08, z + (r() - .5) * .08, Math.min(s.height * .92, s.tall * vigour * (1.15 + .5 * r())),
        r() * TAU, .1 + .35 * r(), .25 * r(), s.blade * .7, tone * 1.1, hue + .2, true);
  }
  for (let i = 0; i < s.mat; i++) {
    const x = (r() * 2 - 1) * half * .95;
    if (r() > envelope(x)) continue;
    blade(x, (r() - .5) * s.depth, s.tall * (.3 + .5 * r()), r() * TAU, .5 + .8 * r(), .6 + .6 * r(),
      s.blade, .9 + .4 * r(), r() * .5);
  }
  return out;
}

// ---- Rasteriser -------------------------------------------------------

export interface Tile {
  x: number; y: number; w: number; h: number; // texels
  width: number; height: number;              // metres
  sink: number;                               // metres of the tile below ground
  woody: boolean;
  name: string;
  coverage: number;                           // mean coverage
  // Tight outline in tile units: half width at the bottom, at the middle
  // and at the top, and the top itself.
  outline: [number, number, number, number];
  // Woody forms: half width and half depth of the root collar in metres,
  // and the mean hue of the lowest stems.
  foot?: [number, number, number];
}

// Below FOOT_BAND metres the green channel of a woody tile holds where
// each stem meets the ground: 0 at the back of the clump, 1 at the front.
export const FOOT_BAND = .9;

// Follow each segment back to the root it grew from.
function rootsOf(d: Float32Array, n: number) {
  const root = new Int32Array(n), ends = new Map<string, number>();
  const key = (k: number) => `${d[k]},${d[k + 1]},${d[k + 2]}`;
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE, from = ends.get(key(k));
    root[i] = from ?? i;
    ends.set(key(k + 3), root[i]);
  }
  return root;
}

export interface Atlas { width: number; height: number; tiles: Tile[]; levels: { data: Uint8Array; width: number; height: number }[] }

// Channels: R light reaching the stem, G hue, B depth toward the viewer,
// A coverage. Colour channels are straight, dilated into empty texels.
function rasterise(seg: Segments, tile: Tile, atlas: Float32Array, stride: number, yaw: number, pitch: number) {
  const { w, h } = tile, d = Float32Array.from(seg.data), n = seg.count;
  const buf = new Float32Array(w * h * 4);
  const c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const scale = w / tile.width;
  const depth = new Float32Array(n);
  const order = new Uint32Array(n).map((_, i) => i);
  let far = 1e-3;
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE;
    depth[i] = ((d[k] + d[k + 3]) * s + (d[k + 2] + d[k + 5]) * c) * .5;
    far = Math.max(far, Math.abs(depth[i]));
  }
  order.sort((a, b) => depth[a] - depth[b]);
  const pad = Math.max(2, Math.round(w / 64));
  const wMax = w - pad, hMax = h - pad;
  let stand: Float32Array | undefined;
  if (tile.woody) {
    const root = rootsOf(d, n), r = random(4099 + tile.x + 7 * tile.y);
    let wide = .05, deep = .05, hue = 0, hues = 0;
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE;
      if (root[i] !== i || d[k + 1] > .05) continue;
      wide = Math.max(wide, Math.abs(d[k] * c - d[k + 2] * s));
      deep = Math.max(deep, Math.abs(d[k] * s + d[k + 2] * c));
    }
    // Rank the roots so every form spans the full range. Roots that
    // stand together share most of their jitter.
    const own = new Float32Array(n), ranks: [number, number][] = [], phase = r() * TAU;
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE;
      if (root[i] !== i || d[k + 1] > .05) continue;
      const x = d[k] * c - d[k + 2] * s, z = d[k] * s + d[k + 2] * c;
      ranks.push([i, z / deep + .5 * Math.sin(x * 11 + z * 7 + phase) + .25 * (r() - .5)]);
    }
    ranks.sort((a, b) => a[1] - b[1]);
    own.fill(.5);
    ranks.forEach(([i], q) => { own[i] = ranks.length > 2 ? .05 + .9 * q / (ranks.length - 1) : .35 + .3 * q; });
    stand = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE;
      stand[i] = own[root[i]];
      if (d[k + 1] < FOOT_BAND * 1.5) { hue += d[k + 9]; hues++; }
    }
    tile.foot = [wide, deep, hues ? hue / hues : .5];
  }
  for (let o = 0; o < n; o++) {
    const i = order[o], k = i * STRIDE;
    const z0 = d[k] * s + d[k + 2] * c, z1 = d[k + 3] * s + d[k + 5] * c;
    const x0 = ((d[k] * c - d[k + 2] * s) + tile.width / 2) * scale, x1 = ((d[k + 3] * c - d[k + 5] * s) + tile.width / 2) * scale;
    const y0 = (d[k + 1] * cp - z0 * sp + tile.sink) * scale, y1 = (d[k + 4] * cp - z1 * sp + tile.sink) * scale;
    const r0 = d[k + 6] * scale, r1 = d[k + 7] * scale;
    const R = Math.min(1, d[k + 8] * .8), B = .5 + .5 * depth[i] / far;
    const Gc = stand ? mix(stand[i], d[k + 9], smooth(d[k + 1], FOOT_BAND, FOOT_BAND * 1.4)) : d[k + 9];
    const ex = x1 - x0, ey = y1 - y0, len = Math.sqrt(ex * ex + ey * ey);
    const rmax = r0 > r1 ? r0 : r1;
    if (rmax < .8) {
      // Sub-texel: deposit the true area along the path.
      const steps = Math.max(1, Math.ceil(len));
      const per = 2 * Math.max(len, .5) / steps;
      for (let q = 0; q < steps; q++) {
        const t = (q + .5) / steps;
        const x = x0 + ex * t - .5, y = y0 + ey * t - .5;
        const fi = Math.floor(x), fj = Math.floor(y);
        if (fi < pad || fj < 0 || fi >= wMax - 1 || fj >= hMax - 1) continue;
        const u = x - fi, v = y - fj, area = (r0 + (r1 - r0) * t) * per;
        for (let m = 0; m < 4; m++) {
          let a = area * (m & 1 ? u : 1 - u) * (m & 2 ? v : 1 - v);
          if (a > 1) a = 1;
          const b = 4 * ((fj + (m >> 1)) * w + fi + (m & 1)), keep = 1 - a;
          buf[b] = buf[b] * keep + R * a; buf[b + 1] = buf[b + 1] * keep + Gc * a;
          buf[b + 2] = buf[b + 2] * keep + B * a; buf[b + 3] = buf[b + 3] * keep + a;
        }
      }
      continue;
    }
    const rm = rmax + 1;
    const i0 = Math.max(pad, Math.floor(Math.min(x0, x1) - rm)), i1 = Math.min(wMax - 1, Math.ceil(Math.max(x0, x1) + rm));
    const j0 = Math.max(0, Math.floor(Math.min(y0, y1) - rm)), j1 = Math.min(hMax - 1, Math.ceil(Math.max(y0, y1) + rm));
    const inv = 1 / Math.max(1e-6, len * len);
    for (let j = j0; j <= j1; j++) for (let q = i0; q <= i1; q++) {
      const qx = q + .5 - x0, qy = j + .5 - y0;
      const t = clamp01((qx * ex + qy * ey) * inv);
      const ox = qx - ex * t, oy = qy - ey * t, dist = Math.sqrt(ox * ox + oy * oy);
      const rad = r0 + (r1 - r0) * t;
      const a = clamp01(rad + .5 - dist) * Math.min(1, rad * 2);
      if (a <= 0) continue;
      // Round the cylinder: darker toward its silhouette.
      const e = clamp01(dist / rad), shade = R * (1 - .3 * e * e * clamp01(rad - .75));
      const b = 4 * (j * w + q), keep = 1 - a;
      buf[b] = buf[b] * keep + shade * a; buf[b + 1] = buf[b + 1] * keep + Gc * a;
      buf[b + 2] = buf[b + 2] * keep + B * a; buf[b + 3] = buf[b + 3] * keep + a;
    }
  }
  let total = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = 4 * (j * w + i), o = 4 * ((tile.y + j) * stride + tile.x + i);
    atlas[o] = buf[k]; atlas[o + 1] = buf[k + 1]; atlas[o + 2] = buf[k + 2]; atlas[o + 3] = buf[k + 3];
    total += buf[k + 3];
  }
  tile.coverage = total / (w * h);
  // Fit a six-sided outline to the occupied texels.
  const reach = new Float32Array(h);
  let top = 0;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if (buf[4 * (j * w + i) + 3] > .02) {
    reach[j] = Math.max(reach[j], Math.abs((i + .5) / w - .5) + 1 / w);
    top = j;
  }
  const T = Math.min(1, (top + pad) / h);
  const band = (a: number, b: number) => {
    let m = 0;
    for (let j = Math.floor(a * h); j < Math.min(h, Math.ceil(b * h)); j++) m = Math.max(m, reach[j]);
    return Math.min(.5, m + pad / w);
  };
  const mid = band(0, T);
  // Widen the end caps until both slanted edges contain every row.
  let lo = band(0, T * .1), hi = band(T * .9, T);
  for (let j = 0; j <= top; j++) {
    const t = (j + .5) / h / T, need = Math.min(.5, reach[j] + pad / w);
    if (t < .5) { const f = t / .5; if (mix(lo, mid, f) < need) lo = Math.min(mid, (need - mid * f) / (1 - f)); }
    else { const f = (t - .5) / .5; if (f > .02 && mix(mid, hi, f) < need) hi = Math.min(mid, (need - mid * (1 - f)) / f); }
  }
  tile.outline = [lo, mid, hi, T];
}

// Build every form and its mip chain. `cell` is the brush tile size.
// `casters` replaces the woody forms, seen from +z, when other code
// draws them and these tiles only cast their shadows.
export function bakeForms(cell = 512, casters?: number[][]): Atlas {
  const width = cell * 4, height = cell * 2;
  const base = new Float32Array(width * height * 4);
  const tiles: Tile[] = [];
  const woody = ["mahogany", "oak", "willow", "tree", "sumac", "sapling"];
  woody.forEach((name, i) => {
    let seg: Segments;
    if (casters) { seg = new Segments(); seg.data = casters[i]; }
    else seg = name === "willow" ? growWillow(77) : growBrush(habits[name], 1301 + 977 * i);
    const yaw = casters ? 0 : .7 * i;
    let half = 0, top = 0;
    const d = seg.data, c = Math.cos(yaw), s = Math.sin(yaw);
    for (let k = 0; k < d.length; k += STRIDE) {
      half = Math.max(half, Math.abs(d[k + 3] * c - d[k + 5] * s));
      top = Math.max(top, d[k + 4]);
    }
    const sink = top * .04, size = Math.max(2 * half, top + sink) * 1.06;
    const tile: Tile = { x: (i % 4) * cell, y: Math.floor(i / 4) * cell, w: cell, h: cell, width: size, height: size,
      sink, woody: true, name, coverage: 0, outline: [.5, .5, .5, 1] };
    rasterise(seg, tile, base, width, yaw, 0);
    tiles.push(tile);
  });
  // Two variants of each sward fill the last quarter of the atlas.
  for (let i = 0; i < 8; i++) {
    const name = ["bunch", "brome", "hay", "sparse"][i % 4], sw = swards[name];
    const seg = growSward(sw, 7717 + 311 * i);
    const w = cell / 2;
    const tile: Tile = { x: 2 * cell + (i % 4) * w, y: cell + Math.floor(i / 4) * w, w, h: w,
      width: sw.width * 1.15, height: sw.width * 1.15, sink: .08, woody: false, name, coverage: 0, outline: [.5, .5, .5, 1] };
    rasterise(seg, tile, base, width, 0, .1);
    tiles.push(tile);
  }
  return { width, height, tiles, levels: mipChain(base, width, height) };
}

// Coverage-weighted reduction. Each level's alpha is the true mean
// coverage, which alpha blending in the shader preserves.
function mipChain(base: Float32Array, width: number, height: number) {
  const chain = [{ f: base, width, height }];
  while (chain[chain.length - 1].width > 1 || chain[chain.length - 1].height > 1) {
    const { f, width: w, height: h } = chain[chain.length - 1];
    const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), g = new Float32Array(W * H * 4);
    const dx = w > 1 ? 4 : 0, dy = h > 1 ? 4 * w : 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const o = 4 * (j * W + i), k = (j * 2 * dy) + i * 2 * dx;
      for (let c = 0; c < 4; c++) g[o + c] = .25 * (f[k + c] + f[k + dx + c] + f[k + dy + c] + f[k + dx + dy + c]);
    }
    chain.push({ f: g, width: W, height: H });
  }
  // Pull colour up from coarser levels to fill empty texels.
  const levels = new Array<{ data: Uint8Array; width: number; height: number }>(chain.length);
  let coarse: Uint8Array | null = null, cw = 1;
  for (let l = chain.length - 1; l >= 0; l--) {
    const { f, width: w, height: h } = chain[l];
    const data = new Uint8Array(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = 4 * (j * w + i), a = f[k + 3], ck = 4 * ((i >> 1) + (j >> 1) * cw);
      if (a > .08 || (!coarse && a > 0)) {
        const g = 255 / a;
        for (let c = 0; c < 3; c++) data[k + c] = Math.min(255, f[k + c] * g + .5);
      } else if (!coarse) data[k] = data[k + 1] = data[k + 2] = 128;
      else if (a > 1e-4) {
        const own = a / .08, g = 255 / a * own;
        for (let c = 0; c < 3; c++) data[k + c] = f[k + c] * g + coarse[ck + c] * (1 - own) + .5;
      } else { data[k] = coarse[ck]; data[k + 1] = coarse[ck + 1]; data[k + 2] = coarse[ck + 2]; }
      data[k + 3] = a * 255 + .5;
    }
    levels[l] = { data, width: w, height: h };
    coarse = data; cw = w;
  }
  return levels;
}
