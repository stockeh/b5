import type { DrivingMode, VehicleState } from "../game";
import { powertrain } from "../powertrain";

export interface ShiftState {
  gear: number;        // -1 reverse, 0 neutral, 1..N forward
  rpm: number;
  redlineRpm: number;  // where redline starts
  maxRpm: number;      // right end of the line
  speedMph: number;    // absolute value
  manual: boolean;
  limiter: boolean;    // on the limiter or over-revving
  rejectedAt: number;  // performance.now() of last refused shift, 0 if none
}

const state: ShiftState = {
  gear: 1, rpm: powertrain.idle, redlineRpm: powertrain.redline, maxRpm: powertrain.gaugeMax,
  speedMph: 0, manual: false, limiter: false, rejectedAt: 0,
};

// One shared object, updated in place by the game loop.
export function getShiftState(): Readonly<ShiftState> {
  return state;
}

export function publishShiftState(car: VehicleState) {
  state.gear = car.gear;
  state.rpm = car.rpm;
  state.speedMph = Math.hypot(car.vx, car.vz) * 2.236936;
  state.manual = !!car.manual;
  state.limiter = !!car.limiter;
}

export function rejectShift(now = performance.now()) {
  state.rejectedAt = now;
}

// `?shift=0` restores the automatic gearbox and the earlier readout.
export function shiftingEnabled() {
  return typeof location === "undefined" || new URLSearchParams(location.search).get("shift") !== "0";
}

// Touch controls have no shift keys, so they keep the automatic gearbox.
export function canShiftByHand() {
  return shiftingEnabled() && !matchMedia("(pointer: coarse)").matches;
}

export type Transmission = "manual" | "auto";

export function manualFor(mode: DrivingMode, transmission: Transmission = "manual") {
  return mode === "realism" && transmission === "manual" && canShiftByHand();
}

export function shiftKey(code: string): 1 | -1 | 0 {
  return code === "Period" || code === "ArrowRight" ? 1 : code === "Comma" || code === "ArrowLeft" ? -1 : 0;
}
