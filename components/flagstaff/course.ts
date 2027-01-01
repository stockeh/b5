// The survey extends beyond both ends of the drive. Leave room for the
// wheels and chase camera at the first and last reference observations.
export const start = 120.152;
export const end = 11948.146;

export function percentage(meters: number) {
  return Math.max(0, Math.min(100, (100 * (meters - start)) / (end - start)));
}

export function meters(percent: number) {
  return start + (end - start) * (percent / 100);
}
