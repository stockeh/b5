import * as THREE from "three";
import { finish, hash } from "./roadside-finish";
import type { World } from "./world";

// Shared weathering for sawn and split timber. `g` is the scan's
// luminance relative to its mean; `m` is metres across and along the grain.
const timber = `
  vec2 m = vGrain.xy;
  float seed = vGrain.z, kind = vGrain.w;
  float px = max(fwidth(m.x), fwidth(m.y));
  float near = 1. - smoothstep(.004, .03, px);
  vec3 N = normalize(vFace);
  float g = clamp(sampledDiffuseColor.g / .059, .5, 1.7);
  vec4 broad = rsNoise(vec2(m.x * .8, m.y * .12) + seed * 7.);
  vec4 fibre = rsNoise(vec2(m.x * 3.1, m.y * .09) + seed * 3.);
  // Drying checks open along the grain.
  float line = abs(rsNoise(vec2(m.x * 1.7 + seed * 5., m.y * .06)).r);
  float check = (1. - smoothstep(.03, .08 + px * 6., line)) * smoothstep(.2, 1., broad.g) * near;

  vec3 base = diffuseColor.rgb;
  float lum = dot(base, vec3(.3, .59, .11));
  // Ultraviolet light silvers exposed faces; each member ages differently.
  float k = fract(seed * 7.31);
  float silver = saturate(.28 + .3 * (k - .5) + .12 * broad.r + .2 * smoothstep(.2, .9, N.y)) * (kind > 1.5 ? .4 : 1.);
  vec3 c = base * (kind > 1.5 ? .92 + .16 * fract(seed * 3.17) : .88 + .24 * fract(seed * 3.17));
  c = mix(c, vec3(lum) * vec3(1.04, 1., .95) * 1.12, silver * .75);
  float sawnStock = step(1.5, kind);
  c *= mix(1., g, mix(.7, .55, sawnStock)) * (1. + .04 * fibre.g * near + .03 * broad.g);
  check *= 1. - sawnStock;
  c *= 1. - .3 * check;
  float bump = -.003 * check;

  if (kind > .5 && kind < 1.5) {
    // End grain: growth rings and radial checks, darker and rougher.
    vec2 e = m + (vec2(k, fract(seed * 5.3)) - .5) * .05;
    float r = length(e) + .004 * broad.r;
    float rings = rsGroove(r / .009, .35, px / .009);
    float a = atan(e.y, e.x);
    float split = (1. - smoothstep(.02, .08, abs(sin(a * 1.5 + seed * 20.)))) * smoothstep(.01, .05, r);
    c = base * vec3(.95, .85, .75) * (1. - .3 * rings) * (1. - .7 * split * near) * (.85 + .3 * k);
    bump = -.002 * split;
  }
  // Soil splash and rot at the foot of uprights.
  float foot = 1. - smoothstep(.0, .28 + .08 * broad.g, vSite.x);
  c = mix(c, c * vec3(.55, .48, .42), foot * .8);
  // Lichen flecks on old, shaded faces.
  float lichen = smoothstep(1.9, 2.7, fibre.r + broad.g * .6) * step(.6, k) * .2 * step(kind, 1.5);
  c = mix(c, vec3(.22, .23, .15), lichen);

  float rough = clamp(.72 + (texelRoughness.g - .84) * 3. + .1 * silver, .6, 1.);
  // A broken line of old snow lies along the tops of rails.
  float drift = vSite.y * smoothstep(.7, .95, N.y) * smoothstep(.3, 1.3, rsNoise(vec2(m.y * .22, m.x * .5 + seed)).r + vSite.y);
  c = mix(c, vec3(.80, .83, .88), drift);
  rough = mix(rough, .55, drift);
  diffuseColor.rgb = c * (1. - .35 * rsWet);
  roughnessFactor = mix(rough, .45, rsWet);
  rsAO = texelRoughness.r * (1. - .4 * check) * mix(.7, 1., smoothstep(0., .4, vSite.x));
  #ifndef RS_MOBILE
    normal = rsBump(normal, bump * near);
  #endif
`;

const head = "varying vec4 vGrain; varying vec2 vSite; varying vec3 vFace;";

