import { MathUtils, type BufferGeometry } from "three";
import type { Ground, Surface } from "./game";
import { roadGeometry } from "./road";
import { snowCover, triangulatedHeight } from "./terrain-grade";
import type { World } from "./world";

const { smoothstep } = MathUtils;
export const roadHalfWidth = 3.55;

// Physical coverage over a tire footprint. Follow the broad snow masks in
// road-material.ts, averaging over individual flakes, grit and tread marks.
// At the crest, the thin compacted crust still costs grip in cleared tracks.
export function roadSnow(s: number, lateral: number) {
  const d = Math.abs(lateral);
  if (s > 1690 && s < 1790) {
    const shelf = smoothstep(s, 1690, 1721) * (1 - smoothstep(s, 1754, 1790));
    return shelf * smoothstep(d, 3.19, 3.62) * (1 - smoothstep(d, 4.16, 4.42));
  }
  if (s > 11945) {
    const drift = smoothstep(s, 11956, 11987) * (1 - smoothstep(s, 12026, 12068));
    return smoothstep(s, 11945, 11961) * Math.max(0.79 * smoothstep(d, 2.45, 3.67), 0.95 * drift);
  }
  if (s <= 6660 || s >= 9450) return 0;
  const bison = smoothstep(s, 7570, 7750) * (1 - smoothstep(s, 7830, 8050));
  const zone = smoothstep(s, 6660, 6770) * (1 - smoothstep(s, 9330, 9450)) *
    (1 - 0.79 * bison) * (1 - smoothstep(d, 3.65, 4.38));
  const summit = smoothstep(s, 8460, 8760) * (1 - smoothstep(s, 9180, 9350));
  const grove = smoothstep(s, 8020, 8150) * (1 - smoothstep(s, 8300, 8510)) *
    (0.19 + 0.81 * smoothstep(lateral, -1.08, 0.02));
  const lane = Math.abs(d - 1.61);
  const tracks = 1 - smoothstep(Math.abs(lane - 0.795), 0.04, 0.49);
  const ridge = 1 - smoothstep(lane, 0, 0.54);
  const verge = smoothstep(d, 2.66, 3.28);
  const center = 1 - smoothstep(d, 0.25, 0.75);
  const crust = 0.24 - 0.15 * tracks + 0.21 * summit + 0.47 * ridge + 0.56 * verge;
  return zone * Math.min(1, crust + grove * (0.16 + 0.45 * center + 0.17 * ridge));
}

// Vertical projection onto an actual near-field triangle. Retain the exact
// material coordinates for the broken asphalt lip and the Walker Ranch turn.
function triangle(geometry: BufferGeometry, x: number, z: number, a: number, b: number, c: number) {
  const { position, uv, finish } = geometry.attributes;
  const ax = position.getX(a), az = position.getZ(a);
  const bx = position.getX(b) - ax, bz = position.getZ(b) - az;
  const cx = position.getX(c) - ax, cz = position.getZ(c) - az;
  const det = bx * cz - bz * cx;
  const u = ((x - ax) * cz - (z - az) * cx) / det;
  const v = (bx * (z - az) - bz * (x - ax)) / det;
  const w = 1 - u - v;
  if (u < -1e-7 || v < -1e-7 || w < -1e-7) return;
  const ay = position.getY(a);
  const by = position.getY(b) - ay, cy = position.getY(c) - ay;
  const treatment = w * finish.getX(a) + u * finish.getX(b) + v * finish.getX(c);
  const lateral = w * uv.getX(a) + u * uv.getX(b) + v * uv.getX(c);
  const s = w * uv.getY(a) + u * uv.getY(b) + v * uv.getY(c);
  return {
    height: ay + u * by + v * cy,
    slopeX: (by * cz - bz * cy) / det,
    slopeZ: (bx * cy - by * cx) / det,
    treatment,
    lateral,
    s,
  };
}

