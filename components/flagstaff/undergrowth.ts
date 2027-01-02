import * as THREE from "three";
import { rootOcclusion } from "./forest-shadows";
import { shadowPixel } from "./shadow-grid";
import { bakeForms, FOOT_BAND } from "./undergrowth-forms";
import { prepared } from "./r5/loading-ready";
import { CELL, FIRST_GRASS, footSnow, habitat, plantBrush, plantGrass, RECORD, type VisualSnow } from "./undergrowth-habitat";
import { growShrubs, shrubCasters, shrubs } from "./undergrowth-brush";
import { useShrubs } from "./undergrowth-switch";
import { bushes } from "./bush/lead";
import { bushActive } from "./bush/lead-switch";
import type { Layer, World } from "./world";

type Shader = THREE.WebGLProgramParametersWithUniforms;

// One instanced draw colours every grass slice and every leafless shrub.
// Each instance is a six-sided card fitted to its baked silhouette and
// turned about the vertical toward whichever camera draws it. Fades and
// thinning run in the vertex shader, so the list is rebuilt only every
// few metres of travel.

const KEEP = .3;
// Share of the brush left standing at the far end of its range.
const BRUSH_KEEP = .5, BRUSH_FULL = 32;
// Width of one shrub's fade while thickets thin, in units of rank.
const BRUSH_FADE = .32;
// Cast shadows thin out over CAST_FADE metres, ending between these
// distances for low shrubs and for small trees.
const CAST_NEAR = 46, CAST_FAR = 58, CAST_FADE = 24;
const glf = (v: number) => v.toFixed(2);

const vertexPars = /* glsl */ `
  uniform vec4 ugRect[14];
  uniform vec4 ugShape[14];
  uniform vec4 ugSize[14];
  uniform vec4 ugRange;   // grass full, grass end, brush end, grass near
  uniform vec3 ugEye;
  uniform float ugWind;
  varying vec2 vUgUv;
  varying vec4 vUgTint;
  varying vec4 vUgCard;   // hue of the lowest stems, up, woody, distance blend
  uniform vec3 ugFoot[6]; // collar half width, half depth, hue
  varying vec4 vUgFoot;   // across, height above ground, tile height, seed
  varying vec4 vUgBase;   // collar half width, stem spread, snow, size
`;

