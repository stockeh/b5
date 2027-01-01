import * as THREE from "three";
import { gravelShader } from "./gravel-shader";
import { rootOcclusion } from "./forest-shadows";
import { fractureShader } from "./road-fracture";
import type { tireMarks } from "./tire-marks";
import type { World } from "./world";

type Reflection = { texture: THREE.Texture; matrix: THREE.Matrix4 };

// Keep all layers in one shadow-receiving material. This also prevents the
// striping from z-fighting with the pavement at grazing angles.
export function upgradedPavement(world: World, mirror: Reflection | null, marks: ReturnType<typeof tireMarks>) {
  const gravel = world.texture("gravel", "color");
  const gravelNormal = world.texture("gravel", "normal");
  const gravelArm = world.texture("gravel", "arm");
  const contact = rootOcclusion(world);
  const material = new THREE.MeshPhysicalMaterial({
    name: "Epoxy, asphalt and gravel",
    map: world.texture("asphalt", "color"),
    normalMap: world.texture("asphalt", "normal"),
    roughnessMap: world.texture("asphalt", "arm"),
    clearcoat: world.wetness.value > 0 ? 1 : 0,
    roughness: 1,
    metalness: 0,
  });
  material.defines = { ...material.defines, GROUND_CONTACT: 1, ROAD_RELIEF: world.mobile ? 0 : 4 };
  material.customProgramCacheKey = () => (mirror ? "road2-mirror" : "road2");
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      ...marks.uniforms,
      wetness: world.wetness,
      terrainScans: { value: world.terrainScans },
      nearOcclusion: { value: contact.texture },
      nearBounds: { value: contact.bounds },
      gravel: { value: gravel },
      gravelNormal: { value: gravelNormal },
      gravelArm: { value: gravelArm },
    });
    if (mirror) {
      shader.uniforms.mirrorImage = { value: mirror.texture };
      shader.uniforms.mirrorView = { value: mirror.matrix };
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `
        #include <common>
        // Share the fragment stage's unit. B is height in this ARM map.
        uniform sampler2D roughnessMap;
        attribute vec2 finish;
        varying float laneOffset;
        varying vec4 roadSection;
        ${mirror ? "uniform mat4 mirrorView; varying vec4 projectedRoad;" : ""}
      `,
      )
      .replace(
        "#include <displacementmap_vertex>",
        `
        // B holds the scan's height, centred on 0.5.
        float aggregate = textureLod(roughnessMap, uv / 2.08, 4.).b;
        transformed += normalize(objectNormal) * (aggregate - 0.5) * 0.022;
        roadSection = vec4(position.xz / 3.0, finish.x, length(objectNormal.xz));
        laneOffset = finish.y * 5.;
        ${mirror ? "projectedRoad = mirrorView * vec4(transformed, 1.0);" : ""}
      `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `
        #include <common>
        ${mirror ? "uniform sampler2D mirrorImage; varying vec4 projectedRoad;" : ""}
        ${common}
      `,
      )
      // Use Three's original, unshifted tangent frame for both the height
      // trace and the normal map. Derivatives of the hit UV are discontinuous.
      .replace("#include <normal_fragment_begin>", "")
      .replace("#include <map_fragment>", "#include <normal_fragment_begin>\n" + surface)
      .replace(
        "#include <roughnessmap_fragment>",
        `
        // Tyres polish the exposed high points. Fines stay rough in the
        // recesses. Fresh paint and tar cover the underlying aggregate.
        float roughnessFactor = mix(arm.g + .06, .88, fines) - .07 * burnish - .05 * resurfaced + .1 * fissure;
        // Dusted overband stays close to the mat around it. Any smoother
        // and it turns into a white line when viewed into the sun.
        roughnessFactor -= seam * (.03 * (1. - sealAge) + .1 * wetness);
        roughnessFactor = mix(roughnessFactor, .62 + .14 * (1. - coverage), paint);
        roughnessFactor = clamp(roughnessFactor - .11 * water - .15 * slush, .32, .97);
        roughnessFactor = mix(roughnessFactor, .75 + .14 * chips, frost * (1.-slush));
      `,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `
        aggregateNormal.xy *= max(.18, 1.03 - .55 * paint - .26 * burnish - .2 * seam - .2 * resurfaced);
        aggregateNormal.xy += relief * (1.-frost);
        aggregateNormal.x += beadSlope * (1.-frost) + snowSlope;
        // Gravel UVs are world XZ. Project its slopes onto the surface
        // directly instead of deriving a second tangent frame per pixel.
        vec3 roadNormal = tbn * aggregateNormal;
        if (shoulder > 0.) {
          vec3 tilt = mat3(viewMatrix) * vec3(scree.x, 0., scree.y);
          vec3 gravelNormalView = normal * (scree.z - dot(normal, tilt)) + tilt;
          roadNormal = mix(roadNormal, gravelNormalView, shoulder);
        }
        if (frost > 0.) {
          roadNormal = mix(roadNormal, tbn * vec3(1.38*powder.rg,1.), .84*frost);
        }
        normal = normalize(roadNormal);
      `,
      )
      .replace(
        "#include <clearcoat_normal_fragment_maps>",
        `
        #ifdef USE_CLEARCOAT
          // A damp film follows high points of the aggregate. Water that
          // collects over the stones has a much smoother reflecting surface.
          clearcoatNormal = normalize(mix(nonPerturbedNormal, normal, mix(.62, .09, pool)));
        #endif
      `,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `
        #include <lights_physical_fragment>
        // Millimetre-scale aggregate shadows and masks its own facets at
        // grazing angles, so dry matte asphalt never reaches full Fresnel.
        // Polished wheel paths, repairs, ice and water keep more of it.
        float glaze = saturate(max(.55 * burnish, max(slush, 1.6 * water)));
        glaze = max(glaze, .35 * resurfaced + .3 * paint);
        // Icy, tyre-pressed winter pavement keeps the full response.
        float dryMat = (1. - shoulder) * (1. - frost) * (1. - saturate(1.5*pressed + 2.*slush));
        material.specularF90 = mix(1., mix(.5, .95, glaze) * (1. - .6 * fissure) * (1. - .5 * fines), dryMat);
        material.specularColor *= mix(1., 1. - .5 * fissure, dryMat);
        material.specularColorBlended = material.specularColor;
        #ifdef USE_CLEARCOAT
          // Air/water interface at normal incidence, IOR 1.333.
          material.clearcoatF0 = vec3(0.02037);
          material.clearcoat = water;
          material.clearcoatRoughness = mix(.36 + .11 * arm.g, .085 + .035 * chips, pool);
        #endif
      `,
      )
      .replace(
        "#include <lights_fragment_begin>",
        // Keep the projector profile and shadow test. The first spot is
        // the dipped beam. Leave the rear bulbs and sun on Three's normal.
        THREE.ShaderChunk.lights_fragment_begin.replace(/(getSpotLightInfo[\s\S]*?)(RE_Direct\(.*?\);)/, `$1
          if (directLight.color != vec3(0.)) {
            #if UNROLLED_LOOP_INDEX == 0
              // At a shallow beam angle a single tilted grain can black out
              // an entire pixel. Blend toward the road profile as the angle
              // falls, without changing the normal seen by the sky or sun.
              float lampCosine = max(0., dot(nonPerturbedNormal, directLight.direction));
              float tilt = abs(dot(normal, directLight.direction) - lampCosine);
              float weight = lampCosine / max(.0001, lampCosine + 1.45 * tilt);
              geometryNormal = normalize(mix(nonPerturbedNormal, normal, weight));
            #endif
            $2
            #if UNROLLED_LOOP_INDEX == 0
              geometryNormal = normal;
              if (paint > .001) {
                // Glass beads send a narrow lobe back toward the source.
                // Flooding, wheel wear and snow hide the exposed beads.
                float alignment = dot(geometryViewDir, directLight.direction);
                float beads = paint * (1. - frost) * (1. - .82 * water) * (1. - .58 * slush);
                float backscatter = smoothstep(.991, 1., alignment) * beads;
                reflectedLight.directSpecular += directLight.color * epoxy * backscatter
                  * lampCosine * .8;
              }
            #endif
          }
        `),
      )
      .replace(
        "#include <lights_fragment_maps>",
        `
        #include <lights_fragment_maps>
        ${mirror ? reflection : canopyReflection}
      `,
      )
      .replace(
        "#include <aomap_fragment>",
        `
        reflectedLight.indirectDiffuse *= mix(1.0, arm.r, 0.42) * (1. - .5 * fissure);
        reflectedLight.indirectSpecular *= 1. - .6 * fissure;
        // Keep dusted sealant darker than the mat even against the sun.
        float tar = seam * dryMat * (1. - max(slush, saturate(1.6*water))) * (1. - .4*sealAge);
        reflectedLight.directSpecular *= 1. - .5*tar;
        reflectedLight.indirectSpecular *= 1. - .4*tar;
        // Keep the sun visible in ice and standing water without losing
        // the darker tyre paths to a broad white reflection. Leave low
        // highlights, the reflected sky and the night beams untouched.
        float glare = reflectedLight.directSpecular.g;
        #ifdef USE_CLEARCOAT
          glare += water * clearcoatSpecularDirect.g;
        #endif
        float excess = max(0.,glare-.32)*saturate(directionalLights[0].color.g);
        float gain = .32 + .68 / (1. + (.43 + 1.24*pressed)*excess);
        // Dry binder and dusted sealant keep a restrained sheen into the sun.
        float dryExcess = max(0., glare - .14) * saturate(directionalLights[0].color.g);
        gain = min(gain, mix(1., (.14 + dryExcess / (1. + 1.8*dryExcess)) / max(glare, .14), dryMat * (1. - max(slush, saturate(1.6*water)))));
        reflectedLight.directSpecular *= gain;
        #ifdef USE_CLEARCOAT
          clearcoatSpecularDirect *= gain;
        #endif
      `,
      );
  };
  return material;
}

