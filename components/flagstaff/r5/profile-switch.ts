import { r5Enabled } from "./optimize-switch";

// Round 5 CPU and draw-call fusions. `?profile=0`, `?r5=0`, `?gfx=0`
// and `?gfx=1` restore the earlier paths. `?fuse=-name` turns one off.
const search = typeof location === "undefined" ? "" : location.search;
export const profileOn = r5Enabled(undefined, search) && new URLSearchParams(search).get("profile") !== "0";
const off = new Set((new URLSearchParams(search).get("fuse") ?? "").split(",").filter(s => s.startsWith("-")).map(s => s.slice(1)));

export const fuse = (name: string) => profileOn && !off.has(name);
// For checks that build both paths in one process.
export function setFuse(name: string, on: boolean) { if (on) off.delete(name); else off.add(name); }
// Draw-path changes need a real WebGL renderer on desktop.
export const fuseDraws = (name: string, world: { mobile?: boolean; renderer?: unknown }) =>
  !world.mobile && fuse(name) && !!(world.renderer as { isWebGLRenderer?: boolean } | undefined)?.isWebGLRenderer;
