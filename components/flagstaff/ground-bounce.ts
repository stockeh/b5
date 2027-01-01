import * as THREE from "three";
import type { Ground } from "./game";
import type { World } from "./world";

const { smoothstep, lerp } = THREE.MathUtils;

// Approximate one diffuse bounce near the moving vehicle. Surface samples
// stay on a world grid. Only their weights and illumination change between
// grid crossings. The wet road returns less diffuse light than dry grit.
function albedo(hit: ReturnType<Ground>, rgb: THREE.Vector3) {
  const { snow = 0, gravel = 0, wetness, surface } = hit;
  const dry = 1 - .35 * wetness;
  const earth = surface === "dirt" ? 1 : gravel;
  return rgb.set(
    lerp(dry * (.12 + .18 * earth), .74, snow),
    lerp(dry * (.11 + .11 * earth), .79, snow),
    lerp(dry * (.10 + .05 * earth), .84, snow),
  );
}

export function groundBounce(world: World, ground: Ground, canopy: THREE.DataTexture) {
  const { x: west, y: north, z: width, w: height } = canopy.userData.bounds;
  const { data, width: cols, height: rows } = canopy.image;
  const sun = world.sky.sun;
  const step = 3, radius = 3;
  const side = 2 * radius + 1;
  const samples = Array.from({ length: side * side }, () => ({
    x: Infinity, y: 0, z: Infinity, normal: new THREE.Vector3(), color: new THREE.Vector3(),
  }));
  const bounce = new THREE.Vector3();
  const patches = [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()];
  const point = new THREE.Vector3(), rgb = new THREE.Vector3();
  const distances = [8, 24, 65, 150, 360, 820, 1800];

  function daylight(x: number, y: number, z: number) {
    bounce.setScalar(0);
    if (sun.y <= 0) return;
    // The terrain can screen the entire neighbourhood from low sun.
    // A broad penumbra accounts for the extent of the sampled ground.
    let visible = 1;
    for (const r of distances) {
      const gap = y + r * sun.y - world.height(x + sun.x * r, z + sun.z * r);
      const spread = 2 + .014 * r;
      visible = Math.min(visible, smoothstep(gap, -spread, spread));
    }
    if (!visible) return;
    const cx = Math.round(x / step), cz = Math.round(z / step);
    let weight = 0;
    for (let j = cz - radius; j <= cz + radius; j++) {
      for (let i = cx - radius; i <= cx + radius; i++) {
        const px = i * step, pz = j * step;
        const r2 = ((x - px) ** 2 + (z - pz) ** 2) / (step * radius) ** 2;
        if (r2 >= 1) continue;
        const patch = samples[((j % side + side) % side) * side + (i % side + side) % side];
        if (patch.x !== px || patch.z !== pz) {
          const hit = ground(px, pz);
          patch.x = px;
          patch.y = hit.height;
          patch.z = pz;
          patch.normal.set(-(hit.slopeX ?? 0), 1, -(hit.slopeZ ?? 0)).normalize();
          const u = Math.floor((px - west) * cols / width);
          const v = Math.floor((pz - north) * rows / height);
          const sky = data && u >= 0 && u < cols && v >= 0 && v < rows ? data[2 * (v * cols + u) + 1] / 255 : 1;
          albedo(hit, patch.color).multiplyScalar(sky * sky);
        }
        const w = (1 - r2) ** 2 / (1 + .14 * (y - patch.y) ** 2);
        weight += w;
        bounce.addScaledVector(patch.color, w * Math.max(0, patch.normal.dot(sun)));
      }
    }
    bounce.multiplyScalar(visible / Math.max(.001, weight));
  }

  return {
    uniforms: { groundReturn: { value: bounce }, beamPatches: { value: patches } },
    update(frame: THREE.Matrix4, lamp: THREE.SpotLight) {
      const m = frame.elements;
      daylight(m[12], m[13], m[14]);
      if (!lamp.intensity) return;
      // Three broad discs stand in for the lit road. A crest or uphill
      // bank intercepts the beam and screens patches further down the road.
      let through = 1;
      for (let i = 0; i < patches.length; i++) {
        const r = 7 * (1 << i);
        point.copy(lamp.position);
        point.x -= r;
        point.applyMatrix4(frame);
        const hit = ground(point.x, point.z);
        const drop = (point.y - hit.height) / r;
        const lit = smoothstep(drop, -.006, .022) * (1 - smoothstep(drop, .08, .23));
        albedo(hit, rgb);
        patches[i].set(point.x, hit.height, point.z, through * lit * rgb.y);
        through *= smoothstep(drop, -.01, .008);
      }
    },
  };
}

// Add incident energy before the receiver's BRDF, occlusion and tone map.
// No extra camera, depth buffer or sampler. Upward-facing pavement doesn't
// illuminate itself. Side panels and trunks see about half the ground.
export const indirectLight = /* glsl */ `
  uniform vec3 groundReturn;
  uniform vec4 beamPatches[3];
  vec3 groundIrradiance(vec3 p, vec3 n) {
    vec3 delta = p - lampFrame[3].xyz;
    float local = 1. - smoothstep(25.,529.,dot(delta,delta));
    vec3 light = directionalLights[0].color * groundReturn * (.5 - .5*n.y) * local;
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      if (spotLights[0].color.g > 0. && dot(delta,delta) < 3600.) {
        float spill = 0.;
        for (int i = 0; i < 3; ++i) {
          vec3 v = beamPatches[i].xyz - p;
          float radius = 3. + 2.5 * float(i);
          float inv = 1. / (dot(v,v) + radius*radius);
          float projected = max(0.,dot(n,v)) * max(0.,-v.y);
          spill += beamPatches[i].w * projected * inv * inv;
        }
        light += spotLights[0].color * (.028 * spill) * (1.-smoothstep(1600.,3600.,dot(delta,delta)));
      }
    #endif
    return light;
  }
`;