const common = /* glsl */ `
${gravelShader}
${fractureShader}
// Wetness is fixed at load. Specialize the dry program so it can fold
// away the water film and drainage terms in the normal driving view.
#ifdef USE_CLEARCOAT
  uniform float wetness;
#else
  const float wetness = 0.;
#endif
varying vec4 roadSection;
varying float laneOffset;
uniform sampler2D gravel, gravelNormal, gravelArm;
uniform highp sampler2DArray terrainScans;
uniform sampler2D tireInk;
uniform sampler2D nearOcclusion;
uniform vec4 nearBounds;
uniform vec4 tireStrip;

float roadHash(vec2 cell) {
  vec3 p = fract(cell.xyx * vec3(0.1099, 0.11369, 0.13787));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

float roadNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(roadHash(i), roadHash(i + vec2(1., 0.)), f.x),
    mix(roadHash(i + vec2(0., 1.)), roadHash(i + vec2(1.)), f.x), f.y
  );
}

// Pixel coverage of a stripe. Integrating both edges keeps the distant
// centerlines visible even when a pixel covers both of them.
float stripe(float d, float halfWidth, float pixel) {
  return saturate((d + halfWidth) / pixel + 0.5)
       - saturate((d - halfWidth) / pixel + 0.5);
}

// The second asphalt scan is turned through 90 degrees. The gravel scan
// has only one projection, so its blend is a compile-time zero.
vec2 rotateScan(vec2 uv) { return vec2(-uv.y,uv.x)*.787; }
#if ROAD_RELIEF > 0
float grainHeight(sampler2D scan, vec2 a, vec2 b, vec2 offset, float blend, float lod, float scale) {
  float h = 0.;
  if (blend < 1.) h = textureLod(scan,a+offset,lod).b;
  if (blend > 0.) {
    float k = textureLod(scan,b+rotateScan(offset),lod+log2(.787)).b;
    h = mix(h,k,blend);
  }
  return (h-.5)*scale;
}

// Heights are centred on the mesh, in metres. Aim for one layer per
// filtered texel along the view ray, with more layers at grazing angles.
// Shorten only the last interval so layer changes don't move every hit.
float traceGrains(sampler2D scan, vec2 a, vec2 b, float blend, vec2 slopeUV,
                  float texel, float lod, float scale, float peak) {
  float travel = 2.*peak*length(slopeUV)/texel;
  if (travel < 1.) {
    return clamp(grainHeight(scan,a,b,vec2(0.),blend,lod,scale),-peak,peak);
  }
  // Start all probes at the centre sample, then spread them over the
  // ray. At the one-texel boundary both paths give the same offset.
  slopeUV *= smoothstep(1.,2.,travel);
  float stepH = 2.*peak/min(travel,float(ROAD_RELIEF));
  float previous = peak, previousGap = 0.;
  for (int i=0; i<=ROAD_RELIEF; i++) {
    float height = max(-peak,peak-float(i)*stepH);
    float h = grainHeight(scan,a,b,slopeUV*height,blend,lod,scale);
    float gap = height-clamp(h,-peak,peak);
    if (gap <= 0.) {
      return mix(height,previous,-gap/max(.000001,previousGap-gap));
    }
    previousGap = gap;
    previous = height;
  }
  return -peak;
}
#endif
`;

