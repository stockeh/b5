import * as THREE from "three";
import { seeded } from "./forest-model";

// Needle-cluster modules for Rocky Mountain ponderosa pine. Each module
// is a short length of shoot carrying one to six bottlebrush tufts of
// needles about 15 cm long. The modules are grown as real 3D needles at
// load and photographed into one small atlas, so the forest downloads
// no needle texture.

const { Vector3 } = THREE;

export const tuftColumns = 4, tuftRows = 2;
// Metres across one tile. The stem enters at the bottom centre.
export const tuftSpan = .64;

type Module = { shoots: number; spread: number; stem: number; brush: number; needle: number; count: number; lean: number };
const tuftModules: Module[] = [
  { shoots: 0, spread: 0, stem: .30, brush: .20, needle: .17, count: 300, lean: 0 },
  { shoots: 1, spread: .75, stem: .32, brush: .17, needle: .16, count: 230, lean: .15 },
  { shoots: 2, spread: .85, stem: .33, brush: .15, needle: .155, count: 200, lean: 0 },
  { shoots: 2, spread: .6, stem: .36, brush: .18, needle: .15, count: 200, lean: -.12 },
  { shoots: 3, spread: .95, stem: .36, brush: .14, needle: .15, count: 170, lean: .08 },
  { shoots: 4, spread: 1.05, stem: .38, brush: .13, needle: .145, count: 150, lean: 0 },
  { shoots: 3, spread: 1.15, stem: .32, brush: .14, needle: .155, count: 170, lean: -.1 },
  { shoots: 5, spread: .9, stem: .42, brush: .14, needle: .14, count: 140, lean: .1 },
];

// Linear albedo before occlusion.
const young = [.125, .18, .055], old = [.066, .108, .042], wood = [.05, .042, .036];

class Needles {
  position: number[] = [];
  color: number[] = [];
  index: number[] = [];

  // A ribbon facing the bake camera (+z).
  strip(points: THREE.Vector3[], widths: number[], shade: (t: number, p: THREE.Vector3, out: number[]) => void) {
    const first = this.position.length / 3, out = [0, 0, 0];
    const dir = new Vector3(), side = new Vector3();
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      dir.subVectors(points[Math.min(i + 1, points.length - 1)], points[Math.max(i - 1, 0)]);
      side.set(-dir.y, dir.x, 0);
      if (side.lengthSq() < 1e-12) side.set(1, 0, 0);
      side.normalize();
      shade(i / (points.length - 1), p, out);
      for (const s of [-1, 1]) {
        this.position.push(p.x + side.x * widths[i] * s, p.y + side.y * widths[i] * s, p.z);
        this.color.push(out[0], out[1], out[2]);
      }
      if (i) {
        const a = first + 2 * i - 2;
        this.index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
    }
  }
}

