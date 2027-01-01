import type { Pane, PaneKind, Strike } from "./lead-types";
import { hash, noise, tile } from "./tempered-pattern";

// Which diced glass stays in the frame and when the rest lets go.
// The GLSL below mirrors the TypeScript so that every hole in the sheet
// opens at the moment its debris leaves.

// Seconds after which every loose clump has fallen.
export const settled = 2.2;
// Deepest remnant any pane can keep, in metres from the frame.
export const maxHold = .13;

interface Hold { low: number; high: number; corner: number; linger: number }
// Door glass slides in rubber channels and mostly drops out. Bonded rear
// and quarter glass keep a fringe on the urethane bead.
const holds: Record<PaneKind, Hold> = {
  windshield: { low: 0, high: 0, corner: 0, linger: 0 },
  frontDoor: { low: .042, high: .005, corner: .06, linger: .06 },
  rearDoor: { low: .04, high: .006, corner: .05, linger: .07 },
  quarter: { low: .014, high: .007, corner: .006, linger: .09 },
  rear: { low: .05, high: .016, corner: .05, linger: .08 },
};

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Unsmoothed noise: straight runs and sharp corners.
function jag(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return u + v < 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

// Clumps sit at a fixed offset per pane so debris can list them at load.
export function tileOffset(pane: number, out: number[]) {
  out[0] = ((pane * .618) % 1) * tile;
  out[1] = ((pane * .382 + .21) % 1) * tile;
  return out;
}

// Depth of glass held by the frame at (x, y).
export function holdDepth(pane: Pane, s: Strike, x: number, y: number) {
  const h = holds[pane.kind];
  const sev = Math.min(1, Math.max(0, s.severity));
  const dist = Math.hypot(x - s.x, y - s.y);
  const u = Math.min(1, Math.max(0, x / pane.width)), v = Math.min(1, Math.max(0, y / pane.height));
  const o = s.seed * 97;
  const broad = jag(x * 6 + o, y * 6 + o * .7);
  const teeth = jag(x * 19 + y * 7 + o * 1.3, y * 17 - x * 5 + o);
  const side = Math.min(u, 1 - u) * pane.width;
  const corner = Math.max(0, 1 - (side + y * 1.2) / .24);
  let hold = h.low + (h.high - h.low) * smooth(.05, .55, v) + h.corner * corner;
  hold *= Math.max(0, 2.3 * broad - .4) * (.45 + 1.1 * teeth) + .15;
  hold *= .5 + .5 * smooth(0, .3, dist);
  hold *= 1.2 - .5 * sev;
  return Math.min(Math.min(maxHold, pane.height * .3), hold);
}

// Release time of a loose clump in seconds.
export function releaseTime(pane: Pane, s: Strike, x: number, y: number, edge: number, r1: number, r2: number) {
  const h = holds[pane.kind];
  const sev = Math.min(1, Math.max(0, s.severity));
  const dist = Math.hypot(x - s.x, y - s.y);
  const o = s.seed * 97;
  const n = noise(x * 9 + o * 1.3, y * 9 + o);
  const hard = s.cause === "object" ? 1 : 0;
  const wait = (h.linger + .14 * (1 - sev)) * (1 - .75 * hard);
  const front = dist / (3.5 + 6 * sev + 6 * hard);
  const grip = .12 * (1 - smooth(0, .1, edge));
  let t = wait + front + grip + .06 * r2 + .16 * n;
  // A few clumps next to the frame cling on and drop later.
  if (r1 > .9 && edge < .09) t += .35 + 1.2 * r2;
  return Math.min(settled - .05, t);
}

const f = (v: number) => v.toFixed(4);
const row = (k: PaneKind) => `vec4(${f(holds[k].low)},${f(holds[k].high)},${f(holds[k].corner)},${f(holds[k].linger)})`;

export const collapseGlsl = /* glsl */ `
#define TMP_SETTLED ${f(settled)}
#define TMP_MAX_HOLD ${f(maxHold)}
vec2 tmpOffset(int pane) { return fract(vec2(float(pane) * .618, float(pane) * .382 + .21)) * ${f(tile)}; }
vec4 tmpHold(int kind) {
  if (kind == GLASS_REAR) return ${row("rear")};
  if (kind == GLASS_FRONT_DOOR) return ${row("frontDoor")};
  if (kind == GLASS_REAR_DOOR) return ${row("rearDoor")};
  return ${row("quarter")};
}
float tmpJag(vec2 p) {
  vec2 i = floor(p), u = p - i;
  float b = glassHash(i + vec2(1, 0)), c = glassHash(i + vec2(0, 1));
  if (u.x + u.y < 1.) { float a = glassHash(i); return a + (b - a) * u.x + (c - a) * u.y; }
  float d = glassHash(i + 1.);
  return d + (c - d) * (1. - u.x) + (b - d) * (1. - u.y);
}
float tmpHoldDepth(GlassIn g, GlassStrike s, vec2 c) {
  vec4 h = tmpHold(g.kind);
  float sev = clamp(s.severity, 0., 1.);
  float dist = length(c - s.at);
  vec2 uv = clamp(c / g.size, 0., 1.);
  float o = s.seed * 97.;
  float broad = tmpJag(c * 6. + vec2(o, o * .7));
  float teeth = tmpJag(vec2(c.x * 19. + c.y * 7. + o * 1.3, c.y * 17. - c.x * 5. + o));
  float side = min(uv.x, 1. - uv.x) * g.size.x;
  float corner = max(0., 1. - (side + c.y * 1.2) / .24);
  float hold = mix(h.x, h.y, smoothstep(.05, .55, uv.y)) + h.z * corner;
  hold *= max(0., 2.3 * broad - .4) * (.45 + 1.1 * teeth) + .15;
  hold *= .5 + .5 * smoothstep(0., .3, dist);
  hold *= 1.2 - .5 * sev;
  return min(min(TMP_MAX_HOLD, g.size.y * .3), hold);
}
float tmpRelease(GlassIn g, GlassStrike s, vec2 c, float edge, vec2 r) {
  vec4 h = tmpHold(g.kind);
  float sev = clamp(s.severity, 0., 1.);
  float dist = length(c - s.at);
  float o = s.seed * 97.;
  float n = glassNoise(c * 9. + vec2(o * 1.3, o));
  float hard = s.cause == GLASS_OBJECT ? 1. : 0.;
  float wait = (h.w + .14 * (1. - sev)) * (1. - .75 * hard);
  float t = wait + dist / (3.5 + 6. * sev + 6. * hard) + .12 * (1. - smoothstep(0., .1, edge)) + .06 * r.y + .16 * n;
  if (r.x > .9 && edge < .09) t += .35 + 1.2 * r.y;
  return min(TMP_SETTLED - .05, t);
}
`;
