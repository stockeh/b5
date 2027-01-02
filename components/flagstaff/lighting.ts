import { frameState } from "./smooth-state";
import { shaderQueue } from "./shader-queue";
import { abortable } from "./loading";
import * as THREE from "three";
import type { VehicleState } from "./game";
import { starField } from "./stars";
import { decodeScan } from "./scan";
import { cloudField, cloudLight, cloudShade, cloudWeather } from "./clouds";
import { fittedDaylight, revisedLighting, spectralAtmosphere } from "./lighting-switch";
import { atmosphereDisc, atmosphereExposure, atmosphereShare, landBalance, landBeam, landFill, morningLift, observer, skyLevel, tintAloft } from "./atmosphere-model";
import { calibration, elevationOf, fittedBalance, fittedBeam, fittedFill, fittedSkyLevel, domeLevel, lowSunShare, morningExposure } from "./daylight";
import { atmosphereGrade, daylightGrade } from "./daylight-grade";
import { skyModel } from "./sky-model";
import { nightSky, nightSkyModel } from "./night-sky";
import { ambientOcclusion, occlusionResolve } from "./ambient-occlusion";
import { hubLayout } from "./contact-light";
import { chassis } from "./dynamics";
import type { Layer, World } from "./world";
import { atmosphere, plainsProfile, ridgeShadows, skyline, snowMist } from "./atmosphere";
import { motion, shutter, type RollingGear } from "./motion";
import { carDetail } from "./car-detail";
import { shadowDensity } from "./shadow-grid";
import { airlight } from "./airlight";
import { leanAir } from "./r5/optimize-air";
import { finiteGuard, finiteMips, guardedMips, guardedPixel } from "./finite-guard";
import { bushCoverHaze, bushCoverOn, keepCover } from "./bush/lead-cover";

// March light. Positive azimuth is clockwise from grid north.
export function solarVector(azimuth: number, elevation: number) {
  return new THREE.Vector3().setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(90 - elevation),
    THREE.MathUtils.degToRad(180 - azimuth),
  );
}

export function sunshine() {
  return {
    weather: cloudWeather(),
    reflection: { value: null as THREE.Texture | null },
    direct: new THREE.DirectionalLight(0xffc999, 2.2),
    daylight: { value: 0 },
    skyLight: { value: 1 },
    sunLight: { value: 1 },
    balance: { value: new THREE.Vector3(1, 1, 1) },
    grade: { value: new THREE.Vector4(0, 1, 1, 0) },
  };
}

type Sun = ReturnType<typeof sunshine>;

export async function lighting(world: World, lights: Sun, plains: THREE.DataTexture): Promise<Layer> {
  const { direct, daylight, skyLight, sunLight, balance, weather, reflection } = lights;
  const { scene, sunDirection, renderer, mobile, shadowPhase, request = fetch, signal } = world;
  // Keep the image element for the cloud-shade canvas readback below.
  const panorama = decodeScan("/flagstaff/sky.webp", signal, false, request, "auto");
  const [stars, sky, probe] = await Promise.all([
    starField(world, panorama, weather),
    panorama,
    decodeScan("/flagstaff/probe.webp", signal, false, request, "auto"),
  ]);
  signal?.throwIfAborted();
  sky.wrapS = THREE.RepeatWrapping;
  // The cloud volume and star shaders use explicit base-level lookups.
  sky.generateMipmaps = false;
  sky.minFilter = THREE.LinearFilter;
  renderer.initTexture(sky);
  // A few degrees of gloss blur would need a mip chain for the 4K sky.
  // Prefilter it once to 512 × 128 instead (341 KiB including all levels).
  const bank = document.createElement("canvas");
  bank.width = 512;
  bank.height = 128;
  const context = bank.getContext("2d");
  let cover: ReturnType<typeof cloudShade> | undefined;
  if (context) {
    context.imageSmoothingQuality = "high";
    context.drawImage(sky.image, 0, 0, bank.width, bank.height);
    cover = cloudShade(context.getImageData(0, 0, bank.width, bank.height));
    const map = new THREE.CanvasTexture(bank);
    map.wrapS = THREE.RepeatWrapping;
    renderer.initTexture(map);
    reflection.value = map;
  } else reflection.value = sky;
  // The last CPU read was for cloud shade. The sky and stars share
  // the uploaded texture and no longer need the 4096 × 1024 image.
  if (mobile) (sky as THREE.Texture).image = null;
  renderer.initTexture(weather.uniforms.cloudNoise.value);
  if (weather.volume) {
    weather.volume.attach(world);
    cover = weather.volume.shade;
  }
  probe.colorSpace = THREE.SRGBColorSpace;
  probe.mapping = THREE.EquirectangularReflectionMapping;
  // PMREM requires a half-float render target even when the source is LDR.
  // Keep the sky and hemisphere fill on WebGL 2 devices without one.
  let env: THREE.WebGLRenderTarget | undefined;
  if (
    renderer.extensions.has("EXT_color_buffer_float") ||
    renderer.extensions.has("EXT_color_buffer_half_float")
  ) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    env = pmrem.fromEquirectangular(probe);
    pmrem.dispose();
    scene.environment = env.texture;
  }
  probe.dispose();
  const { sun, moon } = world.sky;
  const table = revisedLighting ? skyModel() : undefined;
  if (table) {
    table.update(sun);
    renderer.initTexture(table.uniforms.skyTable.value);
  }

  const heavens = fittedDaylight ? nightSky(renderer, weather.uniforms.cloudNoise.value) : undefined;

  // The cloud layer and the sky gradient share the distant terrain's haze.
  const skybox = new THREE.Mesh(
    new THREE.SphereGeometry(1, 48, 32),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        ...weather.uniforms,
        daylight, skyLight, sunLight,
        sky: { value: sky },
        plains: { value: plains },
        sun: { value: sun },
        moon: { value: moon },
        ...table?.uniforms,
        ...heavens?.uniforms,
      },
      vertexShader: `
        varying vec3 vRay;
        void main() {
          vRay = position;
          gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.)).xyww;
        }
      `,
      fragmentShader: `
        varying vec3 vRay;
        uniform vec3 moon;
        ${skyline}
        ${cloudField}
        ${cloudLight}
        ${heavens ? nightSkyModel : ""}${spectralAtmosphere ? atmosphereDisc : ""}
        void main() {
          vec3 d = normalize(vRay);
          float phase = max(0.,dot(sun,d));
          float up = max(0.,d.y);
          vec3 zenith = mix(vec3(.083,.17,.35),vec3(.045,.195,.49),daylight);
          zenith *= (1.-.36*up)*(1.+.38*phase*phase);
          zenith = mix(vec3(.0018,.0042,.014),zenith,skyLight);
          vec3 col = mix(zenith,skylineLight(d,cameraPosition),exp(-8.6*up));
          // Peach scattering follows the sun on either side of the valley.
          float dawn = (1.-smoothstep(.1,.34,sun.y)) * exp(-up*9.);
          col += skyLight * dawn * vec3(.53,.2,.035) * smoothstep(-.16,.72,dot(sun,d));
${spectralAtmosphere ? `          col = domeLight(d, cameraPosition);
          float sunPixel = .6*length(fwidth(d));
