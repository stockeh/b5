import * as THREE from "three";
import { seeded } from "./forest-model";
import { fit, tuftExtent, tuftGeometry, tuftRanges, tuftSpan } from "./trees-tufts";

// One atlas holds both scales of foliage. The upper half keeps the eight
// close needle modules. The lower half holds eight limb-scale aggregates,
// each a 1.8 m stretch of limb assembled from those same modules at their
// true size, with wood and sky gaps between them. The mip chain is built
// explicitly so minified foliage keeps its coverage and contrast.

const { Vector3, MathUtils: { clamp } } = THREE;

// Metres across one aggregate tile.
export const aggregateSpan = 1.8;
export const aggregateCount = 8;
// Aggregates below this index are lateral limbs whose shoots rise toward
// +x. The rest are upright sprays that branch to both sides.
export const lateralAggregates = 5;

// Tile rectangles in atlas units: u0, v0, du, dv.
export const canopyTiles: number[][] = [];
for (let i = 0; i < 8; i++) canopyTiles.push([(i % 4) / 4, .5 + Math.floor(i / 4) / 4, .25, .25]);
for (let i = 0; i < 8; i++) canopyTiles.push([(i % 4) / 4, Math.floor(i / 4) / 4, .25, .25]);

// Fraction of each tile covered by foliage, measured at bake.
export const aggregateCover: number[] = canopyTiles.map((_, i) => i < 8 ? .28 : .24);
export const canopyExtent: number[][] = canopyTiles.map(() => [-.5, .5, -.5, .5, 1]);

// Coverage ramp shared by the mip calibration and the runtime shader.
export const coverLo = .16, coverHi = .62;

type Piece = { tile: number; matrix: THREE.Matrix4; shade: number[] };

// Grow the skeleton of one aggregate. Returns placed modules and wood.
export function growAggregate(index: number) {
  const r = seeded(31337 + 977 * index);
  const lateral = index < lateralAggregates;
  const pieces: Piece[] = [];
  const wood: { a: THREE.Vector3; b: THREE.Vector3; w0: number; w1: number }[] = [];
  const density = [.75, .9, 1.05, .85, 1.15, .85, 1, 1.1][index];
  const place = (p: THREE.Vector3, d: THREE.Vector3, size: number, vigour: number) => {
    const tile = vigour > .7 ? 1 + Math.floor(r() * 5) : Math.floor(r() * 3);
    const k = size / tuftSpan;
    const angle = Math.atan2(-d.x, d.y);
    const m = new THREE.Matrix4().makeTranslation(p.x, p.y, p.z)
      .multiply(new THREE.Matrix4().makeRotationZ(angle))
      .multiply(new THREE.Matrix4().makeRotationY((r() - .5) * 1.6))
      .multiply(new THREE.Matrix4().makeScale(r() < .5 ? -k : k, k, k))
      .multiply(new THREE.Matrix4().makeTranslation(-((tile % 4) + .5) * tuftSpan, -Math.floor(tile / 4) * tuftSpan, 0));
    // Modules behind and below the limb sit in its shade.
    const depth = clamp(.5 + p.z / .7, 0, 1);
    const high = lateral ? clamp(.4 + p.x / .8, 0, 1) : clamp(p.y / 1.6, 0, 1);
    const v = (.5 + .4 * depth + .6 * high) * (.82 + .36 * r());
    const warm = (r() - .5) * .16 + .12 * (high - .5);
    pieces.push({ tile, matrix: m, shade: [v * (1 + warm), v, v * (1 - warm)] });
  };
  const dirOf = (a: number) => new Vector3(Math.sin(a), Math.cos(a), 0);
  const branch = (from: THREE.Vector3, angle: number, length: number, width: number, level: number) => {
    const steps = level ? 3 : 7;
    let p = from.clone(), a = angle;
    const z = (r() - .5) * 1.1;
    const pts = [p];
    for (let i = 0; i < steps; i++) {
      // Lateral limbs curve up toward +x; side shoots turn toward the tip.
      a += (lateral ? (level ? (a > 0 ? .1 : .12) : .05) : -a * .22) + (r() - .5) * .22;
      const q = p.clone().addScaledVector(dirOf(a).setZ(level ? z : 0), length / steps);
      wood.push({ a: p, b: q, w0: width * (1 - .7 * i / steps), w1: width * (1 - .7 * (i + 1) / steps) });
      p = q; pts.push(p);
    }
    const dir = pts[steps].clone().sub(pts[steps - 1]).setZ(0).normalize();
    place(pts[steps].clone().addScaledVector(dir, -.1), dir, .36 + .14 * r(), 1);
    const at = (t: number) => { const j = Math.min(steps - 1, Math.floor(t * steps)); return pts[j].clone().lerp(pts[j + 1], t * steps - j); };
    const heading = (t: number) => { const j = Math.min(steps - 1, Math.floor(t * steps)); return Math.atan2(pts[j + 1].x - pts[j].x, pts[j + 1].y - pts[j].y); };
    // Needles clothe the outer part of every shoot.
    const coat = Math.round((level ? 1 + length * 8 : 7) * density);
    for (let i = 0; i < coat; i++) {
      const t = (level ? .3 : .25) + (level ? .66 : .73) * r();
      const s = heading(t) + (r() - (lateral ? .25 : .5)) * 1.4;
      place(at(t).add(new Vector3(0, 0, (r() - .5) * .4)), dirOf(s), .3 + .16 * r(), r());
    }
    if (level) return;
    const n = Math.round(9 * density);
    for (let i = 0; i < n; i++) {
      const t = .03 + .9 * (i + r() * .9) / n;
      const side = lateral ? (r() < .7 ? 1 : -1) : (i % 2 ? 1 : -1);
      const env = lateral ? 1 - .6 * t : Math.sin(Math.PI * (.25 + .7 * t));
      const len = (.12 + .48 * env * (.3 + 1.1 * r())) * (lateral && side < 0 ? .65 : 1);
      branch(at(t), heading(t) + side * (.5 + .7 * r()), len, width * .45, 1);
    }
  };
  branch(new Vector3(0, 0, 0), (r() - .5) * .2 - (lateral ? .15 : 0), 1.5 + .2 * r(), .013, 0);
  return { pieces, wood };
}

