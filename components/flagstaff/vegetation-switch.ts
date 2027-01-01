// One switch for the revised vegetation. `?vegetation=0` or `?gfx=0`
// restores the earlier pines and grass shadows for side-by-side review.
// Geometry and the impostor atlas are built once, so it applies on load.
export function vegetationEnabled(search = typeof location === "undefined" ? "" : location.search) {
  const query = new URLSearchParams(search);
  return query.get("vegetation") !== "0" && query.get("gfx") !== "0";
}

export const revisedVegetation = vegetationEnabled();
