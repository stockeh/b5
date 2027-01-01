import * as THREE from "three";
import { ACROSS, bakePlants, FIT, SEAT } from "./undergrowth-bake";
import { growPlants, SEG, variants } from "./undergrowth-growth";
import { FIRST_GRASS, RECORD } from "./undergrowth-habitat";
import type { World } from "./world";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// Near the eye each shrub is drawn as three clusters of its own stems,
// each standing at its true depth. Further off one card photographed
// from the same side takes over. A plant turns that side toward the
// viewer while it is still far away and holds it once approached, so
// the clusters line up with the card through the handoff. Both read
// the same baked visibility, so the light holds too.

// Handoff band in metres for a shrub of ordinary height.
const NEAR = 9, FAR = 18;
const glf = (v: number) => v.toFixed(3);
const reachOf = (height: number) => THREE.MathUtils.clamp(.75 + .12 * height, .9, 1.35);

// Bark albedo per species in linear light, and the habitat's own
// red and green, whose variation per plant carries over.
const woods: number[][] = [
  [.135, .094, .072], [.132, .112, .097], [.148, .094, .066], [.132, .106, .091], [.135, .094, .075], [.138, .107, .090],
];
const habitatBark = [[.135, .092], [.135, .115], [.14, .09], [.135, .108], [.135, .092], [.140, .108]];

const varyings = /* glsl */ `
  varying vec4 vShUv;    // atlas uv, across, plant height
  varying vec4 vShTint;  // albedo, weight
  varying vec4 vShAmb;   // sky occlusion, ground light, snow, height above ground
  varying vec4 vShMisc;  // seed, cover, spread of the feet, size
`;
const litVaryings = /* glsl */ `
  varying vec4 vShSh;    // visibility transfer in view space
  varying vec4 vShSun;   // sun body, twig glow, leaf glow, side facing the sun
  varying vec2 vShMore;  // sun bounce off the ground, sharpening
`;

export function growShrubs() {
  return growPlants();
}

// The first plant of each species, in the layout the shadow atlas reads.
export function shrubCasters(grown: ReturnType<typeof growShrubs>) {
  return grown.first.map(i => {
    const s = grown.plants[i].seg, out: number[] = [];
    for (let o = 0; o < s.length; o += SEG) for (let c = 0; c < 10; c++) out.push(s[o + c]);
    return out;
  });
}

