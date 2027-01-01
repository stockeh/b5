import { secondRound } from "./round-switch";
// Round 2 landform work. `?landform=0`, `?terrain=0` or `?gfx=0`
// restores the earlier terrain, rock and snow rendering.
export function landformEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("landform") !== "0" && query.get("terrain") !== "0" && secondRound(query);
}

export const landform = landformEnabled();
