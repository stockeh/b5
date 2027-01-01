import type { Hit } from "../damage";
import type { Pane, StrikeCause } from "./lead-types";

// Which panes a body impact loads, and how. Thresholds are permanent
// crush depths in metres, in the same range the earlier cracks used.

export interface Load {
  pane: number;
  slot: number;       // distinguishes several strikes from one hit
  x: number; y: number;
  severity: number;
  cause: StrikeCause;
  dirX: number; dirY: number;
  push: number;
}

const unit = (v: number) => Math.max(0, Math.min(1, v));
const ramp = (v: number, a: number, b: number) => { const t = unit((v - a) / (b - a)); return t * t * (3 - 2 * t); };

export function hash(a: number, b = 0) {
  let h = Math.imul(Math.round(a * 1000) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Car-space point projected into pane metres.
function project(pane: Pane, x: number, y: number, z: number): [number, number] {
  const o = pane.origin, ax = pane.axisX, ay = pane.axisY;
  const dx = x - o.x, dy = y - o.y, dz = z - o.z;
  return [dx * ax.x + dy * ax.y + dz * ax.z, dx * ay.x + dy * ay.y + dz * ay.z];
}

function load(out: Load[], pane: Pane, slot: number, x: number, y: number, inset: number,
  severity: number, cause: StrikeCause, dirX: number, dirY: number, push: number) {
  if (severity <= 0) return;
  const [px, py] = pane.inside(x, y, inset);
  const l = Math.hypot(dirX, dirY) || 1;
  out.push({ pane: pane.index, slot, x: px, y: py, severity: unit(severity), cause, dirX: dirX / l, dirY: dirY / l, push });
}

// `depth` is the crush the hit will reach, so a pane fails once, at the
// start of the pulse, with its final severity.
export function mapHit(hit: Hit, depth: number, panes: Pane[], out: Load[] = []) {
  out.length = 0;
  const [screen, back] = panes;
  const jitter = (s: number) => hash(hit.x * 3.1 + hit.z * 7.7, s) - .5;
  const narrow = 1 - ramp(hit.width, .3, 1.2);

  if (hit.side === "front") {
    const offset = Math.max(-1, Math.min(1, hit.z / .5));
    const across = (z: number) => project(screen, 0, 0, z)[0];
    // The cowl and A-pillar twist first. An offset blow loads its own
    // corner; a square one starts off-centre.
    const onset = .38 - .04 * Math.abs(offset) + .08 * narrow;
    const corner = Math.abs(offset) > .3 ? Math.sign(offset) : jitter(1) > 0 ? 1 : -1;
    const flexX = across(corner * (.5 + .08 * jitter(2)) * (narrow > .5 && Math.abs(offset) < .3 ? .35 : 1));
    load(out, screen, 0, flexX, 0, .03, depth > onset ? .12 + (depth - onset) / .55 : 0, "flex", -corner * .6, 1, .3);
    // Past half a metre the bonnet folds back into the lower glass.
    const fold = .52 + .08 * narrow;
    if (depth > fold) {
      const z = Math.max(-.4, Math.min(.4, hit.z * .7)) + .12 * jitter(3);
      load(out, screen, 1, across(z), .1 + .12 * unit((depth - fold) / .4), .1,
        .2 + (depth - fold) / .45, "object", -offset * .4, 1, .8);
    }
    // Severe stops throw the occupants forward. The driver's mark sits
    // high, above the sightline to the road.
    const hard = .76 + .1 * narrow;
    if (depth > hard) {
      load(out, screen, 2, across(.33 + .06 * jitter(4)), screen.height * .8, .13,
        .35 + (depth - hard) / .3, "occupant", .1 * jitter(5), 1, -1);
      if (depth > hard + .12) load(out, screen, 3, across(-.36 + .06 * jitter(6)), screen.height * .56, .14,
        .3 + (depth - hard - .12) / .2, "occupant", 0, 1, -1);
    }
    // A crushed front corner racks the door behind it.
    for (const k of [2, 3]) {
      const door = panes[k];
      const share = 1 - ramp(Math.abs(hit.z - door.side * .75) - hit.width / 2, .1, .7);
      const limit = .66 + .3 * (1 - share) + .1 * narrow;
      if (depth > limit) load(out, door, 0, .12, .05, .04, .3 + (depth - limit) / .3, "flex", 1, .5, -.4);
    }
  } else if (hit.side === "rear") {
    const across = project(back, 0, 0, Math.max(-.4, Math.min(.4, hit.z)) + .2 * jitter(1))[0];
    if (depth > .36) load(out, back, 0, across, .04, .04, .25 + (depth - .36) / .4,
      depth > .6 ? "object" : "flex", 0, 1, .5);
    for (const k of [6, 7]) {
      const q = panes[k];
      const share = 1 - ramp(Math.abs(hit.z - q.side * .7) - hit.width / 2, .1, .8);
      const limit = .7 + .2 * (1 - share);
      if (depth > limit) load(out, q, 0, q.width, 0, .03, .3 + (depth - limit) / .25, "flex", -1, .5, -.3);
    }
  } else {
    const struck = hit.z > 0 ? 1 : -1;
    for (let k = 2; k < 8; k++) {
      const pane = panes[k];
      const [cx] = project(pane, hit.x, 1, 0);
      const gap = Math.max(0, -cx, cx - pane.width) - hit.width / 2;
      const reach = 1 - ramp(gap, 0, .55);
      const stiff = pane.kind === "quarter" ? .05 : 0;
      if (pane.side === struck) {
        const limit = .12 + stiff + .3 * (1 - reach);
        if (depth > limit) {
          const direct = narrow > .5 && gap < 0;
          load(out, pane, 0, cx + .1 * jitter(k), direct ? pane.height * .35 : .03, .04,
            .3 + (depth - limit) / .25, direct ? "object" : "flex", (pane.width / 2 - cx) * .5, 1, 1);
        }
      } else if (depth > .4 + stiff && reach > .6 && pane.kind !== "quarter") {
        // A deep side impact racks the whole cabin.
        load(out, pane, 0, cx, .03, .04, .3 + (depth - .4) / .1, "flex", 0, 1, -.6);
      }
    }
    // The near A-pillar drags the windshield corner with it.
    const pillar = 1 - ramp(Math.abs(hit.x + .75) - hit.width / 2, .1, .8);
    const limit = .2 + .25 * (1 - pillar);
    if (depth > limit) load(out, screen, 0, struck > 0 ? screen.width : 0, .15, .03,
      .15 + (depth - limit) / .45, "flex", -struck, .4, .4);
    const rearPillar = 1 - ramp(Math.abs(hit.x - 1.3) - hit.width / 2, .1, .8);
    const rearLimit = .24 + .3 * (1 - rearPillar);
    if (depth > rearLimit) load(out, back, 0, struck > 0 ? back.width : 0, .1, .04,
      .3 + (depth - rearLimit) / .25, "flex", -struck, .3, .6);
  }
  return out;
}
