import * as THREE from "three";
import type { ridgeShadows } from "./atmosphere";
import { isEnamel } from "@/cars/1998b5a4/app/b5/pearl";
import { aimHeadlamp, dippedBeams } from "./headlamps";
import { matchCanopyShadow } from "./r5/popping";
import { bindHandoff, shadeAtlas } from "./r5/handoff";
import { smooth } from "./smooth-switch";
import { skipDarkLamps } from "./smooth-lights";
import { contactLight } from "./contact-light";
import { sceneryLight } from "./r5/scenery-light";
import { groundBounce, indirectLight } from "./ground-bounce";
import { chassis } from "./dynamics";
import type { Ground } from "./game";
import { canopyShadow, pineMeshRange } from "./forest-shadows";
import type { World } from "./world";
import { fittedDaylight } from "./lighting-switch";
import { leanShadowFilter } from "./shadow-filter";

// Shadow maps have one mip. In divergent branches Safari can return zero
// for an implicit-LOD comparison, blacking out even the unoccluded beam.
// Keep Three's PCF kernel and use the same explicit level as the sun.
const shadowFunctions = THREE.ShaderChunk.shadowmap_pars_fragment.replaceAll(
  "texture( shadowMap, vec3(",
  "shadowTap( shadowMap, vec3(",
);

// Use the surveyed canopy as a second, world-anchored shadow layer. The
// primary PCF map stays at native texel density. Its footprint in light
// space is rectangular, so fading by camera distance alone leaves seams.
const receiver = /* glsl */ `
  float shadowTap(sampler2DShadow depth, vec3 coord) {
    return textureLod(depth, coord, 0.);
  }
  ${shadowFunctions}
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  varying vec4 vSolarPoint;
  varying float vMountain;
  uniform vec3 crownRay;
  uniform float originalLight;
  uniform vec3 observer;
  #ifdef GROUND_CONTACT
    ${contactLight}
  #endif
  ${indirectLight}
  float terrainShadow(sampler2DShadow depth, vec2 size, float intensity, float bias, float radius, vec4 projected) {
    // Only the directional projection has constant homogeneous W.
    if (projected.w != 1.) return getShadow(depth,size,intensity,bias,radius,projected);
    if (vMountain <= .001 || directionalLights[0].color.b == 0.) return 0.;
    vec3 pos = projected.xyz / projected.w;
    vec3 inset = min(pos, 1.-pos);
    // Smooth each plane separately. Their product also rounds off corners.
    vec3 inner = smoothstep(vec3(.008,.008,.005),vec3(.20,.18,.092),inset);
    float range = distance(vSolarPoint.xyz,observer);
    // Hand off to the surveyed canopy before the live trees disappear.
    // Otherwise the road brightens between the two layers, especially
    // with the shorter mesh range on phones.
    const float meshRange = PINE_RANGE;
    float local = inner.x*inner.y*inner.z*(1.-smoothstep(.55*meshRange,meshRange,range));
    float nearShade = 1.;
    if(local>0.){
      // Split shadows by caster separation in the orthographic depth map.
      // Keep a tight kernel on trunks, posts and rock contacts. A branch
      // 43 m up the light ray projects a ~20 cm solar penumbra radius.
      float kernel = radius*(1. + .89*smoothstep(19.,120.,range));
      #ifdef GROUND_CONTACT
        kernel = mix(kernel,1.,groundLight.b);
      #endif
      #ifdef SHADOWMAP_TYPE_BASIC
      // The fallback has no hardware bilinear comparison. Slide the
      // weights over texel centres so crossing a cell doesn't flip a tap.
      // One depth fetch serves both the contact and penumbra filters.
      const int side = SOLAR_SIDE;
      const float halfWidth = float(side)*.5;
      vec2 centre = pos.xy*size;
      vec2 base = floor(centre + .5 - halfWidth);
      float r = min(kernel+.35,halfWidth);
      float tightSum = 0., tightWeight = 0., wideSum = 0.;
      for(int y=0;y<side;y++) for(int x=0;x<side;x++){
        vec2 cell = base + vec2(x,y);
        vec2 delta = cell + .5 - centre;
        float tight = max(0.,1.-dot(delta,delta)/(r*r));
        vec2 wide = clamp(halfWidth-abs(delta),0.,1.);
        float gap = pos.z + bias - texelFetch(depth,ivec2(cell),0).r;
        float distant = smoothstep(14.,28.,gap*369.5);
        tightWeight += tight;
        tightSum += tight*(step(0.,gap)-distant);
        wideSum += wide.x*wide.y*distant;
      }
      // Summed weights of the sliding box are constant along both axes.
      float blocked = tightSum/tightWeight + wideSum/float((side-1)*(side-1));
      nearShade = 1.-intensity*min(1.,blocked);
      #elif defined(MOBILE_SOLAR)
      // A separable [1, 2, 1] tent at a fractional texel centre. Fold
      // adjacent pairs into the bilinear comparison hardware. The four
      // lookups follow the light grid continuously as the car moves.
      vec2 grid = pos.xy * size - .5;
      vec2 f = fract(grid);
      vec2 left = 3. - 2.*f;
      vec2 right = 1. + 2.*f;
      vec2 origin = floor(grid) + .5;
      vec2 lo = (origin - (1.-f)/left)/size;
      vec2 hi = (origin + 1. + f/right)/size;
      float z = pos.z + bias;
      vec2 a = vec2(shadowTap(depth, vec3(lo,z)), shadowTap(depth, vec3(hi.x,lo.y,z)));
      vec2 b = vec2(shadowTap(depth, vec3(lo.x,hi.y,z)), shadowTap(depth, vec3(hi,z)));
      float visibility = dot(mix(a,b,right.y*.25),vec2(left.x,right.x)*.25);
      nearShade = mix(1.,visibility,intensity);
      #else
      float spread = max(kernel,.20*size.y/128.);
      float visibility = 0.;
      const int taps = SOLAR_TAPS;
      for(int i=0;i<taps;i++){
        // Keep the filter in the light's texel grid. Rotating it per
        // screen pixel makes the same branch sparkle as the eye moves.
        vec2 offset = vogelDiskSample(i,taps,0.)/size;
        vec3 tight = vec3(pos.xy + offset*kernel,pos.z + bias);
        float contact = shadowTap(depth,tight);
        // Stagger the separation threshold over the disk to avoid a
        // second hard transition at one particular blocker distance.
        float split = tight.z - (14.+float(i)*14./float(taps))/369.5;
        float farTight = shadowTap(depth,vec3(tight.xy,split));
        float farWide = shadowTap(depth,vec3(pos.xy + offset*spread,split));
        visibility += min(contact + 1. - farTight,farWide);
      }
      nearShade = mix(1.,visibility/float(taps),intensity);
      #endif
      #ifdef GROUND_CONTACT
        nearShade = min(nearShade,groundLight.r);
      #endif
    }
    if(local >= 1.) return nearShade*vMountain;
    vec2 uv = (vSolarPoint.xz - crownBounds.xy)/crownBounds.zw;
    vec2 edge = min(uv,1.-uv);
    float cover = smoothstep(0.,.02,min(edge.x,edge.y))*vSolarPoint.w;
    float level = max(0.,log2(range / 1480.));
    float broad = textureLod(crownShadow,uv,level).r;
    // The surveyed transmission map was projected for the initial
    // sun. For another time, sample along today's projected light ray
    // through the canopy density channel outside the live PCF footprint.
    if (originalLight < 1.) {
      vec2 reach = crownRay.xz * (7. / max(.18,crownRay.y)) / crownBounds.zw;
      vec3 t = vec3(textureLod(crownShadow,uv+.35*reach,level).g,
                    textureLod(crownShadow,uv+.79*reach,level).g,
                    textureLod(crownShadow,uv+1.2*reach,level).g);
      broad = mix(t.x*t.y*t.z,broad,originalLight);
    }
    return mix(1.-cover*(1.-broad),nearShade,local)*vMountain;
  }
  #define getShadow terrainShadow
  #endif
`;

