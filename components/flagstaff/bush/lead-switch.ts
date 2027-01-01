import { shrubsEnabled } from "../undergrowth-switch";

// `?bush=0` keeps the round 3 shrubs. `?gfx=0` and `?gfx=1` also turn
// the new bushes off.
export function bushEnabled(search = typeof location === "undefined" ? "" : location.search) {
  return shrubsEnabled(search) && new URLSearchParams(search).get("bush") !== "0";
}
export const useBush = bushEnabled();

// The new bushes need a real WebGL context. Headless checks with a stub
// renderer keep the round 3 path.
export function bushActive(world: { mobile?: boolean; renderer?: unknown }) {
  return useBush && !world.mobile && !!(world.renderer as { isWebGLRenderer?: boolean } | undefined)?.isWebGLRenderer;
}