export function ground(world: World): Ground {
  const { grid, span, offsets, ribbons, junctions } = roadGeometry(world);
  const { rows, stride } = grid;
  const terrain = triangulatedHeight(world);
  const slope = { x: 0, z: 0 };

  // The nearest station and cross-section identify a candidate cell.
  // Curvature, the chipped lip and rounding can shift it one row or column.
  function ribbon(x: number, z: number, s: number, lateral: number) {
    const row = Math.floor((s / span) * rows);
    let column = 0;
    while (column + 2 < stride && offsets[column + 1] < lateral) column++;
    for (const i of [row, row - 1, row + 1]) {
      const strip = ribbons[Math.floor(i / rows)];
      if (!strip) continue;
      for (const j of [column, column - 1, column + 1]) {
        if (j < 0 || j + 1 >= stride) continue;
        const a = (i % rows) * stride + j;
        const b = a + stride;
        const hit = triangle(strip, x, z, a, a + 1, b) ?? triangle(strip, x, z, b, a + 1, b + 1);
        if (hit) return hit;
      }
    }
  }

  function junction(x: number, z: number) {
    const tile = junctions.tileAt(x, z);
    if (!tile) return;
    const { indices, x0, z0, n, step, geometry } = tile;
    const i = Math.floor((x - x0) / step), j = Math.floor((z - z0) / step);
    const k = j * (n + 1) + i;
    const sw = indices[k + n + 1], ne = indices[k + 1], se = indices[k + n + 2];
    if (sw < 0 || ne < 0 || se < 0) return;
    const nw = indices[k];
    return triangle(geometry, x, z, sw, se, ne) ??
      (nw >= 0 ? triangle(geometry, x, z, sw, ne, nw) : undefined);
  }

  return (x, z) => {
    const road = world.nearest(x, z);
    const wetness = world.wetness.value;
    const distance = road?.distance ?? Infinity;
    const main = road && distance < 4.7 ? ribbon(x, z, road.s, road.lateral) : undefined;
    const side = !main || distance > 3.25 ? junction(x, z) : undefined;
    const top = side && (!main || side.height > main.height) ? side : main;
    // The buried road skirt and side-road edges can meet the graded terrain
    // at any angle. Contact the uppermost surface, as the depth buffer does.
    const bed = !main || distance > 3.9 ? terrain(x, z, slope) : -Infinity;
    if (top && top.height >= bed) {
      const { height, slopeX, slopeZ, lateral, treatment, s } = top;
      const snow = top === main ? roadSnow(s, lateral) : 0;
      // Let the tread straddle the chipped edge before the entire tire
      // leaves the pavement. Negative treatment marks a gravel opening.
      const shoulder = smoothstep(Math.abs(lateral), 3.44, 3.66);
      let gravel = shoulder;
      if (top === main) {
        gravel = MathUtils.lerp(shoulder, treatment < 0 ? 1 : 0, Math.abs(treatment));
        const apron = smoothstep(s, 11910, 11914) * (1 - smoothstep(s, 11922, 11933)) *
          (1 - smoothstep(distance, 3.19, 4.26));
        gravel *= 1 - apron;
      } else if (treatment > 1.5) {
        gravel = MathUtils.clamp(treatment - 2, 0, 1);
      }
      const surface: Surface = snow > 0.5 ? "snow" : gravel > 0.5 ? "gravel" : "asphalt";
      // The main lane continues on gravel at Walker Ranch. Snow can
      // cover both pavement and the loose shoulder.
      const onRoad = gravel <= 0.5 || (top === main && distance <= roadHalfWidth);
      return { height, slopeX, slopeZ, surface, snow, gravel, wetness, onRoad };
    }
    const verge = 1 - smoothstep(distance, 4.4, 5.9);
    const up = 1 / Math.hypot(1, slope.x, slope.z);
    const bedrock = 1 - smoothstep(up, 0.59, 0.88);
    const retention = snowCover(world, x, bed, z) - 0.13 * verge - 0.48 * bedrock;
    const snow = smoothstep(distance, 4.53, 4.95) * smoothstep(retention, 0.36, 0.62);
    // Dirt stays the substrate as the scattered shoulder gravel thins.
    return { height: bed, slopeX: slope.x, slopeZ: slope.z, surface: "dirt", snow, gravel: verge, wetness };
  };
}
