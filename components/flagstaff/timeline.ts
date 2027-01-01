import originals from "../../public/flagstaff/stations.json";
import additions from "../../scripts/flagstaff/observations-2.json";

// Keep the two surveys independently addressable in the comparison tools.
export const stations = [...originals, ...additions].sort((a, b) => a.seconds - b.seconds);

export function nearestStation(s: number) {
  return stations.reduce(
    (best, r, i) => (Math.abs(r.s - s) < Math.abs(stations[best].s - s) ? i : best),
    0,
  );
}

// Shape-preserving cubic Hermite interpolation. Weighted harmonic means
// keep each interval monotone and give the camera one velocity at a match.
// Come to rest on gravel instead of hitting a hard stop.
const last = stations.length - 1;
const interval = stations.slice(1).map((p, i) => p.seconds - stations[i].seconds);
const speeds = interval.map((dt, i) => (stations[i + 1].s - stations[i].s) / dt);
const tangents = stations.map((_, i) => {
  if (!i) return speeds[0];
  if (i === last) return 0;
  const w = 2 * interval[i] + interval[i - 1];
  const v = interval[i] + 2 * interval[i - 1];
  return (w + v) / (w / speeds[i - 1] + v / speeds[i]);
});

function segment(value: number, axis: "s" | "seconds") {
  let a = 0,
    b = last;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (stations[m][axis] > value) b = m;
    else a = m;
  }
  return a;
}
function distance(i: number, t: number) {
  const d = stations[i + 1].s - stations[i].s;
  return (
    stations[i].s +
    d * t * t * (3 - 2 * t) +
    interval[i] * t * (1 - t) * ((1 - t) * tangents[i] - t * tangents[i + 1])
  );
}

export function atTime(seconds: number) {
  if (seconds <= stations[0].seconds) return stations[0].s;
  if (seconds >= stations[last].seconds) return stations[last].s;
  const i = segment(seconds, "seconds");
  return distance(i, (seconds - stations[i].seconds) / interval[i]);
}

// Invert the same curve on seek. A second cubic in the other direction
// would accumulate timing errors when resuming at fractional positions.
export function timeAt(s: number) {
  if (s <= stations[0].s) return stations[0].seconds;
  if (s >= stations[last].s) return stations[last].seconds;
  const i = segment(s, "s");
  let a = 0,
    b = 1;
  for (let j = 0; j < 36; j++) {
    const t = (a + b) / 2;
    if (distance(i, t) > s) b = t;
    else a = t;
  }
  return stations[i].seconds + interval[i] * a;
}
