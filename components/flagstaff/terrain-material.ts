import * as THREE from "three";
import type { World } from "./world";
import { canopyShadow, rootOcclusion } from "./forest-shadows";
import { gravelShader } from "./gravel-shader";
import { reliefMap } from "./terrain-relief";
import { settle } from "./r5/loading-ready";
import { distantRidges } from "./ridge-light";
import { distantGrass } from "./distant-grass";
import { groundShader } from "./terrain-gfx";
import { landform } from "./landform-switch";
import { terrainCache } from "./terrain-cache";
import { landformGround } from "./landform-gfx";
import { groundDirect, groundLive, groundTerrain } from "./r5/ground-terrain";
import { shrubBeds } from "./undergrowth-ground";
import { bushBeds } from "./bush/grounding-beds";
import { bushActive } from "./bush/lead-switch";

export async function terrainMaterial(world: World, radius: number, anchor: THREE.Vector3, exposure: Uint8Array) {
  const aerial = [world.photo("near"), world.photo("west"), world.photo("regional")];
  const canopy = await canopyShadow(world);
  const early = settle(world.signal, "relief");
  if (early) await early;
  const roots = rootOcclusion(world);
  const relief = reliefMap(world.grids[0], world.grids.find(grid => grid.step === 8)!,
    world.grids.find(grid => grid.step === 1 && grid.z > 4800)!, world, exposure);
  const material = new THREE.MeshStandardMaterial({ name: "Flagstaff scree, granite and snow" });
  material.defines = { ...material.defines, GROUND_CONTACT: 1 };
  if (world.mobile) material.defines.MOBILE_GROUND = 1;
  let [groundFunctions, groundShade] = landformGround(groundShader(functions, shade));
  const uniforms = {
    eastPhoto: { value: aerial[0] },
    westPhoto: { value: aerial[1] },
    farPhoto: { value: aerial[2] },
    crownShadow: { value: canopy },
    crownBounds: { value: canopy.userData.bounds },
    nearOcclusion: { value: roots.texture },
    nearBounds: { value: roots.bounds },
    eastRelief: { value: relief.texture },
    reliefBounds: { value: relief.bounds },
    ridgeBounds: { value: relief.regionalBounds },
    walkerBounds: { value: relief.walkerBounds },
    slabBounds: { value: relief.slabBounds },
    detailedPeaks: { value: Number(relief.detailedPeaks) },
    summitSun: { value: world.sunDirection },
    earthColor: { value: world.texture("ground", "color") },
    terrainScans: { value: world.terrainScans },
    earthArm: { value: world.texture("ground", "arm") },
    stoneColor: { value: world.texture("rock", "color") },
    screeColor: { value: world.texture("gravel", "color") },
    wetness: world.wetness,
  };
  if (landform) [groundFunctions, groundShade] = await groundTerrain(world, [groundFunctions, groundShade]);
  const cache = landform && world.renderer && !world.mobile ? terrainCache(world, anchor, uniforms, groundFunctions, groundShade, groundDirect(world)) : null;
  if (cache) { groundFunctions = cache.functions; groundShade = cache.shade; }
  if (roots.beds) groundShade = groundShade.replace(distantGrass, () => distantGrass + (bushActive(world) ? bushBeds : shrubBeds));
  groundShade = groundLive(world, groundShade);
  // Both passes use the driver's position. Using the shadow camera here
  // would make the terrain change shape as the sun moved. The final row
  // reaches the parent cell before the CPU rolls the local grid forward.
  const terrainVertex = (source: string, shadow: boolean) => source
    .replace("#include <common>", `
      #include <common>
      attribute vec3 surface, parentNormal, parentSurface;
      attribute vec4 parentCell;
      uniform vec3 terrainAnchor;
      uniform sampler2D earthArm;
      varying vec3 vTerrain, vClimate, vSlope;
      varying vec4 vReceiverPlane;
    `)
    .replace("#include <displacementmap_vertex>", `
      vec2 offset = abs(position.xz - terrainAnchor.xz) * parentCell.w;
      float morph = smoothstep(${radius*.67}, ${radius-1}., max(offset.x,offset.y));
      transformed = mix(position,parentCell.xyz,morph);
      vClimate = mix(surface,parentSurface,morph);
      // Blend relief at the two fixed survey points. Sampling along the
      // moving vertex would drag it through unrelated bumps in the scan.
      float range = distance(transformed, terrainAnchor);
      if (range < 48. && vClimate.z > 4.6) {
        float relief = textureLod(earthArm, position.xz / 2.51, 4.).b;
        if (morph > 0.) relief = mix(relief, textureLod(earthArm, parentCell.xz / 2.51, 4.).b, morph);
        transformed.y += .14 * (relief - .5) * smoothstep(4.6, 6., vClimate.z)
          * (1. - smoothstep(14., 48., range));
      }
      vTerrain = transformed;
      ${shadow ? "" : `
      vSlope = mix(objectNormal,parentNormal,morph);
      transformedNormal = mat3(viewMatrix)*normalize(vSlope);
      #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
        vReceiverPlane = vec4((directionalShadowMatrix[0]*vec4(vSlope,0.)).xyz,
                              dot(vSlope,vTerrain-cameraPosition));
      #endif
      `}
    `);
  const terrainAnchor = { value: anchor };
  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { terrainAnchor, earthArm: uniforms.earthArm });
    shader.vertexShader = terrainVertex(shader.vertexShader, true);
  };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms, cache?.uniforms, { terrainAnchor });
    shader.vertexShader = terrainVertex(shader.vertexShader, false)
      .replace("#include <project_vertex>", `
        #include <project_vertex>
        // The air is fully opaque by 11.5 km. Clip the last ring before
        // the 14.1 km haze cutoff. Keeping discard out of this otherwise
        // opaque material lets hidden terrain fail depth testing early.
        if (range > 12000.) {
          float limit = gl_Position.w + (length(mvPosition.xyz) - 12500.) * .0001;
          gl_Position.z = max(gl_Position.z, limit);
        }
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + groundFunctions)
      .replace("#include <map_fragment>", groundShade)
      .replace("#include <opaque_fragment>", `
        // At this grazing angle the water mirrors the low sky. The
        // shared air pass then places the glints behind the nearer city.
        if (vTerrain.x > 4750. && vTerrain.x < 9920. && vTerrain.z > -7600. && vTerrain.z < 3660.) {
          vec2 waterUV = (vec2(3328.5,1088.5) + vTerrain.xz/32.) / atlas;
          float lake = textureGrad(eastRelief,waterUV,atlasDx/32.,atlasDy/32.).r;
          vec3 sky = vec3(.53,.76,.99) * min(1.,directionalLights[0].color.r*.245);
          outgoingLight = mix(outgoingLight,sky,.87*lake);
        }
        // At the far silhouette a multisampled pixel can resolve its
        // depth to the sky, bypassing the subsequent atmospheric pass.
        // Bring those edge samples into range of the hazy sky as well.
        outgoingLight = mix(outgoingLight, vec3(.84,.72,.65)*min(1.,directionalLights[0].color.r*.22), smoothstep(11700.,12400.,viewDistance));
        #include <opaque_fragment>
      `)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = groundRoughness;")
      .replace("#include <normal_fragment_maps>", `
        normal = normalize(mat3(viewMatrix) * (slope + detail));
      `)
      .replace("#include <lights_fragment_begin>", `
        // Approximate the smooth ground between survey vertices by
        // projecting the receiver onto their interpolated tangent planes.
        // This keeps thin branch shadows from kinking across the ditch.
        float bank = 1. - smoothstep(6.,11.,vClimate.z);
        float offset = .56*(vReceiverPlane.w-dot(vSlope,vTerrain-cameraPosition));
        vec4 receiver = vec4(vReceiverPlane.xyz*clamp(offset,-.04,.055)*bank,0.);
        ${THREE.ShaderChunk.lights_fragment_begin
          .replace("vDirectionalShadowCoord[ i ]", "vDirectionalShadowCoord[ i ] + receiver")
          .replace("directionalLightShadow.shadowRadius", "directionalLightShadow.shadowRadius*(1.+.74*bank)")}
      `)
      .replace("#include <aomap_fragment>", `
        reflectedLight.directDiffuse *= sunlight;
        reflectedLight.directDiffuse += ridgeSunlight;
        reflectedLight.directSpecular *= sunlight;
        reflectedLight.indirectDiffuse *= ambient;
        reflectedLight.indirectSpecular *= ambient;
      `);
  };
  return { material, depth, cache, dispose() {
    cache?.dispose();
    depth.dispose();
    canopy.dispose();
    relief.texture.dispose();
  } };
}

// Use the same world-aligned stone on the DEM and the fractured outcrops.
// The second projection has a different scale and vertical orientation.
// Low-frequency offsets keep the scan's light and dark regions from lining
// up into a checkerboard on the long exposed cuts above Gregory Canyon.
export const cliffShader = /* glsl */ `
float cliffHash(vec2 v) {
  vec3 p = fract(v.xyx * vec3(.1031,.1030,.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float field(vec2 p, out vec2 gradient) {
  vec2 a = floor(p), f = fract(p);
  vec2 t = f*f*(3. - 2.*f);
  vec2 left = vec2(cliffHash(a),cliffHash(a+vec2(0,1)));
  vec2 right = vec2(cliffHash(a+vec2(1,0)),cliffHash(a+1.));
  vec2 row = mix(left,right,t.x);
  gradient = 6.*f*(1.-f)*vec2(mix(right.x-left.x,right.y-left.y,t.y),row.y-row.x);
  return mix(row.x,row.y,t.y);
}
float field(vec2 p) {
  vec2 unused;
  return field(p,unused);
}
vec3 cliffWeights(vec3 n) {
  // Taper grazing projections to zero before normalising. A projection
  // that disappears at the cutoff contributes no colour or normal jump.
  vec3 w = max(n*n*n*n - .016, vec3(0.));
  return w / dot(w, vec3(1.));
}
vec3 cliffCoords(vec3 p) {
  vec2 u = p.xz * .168 + vec2(.086,.108) * p.y;
  // Large offsets can fold the projection back on itself, stretching
  // individual grains into streaks across an entire overhang.
  vec2 warp = vec2(field(u),field(u.yx-18.5)) - .5;
  return p / 2.55 + .52 * vec3(warp.x, .55 * (warp.x - warp.y), warp.y);
}
// A single offset from the packed scan is enough for shallow relief.
// Project onto the surface first, then into each world-aligned texture.
// Limit the offset on edge-on slopes and when a pixel spans many grains.
vec3 surfaceRay(vec3 point, vec3 n) {
  float pixel = max(length(dFdx(point)),length(dFdy(point)));
  float weight = (1.-smoothstep(.008,.032,pixel))*(1.-smoothstep(6.,16.,length(vViewPosition)));
  vec3 eye = normalize(vViewPosition)*mat3(viewMatrix);
  float facing = dot(eye,n);
  return (eye-n*facing)*(weight/max(facing,.34));
}
vec3 cliffOffset(vec3 ray, float height) {
  return ray*clamp(.038*(height-.5),-.009,.009)/2.55;
}
vec3 triSample(sampler2D tex, vec3 p, vec3 w, vec3 dx, vec3 dy) {
  vec3 sampleRGB = vec3(0.);
  if (w.x > 0.) sampleRGB += textureGrad(tex,p.zy,dx.zy,dy.zy).rgb * w.x;
  if (w.y > 0.) sampleRGB += textureGrad(tex,p.xz,dx.xz,dy.xz).rgb * w.y;
  if (w.z > 0.) sampleRGB += textureGrad(tex,p.xy,dx.xy,dy.xy).rgb * w.z;
  return sampleRGB;
}
vec3 cliffColor(sampler2D tex, vec3 point, vec3 q, vec3 w, vec3 dx, vec3 dy, out vec3 fracture) {
  vec3 mainScan = triSample(tex,q,w,dx,dy);
  const vec3 scale = vec3(.392,-.46,.49);
  vec3 secondary = triSample(tex,q*scale+.37,w,dx*scale,dy*scale);
  // Iron-rich patches and cooler, worn stone. Use the scan itself for fine
  // boundaries, with broader variation following the tilted strata.
  float oxide = field(point.xz*.21 + point.y*.44);
  float weathering = smoothstep(.29,.66, oxide + 1.9*(secondary.g-mainScan.g));
  vec3 stain = mix(vec3(.74,1.14,1.55),vec3(1.05,1.16,1.19),weathering);
  vec3 grain = mix(mainScan, secondary, .12+.41*weathering);
  // Dark vertical runnels open along the weak bands in the scan. The
  // weathering is world-aligned across each rock and the adjacent cut.
  float wash = field(point.xz*1.14 + vec2(.087,-.06)*point.y);
  float seam = (1.-smoothstep(.023,.077, grain.g)) * smoothstep(.24,.78,wash);
  vec3 mineral = max(vec3(.012),grain*1.23-vec3(.035,.019,.011)) * stain * vec3(1.05,1.08,1.11);
  float visible = 1.-smoothstep(21.,78.,length(vViewPosition));
  const vec3 bedAxis = vec3(-.24,.61,-.39);
  const vec3 jointAxis = vec3(.74,-.18,.65);
  float bed = dot(point,bedAxis) + .32*oxide + .085*wash;
  // At the lower cut the scan already has the warmth of freshly exposed
  // stone. Let the grey-brown weathering follow the tilted beds without
  // amplifying the scan's red channel a second time in the sun.
  float lower = 1.-smoothstep(1820.,1910.,point.y);
  if (lower > 0.) {
    float layer = field(vec2(bed,dot(point.xz,vec2(.18,.13)))) + .18*(grain.g-.1);
    float iron = smoothstep(.22,.9,layer+.28*(wash-.5)+.34*(grain.r-.18));
    float value = dot(grain,vec3(.24,.66,.10));
    vec3 worn = value * vec3(1.07,.96,.84);
    vec3 cut = grain * vec3(1.04,1.04,1.09);
    mineral = mix(mineral,mix(worn,cut,.18+.65*iron),lower);
  }
  fracture = vec3(0.);
  if (visible > 0.) {
    // Short steep joints cross the sloping beds. The scan chips their
    // edges and the two sides of a split catch opposite directions of light.
    float joint = dot(point,jointAxis) + .56*abs(oxide-.51) - .093*wash;
    float chip = abs(field(vec2(bed,joint)*2.9)-.47);
    const vec2 period = vec2(.56,1.14);
    vec2 layer = vec2(bed,joint)/period;
    vec2 drift = vec2(cliffHash(vec2(floor(layer.x),12.)),cliffHash(vec2(floor(layer.y),31.)));
    vec2 d = (fract(layer)-.5+.39*(drift-.5))*period + vec2(.082,-.139)*(grain.g-.24+chip);
    vec2 open = smoothstep(vec2(.18,.12),vec2(.72,.67),vec2(oxide,1.-wash)+.9*(.18-chip));
    vec2 width = vec2(.0017,.0028) + vec2(.004,.007)*open;
    // Project the pixel footprint across each split.
    // The supplied gradients remain valid inside the bedrock branch.
    vec2 across = abs(vec2(dot(bedAxis,dx),dot(jointAxis,dx)))
                + abs(vec2(dot(bedAxis,dy),dot(jointAxis,dy)));
    vec2 edge = width + (.5*2.55)*across;
    vec2 fade = visible * open * width/edge * (1.-smoothstep(.03,.09,edge));
    vec2 split = 1.-smoothstep(.2*edge,1.45*edge,abs(d));
    vec2 lip = 1.-smoothstep(1.1*edge,3.65*edge,abs(d));
    vec2 bevel = (lip-split)*sign(d)*fade;
    fracture = -.96*(bedAxis*bevel.x + jointAxis*bevel.y);
    vec2 cavity = fade*(.18*lip+.71*split);
    // Small exposed grains on the upper lip are paler than the old
    // weathering. Their brightness follows the same filtered scan.
    float fleck = dot(max(bevel,vec2(0.)),vec2(.31,.42))*smoothstep(.03,.18,mainScan.g);
    mineral *= (1.-cavity.x)*(1.-cavity.y)*(1.+fleck);
  }
  return mineral * (1.-.51*seam) * mix(.85,1.12,wash);
}
`;

const functions = cliffShader + /* glsl */ `
${gravelShader}
varying vec3 vTerrain, vClimate, vSlope;
varying vec4 vReceiverPlane;
uniform sampler2D eastPhoto, westPhoto, farPhoto;
uniform sampler2D earthColor, earthArm, screeColor, stoneColor;
// Layers in viewer.ts: soil normal + hay, snow relief, rock normal and ARM.
uniform highp sampler2DArray terrainScans;
uniform sampler2D crownShadow;
uniform vec4 crownBounds;
uniform sampler2D nearOcclusion;
uniform vec4 nearBounds;
uniform sampler2D eastRelief;
uniform vec4 reliefBounds, ridgeBounds, walkerBounds, slabBounds;
uniform vec3 summitSun;
uniform float detailedPeaks;
uniform float wetness;

// Soft tile edges keep the real canopy, buildings and field boundaries
// continuous where the four USGS aerial photos overlap.
vec3 orthophoto(vec3 point, float range, vec2 dx, vec2 dy) {
  vec2 p = point.xz;
  vec2 east = (p - vec2(-1664., 896.)) / vec2(2944., 2048.);
  vec2 west = (p - vec2(-6144., 1536.)) / vec2(6144., 6656.);
  vec2 farUV = (p - vec2(-16384., -14336.)) / 32768.;
  vec2 city = (p - vec2(-128.,-1536.)) / 5120.;
  vec2 a = min(east, 1. - east);
  vec2 b = min(west, 1. - west);
  vec2 c = min(city, 1. - city);
  // Most pixels need just one photograph. Use the world gradients from
  // before the tile selection, including the original sharpening biases.
  float eastWeight = smoothstep(.0,.12,min(a.x,a.y));
  vec3 ascent = vec3(0.);
  if (eastWeight > 0.) {
    const vec2 scale = exp2(-.5)/vec2(2944.,-2048.);
    ascent = textureGrad(eastPhoto,vec2(east.x,1.-east.y),dx*scale,dy*scale).rgb;
    if (eastWeight == 1.) return ascent;
  }
  // The regional tile and city inset share a 4096 x 2304 atlas so the
  // complete lighting pass fits the WebGL2 minimum of 16 texture units.
  float walker = smoothstep(5050.,6900.,cameraPosition.z)
               * smoothstep(6900.,7740.,p.y) * smoothstep(500.,1050.,range);
  // At the far ridge resolve stands of trees. The bright gaps between
  // individual crowns otherwise form rows on the foreshortened slope.
  float ridge = smoothstep(950.,2050.,range);
  float westWeight = smoothstep(.0,mix(.09,.033,walker),min(b.x,b.y));
  vec3 regional = vec3(0.), pass = vec3(0.);
  if (westWeight < 1.) {
    const vec2 scale = vec2(.5625,-1.)/32768.;
    regional = textureGrad(farPhoto,vec2(.5625*farUV.x,1.-farUV.y),dx*scale,dy*scale).rgb;
  }
  if (westWeight > 0.) {
    vec2 scale = exp2(-.35)/vec2(6144.,-6656.) * (1. + 1.6*ridge);
    pass = textureGrad(westPhoto,vec2(west.x,1.-west.y),dx*scale,dy*scale).rgb;
  }
  // Keep buildings and tree canopies readable at the grazing angle from
  // Panorama Point. A separate orthophoto covers Boulder and the CU campus.
  float cityBlend = smoothstep(.0,.085,min(c.x,c.y)) * smoothstep(310.,690.,p.x);
  if (cityBlend > 0.) {
    // Mapped roofs and crowns now interrupt the skyline. Retain the
    // street grid underneath, with anisotropic filtering at grazing angles.
    const vec2 scale = vec2(.4375,-1.);
    vec2 base = vec2(.5625,1.) + city*scale;
    vec3 blocks = textureGrad(farPhoto,base,dx*scale/6554.,dy*scale/6554.).rgb;
    blocks = max(vec3(.01),blocks*vec3(1.18,.98,.88)-vec3(.006,.01,.008));
    regional = mix(regional,blocks,cityBlend);
  }
  // The pasture on the west side of Walker Ranch lies within 200 m of
  // this image edge. A broad seam there would erase the individual trees.
  if (westWeight > 0. && walker > 0.) {
    float lod = max(0.,log2(range/950.));
    vec2 xy = vec2(west.x,1.-west.y);
    vec3 fine = textureLod(westPhoto,xy,lod).rgb;
    vec3 low = textureLod(westPhoto,xy,lod+1.75).rgb;
    // Keep the smaller tree groups visible without ringing their crowns.
    vec3 detail = clamp(fine-low,vec3(-.075),vec3(.054));
    pass = mix(pass,max(vec3(.011),fine+mix(.55,-.62,ridge)*detail),walker);
  }
  return mix(mix(regional,pass,westWeight),ascent,eastWeight);
}

`;

const shade = /* glsl */ `
  float viewDistance = length(vViewPosition);
  vec3 slope = normalize(vSlope);
  float groundUp = slope.y;
  vec2 reliefUV = (vTerrain.xz - reliefBounds.xy) / reliefBounds.zw;
  vec2 inset = min(reliefUV, 1. - reliefUV);
  // The relief atlas lacks the graded cut. Keep its raw normals off the
  // ditch and the bank, where they can turn soil into rock as we approach.
  float surveyWeight = smoothstep(6., 14., vClimate.z);
  float highRes = smoothstep(.0, .064, min(inset.x, inset.y)) * smoothstep(15., 56., viewDistance);
  vec2 ridgeUV = (vTerrain.xz - ridgeBounds.xy) / ridgeBounds.zw;
  vec2 insetRidge = min(ridgeUV, 1. - ridgeUV);
  float ridges = smoothstep(.0,.038,min(insetRidge.x,insetRidge.y)) * smoothstep(135.,310.,viewDistance);
  vec2 atlas = vec2(textureSize(eastRelief, 0));
  vec2 regionUV = (vec2(2048.,0.) + ridgeUV * ridgeBounds.zw / 8.) / atlas;
  vec2 eastUV = reliefUV * vec2(2048.,1536.) / atlas;
  // One-metre Walker DEM on the last meadow and its rocky ridge.
  // The strips overlap in the atlas to keep filtered normals continuous.
  if (vTerrain.z > walkerBounds.y) {
    vec2 local = vTerrain.xz - walkerBounds.xy;
    vec2 border = min(local, walkerBounds.zw - local);
    highRes = smoothstep(0.,42.,min(border.x,border.y)) * smoothstep(14.,50.,viewDistance);
    eastUV = (vec2(2048.,1216.) + local + step(304.,local.y)*vec2(576.,-288.)) / atlas;
  }
  // Skip both atlas scales on unmodified near terrain. Only the narrow
  // overlap between surveys needs samples from both sides of the atlas.
  float recovered = max(ridges,highRes) * surveyWeight;
  vec2 groundDx = dFdx(vTerrain.xz), groundDy = dFdy(vTerrain.xz);
  vec2 atlasDx = groundDx/atlas, atlasDy = groundDy/atlas;
  vec4 scan = vec4(.5,.5,1.,0.), broad = scan;
  if (recovered > 0. && highRes < 1.) {
    scan = textureGrad(eastRelief,regionUV,atlasDx/8.,atlasDy/8.);
    broad = textureLod(eastRelief,regionUV,2.);
  }
  if (recovered > 0. && highRes > 0.) {
    scan = mix(scan,textureGrad(eastRelief,eastUV,atlasDx,atlasDy),highRes);
    broad = mix(broad,textureLod(eastRelief,eastUV,2.5),highRes);
  }
  // Resolve the sloping edges of individual sandstone fins. Alpha in
  // this tile distinguishes bare rock from forest in the aligned aerial.
  vec2 slab = (vTerrain.xz-slabBounds.xy)/slabBounds.zw;
  vec2 inside = min(slab,1.-slab);
  float formation = smoothstep(.0,.12,min(inside.x,inside.y));
  float exposed = 0.;
  if (formation > 0.) {
    vec2 uv = (vec2(3328.,0.) + slab*slabBounds.zw*.5)/atlas;
    vec4 rock = textureGrad(eastRelief,uv,.5*atlasDx,.5*atlasDy);
    vec4 mass = textureLod(eastRelief,uv,2.6);
    exposed = rock.a;
    rock.a = clamp(3.*length(rock.rg-mass.rg),0.,1.);
    mass.a = rock.a;
    scan = mix(scan,rock,formation);
    broad = mix(broad,mass,formation);
    recovered = max(recovered,formation);
  }
  vec2 tilt = scan.rg * 2. - 1.;
  vec3 surveyed = vec3(tilt.x, sqrt(max(.001, 1. - dot(tilt,tilt))), tilt.y);
  // Preserve the short lips of rock on the lower slope, even where a
  // single terrain triangle spans multiple ledges. Boost only the residual
  // relative to the broader slope, preserving the mountain's silhouette.
  vec2 residual = scan.rg - broad.rg;
  // The nearly vertical backs of the Flatirons are only a few samples
  // across. Amplifying each stair step produces a row of vertical ribs.
  float wallWeight = formation * smoothstep(.38,.6,exposed) * (1.-smoothstep(.4,.8,surveyed.y));
  surveyed.xz += residual * mix(2.4,-1.34,wallWeight);
  slope = normalize(mix(slope, surveyed, recovered));
  float distant = recovered * smoothstep(75., 175., viewDistance);
  float ledge = smoothstep(.09,.47, scan.a + length(residual)*1.1)
      * smoothstep(.05,.28,broad.a) * distant * mix(.42,1.,highRes);
  float shelter = mix(1., max(.24, mix(scan.b,broad.b,.68*wallWeight)*1.85 - .85), distant);
  // Foothill grass uses the photo to locate clearings even at distances
  // where the close-up soil takes no color from the photo.
  float foothills = 1.-smoothstep(2590.,3150.,vTerrain.z);
  float soilTint = smoothstep(8.,85.,viewDistance);
  vec3 photo = vec3(0.);
  if (soilTint > 0. || foothills > 0.) photo = orthophoto(vTerrain,viewDistance,groundDx,groundDy);
  vec3 detail = vec3(0.);
  float groundRoughness = .95;
  vec2 shadowUV = (vTerrain.xz - crownBounds.xy) / crownBounds.zw;
  vec2 margin = min(shadowUV, 1. - shadowUV);
  vec2 transmission = texture2D(crownShadow, shadowUV).rg;
  float edgeFade = smoothstep(0., .02, min(margin.x, margin.y));
  float shade = (1. - transmission.g) * edgeFade;
  // The common receiver blends in projected crowns as the local map
  // tapers out. Applying their transmission again would double the shade.
  float sunlight = 1.;
  float ambient = mix(vClimate.y, shelter, distant) * (1. - shade*.89);
  ${distantRidges}
  // Remove a little of the summer green from the ortho, but retain shadows
  // under distant trees and the road grid on the plains.
  vec3 hills = photo * vec3(.89, .79, .78) + vec3(.009, .008, .007);
  // At the valley scale the original canopy is visible in the photos,
  // including single sunlit trees. Preserve those contrasts in the shade.
  float valley = ridges * (1.-highRes) * smoothstep(380.,850.,viewDistance) * (1.-.8*overlook);
  hills = mix(hills, max(vec3(.018),hills*1.64 - vec3(.019,.028,.021)),valley);
  // The wooded side of Gregory Canyon was in deep shadow during the
  // aerial survey. Separate dark canopy texture from that broad shade
  // before illuminating it from the east in the morning.
  vec2 west = (vTerrain.xz-vec2(-6144.,1536.))/vec2(6144.,6656.);
  vec2 westEdge = min(west, 1.-west);
  float forestFade = smoothstep(.002,.021,min(westEdge.x,westEdge.y))
                   * smoothstep(460.,950.,viewDistance) * (1.-smoothstep(2600.,5200.,viewDistance));
  if (forestFade > 0.) {
    float level = max(0.,log2(viewDistance/1080.));
    vec2 lookup = vec2(west.x,1.-west.y);
    vec3 fine = textureLod(westPhoto,lookup,level).rgb;
    vec3 block = textureLod(westPhoto,lookup,level+2.).rgb;
    float crowns = smoothstep(-.004,.016,block.g-block.r) * (1.-smoothstep(.08,.18,block.g));
    // Preserve crown-sized changes even in the darkest parts of the
    // aerial sample. The local green contrast survives deep blue shade.
    float contrast = (fine.g-block.g)/(.025+block.g);
    float grain = clamp(.94+mix(3.4,1.52,overlook)*contrast,.16,2.14);
    vec3 pine = vec3(.068,.081,.066)+(.53*fine.g-.025);
    float woods = forestFade*crowns;
    hills = mix(hills,pine*grain,woods);
    sunlight *= 1.-woods*.68*(1.-smoothstep(-.32,.32,contrast));
  }
  hills = mix(hills, vec3(.122,.085,.058), ledge*.75);
  if (formation > 0.) {
    // Bright east faces, cooler edges on the north side and streaks of
    // late snow in shaded cracks. Vary the strata along the tilted beds.
    vec2 bed = vec2(vTerrain.x + .32*vTerrain.z,
                    vTerrain.y + 1.18*vTerrain.x - .12*vTerrain.z);
    float bands = field(bed * vec2(.037,.27));
    float grain = field(vTerrain.xz*.31 + vTerrain.y*.14);
    float sandstone = smoothstep(.28,.57,exposed);
    float cliff = smoothstep(.43,.81,1.-slope.y);
    float bare = max(sandstone,cliff);
    // A side projection breaks up the stretched overhead photograph
    // along cliff walls. Use the broad fissures of the Tiger Rock scan.
    vec2 wall = vec2(vTerrain.x+.53*vTerrain.z, vTerrain.y+.38*vTerrain.x);
    float mineral = textureLod(stoneColor,wall*.017,5.).g;
    float cracks = field(vec2(bed.x*.12,bed.y*.052)+.32*grain);
    vec3 face = mix(vec3(.098,.082,.074),vec3(.39,.252,.175),exposed);
    face *= (.08+.8*bands+.39*grain+clamp(2.1*mineral,.06,.49))*(.55+.45*shelter);
    face *= mix(.49,1.31,smoothstep(.16,.81,cracks));
    vec3 trees = vec3(.046,.067,.048)*(.38+3.2*exposed+.39*grain);
    float pocket = .51*(1.-scan.b) + .23*grain + .44*bands - .22*slope.z;
    float snow = smoothstep(.657,.78,pocket)*smoothstep(.21,.64,slope.y);
    vec3 rock = mix(mix(trees,face,bare),vec3(.74,.79,.86),snow);
    hills = mix(hills,rock,formation);
  }
  // The projected footprint at Walker Ranch crosses several metres of
  // pasture per pixel. Switch to broader winter cover before the two-metre
  // hay tile and the small melt pockets can form a pattern at that scale.
  #ifdef MOBILE_GROUND
    const float winterRange = 305.;
    const float soilFootprint = .17;
    const float normalFootprint = .115;
    const float bias = 1.;
    const float chipScale = .58;
  #else
    const float winterRange = 630.;
    const float soilFootprint = .24;
    const float normalFootprint = .16;
    const float bias = exp2(-.55);
    const float chipScale = .58*exp2(-.4);
  #endif
  // Blend the two scales of cover as their features become subpixel.
  // Measure one pixel at the surface depth, perpendicular to the view.
  // A grazing slope stretches only one axis and should retain detail on
  // the other. Cap the cost of unusually narrow, high-resolution views.
  float pixelWidth = abs(dFdy(vViewPosition.y/vViewPosition.z)*vViewPosition.z);
  float farBlend = max(smoothstep(.09,soilFootprint,pixelWidth),
                       smoothstep(.42*winterRange,.78*winterRange,viewDistance));
  float grassCover = 1.;
  if (farBlend > 0. && viewDistance < winterRange) {
    // Use the aerial to preserve the shape of clearings. Rotate and bend
    // the broad relief over the slope so exposed patches follow the hill
    // instead of running parallel to the rows of the survey.
    const mat2 wind = mat2(.8,.6,-.6,.8);
    vec2 site = wind*vTerrain.xz;
    float drift = field(.026*site + .013*vTerrain.y);
    // The two projections have independent orientations and periods.
    // Hardware mip filtering removes small flecks as the slope recedes.
    vec2 coverUV = site/93. + vec2(.32,-.19)*drift;
    vec3 cover = textureGrad(earthArm,coverUV,wind*groundDx/93.,wind*groundDy/93.).rgb;
    vec2 pockets = vTerrain.xz/51. + vec2(.12,.22)*drift;
    float flecks = textureGrad(terrainScans,vec3(pockets,1.),groundDx/51.,groundDy/51.).b-.5;
    float grain = clamp(3.5*(cover.r-.8) + 2.4*(cover.b-.5) + 1.8*flecks,-.45,.45);
    float clearing = smoothstep(.014,.16,dot(photo,vec3(.28,.6,.12)));
    float cliff = 1.-smoothstep(.59,.88,groundUp);
    float pasture = smoothstep(5450.,7150.,vTerrain.z)*smoothstep(.71,.95,groundUp);
    vec3 ground = mix(vec3(.14,.092,.049),vec3(.237,.203,.158),pasture);
    ground = mix(ground,vec3(.136,.089,.066),cliff);
    ground *= (.61+.49*clearing)*(1.-.33*shade)*(.75+.44*drift+.87*grain);
    float coverDepth = vClimate.x + .58*(drift-.5) - .56*grain - .48*cliff - .1*shade + .04*pasture;
    float snow = smoothstep(.34,.66,coverDepth)*smoothstep(4.53,6.,vClimate.z);
    vec3 winter = mix(ground*(1.-.37*wetness),vec3(.71,.775,.84)*(1.+.19*grain),snow);
    float winterWeight = 1.-smoothstep(65.,winterRange,viewDistance);
    hills = mix(hills,winter,winterWeight);
    grassCover = 1.-snow*winterWeight;
  }
  diffuseColor.rgb = hills;
  if (farBlend < 1.) {
    vec2 p = vTerrain.xz;
    float large = field(p*.032);
    float drift = field(p*.071 + .76*large);
    float soilNoise = field(p*.41 + vTerrain.y*.086);
    // A clump spans about 55 cm. Fade its contrast when the footprint
    // exceeds a quarter of a clump, before it can sparkle on distant slopes.
    float pixelSpan = max(length(groundDx),length(groundDy));
    float grains = .5;
    if (pixelSpan < .55) grains = mix(field(p*1.82),.5,smoothstep(.14,.55,pixelSpan));
    float mottling = 0.27*large + 0.32*drift + 0.25*soilNoise + 0.16*grains;

    // Drift each orientation independently over the broad soil patches.
    // Both scans retain the small-scale relief. Their dark tufts no longer
    // line up every few metres along a straight bank.
    vec2 uv = p / 2.51 + .77*vec2(drift,large) + .13*vec2(soilNoise,drift);
    vec2 uv2 = vec2(-p.y,p.x) * (.593/2.51) + .62*vec2(large,drift) - .09*soilNoise;
    vec3 a = texture2D(earthArm, uv).rgb;
    vec3 b = texture2D(earthArm, uv2).rgb;
    float blend = smoothstep(.39,.61,.65*soilNoise+.35*grains+.57*(b.b-a.b));
    vec3 data = mix(a, b, blend);
    // Grass Ground supplies the depth of the sod and the withered mat
    // above it. Keep the undisturbed heights for biome and snow masks.
    vec3 ray = surfaceRay(vTerrain,slope);
    vec2 shift = ray.xz*clamp(.052*(data.b-.5),-.007,.007);
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    vec2 dx2 = dFdx(uv2), dy2 = dFdy(uv2);
    vec2 sod = uv + shift/2.51;
    vec2 sod2 = uv2 + vec2(-shift.y,shift.x)*(.593/2.51);
    vec3 dirt = vec3(0.);
    // Once the camera can no longer resolve the grain, keep the survey
    // normals and let the colour and height maps carry the larger patches.
    float normalWeight = 1.-smoothstep(.056,normalFootprint,pixelWidth);
    // The normal's alpha holds the withered grass photograph. At the
    // verge, use its individual stems from these same two filtered taps.
    vec3 soil = vec3(0.,0.,.555);
    if (blend < 1.) {
      dirt = textureGrad(earthColor,sod,dx*bias,dy*bias).rgb;
      if (normalWeight > 0.) {
        vec3 n = textureGrad(terrainScans,vec3(sod,0.),dx,dy).rga;
        soil = vec3(n.xy*2.-1.,n.z);
      }
    }
    if (blend > 0.) {
      dirt = mix(dirt,textureGrad(earthColor,sod2,dx2*bias,dy2*bias).rgb,blend);
      if (normalWeight > 0.) {
        vec3 n2 = textureGrad(terrainScans,vec3(sod2,0.),dx2,dy2).rga;
        n2.xy = n2.xy*2.-1.;
        soil = mix(soil,vec3(n2.y,-n2.x,n2.z),blend);
      }
    }
    vec3 roughSoil = vec3(soil.x, 0., soil.y);

    // Exposed broken rock is most common on the benches below the cut.
    vec3 flakes = texture2D(earthArm, p*.087+.31*vec2(soilNoise,drift)).rgb;
    float cavities = clamp((1.-data.r)*.66+(1.-flakes.r)*.32, .0,.5);
    float rubble = smoothstep(.22,.45, 1.-slope.y+.74*cavities+.2*(grains-.5));
    vec3 w = cliffWeights(slope);
    vec3 q = cliffCoords(vTerrain);
    vec3 qx = dFdx(q), qy = dFdy(q);
    // A flat bench can be entirely soil even at the highest point in the
    // rock scan. Loose scree has its own projection on these benches.
    float mantle = slope.y + .23*(mottling-.5) + .19*data.b - .21*ledge;
    vec3 mineral = vec3(0.);
    if (mantle < .88 + .19) {
      if (w.x > 0.) mineral += textureGrad(terrainScans,vec3(q.zy,3.),qx.zy,qy.zy).rgb*w.x;
      if (w.y > 0.) mineral += textureGrad(terrainScans,vec3(q.xz,3.),qx.xz,qy.xz).rgb*w.y;
      if (w.z > 0.) mineral += textureGrad(terrainScans,vec3(q.xy,3.),qx.xy,qy.xy).rgb*w.z;
    }
    float bedrock = 1. - smoothstep(.59, .88, mantle - .19*mineral.b);
    q += cliffOffset(ray,mineral.b);
    vec3 roughStone = vec3(0.);
    if (bedrock > 0. && normalWeight > 0.) {
      if (w.x > 0.) roughStone.zy += (textureGrad(terrainScans,vec3(q.zy,2.),qx.zy,qy.zy).rg*2.-1.)*w.x;
      if (w.y > 0.) roughStone.xz += (textureGrad(terrainScans,vec3(q.xz,2.),qx.xz,qy.xz).rg*2.-1.)*w.y;
      if (w.z > 0.) roughStone.xy += (textureGrad(terrainScans,vec3(q.xy,2.),qx.xy,qy.xy).rg*2.-1.)*w.z;
    }
    // Carry the ribbon's world-space gravel around the toe of the bank.
    // Let it thin in irregular patches, keeping full coverage at the join.
    float washout = 1.68*(soilNoise-.5) + .86*(grains-.5) + 1.5*(flakes.b-.5);
    float verge = 1. - smoothstep(4.4, max(4.88,5.65 + washout), vClimate.z);
    float openGround = smoothstep(.012, .16, dot(photo, vec3(.28,.6,.12)));
    vec2 rootUV = (p-nearBounds.xy) / nearBounds.zw;
    float roots = 0.;
    if (all(lessThan(abs(rootUV-.5),vec2(.5)))) roots = textureLod(nearOcclusion,rootUV,0.).r;
    // Needle duff and bare mineral soil under pine crowns. Disturbance
    // follows the tree inventory and naturally extends onto meadow edges.
    float duff = smoothstep(.05, .54, shade+roots*.85+.38*(soilNoise-.5)+.64*(flakes.b-.5));
    // Pale grass crowns stand above darker earth. The broad scan breaks
    // the mat into patches that survive when individual stems mip away.
    // Use the unshifted relief so the patches stay fixed while driving.
    float tuft = smoothstep(.29,.71,.58*soilNoise + .42*drift
                          + 1.45*(data.b-.5) + 1.12*(flakes.b-.5) + .84*(data.r-.8));
    // Recover shoots from the living grass in the scan before grading the
    // dormant cover. This confines the spring colour to real leaf shapes.
    float shoots = smoothstep(.005,.025,dirt.g-.70*dirt.r-.10*dirt.b);
    dirt = max(vec3(.008),dirt*1.27-vec3(.041,.032,.013));
    // Expose red mineral soil through the dry mat. Cooler, leached earth
    // survives in the drainage while rusty needles collect under crowns.
    float clay = smoothstep(.31,.71,.52*large + .48*soilNoise + data.b-.5);
    vec3 bareSoil = mix(vec3(.46,.47,.77),vec3(.79,.49,.49),clay);
    dirt *= mix(bareSoil,vec3(1.12,1.08,1.11),tuft) * (.48 + 1.02*mottling);
    dirt *= mix(vec3(1.),vec3(.82,.58,.46),duff);
    dirt *= mix(1., .63 + .46*openGround, soilTint);
    vec3 rock = vec3(0.);
    if (bedrock > 0.) {
      vec3 fracture;
      rock = cliffColor(stoneColor,vTerrain,q,w,qx,qy,fracture);
      roughStone += fracture;
    }
    // Dry grass yields to loose, angular stones at the foot of the cut.
    // Project at a larger scale than the road mix so the gravel sizes vary.
    bool nearTrail = p.y > 7327. && p.y < 7351. && p.x < -3831. && p.x > -3870.;
    vec3 talus = vec3(0.);
    if ((rubble > 0. && bedrock < 1.) || nearTrail) {
      talus = textureGrad(screeColor,sod2*.58,dx2*chipScale,dy2*chipScale).rgb;
      // Let the brighter chips project through the soil. Use the same
      // coverage for colour and relief so small stones catch the light.
      float chip = clamp(4.7*(talus.g-.16) + 1.6*(.5-data.b),-.98,.98);
      rubble += rubble*(1.-rubble)*chip;
      vec3 chips = talus*mix(vec3(.62,.67,.69),vec3(.91,.77,.62),clay);
      dirt = mix(dirt, chips*(.47+.72*grains+.29*chip), rubble*.79);
    }
    float frost = smoothstep(5450., 6250., p.y) * smoothstep(.74,.95,slope.y);
    // Break up the dry grass at the scale of the soil patches and tufts.
    // Using only the broad drift here paints long pale bands across a cut.
    float lower = foothills*openGround*(1.-duff)*(1.-bedrock)*(1.-verge)
                  * smoothstep(.24,.8,.64*mottling+.36*tuft);
    float pasture = max(.5*lower,smoothstep(6750.,7210.,p.y))*smoothstep(.75,.93,slope.y);
    dirt = mix(dirt, dirt*vec3(1.44,1.55,1.78) + vec3(.041,.043,.045), frost*(.44+.56*tuft));
    float footpath = 0.;
    vec2 hayUV = .5*p + .26*vec2(soilNoise,drift);
    vec2 hx = dFdx(hayUV), hy = dFdy(hayUV);
    if (pasture > .0) {
      // At Walker Ranch bent stems trap pale hoarfrost. The luminance and
      // occlusion of the 2 m withered grass scan share the normal's alpha.
      // Break the weave into tufts where the wind has turned the grass.
      vec2 bent = hayUV + .5*shift;
      #ifdef MOBILE_GROUND
      float clumps = textureGrad(terrainScans,vec3(bent,0.),hx,hy).a;
      #else
      float blades = textureGrad(terrainScans,vec3(bent,0.),hx*exp2(-.67),hy*exp2(-.67)).a;
      const float matScale = .62*exp2(-.43);
      float mat = textureGrad(terrainScans,vec3(vec2(bent.y,-bent.x)*.62,0.),
        vec2(hx.y,-hx.x)*matScale,vec2(hy.y,-hy.x)*matScale).a;
      float clumps = mix(blades,mat,smoothstep(.27,.72,soilNoise+.21*(grains-.5)));
      #endif
      float stems = smoothstep(.26,.77,.46*data.r+.47*data.b+.36*(flakes.b-.5));
      float weave = clamp(1.+5.6*(clumps-.555)+.49*(stems-.5)+.53*(grains-.5),.17,1.9);
      // Dry stems on the lower banks are warmer than the frosted pasture.
      vec3 straw = mix(vec3(.269,.238,.198), vec3(.226,.176,.119), foothills)
                 * weave*(.39+.42*mottling+.68*tuft);
      // Hoarfrost settles on the pale tips. Beneath the flattened hay
      // leave patches of darker, warm earth visible between tufts.
      float strawTips = smoothstep(.26,.69,.52*stems + .48*tuft + 1.15*(clumps-.555));
      straw *= mix(vec3(.86,.69,.58),vec3(1.07,1.09,1.13),strawTips);
      dirt = mix(dirt, straw, pasture*(.69+.24*strawTips-.29*duff));
      if (nearTrail) {
        // Keep this distance field in sync with walkerTrailDistance.
        float u = -3832.13-p.x;
        float trail = 7330.+.95*smoothstep(0.,3.,u)+.10*u;
        float trace = length(vec2(p.y-trail,min(.0,u)));
        footpath = (1.-smoothstep(.108,.21,trace+.11*(data.b-.5)+.04*(grains-.5)))
                   * (1.-smoothstep(9.,19.,u));
      }
    }
    // Keep broad clods visible after the individual grains mip away.
    // Both scales reuse filtered occlusion and height from the sod scan.
    float clods = 1.32*(flakes.r-.8) + .64*(flakes.b-.5);
    float relief = clamp(1.8*(data.r-.8) + .9*(data.b-.5) + clods,-.38,.32);
    dirt *= 1. + relief;
    // Flattened stems and old seed heads remain along the undisturbed lip
    // above the gravel. Thin the mat in the pine shade and on loose rock.
    float ditch = 1.-smoothstep(6.,12.,vClimate.z-.8*washout);
    float matCover = mix(.32*foothills+.37*tuft,1.,ditch)*(.57+.43*tuft)*smoothstep(.56,.84,groundUp)
                     * (1.-.78*rubble)*(1.-.73*duff)*(1.-.74*frost)*(1.-bedrock);
    float stem = clamp(8.4*(soil.z-.555),-1.,1.)*normalWeight;
    float strawTip = smoothstep(.05,.64,stem+.15*(grains+tuft-1.));
    dirt *= 1.+matCover*(.63*stem-.085);
    dirt += vec3(.16,.109,.051)*(strawTip*matCover);
    // Keep clusters of straw and dark litter visible as the fine stems
    // mip away. Use the same filtered scan at both scales of the bank.
    float groundCover = matCover*(tuft-.5) - .31*duff;
    dirt *= 1. + smoothstep(7.,24.,viewDistance)*(.69*groundCover+.76*relief);
    // Iron-stained recesses stay darker than exposed ribs on the cut.
    vec3 terrainColor = mix(dirt, rock * (.33 + .54*drift + .71*mineral.b), bedrock);
    if (verge > 0.) {
      mat2 frame;
      vec3 patchUV = gravelPatch(p/3.,frame);
      vec3 gravel = textureGrad(screeColor,patchUV.xy,frame*groundDx/3.,frame*groundDy/3.).rgb;
      // Let raised grains break up the smooth gravel fade. Match the road
      // exactly at full coverage and leave the biome masks undisturbed.
      float grit = clamp(4.2*(gravel.g-.17) - relief - .68*stem - .53*(tuft-.5),-.99,.99);
      float fringe = verge*(1.-verge);
      terrainColor = mix(terrainColor, gravelSurface(gravel,patchUV.z,p.y), verge + fringe*grit);
      terrainColor *= 1.-fringe*(.2+.85*cavities+.32*matCover);
    }
    terrainColor = mix(terrainColor,talus*vec3(.57,.52,.49),footpath);
    vec3 packedData = mix(data, mineral, bedrock);
    detail = mix(roughSoil, roughStone, bedrock) * .86;

    // Use the surveyed slope and world-space drift for the melt line.
    // Blending in the lighting normal or fine scan with eye distance
    // makes snowbanks spread as the car approaches. Filter only the edge.
    float exposedRock = 1. - smoothstep(.59, .88, groundUp + .23*(mottling-.5));
    float hollows = .70*(.5-flakes.b) + .16*(grains-.5);
    float retention = vClimate.x + .78*(mottling-.5) + .42*(drift-.5)
                    + hollows - exposedRock*.48 - .13*verge - .39*roots - .092*duff - footpath*.78;
    // The two-metre snow scan shares the hay footprint. Leave parallax
    // out of this projection so thawing patches never follow the eye.
    vec3 powder = vec3(0.);
    // Loose grit melts notches into the ploughed edge. Anchor the
    // scallops to unshifted ground heights and stay off the road mesh.
    float cut = clamp(.42*(grains-.5)+.13*washout+.39*(data.b-.5),-.115,.24);
    float snowMargin = smoothstep(4.53,4.95,vClimate.z-cut);
    if (retention > .31 && snowMargin > 0. && normalWeight > 0.) {
      vec2 snowUV = hayUV + .78*vec2(drift,large);
      powder = textureGrad(terrainScans,vec3(snowUV,1.),hx,hy).rgb - .5;
      // Suppress the isolated dark pit that otherwise repeats every tile.
      powder.b = max(-.21,powder.b);
      powder *= smoothstep(.31,.41,retention)*normalWeight;
    }
    float melt = retention + .12*powder.b;
    float feather = .034 + min(.3, .65*fwidth(melt));
    float snow = smoothstep(.49-feather,.49+feather,melt)*snowMargin;
    float crustEdge = 1.-smoothstep(.01,.17,abs(retention-.49));
    // Water gathers in fine dirt just below the receding edge.
    float thaw = smoothstep(.26,.51,retention)*(1.-verge);
    float moisture = max(wetness,thaw*clamp(.43+1.1*cavities-.42*relief,.38,.86));
    // The lowest banks green up first. At elevation just a few sheltered
    // shoots show through damp soil beside the retreating snow.
    float green = shoots*matCover*(1.-verge)*(1.-footpath)
                  * min(1.,.12+.72*foothills+.66*thaw);
    vec3 grass = vec3(.116,.154,.042)*(.7+.41*tuft+.43*stem+.62*relief);
    terrainColor = mix(terrainColor,grass,green);
    terrainColor *= 1. - .37*moisture;
    float snowRoughness = .87;
    if (snow > 0.) {
      // Wind-polished ridges catch light above cooler pockets. Road grit
      // and needle litter stain the collapsing rim more than deep snow.
      float silt = smoothstep(.05,.37,.64*(.5-flakes.b) - .52*powder.b
                            + .34*verge + .09*duff + .21*roots + .13*crustEdge);
      float depth = clamp(.54 + .85*powder.b + .32*(grains-.5) + .22*(drift-.5),0.,1.);
      vec3 crust = mix(vec3(.58,.69,.81),vec3(.88,.90,.92),depth);
      crust *= mix(vec3(1.),vec3(.68,.61,.53),silt);
      crust *= (1.-.18*crustEdge) * (1.-.11*shade) * (1.+.52*powder.b);
      crust *= 1. + relief*(.24+.6*crustEdge);
      float litter = smoothstep(.74,.97, data.b+.34*duff+.32*(1.-data.r));
      terrainColor = mix(terrainColor, crust, snow*(1.-(.14+.34*crustEdge)*litter));
      detail = mix(detail, vec3(powder.r,0.,powder.g)*1.84, snow*(.93-.39*crustEdge));
      snowRoughness = .91-.12*depth-.12*moisture-.05*crustEdge;
    }
    terrainColor *= 1. - .68*roots;
    #ifndef MOBILE_GROUND
    // Round the melt lip over the broader bank. Bending it around each
    // grain produces sharp glints in low sun. Use the same XZ gradient
    // for loose chips and limit tilt on near-vertical faces.
    float driftDepth = snowMargin*smoothstep(.40,.69,retention-.22*(.5-flakes.b));
    float ridge = (mix(.024,.008,exposedRock)+.08*(1.-snowMargin))*driftDepth
                + (.017*rubble*(1.-bedrock)*(talus.g-.16)+.004*stem*matCover)*(1.-driftDepth);
    vec2 gradient = (dFdx(ridge)*groundDy.yx - dFdy(ridge)*groundDx.yx)*vec2(1.,-1.);
    float det = groundDx.x*groundDy.y - groundDx.y*groundDy.x;
    detail.xz -= gradient * (.3*sign(det)*inversesqrt(.09*det*det+dot(gradient,gradient)+1e-16));
    #endif
    detail -= slope * dot(detail, slope);
    // At the join, remove the soil normal and converge on the shoulder's
    // mean gravel response. Otherwise a dark line follows the mesh edge.
    detail *= (1.-verge) * (1.+(.38*pasture-.56*footpath)*(1.-snow));
    // Merge all channels into the orthophoto, including the illumination.
    // Otherwise AO and specular response cut off at a single distance.
    float surfaceAO = mix(.37 + .63*packedData.r, clamp(.96+.37*powder.b,.68,1.), snow);
    float roughnessNear = mix(clamp(packedData.g - .28*moisture, .48, .98), snowRoughness, snow);
    roughnessNear = mix(roughnessNear, .916, verge);
    ambient = mix(mix(ambient*surfaceAO, .93, verge), ambient, farBlend);
    groundRoughness = mix(roughnessNear, groundRoughness, farBlend);
    diffuseColor.rgb = mix(terrainColor, hills, farBlend);
    detail *= normalWeight*(1. - farBlend);
    float turf = (1.-snow)*(1.-bedrock)*(1.-verge)*(1.-footpath)*(1.-duff)*(1.-.8*rubble);
    grassCover = mix(turf,grassCover,farBlend);
  }
  ${distantGrass}
  diffuseColor.rgb *= mix(1., shelter, .78) * (1. - .37*ledge);
`;