function stock(world: World, color: THREE.Color) {
  return new THREE.MeshStandardMaterial({
    name: "weathered timber", color, roughness: 1, map: world.texture("timber", "color"),
    normalMap: world.texture("timber", "normal"), normalScale: new THREE.Vector2(.7, .7),
    roughnessMap: world.texture("timber", "arm"), vertexColors: true,
  });
}

/** Merged fence and kiosk timber carrying rsGrain and rsSite. */
export function fenceFinish(world: World, color = new THREE.Color(4.6, 4.0, 3.4)) {
  return finish(world, stock(world, color), {
    key: "fence",
    vertexHead: "attribute vec4 rsGrain; attribute vec2 rsSite;\n" + head,
    vertex: "vGrain = rsGrain; vSite = rsSite; vFace = mat3(modelMatrix) * normal;",
    head, surface: timber,
  });
}

/** Rough-hewn member along local Y, centred like CylinderGeometry.
 * Split rails get an irregular hewn section; round logs keep a smooth one. */
export function hewn(radius: number, taper: number, length: number, split: boolean, seed: number, upright: boolean, rings: number) {
  const sides = split ? 7 : 10;
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], grain: number[] = [], idx: number[] = [];
  const board = Math.floor(Math.abs(seed * 7)) % 5;
  const s01 = hash(seed, length);
  const section: number[][] = [];
  const twist = split && !upright ? hash(seed, 2) * .8 - .4 : hash(seed, 2) * 6.28;
  for (let j = 0; j < sides; j++) {
    const a = (j / sides) * Math.PI * 2 + (split ? (hash(seed, j, 1) - .5) * .35 : 0) + twist;
    const r = split ? .95 + .16 * hash(seed, j, 4) : 1;
    section.push([Math.cos(a) * r, Math.sin(a) * r * (split ? .8 : 1)]);
  }
  const at = (j: number, t: number) => {
    const [x, z] = section[j % sides];
    const h = t * length;
    const wob = 1 + (split ? .04 : .03) * Math.sin(seed + h * 3 + (split ? j * 1.7 : 0));
    const r = radius * (1 + (taper - 1) * t) * wob;
    // Split rails run a little past their ends so they seat inside leaning posts.
    const reach = split && !upright ? (t - .5) * .1 : 0;
    return [x * r + .012 * Math.sin(h * 2 + seed), h - length / 2 + reach, z * r];
  };
  const girth = Math.PI * 2 * radius;
  const push = (p: number[], n: number[], u: number, v: number, gx: number, gy: number, kind: number) => {
    pos.push(...p); nor.push(...n); uv.push(u, v); grain.push(gx, gy, s01, kind);
    return pos.length / 3 - 1;
  };
  const tex = (across: number, along: number) => [.2 * (board + .1 + .8 * Math.abs(((across / .45) % 2 + 2) % 2 - 1)), along / 1.5 + seed * .73];
  if (split) {
    // Flat-shaded facets read as riven faces.
    for (let j = 0; j < sides; j++) {
      const base = pos.length / 3;
      for (let i = 0; i <= rings; i++) {
        const t = i / rings, a = at(j, t), b = at(j + 1, t);
        const nx = b[2] - a[2], nz = a[0] - b[0], l = Math.hypot(nx, nz) || 1;
        const w = (j / sides) * girth, w2 = ((j + 1) / sides) * girth;
        // Bend facet normals slightly outward to soften the arris.
        const na = [nx / l * .75 + a[0] / radius * .25, 0, nz / l * .75 + a[2] / radius * .25];
        const nb = [nx / l * .75 + b[0] / radius * .25, 0, nz / l * .75 + b[2] / radius * .25];
        push(a, na, ...(tex(w, t * length) as [number, number]), w, t * length, 0);
        push(b, nb, ...(tex(w2, t * length) as [number, number]), w2, t * length, 0);
        if (i) { const k = base + 2 * i; idx.push(k - 2, k, k - 1, k - 1, k, k + 1); }
      }
    }
  } else {
    for (let i = 0; i <= rings; i++) for (let j = 0; j <= sides; j++) {
      const t = i / rings, p = at(j, t), [x, z] = section[j % sides];
      const w = (j / sides) * girth;
      const k = push(p, [x, 0, z], ...(tex(w, t * length) as [number, number]), w, t * length, 0);
      if (i && j) idx.push(k - sides - 2, k - 1, k - sides - 1, k - sides - 1, k - 1, k);
    }
  }
  for (const t of upright ? [1] : [0, 1]) {
    const dir = t ? 1 : -1;
    const c = push([.012 * Math.sin(t * length * 2 + seed), t * length - length / 2 + (split && !upright ? (t - .5) * .1 : 0), 0], [0, dir, 0], .2 * board + .1, .5, 0, 0, 1);
    for (let j = 0; j < sides; j++) {
      const p = at(j, t);
      push(p, [0, dir, 0], .2 * board + .1 + p[0] * .3, .5 + p[2] * .3, p[0], p[2], 1);
    }
    for (let j = 0; j < sides; j++) {
      const a = c + 1 + j, b = c + 1 + (j + 1) % sides;
      if (dir > 0) idx.push(c, b, a); else idx.push(c, a, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("rsGrain", new THREE.Float32BufferAttribute(grain, 4));
  g.setIndex(idx);
  g.normalizeNormals();
  return g;
}

/** Grain-aligned UVs for a sawn board given in its own frame. */
export function sawn(g: THREE.BufferGeometry, seed: number) {
  g.computeBoundingBox();
  const size = g.boundingBox!.getSize(new THREE.Vector3()).toArray();
  const mid = g.boundingBox!.getCenter(new THREE.Vector3()).toArray();
  const long = size.indexOf(Math.max(...size));
  const p = g.getAttribute("position"), n = g.getAttribute("normal"), uv = g.getAttribute("uv");
  const grain = new Float32Array(p.count * 4);
  const board = Math.floor(seed * 5) % 5;
  for (let i = 0; i < p.count; i++) {
    const q = [p.getX(i) - mid[0], p.getY(i) - mid[1], p.getZ(i) - mid[2]];
    const nn = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))];
    const face = nn.indexOf(Math.max(...nn));
    const others = [0, 1, 2].filter(a => a !== face);
    if (face === long) {
      uv.setXY(i, .2 * board + .1 + q[others[0]] * .2, .5 + q[others[1]] * .2);
      grain.set([q[others[0]], q[others[1]], seed, 1], i * 4);
      continue;
    }
    const across = others.find(a => a !== long)!;
    const width = size[across];
    const f = q[across] / width + .5;
    // Wide panels show several planks; narrow stock stays inside one.
    const u = width > .4 ? q[across] / 1.5 + seed : .2 * (board + .1 + .8 * f * Math.min(1, width / .25 + .3));
    uv.setXY(i, u, q[long] / 1.5 + seed * 3);
    grain.set([q[across], q[long], seed, 2], i * 4);
  }
  g.setAttribute("rsGrain", new THREE.BufferAttribute(grain, 4));
  return g;
}