export function shrubs(world: World, grown: ReturnType<typeof growShrubs>, range: number, brush: { full: number; keep: number; fade: number }) {
  const { scene, camera } = world;
  const { plants, first } = grown;
  const atlas = bakePlants(plants);
  const heights = plants.map(p => p.height);
  // The skeletons have served their purpose.
  plants.length = 0;

  // One row of the table per card: its placement, then every vertex.
  const PER = ACROSS * 2, VERTS = FIT * PER, HEAD = 4, W = HEAD + VERTS * 2;
  const table = new Float32Array(W * atlas.cards.length * 4);
  atlas.plants.forEach((ids, t) => {
    for (const id of [...ids.near, ids.far]) {
      const c = atlas.cards[id], o = id * W * 4;
      table.set([c.x / atlas.width, c.y / atlas.height, c.w / atlas.width, c.h / atlas.height,
        c.x0, c.y0, c.x1, c.y1, c.ax, c.ay, c.az, c.radius, heights[t], c.collar, c.h / (c.y1 - c.y0), 0], o);
      for (let v = 0; v < VERTS; v++) {
        const b = Math.floor(v / PER), r = Math.floor(v / ACROSS) % 2, i = v % ACROSS, e = c.bands[b];
        const q = o + (HEAD + v * 2) * 4;
        table[q] = e[r * 2] + (e[r * 2 + 1] - e[r * 2]) * i / (ACROSS - 1);
        table[q + 1] = (b + r) / FIT;
        table.set(c.light[v], q + 4);
      }
    }
  });
  const tableTex = new THREE.DataTexture(table, W, atlas.cards.length, THREE.RGBAFormat, THREE.FloatType);
  tableTex.needsUpdate = true;

  const map = new THREE.DataTexture(atlas.levels[0].data, atlas.width, atlas.height, THREE.RGBAFormat);
  map.mipmaps = atlas.levels as unknown as THREE.CompressedTextureMipmap[];
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const uniforms = {
    shTable: { value: tableTex },
    shEye: { value: camera.position },
    shSunDir: { value: world.sunDirection },
    shWind: world.windTime,
    shWet: world.wetness,
  };

  const vertexPars = /* glsl */ `
    attribute vec4 shE0; // ground slope xz, scale xz, scale y
    uniform highp sampler2D shTable;
    uniform vec3 shEye;
    uniform vec3 shSunDir;
    uniform float shWind;
    ${varyings}`;
  const place = /* glsl */ `
      vec4 A = instanceMatrix[0], B = instanceMatrix[1], C = instanceMatrix[2], D = instanceMatrix[3];
      float dist = distance(shEye.xz, A.xz);
      float end = ${glf(range)} * (.6 + .4 * D.y);
      float cover = 1. - smoothstep(end * .72, end, dist);
      float left = mix(1., ${glf(brush.keep)}, smoothstep(${glf(brush.full)}, ${glf(range * .8)}, dist));
      float thin = saturate((left * ${glf(1 + brush.fade)} - D.x) / ${glf(brush.fade)});
      cover *= thin * thin * (3. - 2. * thin) * smoothstep(1.2, 3.2, dist);
      float lod = saturate((dist / B.w - ${glf(NEAR)}) / ${glf(FAR - NEAR)});
      bool far = C.w < 0.;
      float hand = smoothstep(.3, 1., lod);
      float weight = far ? hand : 1. - hand;

      int id = int(A.w + .5), vi = ${HEAD} + 2 * int(position.z + .5);
      vec4 rect = texelFetch(shTable, ivec2(0, id), 0), ext = texelFetch(shTable, ivec2(1, id), 0);
      vec4 anc = texelFetch(shTable, ivec2(2, id), 0), dim = texelFetch(shTable, ivec2(3, id), 0);
      vec2 uv = texelFetch(shTable, ivec2(vi, id), 0).xy;
      vec4 sh = texelFetch(shTable, ivec2(vi + 1, id), 0);

      // The plant's own frame, and the frame facing this camera.
      vec2 f0 = B.xy, r0 = vec2(f0.y, -f0.x) * B.z;
      vec2 toEye = cameraPosition.xz - A.xz;
      float run = max(length(toEye), .5);
      vec2 f = toEye / max(length(toEye), 1e-3), r = vec2(f.y, -f.x);
      float sx = shE0.z * min(1.15, inversesqrt(left)), sy = shE0.w;
      // Clusters settle onto the shared plane as the card takes over.
      float deep = 1. - smoothstep(0., .8, lod);
      float lx = mix(ext.x, ext.z, uv.x), ly = mix(ext.y, ext.w, uv.y);
      vec2 off = (r0 * anc.x + f0 * anc.z) * sx * deep + r * ((lx + anc.x * (1. - deep)) * B.z * sx);
      float up = ly * sy;
      // Stems leave the slope where they stand; crowns level out.
      float hold = 1. - .55 * smoothstep(${glf(SEAT)} * sy, ${glf(SEAT)} * sy + 1.6, up);
      vec3 P = A.xyz + vec3(off.x, up + dot(shE0.xy, off) * hold, off.y);
      float gust = sin(dot(A.xz, vec2(.84, .47)) - 1.65 * shWind) * smoothstep(0., 1., shWind);
      float rise = saturate(ly / dim.x);
      P.xz += vec2(.015, .0085) * gust * rise * rise * sy;

      vec4 mvPosition = viewMatrix * vec4(P, 1.);
      bool shown = weight * cover >= .01;
      gl_Position = shown ? projectionMatrix * mvPosition : vec4(2., 2., 2., 1.);
      float meet = (cameraPosition.y - A.y) / run - dot(shE0.xy, f);
      float pull = clamp(.14 / max(meet, .12) + .2, .4, 1.1) * (1. - smoothstep(.8, 1.8, up));
      if (shown && pull > 0.) {
        vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1. - min(.25, pull / max(-mvPosition.z, .1))), 1.);
        gl_Position.z = nearer.z / nearer.w * gl_Position.w;
      }
      vShUv = vec4(rect.xy + rect.zw * uv, (anc.x + lx) * sx, ly);
      vShTint = vec4(C.rgb, weight);
      // Sky seen from here, and light off the ground, snow above all.
      float sky = saturate((sh.w + .67 * sh.y - .15) / .7);
      float under = saturate(sh.w - .67 * sh.y) * (.25 + .75 * exp(-max(up, 0.) * 1.2)) * mix(.1, 1., D.z);
      vShAmb = vec4(mix(.4, .92, sky), under, D.z, up);
      float spread = clamp((.1 + dim.y * sx) * clamp(meet, .25, .55) * 1.3, .1, .3) * (1. - .65 * deep);
      // A negative seed marks the single card, drawn a little fuller to
      // match the clusters it replaces.
      vShMisc = vec4((1. + D.w * 37.) * (far ? -1. : 1.), cover, spread, clamp(sy, .65, 1.4));
`;
  const light = /* glsl */ `
      // Visibility turns with the drawn plant.
      vec2 shx = r * (sh.x * B.z) + f * sh.z;
      vec3 shw = vec3(shx.x, sh.y, shx.y);
      vec2 rad = (r * ((anc.x + lx) * B.z) + f * (anc.z + .35 * anc.w)) / max(anc.w, .3);
      vec3 N = normalize(vec3(rad.x, rise * 1.2 - .3, rad.y));
      vNormal = normalize(mat3(viewMatrix) * N);
      vShSh = vec4(mat3(viewMatrix) * shw, sh.w);
      // The sun's response varies slowly across a plant, so it is
      // worked out here and only textured per pixel.
      vec3 Ls = normalize(shSunDir);
      float open = smoothstep(.15, .9, saturate(sh.w + 1.3 * dot(shw, Ls)));
      float toward = dot(normalize(cameraPosition - P), Ls), back = saturate(-toward), b2 = back * back;
      vShSun = vec4((.07 + .52 * saturate(dot(N, Ls) * .7 + .3)) * mix(.35, 1.3, open),
        (.05 * b2 + .4 * b2 * back) * mix(.7, 1.4, open),
        (.05 + .6 * b2) * mix(.3, 1.1, open),
        saturate(toward * 2. + .5));
      // Texels per pixel on a screen about a thousand pixels tall.
      float texels = dim.z / sy * max(-mvPosition.z, .1) / (500. * projectionMatrix[1][1]);
      vShMore = vec2(saturate(Ls.y) * under * .4, .6 * (1. - smoothstep(.3, .9, texels)));
`;
  const coverage = /* glsl */ `
    float shCover(float t) {
      float u = 1. - min(t, .999);
      return smoothstep(.05, .95, 1. - u * sqrt(u) * mix(1., sqrt(sqrt(u)), vShMisc.x < 0. ? 1. : 0.));
    }
    float shWave(float x) { return sin(x) * .6 + sin(x * 2.31 + 1.7) * .4; }
    // Where each stem leaves the ground. Returns how open the foot is.
    float shFooting(float stand, float soft, inout float a) {
      if (vShUv.w >= ${glf(SEAT + .3)}) return 1.;
      float snow = vShAmb.z, size = vShMisc.w, x = vShUv.z, seed = abs(vShMisc.x);
      // Foremost stems emerge lower on screen than those behind.
      float line = -.08 + .04 * snow * size + vShMisc.z * (1. - stand);
      float lumps = shWave(x * 7. / size + seed) * .7 + shWave(x * 16. / size + seed * 1.3) * .3;
      float collar = .5 + .5 * shWave(stand * 19. + seed * 2.1);
      line += snow * size * (.03 + .08 * (lumps + .3) + .06 * collar) + (1. - snow) * .05 * size * (lumps + .6);
      float above = vShAmb.w - min(line, .4 * size);
      a *= smoothstep(-soft, soft, above);
      return smoothstep(-.02, .3 * size, above);
    }
`;

  const material = new THREE.MeshLambertMaterial({
    map, side: THREE.DoubleSide, forceSinglePass: true, transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  material.name = "Shrubs";
  material.userData.foliageTaps = 2;
  material.customProgramCacheKey = () => "undergrowth-brush";
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = vertexPars + litVaryings + shader.vertexShader
      .replace("#include <project_vertex>", place + light)
      .replace("#include <worldpos_vertex>", `
      #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
      vec4 worldPosition = vec4(P + vec3(0., .2, 0.), 1.);
      #endif`).replace("#include <shadowmap_vertex>", `
      #include <shadowmap_vertex>
      #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
        // Clear the plant's own sun-facing caster.
        vDirectionalShadowCoord[0].z -= max(1.6, .4 + .8 * anc.w * sx) / 369.5;
      #endif`);

    shader.fragmentShader = varyings + litVaryings + "uniform float shWet;\n" + coverage + shader.fragmentShader
      .replace("#include <lights_lambert_pars_fragment>", /* glsl */ `
        #include <lights_lambert_pars_fragment>
        float shGrain = 1.;
        vec3 shLit = vec3(0.), shSun = vec3(0.);
        void RE_Direct_Sh(const in IncidentLight light, const in vec3 p, const in vec3 n,
                          const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                          inout ReflectedLight result) {
          if (light.color == vec3(0.)) return;
          vec3 lit;
          #if NUM_DIR_LIGHTS > 0
          if (dot(light.direction, directionalLights[0].direction) > .999) { shSun = light.color; lit = shLit; }
          else
          #endif
          {
            // Lamps: the outer stems on the lit side answer first.
            float open = smoothstep(.15, .9, saturate(vShSh.w + 1.3 * dot(vShSh.xyz, light.direction)));
            lit = vec3((.12 + .52 * saturate(dot(n, light.direction) * .7 + .3)) * shGrain * mix(.4, 1.25, open));
          }
          result.directDiffuse += light.color * BRDF_Lambert(m.diffuseColor) * lit;
        }
        #undef RE_Direct
        #define RE_Direct RE_Direct_Sh`)
      .replace("#include <map_fragment>", /* glsl */ `
        vec4 tx = texture2D(map, vShUv.xy, -.5);
        float soft = max(.01, .75 * fwidth(vShAmb.w)) + .02 * vShAmb.z;
        float a = shCover(tx.a);
        if (a < .02) discard;
        // Up close, firm up the edges of solid stems.
        a = mix(a, smoothstep(.12, .8, a), vShMore.y);
        // Share optical depth between the two levels of detail.
        if (vShTint.a < .999) a = 1. - pow(1. - min(a, .98), vShTint.a);
        a *= vShMisc.y;
        float seat = shFooting(tx.b, soft, a);
        if (a < .02) discard;
        diffuseColor.a = a;
        float tone = saturate((tx.r - .3) / .45) * mix(.6, 1., seat);
        float leaf = smoothstep(.74, .84, tx.g);
        float plume = smoothstep(.6, .68, tx.g) * (1. - leaf);
        vec3 wood = vShTint.rgb * mix(vec3(.97, 1.02, 1.07), vec3(1.1, .94, .84), saturate(tx.g / .58));
        wood = mix(wood, vec3(.24, .22, .2), plume * .8);
        vec3 dry = mix(vec3(.13, .082, .05), vec3(.17, .115, .07), saturate((tx.g - .82) / .18));
        diffuseColor.rgb = mix(wood, dry, leaf) * mix(.6, 1.22, tone) * (1. - .35 * shWet) * mix(.72, 1., seat);
        // Front stems catch light from the viewer's side, rear stems
        // catch it from behind. Grazing light scatters forward off fine
        // twigs, and dry leaves pass a warm glow.
        shGrain = mix(.42, 1.28, tone);
        float grain = shGrain * mix(.82, 1.15, mix(1. - tx.b, tx.b, vShSun.w));
        shLit = mix((vec3(vShSun.x) + vec3(1.15, .96, .8) * vShSun.y) * grain,
                    vec3(vShSun.x * .85 * grain) + vec3(1.5, .95, .5) * vShSun.z, leaf);`)
      .replace("#include <normal_fragment_begin>", `
        #include <normal_fragment_begin>
        normal *= faceDirection;`)
      .replace("#include <aomap_fragment>", /* glsl */ `
        vec3 irr = reflectedLight.indirectDiffuse;
        reflectedLight.indirectDiffuse = irr * (vShAmb.x * mix(.7, 1.12, tone) * vec3(.88, .75, .58) + vShAmb.y * vec3(.276, .3, .336))
          + shSun * BRDF_Lambert(diffuseColor.rgb) * vShMore.x;`);
  };

  const geometry = new THREE.BufferGeometry();
  const pos: number[] = [], idx: number[] = [];
  for (let v = 0; v < VERTS; v++) {
    const i = v % ACROSS, r = Math.floor(v / ACROSS) % 2;
    pos.push(i, r, v);
    if (!r && i < ACROSS - 1) idx.push(v, v + 1, v + ACROSS, v + ACROSS, v + 1, v + ACROSS + 1);
  }
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Array(VERTS * 2).fill(0), 2));
  geometry.setIndex(idx);
  const batch = (g: THREE.BufferGeometry, m: THREE.Material, capacity: number, name: string, order: number) => {
    const extra = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("shE0", extra);
    const mesh = new THREE.InstancedMesh(g, m, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.name = name; mesh.count = 0; mesh.frustumCulled = false; mesh.renderOrder = order;
    scene.add(mesh);
    return { mesh, extra, capacity, store: mesh.instanceMatrix.array as Float32Array, ex: extra.array as Float32Array };
  };
  const capacity = 6000;
  // Just before the grass.
  const main = batch(geometry, material, capacity, "Shrubs", -1.1);
  const mesh = main.mesh;
  mesh.receiveShadow = true;

  // Grass is drawn after every shrub. Recording the depth of the solid
  // stems nearby keeps grass behind a shrub from showing through it.
  const solid = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, shMap: { value: map } },
    side: THREE.DoubleSide, forceSinglePass: true, transparent: true, colorWrite: false, depthWrite: true,
    vertexShader: "#include <common>\n" + vertexPars + "void main() {" + place + "}",
    fragmentShader: varyings + "uniform sampler2D shMap;\n" + coverage + `
      void main() {
        vec4 tx = texture2D(shMap, vShUv.xy, -.5);
        float a = shCover(tx.a) * vShMisc.y;
        shFooting(tx.b, .02, a);
        // Thin out through the handoff so nothing switches off at once.
        if (a < mix(1.01, .5, smoothstep(.2, 1., vShTint.a))) discard;
        gl_FragColor = vec4(0.);
      }`,
  });
  const coreGeometry = new THREE.BufferGeometry();
  coreGeometry.setAttribute("position", geometry.getAttribute("position"));
  coreGeometry.setIndex(geometry.getIndex());
  const core = batch(coreGeometry, solid, 1500, "Shrubs depth", -1.05);

  // 16 matrix floats, 4 extra, then whether the facing is held.
  const S = 24;
  const cache = new WeakMap<Float32Array, Float32Array>();
  function expand(c: Float32Array) {
    const out = new Float32Array(c.length / RECORD * S);
    for (let k = 0, o = 0; k < c.length; k += RECORD, o += S) {
      const form = c[k + 3], foot = c[k + 15], snowQ = Math.floor(foot / 4);
      const h = Math.abs(Math.sin(c[k] * 12.9898 + c[k + 2] * 78.233) * 43758.5453) % 1;
      const [R, G] = habitatBark[form], w = woods[form];
      const lum = c[k + 9] / G, warm = (c[k + 8] / c[k + 9]) / (R / G) - 1;
      const t = first[form] + Math.min(variants[form] - 1, Math.floor(h * variants[form]));
      out.set([c[k], c[k + 1] + foot - snowQ * 4, c[k + 2], t,
        0, 1, c[k + 14], reachOf(heights[t] * c[k + 5]),
        w[0] * lum * (1 + warm * .7), w[1] * lum, w[2] * lum * (1 - warm * .7), 0,
        c[k + 12], c[k + 13], snowQ / 15, h,
        THREE.MathUtils.clamp(c[k + 6], -1.2, 1.2), THREE.MathUtils.clamp(c[k + 7], -1.2, 1.2), c[k + 4], c[k + 5]], o);
    }
    return out;
  }
  const write = (b: typeof main, j: number, p: Float32Array, o: number, card: number) => {
    const m = j * 16;
    for (let q = 0; q < 16; q++) b.store[m + q] = p[o + q];
    b.store[m + 3] = card < 0 ? -1 - card : card;
    b.store[m + 11] = card < 0 ? -1 : 1;
    if (card < 0) { b.store[m + 4] = 0; b.store[m + 5] = 1; }
    for (let q = 0; q < 4; q++) b.ex[j * 4 + q] = p[o + 16 + q];
  };
  const flush = (b: typeof main, n: number) => {
    b.mesh.count = n;
    b.mesh.visible = n > 0;
    if (n) for (const at of [b.mesh.instanceMatrix, b.extra]) {
      at.clearUpdateRanges(); at.addUpdateRange(0, n * at.itemSize); at.needsUpdate = true;
    }
  };

  const refs: Float32Array[] = new Array(capacity), offs = new Int32Array(capacity), slot = new Int32Array(capacity);
  const cards = new Int32Array(capacity);
  const BINS = 1024, bins = new Int32Array(BINS + 1);
  const lastEye = new THREE.Vector3(Infinity, 0, 0);
  let n = 0;
  const put = (list: Float32Array, o: number, card: number, e: number) => {
    if (n >= capacity) return;
    const b = BINS - 1 - Math.min(BINS - 1, Math.floor(Math.sqrt(Math.min(1, e / (range + 10))) * BINS));
    refs[n] = list; offs[n] = o; cards[n] = card; slot[n] = b; bins[b + 1]++; n++;
  };

  return {
    mesh,
    rebuild(sources: Float32Array[], offsets: Int32Array, total: number, all: boolean, dir: THREE.Vector3, cut = false) {
      const { x, y, z } = camera.position;
      const jumped = cut || Math.hypot(x - lastEye.x, z - lastEye.z) > 12;
      lastEye.copy(camera.position);
      let held = 0;
      n = 0;
      bins.fill(0);
      for (let i = 0; i < total; i++) {
        const src = sources[i], k = offsets[i];
        if (src[k + 3] >= FIRST_GRASS) continue;
        const dx = src[k] - x, dz = src[k + 2] - z, d = Math.hypot(dx, dz);
        if (!all && d > 14 && (dx * dir.x + dz * dir.z) / d < .1) continue;
        let list = cache.get(src);
        if (!list) cache.set(src, list = expand(src));
        const o = k / RECORD * S, f = list[o + 7], t = list[o + 3], ids = atlas.plants[t];
        if (d + 5 > (NEAR + .3 * (FAR - NEAR)) * f) put(list, o, -1 - ids.far, Math.hypot(d, list[o + 1] + heights[t] * .5 * list[o + 19] - y));
        if (d - 5 < FAR * f) {
          // Face the viewer until the handoff begins, then hold still.
          if (jumped || !list[o + 20] || d > FAR * f) {
            list[o + 4] = -dx / (d || 1); list[o + 5] = -dz / (d || 1); list[o + 20] = 1;
          }
          const fx = list[o + 4], fz = list[o + 5], sx = list[o + 18], fl = list[o + 6] * sx;
          for (const id of ids.near) {
            const c = atlas.cards[id];
            const cx = dx + fz * fl * c.ax + fx * sx * c.az, cz = dz - fx * fl * c.ax + fz * sx * c.az;
            put(list, o, id, Math.hypot(cx, list[o + 1] + c.ay * list[o + 19] - y, cz));
            if (held < core.capacity) write(core, held++, list, o, id);
          }
        } else list[o + 20] = 0;
      }
      for (let b = 0; b < BINS; b++) bins[b + 1] += bins[b];
      for (let i = 0; i < n; i++) write(main, bins[slot[i]]++, refs[i], offs[i], cards[i]);
      flush(main, n);
      flush(core, held);
    },
    dispose() { tableTex.dispose(); },
  };
}