export async function prepareSunlight(
  world: World, ridge: ReturnType<typeof ridgeShadows>, model: THREE.Group,
  wheelPose: THREE.Vector4[], ground: Ground, lamp: THREE.SpotLight,
) {
  // Keep the spot cutoff and comparison on devices with raw depth.
  const sampled = world.renderer.shadowMap.type === THREE.BasicShadowMap
    ? receiver.replaceAll("SHADOWMAP_TYPE_PCF", "SHADOWMAP_TYPE_BASIC")
        .replaceAll("sampler2DShadow", "sampler2D")
        .replace("textureLod(depth, coord, 0.)", "step(coord.z, textureLod(depth, coord.xy, 0.).r)")
    : receiver;
  // The replacement keeps the first and last lines that foliageShadows() matches.
  const filtered = fittedDaylight && !world.mobile
    ? sampled.replace(/float spread = max\(kernel,[\s\S]*?nearShade = mix\(1\.,visibility\/float\(taps\),intensity\);/, leanShadowFilter)
    : sampled;
  const shadows = (world.mobile ? "\n#define MOBILE_SOLAR\n" : "") + matchCanopyShadow(filtered, world)
    .replace("SOLAR_TAPS", "10")
    .replace("SOLAR_SIDE", world.mobile ? "3" : "5")
    .replace("PINE_RANGE", pineMeshRange(world.mobile).toFixed(1));
  const lampFrame = model.matrixWorld;
  const wheelPlanes = wheelPose.map(() => new THREE.Vector4());
  const loadedRadius = { value: chassis.radius };
  const foot = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const initial = world.sunDirection.clone();
  const originalLight = { value: 1 };
  const canopy = await canopyShadow(world);
  const bounce = groundBounce(world, ground, canopy);
  const scenery = sceneryLight(world, ground, canopy);
  const wide = shadeAtlas(world, canopy);
  const wrapped = new Set<THREE.Material>();
  const depth = new Map<string, THREE.MeshDepthMaterial>();

  function wrap(material: THREE.Material) {
    if (!(
      material instanceof THREE.MeshStandardMaterial ||
      material instanceof THREE.MeshLambertMaterial
    ))
      return;
    if (wrapped.has(material)) return;
    wrapped.add(material);
    const prior = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    const tire = /^(Tire tread|Tire sidewalls|B5 tire|Recess shadow)$/.test(material.name);
    const enamel = world.mobile && isEnamel(material.name);
    material.customProgramCacheKey = () => key + (tire ? "/solar-tire" : enamel ? "/solar-paint" : "/solar");
    material.onBeforeCompile = function (shader, renderer) {
      prior.call(this, shader, renderer);
      // The terrain shader already binds the atlas to shade the forest
      // floor. Reuse its sampler to stay within the WebGL 2 minimum.
      const terrain = !!shader.uniforms.crownShadow;
      const uniforms = terrain ? "" : "uniform sampler2D crownShadow;\nuniform vec4 crownBounds;\n";
      shader.uniforms.crownShadow = { value: canopy };
      shader.uniforms.crownBounds = { value: canopy.userData.bounds };
      Object.assign(shader.uniforms, ridge.uniforms, bounce.uniforms, {
        originalLight, crownRay: { value: world.sunDirection }, lampFrame: { value: lampFrame },
      });
      shader.fragmentShader = shader.fragmentShader.replace("#include <lights_pars_begin>", dippedBeams);
      if (world.mobile && material instanceof THREE.MeshStandardMaterial) {
        // The standard lighting loop evaluates GGX even for a black
        // light. Skip it outside the beam, in fully cast shadows and on
        // moonless nights. Preserve the road and terrain's custom loops.
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <lights_fragment_begin>", THREE.ShaderChunk.lights_fragment_begin)
          .replaceAll("RE_Direct( directLight,", "if (directLight.color != vec3(0.)) RE_Direct( directLight,");
      }
      if (smooth && !world.mobile) shader.fragmentShader = skipDarkLamps(shader.fragmentShader);
      shader.uniforms.observer = { value: world.camera.position };
      // A pine's leader can see the sun even when its own bole is in shade.
      const weight = shader.vertexShader.includes("attribute float treeModel")
        ? "1. - .96*smoothstep(.3,8.,position.y)"
        : "1.";
      shader.vertexShader =
        `varying vec4 vSolarPoint;
        varying float vMountain;
        uniform sampler2D occluders;
        uniform vec4 ridgeArea;
        uniform vec3 ridgeDecode;
        ` +
        shader.vertexShader.replace(
          "#include <shadowmap_vertex>",
          `
        #include <shadowmap_vertex>
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          vSolarPoint = vec4(worldPosition.xyz, ${weight});
          ${enamel ? `
            // A phone shadow texel spans 11 cm. Keep the sun-facing paint
            // out of its own filter footprint without lifting tire shadows.
            vDirectionalShadowCoord[0] = directionalShadowMatrix[0] *
              (worldPosition + vec4(.15*shadowWorldNormal,0.));` : ""}
          #ifdef ROAD_RELIEF
            // The asphalt receives the sun but never casts into this map.
            // A full terrain bias would lift the receiver above the tread.
            vDirectionalShadowCoord[0] = directionalShadowMatrix[0] *
              (worldPosition + vec4(.009*shadowWorldNormal,0.));
          #endif
          {
            vec2 cell = (worldPosition.xz - ridgeArea.xy)/ridgeArea.zw;
            vec2 edges = min(cell,1.-cell);
            float height = dot(ridgeDecode,vec3(textureLod(occluders,cell,0.).rg,1.));
            vMountain = 1.-smoothstep(0.,.04,min(edges.x,edges.y))
                           *smoothstep(1.,7.,height-worldPosition.y);
          }
        #endif
      `,
        );
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <shadowmap_pars_fragment>",
        uniforms + shadows,
      ).replace("#include <lights_fragment_end>", `
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          irradiance += groundIrradiance(vSolarPoint.xyz, normal * mat3(viewMatrix));
        #endif
        #include <lights_fragment_end>
      `);
      bindHandoff(wide, shader, material.alphaTest > 0 || material.alphaHash);
      scenery.bind(shader);
      if (tire) {
        shader.uniforms.wheelPlanes = { value: wheelPlanes };
        shader.fragmentShader = "uniform vec4 wheelPlanes[4];\n" + shader.fragmentShader
          .replace("#include <lights_fragment_end>", `
            #include <lights_fragment_end>
            #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
              vec3 delta = vSolarPoint.xyz-lampFrame[3].xyz;
              vec3 local = delta*mat3(lampFrame);
              vec4 plane = wheelPlanes[(local.x < 0. ? 0 : 2)+(local.z < 0. ? 1 : 0)];
              float gap = max(0.,dot(delta,plane.xyz)+plane.w);
              // Downward-facing rubber sees mostly shaded pavement. Restore
              // the sky reflection as the shoulder curves away from the road.
              float facing = dot(normal,mat3(viewMatrix)*plane.xyz);
              float cover = (1.-smoothstep(-.9,.38,facing))*exp(-gap*15.);
              reflectedLight.indirectDiffuse *= 1.-.95*cover;
              reflectedLight.indirectSpecular *= 1.-.99*cover;
            #endif
          `);
      }
      if (material.defines?.GROUND_CONTACT) {
        shader.uniforms.wheelPose = { value: wheelPose };
        shader.uniforms.loadedRadius = loadedRadius;
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <lights_physical_fragment>", `
            #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
              float pixelRadius = clamp(.42*length(fwidth(vViewPosition)),.0025,.022);
              vec3 hitPoint = vSolarPoint.xyz;
              #ifdef ROAD_RELIEF
                hitPoint += grainOffset * (normalize(vViewPosition) * mat3(viewMatrix));
              #endif
              groundLight = groundVisibility(hitPoint,crownRay,pixelRadius);
              #ifdef ROAD_RELIEF
                groundLight.r *= grainVisibility;
              #endif
            #endif
            #include <lights_physical_fragment>
          `)
          .replace("#include <lights_fragment_end>", `
            #include <lights_fragment_end>
            #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
              reflectedLight.indirectDiffuse *= groundLight.g;
              reflectedLight.indirectSpecular *= groundLight.g;
              #ifdef USE_CLEARCOAT
                // Attenuate the sky leaking into rough wet reflections
                // through the same gap as the underlying aggregate.
                clearcoatSpecularIndirect *= groundLight.g;
              #endif
            #endif
          `);
      }
    };
    material.needsUpdate = true;
  }
  world.scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    if (object.receiveShadow) {
      if (Array.isArray(object.material)) object.material.forEach(wrap);
      else wrap(object.material);
    }
    // Avoid switching a shared depth material between textured/untextured
    // and instanced/ordinary meshes as neighboring barriers come into view.
    // A sign can have different front and back textures yet use a single
    // shadow shader. Keep groups with different coverage on Three's path.
    const m = Array.isArray(object.material) ? object.material[0] : object.material;
    if (
      !object.castShadow ||
      object.customDepthMaterial ||
      (Array.isArray(object.material) && object.material.some(part =>
        !!part.map !== !!m.map || part.side !== m.side || part.shadowSide !== m.shadowSide ||
        part.alphaTest || part.alphaToCoverage || part.displacementMap
      )) ||
      m.alphaTest ||
      m.alphaToCoverage ||
      m.displacementMap
    )
      return;
    const instanced = object instanceof THREE.InstancedMesh;
    const key = [
      instanced,
      instanced && !!object.instanceColor,
      !!m.map,
      m.shadowSide ?? m.side,
    ].join("/");
    if (!depth.has(key))
      depth.set(key, new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
    object.customDepthMaterial = depth.get(key);
  });
  return {
    update() {
      originalLight.value = THREE.MathUtils.smoothstep(initial.dot(world.sunDirection), .985, .9999);
      // Sample under each visible hub, so a bank or an unloaded wheel
      // changes the gap independently. Keep plane offsets car-relative.
      model.updateWorldMatrix(true, false);
      // Rocks and trees select beam casters before Three's shadow pass.
      if (lamp.intensity > 0) aimHeadlamp(lamp, lampFrame, world.mobile);
      bounce.update(lampFrame, lamp);
      scenery.update(lampFrame);
      const origin = lampFrame.elements;
      loadedRadius.value = chassis.radius + model.position.y;
      for (let i = 0; i < wheelPose.length; i++) {
        const hub = wheelPose[i];
        foot.set(hub.x, hub.y - loadedRadius.value, hub.z).applyMatrix4(lampFrame);
        const { height, slopeX = 0, slopeZ = 0 } = ground(foot.x, foot.z);
        normal.set(-slopeX, 1, -slopeZ).normalize();
        foot.set(foot.x - origin[12], height - origin[13], foot.z - origin[14]);
        wheelPlanes[i].set(normal.x, normal.y, normal.z, -normal.dot(foot));
      }
    },
    dispose() {
      for (const material of depth.values()) material.dispose();
    },
  };
}
