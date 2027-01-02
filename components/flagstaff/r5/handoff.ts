import * as THREE from "three";
import type { World } from "../world";
import { r5Active } from "./optimize-switch";
import { expandCanopyShadows } from "../trees-canopy-shading";
import { sceneryCanopyCaster } from "./scenery-light";

// Round 5: tree shadows that hold their place and shape from far to near.
// `?handoff=0`, `?popping=0`, `?r5=0` or `?gfx=0` restores the earlier handoff.
//
// The live shadow map covers about 100 m and its pines only start casting
// 94-122 m out. With a low sun their shadows land much nearer than that,
// so they filled in while the ground was in plain view. Beyond it, a 2 m
// survey map stood in for shapes it did not have.
//
// This draws the same trees along the same sun into one wide, filtered map
// around the car. It is redrawn a species at a time as the car moves and
// stays locked to the ground. The terrain shader has no free sampler, so
// the map lives in extra rows below the surveyed canopy texture.

const on = typeof location === "undefined" || new URLSearchParams(location.search).get("handoff") !== "0";
export const handoffActive = (world: { mobile?: boolean; renderer?: unknown }) => on && r5Active("popping", world);

const SIZE = 2048;       // texels per side
const REACH = 130;       // metres covered on each side of its centre
const AHEAD = 45;        // metres from the camera to that centre
const DRIFT = 14;        // metres its centre may lag before a redraw
const SNAP = 16;         // texels; keeps four mip levels on a fixed grid
const NEAR = [28, 44];   // where the wide map joins the live one
const FAR = [96, 150];   // where it gives way to the survey map
const MARGIN = 30;       // relief allowed for across the map, metres
const glf = (v: number) => v.toFixed(6);

type Shader = THREE.WebGLProgramParametersWithUniforms;
export type FarTree = { x: number; y: number; z: number; h: number; w: number; species: string; variant: number };
type Kind = { species: string; variant: number; parts: { geometry: THREE.BufferGeometry; needles: boolean }[] };

interface Atlas {
  texture: THREE.DataTexture;
  bounds: THREE.Vector4;
  rows: number;
  share: number;
  project: { value: THREE.Matrix4 };
  state: { value: THREE.Vector2 };
}

const atlases = new WeakMap<THREE.DataTexture, Atlas | null>();

// The surveyed canopy with room for the wide map underneath.
export function shadeAtlas(world: World, canopy: THREE.DataTexture): Atlas | null {
  const known = atlases.get(canopy);
  if (known !== undefined) return known;
  let atlas: Atlas | null = null;
  const { width, height, data } = canopy.image;
  if (handoffActive(world) && data && width >= SIZE && height + SIZE <= world.renderer.capabilities.maxTextureSize) {
    const texture = new THREE.DataTexture(null, width, height + SIZE, THREE.RGFormat);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.anisotropy = 8;
    texture.generateMipmaps = false;
    texture.source.dataReady = false;
    // Allocates a full mip chain. The data follows in two parts.
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    world.renderer.initTexture(texture);
    world.renderer.copyTextureToTexture(canopy, texture);
    // Every shader reads this copy. The CPU keeps the survey's own data.
    canopy.dispose();
    const bounds = (canopy.userData.bounds as THREE.Vector4).clone();
    bounds.w *= (height + SIZE) / height;
    atlas = {
      texture, bounds, rows: height, share: height / (height + SIZE),
      project: { value: new THREE.Matrix4() }, state: { value: new THREE.Vector2(0, 1) },
    };
    world.signal?.addEventListener("abort", () => texture.dispose(), { once: true });
  }
  atlases.set(canopy, atlas);
  return atlas;
}

// Points a shader outside sunlight.ts, such as the terrain cache bake,
// at the same copy of the survey.
export function shareAtlas(world: World, material: THREE.ShaderMaterial) {
  const canopy = material.uniforms.crownShadow?.value as THREE.DataTexture | undefined;
  const atlas = canopy && shadeAtlas(world, canopy);
  if (!atlas) return;
  material.uniforms.crownShadow = { value: atlas.texture };
  material.uniforms.crownBounds = { value: atlas.bounds };
  material.fragmentShader = material.fragmentShader.replace("vec2 margin = min(shadowUV, 1. - shadowUV);",
    () => `vec2 margin = min(shadowUV, vec2(1., ${glf(atlas.share)}) - shadowUV);`);
}

