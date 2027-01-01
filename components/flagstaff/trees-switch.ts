import { secondRound } from "./round-switch";
import { revisedVegetation } from "./vegetation-switch";

// `?trees=0` or `?gfx=0` restores the earlier pines and aspens.
// Geometry and atlases are built once, so the switch applies on load.
export function treesEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("trees") !== "0" && query.get("gfx") !== "0";
}

const grownTrees = treesEnabled();
// Grown trees build on the revised vegetation shading.
export const useGrownTrees = grownTrees && revisedVegetation;

// `?canopy=0` or `?gfx=0` restores the first generation of grown trees.
export function canopyEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("canopy") !== "0" && secondRound(query);
}
export const useCanopy = useGrownTrees && canopyEnabled();
