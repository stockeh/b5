import * as THREE from "three";
import { chassis } from "./dynamics";
import type { Ground } from "./game";
import type { session } from "./session";
import type { World } from "./world";

// Replay of a recorded trajectory as a wireframe car. It is only
// drawn: it never enters the collision index or the physics.
// `?ghost=0` leaves it out and `?ghost=<url>` loads another file for both levels.
// `?ghost=live` drives it with the trained policy instead (live-ghost.ts).
// `?ghost=race` adds a rival that can be hit (race-ghost.ts).

export const ghostLevels = ["easy", "hard"] as const;
export type GhostLevel = typeof ghostLevels[number];
export type GhostChoice = GhostLevel | "off";

export type Pose = { t: number; x: number; y: number; z: number; yaw: number; pitch: number; roll: number };
export type Drive = Pick<ReturnType<typeof session>, "advance" | "place" | "state">;
export type RaceDrive = Drive & Pick<ReturnType<typeof session>, "contact" | "station" | "setRival" | "blend">;

const ahead = (1 - chassis.frontFraction) * chassis.wheelbase;
const behind = chassis.frontFraction * chassis.wheelbase;
export const reach = 25; // Metres within which a placed car joins the trajectory.

export function ghostURL(query: URLSearchParams, level: GhostLevel = "easy") {
  const value = query.get("ghost");
  if (value === "0") return null;
  return !value || value === "1" ? `/flagstaff/ghosts/${level}.json` : value;
}

// Format: { version: 1, fields: ["t", "x", "z", "yaw", ...], frames: [[...], ...] }
// in VehicleState units. Missing y, pitch and roll come from the ground.
export function parseTrajectory(data: unknown, ground: Ground): Pose[] {
  const { version, fields, frames } = (data ?? {}) as { version?: number; fields?: string[]; frames?: number[][] };
  if (version !== 1) throw new Error("Unsupported trajectory version");
  if (!Array.isArray(fields) || !Array.isArray(frames) || frames.length < 2)
    throw new Error("A trajectory needs fields and at least two frames");
  const column = (name: string) => fields.indexOf(name);
  const [t, x, y, z, yaw, pitch, roll] = ["t", "x", "y", "z", "yaw", "pitch", "roll"].map(column);
  if (Math.min(t, x, z, yaw) < 0) throw new Error("A trajectory needs t, x, z and yaw");
  const grounded = Math.min(y, pitch, roll) < 0;
  const poses: Pose[] = [];
  for (const [i, row] of frames.entries()) {
    if (!Array.isArray(row) || row.length !== fields.length || !row.every(Number.isFinite))
      throw new Error(`Frame ${i} needs one finite number per field`);
    if (i && row[t] <= poses[i - 1].t) throw new Error(`Frame ${i} is not later than the one before`);
    const pose = { t: row[t], x: row[x], y: row[y], z: row[z], yaw: row[yaw], pitch: row[pitch], roll: row[roll] };
    if (grounded) {
      const fx = Math.sin(pose.yaw), fz = -Math.cos(pose.yaw), side = chassis.trackFront / 2;
      const at = (f: number, r: number) => ground(pose.x + fx * f - fz * r, pose.z + fz * f + fx * r).height;
      const fl = at(ahead, -side), fr = at(ahead, side), rl = at(-behind, -side), rr = at(-behind, side);
      const front = (fl + fr) / 2, rear = (rl + rr) / 2;
      if (y < 0) pose.y = chassis.frontFraction * front + (1 - chassis.frontFraction) * rear;
      if (pitch < 0) pose.pitch = Math.atan((front - rear) / chassis.wheelbase);
      if (roll < 0) pose.roll = Math.atan((fl - fr + rl - rr) / (2 * chassis.trackFront));
    }
    poses.push(pose);
  }
  return poses;
}

export function poseAt(poses: Pose[], t: number, out: Pose = { ...poses[0] }) {
  if (poses.length === 1) return Object.assign(out, poses[0]);
  let lo = 0, hi = poses.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (poses[mid].t > t) hi = mid;
    else lo = mid;
  }
  const a = poses[lo], b = poses[hi];
  const k = THREE.MathUtils.clamp((t - a.t) / (b.t - a.t), 0, 1);
  for (const key of ["t", "x", "y", "z", "pitch", "roll"] as const) out[key] = a[key] + (b[key] - a[key]) * k;
  const turn = b.yaw - a.yaw;
  out.yaw = a.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * k;
  return out;
}