` : table ? `          // Daylight comes from the scattering table. The tuned palette
          // carries sunrise, sunset and twilight.
          float physical = ${fittedDaylight ? "skyGain.w" : "physicalSky()"};
          if (physical > 0.) col = mix(col, mix(clearSky(d), skylineLight(d,cameraPosition), exp(-${fittedDaylight ? "mix(12.,40.,skyGain.z)" : "12."}*up)), physical);
` : ""}${fittedDaylight ? `          vec3 offset = (d-moon)*220.;
          float r = length(offset);
          float pixel = max(.005,.55*fwidth(r));
          if (nightState.z > 0.) col += nightGlow(d)*nightState.z*smoothstep(-.05,.05,d.y);
          vec4 cloud = cloudsAt(d,sun.y < -.14 ? moon : sun);
          float moonPhase = max(0., .5-.5*dot(sun,moon));
          // Aureole: a tight core and a broad aerosol skirt.
          float halo = (.9/(1.+r*r*.6) + .5*exp(-r*.12))*moonPhase*nightState.z;
          col += vec3(.10,.12,.16)*halo;
          vec3 behind = col;
          col = col*(1.-cloud.r) + cloudLight(cloud,phase,0.);
          // Distant banks sink into the air in front of them.
          col = mix(col, behind, .5*cloudExtra.z*cloud.r);
          // The disc keeps a visible contrast against the daytime sky.
          float lunarGain = mix(.55, 1.3*skyGain.x, smoothstep(-.1,.15,sun.y));
          col += lunarDisc(d, r, pixel, offset)*lunarGain*cloud.b;
` : `          // Analytic lunar disc with angular diameter 0.52 degrees. Use
          // the projected pixel footprint to keep its limb stable in motion.
          vec3 offset = (d-moon)*220.;
          float r = length(offset);
          float pixel = max(.005,.55*fwidth(r));
          vec3 normal = offset-moon*sqrt(max(0.,1.-r*r));
          float lit = smoothstep(-.09,.24,dot(normal,sun));
          float disc = (1.-smoothstep(1.-pixel,1.+pixel,r))*lit;
          float moonPhase = max(0., .5-.5*dot(sun,moon));
          float halo = exp(-r*.16) * moonPhase;
          col += vec3(.085,.10,.13) * halo * (1.-skyLight);
          // After the last solar light leaves the bank, reuse the same
          // shadow ray for moonlight. Both terms meet at zero in twilight.
          vec4 cloud = cloudsAt(d,sun.y < -.095 ? moon : sun);
          float moonGlow = moonPhase * smoothstep(.0,.32,moon.y)
              * (1.-smoothstep(-.18,-.095,sun.y)) * (.48+1.84*pow(max(0.,dot(d,moon)),8.));
          col = col*(1.-cloud.r) + cloudLight(cloud,phase,moonGlow);
          col += vec3(1.38,1.26,1.06)*disc*(1.-smoothstep(.12,.44,sun.y))*cloud.b;
`}${spectralAtmosphere ? `          col += atmoSolarDisc(d, sunPixel)*cloud.b*atmoGlow.w*(1.-atmoCover);
          col += (1.-atmoGlow.w) * sunLight * vec3(1.,.75,.46) * ((.09+.20*cloud.b)*pow(phase,18.) * smoothstep(-.01,.065,d.y)*skyGain.x
              + (1.14*pow(phase,450.) + 12.*smoothstep(.999981,.999993,phase))*cloud.b);
` : `          col += sunLight * vec3(1.,.75,.46) * ((.09+.20*cloud.b)*pow(phase,18.) * smoothstep(-.01,.065,d.y)${fittedDaylight ? "*skyGain.x" : ""}
              + (1.14*pow(phase,450.) + 12.*smoothstep(.999981,.999993,phase))*cloud.b);
