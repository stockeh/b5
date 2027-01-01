import * as THREE from "three";
import { chassis } from "./dynamics";
import type { VehicleState } from "./game";
import type { World } from "./world";

type Contact = { s: number; x: number; strength: number };
const { smoothstep } = THREE.MathUtils;
const { wheelbase, frontFraction, trackFront, trackRear } = chassis;

// An 8 m strip in the road's own coordinates follows the last skid. No
// decals to sort, intersect with the car or float above a banked curve.
export function tireMarks(world: World) {
  const across = world.mobile ? 16 : 24, along = 16;
  const length = world.mobile ? 64 : 96;
  const width = 8 * across, height = length * along;
  const strip = new THREE.Vector4(0, 1, 0, 1 / length); // origin, active range, scale
  const ink = { value: null as THREE.DataTexture | null };
  const dirty = new THREE.Box2();
  const last = Array.from({ length: 4 }, () => ({ s: 0, x: 0, strength: 0 }));
  let pixels: Uint8Array, source: THREE.DataTexture;

  function cover(s: number) {
    if (ink.value && s >= strip.x + 5 && s <= strip.x + length - 5) return;
    const start = Math.floor(s) - length / 2;
    if (!ink.value) {
      pixels = new Uint8Array(width * height);
      // The source is just a CPU view for partial uploads. Only ink is bound.
      source = new THREE.DataTexture(pixels, width, height, THREE.RedFormat);
      ink.value = new THREE.DataTexture(pixels, width, height, THREE.RedFormat);
      ink.value.magFilter = ink.value.minFilter = THREE.LinearFilter;
      strip.y = strip.z = s;
    } else {
      // Shift by whole rows, keeping the overlap fixed to the same asphalt.
      const shift = (start - strip.x) * along * width;
      if (Math.abs(shift) >= pixels.length) pixels.fill(0);
      else if (shift > 0) pixels.copyWithin(0, shift).fill(0, pixels.length - shift);
      else pixels.copyWithin(-shift, 0).fill(0, 0, -shift);
      strip.y = Math.max(strip.y, start);
      strip.z = Math.min(strip.z, start + length);
    }
    strip.x = start;
    ink.value.needsUpdate = true;
    dirty.min.set(0, 0);
    dirty.max.set(width, height);
  }

  function trace(prev: Contact, x: number, s: number, strength: number, limit: number) {
    cover(s);
    const dx = x - prev.x, ds = s - prev.s;
    const distance2 = dx * dx + ds * ds;
    if (prev.strength && distance2 > 0 && distance2 < limit * limit) {
      const x0 = Math.floor((4 + Math.min(prev.x, x) - .14) * across);
      const x1 = Math.ceil((4 + Math.max(prev.x, x) + .14) * across);
      const y0 = Math.max(0, Math.floor((Math.min(prev.s, s) - strip.x - .14) * along));
      const y1 = Math.min(height, Math.ceil((Math.max(prev.s, s) - strip.x + .14) * along));
      for (let row = y0; row < y1; row++) {
        const b = (row + .5) / along + strip.x - prev.s;
        for (let col = x0; col < x1; col++) {
          const a = (col + .5) / across - 4 - prev.x;
          const t = THREE.MathUtils.clamp((a * dx + b * ds) / distance2, 0, 1);
          const r2 = (a - t * dx) ** 2 + (b - t * ds) ** 2;
          const deposit = (1 - smoothstep(r2, .065 ** 2, .132 ** 2)) * (prev.strength + t * (strength - prev.strength));
          // Adjacent footprints overlap. Don't darken a slide at higher FPS.
          const index = row * width + col;
          pixels[index] = Math.max(pixels[index], Math.round(255 * deposit));
        }
      }
      dirty.min.set(Math.min(dirty.min.x, x0), Math.min(dirty.min.y, y0));
      dirty.max.set(Math.max(dirty.max.x, x1), Math.max(dirty.max.y, y1));
      strip.y = Math.min(strip.y, s - .2, prev.s - .2);
      strip.z = Math.max(strip.z, s + .2, prev.s + .2);
    }
    prev.x = x;
    prev.s = s;
    prev.strength = strength;
  }

  function update(state: VehicleState, dt: number) {
    dirty.makeEmpty();
    const speed = Math.sqrt(state.vx ** 2 + state.vz ** 2);
    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];
      const slip = Math.max(Math.abs(w.slipRatio), 1.3 * Math.abs(w.slipAngle));
      if (dt > 0 && dt < .15 && speed > 2 && slip > .17 && speed * slip > 1 &&
          w.load > 100 && w.surface === "asphalt" && state.damage?.wheels[i] !== 1) {
        const front = i < 2;
        const right = (i % 2 ? .5 : -.5) * (front ? trackFront : trackRear);
        const forward = wheelbase * (Number(front) - frontFraction);
        const a = forward * Math.cos(state.pitch) + right * Math.sin(state.roll) * Math.sin(state.pitch);
        const b = right * Math.cos(state.roll);
        const sin = Math.sin(state.yaw), cos = Math.cos(state.yaw);
        const patch = world.nearest(state.x + sin * a + cos * b, state.z - cos * a + sin * b);
        if (patch && Math.abs(patch.lateral) < 3.6) {
          const strength = smoothstep(slip, .17, .52) * smoothstep(speed * slip, 1, 5) *
            Math.min(1, w.load / 3000) * (1 - .75 * world.wetness.value);
          trace(last[i], patch.lateral, patch.s, strength, .35 + 1.6 * speed * dt);
          continue;
        }
      }
      last[i].strength = 0;
    }
    if (ink.value && !dirty.isEmpty() && dirty.max.y - dirty.min.y < height) {
      world.renderer.copyTextureToTexture(source, ink.value, dirty, dirty.min);
    }
  }

  return {
    uniforms: { tireInk: ink, tireStrip: { value: strip } },
    update,
    dispose() { ink.value?.dispose(); },
  };
}
