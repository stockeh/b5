// Impact coordinates are in the undeformed model (-X forward, +Z left).
// Depth is the permanent set of the contact patch in metres. Velocities
// are world-space just before the impulse, for parts released by the hit.
export interface Hit {
  side: "front" | "rear" | "left" | "right";
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  width: number;
  speed: number;
  energy: number;
  depth: number;
  time: number;
  vx: number;
  vy: number;
  vz: number;
}

interface Crush extends Hit {
  start: number;
  target: number;
  duration: number;
  sled?: Sled;
}

// A guided impact cart translates only along world Z.
export interface Sled {
  z: number;
  vz: number;
  mass: number;
}

export interface Damage {
  clock: number;
  revision: number;
  hits: Crush[];
  wheels: number[]; // FL, FR, RL, RR. 0 = straight, 1 = separated.
}

const unit = (v: number) => Math.max(0, Math.min(1, v));

// Estimated force ramps [stroke (m), initial kN, final kN]. End-on:
// absorber, folding rails, then the much stiffer bulkhead. The shorter
// side stroke represents doors, sill and pillar. These are game tuning
// values, not measured force curves or injury thresholds.
const front = [[.10, 55, 205], [.43, 255, 485], [.42, 530, 1500]];
const rear = [[.09, 48, 180], [.38, 220, 440], [.38, 485, 1400]];
const doors = [[.08, 50, 170], [.20, 260, 650], [.20, 720, 1900]];

function crushDepth(hit: Omit<Hit, "time" | "depth">) {
  const end = hit.side === "front" || hit.side === "rear";
  const curve = end ? (hit.side === "front" ? front : rear) : doors;
  // A bumper beam can transfer load beyond the patch. A pole between
  // the two mounts still engages them as the beam bends around it.
  const rail = (z: number) => unit(1 - (Math.abs(hit.z - z) - hit.width / 2) / .54);
  const mounts = rail(-.49) + rail(.49);
  const aligned = unit(1 - Math.abs(hit.y - .43) / .32);
  const resistance = end
    ? (.48 + .26 * mounts) * (.78 + .22 * aligned)
    : .68 + .32 * unit(hit.width / 1.5);
  // Consume recoverable energy before onset of plastic deformation.
  let work = hit.energy / 1000 / resistance - (end ? 1.1 : .65);
  let depth = 0;
  for (const [stroke, initial, final] of curve) {
    if (work <= 0) break;
    const area = stroke * (initial + final) / 2;
    if (work < area) {
      // Invert W = F0*x + k*x²/2 within this stage.
      const k = (final - initial) / stroke;
      return depth + 2 * work / (initial + Math.sqrt(initial ** 2 + 2 * k * work));
    }
    depth += stroke;
    work -= area;
  }
  return depth;
}

function uprights(damage: Damage, hit: Hit) {
  const end = hit.side === "front" || hit.side === "rear";
  for (let i = 0; i < 4; i++) {
    const x = i < 2 ? -1.35 : 1.26;
    const z = i % 2 ? -.735 : .735;
    if (end ? hit.x * x <= 0 : hit.z * z <= 0) continue;
    const gap = (end ? Math.abs(hit.z - z) : Math.abs(hit.x - x)) - hit.width / 2;
    // The upright first bends as the wheelhouse closes. A narrow strike
    // on the tire can shear the links earlier than a flush wall impact.
    const reach = unit(1 - gap / (end ? .48 : .54));
    const shear = unit(1 - hit.width / 1.65);
    const onset = end ? (i < 2 ? .34 : .43) - .12 * shear : .055;
    const failure = end ? (i < 2 ? .94 : .84) - .33 * shear : .36 - .13 * shear;
    const severity = unit((hit.depth * reach - onset) / (failure - onset));
    damage.wheels[i] = Math.max(damage.wheels[i], severity);
  }
}

export function recordHit(damage: Damage, contact: Omit<Hit, "time" | "depth">, sled?: Sled) {
  // Coalesce impulses on the same patch. Solver iterations and a rail
  // made of many short segments must not each create a new dent.
  const end = contact.side === "front" || contact.side === "rear";
  const hit = damage.hits.find(h => h.side === contact.side &&
    Math.abs(end ? h.z - contact.z : h.x - contact.x) < .22 &&
    Math.abs(h.width - contact.width) < .5);
  const energy = (hit?.energy ?? 0) + contact.energy;
  const start = hit?.depth ?? 0;
  const target = crushDepth({ ...contact, energy });
  if (target <= start + .001 && (hit || !sled)) return;
  if (!hit && damage.hits.length >= 10) {
    // Bound the cost of a long drive without making a car covered in
    // parking dings immune to a subsequent major impact.
    const minor = damage.hits.reduce((a, b) => a.target < b.target ? a : b);
    if (minor.target >= target) return;
    damage.hits.splice(damage.hits.indexOf(minor), 1);
  }
  const crush = {
    ...contact, time: damage.clock, energy, depth: start, start, target, sled,
    // On a second impact keep the patch anchored in the original skin.
    x: hit?.x ?? contact.x, z: hit?.z ?? contact.z,
    duration: Math.max(.025, Math.min(.115, 2 * (target - start) / contact.speed)),
  };
  if (hit) Object.assign(hit, crush);
  else damage.hits.push(crush);
  if (!target) damage.revision++;
}

// The rigid-body solver supplies the post-impact velocity immediately.
// Advance the contact plane through the lost stroke over a short pulse.
// Only the final, recoverable rebound velocity remains after compression.
export function advanceCrush(damage: Damage, dt: number, mass: number, body: { x: number; z: number; yaw: number }) {
  damage.clock += dt;
  for (const hit of damage.hits) {
    if (hit.depth >= hit.target) continue;
    const t = unit((damage.clock - hit.time) / hit.duration);
    const stroke = hit.target - hit.start;
    const depth = t === 1 ? hit.target : hit.start + stroke * t * (2 - t);
    const delta = depth - hit.depth;
    const s = Math.sin(body.yaw), c = Math.cos(body.yaw);
    const dz = delta * (-hit.nx * c + hit.nz * s);
    body.x += delta * (hit.nx * s + hit.nz * c);
    body.z += dz;
    // Share closing travel in inverse proportion to the two masses.
    // This preserves the common centre of mass of car and moving cart.
    if (hit.sled) {
      const cart = dz * mass / (mass + hit.sled.mass);
      body.z -= cart;
      hit.sled.z -= cart;
    }
    hit.depth = depth;
    uprights(damage, hit);
    damage.revision++;
  }
}