`}          gl_FragColor = vec4(col,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  skybox.frustumCulled = false;
  skybox.renderOrder = 1000;
  if (bushCoverOn(world)) keepCover(stars.points.material as THREE.Material);
  scene.add(skybox, stars.points);

  const ambient = new THREE.HemisphereLight(0xe4edff, 0xa78a74, 1.05);
  direct.castShadow = true;
  const size = 128 * shadowDensity(mobile);
  // Extend the cross-road reach by a third without stretching texels.
  const width = Math.min(renderer.capabilities.maxTextureSize, (size * 4) / 3);
  direct.shadow.mapSize.set(width, size);
  Object.assign(direct.shadow.camera, {
    left: (-64 * width) / size,
    right: (64 * width) / size,
    bottom: -64,
    top: 64,
    near: 0.5,
    far: 370,
  });
  direct.shadow.camera.updateProjectionMatrix();
  direct.shadow.bias = -0.000055;
  direct.shadow.normalBias = 0.055;
  direct.shadow.radius = 1.4;
  scene.add(ambient, direct, direct.target);

  const focus = direct.target.position;
  // Quantize the light's image plane rather than the world axes. A texel
  // stays attached to its point on a tree as the camera rounds a bend.
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const previousRight = new THREE.Vector3();
  const previousUp = new THREE.Vector3();
  const spacing = 128 / size;
  const white = new THREE.Color(0xfff5df);
  const amber = new THREE.Color(0xff9356);
  const blue = new THREE.Color(0xa8c5ff);
  const fill = new THREE.Color(0xc6ddff);
  const night = new THREE.Color(0x98b8ed);
  const { smoothstep } = THREE.MathUtils;
  const beamTint = new THREE.Color(), fillTint = new THREE.Color(), cloudGrey = new THREE.Color(1, 1, 1), cloudDusk = new THREE.Color(.85, .6, .95);
  const earth = ambient.groundColor.clone(), tint = new THREE.Vector3(), balanceTint = new THREE.Vector3();
  return {
    update(_s?: number, _rear?: unknown, cut = false) {
      right.crossVectors(direct.up, sunDirection).normalize();
      up.crossVectors(sunDirection, right).normalize();
      // At kilometre-scale survey coordinates even a tiny rotation of
      // the sun moves a stationary tree across several shadow texels.
      // Rotate about the previous focus instead. Carry the fractional
      // translation into the caster masks as well as the snapped camera.
      if (previousRight.dot(right) > .999999 && previousUp.dot(up) > .999999) {
        shadowPhase.x = (shadowPhase.x + (focus.dot(right) - focus.dot(previousRight)) / spacing) % 2048;
        shadowPhase.y = (shadowPhase.y + (focus.dot(up) - focus.dot(previousUp)) / spacing) % 2048;
      } else shadowPhase.set(0, 0);
      previousRight.copy(right);
      previousUp.copy(up);
      const high = smoothstep(sun.y, .04, .51);
      const dusk = smoothstep(sun.y, -.16, .12);
      const day = smoothstep(sun.y, -.04, .25);
      // At sunrise the eastern sky lights the canyon before the direct
      // beam clears the ridge. Open up the shaded road as a dash camera
      // would, tapering back to the daylight exposure by mid-morning.
      const morning = sun.x > 0
        ? smoothstep(sun.y, -.022, .057) * (1 - smoothstep(sun.y, .083, .28)) : 0;
      const clear = sun.x > 0 ? smoothstep(sun.y, .042, .085) : 0;
      const light = THREE.MathUtils.lerp(.27 * dusk + .73 * day, .93, morning);
      renderer.toneMappingExposure = 1 + (1.03 - .64 * clear) * morning;
      const moonlight = smoothstep(moon.y, 0, .36) * (.5 - .5 * sun.dot(moon))
        * (1 - smoothstep(sun.y, -.18, 0));
      daylight.value = Math.max(high, .92 * clear);
      skyLight.value = light;
      sunLight.value = smoothstep(sun.y, -.009, .054);
      table?.update(sun);
      weather.update(world.sky.minutes);
      stars.update(renderer.domElement.height, moonlight);
      scene.environmentRotation.y = Math.PI * .2 - Math.atan2(sun.z, sun.x);
      scene.environmentIntensity = .067 + .033 * moonlight + 1.31 * light;
      ambient.color.copy(night).lerp(fill, Math.max(day, morning));
      ambient.intensity = (.134 + .09 * moonlight + .98 * light) * (env ? 1 : 1.48);
      if (sun.y > 0) {
        // Cloud shade takes energy from the sun and returns a smaller
        // diffuse component to the sky. Preserve shadow placement and hue.
        const shade = cover?.(world.camera.position, sun, weather.uniforms.cloudWind.value.x) ?? 0;
        ambient.intensity *= 1 + .17 * shade;
        direct.color.copy(amber).lerp(white, smoothstep(sun.y,.015,.46) + .36 * morning);
        direct.intensity = smoothstep(sun.y, 0, .12 - .049 * morning) * (4.25 + 2.05 * high) * (1 - .34 * shade);
      } else {
        direct.color.copy(blue);
        direct.intensity = .39 * moonlight;
      }
      const low = day * (1 - high);
      const warm = morning * (1 - clear);
      balance.value.set(
        1 + .11 * low + .48 * warm,
        1 + .035 * low + .16 * warm,
        1 - .065 * low - .28 * warm,
      );
      if (spectralAtmosphere && table?.uniforms.skyGain) {
        const { lerp } = THREE.MathUtils;
        const degrees = elevationOf(sun.y);
        const east = smoothstep(sun.x, -.2, .2);
        const share = atmosphereShare(degrees);
        const exposure = atmosphereExposure(degrees, east);
        renderer.toneMappingExposure = exposure;
        // The live table already holds scene radiance.
        table.uniforms.skyGain.value.set(1, smoothstep(degrees, -13, -7), share, 1);
        heavens?.update(world.sky.minutes, sun, moon);
        const sky = lerp(domeLevel(degrees, sun.x <= 0), skyLevel(degrees, east) * smoothstep(degrees, -14, -7), share) / exposure;
        const noon = smoothstep(degrees, 2, 20);
        const bright = east * share * smoothstep(degrees, 0, 3);
        const key = sky * lerp(lerp(.9, 1.5, 1 - smoothstep(degrees, -5, 0)) * observer.cloud, 1.7, noon) * lerp(1, .4, bright);
        landFill(Math.max(degrees, -6), east, fillTint);
        fillTint.lerp(cloudGrey, .3);
        if (share < 1) fillTint.lerp(fittedFill(Math.max(degrees, -4), beamTint).lerp(cloudGrey, .2), 1 - share);
        weather.relight(sun, moon, key, lerp(.5, .62, noon) * sky, fillTint, lerp(1, 3.2, bright));
        const aloft = weather.uniforms as { cloudSun?: { value: THREE.Vector3 }; cloudSunHigh?: { value: THREE.Vector3 } };
        if (aloft.cloudSun?.value?.isVector3) tintAloft(aloft.cloudSun.value, 3.5, degrees, share, east);
        if (aloft.cloudSunHigh?.value?.isVector3) tintAloft(aloft.cloudSunHigh.value, 9, degrees, share, east);
        const level = landFill(degrees, east, fillTint);
        const fillLevel = lerp(light, level, share);
        skyLight.value = Math.min(1, fillLevel);
        const lit = share * smoothstep(degrees, -12, -4);
        daylight.value = lerp(daylight.value, Math.max(high, .92 * smoothstep(degrees, -3, 1.5)), share);
        scene.environmentIntensity = .067 + .033 * moonlight + 1.31 * fillLevel;
        ambient.color.lerp(fillTint, lit);
        ambient.intensity = (.134 + .09 * moonlight + .98 * fillLevel) * (env ? 1 : 1.48);
        ambient.groundColor.copy(earth);
        if (sun.y > 0) {
          const shade = cover?.(world.camera.position, sun, weather.uniforms.cloudWind.value.x) ?? 0;
          ambient.intensity *= 1 + .17 * shade;
          const legacy = smoothstep(sun.y, 0, .12 - .049 * morning) * (4.25 + 2.05 * high);
          const beam = landBeam(degrees, east, beamTint);
          direct.color.lerp(beamTint, share);
          direct.intensity = lerp(legacy, beam, share) * (1 - .34 * shade);
          sunLight.value = lerp(sunLight.value, smoothstep(degrees, 0, 2.5), share);
          ambient.groundColor.lerp(beamTint, .25 * share * smoothstep(degrees, 0, 3));
        }
        lights.grade.value.set(lerp(observer.keep, observer.morningKeep, morningLift(degrees, east)) * lit, 1 + observer.saturation * lit, 1 + observer.contrast * lit, lit);
        // The reference camera's fitted balance serves the morning.
        landBalance(degrees, tint).lerp(fittedBalance(degrees, east, balanceTint), morningLift(degrees, east));
        balance.value.lerp(tint, lit);
      } else if (fittedDaylight && table?.uniforms.skyGain) {
        const { lerp } = THREE.MathUtils;
        const degrees = elevationOf(sun.y);
        // Only the morning has reference footage. Evening land keeps its light.
        const east = smoothstep(sun.x, 0, .2);
        const share = lowSunShare(degrees) * east;
        const exposure = morningExposure(sun);
        renderer.toneMappingExposure = exposure;
        const legacySky = smoothstep(sun.y, .14, .30);
        // The table holds displayed radiance.
        // Evening land keeps the earlier light, so the dome leans a little toward it.
        const dome = sun.x > 0 ? smoothstep(degrees, -10, -5)
          : Math.max(legacySky, .8 * smoothstep(degrees, -10, -5));
        table.uniforms.skyGain.value.set(1 / exposure, sun.x > 0 ? smoothstep(degrees, -6, -2.5) : legacySky, lowSunShare(degrees), dome);
        heavens?.update(world.sky.minutes, sun, moon);
        // Cloud light follows the dome's level so both share one exposure.
        const sky = domeLevel(degrees, sun.x <= 0) / exposure;
        const noon = smoothstep(degrees, 2, 20);
        // The bright morning sky leaves less headroom above it.
        const room = lerp(1, .4, share * smoothstep(degrees, 0, 3));
        const key = sky * lerp(lerp(sun.x > 0 ? 1.4 : 1.9, 2.1, 1 - smoothstep(degrees, -5, 0)), 1.7, noon) * room;
        fittedFill(Math.max(degrees, -4), fillTint);
        fillTint.lerp(cloudGrey, .2).lerp(cloudDusk, .5 * (1 - smoothstep(degrees, -2, 10)));
        weather.relight(sun, moon, key, lerp(.5, .62, noon) * sky * lerp(1, 1.05, share * smoothstep(degrees, 0, 3)), fillTint,
          // Thin ice needs more light to read against the bright morning sky.
          lerp(1, 3.2, share * smoothstep(degrees, 0, 3)));
        const fitted = share * smoothstep(degrees, -3, 1.5);
        // Fill follows the model's sky irradiance, partly compensated.
        const level = Math.min(1.15, fittedSkyLevel(degrees) ** .35 * calibration.fill);
        const fillLevel = lerp(light, level, fitted);
        skyLight.value = Math.min(1, fillLevel);
        daylight.value = Math.max(daylight.value, .92 * fitted);
        scene.environmentIntensity = .067 + .033 * moonlight + 1.31 * fillLevel;
        ambient.color.lerp(fittedFill(degrees, fillTint), fitted);
        ambient.intensity = (.134 + .09 * moonlight + .98 * fillLevel) * (env ? 1 : 1.48);
        ambient.groundColor.copy(earth);
        if (sun.y > 0) {
          const shade = cover?.(world.camera.position, sun, weather.uniforms.cloudWind.value.x) ?? 0;
          ambient.intensity *= 1 + .17 * shade;
          const legacy = smoothstep(sun.y, 0, .12 - .049 * morning) * (4.25 + 2.05 * high);
          const beam = fittedBeam(degrees, beamTint);
          direct.color.lerp(beamTint, share);
          direct.intensity = lerp(legacy, beam, share) * (1 - .34 * shade);
          ambient.groundColor.lerp(beamTint, .25 * fitted);
        }
        lights.grade.value.set(calibration.keep * fitted, 1 + calibration.saturation * fitted,
          1 + calibration.contrast * fitted, fitted);
        // White balance applies to the land only, so the sky stays clean.
        balance.value.lerp(fittedBalance(degrees, 1, tint), fitted);
      }
      // Keep the allocated map and shader variant ready for moonrise.
      // On a moonless night only the moving headlamps need a depth pass.
      direct.shadow.autoUpdate = !direct.shadow.map || direct.intensity > 0 || sunLight.value > 0;
      // Drive the shadow volume from the camera, even when the nearest
      // survey station is behind the car or out of range off the road.
      // Bias towards the view, keeping the car inside the full PCF region.
      world.camera.getWorldDirection(focus);
      focus.y = 0;
      focus.multiplyScalar(22).add(world.camera.position);
      const x = focus.dot(right) / spacing - shadowPhase.x;
      const y = focus.dot(up) / spacing - shadowPhase.y;
      focus.addScaledVector(right, (Math.round(x) - x) * spacing);
      focus.addScaledVector(up, (Math.round(y) - y) * spacing);
      direct.position.copy(focus).addScaledVector(sunDirection, 205);
      weather.volume?.update(cut && !frameState.held);
    },
    dispose() {
      direct.shadow.dispose();
      weather.uniforms.cloudNoise.value.dispose();
      weather.volume?.dispose();
      if (reflection.value !== sky) reflection.value?.dispose();
      sky.dispose();
      table?.dispose();
      heavens?.dispose();
      env?.dispose();
    },
  };
}

// A cold WebKit GPU process can lose its context when all of the road and
// car programs are linked at once. Limit the outstanding surface materials
// while letting the driver compile each group in parallel.
function mobileShaderGroups(scene: THREE.Scene) {
  const groups: THREE.Group[] = [];
  const materials = new Set<THREE.Material | THREE.Material[]>();
  let objects: THREE.Object3D[] = [];
  function enqueue(batch: THREE.Object3D[]) {
    const group = new THREE.Group();
    // Compile the original meshes against the real scene lights without
    // reparenting them or recursively compiling children in other batches.
    group.traverse = visit => batch.forEach(object => visit(object));
    groups.push(group);
  }
  scene.traverse(object => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line ||
          object instanceof THREE.Points || object instanceof THREE.Sprite)) return;
    if (materials.size >= 16 && !materials.has(object.material)) {
      enqueue(objects);
      objects = [];
      materials.clear();
    }
    materials.add(object.material);
    objects.push(object);
  });
  enqueue(objects);
  return groups;
}

// Three compiles surface shaders only. Queue one example of each depth
// shader with the same inputs as the PCF pass, without copying any buffers.
function shadowCasters(scene: THREE.Scene) {
  const casters = new THREE.Group();
  const seen = new Set<THREE.Material>();
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh) || !object.castShadow) return;
    const depth = object.customDepthMaterial;
    if (!(depth instanceof THREE.MeshDepthMaterial) || seen.has(depth)) return;
    seen.add(depth);
    const surface = Array.isArray(object.material) ? object.material[0] : object.material;
    const opposite = [THREE.BackSide, THREE.FrontSide, THREE.DoubleSide] as const;
    depth.side = surface.shadowSide ?? opposite[surface.side as THREE.Side];
    depth.map = surface.map;
    depth.alphaTest = surface.alphaToCoverage ? .5 : surface.alphaTest;
    if (object instanceof THREE.InstancedMesh) {
      const instance = new THREE.InstancedMesh(object.geometry, depth, 0);
      instance.instanceColor = object.instanceColor;
      casters.add(instance);
    } else casters.add(new THREE.Mesh(object.geometry, depth));
  });
  return casters;
}

// Use 2x coverage only when the driver can resolve into the textures
// directly. Otherwise the extra multisample HDR and depth renderbuffers
// and their full-frame blit compete with the scene for mobile bandwidth.
export function mobileSamples(gl: WebGL2RenderingContext, hdr: boolean) {
  if (!gl.getExtension("WEBGL_multisampled_render_to_texture")) return 0;
  const counts = (format: number): Int32Array =>
    gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES);
  const color = counts(hdr ? gl.RGBA16F : gl.RGBA8);
  const depth = counts(gl.DEPTH_COMPONENT24);
  return color?.includes(2) && depth?.includes(2) ? 2 : 0;
}

// Work directly in the existing linear resolve. A thin continuous rail
// has a supporting neighbour along its tangent. A one-pixel glint in a
// canopy typically has none. Filter in perceptual space so a tiny patch
// of sky cannot spill its full HDR energy into otherwise dark leaves.
const mobileResolve = /* glsl */ `
  float brightness(vec3 c) { return dot(c, vec3(.25,.625,.125)); }
  vec3 resolveEdges(vec3 c, float scenery) {
    float y = brightness(c);
    vec2 px = 1. / viewport;
    vec3 l = hdrClean(textureLod(colorBuffer, st-vec2(px.x,0.), 0.).rgb);
    vec3 r = hdrClean(textureLod(colorBuffer, st+vec2(px.x,0.), 0.).rgb);
    vec3 b = hdrClean(textureLod(colorBuffer, st-vec2(0.,px.y), 0.).rgb);
    vec3 t = hdrClean(textureLod(colorBuffer, st+vec2(0.,px.y), 0.).rgb);
    vec4 side = vec4(brightness(l),brightness(r),brightness(b),brightness(t));
    vec4 gap = abs(side-y);
    float contrast = max(max(gap.x,gap.y),max(gap.z,gap.w));
    if (contrast < .008*(1.+y)) return c;
    vec2 cost = gap.xz + gap.yw + .012;
    vec2 along = mix(cost.yx / (cost.x + cost.y), vec2(.5), .19);
    vec3 line = along.x*(sqrt(max(l,0.))+sqrt(max(r,0.)))
              + along.y*(sqrt(max(b,0.))+sqrt(max(t,0.)));
    float least = min(min(gap.x,gap.y),min(gap.z,gap.w));
    float isolated = smoothstep(.02,.14,least/(1.+y));
    float weight = mix(.41,.81,isolated)*smoothstep(.008,.077,contrast/(1.+y));
    // A near-horizontal seam can remain jagged even when its neighbours
    // along the edge agree. Blend across these high-contrast edges lightly.
    vec3 filtered = mix(sqrt(max(c,0.)),line*.5,weight*mix(.70,1.,scenery));
    if (scenery < .5 && !seated) {
      vec3 across = sqrt(max(l,0.))+sqrt(max(r,0.))+sqrt(max(b,0.))+sqrt(max(t,0.))-line;
      float edge = smoothstep(.06,.33,contrast/(1.+y));
      filtered = mix(filtered, across*.5, .19*edge);
    }
    return filtered * filtered;
  }
