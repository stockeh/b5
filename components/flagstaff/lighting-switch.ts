import { secondRound } from "./round-switch";
// One switch for the revised lighting. `?lighting=0` or `?gfx=0` restores
// the previous shaders and light balance in the same build. The choice is
// read once at load so each path compiles only the code it runs.
function requested() {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("lighting") !== "0" && query.get("gfx") !== "0";
}

export const revisedLighting = requested();

// Round 2: fitted low-sun light, camera response, cheaper shadows,
// relit clouds and a richer night sky.
// `?daylight=0` or `?gfx=0` restores the round 1 lighting.
export const fittedDaylight = revisedLighting &&
  (() => {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("daylight") !== "0" && secondRound(query);
})();

// Spectral atmosphere from nautical twilight to mid-morning, lighting
// the land at dawn and dusk alike. `?atmosphere=0` restores the fitted
// round 2 light.
export const spectralAtmosphere = fittedDaylight && (() => {
  if (typeof location === "undefined") return true;
  const query = new URLSearchParams(location.search);
  return query.get("atmosphere") !== "0" && secondRound(query);
})();
