import { secondRound } from "./round-switch";
// `?undergrowth=0` or `?gfx=0` restores the earlier grass and shrubs.
// Phones always keep them.
// The atlas and placement are built once, so the switch applies on load.
export function undergrowthEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("undergrowth") !== "0" && secondRound(query);
}

export const useUndergrowth = undergrowthEnabled();

// `?shrubs=0` keeps the single-card shrubs of the second round.
export function shrubsEnabled(search = typeof location === "undefined" ? "" : location.search) {
  return undergrowthEnabled(search) && new URLSearchParams(search).get("shrubs") !== "0";
}
export const useShrubs = shrubsEnabled();

// Linear albedo of the dry grass where standing cover hands over to the
// grass painted on the terrain. These match `hay` in distant-grass.ts,
// which blends from `bank` to `meadow` over z = 5510..6870 m.
export const grassHandoff = {
  bank: [.196, .135, .073] as const,
  meadow: [.215, .164, .102] as const,
  meadowZ: [5510, 6870] as const,
};