function grow(mesh: Needles, m: Module, seed: number, ox: number, oy: number, girth: number) {
  const rand = seeded(seed);
  const at = (p: THREE.Vector3) => new Vector3(p.x + ox, p.y + oy, p.z);
  type Shoot = { base: THREE.Vector3; dir: THREE.Vector3; length: number; brush: number; vigour: number; radius: number };
  const shoots: Shoot[] = [];
  const main: Shoot = { base: new Vector3(0, .01, 0), dir: new Vector3(m.lean, 1, 0).normalize(),
    length: m.stem, brush: m.brush, vigour: 1, radius: .0042 };
  shoots.push(main);
  const point = (s: Shoot, t: number) => {
    // Side shoots leave wide and curve back toward the light.
    const p = s.base.clone().addScaledVector(s.dir, s.length * t);
    if (s !== main) {
      p.x = s.base.x + s.dir.x * s.length * (t * 1.25 - .45 * t * t);
      p.y = s.base.y + s.length * (s.dir.y * t * .8 + .4 * t * t);
    } else p.x += .012 * Math.sin(t * 5 + seed);
    return p;
  };
  for (let i = 0; i < m.shoots; i++) {
    const side = (i + seed) % 2 ? 1 : -1;
    const tier = i / Math.max(1, m.shoots);
    const t = .14 + .4 * tier + .1 * rand();
    const a = m.spread * (.7 + .6 * rand()) * (1 - .3 * tier);
    const z = (rand() - .5) * 1.1;
    const dir = new Vector3(side * Math.sin(a), Math.cos(a), z * .6).normalize();
    shoots.push({ base: point(main, t), dir, length: (.14 + .1 * rand()) * (1 - .3 * tier),
      brush: m.brush, vigour: .75 + .25 * rand(), radius: .003 });
  }
  const centres = shoots.map(s => point(s, 1 - .5 * s.brush / s.length));
  for (const [k, s] of shoots.entries()) {
    const path = [0, .25, .5, .75, 1].map(t => point(s, t));
    mesh.strip(path.map(at), path.map((_, i) => s.radius * (1.1 - .15 * i)), (t, _p, out) => {
      const v = .75 + .2 * t;
      out[0] = wood[0] * v; out[1] = wood[1] * v; out[2] = wood[2] * v;
    });
    const start = Math.max(.1, 1 - 1.45 * s.brush / s.length);
    const count = Math.round(m.count * 1.1 * (k ? .8 : 1));
    const centre = centres[k];
    const hue = .82 + .36 * rand();
    for (let i = 0; i < count; i++) {
      const u = Math.pow(rand(), .7);
      const t = start + (1 - start) * u;
      const root = point(s, t);
      const axis = point(s, Math.min(1, t + .05)).sub(point(s, t - .05)).normalize();
      const e1 = new Vector3(0, 0, 1).cross(axis).normalize(), e2 = axis.clone().cross(e1);
      const phi = i * 2.39996 + rand() * .5;
      const radial = e1.multiplyScalar(Math.cos(phi)).addScaledVector(e2, Math.sin(phi));
      // Older needles stand out from the shoot, new ones hug the bud.
      const open = (1.45 - 1.05 * Math.pow(u, 1.5)) * (.75 + .5 * rand());
      const dir = axis.clone().multiplyScalar(Math.cos(open)).addScaledVector(radial, Math.sin(open));
      const length = m.needle * s.vigour * (.62 + .55 * rand()) * (1 - .35 * Math.max(0, u - .8) / .2);
      const curl = .05 + .2 * rand();
      const pts = [0, .4, .75, 1].map(f => {
        const p = root.clone().addScaledVector(dir, length * f).addScaledVector(axis, length * curl * f * f);
        p.y += .08 * length * f * f;
        return p;
      });
      const fresh = u * (.6 + .4 * rand());
      const value = (.6 + .8 * rand()) * hue;
      const dry = u < .15 && rand() < .12;
      mesh.strip(pts.map(at), [girth, girth, girth * .85, girth * .3], (f, p, out) => {
        // Light falls off toward the core of each tuft, behind it and below it.
        const depth = THREE.MathUtils.clamp(.5 + (p.z - centre.z) / .3, 0, 1);
        const sky = THREE.MathUtils.clamp(1 + 1.6 * (p.y - oy - centre.y), .75, 1.25);
        const ao = (.24 + 1.05 * Math.pow(f, 1.1)) * (.55 + .65 * depth) * sky;
        for (let c = 0; c < 3; c++) {
          const base = dry ? [.16, .09, .035][c] : old[c] + (young[c] - old[c]) * fresh * (.4 + .6 * f);
          out[c] = base * ao * value;
        }
      });
    }
  }
}

// Tight trapezoid around each module within its tile, in tile units:
// left and right at the bottom, left and right at the top, and height.
export const tuftExtent: number[][] = tuftModules.map(() => [-.5, .5, -.5, .5, 1]);

// Find the smallest trapezoid that holds every needle tip.
export function fit(points: number[]) {
  let top = 0;
  for (let i = 1; i < points.length; i += 2) top = Math.max(top, points[i]);
  top = Math.min(1, top + .02);
  const edge = (s: number) => {
    let best = [0, 0], area = Infinity;
    for (let k = -8; k <= 8; k++) {
      const slope = k * .06;
      let c = -Infinity;
      for (let i = 0; i < points.length; i += 2) c = Math.max(c, s * points[i] - slope * points[i + 1]);
      c += .015;
      const a = c, b = c + slope * top;
      if (k && (a > .5 || b > .5 || Math.min(a, b) < .05)) continue;
      if (a + b < area) { area = a + b; best = [s * Math.min(.5, a), s * Math.min(.5, b)]; }
    }
    return best;
  };
  const [l0, l1] = edge(-1), [r0, r1] = edge(1);
  return [l0, r0, l1, r1, top];
}

