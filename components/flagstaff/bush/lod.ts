import * as THREE from "three";
import { shadowPixel } from "../shadow-grid";
import { bushBlend, bushMaterial } from "./lead-material";
import { BUSH_SURFACE, I } from "./lead-types";
import type { BushContext, BushRenderer, BushSet, Pixels, Shader } from "./lead-types";
import { bakeAtlas, type Level } from "./lod-bake";
import { BUDGET, fragment, fragmentPars, INST_PER_ROW, INST_W, keepUnder, LOD, place, pressed, VIEWS, vertexPars } from "./lod-glsl";
import { readLook } from "./lod-look";
import { CHUNK, DATA_W, packAll, PRIM, type Run } from "./lod-pack";
import { skeleton } from "./lod-skeleton";

// Every bush is drawn by one lit program in one draw:
//   near  stems as ribbons shaded like cylinders, shared twig sprays
//         and leaves as cards, thinned continuously with distance
//   mid   on bare crowns the pruned twigs pass to the impostor while
//         the main limbs stay ribbons
//   far   one of several baked views on tightly fitted bands

const STEP = 1, TURN = .06;
const MAX_PLANTS = 4096, MAX_CHUNKS = 12000, MAX_CAST = 2048, MAX_DEPTH = 3000;

function mipTexture(levels: Level[]) {
  const t = new THREE.DataTexture(levels[0].data, levels[0].width, levels[0].height, THREE.RGFormat);
  t.internalFormat = "RG8";
  t.mipmaps = levels as unknown as THREE.CompressedTextureMipmap[];
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.anisotropy = 2; t.needsUpdate = true;
  return t;
}
function image(p: Pixels | undefined, srgb: boolean) {
  const src = p && p.width && p.height ? p : { width: 1, height: 1, data: new Uint8Array([128, 128, 200, 255]) };
  const t = new THREE.DataTexture(src.data, src.width, src.height, THREE.RGBAFormat);
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
function layers(list: Pixels[], size: number, srgb: boolean) {
  const n = Math.max(1, list.length), S = list.length ? size : 1, data = new Uint8Array(S * S * 4 * n).fill(128);
  list.forEach((p, i) => data.set(p.data.subarray(0, S * S * 4), i * S * S * 4));
  const t = new THREE.DataArrayTexture(data, S, S, n);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
function table(data: Float32Array, w: number, h: number) {
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}

// Larger plants keep detail further out.
export const lodScale = (height: number) => Math.min(1.35, Math.max(.75, .72 + .13 * height));
const smooth = THREE.MathUtils.smoothstep;
const endOf = (hybrid: boolean) => hybrid ? LOD.limbEnd : LOD.farTo;

// The pure part of bushLod, which may run in a worker.
export function bakeLod({ library, materials, shading }: Pick<BushContext, "library" | "materials" | "shading">) {
  const t0 = performance.now();
  const look = readLook(materials);
  const trs = library.plants.map(p => shading.transfer(p));
  const t1 = performance.now();
  const modules = library.modules ?? [];
  const sks = library.plants.map((p, i) => skeleton(p, look, trs[i], BUDGET, modules));
  const atlas = bakeAtlas(sks, trs, look, VIEWS, modules);
  const t2 = performance.now();
  const packed = packAll(sks, trs, look, atlas);
  const t3 = performance.now();
  return { atlas, packed, t0, t1, t2, t3 };
}

export function bushLod(ctx: BushContext, baked?: ReturnType<typeof bakeLod>): BushRenderer {
  const { world, materials, grounding, range } = ctx;
  const { atlas, packed, t0, t1, t2, t3 } = baked ?? bakeLod(ctx);

  const dataTex = table(packed.data, DATA_W, packed.rows);
  const inst = new Float32Array(MAX_PLANTS * INST_W * 4);
  const instTex = table(inst, INST_PER_ROW * INST_W, MAX_PLANTS / INST_PER_ROW);
  const atlasTex = mipTexture(atlas.colour);
  const spriteTex = image(materials.sprites?.albedo, true), spriteN = image(materials.sprites?.normal, false);
  const barkTex = layers(materials.bark?.albedo ?? [], materials.bark?.size ?? 1, true);
  const barkN = layers(materials.bark?.normal ?? [], materials.bark?.size ?? 1, false);

  const view = new THREE.Vector4(2 / 900, packed.spriteBase, packed.barkBase, packed.sprayBase);
  const tune = new THREE.Vector4(1, .55, 0, 1), tune2 = new THREE.Vector4(1, 1, 1, 1);
  const uniforms = {
    lodData: { value: dataTex }, lodInst: { value: instTex }, lodView: { value: view }, lodTune: { value: tune }, lodTune2: { value: tune2 },
    lodAtlas: { value: atlasTex }, lodSprite: { value: spriteTex }, lodSpriteN: { value: spriteN },
    lodBark: { value: barkTex }, lodBarkN: { value: barkN },
  };
  const body = place(range, false);

  const material = bushMaterial(ctx, {
    key: "lod6", params: { ...bushBlend }, uniforms, cutoff: .01, shadowLift: 0, vertexSurface: true,
    vertexPars,
    vertex: `${body}
      if (lodShown) {
        bushWorld = lodOut; bushNormal = lodN; bushTransfer = lodT;
        bushVertex = BushVertex(lodTan, lodAgg, vLodE.w, lodTrans, vLodE.x, vLodE.z, vLodD.w, vLodG.x, vLodG.y, vLodG.z);
        mvPosition = viewMatrix * vec4(lodOut, 1.);
        gl_Position = projectionMatrix * mvPosition;
      } else bushWorld = cameraPosition + vec3(0., -1., 0.);`,
    fragmentPars, fragment,
  });
  // Clear each plant's own caster by its size.
  const inner = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    inner.call(this, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace("#include <shadowmap_vertex>", `#include <shadowmap_vertex>
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
vDirectionalShadowCoord[0].z -= lodLift / 369.5;
#endif`);
  };

  const common = "#include <common>\nuniform vec3 bushSunDir;\nuniform vec3 bushEye;\nuniform float bushWind;\nuniform float bushWet;\n";
  const shared = { ...grounding.uniforms, bushSunDir: { value: world.sunDirection }, bushEye: { value: world.camera.position },
    bushWind: world.windTime, bushWet: world.wetness };

  // Depth of the solid parts, for grass behind, haze and motion blur.
  const solid = new THREE.ShaderMaterial({
    uniforms: { ...shared, ...uniforms }, side: THREE.DoubleSide, forceSinglePass: true,
    transparent: true, colorWrite: false, depthWrite: true,
    vertexShader: `${common}${grounding.vertexPars}\n${vertexPars}\nvarying vec3 vLodW;
      void main() {${body}
      vLodW = lodOut;
      if (lodShown) gl_Position = projectionMatrix * viewMatrix * vec4(lodOut, 1.); }`,
    fragmentShader: `${common}${BUSH_SURFACE}\n${grounding.pars}\n${fragmentPars}\nvarying vec3 vLodW;
      void main() {
        float k = vLodA.w, a;
        if (k < .5) a = lodStem(vLodA.x, vLodF.x);
        else if (k < 1.25) a = texture2D(lodSprite, vLodA.xy).a;
        else if (k < 1.75) a = 0.;
        else a = textureLod(lodAtlas, vLodA.xy, k < 2.5 ? 1. : 0.).r;
        a = lodCover(a, vLodA.z);
        if (a < .55) discard;
        if (vLodD.w < .7 || vLodG.x >= .05) {
          bushSurface = BushSurface(vLodB.rgb, vec3(0., 0., 1.), normalize(vLodD.xyz + vec3(0., 1e-5, 0.)), vLodC,
            .8, 0., .5, 1., vLodB.a, a, vLodD.w, vLodG.x, vLodG.y, vLodG.z, vLodE.w);
          bushGround(bushSurface, vLodW);
          if (bushSurface.coverage < .55) discard;
        }
        gl_FragColor = vec4(0.);
      }`,
  });

  const depth = new THREE.MeshDepthMaterial();
  depth.customProgramCacheKey = () => "bush-lod-shadow3/" + grounding.key;
  depth.onBeforeCompile = (sh: Shader) => {
    Object.assign(sh.uniforms, shared, uniforms, { shadowPhase: { value: world.shadowPhase ?? new THREE.Vector2() } });
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", () => `${common}${grounding.vertexPars}\n${vertexPars}`)
      .replace("#include <project_vertex>", () => `${place(range, true)}
        vec4 mvPosition = viewMatrix * vec4(lodOut, 1.);
        if (lodShown) gl_Position = projectionMatrix * mvPosition;`);
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", () => "#include <common>\n" + fragmentPars + "uniform vec2 shadowPhase;\n").replace("#include <map_fragment>", `
      float fine = texture2D(lodAtlas, vLodA.xy, 1.).r, soft = texture2D(lodAtlas, vLodA.xy, 3.).r;
      float a = mix(fine, soft, mix(.3, .7, smoothstep(.3, 4., vLodD.w)));
      float shade = .95 * (1. - exp(-mix(5., 3.5, vLodE.w) * a)) * vLodA.z;
      float n = fract(52.9829189 * fract(dot(${shadowPixel(false)}, vec2(.06711056, .00583715))));
      if (shade <= fract(n + .3 * vLodG.z)) discard;`);
  };

  const pos: number[] = [], idx: number[] = [];
  for (let q = 0; q < CHUNK; q++) {
    pos.push(0, 0, q, 1, 0, q, 0, 1, q, 1, 1, q);
    idx.push(4 * q, 4 * q + 1, 4 * q + 2, 4 * q + 2, 4 * q + 1, 4 * q + 3);
  }
  const position = new THREE.Float32BufferAttribute(pos, 3);
  const normal = new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3);
  const index = new THREE.Uint16BufferAttribute(idx, 1);
  const batch = (cap: number, mat: THREE.Material, name: string, order: number) => {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", position); g.setAttribute("normal", normal); g.setIndex(index);
    const store = new Float32Array(cap * 4);
    const attr = new THREE.InstancedBufferAttribute(store, 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("lodChunk", attr);
    g.instanceCount = 0;
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = name; mesh.frustumCulled = false; mesh.renderOrder = order; mesh.matrixAutoUpdate = false;
    world.scene.add(mesh);
    return { g, store, attr, mesh, cap, n: 0 };
  };
  type Batch = ReturnType<typeof batch>;
  const main = batch(MAX_CHUNKS, material, "Bushes", -1.1);
  main.mesh.receiveShadow = true;
  const core = batch(MAX_DEPTH, solid, "Bushes depth", -1.05);
  const hidden = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
  const caster = batch(MAX_CAST, hidden, "Bushes shadow", 0);
  caster.mesh.castShadow = true; caster.mesh.customDepthMaterial = depth;
  caster.mesh.onBeforeRender = () => { caster.g.instanceCount = 0; };
  caster.mesh.onAfterRender = () => { caster.g.instanceCount = caster.n; };
  caster.mesh.onBeforeShadow = () => { caster.g.instanceCount = caster.n; };

  const size = new THREE.Vector4();
  main.mesh.onBeforeRender = (renderer) => {
    renderer.getCurrentViewport(size);
    if (size.w > 0) view.x = 2 / size.w;
  };

  const flush = (b: Batch) => {
    b.g.instanceCount = b.n; b.mesh.visible = b.n > 0;
    if (b.n) { b.attr.clearUpdateRanges(); b.attr.addUpdateRange(0, b.n * 4); b.attr.needsUpdate = true; }
  };
  const push = (b: Batch, slot: number, first: number, count: number, mode: number) => {
    if (b.n >= b.cap) return;
    const o = 4 * b.n++; b.store[o] = slot; b.store[o + 1] = first; b.store[o + 2] = count; b.store[o + 3] = mode;
  };

  // Pending chunks, bucket sorted back to front.
  const pend = new Float32Array(MAX_CHUNKS * 4), bin = new Uint16Array(MAX_CHUNKS);
  const BINS = 2048, bins = new Int32Array(BINS + 1);
  let np = 0, quads = 0;
  const queue = (slot: number, first: number, count: number, mode: number, d: number) => {
    if (np >= MAX_CHUNKS) return;
    const o = 4 * np; pend[o] = slot; pend[o + 1] = first; pend[o + 2] = count; pend[o + 3] = mode;
    const b = BINS - 1 - Math.min(BINS - 1, Math.max(0, Math.floor(Math.sqrt(d / (range + 10)) * BINS)));
    bin[np++] = b; bins[b + 1]++; quads += count;
  };

  const stats = { plants: 0, near: 0, chunks: 0, quads: 0, casters: 0, pressure: 1, load: 0, transferMs: Math.round(t1 - t0), bakeMs: Math.round(t2 - t1),
    packMs: Math.round(t3 - t2), atlas: [atlas.width, atlas.height], dataMB: +(packed.data.byteLength / 1048576).toFixed(1) };
  const api = { stats, tune, tune2, view, main: main.mesh, core: core.mesh, caster: caster.mesh, packed, atlas,
    rebuild: (s: BushSet) => { if (api.last) { target = pressure(s); if (api.snap) tune2.x = target; select(s); } }, snap: false, last: null as BushSet | null, off: false, nodepth: false, nocast: false, solo: null as number[] | null, budget: LOD.quads };

  // In dense thickets every plant hands over a little sooner. The
  // scale eases between rebuilds so nothing jumps.
  let target = 1, floor = 1, ceil = 1, clock = performance.now();
  const cand = new Float32Array(2 * 1024), who = new Int32Array(1024);

  // Horizontal view wedge, widened by what the eye may turn before
  // the next selection.
  const chosen = new THREE.Vector3(), look3 = new THREE.Vector3();
  let fx = 0, fz = 1, hc = 0, hs = 1, fov = 0;
  function aim() {
    chosen.copy(world.camera.position);
    world.camera.getWorldDirection(look3);
    const l = Math.hypot(look3.x, look3.z) || 1;
    fx = look3.x / l; fz = look3.z / l;
    fov = world.camera.projectionMatrix.elements[0];
    const half = Math.min(1.5, Math.atan(1 / Math.max(.3, fov)) + TURN + .03);
    hc = Math.cos(half); hs = Math.sin(half);
  }
  const inside = (dx: number, dz: number, r: number) => Math.abs(dx * fz - dz * fx) * hc - (dx * fx + dz * fz) * hs < r;
  // Primitives of a run that survive at `limit`.
  const alive = (r: Run, limit: number) => {
    let lo = 0, hi = r.count;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (r.ranks[mid] < limit) lo = mid + 1; else hi = mid; }
    return lo;
  };

  function pressure(set: BushSet) {
    aim();
    let n = 0;
    for (let i = 0; i < set.count && n < 1024; i++) {
      if (set.dist[i] > LOD.limbEnd * 1.35 + 6) continue;
      const c = set.cells[i], k = set.offsets[i], id = c[k + I.plant] | 0, P = packed.plants[id];
      if (!P) continue;
      const dx = c[k] - chosen.x, dz = c[k + 2] - chosen.z, d = Math.sqrt(dx * dx + dz * dz), l = d / lodScale(P.height * c[k + I.sy]);
      if (l >= endOf(P.hybrid) || (!set.all && !inside(dx, dz, P.radius * c[k + I.sx] + .5))) continue;
      cand[2 * n] = l; cand[2 * n + 1] = LOD.fill * c[k + I.sx] * c[k + I.sy] / (d * d + 30); who[n++] = id;
    }
    const load = (p: number) => {
      let q = 0;
      for (let i = 0; i < n; i++) {
        const P = packed.plants[who[i]];
        if (!P.hybrid && pressed(cand[2 * i], p) >= LOD.farTo) continue;
        const keep = keepUnder(cand[2 * i], p, P.hybrid);
        if (keep <= 0) continue;
        for (const r of P.runs) { const a = alive(r, keep); q += a + r.cost[a] * cand[2 * i + 1]; }
      }
      return q;
    };
    stats.load = Math.round(load(1)); if (load(1) <= api.budget) return 1;
    let lo = 1, hi = LOD.most;
    if (load(hi) > api.budget) return hi;
    for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2; if (load(mid) > api.budget) lo = mid; else hi = mid; }
    return hi;
  }

  function rebuild(set: BushSet) {
    api.last = set;
    target = pressure(set);
    if (set.cut) tune2.x = target;
    select(set);
  }

  // Selection follows the eye more closely than gathering does, so
  // little hidden geometry is submitted.
  function select(set: BushSet) {
    floor = Math.min(tune2.x, target); ceil = Math.max(tune2.x, target);
    aim();
    const { x: ex, y: ey, z: ez } = chosen, m = STEP + .3;
    np = 0; quads = 0; bins.fill(0); core.n = 0; caster.n = 0;
    let slot = 0, near = 0;
    const sun = world.sunDirection, flat = Math.hypot(sun.x, sun.z) || 1;
    for (let i = 0; i < set.count && slot < MAX_PLANTS; i++) {
      const c = set.cells[i], k = set.offsets[i];
      if (api.solo && Math.abs(c[k] - api.solo[0]) + Math.abs(c[k + 2] - api.solo[1]) > .01) continue;
      const P = packed.plants[c[k + I.plant] | 0];
      if (!P) continue;
      const x = c[k], y = c[k + 1], z = c[k + 2], dx = x - ex, dz = z - ez, d = Math.sqrt(dx * dx + dz * dz);
      const sx = c[k + I.sx], sy = c[k + I.sy], H = P.height * sy, R = P.radius * sx;
      const dn = Math.max(0, d - m);
      if (dn > range * (.6 + .4 * c[k + I.reach])) continue;
      const left = 1 - (1 - LOD.thinKeep) * smooth(dn, LOD.thinFrom, range * .8);
      if (c[k + I.rank] > left * (1 + LOD.thinFade)) continue;
      const along = dx * fx + dz * fz;
      const seen = set.all || inside(dx, dz, R + m);
      let casts = dn < LOD.castFar && H > .3;
      if (casts && !seen) {
        // Keep off-screen casters whose shadow can reach the view.
        const reach = Math.min(30, H * flat / Math.max(sun.y, .12));
        const ta = along - (sun.x * fx + sun.z * fz) / flat * reach;
        casts = Math.max(along, ta) > -6;
      }
      if (!seen && !casts) continue;

      const yaw = c[k + I.yaw], cs = Math.cos(yaw), sn = Math.sin(yaw), mir = c[k + I.mirror] < 0 ? -1 : 1;
      const sc = lodScale(H);
      const o = slot * INST_W * 4;
      inst[o] = x; inst[o + 1] = y; inst[o + 2] = z; inst[o + 3] = sc;
      inst[o + 4] = cs; inst[o + 5] = sn; inst[o + 6] = sx * mir; inst[o + 7] = sy;
      inst[o + 8] = c[k + I.leanX]; inst[o + 9] = c[k + I.leanZ]; inst[o + 10] = c[k + I.gx]; inst[o + 11] = c[k + I.gz];
      inst[o + 12] = c[k + I.r]; inst[o + 13] = c[k + I.g]; inst[o + 14] = c[k + I.b]; inst[o + 15] = c[k + I.seed];
      inst[o + 16] = c[k + I.snow]; inst[o + 17] = c[k + I.shade]; inst[o + 18] = c[k + I.rank]; inst[o + 19] = c[k + I.reach];
      inst[o + 20] = H; inst[o + 21] = R; inst[o + 22] = P.gain; inst[o + 23] = P.hybrid ? 1 : 0;
      const me = slot++;
      if (casts) push(caster, me, P.view, CHUNK, 3);
      if (!seen) continue;

      const l0 = pressed(dn / sc, P.hybrid ? 1 + (floor - 1) * .4 : floor) + tune.z, l1 = pressed((d + m) / sc, ceil) + tune.z;
      const dc = Math.hypot(d, y + H * .5 - ey);
      if (l1 > (P.hybrid ? LOD.pruneFrom : LOD.farFrom)) {
        // A second view is needed only if the eye can cross a boundary
        // before the next rebuild.
        const lx = (-dx * cs + dz * sn) * mir, lz = -dx * sn - dz * cs;
        const ang = (Math.atan2(lx, lz) / (2 * Math.PI) + 1) * VIEWS, fr = ang - Math.floor(ang);
        const swing = set.all ? 1 : Math.asin(Math.min(1, m / Math.max(d, 1e-3))) / (2 * Math.PI) * VIEWS;
        if (d < 50 && Math.abs(fr - .5) < LOD.blend + swing) { queue(me, P.view, CHUNK, 1, dc); queue(me, P.view, CHUNK, 2, dc); }
        else queue(me, P.view, CHUNK, 3, dc);
        if (P.leafiness > .5 && d < 24) push(core, me, P.view, CHUNK, 3);
      }
      if (l0 >= endOf(P.hybrid)) continue;
      if (l0 < LOD.farTo) near++;
      const emit = (r: Run, limit: number, solidN: number) => {
        if (!r.count) return;
        const lx = r.c[0] * sx * mir, lz = r.c[2] * sx, gx = dx + lx * cs + lz * sn, gz = dz + lz * cs - lx * sn;
        if (!set.all && !inside(gx, gz, r.reach * sx + m)) return;
        const e = Math.hypot(gx, y + r.c[1] * sy - ey, gz), live = alive(r, limit);
        for (let q = 0; q * CHUNK < live; q++) {
          const n = Math.min(CHUNK, live - q * CHUNK), at = r.first + q * CHUNK * PRIM;
          // Limbs lie over the impostor that fills in around them.
          queue(me, at, n, 0, P.hybrid ? e - R * .5 : e);
          if (q < solidN) push(core, me, at, n, 0);
        }
      };
      const keep = keepUnder(dn / sc, floor, P.hybrid, tune.z);
      for (const r of P.runs) emit(r, keep, d < 10 ? r.solid : 0);
      if (l0 < LOD.extraTo) emit(P.extra, 9, 0);
      if (c[k + I.snow] > .15) emit(P.snow, 9, 0);
    }
    for (let b = 0; b < BINS; b++) bins[b + 1] += bins[b];
    for (let i = 0; i < np; i++) {
      const o = 4 * bins[bin[i]]++, s = 4 * i;
      main.store[o] = pend[s]; main.store[o + 1] = pend[s + 1]; main.store[o + 2] = pend[s + 2]; main.store[o + 3] = pend[s + 3];
    }
    main.n = np;
    if (api.off) main.n = core.n = caster.n = 0;
    if (api.nodepth) core.n = 0;
    if (api.nocast) caster.n = 0;
    if (slot) instTex.needsUpdate = true;
    flush(main); flush(core); flush(caster);
    Object.assign(stats, { plants: slot, near, chunks: np, quads, casters: caster.n, pressure: +target.toFixed(2) });
  }
  (globalThis as { __bushLod?: unknown }).__bushLod = api;

  return {
    rebuild,
    update(_s, _rear, cut) {
      const now = performance.now(), dt = Math.min(.1, (now - clock) / 1000);
      clock = now;
      const set = api.last;
      if (!set) return;
      if (cut && target !== tune2.x) { tune2.x = target; select(set); return; }
      const gap = target - tune2.x;
      if (gap) tune2.x = Math.min(ceil, Math.max(floor, tune2.x + Math.sign(gap) * Math.min(Math.abs(gap), .5 * dt)));
      const cam = world.camera;
      cam.getWorldDirection(look3);
      const l = Math.hypot(look3.x, look3.z) || 1;
      if (Math.hypot(cam.position.x - chosen.x, cam.position.z - chosen.z) > STEP) { target = pressure(set); select(set); }
      else if ((!set.all && (look3.x * fx + look3.z * fz) / l < Math.cos(TURN)) || Math.abs(cam.projectionMatrix.elements[0] - fov) > .02 * fov
        || (gap && tune2.x === target)) select(set);
    },
    dispose() {
      for (const b of [main, core, caster]) { world.scene.remove(b.mesh); b.g.dispose(); }
      for (const r of [material, solid, depth, hidden, dataTex, instTex, atlasTex, spriteTex, spriteN, barkTex, barkN]) r.dispose();
    },
  };
}
