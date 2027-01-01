import type * as THREE from "three";

// Shared interface between the glass runtime (lead-*) and the two
// fracture modules (laminated-*, tempered-*). See contract.md.

export type PaneKind = "windshield" | "rear" | "frontDoor" | "rearDoor" | "quarter";
export const paneKinds: PaneKind[] = ["windshield", "rear", "frontDoor", "rearDoor", "quarter"];

export type PaneId = "windshield" | "rear"
  | "frontLeft" | "frontRight" | "rearLeft" | "rearRight" | "quarterLeft" | "quarterRight";

// What broke the glass.
//  flex:     the body twisted the frame; origin lies on or near the edge.
//  object:   something struck from outside (folded bonnet, pole, debris).
//  occupant: a head or loose cargo struck from inside.
export type StrikeCause = "flex" | "object" | "occupant";
export const strikeCauses: StrikeCause[] = ["flex", "object", "occupant"];

export const MAX_STRIKES = 4;

export interface Pane {
  index: number;          // 0..7, windshield is 0, rear is 1
  id: PaneId;
  kind: PaneKind;
  side: -1 | 0 | 1;       // +1 left (driver, +Z), -1 right, 0 for the screens
  width: number;          // metres along pane x
  height: number;         // metres along pane y
  area: number;           // square metres
  // Pane frame in undeformed car space (-X forward, +Y up, +Z left).
  origin: THREE.Vector3;  // car-space point at pane (0, 0), on the fitted plane
  axisX: THREE.Vector3;   // screens: +Z (toward the driver). Side glass: +X (rearward)
  axisY: THREE.Vector3;   // up the slope of the glass
  normal: THREE.Vector3;  // outward
  outline: [number, number][]; // boundary polygon in pane metres, counter-clockwise
  // Distance in metres from (x, y) to the edge, 0 outside the glass.
  edge(x: number, y: number): number;
  // Point on the curved, undeformed surface in car space.
  surface(x: number, y: number, out: THREE.Vector3): THREE.Vector3;
  // Nearest point at least `inset` metres inside the edge.
  inside(x: number, y: number, inset: number): [number, number];
}

export interface Strike {
  x: number; y: number;   // pane metres
  severity: number;       // 0..1, only grows
  cause: StrikeCause;
  seed: number;           // 0..1, fixed for this strike
  time: number;           // damage clock (s) when the strike began
  dirX: number; dirY: number; // unit direction the load travels in pane space
  push: number;           // -1..1: +1 pushes glass into the cabin, -1 outward
  speed: number;          // closing speed of the impact, m/s
}

export interface PaneState {
  pane: Pane;
  strikes: Strike[];      // oldest first, at most MAX_STRIKES
  damage: number;         // 0..1 accumulated
  params: THREE.Vector4;  // free for the module, arrives as g.params
}

export interface GlassContext {
  panes: Pane[];          // only the panes this module owns
  mobile: boolean;
  road: boolean;          // true on Flagstaff Road, false in the crash room
  light: DebrisLight;
}

export interface DebrisBurst {
  pane: Pane;
  strike: Strike;
  toWorld: THREE.Matrix4;     // car to world at release
  velocity: THREE.Vector3;    // world velocity of the car before impact
  after: THREE.Vector3;       // world velocity of the car after impact
  inward: THREE.Vector3;      // world direction the obstacle pushed
  groundY: number;            // world height of the ground under the pane
  groundNormal: THREE.Vector3;
}

// Light shared with free-standing debris. The runtime updates the values.
// Irradiance convention: diffuse radiance = albedo * (fill + beam * NdotL) / pi.
export interface DebrisLight {
  beam: THREE.IUniform<THREE.Vector3>;    // sun irradiance, already shadowed
  beamDir: THREE.IUniform<THREE.Vector3>; // world direction toward the sun
  fill: THREE.IUniform<THREE.Vector3>;    // sky irradiance
  car: THREE.IUniform<THREE.Matrix4>;     // car to world, current
}

export interface GlassDebris {
  // Built once at load with every buffer and texture it will ever use.
  // The runtime parents it to the scene in world space and prewarms it.
  // Keep at least one instance or triangle in range while idle so the
  // warmup draw uploads it; the runtime hides the object itself.
  object: THREE.Object3D;
  // Write into preallocated storage. No allocation of GPU resources.
  burst(b: DebrisBurst): void;
  // `clock` is the damage clock in seconds. Return false when nothing
  // needs drawing.
  update(clock: number): boolean;
  reset(): void;
  dispose(): void;
}

export interface GlassModule {
  // GLSL inserted before main() in the damaged-pane fragment shader.
  // Must define `GlassOut <entry>(GlassIn g)`, where entry is
  // `laminatedGlass` or `temperedGlass`. Prefix every other global with
  // `lam` or `tmp`.
  glsl: string;
  uniforms?: Record<string, THREE.IUniform>;
  // Called when a strike is added or grows. Fill state.params here.
  onStrike?(state: PaneState, strike: Strike): void;
  // Called once per frame for each damaged pane. Optional.
  onFrame?(state: PaneState, clock: number): void;
  debris?: GlassDebris;
  reset?(): void;
  dispose?(): void;
}

export type GlassFactory = (ctx: GlassContext) => GlassModule;