// Reads the record packed into instanceMatrix and places this corner.
const place = (pass: "colour" | "shadow" | "depth") => { const shadow = pass === "shadow"; return /* glsl */ `
  vec4 ugA = instanceMatrix[0], ugB = instanceMatrix[1], ugC = instanceMatrix[2], ugD = instanceMatrix[3];
  int ugForm = int(ugA.w + .5);
  vec4 ugR = ugRect[ugForm], ugS = ugShape[ugForm], ugZ = ugSize[ugForm];
  bool ugWoody = ugForm < ${FIRST_GRASS};
  float ugDist = distance(ugEye.xz, ugA.xz);
  float ugCover = ugC.w, ugGrow = 1.;
  if (ugWoody) {
    float end = ugRange.z * (.6 + .4 * ugD.y);
    ugCover *= 1. - smoothstep(end * .72, end, ugDist);
    // Thin distant thickets, where overlapping crowns merge anyway.
    float left = mix(1., ${BRUSH_KEEP.toFixed(2)}, smoothstep(${BRUSH_FULL.toFixed(1)}, ugRange.z * .8, ugDist));
    float thin = saturate((left * ${glf(1 + BRUSH_FADE)} - ugD.x) / ${glf(BRUSH_FADE)});
    ugCover *= thin * thin * (3. - 2. * thin);
    ugGrow = min(1.15, inversesqrt(left));
    ${shadow ? `
    float tall = ugB.y * ugZ.y * ugS.w;
    float castEnd = mix(${glf(CAST_NEAR)}, ${glf(CAST_FAR)}, smoothstep(1.5, 5., tall));
    ugCover *= (1. - smoothstep(castEnd - ${glf(CAST_FADE)}, castEnd, ugDist)) * smoothstep(.9, 1.6, tall);`
    : useShrubs && pass === "colour" ? "ugCover = 0.;" : "ugCover *= smoothstep(2., 5., ugDist);"}
    ${pass === "depth" ? "if (ugB.y * ugZ.y < 2.2) ugCover = 0.;" : ""}
  } else {
    ${pass !== "colour" ? "ugCover = 0.;" : `
    // Keep a falling share of the slices and widen the survivors to
    // recover part of the projected area per square metre of ground.
    float keep = mix(1., ${KEEP.toFixed(2)}, smoothstep(ugRange.x, ugRange.y, ugDist));
    float alive = saturate((keep * 1.2 - ugD.x) / .2);
    ugGrow = min(1.2, inversesqrt(keep));
    ugCover *= alive * (1. - smoothstep(ugRange.y * .65, ugRange.y, ugDist))
             * smoothstep(ugRange.w * .5, ugRange.w, ugDist - 2. * ugD.x);`}
  }
  vec3 ugToEye = ${shadow ? "vec3(viewMatrix[0][2], 0., viewMatrix[2][2])" : "cameraPosition - ugA.xyz"};
  vec2 ugF = ugToEye.xz / max(length(ugToEye.xz), 1e-3);
  vec3 ugRight = vec3(ugF.y, 0., -ugF.x);
  // position.z marks the knee row. Elsewhere it collapses onto the waist
  // and leaves the original outline.
  float ugRow = position.y;
  float ugHalf = ugRow < .25 ? ugS.x : ugRow < .75 ? ugS.y : ugS.z;
  float ugU = position.x * ugHalf, ugV = ugRow * ugS.w;
  vec2 ugScale = ugZ.xy * ugB.xy;
  ugScale.x *= ugGrow;
  float ugX = ugU * ugScale.x, ugY = ugV * ugScale.y - ugZ.z * ugB.y;
  // Follow the ground across a grass slice and at a shrub's foot.
  // Higher up, and in the shadow pass, a shrub settles partway.
  float ugGrade = clamp(dot(ugB.zw, ugRight.xz), -1.2, 1.2);
  float ugTilt = ugGrade * ugX;
  float ugLift = ugWoody ? ugTilt * .5 * (1. - ugRow) : ugTilt;
  ${shadow ? "" : `
  float ugPull = 0.;
  vUgFoot = vec4(0., 9., 9., 0.);
  vUgBase = vec4(1., 0., 0., 1.);
  float ugHueLow = 0.;
  if (ugWoody) {
    vec3 foot = ugFoot[ugForm];
    float snow = floor(ugD.w / 4.), sunk = ugD.w - snow * 4.;
    snow /= 15.;
    float size = clamp(ugB.y, .65, 1.4);
    // How steeply the line of sight meets the ground at the foot.
    float run = max(length(ugToEye.xz), .5);
    float meet = (ugToEye.y - sunk) / run - dot(ugB.zw, ugF);
    float spread = clamp((.12 + max(foot.y, .25) * ugB.x) * clamp(meet, .3, .55) * 1.6, .14, .32);
    float wide = max(foot.x, .18) * ugB.x;
    // Below the knee the card is a parallelogram lying along the
    // ground, so heights above the ground interpolate exactly.
    float waist = .5 * ugS.w;
    float kneeV = clamp((.75 + abs(ugGrade) * ugS.y * ugScale.x - sunk) / ugScale.y + ugZ.z / ugZ.y, .2 * ugS.w, waist - .04);
    float kneeY = kneeV * ugScale.y - ugZ.z * ugB.y;
    if (position.y < .25 || position.z > .5) {
      ugU = position.x * mix(ugS.x, ugS.y, 2. * kneeV / ugS.w);
      ugX = ugU * ugScale.x;
      ugTilt = ugGrade * ugX;
      ugLift = ugTilt;
      // Ease the foot down a little so the nearest stems can emerge
      // in front of the card.
      float bottom = min(sunk - ugZ.z * ugB.y, -.06);
      float top = kneeY + sunk - .5 * ugTilt;
      bool knee = position.z > .5;
      ugV = knee ? kneeV : 0.;
      ugRow = ugV / ugS.w;
      ugY = (knee ? top : bottom) - sunk;
      // Test depth nearer the eye so small relief in front of the card
      // does not cut the stems off in a straight line.
      ugPull = clamp(.14 / max(meet, .12) + .2, .4, 1.1);
    }
    vUgFoot = vec4(ugX, ugY + sunk + ugLift - ugTilt, ugV * ugZ.y - ugZ.z, ugD.x * 37.);
    vUgBase = vec4(wide, spread, snow, size);
    ugHueLow = foot.z;
  }`}
  vec3 ugP = ugA.xyz + ugRight * ugX;
  ugP.y += ugY + ugLift;
  ${shadow ? "" : `
  float ugGust = sin(dot(ugA.xz, vec2(.84, .47)) - 1.65 * ugWind) * smoothstep(0., 1., ugWind);
  ugP.xz += vec2(.03, .017) * ugGust * ugRow * ugRow * (ugWoody ? .5 * ugB.y : 1.);`}
  vec4 mvPosition = viewMatrix * vec4(ugP, 1.);
  gl_Position = ugCover < .01 ? vec4(2., 2., 2., 1.) : projectionMatrix * mvPosition;
  ${shadow ? "" : `if (ugWoody && ugCover >= .01 && ugPull > 0.) {
    vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1. - min(.25, ugPull / max(-mvPosition.z, .1))), 1.);
    gl_Position.z = nearer.z / nearer.w * gl_Position.w;
  }
  if (!ugWoody && ugCover >= .01) {
    // Test depth a little nearer the eye so soil relief and the slope
    // in front of the card leave the foot of the patch visible.
    vec4 nearer = projectionMatrix * vec4(mvPosition.xyz * (1. - min(.3, .9 / max(-mvPosition.z, .1))), 1.);
    gl_Position.z = nearer.z / nearer.w * gl_Position.w;
  }`}
  vUgUv = ugR.xy + ugR.zw * vec2(.5 + ugU * ugD.z, ugV);
  vUgTint = vec4(ugC.rgb, ugCover);
  vUgCard = ${shadow ? "vec4(position.x * ugHalf * 2., ugRow, ugD.x, ugY)" : "vec4(ugHueLow, ugRow, ugWoody ? 1. : 0., ugWoody ? 0. : max(ugD.w, smoothstep(ugRange.x, ugRange.y, ugDist)))"};
`; };

