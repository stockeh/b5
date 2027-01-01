import * as THREE from "three";
import { pole, siderealRate } from "./astronomy";
import { fetchData } from "./survey";
import type { World } from "./world";
import { cloudField, type cloudWeather } from "./clouds";
import { fittedDaylight } from "./lighting-switch";
import { faintStars, starFragment, starVertex } from "./night-sky";

// BSC5 stars visible from Boulder. One signed unit vector, magnitude
// and B-V colour index per star, eight bytes total. Sample the cloud
// field once per vertex as the stars rotate behind it.
export async function starField(
  world: World, panorama: Promise<THREE.Texture>, weather: ReturnType<typeof cloudWeather>,
) {
  const { sky, windTime: clock, signal, request } = world;
  const response = await fetchData("stars.bin", signal, request);
  const bytes = new DataView(await response.arrayBuffer());
  signal?.throwIfAborted();
  const count = bytes.byteLength / 8;
  const extra = fittedDaylight ? faintStars(9000) : undefined;
  const total = count + (extra ? extra.photometry.length / 2 : 0);
  const directions = new Float32Array(3 * total);
  const photometry = new Float32Array(2 * total);
  if (extra) { directions.set(extra.directions, 3 * count); photometry.set(extra.photometry, 2 * count); }
  for (let i = 0; i < count; ++i) {
    for (let j = 0; j < 3; j++) directions[i*3+j] = bytes.getInt16(i*8+j*2, true) / 32767;
    photometry[i*2] = bytes.getInt8(i*8+6) / 20;
    photometry[i*2+1] = (bytes.getUint8(i*8+7) - 40) / 100;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(directions, 3));
  geometry.setAttribute("star", new THREE.BufferAttribute(photometry, 2));
  const limit = { value: 7 };
  const material = new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    uniforms: {
      ...weather.uniforms,
      moon: { value: sky.moon }, sky: { value: await panorama },
      strength: { value: 0 }, scale: { value: 1 },
      ...(fittedDaylight ? { clock, limit } : {}),
    },
    vertexShader: fittedDaylight ? cloudField + starVertex : `
      ${cloudField}
      attribute vec2 star;
      uniform vec3 moon;
      uniform float strength, scale;
      varying vec3 intensity;
      void main() {
        vec3 dir = mat3(modelMatrix) * position;
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix)*dir, 1.)).xyww;
        float fade = smoothstep(.015,.35,dir.y)*smoothstep(.0046,.03,length(dir-moon));
        fade *= 1.-cloudsAt(dir,vec3(0.)).r;
        float bright = exp2(-.85*star.x);
        vec3 tint = mix(vec3(.73,.85,1.),vec3(1.,.71,.47),smoothstep(-.3,1.6,star.y));
        intensity = tint * fade * strength * (.063 + 1.1 * bright);
        gl_PointSize = scale * (2.6 + 1.2 * sqrt(bright));
      }`,
    fragmentShader: fittedDaylight ? starFragment : `
      varying vec3 intensity;
      void main() {
        vec2 q = gl_PointCoord - .5;
        gl_FragColor = vec4(intensity * exp(-17. * dot(q,q)),1.);
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 1001;
  // Point size is in scene pixels. Keep the same size on screen when the
  // scene is drawn larger than the canvas and then averaged down.
  const scene = new THREE.Vector2();
  let base = 1;
  points.onBeforeRender = renderer => {
    const canvas = renderer.domElement.height;
    const drawn = renderer.getDrawingBufferSize(scene).y;
    material.uniforms.scale.value = drawn > canvas && canvas > 0 ? base * drawn / canvas : base;
  };
  return {
    points,
    update(height: number, moonlight: number) {
      points.visible = sky.sun.y < -.065;
      if (!points.visible) return;
      points.quaternion.setFromAxisAngle(pole, sky.minutes * siderealRate);
      material.uniforms.strength.value = THREE.MathUtils.smoothstep(-sky.sun.y, .065, .24)
        * (1 - .55 * moonlight);
      if (fittedDaylight) {
        // The brightest stars appear first in twilight.
        const dark = THREE.MathUtils.smoothstep(-sky.sun.y, .065, .27);
        material.uniforms.strength.value = THREE.MathUtils.smoothstep(-sky.sun.y, .065, .14) * (1 - .3 * moonlight);
        limit.value = 1 + 6.6 * dark - 3 * moonlight;
      }
      base = material.uniforms.scale.value = THREE.MathUtils.clamp(height / 840, .9, 2.4);
    },
  };
}
