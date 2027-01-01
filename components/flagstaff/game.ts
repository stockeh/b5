import type { Damage } from "./damage";

// SI units, radians. Y is up. Forward = (sin(yaw), 0, -cos(yaw)).
// Positive yaw/steer turn right, positive pitch raises nose, positive roll lowers right.
export type Surface = "asphalt" | "gravel" | "snow" | "dirt";
export type DrivingMode = "casual" | "realism";
export type Ground = (x: number, z: number) => {
  height: number;
  surface: Surface;
  onRoad?: boolean; // Includes snow-covered pavement and the Walker Ranch gravel road.
  wetness: number; // 0–1
  slopeX?: number; // dy/dx
  slopeZ?: number; // dy/dz
  snow?: number; // 0–1 coverage
  gravel?: number; // fraction of the tread on loose gravel
};

export interface Controls {
  throttle: number;
  brake: number;
  steer: number; // -1 left, +1 right
  analogSteer?: boolean; // Slider position, independent of the keyboard ramp
  handbrake: boolean;
}

export interface WheelState {
  steer: number;
  spin: number; // increasing while driving forward
  omega: number;
  travel: number; // positive compression relative to static ride height
  load: number;
  fx: number; // Tire forces (N) in wheel axes, forward and right respectively
  fy: number;
  surface: Surface;
  // The sampled substrate and fractional tread coverage before the dominant surface is chosen.
  contact?: Readonly<Pick<ReturnType<Ground>, "surface" | "gravel" | "snow">>;
  slipRatio: number;
  slipAngle: number;
}

export interface VehicleState {
  damage?: Damage;
  // World-space position of the ground-plane point directly under the chassis CG
  // at static ride height. Suspended, so y includes heave.
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  roll: number;
  yawRate: number;
  pitchRate: number;
  rollRate: number;
  wheels: WheelState[]; // FL, FR, RL, RR
  gear: number; // -1 for reverse, 1–6 forward
  previousGear: number;
  shiftProgress: number; // 0 leaving previousGear, 1 seated in gear
  accelerator: number; // pedal travel, 0–1
  effectiveThrottle: number; // 0–1 after shifts, assists and limiter
  clutchTorque: number; // N·m at the crank, negative under engine braking
  brakePedal: number;
  handbrakePressure: number; // rear cable tension, 0–1
  rpm: number;
  boost: number;
  braking: boolean;
  manual?: boolean; // The driver selects gears.
  limiter?: boolean; // On the rev limiter or over-revving.
}

export interface Vehicle {
  state: VehicleState;
  readonly roadWheels: number;
  reset(x: number, z: number, yaw: number, speed?: number): void;
  step(input: Controls, dt: number, reverse?: boolean, mode?: DrivingMode): void;
  setManual(on: boolean): void;
  shift(step: 1 | -1): boolean; // False when the gearbox refuses.
}

export const stepSeconds = 1 / 240;