function woodGeometry(wood: ReturnType<typeof growAggregate>["wood"]) {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  for (const { a, b, w0, w1 } of wood) {
    const d = b.clone().sub(a), s = new Vector3(-d.y, d.x, 0).normalize();
    const i = pos.length / 3;
    for (const [p, w] of [[a, w0], [b, w1]] as [THREE.Vector3, number][]) for (const k of [-1, 1]) {
      pos.push(p.x + s.x * w * k, p.y + s.y * w * k, p.z - .05);
      col.push(.06, .048, .04);
    }
    idx.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

// Fit an aggregate inside its tile with the limb root at the bottom.
function frameAggregate(pieces: Piece[], wood: THREE.BufferGeometry) {
  const pts: THREE.Vector3[] = [];
  for (const { tile, matrix } of pieces) {
    const [l0, r0, l1, r1, top] = tuftExtent[tile];
    const ox = ((tile % 4) + .5) * tuftSpan, oy = Math.floor(tile / 4) * tuftSpan;
    // Inset the trapezoid corners a little; needles rarely fill them.
    for (const [x, y] of [[l0 * .8, .15], [r0 * .8, .15], [l1 * .8, top * .92], [r1 * .8, top * .92], [0, top]])
      pts.push(new Vector3(ox + x * tuftSpan, oy + y * tuftSpan, 0).applyMatrix4(matrix));
  }
  const P = wood.attributes.position;
  for (let i = 0; i < P.count; i++) pts.push(new Vector3().fromBufferAttribute(P, i));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  const k = Math.min(1.15, .95 / Math.max(x1 - x0, y1 - y0));
  const fitM = new THREE.Matrix4().makeScale(k, k, k).premultiply(new THREE.Matrix4().makeTranslation(-(x0 + x1) / 2 * k, .02 - y0 * k, 0));
  const outline: number[] = [];
  for (const p of pts) { p.applyMatrix4(fitM); outline.push(p.x, p.y); }
  return { fitM, extent: fit(outline) };
}

// ---- Mip chain --------------------------------------------------------

const toLinear = new Float32Array(256).map((_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
const toSrgb = new Uint8Array(4096).map((_, i) => { const c = i / 4095; return Math.round(255 * (c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055)); });
const encode = (c: number) => toSrgb[c <= 0 ? 0 : c >= 1 ? 4095 : (c * 4095) | 0];

type Level = { w: number; h: number; data: Float32Array };

// Mean output of the runtime coverage ramp for a scaled alpha histogram.
function coverage(hist: Float64Array, total: number, k: number) {
  let s = 0;
  for (let i = 1; i < hist.length; i++) {
    if (!hist[i]) continue;
    const a = Math.min(1, (i + .5) / hist.length * k);
    s += hist[i] * clamp((a - coverLo) / (coverHi - coverLo), 0, 1);
  }
  return s / total;
}

// Scale that restores `target` coverage (Castaño's coverage-preserving mips).
export function coverageScale(hist: Float64Array, total: number, target: number) {
  let lo = .5, hi = 3;
  for (let i = 0; i < 14; i++) {
    const k = (lo + hi) / 2;
    if (coverage(hist, total, k) < target) lo = k; else hi = k;
  }
  return (lo + hi) / 2;
}

// `src` is premultiplied sRGB. Output levels carry straight colour.
export function canopyMips(src: Uint8Array, w: number, h: number) {
  let level: Level = { w, h, data: new Float32Array(w * h * 4) };
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3] / 255;
    level.data[i] = toLinear[src[i]]; level.data[i + 1] = toLinear[src[i + 1]]; level.data[i + 2] = toLinear[src[i + 2]];
    level.data[i + 3] = a;
  }
  const target: number[] = [], spread: number[] = [], mean: number[][] = [];
  const out: { data: Uint8Array; width: number; height: number }[] = [];
  for (let m = 0; ; m++) {
    const { w: W, h: H, data } = level;
    const bytes = new Uint8Array(W * H * 4);
    const tw = W / 4, th = H / 4;
    if (tw >= 4) canopyTiles.forEach(([u, v], t) => {
      const x0 = Math.round(u * W), y0 = Math.round(v * H);
      const hist = new Float64Array(128);
      let sw = 0, sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0;
      for (let y = y0; y < y0 + th; y++) for (let x = x0; x < x0 + tw; x++) {
        const i = 4 * (y * W + x), a = data[i + 3];
        if (a <= 0) continue;
        hist[Math.min(127, (a * 128) | 0)]++;
        const l = data[i + 1] / a;
        sw += a; sr += data[i]; sg += data[i + 1]; sb += data[i + 2];
        sl += l * a; sl2 += l * l * a;
      }
      if (!sw) return;
      const mu = sl / sw, sd = Math.sqrt(Math.max(0, sl2 / sw - mu * mu));
      if (m === 0) { target[t] = aggregateCover[t] = coverage(hist, tw * th, 1); spread[t] = sd; mean[t] = [sr / sw, sg / sw, sb / sw]; }
      // Ease off at the coarsest levels, where one texel spans a tuft.
      const k = m === 0 ? 1 : 1 + (coverageScale(hist, tw * th, target[t]) - 1) * (tw >= 16 ? 1 : .6);
      // Restore most of the contrast that box filtering removes.
      const gain = m === 0 || sd < 1e-5 ? 1 : clamp(spread[t] / sd, 1, 1.8) * .7 + .3;
      const [mr, mg, mb] = mean[t];
      const er = encode(mr), eg = encode(mg), eb = encode(mb);
      for (let y = y0; y < y0 + th; y++) for (let x = x0; x < x0 + tw; x++) {
        const i = 4 * (y * W + x), a = data[i + 3];
        if (a < .02) { bytes[i] = er; bytes[i + 1] = eg; bytes[i + 2] = eb; bytes[i + 3] = 0; continue; }
        const inv = 1 / a, l = data[i + 1] * inv;
        const g = gain === 1 ? inv : inv * clamp((mu + (l - mu) * gain) / Math.max(l, 1e-4), .4, 2.2);
        // Faint texels carry noisy colour; lean on the tile mean.
        const f = Math.min(1, a * 6);
        bytes[i] = encode(mr + (data[i] * g - mr) * f);
        bytes[i + 1] = encode(mg + (data[i + 1] * g - mg) * f);
        bytes[i + 2] = encode(mb + (data[i + 2] * g - mb) * f);
        bytes[i + 3] = Math.min(255, a * k * 255 + .5);
      }
    });
    else for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3], inv = a > 0 ? 1 / a : 0;
      bytes[i] = encode(data[i] * inv); bytes[i + 1] = encode(data[i + 1] * inv); bytes[i + 2] = encode(data[i + 2] * inv);
      bytes[i + 3] = Math.min(255, a * 400);
    }
    out.push({ data: bytes, width: W, height: H });
    if (W === 1 && H === 1) break;
    // Each 2 × 2 block is read before its storage can be overwritten.
    // Reuse the linear scratch pixels for every smaller level.
    const w2 = Math.max(1, W >> 1), h2 = Math.max(1, H >> 1), next = data.subarray(0, w2 * h2 * 4);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      const a = 8 * (y * W + x), b = a + 4 * W, o = 4 * (y * w2 + x);
      for (let c = 0; c < 4; c++) next[o + c] = .25 * (data[a + c] + data[a + 4 + c] + data[b + c] + data[b + 4 + c]);
    }
    level = { w: w2, h: h2, data: next };
  }
  return out;
}

