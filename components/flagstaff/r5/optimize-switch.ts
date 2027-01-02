import { secondRound } from "../round-switch";

// Round 5 switch. `?r5=0`, `?gfx=0` and `?gfx=1` restore the earlier
// look. `?<workstream>=0` turns off one workstream.
export type R5Workstream = "ground" | "scenery" | "surface" | "popping" | "loading" | "optimize";

export function r5Enabled(workstream?: R5Workstream, search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return secondRound(query) && query.get("r5") !== "0" && (!workstream || query.get(workstream) !== "0");
}

const on = (workstream: R5Workstream) => r5Enabled(workstream);
export const r5 = {
  ground: on("ground"), scenery: on("scenery"), surface: on("surface"),
  popping: on("popping"), loading: on("loading"), optimize: on("optimize"),
} as const;

// Visual work is desktop only and needs a real WebGL context, so
// headless checks with a stub renderer keep the earlier path.
export function r5Active(workstream: R5Workstream, world: { mobile?: boolean; renderer?: unknown }) {
  return r5[workstream] && !world.mobile && !!(world.renderer as { isWebGLRenderer?: boolean } | undefined)?.isWebGLRenderer;
}
