import * as THREE from "three";
import { cloudDome } from "./clouds";
import { horizon } from "./atmosphere";
import { revisedLighting } from "./lighting-switch";
import { skyModel } from "./sky-model";
import type { sunshine } from "./lighting";
import type { World } from "./world";

const count = 48;
const scale = count / (Math.PI * 2);
const directions = Array.from({ length: count }, (_, i) =>
  new THREE.Vector2(Math.cos(i / scale), Math.sin(i / scale)));
const distances = [9, 23, 68, 180];
const range = 36;

// A small cylindrical probe follows the car. Its two channels store the
// slopes up to the terrain and the pine canopy around the windows. No
// additional cameras, texture uploads or inventory of offscreen trees.
export function carProbe(world: World, { daylight, skyLight, sunLight, weather, reflection }: ReturnType<typeof sunshine>) {
  const slopes = new Float32Array(2 * (count + 1));
  const shade = new THREE.Vector4();
  const eye = new THREE.Vector3(Infinity, 0, 0);
  function crown(x: number, y: number, z: number, radius: number) {
    const distance = Math.sqrt(x * x + z * z);
    if (distance >= range || y <= 0) return;
    const center = Math.atan2(z, x) * scale;
    // Feather a crown over at least one sector. Both edges of its footprint
    // and the far limit reach zero before we drop a sample.
    const width = 1 + Math.atan2(radius, distance) * scale;
    const top = Math.min(5, y / Math.max(.5, distance)) * (1 - THREE.MathUtils.smoothstep(distance, 20, range));
    for (let j = Math.ceil(center - width); j <= center + width; j++) {
      const k = ((j + count) % count) * 2 + 1;
      slopes[k] = Math.max(slopes[k], top * (1 - Math.abs(j - center) / width));
    }
  }
  return {
    update(x: number, y: number, z: number) {
      // Changing the light, turning the camera or orbiting a parked car
      // does not change the surrounding geometry.
      if (eye.x === x && eye.y === y + 1.1 && eye.z === z) return;
      eye.set(x, y + 1.1, z);
      for (let i = 0; i < count; i++) {
        const d = directions[i];
        let high = -.09;
        for (const r of distances) {
          high = Math.max(high, (world.height(x + d.x * r, z + d.y * r) - eye.y) / r);
        }
        slopes[2 * i] = high;
        slopes[2 * i + 1] = 0;
      }
      world.collisions.crowns(eye, range, crown);
      slopes[2 * count] = slopes[0];
      slopes[2 * count + 1] = slopes[1];
      // Project the skyline onto the hemisphere. A horizontal panel loses
      // sin²(elevation) of the diffuse sky in each sector. A vertical panel
      // is more sensitive to low obstructions on its own side of the car.
      shade.set(0, 0, 0, 0);
      for (let i = 0; i < count; i++) {
        const slope = Math.max(slopes[2 * i], slopes[2 * i + 1]);
        const blocked = slope / Math.sqrt(1 + slope * slope);
        shade.x += directions[i].x * blocked;
        shade.z += directions[i].y * blocked;
        shade.y += blocked * blocked;
        shade.w += blocked;
      }
      shade.multiplyScalar(1 / count);
    },
    uniforms: {
      sky: reflection, cloudWind: weather.uniforms.cloudWind,
      carSlopes: { value: slopes }, carShade: { value: shade },
      sun: { value: world.sky.sun }, daylight, skyLight, sunLight,
      drivingSeat: { value: false },
      ...(revisedLighting ? skyModel().uniforms : {}),
    },
    fragment: /* glsl */ `
      #define ROAD_PROBE
      ${horizon}
      ${cloudDome}
      uniform bool drivingSeat;
      uniform vec4 carShade;
      float skyVisibility(vec3 n) {
        float blocked = carShade.y * max(n.y,0.) + carShade.w * (1.-abs(n.y))
                      + 1.25*dot(n.xz,carShade.xz);
        // Leave some return from the hillsides and porous pine branches.
        return 1.-.69*clamp(blocked,0.,.83);
      }
      uniform vec2 carSlopes[${count + 1}];
      vec3 windows(vec3 p, vec3 ray) {
        vec3 d = mat3(bodyFrame)*ray;
        // Project the reflection point onto a local cylinder so a long
        // pane sees more than the single direction at its centre.
        vec3 q = d + mat3(bodyFrame)*(p-vec3(0.,1.1,0.))*.073;
        float f = fract(atan(q.z,q.x == 0. ? .000001 : q.x)/PI2)*${count}.;
        int i = min(int(f),${count - 1});
        vec2 slope = mix(carSlopes[i],carSlopes[i+1],f-float(i))*length(q.xz);
        float terrain = 1.-smoothstep(-.055,.055,q.y-slope.x);
        // Feather the reflected footprint as well as the treetop. With
        // only a height test, gaps between crowns form hard vertical bars
        // on almost horizontal rays across the doors and bumper.
        float pine = smoothstep(.0,.57,slope.y)*(1.-smoothstep(-.14,.14,q.y-slope.y));
        pine *= smoothstep(-.29,-.01,q.y);
        // The clearcoat and glass see the same moving bank as the driver.
        // One footprint lookup replaces the volume march in the reflection.
        vec3 air = horizonLight(d);
        // Integrate the pixel footprint on curved panels. Differentiate
        // the direction before the longitude seam or divergent branches.
        float footprint = 81.5*length(fwidth(d));
        #ifdef USE_CLEARCOAT
          float blur = 1.25;
        #else
          float blur = .18;
        #endif
        if (d.y > .035) {
          vec3 lateral = cloudOffset(d);
          vec3 point = lateral + d*sqrt(max(.01,1.-dot(lateral,lateral)));
          float level = max(blur,log2(max(1.,footprint)));
          vec2 bank = cloudBank(skyUV(point)+vec2(cloudWind.x,0.),level);
          float cover = 1.-exp2(-bank.x*3.65);
          vec3 blue = mix(vec3(.083,.17,.35),vec3(.045,.195,.49),daylight)*(1.-.36*d.y);
          vec3 sunTint = mix(vec3(1.,.33,.115),vec3(1.,.96,.87),smoothstep(-.01,.35,sun.y));
          vec3 white = vec3(.12,.18,.27)+sunTint*max(0.,bank.y-.26)*3.15;
          vec3 dome = vec3(.002,.004,.014)+skyLight*mix(blue,white,cover);
          air = mix(air,dome,smoothstep(.035,.41,d.y));
        }
        vec3 land = mix(vec3(.045,.054,.041),vec3(.17,.153,.137),terrain);
        return mix(air,land*(.05+skyLight),max(terrain,pine)*.91);
      }
    `,
  };
}