// ---- Bake -------------------------------------------------------------

export function bakeCanopy(renderer: THREE.WebGLRenderer, mobile: boolean) {
  const tile = mobile ? 256 : 512, W = tile * 4, H = tile * 4;
  const geometry = tuftGeometry(mobile ? .0024 : .0017);
  const material = new THREE.ShaderMaterial({
    vertexColors: true, side: THREE.DoubleSide,
    uniforms: { shade: { value: new THREE.Vector3(1, 1, 1) }, clip: { value: new THREE.Vector4() } },
    vertexShader: "varying vec3 vC; varying vec2 vP; void main(){ vC = color; vec4 w = modelMatrix*vec4(position,1.); vP = w.xy; gl_Position = projectionMatrix*viewMatrix*w; }",
    fragmentShader: `uniform vec3 shade; uniform vec4 clip; varying vec3 vC; varying vec2 vP;
      void main(){ if (any(lessThan(vP,clip.xy)) || any(greaterThan(vP,clip.zw))) discard; gl_FragColor = vec4(vC*shade,1.); }`,
  });
  const target = new THREE.WebGLRenderTarget(W, H, { samples: 4, resolveDepthBuffer: false, colorSpace: THREE.SRGBColorSpace });
  const shade = material.uniforms.shade.value as THREE.Vector3, clip = material.uniforms.clip.value as THREE.Vector4;
  // One scene in tile units, drawn in a single pass.
  const scene = new THREE.Scene();
  const add = (g: THREE.BufferGeometry, m: THREE.Matrix4, tint: number[], box: number[]) => {
    const mesh = new THREE.Mesh(g, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(m);
    mesh.onBeforeRender = () => { shade.fromArray(tint); clip.fromArray(box); material.uniformsNeedUpdate = true; };
    scene.add(mesh);
  };
  add(geometry, new THREE.Matrix4().makeScale(1 / tuftSpan, 1 / tuftSpan, .5).setPosition(0, 2, 0), [1, 1, 1], [0, 2, 4, 4]);
  for (let i = 0; i < 8; i++) canopyExtent[i] = tuftExtent[i];

  // One geometry view per module so each can be placed on its own.
  const parts = tuftRanges.map(([start, count]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", geometry.attributes.position);
    g.setAttribute("color", geometry.attributes.color);
    g.setIndex(geometry.index);
    g.setDrawRange(start, count);
    return g;
  });
  const owned: THREE.BufferGeometry[] = [];
  for (let i = 0; i < aggregateCount; i++) {
    const { pieces, wood } = growAggregate(i);
    const stems = woodGeometry(wood);
    owned.push(stems);
    const { fitM, extent } = frameAggregate(pieces, stems);
    canopyExtent[8 + i] = extent;
    const x = i % 4, y = Math.floor(i / 4), box = [x + .004, y + .004, x + .996, y + .996];
    const place = new THREE.Matrix4().makeTranslation(x + .5, y, 0).multiply(fitM);
    add(stems, place, [1, 1, 1], box);
    for (const p of pieces) add(parts[p.tile], new THREE.Matrix4().multiplyMatrices(place, p.matrix), p.shade, box);
  }
  const prior = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(scene, new THREE.OrthographicCamera(0, 4, 4, 0, -4, 4));
  const pixels = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(target, 0, 0, W, H, pixels);
  renderer.setRenderTarget(prior);
  renderer.setClearColor(clear, alpha);
  for (const g of [...parts, ...owned]) g.dispose();
  geometry.dispose(); material.dispose(); target.dispose();

  const mips = canopyMips(pixels, W, H);
  const texture = new THREE.DataTexture(mips[0].data, W, H, THREE.RGBAFormat);
  texture.mipmaps = mips as unknown as THREE.CompressedTextureMipmap[];
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = mobile ? 1 : 4;
  texture.needsUpdate = true;
  renderer.initTexture(texture);
  // The immutable needle atlas is sampled only on the GPU from here.
  if (mobile) {
    texture.image.data = null;
    texture.mipmaps = [];
  }
  return { colour: texture as THREE.Texture, dispose() { texture.dispose(); } };
}
