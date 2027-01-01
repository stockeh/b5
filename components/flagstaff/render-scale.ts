// Only active mobile draws contribute. A single shader stall, route seek,
// paused tab or a parked clock tick says little about sustained throughput.
export function mobileRenderScale(recovering = false) {
  const scales = [1, .875, .75, .625];
  // After context loss, rebuild smaller targets and earn the pixels back
  // through the same measured recovery as a sustained frame-rate drop.
  let level = recovering ? 2 : 0, elapsed = 0, frames = 0, misses = 0, longest = 0;
  let stable = 0, recovery = 6, settling = 0, sinceProbe = Infinity;

  function resetWindow() {
    elapsed = frames = misses = longest = 0;
  }
  return {
    get scale() { return scales[level]; },
    update(dt: number) {
      if (dt <= 0 || dt >= .12) {
        resetWindow();
        stable = 0;
        return false;
      }
      sinceProbe += dt;
      // Exclude the resize itself from the next measurement.
      if (settling > 0) {
        settling -= dt;
        return false;
      }
      elapsed += dt;
      frames++;
      if (dt > .018) misses++;
      longest = Math.max(longest, dt);
      if (elapsed < .6 || frames < 10) return false;
      const mean = (elapsed - longest) / (frames - 1);
      const previous = level;
      if (mean > .0179 && misses >= .1 * frames) {
        // Skip the intermediate step if we're already below 33 fps.
        level = Math.min(scales.length - 1, level + (mean > .030 ? 2 : 1));
        // At a 60 Hz cap, only a trial at higher quality can tell us
        // whether there's headroom. Back off if a trial fails quickly.
        if (level !== previous) recovery = sinceProbe < 3 ? Math.min(30, recovery * 2) : 6;
        sinceProbe = Infinity;
        stable = 0;
      } else if (level && mean < .0174 && misses <= .2 * frames) {
        stable += elapsed;
        if (stable >= recovery) {
          level--;
          stable = 0;
          sinceProbe = 0;
        }
      } else stable = 0;
      resetWindow();
      if (previous === level) return false;
      settling = .35;
      return true;
    },
  };
}
