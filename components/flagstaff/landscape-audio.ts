import type { AudioLoops } from "./audio-loops";
import type { VehicleState } from "./game";
import type { World } from "./world";

const unit = (x: number) => Math.max(0, Math.min(1, x));

export function landscapeAudio(
  context: BaseAudioContext,
  ambience: AudioNode,
  canopy: AudioNode,
  { bed, loop }: AudioLoops,
) {
  const ridge = loop(bed("ridge"), ambience, 5200);
  // Birds and foliage share a stereo field recording. Close the upper
  // octaves at dusk to leave the low swish of the branches overnight.
  const foliage = context.createBiquadFilter();
  foliage.Q.value = -3;
  foliage.connect(canopy);
  const pines = loop(bed("forest"), foliage);
  let lastLight: number | undefined;

  function update(state: VehicleState, world: World, menu: boolean) {
    const { sun, minutes } = world.sky;
    const light = unit((sun.y + .055) / .16);
    if (lastLight !== light) {
      const cutoff = Math.min(550 * 26 ** light, context.sampleRate * .46);
      if (lastLight === undefined) foliage.frequency.value = cutoff;
      else foliage.frequency.setTargetAtTime(cutoff, context.currentTime, .35);
      lastLight = light;
    }

    // Same 15:00 maximum and 03:00 minimum as the lower cloud bank.
    // The ridge stays audible at night and picks up above the valley.
    const wind = 1 + .34 * Math.cos((minutes - 15 * 60) * Math.PI / 720);
    const high = unit((state.y - 1790) / 490);
    const outside = menu ? 1 : .74;
    ridge(outside * (.19 + .13 * high) * wind, .9 + .1 * wind + .05 * high, .8);
    pines(outside * (.21 + .12 * light) * (1 - .27 * high), 1, .8);
  }

  return { update };
}
