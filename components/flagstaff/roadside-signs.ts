import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { chamferBox, finish, hash, own } from "./roadside-finish";
import { sawn, settle, fenceFinish } from "./roadside-timber";
import type { World } from "./world";

const projector = "getSpotLightInfo( spotLight, geometryPosition, directLight );";
const shade = "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";

// Retroreflective return. The lobe is evaluated beside the direct light
// so that it shares the headlamp's shadow test, but it bypasses the
// Lambert cosine: sheeting returns light toward its source.
function retro(chunk: string, gain: number) {
  const start = chunk.indexOf(projector);
  const end = chunk.indexOf(shade, start);
  if (start < 0 || end < 0) return chunk;
  const body = chunk.slice(start + projector.length, end);
  return chunk.slice(0, start) + projector + `
  #if UNROLLED_LOOP_INDEX == 0
    float rsBack = 0.;
    if (spotLight.color.r > 0.) {
      vec3 offset = spotLight.position - geometryPosition;
      float range = length(offset);
      // Spill above and beside the dipped beam.
      float cone = smoothstep(.80, .985, dot(directLight.direction, spotLight.direction));
      // Observation angle between lamp and eye, in degrees.
      float obs = degrees(acos(clamp(dot(geometryViewDir, directLight.direction), -1., 1.)));
      float lobe = exp(-obs * .4) * .75 + .25 * exp(-obs * .1);
      // Entrance angle: prismatic sheeting holds up to about 40 degrees.
      float entrance = smoothstep(.25, .8, dot(nonPerturbedNormal, directLight.direction));
      float reach = 1. - smoothstep(.6, 1., range / spotLight.distance);
      rsBack = ${gain.toFixed(2)} * cone * lobe * entrance * reach / (1. + range * range / 900.);
      if (rsBack > 1e-4) directLight.visible = true;
    }
    vec3 rsLit = directLight.color;
    directLight.color = vec3(1.);
  #endif
` + body + `
  #if UNROLLED_LOOP_INDEX == 0
    totalEmissiveRadiance += rsFilm * rsBack * directLight.color.g * normalize(spotLight.color + 1e-3) * 1.7;
    directLight.color = rsLit * directLight.color;
  #endif
` + chunk.slice(end);
}