const surface = /* glsl */ `
  vec2 metres = vMapUv;
  vec2 groundUV = roadSection.xy;
  float treatment = roadSection.z;
  float d = abs(metres.x);
  float s = metres.y;
  float pixel = max(fwidth(metres.x), 0.003);
  // Main ribbon [-1,1] for gravel/ordinary/asphalt openings. Separate
  // spur meshes use [2,3] for a continuous asphalt-to-gravel transition.
  float spur = saturate(abs(treatment));
  float dirt = treatment > 1.5 ? treatment - 2.0 : step(treatment, 0.0);
  float weather = roadNoise(metres * vec2(0.72, 0.21));
  float foothills = 1. - smoothstep(1450., 2850., s);
  // Both ribbons share this colour at the turn, including the highway
  // continuation where longitudinal UVs use a separate set of stations.
  float walker = smoothstep(7235., 7281., groundUV.y * 3.);
  float footprint = max(pixel, fwidth(s));
  float stain = roadNoise(metres * 1.82);
  float age = roadNoise(metres * vec2(0.14, 0.026));
  float runout = roadNoise(vec2(laneOffset, s) * vec2(3.6, .072));
  float side = metres.x < 0. ? -1. : 1.;
  float lane = d - 1.61 + .075 * (weather - .5) + .29 * (age - .5);
  float wheel = abs(abs(lane) - .795);
  float tracks = 1.0 - smoothstep(.1, .62 + .22 * (runout - .5), wheel);
  tracks *= .4 + .42 * age + .22 * stain;
  tracks *= 1.0 - spur;
  // Maintenance history changes every few hundred metres, per lane.
  float stretch = s / 260. + 3.7 * side;
  float history = mix(roadRand(vec2(floor(stretch), 91.)), roadRand(vec2(floor(stretch) + 1., 91.)),
    smoothstep(.82, 1., fract(stretch)));

  // The second sample rotates the scan and its tangent-space normal
  // together. A narrow overlap masks the 2.08 m scan period while
  // keeping both sets of lookups out of most relief probes.
  vec2 a = metres / 2.08;
  vec2 b = rotateScan(a) + vec2(.325, .578);
  float blend = smoothstep(.47, .53, .82 * weather + .18 * stain);
  // Use the undisturbed footprint for mip selection. Parallax across
  // adjacent grains would otherwise make the LOD shimmer during a pan.
  vec2 ax = dFdx(a), ay = dFdy(a);
  #if ROAD_RELIEF == 0
    // A phone pixel usually covers several grains. Filter both scan
    // orientations over a slightly wider footprint instead of moving
    // between individual peaks as the view advances.
    ax *= 1.22;
    ay *= 1.22;
  #endif
  vec2 bx = rotateScan(ax), by = rotateScan(ay);
  vec2 coarseUv = vec2(.77*a.x + .638*a.y, -.638*a.x + .77*a.y) * .43;
  float grainOffset = 0., grainVisibility = 1.;
  float range = length(vViewPosition);
  float closeUp = 1.-smoothstep(7.,15.,range);
  float detail = (1.-smoothstep(.009,.024,footprint))*closeUp;
  detail *= (1.-smoothstep(3.23,3.66,d))*(1.-spur*dirt)*(1.-.6*wetness);
  #if ROAD_RELIEF > 0
  vec3 eye = normalize(vViewPosition);
  float incidence = dot(eye,normal);
  float cosine = max(incidence,.19);
  // Three millimetres of relief is sub-pixel from the chase camera.
  float traced = detail * (1.-smoothstep(4.,7.5,range));
  if (traced > .001) {
    // Wrap before adding millimetres to kilometre-scale coordinates.
    a = fract(a);
    b = fract(b);
    // Trace the visible height, so the diminishing relief of a receding
    // or flooded stone also shortens the ray and reduces probe count.
    vec2 slopeUV = (eye*tbn).xy*(traced/(cosine*2.08));
    float size = float(textureSize(roughnessMap,0).x);
    float texel = max(1./size,.58*max(length(ax),length(ay)));
    float lod = log2(size*texel);
    float height = traceGrains(roughnessMap,a,b,blend,slopeUV,texel,lod,.022,.003);
    grainOffset = height*traced/cosine;
    vec2 shiftUV = slopeUV*height;
    a += shiftUV;
    b += rotateScan(shiftUV);
    // Trace the sun back over the upper surface at grazing incidence.
    // Only the directional light is blocked. Retain skylight in cracks.
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vec3 light = directionalLights[0].direction*tbn;
    if (vMountain > .001 && directionalLights[0].color.b > 0. && light.z > 0. && light.z < .56) {
      float ridge = 0.;
      for (int i=1;i<=ROAD_RELIEF/2;i++) {
        float t = .003*float(i*i);
        // Even the tallest remaining stone cannot deepen this shadow.
        float ray = height+t*light.z;
        if (ray+max(.0003,ridge) >= .003 || ridge >= .0018) break;
        float h = grainHeight(roughnessMap,a,b,light.xy*(t/2.08),blend,lod,.022);
        ridge = max(ridge,min(h,.003)-ray);
      }
      grainVisibility -= .62*traced*(1.-smoothstep(.28,.56,light.z))*smoothstep(.0003,.0018,ridge);
    }
    #endif
  }
  #endif
  // Even with the widest chip offsets the broken edge reaches at most
  // 3.94 m plus the projected pixel radius. Skip both fine asphalt scans
  // beyond it, except at paved spurs and the ramp under the gate.
  bool paved = (spur*dirt < 1. && (d < 3.95 + pixel || spur > 0.))
    || (s > 11910. && s < 11935.);
  // Only sample both orientations where the scans actually overlap.
  // Explicit gradients keep filtering continuous at the two boundaries.
  vec3 road = vec3(0.), arm = vec3(.715,.77,.5);
  if (paved && blend < 1.) {
    road = textureGrad(map,a,ax,ay).rgb;
    arm = textureGrad(roughnessMap,a,ax,ay).rgb;
  }
  if (paved && blend > 0.) {
    road = mix(road, textureGrad(map,b,bx,by).rgb, blend);
    arm = mix(arm, textureGrad(roughnessMap,b,bx,by).rgb, blend);
  }
  // Resolve a second band of rough aggregate as the smaller grains merge
  // into one pixel at the grazing angle of the driving camera.
  vec3 aggregate = texture2D(roughnessMap, coarseUv).rgb;
  float stones = clamp((arm.b - .5) * 11.0 + (aggregate.b - .50) * 4.5, -.5, .5);
  float grain = clamp(1.27 * (aggregate.r - .715) + .57 * (arm.r - .715), -.21, .21);
  // Pale, exposed facets show through the darker binder at close range.
  float facet = max(0., arm.r - .76);
  grain += (5.8*facet*facet - .019)*detail;
  // Use the two scanned cavity scales for erosion instead of synthesising
  // two more noise fields. Keep the larger chips fixed on the mesh.
  float chips = mix(saturate(.5 + 4.2 * (aggregate.r - .715)), .5, smoothstep(.06,.19,footprint));
  float flecks = saturate(.5 + 2.6 * (arm.r - .715));

  // Oxidised binder varies over tens of metres. At the boundary, exposed
  // pale stone ages first while the bitumen in the pores stays blue-black.
  // Keep the two effects coupled as the individual stones mip away.
  float oxidation = smoothstep(.28,.74,.36*age + .22*weather + .14*stain + .28*history);
  float mineral = oxidation * (.46*chips + .54*flecks);
  road *= vec3(.70, .85, 1.04) * max(.26, .70 + .2*age + .13*weather
    + .07*stain + .44*mineral - .2*tracks + .49*stones + grain + .12*(history-.5));
  road *= vec3(1. + .17*mineral, 1., 1. - .21*mineral);
  arm.g += .064*(oxidation-.5) - .038*(flecks-.5);
  // Rubber deposits and road dust collect in distinct longitudinal bands.
  // Filter fine striations beyond their projected pixel footprint.
  float width = max(fwidth(lane), .035*footprint);
  float polish = width < .10 ? mix(roadNoise(vec2(11.*lane,.36*s)), .5, smoothstep(.025,.10,width)) : .5;
  float rubber = smoothstep(.33,.74,.54*polish + .31*runout + .15*stain) * tracks;
  float burnish = tracks * (.47 + .74 * runout + .43 * stones) + .31 * rubber;
  road *= 1. - .32 * rubber - .07 * burnish;
  // Oil drips darken a broken line midway between the wheel paths.
  float drip = (1.-smoothstep(.05, .42 + .1*width, abs(lane + .08*(stain-.5))))
    * smoothstep(.35, .8, .6*runout + .4*stain + .25*(chips-.5)) * (1.-spur);
  road *= 1. - .14 * drip;
  // Ochre fines from the lower rock cuts sit on the unworn strips and
  // gather across the crown at the dusty bends at 02:22, 03:40 and 04:02.
  float dustyBend = min(abs(s-1320.), min(abs(s-2060.), abs(s-2310.)));
  float bend = 1.-smoothstep(21., 56., dustyBend);
  float fines = foothills * (.035 + .09*weather + .11*runout + .24*bend)
    * (1.-.79*tracks) * (1.-spur) * (1.-.63*wetness);
  road = mix(road, vec3(.164,.113,.070) * (.76+.47*stain+.36*stones), fines);

  // Deflect the seal around larger pockets of broken aggregate. A fixed
  // 64-texel mip on both devices gives a cell every 4 cm. Fade before the
  // cells alias. Only a few millimetres follow individual grains.
  float ravel = 0.;
  if (footprint < .085) {
    float level = log2(float(textureSize(roughnessMap,0).x)/64.);
    ravel = clamp((textureLod(roughnessMap,coarseUv*1.8,level).r - .715) * 8., -.7, .7)
      * (1. - smoothstep(.025,.085,footprint));
  }
  float ragged = (.0145 * (chips - .5) + .006 * (flecks - .5)) * (1. - smoothstep(.01,.05,footprint));

  // Restrict mill-and-fill work to the few metres around a repair.
  // Project the pixel onto the sawn edge before adding chipped corners.
  // This keeps side seals sharp at grazing angles without differentiating
  // a discontinuous patch ID or taking derivatives in a divergent branch.
  vec2 ux = dFdx(metres), uy = dFdy(metres);
  float block = floor(s / 47.);
  vec4 fix = roadRand4(vec2(block, 27.));
  float alongPatch = s - (block * 47. + 12. + 23. * fix.y);
  float resurfaced = 0., tack = 0., fissure = 0., seam = 0., halo = 0.;
  float beadSlope = 0., sealAge = 0.;
  vec2 relief = vec2(0.);
  float mainRoad = 1. - spur;
  float near = 1. - smoothstep(.006, .03, footprint);
  if (abs(alongPatch) < 11.5 && spur < 1. && fix.x > .58) {
    vec4 form = roadRand4(vec2(block, 21.));
    float hand = form.x < .5 ? -1. : 1.;
    // Three kinds of repair: a sawn dig-out, a long strip over one
    // wheel path, and a short full-lane trench.
    vec2 centre, extent;
    if (form.y < .45) { centre.x = 1.2 + .7 * form.z; extent = vec2(.45 + .55 * form.w, .8 + 2.2 * fix.z); }
    else if (form.y < .8) { centre.x = form.z < .5 ? .82 : 2.4; extent = vec2(.32 + .2 * form.w, 4. + 6. * fix.z); }
    else { centre.x = 1.75; extent = vec2(1.72, .5 + .9 * fix.z); }
    vec2 delta = vec2(metres.x - hand * centre.x, alongPatch);
    float skew = .12*form.w - .06;
    delta.y += delta.x * skew;
    vec2 limits = abs(delta) - extent;
    if (max(limits.x, limits.y) < .3 + 2.*footprint) {
      vec2 corner = max(limits,0.);
      float radius = length(corner);
      vec2 edgeDir = radius > 0. ? corner/radius : (limits.x > limits.y ? vec2(1.,0.) : vec2(0.,1.));
      edgeDir *= sign(delta);
      edgeDir.x += skew*edgeDir.y;
      float cutPixel = max(.004, abs(dot(edgeDir,ux)) + abs(dot(edgeDir,uy)));
      float cut = min(max(limits.x, limits.y), 0.) + radius - .03
        + ragged + .005 * stones + .012 * ravel;
      resurfaced = (1. - smoothstep(-cutPixel, cutPixel, cut)) * mainRoad;
      // Infill ranges from near-black to almost weathered in.
      float aged = .08 + .32*fix.w + .14*mineral + .07*ravel;
      road *= mix(vec3(1.), vec3(.44, .47, .52) + aged, resurfaced);
      tack = stripe(cut, .016 + .012*(1.-chips), cutPixel) * mainRoad;
      relief += edgeDir * .12 * (1.-smoothstep(0., .02, abs(cut))) * near;
    }
  }

  // Frost and fatigue cracking. Each maintenance stretch is either
  // sealed with overband or left open.
  float intensive = max(1. - smoothstep(48., 184., abs(s - 2500.)),
                         1. - smoothstep(60., 142., abs(s - 7740.)));
  float distress = saturate(max(intensive, .15 + .7*smoothstep(.2,.9,.55*history + .45*age)));
  vec4 crew = roadRand4(vec2(floor(s / 310.), 93.));
  float sealed = max(step(.45, crew.x), step(abs(s - 2500.), 200.) + step(abs(s - 7740.), 160.));
  sealAge = crew.y * (1.-.6*intensive);
  if (spur < 1. && d < 3.9 && footprint < .6) {
    float fine = 1. - smoothstep(.02, .08, footprint);
    float jitter = .02*ravel + ragged;
    float gauge = .55 + .8*stain + .35*ravel + .2*(chips-.5);
    // Transverse thermal cracks, closer together in the sealed zones.
    float pitch = abs(s - 2500.) < 120. || abs(s - 7740.) < 108. ? 6. : 12.;
    float cell = floor(s / pitch);
    vec4 t = roadRand4(vec2(cell, 7. + pitch));
    float crack = s - (cell*pitch + pitch*(.3 + .4*t.x));
    float reach = .6 + footprint;
    if (t.y < .25 + .6*distress && abs(crack) < reach + .6) {
      vec4 u = roadRand4(vec2(cell, 8.));
      float tilt = (u.x - .5) * .3;
      crack -= tilt * metres.x;
      if (abs(crack) < reach) {
        vec2 path = fracturePath(metres.x, cell, fine);
        vec2 n = normalize(vec2(-(tilt + path.y), 1.));
        float dist = (crack - path.x) * n.y + jitter;
        float px = across(n, ux, uy);
        // Some cracks cross both lanes, others die out mid-lane.
        float from = mix(-4.6, 1., u.y*u.y), to = mix(4.6, -1., u.z*u.z);
        if (to < from + 2.) to = 4.6;
        float taper = smoothstep(0., .9, min(metres.x - from, to - metres.x));
        float w = (.7 + .6*u.w) * taper * gauge;
        if (sealed > .5) {
          float hw = .02 * w;
          float c = stripe(dist, hw, px) * step(.001, w);
          seam = max(seam, c);
          halo = max(halo, .5*stripe(dist, hw + .03, px + .03) * taper);
          relief += n * .12 * clamp(dist/max(hw,.005), -1., 1.) * c * near;
        } else {
          float hw = .0045 * w * (.5 + stain);
          fissure = max(fissure, stripe(dist, hw, px) * step(.001, w));
          halo = max(halo, stripe(dist, .04*w, px + .03) * taper);
          relief -= n * .4 * clamp(dist/.012, -1., 1.) * (1.-smoothstep(.004,.016,abs(dist))) * near * taper;
        }
        // A short fork leaves some cracks.
        float fork = (metres.x - (u.w - .5) * 5.) * (t.z < .5 ? -1. : 1.);
        if (t.w < .5 && fork > 0. && fork < 1.3) {
          float lean = (u.x < .5 ? -1. : 1.) * (.35 + .4*t.z);
          float fd = (crack - path.x - lean*fork) / sqrt(1. + lean*lean) + jitter;
          float fw = (1. - fork/1.3) * taper * gauge;
          float fpx = across(normalize(vec2(-lean, 1.)), ux, uy);
          if (sealed > .5) seam = max(seam, stripe(fd, .017*fw, fpx) * step(.001, fw));
          else fissure = max(fissure, stripe(fd, .005*fw, fpx) * step(.001, fw));
        }
      }
    }
    // Longitudinal cracks in the wheel paths and beside the edge line.
    float slot = d < 1.55 ? 0. : d < 2.68 ? 1. : 2.;
    float home = slot == 0. ? .85 : slot == 1. ? 2.2 : 2.94;
    float run = s + 37. * slot + 11. * side;
    float seg = floor(run / 26.);
    vec4 l = roadRand4(vec2(seg, 50. + slot + 5.*side));
    float len = 3. + 11.*l.y;
    float startAt = 1. + (24. - len) * l.z;
    float local = run - seg*26.;
    float into = min(local - startAt, startAt + len - local);
    if (l.x < .1 + .5*distress && into > 0.) {
      float off = d - home - (l.w - .5) * (slot == 0. ? .4 : .16);
      if (abs(off) < (slot == 0. ? .45 : .32) + pixel) {
        float amp = slot == 0. ? 1. : slot == 1. ? .75 : .5;
        vec2 path = fracturePath(s*.8, seg*7. + slot, fine) * vec2(amp, .8*amp);
        vec2 n = normalize(vec2(1., -path.y));
        float dist = (off - path.x) * n.x + jitter;
        n.x *= side;
        float px = across(n, ux, uy);
        float taper = smoothstep(0., 1.4, into);
        if (sealed > .5) {
          float hw = .017 * taper * gauge * (.6 + .8*weather);
          float c = stripe(dist, hw, px);
          seam = max(seam, c);
          halo = max(halo, .5*stripe(dist, hw + .03, px + .03) * taper);
          relief += n * .12 * clamp(dist/max(hw,.005), -1., 1.) * c * near;
        } else {
          fissure = max(fissure, stripe(dist, .0045*taper*gauge*(.5+weather), px));
          halo = max(halo, stripe(dist, .04*taper, px + .03) * taper);
          relief -= n * .4 * clamp(dist/.012, -1., 1.) * (1.-smoothstep(.004,.016,abs(dist))) * near * taper;
        }
      }
    }
    // Interconnected block cracking in the heavily sealed zones.
    // Phones keep the straight families and skip the cell search.
    #if ROAD_RELIEF > 0
    float blocks = intensive > 0. ? intensive * smoothstep(.3, .6, weather + .2*intensive) * (1.-smoothstep(.1,.25,footprint)) : 0.;
    if (blocks > .05) {
      const vec2 size = vec2(1.9, 2.6);
      vec2 warp = metres + .4*vec2(weather-.5, stain-.5) + vec2(kink(s*3.1, 81.).x, kink(metres.x*3.3, 82.).x)*.06 + 2.*jitter;
      vec4 j = fractureCells(warp / size, 300.);
      vec2 g = j.yz / size;
      float gl = length(g);
      float on = smoothstep(j.w, j.w + .2, blocks*.75);
      float dist = j.x / gl + jitter;
      float px = across(g/gl, ux, uy);
      float hw = .019*on*gauge;
      seam = max(seam, stripe(dist, hw, px) * step(.001, on));
      halo = max(halo, .4*stripe(dist, hw + .025, px + .03) * on);
    }
    #endif
    // Scanned frost splits in the spare alpha of the gravel data.
    if (footprint < .13) {
      float fcell = floor(s / 9.);
      vec4 f = roadRand4(vec2(fcell, 43.));
      vec2 rel = vec2(metres.x - (f.y - .5)*5., s - (fcell*9. + 2. + 5.*f.z));
      if (f.x < .25 + .5*distress && max(abs(rel.x), abs(rel.y)) < 1.8) {
        float turn = 1.24*f.w - .62;
        float acrossF = (f.z < .5 ? -1. : 1.) / (.5 + .3*f.w);
        float alongF = (.55 + .4*fract(3.71*f.w)) * (f.y < .5 ? -1. : 1.);
        mat2 frame = mat2(acrossF, 0., turn*acrossF, alongF);
        vec2 lc = frame * (rel + vec2(.009*ravel, 0.));
        if (all(lessThan(abs(lc),vec2(.5)))) {
          vec2 origin = vec2(f.w < .36 ? .75 : .25, .5);
          float split = 1. - textureGrad(gravelArm, origin + .5*lc, .5*frame*ux, .5*frame*uy).a;
          fissure = max(fissure, split*(1.-smoothstep(.04,.13,footprint)));
        }
      }
    }
    // Alligator cracking confined to loaded wheel paths.
    #if ROAD_RELIEF > 0
    if (wheel < .55 && footprint < .06 && sealed < .5) {
      float fseg = floor(s / 14.);
      vec4 f = roadRand4(vec2(fseg, 70. + side*3. + step(0., lane)));
      float mid = s - (fseg*14. + 4. + 6.*f.y);
      float zone = 1. - length(vec2(wheel/.42, mid/(1.5 + 2.3*f.z))) + .5*(stain-.5) + .2*ravel;
      if (f.x < .5*distress && zone > 0.) {
        vec4 c = fractureCells(vec2(metres.x, s - fseg*14.) / vec2(.2, .27) + .25*vec2(ravel, stain), 700.);
        float dist = c.x * .23 + .5*jitter;
        float grow = smoothstep(0., .35, zone) * (1.-smoothstep(.025,.06,footprint));
        fissure = max(fissure, stripe(dist, .005*grow, across(c.yz, ux, uy)) * grow);
        halo = max(halo, .5*grow);
      }
    }
    #endif
  }
  // About a millimetre of sealant crowns the longitudinal paving joint.
  if (d < .05 + .5*pixel && spur < 1.) {
    float centre = metres.x + .006*ravel + .35*ragged + .008*(weather-.5);
    float radius = .013 + .007*stain + .004*chips;
    float joint = stripe(centre, radius, max(pixel,.005)) * smoothstep(.19,.7,weather + .15*sealed);
    float split = stripe(centre + .18*ragged,.002,.003+pixel);
    float resolved = 1.-smoothstep(.005,.021,pixel);
    beadSlope = .126*(centre/radius)*joint*resolved*(1.-spur);
    road *= 1.-.61*joint*split*(1.-spur);
    seam = max(seam, joint);
  }
  float bare = mainRoad * (1. - resurfaced);
  fissure *= bare;
  halo *= bare;
  seam = max(seam * bare, tack);
  // Ravelled shoulders of an open crack hold dirt and loose fines.
  road *= 1. - .22*halo*(.6 + .8*(1.-chips));
  road *= 1. - min(.9, .95*fissure);
  arm.r *= 1. - .6*fissure;
  road = mix(road, road * (mix(.26, .46, sealAge) - .1*flecks + .05) * vec3(.97, 1., 1.05), seam);

  // Cull empty pavement before evaluating paint wear. Keep derivatives
  // outside the branch and include the whole projected pixel at the horizon.
  float ds = max(.004, fwidth(s));
  float white = 0., crossing = 0., paint = 0., coverage = 0.;
  vec3 epoxy = vec3(0.);
  // The 03:25 view shows five longitudinal bars, with the central one
  // replacing a short stretch of double yellow. Use the midpoints of
  // opposing W16-7P signs to estimate the other lower trail crossings.
  if (s > 1100. && s < 4250.) {
    float crossAt = s < 1400. ? 1110. : s < 1800. ? 1707. : s < 2110. ? 1939.6 :
                    s < 2500. ? 2309. : s < 3200. ? 2657. : s < 3950. ? 3632. : 4234.;
    if (abs(s-crossAt) < 1.6 + .5*ds) {
      float bar = floor(d / 1.42 + .5);
      float along = s - crossAt + .11*metres.x + .04*(chips-.5);
      float lateral = d - 1.42*bar + .025*(flecks-.5) + .022*stones;
      float ink = stripe(lateral,.262,pixel)*stripe(along,.915,ds)*step(bar,2.);
      white = ink * (crossAt == 1939.6 ? .67 : .32 + .24*stain);
      crossing = stripe(along,1.15,ds);
    }
  }
  // Boulder County lists 4-inch edge lines. Foreground views of the pair
  // (e.g. 17:52) suggest about 7 inches centre-to-centre, a 3-inch gap.
  const float offset = .0889;
  float paintEdge = min(abs(d - offset), abs(d - 3.22));
  if (spur < 1. && (white > 0. || paintEdge < .07 + .5*pixel)) {
    float shift = .35*ragged + .004*ravel + .002*stones;
    float halfWidth = .0508 + .005 * (stain - .5);
    float winter = smoothstep(6520.,6750.,s)*(1.-smoothstep(9350.,9580.,s));
    white = max(white, stripe(d + shift - 3.22, halfWidth, pixel));
    white *= 1. - .12*foothills - .3*winter;
    // Gregory Lane (00:35) has a clear break. On the descent at 19:02
    // only the end of a gap is visible, so leave a short interruption.
    float gap = s < 500. ? stripe(s-321.5, 5.5, ds) : stripe(s-11709., 1., ds);
    float erased = smoothstep(195.,220.,s)*(1.-smoothstep(285.,305.,s));
    float wornGold = .05 + .1*foothills + .61*erased + .55*bend + .08*walker
      + winter * (.12 + .14*weather + .10*stain);
    float yellow = (1. - crossing) * (1. - gap) * (1. - wornGold)
      * (stripe(metres.x + shift - offset, halfWidth, pixel)
       + stripe(metres.x + shift + offset, halfWidth, pixel));
    // Long patches of scuffed paint differ on either side of the crown.
    float earlyWear = (1. - smoothstep(340.,1900.,s)) * step(.0,metres.x) * yellow;
    float flaking = smoothstep(.025,.056,paintEdge) * (1.-smoothstep(.011,.05,pixel));
    // Thin streaks follow traffic and blade travel along the stripe.
    float wearWidth = max(pixel,.034*ds);
    float scuff = 0.;
    if (wearWidth < .018) {
      scuff = (roadNoise(vec2(77.*metres.x + .64*stain, 2.6*s))-.5)
        * (1.-smoothstep(.004,.018,wearWidth));
    }
    // Wear gathers in runs of a few metres. Between them the film is
    // nearly whole; inside them it flakes off the high stones first.
    float wear = smoothstep(.5,.9,.4*weather + .35*stain + .25*runout + .1*earlyWear + .12*(history-.5));
    float loss = .08 + .17*wear + .12*flaking + .07*earlyWear + .2*erased + .12*seam;
    float film = .62 + .36*(chips-.5) + .26*(flecks-.5) - .36*stones + .4*scuff + .22*ravel - loss;
    float soft = .08 + 4.*min(wearWidth,.08);
    coverage = smoothstep(.3 - soft, .3 + soft, film);
    // Far away, fall back to the expected coverage of the run.
    coverage = mix(coverage, 1. - .3*saturate(loss*1.6), smoothstep(.02,.07,wearWidth));
    coverage *= 1. - .8*fissure;
    paint = saturate(white + yellow) * (1.-spur) * coverage * (.6 + .16*weather + .14*chips);
    float acrossLine = d - (d < 1.6 ? offset : 3.22);
    beadSlope += .085*sign(metres.x*acrossLine)*paint*(1.-crossing)
      * smoothstep(.038,.051,paintEdge)*(1.-smoothstep(.005,.021,pixel));
    float whiteness = white/max(.0001, white + yellow);
    epoxy = mix(vec3(.56,.27,.03) + vec3(-.04,.06,.05)*oxidation,
                vec3(.6,.6,.56), whiteness);
    // Road film dulls the pigment; dirt sits in the pores.
    float grime = saturate(.08 + .25*stain*weather + .5*fines + .2*halo + .15*wear + .2*smoothstep(2.9,3.4,d)*runout);
    vec3 coat = mix(epoxy, vec3(.16,.13,.1), .55*grime) * (.9 + .2 * flecks + .16 * stones + .14*scuff);
    road = mix(road, coat, paint);
    seam *= 1. - .8*paint;
  }

  // Fresh rubber covers the paint, but lies beneath loose gravel and snow.
  if (s > tireStrip.y && s < tireStrip.z && treatment < 1.5 && footprint < .62) {
    vec2 uv = vec2(.5 + .125 * laneOffset, (s - tireStrip.x) * tireStrip.w);
    float mark = textureLod(tireInk, uv, 0.).r * (1. - smoothstep(.18, .62, footprint));
    road *= 1. - mark * clamp(.78 + .23 * stones + .22 * (chips - .5), .45, .94);
    burnish += .23 * mark;
    paint *= 1. - .8 * mark;
  }

  // Loose shoulder gravel accumulates in patches at the crumbling edge.
  // Keep the scan's footprint outside divergent control flow. Most road
  // pixels see no soil or gravel and need neither of their detailed maps.
  vec2 gx = dFdx(groundUV), gy = dFdy(groundUV);
  // Dust extends up to 1.12 m in from the broken edge. The Walker Ranch
  // approach also uses grit inside the travel lanes.
  vec3 gravelData = vec3(1.,1.,.5);
  vec3 patchUV = vec3(groundUV,0.);
  mat2 gravelFrame = mat2(1.);
  if (d+pixel > 2. || spur > 0. || s > 11910.) {
    patchUV = gravelPatch(groundUV,gravelFrame);
    gx = gravelFrame*gx;
    gy = gravelFrame*gy;
    gravelData = textureGrad(gravelArm,patchUV.xy,gx,gy).rgb;
  }
  float grit = clamp((gravelData.b - .5) * 9., -.6,.6);
  float edge = d - 3.55 + .18 * (weather - .5) + .16 * (stain - .5);
  float bite = 0.;
  if (abs(edge) < .75 + pixel && spur < 1.) {
    // The unsupported mat breaks away in angular bites.
    vec2 k1 = kink(s*1.7, 400. + side), k2 = kink(s*7.3, 410. + side);
    bite = smoothstep(.1,.45,k1.x);
    edge += .1*k1.x + .04*k2.x*(1.-smoothstep(.03,.12,footprint));
  }
  edge += .08 * (chips - .5) + .06 * (flecks - .5) - .04 * stones + .06 * grit;
  float edgePx = .01 + pixel;
  float shoulder = mix(smoothstep(-edgePx, edgePx, edge), dirt, spur);
  // Large-scale relief locates the debris fans. Use the gravel scan's
  // finer cavity pattern to separate individual chips on the asphalt.
  float fragments = clamp(7.*(gravelData.r-.838),-.5,.5);
  float crumbs = smoothstep(.26,.6, .69*grit + .78*fragments + .51*(chips-.5))
    * smoothstep(-.45, .0, edge);
  // Dust settles in the pores before it covers the stones.
  float dust = smoothstep(-.7, .02, edge + .12*(chips-.5) - .1*stones) * (.1 + .2 * stain + .15 * (1.-flecks) + .13*foothills);
  // The broken face of the mat turns outward and shades the gravel below.
  float face = (1.-smoothstep(0., .035 + pixel, -edge)) * (1.-shoulder) * mainRoad;
  float contact = (1.-smoothstep(0., .07 + .05*bite + pixel, edge)) * step(-edgePx, edge) * mainRoad;
  relief.x += side * .45 * face * near;
  road *= 1. - .15*face;
  shoulder = max(shoulder, crumbs * (1.0 - spur));
  float lip = (1. - smoothstep(3.73, 4.35, d)) * (1. - spur);
  // The road lip traps fines in short hollows. Exposed gravel chips
  // interrupt the dark sediment, even between two large debris fans.
  float wash = smoothstep(.26,.68,.32*weather + .25*runout + .23*age + .18*grit + .29*fragments);
  float gravelTone = 1. + lip * (-.24 + .14*weather + .16*grit + .22*wash + .32*fragments);
  float gutter = (1.-smoothstep(.015,.16,abs(edge-.09))) * lip * (1.-wash);
  float residue = smoothstep(-1.12, -.06, edge) * wash * (.13 + .21 * runout) * (1.-spur);
  // A smooth gray entry apron under the gate approach gives way to the
  // rougher, brown wheel tracks. Keep the original survey edges in place.
  float approach = smoothstep(11910.,11914.,s) * (1.-smoothstep(3.19,4.26,abs(laneOffset)));
  float ramp = approach * (1.-smoothstep(11922.,11933.,s+2.*(stain-.5)+.55*grit));
  float hardstand = ramp * max(smoothstep(3.32,3.81,d),smoothstep(11915.,11919.,s)) * (.78 + .11*runout);
  shoulder *= 1.-hardstand;
  float soilCover = max(shoulder, dust * (1.0 - spur) + residue);
  // Gravel is projected along world XZ, independent of the bend in the
  // road. Keep the boundary and snow masks fixed, and fade to the terrain's
  // unshifted scan across the outer lip. The gate turns away from the paint.
  vec2 gravelUV = patchUV.xy;
  #if ROAD_RELIEF > 0
  float gravelDetail = shoulder*closeUp*(1.-smoothstep(.004,.013,max(length(gx),length(gy))))
    * (1.-smoothstep(3.96,4.36,abs(laneOffset)));
  if (gravelDetail > .001) {
    vec2 slopeUV = gravelFrame*((eye-normal*incidence)*mat3(viewMatrix)).xz*(gravelDetail/(cosine*3.));
    float size = float(textureSize(gravelArm,0).x);
    float texel = max(1./size,.58*max(length(gx),length(gy)));
    gravelUV = fract(gravelUV);
    // If the entire visible 12 mm height range projects under one texel,
    // reuse the filtered height already read for the edge. Blend in the
    // trace and its displaced roughness together as the stones resolve.
    float resolved = smoothstep(1.,2.,.012*length(slopeUV)/texel);
    float height = clamp((gravelData.b-.5)*.032,-.006,.006);
    if (resolved > 0.) {
      float hit = traceGrains(gravelArm,gravelUV,vec2(0.),0.,slopeUV,texel,log2(size*texel),.032,.006);
      height = mix(height,hit,resolved);
    }
    gravelUV += slopeUV*height;
    if (resolved > 0.) gravelData = mix(gravelData,textureGrad(gravelArm,gravelUV,gx,gy).rgb,resolved);
    grainOffset = mix(grainOffset,height/cosine,gravelDetail);
  }
  #endif
  if (soilCover > 0.) {
    vec3 chipsRGB = textureGrad(gravel, gravelUV, gx, gy).rgb;
    vec3 soil = gravelSurface(chipsRGB,patchUV.z,groundUV.y*3.);
    soil = mix(soil,chipsRGB*(vec3(.63,.77,.81) + patchUV.z),approach);
    // March wind leaves last year's dry stems in hollows between chips.
    // Reuse the pasture mask from the soil normal's alpha. The deposit
    // follows the undisturbed gravel, fading out before the mesh join.
    if (d > 3.54 && d < 4.33 && spur < 1. && footprint < .12) {
      float litter = smoothstep(3.54,3.96,d)*(1.-smoothstep(4.08,4.33,d))*(1.-spur);
      litter *= smoothstep(.28,.76,.55*stain + .42*weather - .23*grit - .35*fragments);
      litter *= 1.-smoothstep(.038,.12,footprint);
      float straw = textureGrad(terrainScans,vec3(1.2*patchUV.xy,0.),1.2*gx,1.2*gy).a;
      float tips = smoothstep(.56,.67,straw);
      soil = mix(soil,soil*.52 + vec3(.26,.162,.068)*tips,litter*.76);
    }
    soil *= gravelTone * (1. - .37 * wetness) * (1. - .25 * gutter) * (1. - .3*contact*(1.-.6*wash));
    road = mix(road, soil, soilCover);
  }
  vec3 aggregateNormal = vec3(0.,0.,1.);
  if (shoulder < 1.) {
    #if ROAD_RELIEF == 0
    // Keep both orientations for the visible pigment and aggregate,
    // but use a single continuous slope field for mobile lighting.
    aggregateNormal = textureGrad(normalMap,a,ax,ay).rgb * 2.0 - 1.0;
    #else
    if (blend < 1.) aggregateNormal = textureGrad(normalMap,a,ax,ay).rgb * 2.0 - 1.0;
    if (blend > 0.) {
      vec3 n2 = textureGrad(normalMap,b,bx,by).rgb * 2.0 - 1.0;
      aggregateNormal = mix(aggregateNormal, vec3(n2.y, -n2.x, n2.z), blend);
    }
    #endif
  }
  vec3 scree = vec3(0.,0.,1.);
  if (shoulder > 0.) {
    // At the outer mesh join both surfaces fade to the graded normal.
    float relief = (.99*lip + .68*spur)*(1.-smoothstep(25.,65.,length(vViewPosition)));
    if (relief > 0.) {
      scree = textureGrad(gravelNormal, gravelUV, gx, gy).xyz * 2.0 - 1.0;
      scree.xy = (scree.xy*gravelFrame)*relief;
    }
    // Match the terrain shader's .93 ambient and .916 roughness where
    // the ploughed shoulder meets the graded ground.
    arm = mix(arm, mix(vec3(.834,.87,.5),gravelData,lip+spur), shoulder);
    seam *= 1.-shoulder;
    fissure *= 1.-shoulder;
  }

  // The terrace beyond Walker Ranch's gate is compacted aggregate. The
  // double yellow follows the through road, so these wheel paths use the
  // lateral offset of the turn into the lot rather than the paint UVs.
  float access = smoothstep(11912.,11919.,s) * (1.-smoothstep(3.14,4.17,abs(laneOffset)));
  if (access > 0.) {
    float alignment = laneOffset + .29 * (age-.5) + .24 * (runout-.5);
    float groove = abs(abs(abs(alignment) - 1.42) - .76);
    float traffic = (1.-smoothstep(.06,.43,groove)) * (.58+.35*stain+.23*chips);
    float compressed = access * traffic * (1.-.72*hardstand) * (1.-.61*smoothstep(56.,170.,length(vViewPosition)));
    road *= max(.22, 1. + access * (.31 * (stain-.5) + .28 * (weather-.5) + .18*grit + .43*fragments)
      - compressed * (.41 + .12*wetness));
    scree.xy *= 1.-.41*compressed;
    arm.g -= .13*compressed;
  }

  // Water beads on the raised aggregate but pools in shallow wheel ruts.
  // Steeper grades drain more readily. Beyond the local mirror, unresolved
  // patches converge towards a rougher, less reflective film.
  float drainage = smoothstep(.04, .18, roadSection.w);
  // Surface tension bridges adjacent stones. Keep the waterline anchored
  // to broader depressions even when individual grains resolve at speed.
  float retainedWater = .05 + .45 * weather + .28 * stain + .10 * chips
    + .31 * runout + .24 * tracks - .28 * stones - .12 * ravel
    - .23 * drainage - .085 * max(seam,paint) - .12*resurfaced;
  float pool = smoothstep(.39, .68, wetness * retainedWater);
  float unresolved = smoothstep(11., 42., length(vViewPosition));
  pool *= 1.0 - .55 * unresolved;
  float water = wetness * (.23 + .73 * pool) * (1.0 - shoulder) * (1.-.53 * unresolved);

  // In the travel lanes, replace the gravel projection with the same
  // two-metre snow scan used by terrain. Rotate it with the road so the
  // normal lies in the same tangent frame as the wheel tracks. Keep the
  // compacted marks fixed as the scan becomes too small to resolve.
  vec3 powder = vec3(0.);
  bool winterSurface = (s > 1690. && s < 1790.) || (s > 6660. && s < 9450.) || s > 11945.;
  if (winterSurface && footprint < .42) {
    vec2 snowUV = .5*metres + vec2(.51*age,.23*weather);
    powder = textureGrad(terrainScans,vec3(snowUV,1.),.5*ux,.5*uy).rgb - .5;
    powder *= 1.-smoothstep(.12,.42,footprint);
  }
  // Residual snow on the approach to the crest. Streaks persist in the
  // center of each lane and along the crown, with thinner, dirtier ice
  // on the driven surface and a short exposed stretch near Bison Drive.
  float frost = 0., slush = 0., dirtInSnow = 0., snowSlope = 0., pressed = 0.;
  if (s > 6660. && s < 9450.) {
    // Grit lodges in old depressions. Blend to the actual shoulder near
    // the edge line so the two materials share one continuous boundary.
    grit = mix(clamp(.62*(stain-.5)-1.8*powder.b,-.6,.6),grit,smoothstep(2.1,3.1,d));
    float bison = smoothstep(7570.,7750.,s)*(1.-smoothstep(7830.,8050.,s));
    float snowZone = smoothstep(6660., 6770., s) * (1.-smoothstep(9330.,9450.,s))
      * (1.-.79*bison);
    float packedSnow = roadNoise(vec2(8.2 * lane, s * .26));
    float strip = .41 * (1.-smoothstep(.0,.54,abs(lane))) + .50 * smoothstep(2.85,3.74,d);
    // Snow bridges small cavities when the individual stones merge.
    float lodged = .12 + (.08 + .04*detail)*(chips + flecks - 1.) + .63*powder.b;
    float retained = strip + .31*packedSnow + .2*weather + lodged
      + .12*age - .62*tracks;
    float drift = roadNoise(metres * vec2(.73,.089));
    // At the aspen grove the video shows a thicker layer across both
    // painted lines, interrupted by diagonal cuts in the packed slush.
    float exposure = smoothstep(-1.08, .02, metres.x);
    float grove = smoothstep(8020.,8150.,s) * (1.-smoothstep(8300.,8510.,s)) * (.19+.81*exposure);
    float groveCover = smoothstep(8100.,8162.,s) * (1.-smoothstep(8200.,8325.,s)) * (.18+.82*exposure);
    float scuff = roadNoise(vec2(.84*metres.x+.15*s, 7.*(s+.62*metres.x+.19*weather+.068*stain)));
    float scars = smoothstep(.58,.97,scuff-.88*powder.b+.12*ravel)
      * (1.-smoothstep(.027,.16,footprint));
    // Traffic drifts across the crown. Break up parallel strips with
    // overlapping wheel paths left by different drivers on either side.
    float driftLane = roadNoise(vec2(sign(metres.x)*4.7, .086*s)) - .5;
    float shiftLane = lane + .39*driftLane + .062*(stain-.5);
    float scattered = width < .049 ? mix(roadNoise(vec2(24.*shiftLane,.43*s)), .5,
      smoothstep(.018,.049,width)) : .5;
    float tread = abs(shiftLane)-.84;
    float secondPass = 1.-smoothstep(.07,.37,abs(tread));
    secondPass *= .56 + .33*runout + .37*scattered;
    float center = 1.-smoothstep(.25,.75,d+.17*(drift-.5));
    float verge = smoothstep(2.66,3.28,d+.17*(stain-.5));
    retained += grove*(.12+.15*weather+.12*stain)
      *(1.-smoothstep(.28,.78,abs(lane+.12*(drift-.5))));
    retained += groveCover*(.14 + .38*center + .32*verge + .15*runout
      - .23*scars - .22*secondPass + .12*(scattered-.5));
    float flakes = smoothstep(.78,1.04,retained + .38*(drift-.5));
    float zone = snowZone * (1.-smoothstep(3.65,4.38,d+.41*(stain-.5)+.32*(drift-.5)+.14*grit));
    float plow = smoothstep(.62,.87,retained + .23*(drift-.5));
    slush = zone * saturate((1.-flakes)*plow + (scars*.45 + secondPass*.38)*groveCover);
    dirtInSnow = clamp(.16 + .17*chips + .14*grit + .26*verge + .22*tracks + .28*scars,0.,1.);
    frost = zone * flakes * (.53 + .24*stain + .19*groveCover)
      * (1.-groveCover*(scars*.43 + .33*secondPass));
    frost = max(frost, zone*groveCover*tracks*.24*smoothstep(.47,.84,scattered+.23*(stain-.5)));
    // A thin compressed crust remains even where the tyres have cleared
    // the snow. Two bands of fine striations catch the raking light.
    float summit = smoothstep(8460.,8760.,s)*(1.-smoothstep(9180.,9350.,s));
    float swept = width < .077 ? mix(roadNoise(vec2(16.*(shiftLane+.045*driftLane), .16*s)), .5,
      smoothstep(.025,.077,width)) : .5;
    float streak = .25*packedSnow + .19*weather + .23*swept + .17*stain + .16*scattered;
    float ridge = 1.-smoothstep(.02,.47,abs(shiftLane-.04));
    float scoured = smoothstep(.28,.68,streak - .11*tracks - .12*secondPass + .04*grit);
    float film = (.085 + .33*scoured + .36*ridge + .50*verge + .22*center*stain)
      * (.47 + .33*drift + .28*summit) * (.44 + .53*streak) * (1.-.63*scars);
    float crust = saturate(film + .33*powder.b + summit*(.055+.22*scoured+.16*center+.09*ridge))
      * clamp(1. + .37*stones + .34*(chips-.5) + .21*(scattered-.5) - .21*seam,.52,1.19);
    // A tyre presses wet snow into a darker ribbon, squeezing a broken,
    // lighter ridge out on either side. Shade its two slopes in the road
    // tangent frame. Keep this tied to the wandering second set of tracks.
    if (abs(tread) < .21 && width < .083) {
      float press = smoothstep(.12,.59,crust + .34*groveCover + .13*scattered)
        * (1.-smoothstep(.023,.083,width));
      float wall = abs(tread) - .114 + .016*ravel + .019*(scattered-.5);
      float roll = (1.-smoothstep(.002,.039,abs(wall))) * press;
      float floorIce = (1.-smoothstep(-.029,.01,wall)) * press;
      crust *= 1.-.43*floorIce;
      frost = mix(frost*(1.-.34*floorIce),zone,roll*(.13+.17*chips));
      snowSlope = sign(metres.x*shiftLane*tread) * roll * wall * 6.4 * zone;
      slush = max(slush,zone*floorIce*.54);
    }
    // Ivory streaks on asphalt darken where dirt accumulates. Some
    // pigment remains visible beneath the translucent frozen deposits.
    vec3 ice = mix(vec3(.43,.49,.56), vec3(.18,.17,.17), .17+.46*stain+.15*grit);
    road = mix(road*(1.-.19*slush),ice,saturate(zone*crust*(1.-.53*groveCover)));
    // Exposed grit interrupts the polish along the compacted strips.
    pressed = zone*max(tracks,.74*secondPass)*clamp(.68+.62*scars+.58*scattered+.61*stones,.4,1.38);
    road *= 1.-.14*pressed;
    frost = max(frost,zone*verge*(.37+.36*swept+.18*drift));
    slush = max(slush, zone*crust*.81);
  }
  // The sheltered bend above Panorama Point retains ploughed snow
  // at its margins, with small remnants carried onto the driving line.
  if (s>1690. && s<1790.) {
    float shelf = smoothstep(1690.,1721.,s)*(1.-smoothstep(1754.,1790.,s));
    float bank = smoothstep(3.19,3.62,d+.31*(stain-.5)+.17*(chips-.5))
      * (1.-smoothstep(4.16,4.42,d+.1*(stain-.5)));
    float spill = smoothstep(.69,.89,.32*weather+.31*runout+.23*stain+.17*chips+.16*flecks-.39*tracks);
    frost = shelf * max(bank*(.76+.23*stain),spill*.55);
    dirtInSnow = saturate(.16+.31*grit+.23*chips+.29*(1.-bank)+.12*(weather-.5));
    slush = shelf * (1.-frost) * (bank + spill);
  }
  // The stretch of gravel beyond the gate is visible across the valley
  // on the final approach. Drifts cover the verges and part of the track.
  if (s>11945.) {
    float hinterland = smoothstep(11945.,11961.,s);
    float drift = roadNoise(vec2(.49*laneOffset,.075*s));
    float ribbon = .36*(drift-.5) + .16*(weather-.5) + .18*(age-.5);
    float shoulderSnow = smoothstep(2.45,3.67,abs(laneOffset)+2.*ribbon);
    float hollow = smoothstep(11956.,11987.,s)*(1.-smoothstep(12026.,12068.,s));
    float bank = smoothstep(.12,.74,hollow + ribbon - .15*runout);
    frost = hinterland*max(shoulderSnow*.79, bank*.95);
    dirtInSnow = clamp(.62 + .17*weather - .51*bank + .08*chips,.0,1.);
  }
  water *= 1. - frost;
  vec3 snow = mix(vec3(.69,.72,.76),vec3(.28,.24,.22),dirtInSnow) * (1.+.68*powder.b);
  diffuseColor.rgb = mix(road * (1.0 - .24 * wetness * (1. - shoulder) - .36 * water), snow, frost);
  // Carry the footprint of a post across the join between the two
  // meshes, even when the gravel beneath it is covered with snow.
  if (shoulder > 0. && length(vViewPosition) < 68.) {
    vec2 foot = (roadSection.xy*3. - nearBounds.xy) / nearBounds.zw;
    diffuseColor.rgb *= 1. - .68*shoulder*textureLod(nearOcclusion,foot,0.).r;
  }
`;