export function startTime(poses: Pose[], x: number, z: number) {
  const gap = (p: Pose) => Math.hypot(p.x - x, p.z - z);
  const first = poses[0];
  if (gap(first) <= reach) return first.t;
  let best = first;
  for (const p of poses) if (gap(p) < gap(best)) best = p;
  return gap(best) <= reach ? best.t : first.t;
}

type Point = [number, number, number]; // Forward, up and right of the CG.

// Feature lines traced from the B5 sedan's body, for its right half.
const tyre = .30; // Drawn radius.
const cabin: Point[] = [
  [.60, .89, .74], [.45, 1.00, .69], [.30, 1.105, .64], [.16, 1.19, .60], [.06, 1.24, .57], [-.10, 1.285, .565],
  [-.30, 1.31, .565], [-.65, 1.32, .565], [-1.00, 1.31, .565], [-1.20, 1.285, .56], [-1.32, 1.24, .555],
  [-1.45, 1.185, .57], [-1.62, 1.11, .595], [-1.78, 1.035, .635], [-1.92, .97, .68],
];
const belt: Point[] = [
  [1.86, .74, 0], [1.845, .74, .30], [1.79, .745, .52], [1.70, .76, .66], [1.58, .785, .73], [1.20, .835, .77], [.60, .89, .74],
  [-.30, .90, .78], [-1.20, .925, .77], [-1.92, .97, .68], [-2.20, .965, .66], [-2.34, .955, .60], [-2.41, .945, .48],
  [-2.44, .94, .28], [-2.445, .94, 0],
];
const nose: Point[] = [[1.88, .25, 0], [1.865, .25, .30], [1.81, .245, .52], [1.72, .24, .66], [1.60, .235, .75]];
const tail: Point[] = [[-2.54, .30, 0], [-2.53, .30, .30], [-2.49, .295, .52], [-2.40, .29, .67], [-2.25, .28, .75], [-2.10, .27, .79]];
// The two roof edges, from the centreline out to the right side.
const crossbars: Point[][] = [
  [[.12, 1.27, 0], [.10, 1.26, .35], [.06, 1.24, .57]],
  [[-1.37, 1.285, 0], [-1.36, 1.275, .35], [-1.32, 1.24, .555]],
];

