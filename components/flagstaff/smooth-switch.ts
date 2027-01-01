import { secondRound } from "./round-switch";

// Round 3 frame pacing: a work-based loading meter, fuller warmup,
// a precomputed snowpack, and reuse of unchanged work.
// `?smooth=0`, `?gfx=1` or `?gfx=0` restores the earlier behaviour.
// app/smooth-meter.js repeats this test before any module loads.
export function smoothEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("smooth") !== "0" && secondRound(query);
}

export const smooth = smoothEnabled();