// Index range of each module in the last geometry grown.
export const tuftRanges: number[][] = [];

// Grow every module once. `girth` is the needle half width in metres.
export function tuftGeometry(girth = .0016) {
  const mesh = new Needles();
  tuftModules.forEach((m, i) => {
    const before = mesh.position.length, start = mesh.index.length;
    const ox = (i % tuftColumns + .5) * tuftSpan, oy = Math.floor(i / tuftColumns) * tuftSpan;
    grow(mesh, m, 7717 + 131 * i, ox, oy, girth);
    // Fit the module to its tile about the stem, leaving a mip margin.
    const P = mesh.position, h = tuftSpan / 2 - .014;
    let wide = 0, tall = 0, low = 0;
    for (let j = before; j < P.length; j += 3) {
      wide = Math.max(wide, Math.abs(P[j] - ox));
      tall = Math.max(tall, P[j + 1] - oy);
      low = Math.min(low, P[j + 1] - oy);
    }
    const k = Math.min(h / wide, (tuftSpan - .024) / (tall - low));
    const outline: number[] = [];
    for (let j = before; j < P.length; j += 3) {
      P[j] = ox + (P[j] - ox) * k;
      P[j + 1] = oy + .008 + (P[j + 1] - oy - low) * k;
      P[j + 2] *= k;
      outline.push((P[j] - ox) / tuftSpan, (P[j + 1] - oy) / tuftSpan);
    }
    tuftExtent[i] = fit(outline);
    tuftRanges[i] = [start, mesh.index.length - start];
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(mesh.position, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(mesh.color, 3));
  g.setIndex(mesh.index);
  return g;
}

// Photograph the modules. Colour is stored premultiplied by coverage,
// so ordinary mip filtering stays energy preserving.
export function bakeTufts(renderer: THREE.WebGLRenderer, mobile: boolean) {
  const tile = mobile ? 256 : 512;
  const geometry = tuftGeometry(mobile ? .0024 : .0017);
  const w = tile * tuftColumns, h = tile * tuftRows;
  const colour = new THREE.WebGLRenderTarget(w, h, {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, colorSpace: THREE.SRGBColorSpace,
  });
  // Multisampling resolves needles thinner than a texel. Its storage
  // is released as soon as the map is copied out.
  const scratch = new THREE.WebGLRenderTarget(w, h, { samples: 4, resolveDepthBuffer: false, colorSpace: THREE.SRGBColorSpace });
  const material = new THREE.ShaderMaterial({
    vertexColors: true, side: THREE.DoubleSide,
    vertexShader: "varying vec3 vC; void main(){ vC = color; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }",
    fragmentShader: "varying vec3 vC; void main(){ gl_FragColor = vec4(vC,1.); }",
  });
  const copy = new THREE.ShaderMaterial({
    uniforms: { source: { value: scratch.texture } }, depthTest: false, depthWrite: false,
    vertexShader: "varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: "uniform sampler2D source; varying vec2 v; void main(){ gl_FragColor = texture2D(source,v); }",
  });
  const mesh = new THREE.Mesh(geometry, material);
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copy);
  mesh.frustumCulled = sheet.frustumCulled = false;
  const scene = new THREE.Scene(), copier = new THREE.Scene();
  scene.add(mesh); copier.add(sheet);
  const lens = new THREE.OrthographicCamera(0, tuftSpan * tuftColumns, tuftSpan * tuftRows, 0, -2, 2);
  const prior = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(scratch);
  renderer.clear();
  renderer.render(scene, lens);
  renderer.setRenderTarget(colour);
  renderer.render(copier, lens);
  renderer.setRenderTarget(prior);
  renderer.setClearColor(clear, alpha);
  geometry.dispose(); material.dispose(); scratch.dispose(); copy.dispose(); sheet.geometry.dispose();
  return { colour: colour.texture, dispose() { colour.dispose(); } };
}