// A smooth closed skin through the traced lines, facing outward.
// Each ring runs from the floor up through the lower outline and the
// belt, then over the hood, cabin or boot to the centreline.
function bodyShell() {
  const { lerp, smoothstep, clamp } = THREE.MathUtils;
  // Smooths points that run from nose to tail. `at` reads them by forward position.
  const trace = (points: Point[]) => {
    const curve = new THREE.CatmullRomCurve3(points.map(([f, h, r]) => new THREE.Vector3(f, h, r)), false, "centripetal");
    const list = curve.getSpacedPoints(800);
    const at = (f: number) => {
      let lo = 0, hi = list.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (list[mid].x > f) lo = mid; else hi = mid;
      }
      const a = list[lo], b = list[hi];
      return a.clone().lerp(b, clamp((a.x - f) / (a.x - b.x || 1), 0, 1));
    };
    return { curve, at };
  };
  // The bumpers pair up by distance along each outline, the flanks by position.
  const front = 1.5, rear = -2.05;
  const flankTop = trace(belt), roof = trace(cabin);
  const flankSill = trace([nose[nose.length - 1], [1.2, .235, .81], [.4, .235, .81], [-1.0, .24, .81], tail[tail.length - 1]]);
  const join = (p: THREE.Vector3): Point => [p.x, p.y, p.z];
  const topA = join(flankTop.at(front)), topB = join(flankTop.at(rear));
  const sillA = join(flankSill.at(front)), sillB = join(flankSill.at(rear));
  const stations: [THREE.Vector3, THREE.Vector3][] = [];
  const bumper = (top: Point[], sill: Point[]) => {
    const a = trace(top).curve, b = trace(sill).curve;
    for (let i = stations.length ? 1 : 0; i <= 24; i++) stations.push([a.getPointAt(i / 24), b.getPointAt(i / 24)]);
  };
  bumper([...belt.filter(p => p[0] > front), topA], [...nose, sillA]);
  for (let i = 1; i <= 80; i++) {
    const f = lerp(front, rear, i / 80);
    stations.push([flankTop.at(f), flankSill.at(f)]);
  }
  bumper([topB, ...belt.filter(p => p[0] < rear)], [sillB, ...[...tail].reverse()]);

  const position: number[] = [], index: number[] = [];
  stations.forEach(([top, sill], i) => {
    const f = top.x, depth = top.y - sill.y;
    // The flanks swell between the outlines and the bumpers bulge outward.
    const flank = (1 - smoothstep(f, 1.5, 1.84)) * smoothstep(f, -2.42, -2.0);
    const fore = smoothstep(f, 1.55, 1.85), aft = 1 - smoothstep(f, -2.44, -2.2);
    const half: THREE.Vector3[] = [];
    const add = (r: number, h: number, forward: number) => half.push(new THREE.Vector3(r, h, -forward));
    for (let j = 0; j < 4; j++) add(sill.z * j / 4, sill.y, sill.x);
    for (let j = 0; j < 14; j++) {
      const v = j / 14, swell = Math.sin(Math.PI * v ** .85) * .06 * flank;
      const push = fore * .07 * Math.sin(Math.PI * v ** .8) - aft * .05 * Math.sin(Math.PI * Math.min(1, v / .65));
      add(lerp(sill.z, top.z, v) + swell, sill.y + depth * v, lerp(sill.x, f, v) + push);
    }
    const edge = roof.at(f);
    const inside = f < cabin[0][0] && f > cabin[cabin.length - 1][0];
    const rise = inside ? Math.max(0, edge.y - top.y) : 0;
    const cab = smoothstep(rise, 0, .3), open = smoothstep(rise, 0, .1), wide = smoothstep(top.z, 0, .5);
    const glass = rise + .008 * (1 - open) * wide;
    const rail = lerp(top.z * .82, Math.min(edge.z, top.z), open);
    const crown = (.02 + .012 * cab) * wide;
    // The windscreen and rear glass bow outward in the middle.
    const bow = (.07 * smoothstep(f, -.3, .1) - .06 * (1 - smoothstep(f, -1.4, -1.0))) * open;
    for (let j = 0; j < 8; j++) {
      const v = j / 8;
      add(lerp(top.z, rail, v) + .012 * cab * Math.sin(Math.PI * v), top.y + glass * v, f);
    }
    for (let j = 0; j <= 8; j++) {
      const v = j / 8, arc = 1 - (1 - v) ** 2;
      add(rail * (1 - v), top.y + glass + crown * arc, f + bow * arc);
    }
    const ring = [...half, ...half.slice(1, -1).reverse().map(v => new THREE.Vector3(-v.x, v.y, v.z))];
    const around = ring.length;
    ring.forEach((p, j) => {
      position.push(p.x, p.y, p.z);
      if (!i) return;
      const a = (i - 1) * around + j, b = (i - 1) * around + (j + 1) % around;
      index.push(a, b, a + around, b, b + around, a + around);
    });
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

// Each line is a strip that turns to face the camera, so it stays thin
// up close and never drops below about a pixel far away.
function wireframe() {
  // The skin comes first so the lines draw over it in the same pass.
  // A zero weight marks its vertices.
  const shell = bodyShell(), count = shell.attributes.position.count;
  const position = Array.from(shell.attributes.position.array), normal = Array.from(shell.attributes.normal.array);
  const index = Array.from(shell.index!.array);
  const tangent: number[] = new Array(count * 3).fill(0), edge: number[] = new Array(count * 2).fill(0);
  const at = ([f, h, r]: Point, side = 1) => new THREE.Vector3(r * side, h, -f);
  const centre = new THREE.Vector3(0, .55, .3);
  const line = (points: THREE.Vector3[], weight = 1, closed = false, facing?: THREE.Vector3, taper = false) => {
    const n = points.length, first = position.length / 3;
    const get = (i: number) => points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
    for (let i = 0; i < n; i++) {
      const p = points[i], t = get(i + 1).clone().sub(get(i - 1)).normalize();
      const out = facing ?? p.clone().sub(centre).multiply(new THREE.Vector3(2.2, 1.2, .6)).normalize();
      const fade = taper ? .2 + .8 * Math.sin(Math.PI * i / (n - 1)) : 1;
      for (const e of [-1, 1]) {
        position.push(p.x, p.y, p.z);
        tangent.push(t.x, t.y, t.z);
        normal.push(out.x, out.y, out.z);
        edge.push(e, weight * fade);
      }
      if (i + 1 < n || closed) {
        const a = first + 2 * i, b = first + 2 * ((i + 1) % n);
        index.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  };
  const smooth = (points: THREE.Vector3[], closed = false) => {
    const curve = new THREE.CatmullRomCurve3(points, closed, "centripetal");
    const list = curve.getPoints(Math.max(points.length * 4, Math.ceil(curve.getLength() / .08)));
    return closed ? list.slice(0, -1) : list;
  };
  const across = (half: Point[]) => [...half.slice(1).reverse().map(p => at(p, -1)), ...half.map(p => at(p))];
  const ring = (half: Point[]) => [...half.map(p => at(p)), ...half.slice(1, -1).reverse().map(p => at(p, -1))];

  const arc = (f: number, radius: number, from: number, to: number, n: number, r: number): Point[] =>
    Array.from({ length: n + 1 }, (_, i) => {
      const angle = from + (to - from) * i / n;
      return [f + radius * Math.cos(angle), tyre + .01 + radius * Math.sin(angle), r];
    });
  const arch = (f: number) => arc(f, .36, -.2, Math.PI + .2, 20, .83);

  line(smooth(ring(belt), true), 1, true);
  for (const bar of crossbars) line(smooth(across(bar)), .6);
  // One unbroken lower outline around both bumpers and all four arches.
  const half = [...smooth(nose.map(p => at(p))), ...[...arch(ahead), ...arch(-behind)].map(p => at(p)),
    ...smooth(tail.map(p => at(p))).reverse()];
  line([...half, ...half.slice(1, -1).reverse().map(p => new THREE.Vector3(-p.x, p.y, p.z))], .75, true);
  for (const side of [-1, 1]) {
    const own = (list: Point[]) => list.map(p => at(p, side));
    const out = new THREE.Vector3(side, 0, 0);
    line(smooth(own(cabin)), 1, false, out);
    // Only the lower part of each tyre, fading out under its arch.
    for (const f of [ahead, -behind]) line(own(arc(f, tyre, Math.PI - .1, 2 * Math.PI + .1, 24, .83)), .8, false, out, true);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("tangent", new THREE.Float32BufferAttribute(tangent, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute("edge", new THREE.Float32BufferAttribute(edge, 2));
  geometry.setIndex(index);
  return geometry;
}

function lineMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color() }, daylight: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 tangent;
      attribute vec2 edge;
      varying float vAcross;
      varying float vAlpha;
      varying vec4 vBody; // Position on the car, and 1 on the skin.
      varying vec3 vSkin;
      varying vec3 vEye;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        vBody = vec4(position, 0.);
        vSkin = normal;
        vEye = (inverse(modelViewMatrix) * vec4(-p.xyz, 0.)).xyz;
        if (edge.y == 0.) {
          vBody.w = 1.;
          vAcross = 0.;
          vAlpha = 0.;
          gl_Position = projectionMatrix * p;
          return;
        }
        vec3 t = mat3(modelViewMatrix) * tangent;
        vec3 eye = normalize(-p.xyz);
        vec3 side = cross(t, eye);
        side = dot(side, side) > 1e-6 ? normalize(side) : vec3(1., 0., 0.);
        // Half width in metres, floored at a fraction of the view height.
        float view = max(-p.z, .1) / projectionMatrix[1][1];
        float core = .0075 * edge.y;
        float width = max(core, view * .0025 * (.6 + .4 * edge.y));
        p.xyz += side * edge.x * width * 2.4 + eye * .06;
        float facing = dot(normalize(mat3(modelViewMatrix) * normal), eye);
        // Dim the far side to keep the near outline readable.
        float far = mix(.05, .3, smoothstep(15., 60., -p.z));
        vAlpha = mix(far, 1., smoothstep(-.35, .05, facing)) * min(1., .35 + .65 * edge.y);
        vAlpha *= mix(.85, .92, clamp(core / width, 0., 1.));
        vAcross = edge.x;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 tint;
      uniform float daylight;
      varying float vAcross;
      varying float vAlpha;
      varying vec4 vBody; // Position on the car, and 1 on the skin.
      varying vec3 vSkin;
      varying vec3 vEye;
      void main() {
        if (vBody.w > .5) {
          if (!gl_FrontFacing) discard;
          vec3 n = normalize(vSkin);
          float grazing = 1. - abs(dot(n, normalize(vEye)));
          // Open the wheel arches and fade out toward the sill.
          float wheel = min(length(vBody.zy - vec2(${(-ahead).toFixed(3)}, .31)), length(vBody.zy - vec2(${behind.toFixed(3)}, .31)));
          float open = mix(1., smoothstep(.30, .37, wheel), smoothstep(.6, .75, abs(vBody.x)));
          float a = (.10 + .06 * (n.y * .5 + .5) + .05 * grazing) * mix(.35, 1., open) * smoothstep(.22, .32, vBody.y);
          // The skin dims after dusk to stay faint against the dark.
          gl_FragColor = vec4(tint * a * .8 * mix(.2, 1., daylight * daylight), a * mix(.6, 1., daylight));
          return;
        }
        float d = abs(vAcross);
        float a = (1. - smoothstep(.2, .8, d)) * vAlpha;
        // A faint dark rim keeps white lines readable on sunlit road.
        float rim = (1. - smoothstep(.4, 1., d)) * .16 * vAlpha * (1. - a);
        gl_FragColor = vec4(tint * a, a + rim);
      }`,
    // Premultiplied colour. Leave the target's alpha alone: it marks the player's car.
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
}

// Grows `poses` in place while the clock runs.
export type LiveSource = {
  extend(t: number): number; // Simulates up to t and returns the time reached.
  restart(): void; // Begins a new drive after the player is placed.
  // A rival stepped with the player's physics. It supplies its own pose
  // and stays drawn alongside, since it can touch the player's car.
  pose?(out: Pose): void;
};

export function ghostCar(world: Pick<World, "scene" | "renderer"> & Partial<Pick<World, "sky">>, drive: Drive, poses: Pose[], live?: LiveSource) {
  const tint = new THREE.Color(.82, 1.08, 1.45);
  const material = lineMaterial();
  const mesh = new THREE.Mesh(wireframe(), material);
  mesh.name = "Ghost car";
  mesh.visible = false;
  mesh.rotation.order = "YXZ";
  world.scene.add(mesh);
  let end = poses[poses.length - 1].t;
  const pose = { ...poses[0] };
  let time = startTime(poses, drive.state.x, drive.state.z);

  // Share the player's clock: it starts on the first input and stops
  // while paused. A crash reset keeps running.
  const { advance, place } = drive;
  drive.advance = (controls, dt, mode) => {
    const moving = advance(controls, dt, mode);
    if (moving) {
      if (live) end = live.extend(time + dt);
      time = Math.min(end, time + dt);
    }
    return moving;
  };
  drive.place = (meters, speed) => {
    place(meters, speed);
    if (live) {
      live.restart();
      end = time = 0;
      return;
    }
    time = startTime(poses, drive.state.x, drive.state.z);
  };

  return {
    mesh,
    get time() { return time; },
    // A different rival joins beside the player.
    race(next: Pose[]) {
      if (live) {
        live.restart();
        end = time = 0;
        return;
      }
      if (next === poses) return;
      poses = next;
      end = poses[poses.length - 1].t;
      time = startTime(poses, drive.state.x, drive.state.z);
    },
    // `mounted` is a camera on or in the player's car, where an
    // overlapping ghost would cut through the cabin and the bonnet.
    show(visible: boolean, mounted = false) {
      mesh.visible = visible;
      if (!visible) {
        delete world.renderer.domElement.dataset.ghostTime;
        return;
      }
      if (live?.pose) live.pose(pose);
      else poseAt(poses, time, pose);
      if (mounted && !live?.pose) {
        const { x, z, yaw } = drive.state, dx = pose.x - x, dz = pose.z - z;
        const along = dx * Math.sin(yaw) - dz * Math.cos(yaw), across = dx * Math.cos(yaw) + dz * Math.sin(yaw);
        mesh.visible = Math.abs(along) > 3 || Math.abs(across) > 1.8;
      }
      mesh.position.set(pose.x, pose.y, pose.z);
      mesh.rotation.set(pose.pitch, -pose.yaw, -pose.roll);
      material.uniforms.tint.value.copy(tint).multiplyScalar(1 / (world.renderer.toneMappingExposure || 1));
      if (world.sky) material.uniforms.daylight.value = THREE.MathUtils.smoothstep(world.sky.sun.y, -.14, .16);
      world.renderer.domElement.dataset.ghostTime = (time - poses[0].t).toFixed(2);
    },
  };
}

// Start the download early. loadGhost reports any failure.
export function fetchGhost(url: string, signal?: AbortSignal) {
  const response = fetch(url, { signal });
  response.catch(() => {});
  return response;
}

type GhostFiles = { level: GhostLevel; url: string; pending: Promise<Response> }[] & {
  live?: Promise<Awaited<ReturnType<typeof import("./live-ghost").fetchLive>> |
    Awaited<ReturnType<typeof import("./race-ghost").fetchRace>>>;
};

export function fetchGhosts(query: URLSearchParams, signal?: AbortSignal): GhostFiles {
  if (query.get("ghost") === "live") {
    // Only this flag downloads the live driver and its bundle.
    const live = import("./live-ghost").then(m => m.fetchLive(query, signal));
    live.catch(() => {});
    return Object.assign([], { live });
  }
  if (query.get("ghost") === "race") {
    const live = import("./race-ghost").then(m => m.fetchRace(query, signal));
    live.catch(() => {});
    return Object.assign([], { live });
  }
  const files = new Map<string, Promise<Response>>();
  return ghostLevels.flatMap(level => {
    const url = ghostURL(query, level);
    if (!url) return [];
    if (!files.has(url)) files.set(url, fetchGhost(url, signal));
    return [{ level, url, pending: files.get(url)! }];
  });
}

// One ghost car that can follow any of the levels that loaded.
export async function loadGhosts(files: GhostFiles, world: World, drive: RaceDrive) {
  if (files.live) {
    try {
      const mount = await files.live;
      world.signal?.throwIfAborted();
      return mount(world, drive);
    } catch (error) {
      if (!world.signal?.aborted) console.warn("Live ghost unavailable", error);
      return undefined;
    }
  }
  const loaded = new Map<Promise<Response>, ReturnType<typeof loadTrajectory>>();
  const runs = new Map<GhostLevel, Pose[]>();
  await Promise.all(files.map(async ({ level, url, pending }) => {
    if (!loaded.has(pending)) loaded.set(pending, loadTrajectory(url, world, drive, pending));
    const poses = await loaded.get(pending);
    if (poses) runs.set(level, poses);
  }));
  const levels = ghostLevels.filter(level => runs.has(level));
  if (!levels.length) return undefined;
  const car = ghostCar(world, drive, runs.get(levels[0])!);
  return {
    levels,
    get time() { return car.time; },
    position: car.mesh.position, // Updated by show().
    // A missing level falls back to the first one available.
    show(visible: boolean, mounted = false, choice?: GhostChoice) {
      if (choice && choice !== "off") car.race(runs.get(choice) ?? runs.get(levels[0])!);
      car.show(visible && choice !== "off", mounted);
    },
  };
}

export async function loadGhost(url: string, world: World, drive: Drive & { contact: Ground }) {
  const poses = await loadTrajectory(url, world, drive, fetchGhost(url, world.signal));
  return poses && ghostCar(world, drive, poses);
}

async function loadTrajectory(url: string, world: World, drive: { contact: Ground }, pending: Promise<Response>) {
  try {
    const response = await pending;
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    const poses = parseTrajectory(await response.json(), drive.contact);
    world.signal?.throwIfAborted();
    return poses;
  } catch (error) {
    if (!world.signal?.aborted) console.warn("Ghost car unavailable", error);
    return undefined;
  }
}
