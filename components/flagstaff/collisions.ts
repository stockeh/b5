import { chassis } from "./dynamics";
import { recordHit, type Sled } from "./damage";
import { hubLayout } from "./contact-light";
import { stepSeconds, type VehicleState } from "./game";

type Point = { x: number; y: number; z: number };
type Material = "stone" | "metal" | "wood" | "post";
export type Impact = {
  strength: number; // normal impulse / body mass, m/s
  material: Material;
  side?: number; // -1 left, +1 right
  slide: number; // speed along the contact, m/s
  slideMaterial?: Material;
  slideSide?: number;
  parts?: number;
};

// A vertical post or a segment between two posts. Elevation follows the
// segment so an uphill rail doesn't stop a car over or under the beam.
type Obstacle = Point & {
  dx: number;
  dy: number;
  dz: number;
  radius: number;
  crown: number;
  height: number;
  friction: number;
  material: Material;
  rail: boolean;
  stamp: number;
};

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const cell = (x: number) => Math.floor(x / 12);

// Bumper extents of the fitted shell in metres, relative to its forward CG.
// Round the profile at the corners so rotating past a post is continuous.
export const cg = hubLayout.front - (1 - chassis.frontFraction) * chassis.wheelbase;
const corner = 0.36;
const front = 2.24 - cg - corner;
const rear = -2.25 - cg + corner;
const half = 0.86 - corner;
const reach = Math.hypot(rear, half) + corner;

export type Collisions = ReturnType<typeof createCollisions>;

