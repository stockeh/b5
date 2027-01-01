import { secondRound } from "./round-switch";
// One switch for the renderer optimizations in render-budget.ts.
// `?performance=0` or `?gfx=0` restores the original submission path.
export function renderBudgetEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("performance") !== "0" && query.get("gfx") !== "0";
}

// Second-round savings: merged car trim, scheduled mirrors, car detail
// chosen for the displayed pixels and compressed colour maps. `?frame=0` or `?gfx=0` turns them off.
export function frameEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("frame") !== "0" && secondRound(query);
}
