import { secondRound } from "./round-switch";
// One runtime switch for the revised pavement. `?road=0` or `?gfx=0`
// starts on the previous look; setRoadUpgrade() flips it in a live scene.
const listeners = new Set<(on: boolean) => void>();

function initial() {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("road") !== "0" && query.get("gfx") !== "0";
}

let enabled = initial();

export function roadUpgrade() {
  return enabled;
}

export function setRoadUpgrade(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  for (const listener of listeners) listener(on);
}

// Applies the current state now and on every later change.
export function onRoadUpgrade(listener: (on: boolean) => void) {
  listeners.add(listener);
  listener(enabled);
  return () => {
    listeners.delete(listener);
  };
}

// Round 2 pavement: weathered asphalt, tyre-path wear and snow, and
// amortised planar reflections. `?pavement=0` keeps round 1.
export const pavementUpgrade = (() => {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return enabled && query.get("pavement") !== "0" && secondRound(query);
})();