export function createCollisions(sled?: Sled) {
  // A crash-room cart carries a few segments together. Keep them outside
  // the static road index as they cross cell boundaries.
  const moving: { shape: Obstacle; offset: number }[] = [];
  // Static index built by the same placement code as the visible instances.
  const cells = new Map<number, Obstacle[]>();
  const nearby: Obstacle[] = [];
  let stamp = 0;
  let railImpact = 0;
  // The solver can run several times per picture. A hard stop and the
  // fastest scrape may be on different obstacles or different sides.
  let pending: Impact | undefined;

  function takeImpact() {
    const peak = pending;
    pending = undefined;
    return peak;
  }

  // Contact with another car is heard but leaves no damage.
  function bump(strength: number, side: number) {
    pending ??= { strength: 0, material: "metal", slide: 0 };
    if (strength > pending.strength) Object.assign(pending, { strength, side, material: "metal" });
  }

  function partReleased() {
    pending ??= { strength: 0, material: "metal", slide: 0 };
    pending.parts = (pending.parts ?? 0) + 1;
  }

  function wall(
    a: Point, b: Point, radius: number, height: number,
    friction = 0.46, material: Material = "stone", rail = false, crown = 0,
  ) {
    const { x, y, z } = a;
    const obstacle = {
      x, y, z, dx: b.x - x, dy: b.y - y, dz: b.z - z,
      radius, height, friction, material, rail, crown, stamp: 0,
    };
    if (sled) {
      moving.push({ shape: obstacle, offset: z - sled.z });
      return;
    }
    for (let i = cell(Math.min(x, b.x) - radius); i <= cell(Math.max(x, b.x) + radius); i++) {
      for (let j = cell(Math.min(z, b.z) - radius); j <= cell(Math.max(z, b.z) + radius); j++) {
        const id = i + j * 65536;
        const bucket = cells.get(id);
        if (bucket) bucket.push(obstacle);
        else cells.set(id, [obstacle]);
      }
    }
  }

  function post(x: number, y: number, z: number, radius: number, height: number, crown = 0,
                material: Material = "post") {
    const base = { x, y, z };
    wall(base, base, radius, height, undefined, material, false, crown);
  }

  function query(a: Point, b: Point, margin: number) {
    const loX = Math.min(a.x, b.x) - margin, hiX = Math.max(a.x, b.x) + margin;
    const loZ = Math.min(a.z, b.z) - margin, hiZ = Math.max(a.z, b.z) + margin;
    nearby.length = 0;
    if (sled) {
      for (const { shape, offset } of moving) {
        shape.z = sled.z + offset;
        nearby.push(shape);
      }
      return;
    }
    stamp++;
    for (let i = cell(loX); i <= cell(hiX); i++) {
      for (let j = cell(loZ); j <= cell(hiZ); j++) {
        const bucket = cells.get(i + j * 65536);
        if (!bucket) continue;
        for (const o of bucket) {
          if (o.stamp === stamp) continue;
          o.stamp = stamp;
          if (o.x + Math.max(0, o.dx) + o.radius < loX || o.x + Math.min(0, o.dx) - o.radius > hiX ||
              o.z + Math.max(0, o.dz) + o.radius < loZ || o.z + Math.min(0, o.dz) - o.radius > hiZ)
            continue;
          nearby.push(o);
        }
      }
    }
  }

  // Fraction of the camera boom that can extend before clipping scenery.
  function clearance(a: Point, b: Point, radius = 0.22) {
    query(a, b, radius);
    if (!nearby.length) return 1;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / Math.max(0.04, radius * 0.6)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + t * dx, y = a.y + t * dy, z = a.z + t * dz;
      for (const o of nearby) {
        const u = clamp(((x-o.x)*o.dx + (z-o.z)*o.dz) / (o.dx*o.dx + o.dz*o.dz || 1), 0, 1);
        const base = o.y + u * o.dy;
        if (y < base - radius || y > base + o.height + radius) continue;
        if ((x-o.x-u*o.dx)**2 + (z-o.z-u*o.dz)**2 < (o.radius + radius)**2)
          return Math.max(0, (i - 1) / steps);
      }
    }
    return 1;
  }

  // Detached parts share the car's obstacles, including elevated rails.
  function debris(p: Point, radius: number) {
    query(p, p, radius);
    let overlap;
    for (const o of nearby) {
      const u = clamp(((p.x-o.x)*o.dx + (p.z-o.z)*o.dz) / (o.dx*o.dx + o.dz*o.dz || 1), 0, 1);
      const base = o.y + u * o.dy;
      if (p.y + radius < base || p.y - radius > base + o.height) continue;
      const x = p.x - o.x - u*o.dx, z = p.z - o.z - u*o.dz;
      const d = Math.hypot(x, z);
      const depth = radius + o.radius - d;
      if (depth > (overlap?.depth ?? 0) && d > 1e-8) overlap = { x: x / d, z: z / d, depth, vz: sled?.vz ?? 0 };
    }
    return overlap;
  }

  function resolve(body: VehicleState) {
    railImpact = 0;
    query(body, body, reach);
    if (!nearby.length) return 0;
    let impact = 0;
    const s = Math.sin(body.yaw), c = Math.cos(body.yaw);
    const pitch = Math.sin(body.pitch), roll = Math.sin(body.roll);

    // Find the deepest overlap of the rounded body and the nearby capsules.
    // Work in car coordinates, forward and right. For a segment and a box
    // either an endpoint or a projected box corner realizes their distance.
    let depth = 0, nf = 0, nr = 0, f = 0, r = 0, h = 0, friction = 0;
    let low = 0, high = 0, diameter = 0;
    let rail = false;
    let material: Material = "stone";
    function contact(o: Obstacle, t: number, x: number, z: number) {
      // Inset only the collapsed section of each face. A pole in the
      // grille must leave the corners available for a subsequent hit.
      let nose = front, tail = rear, left = -half, rightEdge = half;
      if (body.damage) {
        for (const hit of body.damage.hits) {
          const gap = (hit.side === "front" || hit.side === "rear"
            ? Math.abs(z + hit.z) : Math.abs(x + cg + hit.x)) - hit.width / 2;
          const set = hit.depth * clamp(1 - gap / .45, 0, 1);
          if (hit.side === "front") nose = Math.min(nose, front - set);
          if (hit.side === "rear") tail = Math.max(tail, rear + set);
          if (hit.side === "left") left = Math.max(left, set - half);
          if (hit.side === "right") rightEdge = Math.min(rightEdge, half - set);
        }
      }
      let df = clamp(x, tail, nose) - x;
      let dr = clamp(z, left, rightEdge) - z;
      const sum = o.radius + corner;
      const d2 = df * df + dr * dr;
      if (d2 >= sum * sum) return;
      let d = Math.sqrt(d2);
      if (d > 1e-8) {
        df /= d;
        dr /= d;
      } else {
        // A deeply embedded endpoint. Recover toward the nearest body face.
        const gap = Math.min(nose - x, x - tail, rightEdge - z, z - left);
        d = -gap;
        if (gap === nose - x) df = -1;
        else if (gap === x - tail) df = 1;
        else dr = gap === z - left ? 1 : -1;
      }
      if (sum - d < depth - 0.003) return;
      const forward = x + df * (d - corner), right = z + dr * (d - corner);
      const ground = body.y + pitch * forward - roll * right;
      const bottom = o.y + t * o.dy, top = bottom + o.height;
      const roof = Math.abs(forward + cg) > 1.3 ? 0.75 : 1.38;
      if (top < ground + 0.14 || bottom > ground + roof) return;
      const lateral = Math.abs(df) >= Math.abs(dr) ? right : forward;
      // A flush impact spans a face. Place its normal impulse through the
      // CG where possible, otherwise at the nearest edge of the contact
      // patch. A rail's tessellation must not bias a straight hit sideways.
      if (depth && sum - d <= depth + 0.003 && nf*df + nr*dr > 0.9999) {
        low = Math.min(low, lateral);
        high = Math.max(high, lateral);
        const a = f*nr - r*nf, b = forward*nr - right*nf;
        const ratio = a === b ? 0 : clamp(a / (a-b), 0, 1);
        f += ratio * (forward - f);
        r += ratio * (right - r);
        depth = Math.max(depth, sum - d);
        return;
      }
      if (sum - d <= depth) return;
      depth = sum - d;
      low = high = lateral;
      diameter = 2 * o.radius;
      nf = df;
      nr = dr;
      f = forward;
      r = right;
      h = clamp(ground + 0.43, bottom, top) - ground - chassis.height;
      friction = o.friction;
      rail = o.rail;
      material = o.material;
    }

    // An impulse at the bumper changes translation, yaw and body attitude.
    // Include rotational velocity in the closing speed and the effective
    // mass. Limit tangential impulse by Coulomb friction during rail scrapes.
    function impulse(u: number, v: number, limit?: number) {
      const x = u*s + v*c, z = -u*c + v*s;
      const yaw = f*v - r*u, pitch = -u*h, roll = v*h;
      const speed = body.vx*x + (body.vz - (sled?.vz ?? 0))*z + yaw*body.yawRate +
        pitch*body.pitchRate + roll*body.rollRate;
      const inverseMass = 1/chassis.mass + (sled ? z*z/sled.mass : 0) + yaw*yaw/chassis.yawInertia +
        pitch*pitch/chassis.pitchInertia + roll*roll/chassis.rollInertia;
      const j = limit === undefined
        ? Math.max(0, -speed * (speed < -1.5 ? 1.09 : 1) / inverseMass)
        : clamp(-speed / inverseMass, -limit, limit);
      if (j && limit !== undefined) {
        // Only a loaded contact drives friction noise. Ignore a free
        // rebound and lips just touching during a positional correction.
        if (pending && Math.abs(speed) > pending.slide) {
          pending.slide = Math.abs(speed);
          pending.slideMaterial = material;
          pending.slideSide = clamp(r / .86, -1, 1);
        }
      }
      if (limit === undefined && speed < -1.2) {
        const end = Math.abs(u) >= Math.abs(v);
        const center = (low + high) / 2;
        body.damage ??= { clock: 0, revision: 0, wheels: [0, 0, 0, 0], hits: [] };
        recordHit(body.damage, {
          side: end ? (u < 0 ? "front" : "rear") : (v < 0 ? "right" : "left"),
          x: -(end ? f : center) - cg, y: h + chassis.height, z: -(end ? center : r),
          nx: -u, nz: -v, width: high - low > .01 ? high - low : clamp(diameter, .1, .65),
          // Loss of normal kinetic energy, including rotational inertia
          // and excluding both restitution and tangential sliding work.
          energy: j * (-speed - .5 * j * inverseMass),
          speed: -speed, vx: body.vx, vy: body.vy, vz: body.vz,
        }, sled);
      }
      if (sled) sled.vz -= z * j / sled.mass;
      body.vx += x * j / chassis.mass;
      body.vz += z * j / chassis.mass;
      body.yawRate += yaw * j / chassis.yawInertia;
      body.pitchRate += pitch * j / chassis.pitchInertia;
      body.rollRate += roll * j / chassis.rollInertia;
      return j;
    }

    // Correct geometry separately from velocity. At a steep ledge the
    // vertical overlap can begin over an entire boulder. Don't teleport
    // sideways through other obstacles to erase more than one step of
    // penetration. A standing car can still settle out of a small overlap.
    let budget = stepSeconds * (Math.hypot(body.vx, body.vz - (sled?.vz ?? 0)) + reach * Math.abs(body.yawRate) + 0.5);
    for (let pass = 0; pass < 4; pass++) {
      depth = 0;
      for (const o of nearby) {
        const x = o.x - body.x, z = o.z - body.z;
        const a = x*s - z*c, b = x*c + z*s;
        contact(o, 0, a, b);
        if (!o.dx && !o.dz) continue;
        const u = o.dx*s - o.dz*c, v = o.dx*c + o.dz*s;
        contact(o, 1, a+u, b+v);
        const length2 = u*u + v*v;
        for (let i = 0; i < 4; i++) {
          const t = (((i & 1 ? front : rear)-a)*u + ((i & 2 ? half : -half)-b)*v) / length2;
          if (t > 0 && t < 1) contact(o, t, a+t*u, b+t*v);
        }
      }
      if (depth < 1e-7) break;
      depth = Math.min(depth, budget);
      budget -= depth;
      body.x += (nf*s + nr*c) * depth;
      const dz = (-nf*c + nr*s) * depth;
      body.z += dz;
      if (sled) {
        const cart = dz * chassis.mass / (chassis.mass + sled.mass);
        body.z -= cart;
        sled.z -= cart;
      }
      if (high - low > .01) {
        // Extend the patch to the shoulders of the bumper or the rounded
        // end of the obstacle. A partial overlap loads the engaged beam
        // near its centre, a continuous wall still acts through the CG.
        const end = Math.abs(nf) >= Math.abs(nr);
        low -= low <= (end ? -half : rear) + .001 ? corner : diameter / 2;
        high += high >= (end ? half : front) - .001 ? corner : diameter / 2;
        if (low * high > 0 && Math.abs(nf) > .99) r = (low + high) / 2;
      }
      const normal = impulse(nf, nr);
      impact = Math.max(impact, normal / chassis.mass);
      if (rail) railImpact = Math.max(railImpact, normal / chassis.mass);
      if (normal > 0) {
        pending ??= { strength: 0, material, slide: 0 };
        if (normal / chassis.mass > pending.strength) {
          pending.strength = normal / chassis.mass;
          pending.side = clamp(r / .86, -1, 1);
          pending.material = material;
        }
        impulse(-nr, nf, normal * friction);
      }
      if (budget <= 0) break;
    }
    return impact;
  }

  // Reuse the indexed stems for the car's reflection probe. The visible
  // crowns are wider than the collision cylinders and never stop the car.
  function crowns(eye: Point, range: number, visit: (x: number, y: number, z: number, r: number) => void) {
    query(eye, eye, range);
    for (const o of nearby) {
      if (o.crown) visit(o.x - eye.x, o.y + o.height - eye.y, o.z - eye.z, o.crown);
    }
  }

  return {
    post, wall, resolve, clearance, debris, crowns, takeImpact, bump, partReleased,
    get railImpact() { return railImpact; },
    get sledSpeed() { return sled?.vz ?? 0; },
  };
}
