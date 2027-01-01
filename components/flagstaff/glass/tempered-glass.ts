import type { GlassFactory } from "./lead-types";
import { temperedDebris } from "./tempered-debris";
import { acquireDice, releaseDice } from "./tempered-pattern";
import { paneGlsl } from "./tempered-shader";

// Tempered side, quarter and rear glass. A strike dices the whole pane at
// once (cracks run at about 1500 m/s). The interlocked sheet then gives
// way in clumps, leaving remnants in the frame and dice on the seats and road.
export const temperedGlass: GlassFactory = ctx => {
  const field = acquireDice();
  const debris = temperedDebris(ctx, field);
  let live = true;
  return {
    glsl: paneGlsl(),
    uniforms: { tmpDice: { value: field.dice }, tmpClumps: { value: field.clumps } },
    debris,
    dispose() {
      if (!live) return;
      live = false;
      releaseDice();
    },
  };
};
