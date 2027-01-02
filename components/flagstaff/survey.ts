import type { AssetFetch } from "./loading";
import { readElevation } from "./height-codec";
import type { Grid, Station } from "./world";

type Point = [number, number, number, number, number];

export function alignment(points: Point[]) {
  let length = 0;
  const route: Station[] = points.map(([x, y, z, lat, lon], i) => {
    const a = points[Math.max(i - 1, 0)];
    const b = points[Math.min(i + 1, points.length - 1)];
    length += Math.hypot(x - a[0], y - a[1], z - a[2]);
    const run = Math.hypot(b[0] - a[0], b[2] - a[2]);
    return {
      x,
      y,
      z,
      lat,
      lon,
      s: length,
      dx: (b[0] - a[0]) / run,
      dz: (b[2] - a[2]) / run,
      grade: (b[1] - a[1]) / run,
    };
  });

  function sample(s: number): Station {
    if (s <= 0) return route[0];
    if (s >= length) return route[route.length - 1];
    let lo = 0;
    let hi = route.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (route[mid].s > s) hi = mid;
      else lo = mid;
    }
    const a = route[lo],
      b = route[hi];
    const t = (s - a.s) / (b.s - a.s);
    const dx = a.dx + (b.dx - a.dx) * t;
    const dz = a.dz + (b.dz - a.dz) * t;
    const n = Math.hypot(dx, dz);
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      dx: dx / n,
      dz: dz / n,
      lat: a.lat + (b.lat - a.lat) * t,
      lon: a.lon + (b.lon - a.lon) * t,
      grade: a.grade + (b.grade - a.grade) * t,
      s,
    };
  }

  // Pre-bin segments, including both sides of hairpins. A single closest
  // vertex can't resolve which side of the switchback owns a road cut.
  const bins = new Map<number, number[]>();
  const cell = 8;
  const radius = 25;
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i],
      b = route[i + 1];
    const min = Math.floor((Math.min(a.x, b.x) - radius) / cell);
    const max = Math.floor((Math.max(a.x, b.x) + radius) / cell);
    const top = Math.floor((Math.min(a.z, b.z) - radius) / cell);
    const bottom = Math.floor((Math.max(a.z, b.z) + radius) / cell);
    for (let u = min; u <= max; u++) {
      for (let v = top; v <= bottom; v++) {
        const id = u + v * 65536;
        const bucket = bins.get(id);
        if (bucket) bucket.push(i);
        else bins.set(id, [i]);
      }
    }
  }

  // Moving from the cell centre to a corner can shorten one distance and
  // lengthen another by at most half a diagonal each. A segment farther
  // behind than the whole diagonal can never win inside this cell. Keep
  // the original order for ties at vertices and the two sides of hairpins.
  const distances = new Float64Array(route.length);
  const diagonal = Math.SQRT2 * cell;
  for (const [id, indices] of bins) {
    const row = Math.round(id / 65536);
    const x = (id - row * 65536 + 0.5) * cell,
      z = (row + 0.5) * cell;
    let best = Infinity,
      qx = x,
      qz = z;
    for (const i of indices) {
      const a = route[i],
        b = route[i + 1];
      const dx = b.x - a.x,
        dz = b.z - a.z,
        px = x - a.x,
        pz = z - a.z;
      const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / (dx * dx + dz * dz)));
      distances[i] = (px - t * dx) ** 2 + (pz - t * dz) ** 2;
      if (distances[i] < best) {
        best = distances[i];
        qx = a.x + t * dx;
        qz = a.z + t * dz;
      }
    }
    const limit = Math.min(Math.sqrt(best) + diagonal, radius + diagonal / 2) ** 2 + 1e-8;
    let count = 0;
    for (const i of indices) {
      if (distances[i] > limit) continue;
      // Tighten the bound for segments running alongside the road. For
      // any fixed p on this segment and q nearest the centre, moving the
      // query by d changes their squared-distance gap by 2 d·(q−p).
      // Each component of d is at most cell/2. The largest L1 separation
      // occurs at one of the endpoints, including on the outside of bends.
      const a = route[i],
        b = route[i + 1];
      const reach = Math.max(
        Math.abs(a.x - qx) + Math.abs(a.z - qz),
        Math.abs(b.x - qx) + Math.abs(b.z - qz),
      );
      if (distances[i] <= best + cell * reach + 1e-8) indices[count++] = i;
    }
    indices.length = count;
  }

  function nearest(x: number, z: number) {
    const indices = bins.get(Math.floor(x / cell) + Math.floor(z / cell) * 65536);
    if (!indices) return null;
    let min = radius * radius,
      winner = -1,
      ratio = 0;
    for (const i of indices) {
      const a = route[i],
        b = route[i + 1];
      const dx = b.x - a.x,
        dz = b.z - a.z;
      const px = x - a.x,
        pz = z - a.z;
      const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / (dx * dx + dz * dz)));
      const d2 = (px - dx * t) ** 2 + (pz - dz * t) ** 2;
      if (d2 < min) {
        min = d2;
        winner = i;
        ratio = t;
      }
    }
    if (winner === -1) return null;
    const a = route[winner],
      b = route[winner + 1];
    const distance = Math.sqrt(min);
    const side = (z - a.z) * (b.x - a.x) - (x - a.x) * (b.z - a.z);
    return {
      s: a.s + ratio * (b.s - a.s),
      y: a.y + ratio * (b.y - a.y),
      distance,
      lateral: side < 0 ? -distance : distance,
    };
  }

  return { sample, route, length, nearest };
}

export async function fetchData(file: string, signal?: AbortSignal, request: AssetFetch = fetch) {
  const res = await request("/flagstaff/" + file, { signal });
  if (!res.ok) throw new Error(`Could not load ${file} (${res.status})`);
  return res;
}

async function elevation(signal: AbortSignal, request: AssetFetch = fetch) {
  const meta: { grids: (Omit<Grid, "data"> & { packed: string })[] } = await (
    await fetchData("elevation.json", signal, request)
  ).json();
  const grids = await Promise.all(
    meta.grids.map(async ({ packed, ...grid }) => {
      const data = await readElevation("/flagstaff/" + packed, grid.width, grid.height, signal, request);
      if (data.length !== grid.width * grid.height) throw new Error("Invalid terrain grid");
      return { ...grid, data };
    }),
  );
  return heightField(grids);
}

export function heightField(grids: Grid[]) {
  function height(x: number, z: number) {
    for (const grid of grids) {
      const fx = (x - grid.x) / grid.step,
        fz = (z - grid.z) / grid.step;
      const { width, height, data } = grid;
      if (fx < 0 || fz < 0 || fx > width - 1 || fz > height - 1) continue;
      const i = Math.min(Math.floor(fx), width - 2),
        j = Math.min(Math.floor(fz), height - 2);
      const k = i + width * j;
      const north = data[k] + (data[k + 1] - data[k]) * (fx - i);
      const south = data[k + width] + (data[k + width + 1] - data[k + width]) * (fx - i);
      return grid.offset + grid.scale * (north + (south - north) * (fz - j));
    }
    return 0;
  }
  return { grids, height };
}

export async function survey(signal: AbortSignal, request: AssetFetch = fetch) {
  // Index the route as soon as it arrives, while the larger grids inflate.
  const [road, dem] = await Promise.all([
    fetchData("route.json", signal, request).then((r) => r.json()).then(points => {
      signal.throwIfAborted();
      return alignment(points);
    }),
    elevation(signal, request),
  ]);
  return { ...road, ...dem };
}
