// One runtime switch for the revised car finishes, reflections, level of
// detail and showroom batching. `car=0` or `gfx=0` restores the earlier look.
export function carRealism() {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("car") !== "0" && query.get("gfx") !== "0";
}