const reflection = /* glsl */ `
  #ifdef USE_CLEARCOAT
    vec2 uvMirror = projectedRoad.xy / projectedRoad.w * .5 + .5;
    vec2 margin = min(uvMirror, 1.0 - uvMirror);
    float confidence = smoothstep(0., .06, min(margin.x, margin.y))
      * (1.0 - smoothstep(10., 39., length(vViewPosition)));
    uvMirror += (clearcoatNormal.xy - nonPerturbedNormal.xy) * .18;
    vec3 surroundings = textureLod(mirrorImage, uvMirror, 9.0 * material.clearcoatRoughness).rgb;
    clearcoatRadiance = mix(clearcoatRadiance, surroundings, confidence);
  #endif
`;

// Approximate the part of the sky hidden by local trees when the phone
// uses the filtered environment probe instead of a second scene render.
const canopyReflection = /* glsl */ `
  #if defined(USE_CLEARCOAT) && defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vec3 ray = reflect(-geometryViewDir, geometryClearcoatNormal) * mat3(viewMatrix);
    // Trace toward the middle and top of a stand. Limit the reach at
    // grazing angles, where the road can bend away from the local plane.
    vec2 reach = ray.xz * (8. / max(.24, ray.y));
    vec2 origin = vSolarPoint.xz - crownBounds.xy;
    float mid = textureLod(crownShadow, (origin + .47 * reach) / crownBounds.zw, 0.).g;
    float high = textureLod(crownShadow, (origin + reach) / crownBounds.zw, 0.).g;
    float cover = 1. - mid * high;
    clearcoatRadiance *= mix(vec3(1.), vec3(.14,.18,.13), cover * (.36 + .64 * pool));
  #endif
`;