/** Sign sheeting (with a map) or a moulded delineator lens (without). */
export function retroSheet(world: World, options: THREE.MeshStandardMaterialParameters, layers?: THREE.DataArrayTexture) {
  const sheet = new THREE.MeshStandardMaterial({ ...options, roughness: options.map || layers ? .38 : .3 });
  const lens = !options.map && !layers;
  if (lens) sheet.defines = { ...sheet.defines, USE_UV: 1 };
  if (layers) own(sheet, layers);
  return finish(world, sheet, {
    key: lens ? "lens" : layers ? "sheets" : "sheet",
    uniforms: layers ? { rsSheets: { value: layers } } : {},
    vertexHead: lens ? "" : "attribute vec4 rsSheet; varying vec4 vSheet; varying vec2 vSheetUv;",
    // rsSheet: layer, seed, and plate coordinates in metres with y up.
    vertex: lens ? "" : "vSheet = rsSheet; vSheetUv = uv;",
    head: lens ? "" : `varying vec4 vSheet; varying vec2 vSheetUv;
      ${layers ? "uniform highp sampler2DArray rsSheets;" : ""}`,
    replace: layers ? [["#include <map_fragment>", "diffuseColor *= texture(rsSheets, vec3(vSheetUv, vSheet.x));"]] : [],
    surface: lens ? `
      vec2 edge = abs(vUv - .5);
      float span = max(fwidth(vUv.x), fwidth(vUv.y));
      float rim = smoothstep(.40, .49, max(edge.x, edge.y)) * (1. - smoothstep(.08, .42, span));
      vec3 rsFilm = diffuseColor.rgb * (1. - rim);
      diffuseColor.rgb *= 1. - .73 * rim;
      totalEmissiveRadiance *= (1. - rim) * .6;
      #if NUM_HEMI_LIGHTS > 0
        totalEmissiveRadiance *= saturate(hemisphereLights[0].skyColor.b);
      #endif
    ` : `
      float seed = vSheet.y;
      vec2 m = vSheet.zw;
      float px = max(fwidth(m.x), fwidth(m.y));
      vec3 ink = diffuseColor.rgb;
      float age = fract(seed * 5.17);
      vec4 n = rsNoise(m * .9 + seed * 11.);
      vec4 f = rsNoise(m * 4.3 + seed * 3.);
      // Years of high-altitude sun chalk the coloured films.
      float lum = dot(ink, vec3(.3, .59, .11));
      float fade = (.04 + .2 * age) * saturate(.8 + .3 * n.r);
      vec3 c = mix(ink, vec3(lum) * 1.05 + .02, fade * .5);
      c *= .9 + .08 * (1. - age);
      // Road dust climbs from the lower edge; rain leaves faint tracks.
      float runs = rsNoise(vec2(m.x * 5. + seed, m.y * .35)).g;
      float dust = saturate(.04 + .06 * n.g + .2 * (1. - smoothstep(-.5, 0., m.y)) * (.6 + .4 * age) + .06 * smoothstep(1., 2.5, runs));
      c = mix(c, vec3(.20, .17, .13), dust * .5);
      // Sealed cells of prismatic sheeting, visible only up close.
      vec2 cell = mat2(.7071, .7071, -.7071, .7071) * m / .045;
      float cw = px / .045;
      float seams = max(rsGroove(cell.x, .06, cw), rsGroove(cell.y, .06, cw));
      float glint = (rsHash(floor(cell) + seed * 50.) - .5) * rsResolve(cw);
      c *= 1. - .12 * seams * rsResolve(cw);
      float film = smoothstep(.02, .25, max(ink.r, max(ink.g, ink.b)));
      vec3 rsFilm = ink * film * (1. - .45 * age) * (1. - .6 * dust) * (1. + .25 * glint - .4 * seams) * (1. + .08 * n.r);
      diffuseColor.rgb = c * (1. - .15 * rsWet);
      roughnessFactor = mix(.32 + .25 * age + .4 * dust + .05 * f.b, .15, rsWet);
      totalEmissiveRadiance = emissive * c * .7;
      #if NUM_HEMI_LIGHTS > 0
        totalEmissiveRadiance *= saturate(hemisphereLights[0].skyColor.b);
      #endif
    `,
    direct: chunk => retro(chunk, lens ? 14 : 6),
  });
}

/** Tag a plate in its own upright frame before it is placed. */
export function tagSheet(g: THREE.BufferGeometry, layer: number, seed: number) {
  const p = g.getAttribute("position");
  const data = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) data.set([layer, seed, p.getX(i), p.getY(i)], i * 4);
  g.setAttribute("rsSheet", new THREE.BufferAttribute(data, 4));
  return g;
}

/** Pack equally sized legend canvases into one array texture. */
export function sheetArray(canvases: HTMLCanvasElement[]) {
  const size = canvases[0].width;
  const data = new Uint8Array(size * size * 4 * canvases.length);
  canvases.forEach((canvas, i) => {
    const pixels = canvas.getContext("2d")!.getImageData(0, 0, size, size).data;
    // Array textures are not flipped on upload.
    for (let y = 0; y < size; y++) data.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), (i * size + size - 1 - y) * size * 4);
  });
  const map = new THREE.DataArrayTexture(data, size, size, canvases.length);
  map.colorSpace = THREE.SRGBColorSpace;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

/** Mill-finish aluminium backs and galvanized channel posts. */
export function postSteel(world: World, steel: THREE.MeshStandardMaterial, web: boolean) {
  steel.color.setRGB(.52, .53, .53);
  steel.metalness = web ? .75 : .6;
  steel.roughness = web ? .55 : .6;
  return finish(world, steel, {
    key: web ? "web" : "steel",
    vertexHead: "attribute float rsRise; varying float vRise; varying vec3 vPlace;",
    vertex: "vRise = rsRise; vPlace = position;",
    head: "varying float vRise; varying vec3 vPlace;",
    surface: `
      vec2 m = vec2(vPlace.x + vPlace.z, vPlace.y);
      vec4 n = rsNoise(m * vec2(1.3, .4));
      vec4 f = rsNoise(m * 6.);
      float runs = rsNoise(vec2(m.x * 7., m.y * .5)).g;
      vec3 c = diffuseColor.rgb * (1. + .08 * n.r + .05 * f.b);
      float grime = saturate(.18 * smoothstep(.5, 2.5, runs) + (1. - smoothstep(0., .7 + .2 * n.g, vRise)) * .8);
      float rust = (1. - smoothstep(-.1, .25 + .15 * n.r, vRise)) * ${web ? ".7" : ".5"};
      c = mix(c, vec3(.20, .17, .13), grime * .7);
      c = mix(c, vec3(.17, .08, .04), rust);
      diffuseColor.rgb = c;
      metalnessFactor = metalness * (1. - .8 * max(grime, rust));
      roughnessFactor = clamp(roughness + .1 * n.g + .3 * grime - .2 * rsWet, .2, 1.);
    `,
  });
}

