const metersPerMile = 1609.344;
const msPerMinute = 60_000;
const day = 1440 * msPerMinute;

// Play owns this clock. Drive time comes from the monotonic frame clock,
// while distance comes from actual motion at each fixed physics step.
export function tripComputer(startMinutes: number, initialMeters = 0) {
  let time = startMinutes * msPerMinute;
  let distance = initialMeters;
  let start = distance;
  return {
    get minutes() { return time / msPerMinute; },
    setTime(minutes: number) { time = minutes * msPerMinute; },
    tick(elapsedMs: number) {
      const second = Math.floor(time / 1000);
      time = (time + 2 * elapsedMs) % day;
      return second !== Math.floor(time / 1000);
    },
    beginRun() { start = distance; },
    travel(meters: number) { distance += meters; },
    get meters() { return distance; },
    get tripMiles() { return (distance - start) / metersPerMile; },
    get odometer() { return 255136 + Math.floor(distance / metersPerMile); },
  };
}
