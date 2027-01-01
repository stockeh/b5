import type { World } from "./world";
import { roadBank } from "./road-bank";

// The asphalt crown and gravel taper are modelled separately. Regrade only
// the road bench, retaining both the drainage ditches and the surveyed cut.
export function gradeRoad(world: World) {
  const shoulder = 4.4, ditch = 1.6, bank = 5;
  return (x: number, z: number, road = world.nearest(x, z), step = 0.5) => {
    // Fine samples beyond the transition need no crossfall lookup.
    if (!road || road.distance >= (step <= .5 ? shoulder + bank : 14)) return world.height(x, z);
    const base = road.y - 0.18 + roadBank(world, road.s) * road.lateral;
    if (road.distance <= shoulder) return base;
    const y = world.height(x, z);
    // At distance a coarse triangle can span the entire shoulder. Widen
    // the uphill cut by the footprint of the sample to keep the stripe clear.
    const clear = y > base ? Math.max(shoulder, 3.4 + Math.min(step * 1.25, 9)) : shoulder;
    // The height gap grows uphill. Ease the blend as the gap widens so
    // the cut meets the surveyed slope without a steep lip. Keep the
    // short blend for drainage and the 8 m ring's limited clearance.
    const run = Math.max(0, road.distance - clear);
    const span = y > base && step <= 4 ? .5 * (bank + run) : ditch;
    const t = Math.min(1, run / span);
    return base + (y - base) * t * t * (3 - 2 * t);
  };
}

// Interpolate the *triangles* under a pebble or tuft. The near grid is
// locked to half-metre world coordinates with a NW/SE pair of triangles.
// Return both gradients in a caller-owned vector for ground-aligned objects.
export function triangulatedHeight(
  world: World,
  ground: (x: number, z: number) => number = gradeRoad(world),
) {
  return (x: number, z: number, slope?: { x: number, z: number }) => {
    const i = Math.floor(x * 2) / 2, j = Math.floor(z * 2) / 2;
    const u = (x - i) * 2, v = (z - j) * 2;
    const ne = ground(i + .5, j), sw = ground(i, j + .5);
    if (u + v < 1) {
      const nw = ground(i, j);
      if (slope) {
        slope.x = 2 * (ne - nw);
        slope.z = 2 * (sw - nw);
      }
      return (1 - u - v) * nw + u * ne + v * sw;
    }
    const se = ground(i + .5, j + .5);
    if (slope) {
      slope.x = 2 * (se - sw);
      slope.z = 2 * (se - ne);
    }
    return (u + v - 1) * se + (1 - v) * ne + (1 - u) * sw;
  };
}

// The narrow worn trace through the Walker Ranch entrance. The curve is
// estimated from frame 75, between the trailhead sign and the timber posts.
export function walkerTrailDistance(x: number, z: number) {
  if (z < 7327 || z > 7351 || x > -3831 || x < -3870) return Infinity;
  const u = -3832.13 - x, t = Math.max(0, Math.min(1, u/3));
  const trail = 7330 + .95 * t*t*(3 - 2*t) + .10*u;
  return Math.hypot(z-trail, Math.min(0,u));
}

// A March snowpack is strongly aspect-dependent. Use the broader hillslope,
// not the normal of a single roadside rock. +Z points to the south.
export function snowCover(world: World, x: number, y: number, z: number) {
  const rise = world.height(x, z + 5) - world.height(x, z - 5);
  const east = world.height(x - 5, z) - world.height(x + 5, z);
  const exposure = (rise - 0.33 * east) / Math.sqrt(100 + rise * rise + east * east);
  const altitude = Math.min(1, Math.max(0, (y - 1730) / 520));
  // The drive shows deeper cover in the upper drainage and on the crest
  // (11:37–15:27), then a rapid transition to frost on the Walker pasture.
  const crest = Math.min(1, Math.max(0, (z - 3260) / 360)) * altitude;
  const descent = Math.min(1, Math.max(0, (z - 5140) / 320));
  const pasture = Math.min(1, Math.max(0, (z - 6030) / 980));
  // Only thin ribbons survive on the lower banks of Gregory Canyon.
  const foothill = Math.max(0, 1 - altitude * 7);
  const lower = 0.095 + 0.47 * altitude + exposure * 1.34 - foothill * .14;
  const upper = lower + crest * (0.72 + 0.91 * exposure - lower);
  // The open pasture is frosted, with isolated snow on sheltered slopes.
  const walker = Math.min(1, Math.max(0, (z - 6980) / 245));
  let cover = upper + descent * (0.385 - 0.09 * pasture + exposure * 0.64 - upper);
  cover -= walker * (.16 + .38 * Math.max(0, exposure));
  // The approach to the pedestrian crossing looks onto patches in the
  // pasture. Centres estimated by back-projecting frame 73 onto the DEM.
  if (x < -3860 && x > -4108 && z > 7370 && z < 7535) {
    const pockets = Math.min(
      ((x+3919)/10)**2 + ((z-7426)/8)**2,
      ((x+3911)/9)**2 + ((z-7406)/6)**2,
      ((x+3883)/8)**2 + ((z-7393)/6)**2,
      ((x+4021)/7)**2 + ((z-7430)/17)**2,
      ((x+4086)/12)**2 + ((z-7501)/9)**2,
    );
    cover = Math.max(cover, .91 - .32*pockets);
  }
  // A thin, sheltered strip follows the ditch before the crossing.
  if (x < -3825 && x > -3857 && z > 7198 && z < 7255) {
    const bank = .862*(x+3842.3) + .507*(z-7225.1);
    cover = Math.max(cover, .91 - .53*bank*bank - .34*((z-7225)/20)**4);
  }
  // Two remnant snowbanks visible next to the pedestrian rail at 19:23.
  if (z > 7330 && z < 7353 && x > -3836 && x < -3819) {
    const lowerBank = ((x+3827.5)/4.15)**2 + ((z-7335.5)/2.35)**2;
    const bank = ((x+3828)/4)**2 + ((z-7344)/4.5)**2;
    cover = Math.max(cover, .9 - .39 * Math.min(bank, lowerBank));
  }
  // At 03:07 an eastward bend still has snow on both low banks. The
  // observed drift follows the road axis through the shaded hollow.
  if (z > 1735 && z < 1865 && x > -245 && x < -110) {
    const dx = x + 178, dz = z - 1800.5;
    const along = Math.abs(.906 * dx + .423 * dz);
    const side = Math.abs(.906 * dz - .423 * dx);
    const drift = Math.max(0, Math.min(1, (66-along)/30, (25-side)/14));
    cover = Math.max(cover, drift * (.84 + .14 * exposure));
  }
  return Math.min(0.93, Math.max(0, cover));
}