/** Height above ground and snow load, once the member is in world space. */
export function settle(g: THREE.BufferGeometry, ground: (x: number, z: number) => number, snow: number) {
  const p = g.getAttribute("position");
  const site = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    site[2 * i] = p.getY(i) - ground(p.getX(i), p.getZ(i));
    site[2 * i + 1] = snow;
  }
  g.setAttribute("rsSite", new THREE.BufferAttribute(site, 2));
  return g;
}

/** Painted and galvanized fittings on fences and poles. */
export function fittingFinish(world: World) {
  return finish(world, new THREE.MeshStandardMaterial({ name: "fittings", vertexColors: true, roughness: .6 }), {
    key: "fittings",
    vertexHead: "varying vec3 vPlace;",
    vertex: "vPlace = position;",
    head: "varying vec3 vPlace;",
    surface: `
      vec3 c = diffuseColor.rgb;
      float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
      float grey = 1. - smoothstep(.08, .25, (hi - lo) / max(hi, 1e-3));
      vec4 n = rsNoise(vPlace.xy * .7 + vPlace.z * .43);
      float rust = smoothstep(1.2, 2.4, n.r + .5 * n.b) * .6;
      c *= 1. + .1 * n.g;
      c = mix(c, vec3(.16, .07, .03), rust * (1. - step(.5, hi)));
      diffuseColor.rgb = c;
      metalnessFactor = .55 * grey * (1. - rust) * step(hi, .5);
      roughnessFactor = mix(.55, .38, grey) + .3 * rust + .08 * n.b - .2 * rsWet;
    `,
  });
}