const receiver = (atlas: Atlas) => {
  const { width, height } = atlas.texture.image;
  return /* glsl */ `
  uniform mat4 farSun;
  uniform vec2 farState;
  vec3 farDx, farDy;
  // Red is the share of sun the trees block, green their distance toward
  // the sun weighted by red. Both filter like colour, so one anisotropic
  // lookup follows the pixel's long footprint down the road. Upright
  // things have no such footprint and take a plain one.
  float farTrees(float range, out float weight) {
    vec3 q = (farSun * vec4(vSolarPoint.xyz, 1.)).xyz;
    vec2 rim = min(q.xy, 1. - q.xy);
    weight = farState.x * smoothstep(.005, .05, min(rim.x, rim.y)) * (1. - smoothstep(${glf(FAR[0])}, ${glf(FAR[1])}, range));
    if (weight <= 0.) return 1.;
    const vec2 tile = vec2(${glf(SIZE / width)}, ${glf(SIZE / height)});
    vec2 spot = vec2(0., ${glf(atlas.rows / height)}) + q.xy * tile;
    #ifdef GROUND_CONTACT
      vec2 shade = textureGrad(crownShadow, spot,
        (mat3(farSun) * farDx).xy * tile, (mat3(farSun) * farDy).xy * tile).rg;
      const vec2 front = vec2(-6., -2.);
    #else
      vec2 shade = textureLod(crownShadow, spot, max(0., log2(range / 110.))).rg;
      const vec2 front = vec2(1., 5.);
    #endif
    float gap = (shade.g / max(shade.r, .004) - q.z) * farState.y;
    return 1. - shade.r * smoothstep(front.x, front.y, gap);
  }
  `;
};

