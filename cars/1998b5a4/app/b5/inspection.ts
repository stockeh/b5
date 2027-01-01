// The close-up sheet and the live showroom use the same orbits. Dimensions
// are in metres in the loaded GLB, with the car pointing towards negative X.
type Point = [number, number, number];
type Detail = [
  target: Point,
  width: number,
  longitudinal: number,
  lateral: number,
];
const details = new Map<string, Detail>([
  ["Headlight", [[-2.012, 0.636, 0.586], 0.64, -1, 1]],
  ["Upper", [[-2.18, 0.64, 0], 1.025, -1, 0]],
  ["Lower", [[-2.13, 0.31, 0], 1.56, -1, 0]],
  ["Taillight", [[2.033, 0.708, 0.679], 0.58, 1, 1]],
  ["Trunk", [[2.12, 0.75, 0], 1.584, 1, 0]],
  ["Backlight", [[1.425, 1.12, 0], 1.61, 1, 0]],
  ["Driver", [[-0.606, 0.958, 0.88], 0.375, 0, 1]],
  ["Passenger", [[-0.583, 0.962, -0.86], 0.375, 0, -1]],
  ["Interior", [[-0.47, 1.153, 0.001], 0.375, 1, 0]],
]);

// The body comparison angles also open in the live viewer.
const panels = new Map<string, [Point, Point, number]>([
  // Front comparison views. Mirror both the eye and target for the lamp seams.
  ["FrontBumper", [[-4.92, 1.4, 1.25], [-2.09, 0.55, 0], 1.97]],
  ["Grille", [[-3.93, 0.96, 0.245], [-2.19, 0.567, 0], 1.127]],
  ["LampLeft", [[-3.39, 1.08, 0.884], [-2.126, 0.575, 0.368], 0.49]],
  ["LampRight", [[-3.39, 1.08, -0.884], [-2.126, 0.575, -0.368], 0.49]],
  ["FrontPlate", [[-2.657, 0.763, 0.86], [-2.22, 0.43, 0.06], 0.65]],
  // Same angle, light and framing for the left and right bumper profiles.
  ["FenderLeft", [[-2.1, 0.97, 9.4], [-1.48, 0.45, 0], 2.55]],
  ["FenderRight", [[-2.1, 0.97, -9.4], [-1.48, 0.45, 0], 2.55]],
  // Driver side • arch joint
  ["Detail1", [[-3.02, 0.65, 2.91], [-1.734, 0.485, 0.822], 0.85009]],
  // Passenger side • arch joint
  ["Detail2", [[-3.02, 0.65, -2.91], [-1.734, 0.485, -0.822], 0.85009]],
  // Driver side • grazing light
  ["Detail3", [[-2.86, 0.46, 1.31], [-1.64, 0.526, 0.808], 0.67102]],
  // Profile • ground clearance
  ["Detail4", [[-0.15, 0.51, 4.6], [-0.025, 0.226, 0.83], 2.16515]],
  // Front corner • low angle
  ["Detail5", [[-1.8, 0.5, -2.95], [-0.65, 0.249, -0.79], 0.71904]],
  // Passenger side • shoulder
  ["Detail6", [[-2.67, 2.07, -2.26], [-1.28, 0.815, -0.726], 0.96750]],
  // Driver side • shoulder
  ["Detail7", [[-2.67, 2.07, 2.26], [-1.28, 0.815, 0.726], 0.96750]],
  // Along the hood • closed
  ["Detail8", [[-3.05, 1.21, -1.06], [-1.57, 0.796, -0.722], 0.67134]],
]);

// Studio inspection points for the upholstered surfaces. Keep these as
// eye and target in model space, like the exterior panel close-ups.
const upholstery = new Map<string, [Point, Point, number]>([
  ["Seat", [[-0.39, 0.94, 0.08], [0.03, 0.65, -0.382], 0.61]],
  ["Cushion", [[-0.28, 0.791, -0.162], [-0.196, 0.332, -0.377], 0.372]],
  ["Wheel", [[-0.27, 0.87, 0.30], [-0.48, 0.849, 0.433], 0.286]],
  ["Steering", [[-0.006, 0.936, 0.3513], [-0.5073, 0.7814, 0.3513], 0.442]],
  ["Stitching", [[-0.349, 0.765, 0.345], [-0.484, 0.707, 0.211], 0.135]],
  ["Badge", [[-0.273, 0.737, 0.29], [-0.458, 0.649, 0.353], 0.084]],
  ["Horn", [[-0.202, 0.906, 0.32], [-0.491, 0.775, 0.3513], 0.232]],
  ["Door", [[-0.255, 0.79, 0.38], [-0.24, 0.618, 0.723], 0.446]],
  ["Carpet", [[-0.655, 0.457, 0.557], [-0.536, 0.299, 0.709], 0.348]],
  ["Sill", [[-0.401, 0.592, 0.57], [-0.568, 0.27, 0.622], 0.443]],
  ["Pedals", [[-0.53, 0.521, 0.497], [-0.788, 0.309, 0.291], 0.668]],
]);

export function inspectionPose(id: string) {
  const panel = panels.get(id) ?? upholstery.get(id);
  if (panel) {
    const [eye, at, width] = panel;
    const distance = Math.hypot(...at.map((v, i) => v - eye[i]));
    return { eye, at, width, distance, cabin: upholstery.has(id) };
  }
  const part = id.slice(0, -2);
  const detail = details.get(part);
  if (!detail || !/^(0[1-9]|10)$/.test(id.slice(-2))) return;
  const i = Number(id.slice(-2)) - 1;
  const [at, span, sign, side] = detail;
  const lateral = !sign,
    cabin = part === "Interior";
  const az = (
    lateral
      ? [-6, 14, 41, 66, 90, 119, 137, 157, 169, 188]
      : cabin
        ? [44, 12, 0, -19, 34, 42, -30, 18, 4, 30]
        : side
          ? [0, 16, 32, 50, 69, 82, 46, 26, 59, 12]
          : [-63, -45, -31, -15, 0, 12, 24, 43, 60, 5]
  )[i];
  const elev = (
    cabin
      ? [-4, 4, -12, -8, -3, -12, -14, 2, 0, -19]
      : lateral
        ? [2, 13, 1, 19, 8, 21, 4, 10, 3, 6]
        : part === "Backlight"
          ? [19, 6, 31, 42, 10, 60, 27, 15, 44, 71]
          : [4, 10, -3, 8, 12, 1, 29, 20, -5, 26]
  )[i];
  const distance = cabin
    ? 0.53
    : lateral
      ? 0.93
      : part === "Lower"
        ? 1.95
        : 1.55;
  const a = (az * Math.PI) / 180,
    e = (elev * Math.PI) / 180;
  const reach = distance * Math.cos(e);
  const eye: Point = [
    at[0] + (sign || 1) * reach * Math.cos(a),
    at[1] + distance * Math.sin(e),
    at[2] + (side || 1) * reach * Math.sin(a),
  ];
  const width = span * (i === 9 && !lateral && !cabin ? 0.8 : 1);
  return { at, eye, width, distance, cabin, az, elev };
}