export function tagRise(g: THREE.BufferGeometry, base: number) {
  const p = g.getAttribute("position");
  const data = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) data[i] = p.getY(i) - base;
  g.setAttribute("rsRise", new THREE.BufferAttribute(data, 1));
  return g;
}

/** Routed and painted timber board. */
export function routedBoard(world: World, map: THREE.Texture) {
  return finish(world, new THREE.MeshStandardMaterial({ map, roughness: .7 }), {
    key: "board",
    uniforms: { rsTimber: { value: world.texture("timber", "color") } },
    head: "uniform sampler2D rsTimber;",
    surface: `
      vec2 texel = 1. / vec2(textureSize(map, 0));
      vec2 m = vMapUv * vec2(1., texel.x / texel.y) * 1.6;
      float g = clamp(texture2D(rsTimber, vec2(.23 + .14 * abs(fract(m.y * 2.5) * 2. - 1.), m.x * .7)).g / .059, .4, 1.8);
      vec4 n = rsNoise(m * 1.3);
      float paint = smoothstep(.25, .5, diffuseColor.g);
      // Sandblasted ground shows raised grain; lettering stays smoother.
      vec3 c = diffuseColor.rgb * mix(mix(1., g, .7) * (1. + .1 * n.r), 1. + .04 * n.g, paint);
      float wear = smoothstep(1.6, 2.6, rsNoise(m * 9.).b + n.g * .5) * paint;
      c = mix(c, vec3(.12, .08, .05), wear * .6);
      c = mix(c, vec3(dot(c, vec3(.33))), .15 * (1. - paint));
      diffuseColor.rgb = c;
      roughnessFactor = mix(.85, .55, paint) - .25 * rsWet;
      #ifndef RS_MOBILE
        float px = fwidth(m.x);
        normal = rsBump(normal, (.0025 * paint + .0008 * g * (1. - paint)) * (1. - smoothstep(.003, .015, px)));
      #endif
    `,
  });
}

/** Collapse a trailhead sign's separate meshes into one draw per material. */
export function consolidate(world: World, group: THREE.Group, wood?: THREE.Material) {
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const timber = wood ? fenceFinish(world, new THREE.Color(1.8, .95, .56)) : null;
  const put = (m: THREE.Material, g: THREE.BufferGeometry) => {
    if (!batches.has(m)) batches.set(m, []);
    batches.get(m)!.push(g);
  };
  for (const child of [...group.children]) {
    if (!(child instanceof THREE.Mesh)) continue;
    child.updateMatrix();
    const source = child.geometry as THREE.BoxGeometry;
    const box = source.parameters;
    const seed = hash(group.position.x + child.position.x, child.position.y);
    const stock = () => {
      const g = sawn(chamferBox(box.width, box.height, box.depth, .012), seed).applyMatrix4(child.matrix);
      const colors = new Float32Array(g.getAttribute("position").count * 3).fill(1);
      g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      return settle(g, () => 0, 0);
    };
    if (Array.isArray(child.material)) {
      const face = child.material[4] as THREE.MeshStandardMaterial;
      put(timber!, stock());
      put(routedBoard(world, face.map!), new THREE.PlaneGeometry(box.width - .024, box.height - .024)
        .translate(0, 0, box.depth / 2 + .002).applyMatrix4(child.matrix));
    } else if (child.material === wood) {
      put(timber!, stock());
    } else {
      const g = (source as THREE.BufferGeometry).clone().applyMatrix4(child.matrix);
      g.clearGroups();
      put(child.material, g);
    }
    group.remove(child);
    source.dispose();
  }
  for (const [m, list] of batches) {
    const mesh = new THREE.Mesh(list.length > 1 ? mergeGeometries(list) : list[0], m);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
}