// Installs the wide map in a material already wrapped by sunlight.ts.
// Layered leaves would pay for it many times over in one pixel, so cutout
// materials only learn the survey's new place in the texture.
export function bindHandoff(atlas: Atlas | null, shader: Shader, cutout = false) {
  if (!atlas) return;
  const early = "if(local >= 1.) return nearShade*vMountain;";
  const late = "return mix(1.-cover*(1.-broad),nearShade,local)*vMountain;";
  const start = "float terrainShadow(", edge = "vec2 edge = min(uv,1.-uv);", main = /void\s+main\s*\(\s*\)\s*\{/;
  const source = shader.fragmentShader;
  if (![early, late, start, edge].every(s => source.includes(s)) || !main.test(source)) return;
  // The survey now fills only the upper rows of its texture.
  const limit = `vec2(1., ${glf(atlas.share)})`;
  shader.uniforms.crownShadow = { value: atlas.texture };
  shader.uniforms.crownBounds = { value: atlas.bounds };
  shader.fragmentShader = source
    .replace(edge, () => `vec2 edge = min(uv,${limit}-uv);`)
    .replace("vec2 margin = min(shadowUV, 1. - shadowUV);", () => `vec2 margin = min(shadowUV, ${limit} - shadowUV);`);
  if (cutout) return;
  shader.fragmentShader = shader.fragmentShader
    .replace(start, () => receiver(atlas) + start)
    .replace(early, () => `
    // Both maps hold the same trees, so the darker one is the shadow. A
    // tree that joins the live map late finds its shadow already there.
    float farOn = max(smoothstep(${glf(NEAR[0])}, ${glf(NEAR[1])}, range), 1. - local), farWeight = 0., farShade = 1.;
    if (vMountain <= 0. || (local >= 1. && nearShade <= .004)) return 0.;
    if (farOn > 0.) farShade = farTrees(range, farWeight);
    if (local >= 1. && farWeight <= 0.) return nearShade*vMountain;
    float joined = min(mix(1., nearShade, local), 1. - vSolarPoint.w*farOn*(1. - farShade));
    if (farWeight >= 1.) return joined*vMountain;`)
    .replace(late, () => "return mix(mix(1.-cover*(1.-broad),nearShade,local), joined, farWeight)*vMountain;")
    .replace(main, head => `${head}
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0 && defined(GROUND_CONTACT)
      farDx = dFdx(vSolarPoint.xyz); farDy = dFdy(vSolarPoint.xyz);
    #endif`);
  shader.uniforms.farSun = atlas.project;
  shader.uniforms.farState = atlas.state;
}

function casterMaterial(world: World, map: THREE.Texture | null) {
  const material = new THREE.MeshDepthMaterial({
    depthPacking: THREE.BasicDepthPacking, side: THREE.DoubleSide, map,
    depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  material.customProgramCacheKey = () => map ? "handoff-needles" : "handoff-wood";
  material.onBeforeCompile = shader => {
    const output = "gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );";
    if (map) {
      expandCanopyShadows(shader, 1.15);
      sceneryCanopyCaster(world, shader);
      shader.vertexShader = "attribute vec3 branchOffset;\n" + shader.vertexShader;
      // One texel here spans 4x4 of the live map. Test four points inside
      // it at the live map's own detail to keep the same coverage.
      const a = shader.fragmentShader.indexOf("diffuseColor.a *= texture2D(map, vMapUv, .5).a;");
      const b = shader.fragmentShader.indexOf("#include <alphamap_fragment>");
      const fleck = shader.fragmentShader.includes("varying vec3 vScnRay;");
      const body = shader.fragmentShader.slice(a, b).replaceAll("diffuseColor.a", "tapA")
        .replace("texture2D(map, vMapUv, .5)", "textureGrad(map, vMapUv + o.x*ux + o.y*uy, .35*ux, .35*uy)")
        .replace("vScnRay.xy", "vScnRay.xy + o.x*rx + o.y*ry");
      shader.fragmentShader = shader.fragmentShader.slice(0, a) + `
        vec2 ux = dFdx(vMapUv), uy = dFdy(vMapUv);
        ${fleck ? "vec2 rx = dFdx(vScnRay.xy), ry = dFdy(vScnRay.xy);" : ""}
        float cover = 0.;
        for (int i = 0; i < 4; i++) {
          vec2 o = i == 0 ? vec2(-.125,-.375) : i == 1 ? vec2(.375,-.125) : i == 2 ? vec2(-.375,.125) : vec2(.125,.375);
          float tapA = 1.;
          ${body}
          cover += step(.32, tapA) * .25;
        }
        if (cover == 0.) discard;
      ` + shader.fragmentShader.slice(b);
    }
    shader.fragmentShader = shader.fragmentShader.replace(output, `gl_FragColor = vec4(1., 1. - fragCoordZ, 0., 1.)${map ? " * cover" : ""};`);
  };
  return material;
}

// Draws the wide map. `place` leaves a tree's transform in its result.
export function handoffCasters(world: World, direct: THREE.DirectionalLight, canopy: THREE.DataTexture,
  map: THREE.Texture | null, kinds: Kind[], place: (tree: never) => THREE.Matrix4) {
  const atlas = map && shadeAtlas(world, canopy);
  if (!atlas) return null;
  const { renderer } = world;
  const target = new THREE.WebGLRenderTarget(SIZE, SIZE, {
    format: THREE.RGFormat, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter,
  });
  const needles = casterMaterial(world, map), wood = casterMaterial(world, null);
  const scene = new THREE.Scene();
  scene.matrixAutoUpdate = false;
  const groups = kinds.map(({ parts }) => {
    const capacity = 768;
    const transforms = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16);
    transforms.setUsage(THREE.DynamicDrawUsage);
    return parts.map(part => {
      // Share the vertex buffers, but draw only the cards that cast.
      const geometry = new THREE.BufferGeometry();
      for (const [name, attribute] of Object.entries(part.geometry.attributes))
        if (!("isInstancedBufferAttribute" in attribute)) geometry.setAttribute(name, attribute);
      geometry.setIndex(part.geometry.index);
      geometry.setDrawRange(0, part.geometry.userData.shadowCount ?? Infinity);
      const mesh = new THREE.InstancedMesh(geometry, part.needles ? needles : wood, 0);
      mesh.instanceMatrix = transforms;
      mesh.frustumCulled = mesh.matrixAutoUpdate = mesh.visible = false;
      scene.add(mesh);
      return mesh;
    });
  });
  const index = new Map(kinds.map((k, i) => [k.species + k.variant, i]));
  const camera = new THREE.OrthographicCamera();
  const right = new THREE.Vector3(), up = new THREE.Vector3(), sun = new THREE.Vector3(), centre = new THREE.Vector3();
  const drawnSun = new THREE.Vector3(), pending = new THREE.Matrix4(), corner = new THREE.Vector2(0, atlas.rows);
  const lists: FarTree[][] = kinds.map(() => []);
  const clear = new THREE.Color(), eye = new THREE.Vector3();
  let x = NaN, z = NaN, nextX = 0, nextZ = 0, step = -1, depth = 1;

  // Most of the map lies in front, where its shadows are seen.
  function aim() {
    const { position, matrixWorld: { elements: e } } = world.camera;
    const reach = AHEAD / Math.max(.2, Math.hypot(e[8], e[10]));
    eye.copy(position);
    eye.x -= e[8] * reach; eye.z -= e[10] * reach;
  }

  function begin(cells: Map<number, FarTree[]>) {
    sun.copy(world.sunDirection);
    right.set(0, 1, 0).cross(sun).normalize();
    up.crossVectors(sun, right).normalize();
    const flat = Math.hypot(sun.x, sun.z), rise = Math.max(0, sun.y);
    const wide = REACH, tall = Math.min(REACH, REACH * rise + MARGIN * flat);
    const gx = 2 * wide / SIZE * SNAP, gy = 2 * tall / SIZE * SNAP;
    const half = REACH * flat + 120;
    const r = Math.round(eye.dot(right) / gx) * gx, u = Math.round(eye.dot(up) / gy) * gy, s = eye.dot(sun);
    centre.copy(right).multiplyScalar(r).addScaledVector(up, u).addScaledVector(sun, s);
    Object.assign(camera, { left: -wide, right: wide, bottom: -tall, top: tall, near: 0, far: 2 * half });
    camera.updateProjectionMatrix();
    camera.position.copy(centre).addScaledVector(sun, half);
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    depth = 2 * half;
    // To tile coordinates, with depth counted toward the sun.
    pending.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, -.5, .5, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    for (const list of lists) list.length = 0;
    const cx = Math.floor(eye.x / 64), cz = Math.floor(eye.z / 64);
    for (let b = -5; b <= 5; b++) for (let a = -5; a <= 5; a++) {
      const cell = cells.get(cx + a + (cz + b) * 65536);
      if (!cell) continue;
      for (const t of cell) {
        const kind = index.get(t.species + t.variant);
        if (kind === undefined) continue;
        const pad = t.h + t.w;
        if (Math.abs(t.x * right.x + t.y * right.y + t.z * right.z - r) > wide + pad ||
            Math.abs(t.x * up.x + t.y * up.y + t.z * up.z - u) > tall + pad) continue;
        lists[kind].push(t);
      }
    }
    nextX = eye.x; nextZ = eye.z;
    step = 0;
  }

  function advance() {
    if (step < groups.length) {
      const group = groups[step], list = lists[step], attribute = group[0].instanceMatrix;
      const count = Math.min(list.length, attribute.count);
      for (let i = 0; i < count; i++) place(list[i] as never).toArray(attribute.array, i * 16);
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * 16);
      attribute.needsUpdate = true;
      const prior = renderer.getRenderTarget(), alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
      renderer.getClearColor(clear);
      try {
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        if (step === 0) { renderer.setClearColor(0, 0); renderer.clear(true, false, false); }
        if (count) {
          for (const mesh of group) { mesh.visible = true; mesh.count = count; }
          renderer.render(scene, camera);
          for (const mesh of group) mesh.visible = false;
        }
      } finally {
        renderer.setRenderTarget(prior);
        renderer.setClearColor(clear, alpha);
        renderer.autoClear = auto;
      }
      step++;
      return;
    }
    // Swap the picture and its projection in the same frame.
    renderer.copyTextureToTexture(target.texture, atlas!.texture, null, corner);
    atlas!.project.value.copy(pending);
    atlas!.state.value.y = depth;
    drawnSun.copy(sun);
    x = nextX; z = nextZ;
    step = -1;
  }

  return {
    // Start the two links with the rest of the scene's shaders.
    prepare() {
      for (const mesh of groups[0]) mesh.visible = true;
      const linked = renderer.compileAsync(scene, camera);
      for (const mesh of groups[0]) mesh.visible = false;
      return linked;
    },
    update(cells: Map<number, FarTree[]>, cut = false) {
      if (!(direct.intensity > 0)) return;
      aim();
      const moved = Math.hypot(eye.x - x, eye.z - z), turned = drawnSun.angleTo(world.sunDirection);
      const lost = !(moved < 30) || turned > .01;
      if (cut && lost || Number.isNaN(x)) {
        begin(cells);
        while (step >= 0) advance();
      } else {
        if (step < 0 && (moved > DRIFT || turned > .0005)) begin(cells);
        if (step >= 0) advance();
      }
      // Follow a quick change of time with the survey map until redrawn.
      atlas.state.value.x = 1 - THREE.MathUtils.smoothstep(drawnSun.angleTo(world.sunDirection), .01, .03);
    },
    dispose() {
      target.dispose();
      needles.dispose();
      wood.dispose();
      for (const group of groups) for (const mesh of group) mesh.dispose();
    },
  };
}
