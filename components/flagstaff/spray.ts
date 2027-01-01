import * as THREE from "three";
import { chassis } from "./dynamics";
import type { Ground, VehicleState } from "./game";
import type { World } from "./world";

// Soft, ragged edges for the suspended fines. Larger pieces use actual
// tumbling geometry and fall back onto the grade under gravity.
function dustMap() {
  const size = 32;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  for (let i = 0; i < size * size; i++) {
    const x = (i % size - 15.5) / 16, y = (Math.floor(i / size) - 15.5) / 16;
    const r = x * x + y * y;
    const noise = 0.76 + 0.14 * Math.cos(x * 17 + y * 6) + 0.1 * Math.sin(y * 24 - x * 12);
    pixels[4 * i + 3] = 255 * noise * Math.max(0, 1 - r) ** 2;
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function batch(world: World, capacity: number, fine: boolean) {
  const geometry = fine ? new THREE.PlaneGeometry() : new THREE.IcosahedronGeometry(0.5);
  const tint = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  geometry.setAttribute("color", tint.setUsage(THREE.DynamicDrawUsage));
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, transparent: true, depthWrite: false, map: fine ? dustMap() : null,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = fine ? "Tire spray" : "Ejected aggregate";
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.visible = false;
  world.scene.add(mesh);

  const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion();
  const size = new THREE.Vector3(), axis = new THREE.Vector3(0, 0, 1);
  const pool = Array.from({ length: capacity }, () => ({
    origin: new THREE.Vector3(), velocity: new THREE.Vector3(),
    age: 0, life: 0, color: new THREE.Color(), spin: 0, width: 0, opacity: 0,
  }));
  let cursor = 0, used = 0;
  const position = new THREE.Vector3();

  return {
    next() {
      const p = pool[cursor];
      cursor = (cursor + 1) % capacity;
      if (used < capacity) used++;
      return p;
    },
    update(dt: number) {
      if (!used) return;
      let count = 0;
      for (let i = 0; dt && i < used; i++) {
        const p = pool[i];
        const t = (p.age += dt);
        if (t >= p.life) continue;
        const fade = t / p.life;
        position.copy(p.origin).addScaledVector(p.velocity, t);
        if (fine) {
          rotation.setFromAxisAngle(axis, p.spin + t).premultiply(world.camera.quaternion);
          const d = p.width * (0.22 + 0.95 * fade);
          size.set(d * 1.3, d, 1);
        } else {
          position.y -= 4.905 * t * t;
          rotation.setFromAxisAngle(axis, p.spin + t * 16);
          size.set(p.width, p.width * 0.65, p.width * 0.83);
        }
        mesh.setMatrixAt(count, matrix.compose(position, rotation, size));
        tint.setXYZW(count++, p.color.r, p.color.g, p.color.b, p.opacity * (1 - fade * fade));
      }
      mesh.count = count;
      mesh.visible = count > 0;
      if (!count) {
        cursor = used = 0;
        return;
      }
      // Stream just the live prefix, even when a few wisps share the dust pool.
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, count * 16);
      tint.clearUpdateRanges();
      tint.addUpdateRange(0, count * 4);
      mesh.instanceMatrix.needsUpdate = tint.needsUpdate = true;
    },
    dispose() {
      mesh.removeFromParent();
      mesh.dispose();
      material.map?.dispose();
      material.dispose();
      geometry.dispose();
    },
  };
}

export function spray(world: World, contact: Ground) {
  const { wheelbase, frontFraction, trackFront, trackRear, radius } = chassis;
  const chips = batch(world, world.mobile ? 64 : 128, false);
  const mist = batch(world, world.mobile ? 32 : 64, true);
  const carry = [0, 0, 0, 0];
  const heat = [0, 0], wisps = [0, 0];
  const random = Math.random;
  const { smoothstep } = THREE.MathUtils;

  function smoke(state: VehicleState, rear: number, speed: number, sin: number, cos: number, dt: number) {
    const wheel = state.wheels[rear + 2];
    const angle = Math.abs(wheel.slipAngle);
    // Approximate sliding speed at the tread. A locked wheel at walking
    // pace, or a tap with no slide, cannot put much heat into the rubber.
    const slip = speed * Math.min(1, Math.sqrt(wheel.slipRatio ** 2 + angle ** 2));
    const scrub = smoothstep(slip, 3, 14) * Math.min(1, wheel.load / 3000);
    const target = state.handbrakePressure * scrub * (1 - smoothstep(world.wetness.value, 0, .6));
    heat[rear] += (target - heat[rear]) * dt / (dt + (target > heat[rear] ? .1 : .16));
    if (!target && heat[rear] < .02) heat[rear] = 0;
    const strength = heat[rear] * smoothstep(angle, .045, .18) * smoothstep(slip, 2, 6);
    if (strength < .05) {
      wisps[rear] = 0;
      return;
    }

    const rate = (world.mobile ? 20 : 34) * Math.sqrt(strength);
    wisps[rear] += rate * dt;
    if (wisps[rear] < 1) return;
    const side = rear ? 1 : -1;
    const forward = -wheelbase * frontFraction, right = side * trackRear / 2;
    // Use the rendered rear suspension instead of sampling the road again.
    const y = state.y + wheel.travel + forward * Math.sin(state.pitch) - right * Math.sin(state.roll);
    while (wisps[rear] >= 1) {
      const p = mist.next();
      wisps[rear]--;
      const lag = wisps[rear] / rate;
      p.age = lag - dt;
      const offset = right + side * .08;
      p.origin.set(state.x + sin * forward + cos * offset - state.vx * lag,
        y + .09 - state.vy * lag, state.z - cos * forward + sin * offset - state.vz * lag);
      // Briefly entrained in the wake, then disperse just above the road.
      const out = side * (.15 + .95 * random());
      const wake = .15 + .14 * random();
      p.velocity.set(wake * state.vx + cos * out, .68 + .82 * random() + wake * state.vy, wake * state.vz + sin * out);
      p.life = .28 + .095 * random() + .06 * strength;
      p.spin = random() * 6.28;
      p.width = 1.22 + .52 * random() + .2 * strength;
      p.color.setHex(0xcbd0d6);
      p.opacity = (.035 + .125 * strength) * (world.mobile ? 1.25 : 1);
    }
  }

  return {
    update(state: VehicleState, dt: number) {
      dt = Math.min(0.12, dt);
      if (!dt) {
        carry.fill(0);
        heat.fill(0);
        wisps.fill(0);
      }
      const sin = Math.sin(state.yaw), cos = Math.cos(state.yaw);
      const speed = Math.hypot(state.vx, state.vz);
      for (let i = 0; dt && i < 4; i++) {
        const wheel = state.wheels[i];
        if (i >= 2 && (state.handbrakePressure || heat[i - 2])) {
          if (wheel.surface === "asphalt" && wheel.load > 100 && state.damage?.wheels[i] !== 1)
            smoke(state, i - 2, speed, sin, cos, dt);
          else heat[i - 2] = wisps[i - 2] = 0;
        }
        if (wheel.surface === "asphalt") continue;
        const pace = Math.min(36, Math.max(speed, Math.abs(wheel.omega) * radius));
        if (pace < 1 || wheel.load < 100) continue;
        const snow = wheel.surface === "snow";
        const slip = Math.min(1, Math.abs(wheel.slipRatio) + 2 * Math.abs(wheel.slipAngle));
        const churn = (0.4 + slip) * Math.min(1, wheel.load / 3200);
        // Integrate particles per metre of tread, retaining fractional
        // emissions on quiet contacts and scattering births through a frame.
        carry[i] += Math.min(96, pace * churn * (snow ? 3 : 2)) * dt * (world.mobile ? 0.5 : 1);
        if (carry[i] < 1) continue;
        const front = i < 2, side = i % 2 ? 1 : -1;
        const forward = wheelbase * (Number(front) - frontFraction);
        const right = side * (front ? trackFront : trackRear) / 2;
        const x = state.x + sin * forward + cos * right;
        const z = state.z - cos * forward + sin * right;
        const { height, slopeX = 0, slopeZ = 0, wetness } = contact(x, z);
        const dx = Math.sin(state.yaw + wheel.steer), dz = -Math.cos(state.yaw + wheel.steer);
        for (; carry[i] >= 1; carry[i]--) {
          const fine = random() < (snow ? 0.45 : 0.3 * (1 - wetness));
          const p = fine ? mist.next() : chips.next();
          p.age = -dt * random();
          const lag = dt + p.age;
          const ox = -state.vx * lag + cos * side * 0.09;
          const oz = -state.vz * lag + sin * side * 0.09;
          p.origin.set(x + ox, height + 0.04 + slopeX * ox + slopeZ * oz, z + oz);
          const spread = side * (0.35 + random() * 2) * churn;
          const kick = wheel.omega * radius * (0.03 + random() * 0.13);
          const vx = 0.09 * state.vx - dx * kick - dz * spread;
          const vz = 0.09 * state.vz - dz * kick + dx * spread;
          const lift = Math.min(3.2, 0.45 + random() * Math.sqrt(pace) * (fine ? 0.2 : 0.61) * churn);
          p.velocity.set(vx, lift + slopeX * vx + slopeZ * vz, vz);
          p.life = fine ? 0.45 + random() * 0.23 : 2 * lift / 9.81;
          p.spin = random() * 6.28;
          p.width = fine ? 0.37 + random() * 0.55 : (snow ? 0.06 : 0.038) * (0.25 + random());
          p.color.setHex(snow ? 0xe1e5ec : fine ? 0xc1a37a : 0x816c59).multiplyScalar(0.65 + random() * 0.5);
          p.opacity = fine ? 0.23 : 0.87;
        }
      }
      chips.update(dt);
      mist.update(dt);
    },
    dispose() {
      chips.dispose();
      mist.dispose();
    },
  };
}