// Optical depth scaling: overlapping stems fill in faster than isolated
// ones, so masses read solid while edges stay fine. The faintest fringe
// is trimmed so masses keep a defined edge.
const coverage = /* glsl */ `
  float ugCoverage(float a, float wood) {
    float filled = 1. - pow(1. - min(a, .999), mix(1.6, 1.3, wood));
    return smoothstep(mix(.16, .05, wood), mix(.7, .95, wood), filled);
  }
`;
const varying = "varying vec2 vUgUv; varying vec4 vUgTint; varying vec4 vUgCard;\n";

// Where each stem leaves the ground. Stems at the front of the clump
// emerge lower on screen than those behind, and snow caught in the
// clump buries them along a lumpy mound.
const footing = /* glsl */ `
  varying vec4 vUgFoot;
  varying vec4 vUgBase;
  float ugWave(float x) { return sin(x) * .6 + sin(x * 2.31 + 1.7) * .4; }
  // Height of this fragment above the point where its stem emerges.
  float ugAbove(float stand) {
    float x = vUgFoot.x, seed = vUgFoot.w, wide = vUgBase.x, spread = vUgBase.y, snow = vUgBase.z, size = vUgBase.w;
    // 0 for the foremost stems, 1 for those at the back.
    float back = clamp(1.15 - 1.3 * stand, 0., 1.);
    float across = (x + .25 * wide * sin(seed)) / (wide + .2 * size);
    float dome = clamp(1. - across * across, 0., 1.);
    // The clump's footprint is an ellipse on the ground.
    float line = -.05 + .06 * snow * size + spread * (.15 + .85 * dome) * back + spread * .4 * (1. - dome);
    // Neighbouring stems share the same hummocks.
    float lumps = ugWave(x * 7. / size + seed) * .7 + ugWave(x * 16. / size + seed * 1.3) * .3;
    // Snow climbs each stem in a small collar of its own.
    float collar = .5 + .5 * ugWave(stand * 19. + seed * 2.1);
    line += snow * size * (.02 + .1 * dome * dome + .11 * (lumps + .3) + .07 * collar);
    line += (1. - snow) * .05 * size * (lumps + .6);
    return vUgFoot.y - min(line, .6);
  }
`;

