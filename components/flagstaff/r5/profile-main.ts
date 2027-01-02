import type { Layer, World } from "../world";
import { groupShadowCasters } from "./profile-shadows";

// Draw-path savings installed once the scene has been warmed up.
export function profileLayers(world: World): Layer[] {
  const shadows = groupShadowCasters(world);
  return shadows ? [shadows] : [];
}