`;

// Single render of the world into a linear target. Recover
// view-space positions from the resolved depth for nearby contact shading.
export function film(world: World, { direct, daylight, skyLight, sunLight, balance, grade }: Sun) {
  const { renderer, camera, scene, mobile } = world;
  const ridge = ridgeShadows(world);
  const mist = snowMist(world);
  const plains = plainsProfile(world);
  const blur = shutter(camera);
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const hdr = renderer.extensions.has("EXT_color_buffer_float");
  const target = new THREE.WebGLRenderTarget(1, 1, {
    samples: mobile ? mobileSamples(renderer.getContext() as WebGL2RenderingContext, hdr) : 4,
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    // An HDR frame gets its own chain, built from finite pixels only.
    generateMipmaps: !mobile && !hdr,
    minFilter: mobile || hdr ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter,
  });
  const mips = !mobile && hdr ? finiteMips(renderer, target.texture) : undefined;
  let detail: ReturnType<typeof carDetail> | undefined;
  const occlusion = revisedLighting && !mobile && hdr
    ? ambientOcclusion(renderer, camera, target.depthTexture!) : undefined;
  const post = new THREE.Scene();
  const screen = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const orientation = new THREE.Euler(0, 0, 0, "YXZ");
  const carFromEye = new THREE.Matrix4();
  const { wheelbase, frontFraction } = chassis;
  const { front } = hubLayout;
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      ...ridge.uniforms,
      ...mist.uniforms,
      plains: { value: plains },
      ...blur.uniforms,
      daylight, skyLight, sunLight,
      balance,
      sun: { value: world.sky.sun },
      lightDepth: { value: null as THREE.DepthTexture | null },
      shadowProject: { value: direct.shadow.matrix },
      driveToWorld: { value: camera.matrixWorld },
      colorBuffer: { value: target.texture },
      depthBuffer: { value: target.depthTexture },
      invProj: { value: camera.projectionMatrixInverse },
      viewport: { value: new THREE.Vector2() },
      focusDistance: { value: 0 },
      seated: { value: false },
      carFromEye: { value: carFromEye },
      ...(revisedLighting ? skyModel().uniforms : {}),
      ...occlusion?.uniforms,
      ...mips?.uniforms,
      ...(fittedDaylight ? { grade } : {}),
    },
    vertexShader: `
      varying vec2 st;
      void main(){
        st = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }`,
    fragmentShader: `
      varying vec2 st;
      ${atmosphere(mobile, renderer.shadowMap.type === THREE.BasicShadowMap)}
      uniform sampler2D colorBuffer;
      uniform highp sampler2D depthBuffer;
      uniform mat4 invProj;
      uniform vec2 viewport;
      uniform float focusDistance;
      uniform vec3 balance;
      uniform mat4 carFromEye;
      vec3 positionAt(vec2 p) {
        float depth = texture2D(depthBuffer, p).x;
        vec4 pos = invProj * vec4(p*2.-1.,depth*2.-1.,1.);
        return pos.xyz/pos.w;
      }
      ${finiteGuard}
      ${guardedPixel}
      ${mips ? guardedMips : "vec3 guardedMip(vec2 p, float level) { return textureLod(colorBuffer, p, level).rgb; }"}
      ${motion(mobile)}
      ${mobile ? mobileResolve : ""}
      ${occlusion ? occlusionResolve : ""}
      ${spectralAtmosphere ? atmosphereGrade : fittedDaylight ? daylightGrade : ""}
      // Open the aperture for the parked portrait only. Reject samples
      // in the focus band so the bright roof doesn't bleed into the trees.
      vec3 defocus(vec3 col, inout float d) {
        float radius = clamp(1. - 1.33 * focusDistance/d, 0., 1.) * viewport.y * .005;
        if (radius < .5) return col;
        float level = max(0.,log2(.51*radius));
        vec2 axis = vec2(1.,0.);
        float total = 1.;
        float diopters = 1./d;
        for (int i=0; i<12; ++i) {
          float r = radius * sqrt((float(i)+.5)/12.);
          vec2 p = st + axis * r / viewport;
          float depth = -positionAt(p).z;
          float weight = smoothstep(1.33,1.65,depth/focusDistance);
          col += guardedMip(p,level) * weight;
          total += weight;
          diopters += weight/depth;
          axis = mat2(-.73737,.67549,-.67549,-.73737) * axis;
        }
        // Carry the same depth filter through aerial perspective to avoid
        // bright pinholes from a distant ridge between foreground branches.
        d = total/diopters;
        return col/total;
      }
      void main(){
        vec4 image = guardedPixel(st);
        float glazing = seated ? image.a : 1.;
        image.a = sceneryMask(image.a);
        vec3 col = ${mobile ? "resolveEdges(image.rgb,image.a)" : "image.rgb"};
        vec3 pos = positionAt(st);
        ${occlusion ? "" : "vec3 n = normalize(cross(dFdx(pos), dFdy(pos)));"}
        float random = fract(52.982*fract(dot(gl_FragCoord.xy, vec2(.06711,.005838))));
        float d = -pos.z;
        float hazeDepth = d;
        float carZ = 0.;
        if (exposure > 0. && image.a > .8) col = scenery(col,pos);
        if (focusDistance > 0.) col = defocus(col,hazeDepth);
        float rolling = 0.;
        if (!seated && any(greaterThan(sweep,vec4(0.)))) {
          vec3 wheel = rollWheel(image,pos,rolling);
          col = mix(col,wheel,rolling);
        }
${occlusion ? `        if (d < 60.) {
          float weight = mix(.6,1.,image.a)*(1.-rolling);
          if (d < 15.) {
            vec3 q = (carFromEye*vec4(pos,1.)).xyz;
            carZ = q.z;
            float ground = (1.-smoothstep(.04,.28,q.y))*image.a;
            weight *= 1.-.88*ground*(1.-smoothstep(0.,1.4,length(max(abs(q.xz)-vec2(.9,2.25),0.))));
          }
          if (weight > 0.) col = applyOcclusion(col, resolveOcclusion(d), weight);
        }
` : `        if (d < ${mobile ? 42 : 85}.) {
          float occlusion = 0.;
          float radius = min(70., viewport.y*.54/(d*invProj[1][1]));
          // A compact, fixed pattern on mobile avoids random dark pinholes
          // on low-resolution edges as the camera moves.
          vec2 axis = ${mobile ? "vec2(.41,.17)" : "vec2(cos(6.283*random), sin(6.283*random))"};
          const int taps = ${mobile ? 4 : 11};
          for(int i=0;i<taps;++i) {
            float t = (float(i)+.5)/float(taps);
            vec3 delta = positionAt(st + axis*(1.+radius*t*t)/viewport) - pos;
            float r = length(delta);
            occlusion += max(0.,(dot(n,delta)-.009)/max(r,.001)-.08) * (1.-smoothstep(.1,1.5,r));
            axis = mat2(-.73737,.67549,-.67549,-.73737) * axis;
          }
          // The ground shader already accounts for the chassis and tyres.
          // Keep screen-space creases without projecting the car over its
          // own wheels or painting another halo onto sunlit ground.
          // The centre-frame depth would stamp sharp spoke shadows back
          // onto the exposure, including where the road shows through.
          float weight = mix(.55,1.,image.a)*(1.-rolling);
          if (d < 15.) {
            vec3 q = (carFromEye*vec4(pos,1.)).xyz;
            carZ = q.z;
            float ground = (1.-smoothstep(.04,.28,q.y))*image.a;
            weight *= 1.-.88*ground*(1.-smoothstep(0.,.72,length(max(abs(q.xz)-vec2(.9,2.25),0.))));
          }
          col *= 1. - weight*min(.57, occlusion * ${mobile ? "1.42" : "1.84"}/float(taps)) * (1.-smoothstep(${mobile ? "18.,42." : "38.,85."},d));
        }
`}        if(hazeDepth < 14100.) col = air(col,pos*(hazeDepth/d),random,glazing);
        // Broad veiling glare from bright sky around branches. Use the
        // resolved linear HDR image to avoid halos at the silhouette.
        ${
          mobile
            ? ""
            : `
        float level = max(1., log2(viewport.y/48.));
        vec3 spill = guardedMip(st,level)*.6
                   + guardedMip(st,level + 1.8)*.4;
        col += min(spill,vec3(4.)) * (.028-.007*daylight);
        `
        }
        // Lift shadow detail as daylight fades. Roll the extra gain off
        // before the lit road, brake lamps and instruments clip to white.
        float lowLight = 1. - smoothstep(.0,.44,skyLight);
        float peak = max(col.g,max(col.r,col.b));
        col *= 1. + (1.65*lowLight${spectralAtmosphere ? "*(1.-.8*grade.w*smoothstep(12000.,14000.,hazeDepth))" : ""})/(1.+14.*peak);
        // Leave room for beam detail on reflective zinc and snow. A soft
        // knee on the brightest channel keeps the hue of reflective signs
        // and leaves the lamps and dashboard on their own exposure curve.
        if (lowLight > 0. && peak > .62) {
          float excess = peak - .62;
          float shoulder = .62 + excess/(1.+.62*excess);
          col *= mix(1.,shoulder/peak,lowLight*image.a);
        }
        col = col * mix(${fittedDaylight ? "mix(balance,vec3(1.),grade.w*smoothstep(12000.,14000.,hazeDepth))" : "balance"},${fittedDaylight ? "mix(vec3(1.,1.09,1.13),vec3(1.),grade.w)" : "vec3(1.,1.09,1.13)"},smoothstep(350.,2400.,hazeDepth))
          + vec3(.003,.0028,.0034);
        col *= 1.-.245*dot(st-.5,st-.5);
${fittedDaylight ? "        if (grade.w > 0.) col = expose(col);\n" : ""}        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
${fittedDaylight ? "        if (grade.w > 0.) gl_FragColor.rgb = respond(col, gl_FragColor.rgb);\n" : ""}        // ACES pushes bright reds toward orange. Recover the rear lamps'
        // saturation at night, retaining the brighter brake filament.
        if (!seated && lowLight > 0. && image.a < .75 && carZ > 1.28) {
          float red = image.r - 2.*max(image.g,image.b);
          float lamp = smoothstep(.25,.72,red)*smoothstep(1.28,1.55,carZ)*lowLight;
          float highlight = smoothstep(.8,2.4,red);
          gl_FragColor.rgb *= mix(vec3(1.),vec3(.85+.15*highlight,.21,.36),lamp);
        }
        #include <colorspace_fragment>
        gl_FragColor.rgb += ${mobile ? ".004" : ".009"}*(random-.5);
      }`,
  });
  const scattering = airlight(world, direct, material);
  if (bushCoverOn(world)) bushCoverHaze(material);
  const plane = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(plane, material);
  post.add(quad);
  const lean = leanAir(world, quad, material, screen);
  // The final pass is independent of scenery, car materials and light
  // counts. Start its link while the CPU is still building the world.
  if (mobile && renderer.extensions.has("KHR_parallel_shader_compile")) renderer.compile(post, screen);
  let localOnly = false;
  function bindScene(warmup = false) {
    const size = renderer.getDrawingBufferSize(material.uniforms.viewport.value);
    target.setSize(size.x, size.y);
    detail?.resize(size.x, size.y);
    occlusion?.resize(size.x, size.y);
    // Exercise the real camera frustum and bindings without shading a full
    // frame that will never be presented. Restore full coverage on live draws.
    target.scissorTest = warmup;
    if (warmup) target.scissor.set(0, 0, 1, 1);
    renderer.setRenderTarget(target);
  }
  return {
    ridge,
    plains,
    seated: material.uniforms.seated,
    samples: target.samples,
    updateShadows: ridge.update,
    async prepare(
      signal: AbortSignal, mirrors?: THREE.Group, model?: THREE.Group,
      progress?: (completed: number, total: number) => Promise<void>, settled?: Promise<void>,
    ) {
      signal.throwIfAborted();
      if (mobile && model) detail = carDetail(world, model, hdr);
      // Match the actual scene and post targets even on the first link.
      const variants = shadowCasters(scene);
      if (mirrors) variants.add(mirrors);
      const parallel = mobile && renderer.getContext().getExtension("KHR_parallel_shader_compile");
      if (parallel && renderer.info.programs && model && settled) {
        const previous = renderer.getRenderTarget();
        try { bindScene(); } finally { renderer.setRenderTarget(previous); }
        // The car resolve is hidden except during a chase draw.
        if (detail) variants.add(detail.patch.clone(false));
        localOnly = true;
        const prepare = shaderQueue(renderer, scene, camera, target, parallel, signal);
        return prepare(variants, post, screen, model, settled, progress);
      }
      const groups = mobile ? mobileShaderGroups(scene) : [scene];
      for (const [i, group] of groups.entries()) {
        signal.throwIfAborted();
        const previous = renderer.getRenderTarget();
        let compiled: Promise<unknown>;
        try {
          bindScene();
          const extra = i === 0 ? renderer.compileAsync(variants, camera, scene) : undefined;
          const surfaces = renderer.compileAsync(group, camera, scene);
          renderer.setRenderTarget(null);
          compiled = i === 0 ? Promise.all([extra, surfaces, occlusion?.prepare(), scattering?.prepare(), lean?.prepare(),
            mips?.prepare(), renderer.compileAsync(post, screen)]) : surfaces;
        } finally {
          // Restore the target before yielding to concurrent layer work.
          renderer.setRenderTarget(previous);
        }
        // A lost context can leave Three polling for shader readiness.
        await abortable(compiled, signal);
        signal.throwIfAborted();
        // Resolve bindings before issuing more GPU work. Three caches
        // these lookups, so only newly linked programs touch the driver.
        for (const program of renderer.info.programs ?? []) program.getUniforms();
        if (i + 1 < groups.length) await progress?.(i + 1, groups.length);
      }
    },
    prime(uploadRoute = false) {
      const hidden: THREE.Object3D[] = [];
      const culled: THREE.Object3D[] = [];
      const batches = new Map<THREE.InstancedMesh,
        Pick<THREE.InstancedMesh, "count" | "onBeforeRender" | "onBeforeShadow">>();
      const ranges = new Map<THREE.BufferGeometry, { start: number; count: number }>();
      try {
        bindScene(true);
        // Bind buffers without rasterizing the whole county. On parallel
        // mobile drivers leave the hidden reserve out of this pass.
        const visit = localOnly ? scene.traverseVisible : scene.traverse;
        if (uploadRoute) visit.call(scene, (object) => {
          if (!object.visible) {
            hidden.push(object);
            object.visible = true;
          }
          if (!(
            object instanceof THREE.Mesh ||
            object instanceof THREE.Line ||
            object instanceof THREE.Points
          ))
            return;
          if (object.frustumCulled) {
            culled.push(object);
            object.frustumCulled = false;
          }
          // Visibility callbacks normally shorten an instance list for
          // each camera, sometimes to zero (e.g. aspens at the start).
          // Submit one instance in each pass, even for an empty batch.
          if (object instanceof THREE.InstancedMesh && object.instanceMatrix.count) {
            const { count, onBeforeRender, onBeforeShadow } = object;
            batches.set(object, { count, onBeforeRender, onBeforeShadow });
            object.onBeforeRender = function (...args) {
              onBeforeRender.apply(this, args);
              this.count = 1;
            };
            object.onBeforeShadow = function (...args) {
              onBeforeShadow.apply(this, args);
              this.count = 1;
            };
          }
          const geometry = object.geometry;
          if (!ranges.has(geometry)) {
            ranges.set(geometry, { ...geometry.drawRange });
            // Empty draws bind buffers but can defer pipeline creation.
            // Exercise one triangle on both devices, scissored to one pixel.
            // Grouped props need every group's original index offset.
            if (!Array.isArray(object.material)) geometry.setDrawRange(0, 3);
          }
        });
        // A wet-road reflection can consume the pending shadow update
        // before the off-camera casters above have been made visible.
        if (uploadRoute) renderer.shadowMap.needsUpdate = true;
        renderer.render(scene, camera);
        occlusion?.render();
      } finally {
        for (const [object, saved] of batches) Object.assign(object, saved);
        for (const object of hidden) object.visible = false;
        for (const object of culled) object.frustumCulled = true;
        for (const [geometry, range] of ranges) geometry.setDrawRange(range.start, range.count);
        renderer.setRenderTarget(null);
      }
    },
    render(state: VehicleState, dt = 0, rideOffset = 0, chase = false, rolling?: RollingGear) {
      // Transform in double precision first. Directly subtracting UTM
      // coordinates in the shader causes jitter at the contact patches.
      orientation.set(state.pitch, -state.yaw, -state.roll);
      carFromEye.makeRotationFromEuler(orientation)
        .setPosition(state.x, state.y, state.z)
        .invert()
        .multiply(camera.matrixWorld);
      carFromEye.elements[13] -= rideOffset;
      carFromEye.elements[14] -= front - wheelbase * (1 - frontFraction);
      mist.update();
      material.uniforms.focusDistance.value = camera.focus;
      bindScene();
      if (!chase || state.damage?.hits.length || !detail?.draw(target)) renderer.render(scene, camera);
      blur.update(state, dt, reducedMotion.matches, rolling);
      material.uniforms.lightDepth.value = direct.shadow.map!.depthTexture;
      mips?.render(target.width, target.height);
      occlusion?.render();
      scattering?.render(target.width, target.height);
      lean?.select();
      renderer.setRenderTarget(null);
      renderer.render(post, screen);
    },
    dispose() {
      ridge.dispose();
      mist.dispose();
      plains.dispose();
      detail?.dispose();
      occlusion?.dispose();
      mips?.dispose();
      scattering?.dispose();
      lean?.dispose();
      target.dispose();
      plane.dispose();
      material.dispose();
    },
  };
}