export async function undergrowth(world: World, canopy: THREE.DataTexture, visualSnow?: VisualSnow, samples = 0): Promise<Layer> {
  const { scene, camera } = world;
  const fresh = bushActive(world);
  const plants = useShrubs && !fresh ? growShrubs() : undefined;
  const collars = plants?.first.map(i => plants.plants[i].collar * .6);
  const early = plants ? undefined : prepared<ReturnType<typeof bakeForms>>(world.signal, "forms");
  const atlas = (early && await early) || bakeForms(512, plants && shrubCasters(plants));
  const map = new THREE.DataTexture(atlas.levels[0].data, atlas.width, atlas.height, THREE.RGBAFormat);
  map.mipmaps = atlas.levels as unknown as THREE.CompressedTextureMipmap[];
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const range = new THREE.Vector4(14, 64, 100, 10);
  const uniforms = {
    ugRect: { value: atlas.tiles.map(t => new THREE.Vector4(t.x / atlas.width, t.y / atlas.height, t.w / atlas.width, t.h / atlas.height)) },
    ugShape: { value: atlas.tiles.map(t => new THREE.Vector4(...t.outline)) },
    ugSize: { value: atlas.tiles.map(t => new THREE.Vector4(t.width, t.height, t.sink, 0)) },
    ugFoot: { value: atlas.tiles.slice(0, FIRST_GRASS).map(t => new THREE.Vector3(...t.foot!)) },
    ugRange: { value: range },
    ugEye: { value: camera.position },
    ugWind: world.windTime,
    ugWet: world.wetness,
  };

  // Twigs and blades are mostly thinner than a pixel. Blending their true
  // coverage, back to front, keeps that opacity without dither noise at
  // any sample count. Alpha is left alone: it marks the car for motion blur.
  const material = new THREE.MeshLambertMaterial({
    map, side: THREE.DoubleSide, forceSinglePass: true, transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  material.name = "Undergrowth";
  material.userData.foliageTaps = 2;
  material.customProgramCacheKey = () => "undergrowth";
  material.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = vertexPars + shader.vertexShader
      .replace("#include <project_vertex>", place("colour") + `
        vec3 ugN = ugWoody
          ? normalize(ugRight * (position.x * .8) + vec3(ugF.x, 0., ugF.y) * .6 + vec3(0., .1 + .7 * ugRow, 0.))
          : normalize(vec3(-ugB.z, 1., -ugB.w) + vec3(ugF.x, 0., ugF.y) * .25);
        vNormal = normalize(mat3(viewMatrix) * ugN);`)
      .replace("#include <worldpos_vertex>", `
        #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
        vec4 worldPosition = vec4(ugP + vec3(0., .2, 0.), 1.);
        #endif`)
      .replace("#include <shadowmap_vertex>", `
        #include <shadowmap_vertex>
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          // Clear the plant's own sun-facing card across its whole width.
          vDirectionalShadowCoord[0].z -= (ugWoody ? max(1.6, .4 + ugS.y * ugScale.x) : .3) / 369.5;
        #endif`);
    shader.fragmentShader = varying + coverage + footing + "uniform float ugWet;\n" + shader.fragmentShader
      .replace("#include <lights_lambert_pars_fragment>", `
        #include <lights_lambert_pars_fragment>
        float ugOpen = 1., ugDepth = .5, ugWood = 0.;
        // Aggregate response of many thin cylinders. A cloud of randomly
        // turned stems reflects a fraction of the light a facing
        // Lambertian sheet would, weakly dependent on angle; the crown
        // or sward as a whole adds a soft directional term.
        void RE_Direct_Ug(const in IncidentLight light, const in vec3 p, const in vec3 n,
                          const in vec3 eye, const in vec3 coat, const in LambertMaterial m,
                          inout ReflectedLight result) {
          if (light.color == vec3(0.)) return;
          float nl = dot(n, light.direction);
          float toward = dot(eye, light.direction);
          float back = saturate(-toward);
          float glow = back * back * back * ugOpen;
          vec3 lit;
          if (ugWood > .5) {
            // Stems on the sunlit side of the crown see more sun.
            float facing = mix(1. - ugDepth, ugDepth, saturate(toward * 2. + .5));
            float through = mix(1., mix(.5, 1.3, facing), .7 * abs(toward) + .25);
            float wood = (.06 + .56 * saturate(nl * .7 + .3)) * through * mix(.3, 1.25, ugOpen);
            lit = vec3(wood) + vec3(1.15, .95, .8) * (.3 * glow);
          } else {
            // Near the handoff the sward answers like the ground under it.
            float sward = mix(.06 + .95 * saturate(nl * .9 + .1), saturate(nl), .6 * vUgCard.w) * mix(.6, 1.15, ugOpen);
            lit = vec3(sward) + vec3(1.1, 1., .8) * (.35 * glow);
          }
          result.directDiffuse += light.color * BRDF_Lambert(m.diffuseColor) * lit;
        }
        #undef RE_Direct
        #define RE_Direct RE_Direct_Ug`)
      .replace("#include <map_fragment>", `
        vec4 ugTexel = texture2D(map, vUgUv, mix(-1., -.5, vUgCard.z));
        ugWood = vUgCard.z;
        float ugA = ugCoverage(ugTexel.a, ugWood) * vUgTint.a;
        float ugSeat = 1.;
        float ugPixel = fwidth(vUgFoot.y);
        if (ugWood > .5 && (vUgFoot.z < ${glf(FOOT_BAND * 1.4)} || vUgFoot.y < 1.)) {
          float above = ugAbove(ugTexel.g);
          float soft = max(.01, .75 * ugPixel) + .02 * vUgBase.z;
          ugA *= smoothstep(-soft, soft, above);
          // Less sky reaches the last hand's breadth of each stem.
          ugSeat = smoothstep(-.02, .3 * vUgBase.w, above);
          ugTexel.g = mix(vUgCard.x, ugTexel.g, smoothstep(${glf(FOOT_BAND)}, ${glf(FOOT_BAND * 1.4)}, vUgFoot.z));
        }
        if (ugA < .04) discard;
        diffuseColor.a = ugA;
        ugOpen = saturate(ugTexel.r * 1.25) * mix(.55, 1., ugSeat);
        ugDepth = ugTexel.b;
        vec3 ugHue = ugWood > .5
          ? mix(vec3(1., 1.04, 1.06), vec3(1.05, .93, .86), ugTexel.g) * mix(.55, 1.25, ugOpen)
          : mix(vec3(.95, .86, .78), vec3(1.06, 1.08, 1.06), ugTexel.g) * mix(.3, 1.3, ugOpen)
            * mix(vec3(.74, .71, .74), vec3(1.), vUgCard.w);
        diffuseColor.rgb = vUgTint.rgb * ugHue * (1. - .35 * ugWet) * mix(.72, 1., ugSeat);`)
      .replace("#include <normal_fragment_begin>", `
        #include <normal_fragment_begin>
        normal *= faceDirection;`)
      .replace("#include <aomap_fragment>", `
        reflectedLight.indirectDiffuse *= mix(.35, .85, ugOpen) * mix(vec3(1.), vec3(.88, .74, .56), ugWood);`);
  };

  const depth = new THREE.MeshDepthMaterial({ map });
  depth.customProgramCacheKey = () => "undergrowth-shadow";
  depth.onBeforeCompile = (shader: Shader) => {
    Object.assign(shader.uniforms, uniforms, { shadowPhase: { value: world.shadowPhase ?? new THREE.Vector2() } });
    shader.vertexShader = vertexPars + shader.vertexShader.replace("#include <project_vertex>", place("shadow"));
    shader.fragmentShader = varying + "uniform vec2 shadowPhase;\n" + shader.fragmentShader
      .replace("#include <map_fragment>", `
        // Limbs near the ground keep their outline. Higher twigs cast
        // from further away, so their shadow spreads into a soft mass.
        float ugFine = texture2D(map, vUgUv, .3).a;
        float ugSoft = texture2D(map, vUgUv, 2.5).a;
        float ugA = mix(ugFine, ugSoft, mix(.3, .7, smoothstep(.3, 4., vUgCard.w)));
        // Light passes between the twigs even in the densest crown.
        // Coverage scales the result evenly, so a fade has no plateau.
        float ugShade = .92 * (1. - exp(-2.8 * ugA)) * vUgTint.a;
        // One threshold per shadow texel, fixed to the world, which the
        // receiver's filter resolves into partial shade. A small offset
        // per plant lets overlapping crowns deepen a little.
        float ugNoise = fract(52.9829189 * fract(dot(${shadowPixel(false)}, vec2(.06711056, .00583715))));
        ugNoise = fract(ugNoise + .3 * vUgCard.z);
        if (ugShade <= ugNoise) discard;`);
  };

  const geometry = new THREE.BufferGeometry();
  // Rows from the foot through the knee, waist and crown.
  const rows = [[0, 0], [.5, 1], [.5, 0], [1, 0]];
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(rows.flatMap(([y, z]) => [-1, y, z, 1, y, z]), 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(new Array(24).fill(0).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Array(16).fill(0), 2));
  geometry.setIndex([0, 1, 2].flatMap(r => [0, 1, 2, 2, 1, 3].map(i => i + 2 * r)));

  const capacity = 10000;
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.name = "Undergrowth";
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  mesh.customDepthMaterial = depth;
  // After the ground litter and the forest's blended stems, before the
  // car glass, wires and spray.
  mesh.renderOrder = -1;
  scene.add(mesh);

  // Haze, motion blur and stars read the depth buffer. Once the colour
  // is blended, record the depth of the denser parts of each crown.
  const solid = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, ugMap: { value: map } },
    side: THREE.DoubleSide, forceSinglePass: true, transparent: true, colorWrite: false, depthWrite: true,
    vertexShader: "#include <common>\n" + vertexPars + "void main() {" + place("depth") + "}",
    fragmentShader: varying + coverage + footing + `uniform sampler2D ugMap;
      void main() {
        vec4 t = texture2D(ugMap, vUgUv, -.5);
        if (ugCoverage(t.a, 1.) * vUgTint.a < .4) discard;
        if (vUgFoot.y < .65 && ugAbove(t.g) < 0.) discard;
        gl_FragColor = vec4(0.);
      }`,
  });
  const core = new THREE.InstancedMesh(geometry, solid, 0);
  core.instanceMatrix = mesh.instanceMatrix;
  core.name = "Undergrowth depth";
  core.count = 0;
  core.frustumCulled = false;
  core.renderOrder = -.5;
  // The new bushes cast their own shadows and write their own depth.
  if (fresh) mesh.castShadow = false; else scene.add(core);

  const grown = plants ? shrubs(world, plants, range.z, { full: BRUSH_FULL, keep: BRUSH_KEEP, fade: BRUSH_FADE }) : undefined;
  const land = habitat(world, canopy, visualSnow);
  const bush = fresh ? await bushes(world, land, samples) : undefined;
  const roots = rootOcclusion(world);
  const brushCells = new Map<number, Float32Array>(), grassCells = new Map<number, Float32Array>();
  const footprints = new WeakMap<Float32Array, number[][]>();
  const fetchCell = (cache: Map<number, Float32Array>, make: typeof plantBrush, i: number, j: number) => {
    const key = i * 65536 + j;
    let c = cache.get(key);
    if (!c) { c = make(land, i, j); cache.set(key, c); }
    return c;
  };
  const store = mesh.instanceMatrix.array as Float32Array;
  // Gathered references, then a counting sort from far to near.
  const sources: Float32Array[] = new Array(capacity);
  const offsets = new Int32Array(capacity), slots = new Int32Array(capacity);
  const BINS = 512, bins = new Int32Array(BINS + 1);
  const last = new THREE.Vector3(Infinity, 0, 0), lastDir = new THREE.Vector3(), dir = new THREE.Vector3();
  let lastAll = false, stamped = -1, brushCount = 0;
  const step = 3;
  // Cached footprints must stay inside the contact map's margin.
  const contact = 56;
  // Half angle of the cone kept around the view, widened for wide lenses.
  let cone = Math.acos(.2), lastCone = cone;
  const sun = world.sunDirection;

  function bedOf(c: Float32Array, k: number) {
    const form = c[k + 3], foot = atlas.tiles[form].foot!;
    const tree = form === 3 || form === 5;
    const collar = (collars ? collars[form] : Math.max(foot[0], foot[1])) * c[k + 4];
    // Cap the reach so cached beds stay inside the map's margin.
    const radius = Math.min(2.6, collar + (tree ? .9 : .75) * (.6 + .5 * c[k + 4]) + .15 * footSnow(c[k + 15]));
    return roots.bed(c[k], c[k + 2], radius, c[k + 6], c[k + 7], c[k + 12]);
  }

  function gather(cache: Map<number, Float32Array>, make: typeof plantBrush, reach: number, all: boolean, count: number, grass: boolean) {
    const { x, z } = camera.position, lim = reach + step + 2;
    const span = Math.ceil(lim / CELL), ci = Math.floor(x / CELL), cj = Math.floor(z / CELL);
    for (let i = ci - span; i <= ci + span; i++) for (let j = cj - span; j <= cj + span; j++) {
      const dx = (i + .5) * CELL - x, dz = (j + .5) * CELL - z, d = Math.hypot(dx, dz);
      if (d > lim + CELL * .71) continue;
      // A wide cone leaves room to turn between rebuilds. Brush near the
      // eye, and further out toward the sun, stays for its shadows.
      const guard = grass ? 16 : 40;
      if (!all && d > guard) {
        const along = (dx * dir.x + dz * dir.z) / d;
        if (along < Math.cos(Math.min(Math.PI, cone + Math.asin(Math.min(1, (CELL * .71 + step + 3) / d))))) {
          if (grass || d > CAST_FAR + step + 2 + CELL * .71) continue;
          // Keep the cell only if its shadow runs toward the view.
          const flat = Math.hypot(sun.x, sun.z) || 1;
          const throwLength = Math.min(40, 8 * flat / Math.max(sun.y, .1));
          const tx = dx - sun.x / flat * throwLength, tz = dz - sun.z / flat * throwLength;
          const td = Math.hypot(tx, tz) || 1;
          if (td > 24 && (tx * dir.x + tz * dir.z) / td < .2 && (dx * dir.x + dz * dir.z) < -throwLength - 12) continue;
        }
      }
      const c = fetchCell(cache, make, i, j);
      for (let k = 0; k < c.length; k += RECORD) {
        const ex = c[k] - x, ez = c[k + 2] - z, e2 = ex * ex + ez * ez;
        if (e2 > lim * lim) continue;
        const e = Math.sqrt(e2);
        const near = Math.max(0, e - step - 2);
        const keep = grass
          ? 1 - (1 - KEEP) * THREE.MathUtils.smoothstep(near, range.x, range.y)
          : 1 - (1 - BRUSH_KEEP) * THREE.MathUtils.smoothstep(near, BRUSH_FULL, range.z * .8);
        if (c[k + 12] > keep * (grass ? 1.2 : 1 + BRUSH_FADE)) continue;
        if (count === capacity) return count;
        sources[count] = c; offsets[count] = k;
        const bin = BINS - 1 - Math.min(BINS - 1, Math.floor(e / (range.z + step + 2) * BINS));
        slots[count] = bin; bins[bin + 1]++;
        count++;
      }
    }
    return count;
  }

  function evict(cache: Map<number, Float32Array>) {
    if (cache.size < 900) return;
    const ci = Math.floor(camera.position.x / CELL), cj = Math.floor(camera.position.z / CELL);
    for (const key of cache.keys()) {
      const i = Math.round(key / 65536), j = key - i * 65536;
      if (Math.abs(i - ci) > 12 || Math.abs(j - cj) > 12) cache.delete(key);
    }
  }

  return {
    update(_s, rear, cut) {
      camera.getWorldDirection(dir);
      const flat = Math.hypot(dir.x, dir.z);
      dir.set(dir.x / (flat || 1), 0, dir.z / (flat || 1));
      const all = !!rear || world.wetness.value > 0 || flat < .5;
      const moved = Math.hypot(camera.position.x - last.x, camera.position.z - last.z);
      // Half the horizontal field of view plus the turn allowed before
      // the next rebuild. Looking down widens the footprint on the ground.
      const half = Math.atan(Math.atan(1 / camera.projectionMatrix.elements[0]) > 0 ? 1 / camera.projectionMatrix.elements[0] / flat : 0);
      cone = half + .3;
      if (moved > step || all !== lastAll || (!all && (dir.dot(lastDir) < .96 || cone > lastCone + .05)) || (cut && moved > .01)) {
        last.copy(camera.position); lastDir.copy(dir); lastAll = all; lastCone = cone;
        evict(brushCells); evict(grassCells);
        bins.fill(0);
        brushCount = bush ? 0 : gather(brushCells, plantBrush, range.z, all, 0, false);
        const count = gather(grassCells, plantGrass, range.y, all, brushCount, true);
        for (let b = 0; b < BINS; b++) bins[b + 1] += bins[b];
        for (let i = 0; i < count; i++) {
          const c = sources[i], k = offsets[i], o = bins[slots[i]]++ * RECORD;
          for (let f = 0; f < RECORD; f++) store[o + f] = c[k + f];
        }
        grown?.rebuild(sources, offsets, brushCount, all, dir, !!cut);
        mesh.count = core.count = count;
        mesh.visible = core.visible = count > 0;
        if (count) {
          mesh.instanceMatrix.clearUpdateRanges();
          mesh.instanceMatrix.addUpdateRange(0, count * RECORD);
          mesh.instanceMatrix.needsUpdate = true;
        }
      }
      bush?.update?.(_s, rear, cut);
      if (roots.texture.version !== stamped) {
        stamped = roots.texture.version;
        for (let i = 0; i < brushCount; i++) {
          const c = sources[i], k = offsets[i];
          const d = Math.hypot(c[k] - camera.position.x, c[k + 2] - camera.position.z);
          if (d > contact) continue;
          let prints = footprints.get(c);
          if (!prints) footprints.set(c, prints = []);
          const n = k / RECORD;
          // Follow the plant's own fade and reach zero inside the limit.
          const left = 1 - (1 - BRUSH_KEEP) * THREE.MathUtils.smoothstep(d, BRUSH_FULL, range.z * .8);
          const thin = THREE.MathUtils.smoothstep((left * (1 + BRUSH_FADE) - c[k + 12]) / BRUSH_FADE, 0, 1);
          const strength = thin * (1 - THREE.MathUtils.smoothstep(d, contact - 16, contact));
          if (strength <= 0) continue;
          roots.lay(prints[n] ??= bedOf(c, k), strength);
        }
      }
    },
    dispose() { depth.dispose(); grown?.dispose(); bush?.dispose?.(); },
  };
}
