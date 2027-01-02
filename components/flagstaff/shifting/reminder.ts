import { powertrain } from "../powertrain";
import type { ShiftState } from "./state";

export type ShiftHint = 1 | -1 | 0;

// Seconds unless noted.
export const reminder = {
  margin: 500,      // rpm below redline that counts as near it
  firstDwell: 1,    // near redline before the hint, for a driver who has never shifted
  dwell: 3,         // the same once they have
  lugRpm: 1800,     // rpm at road speed below which the gear is too tall
  lugGear: 3,       // lowest gear that gets a downshift hint
  lugDwell: 3,
  minHold: 4,       // long enough to read, even after lifting off
  release: 1,       // off the condition this long ends the hint after minHold
  maxHold: 8,
  cooldown: 20,     // quiet time after ignoring one, doubling each time
  maxCooldown: 80,
} as const;

// Engine rpm per mph at a 1:1 gear, for the car's 0.315 m wheels.
const rpmPerMph = 0.44704 / 0.315 * 60 / (2 * Math.PI) * powertrain.finalDrive;
const top = powertrain.ratios.length;
const roadRpm = (car: Readonly<ShiftState>) => car.speedMph * rpmPerMph * powertrain.ratios[car.gear - 1];

// The shift that would help right now, if any.
function wanted(car: Readonly<ShiftState>, gas: boolean): ShiftHint {
  if (!gas || !car.manual || car.gear < 1) return 0;
  if (car.gear < top && (car.limiter || car.rpm >= car.redlineRpm - reminder.margin)) return 1;
  // The slipping clutch holds revs up at a crawl, so judge by road speed.
  if (car.gear >= reminder.lugGear && roadRpm(car) < reminder.lugRpm) return -1;
  return 0;
}

// Suggests a shift when the driver holds the gas near redline or lugs
// the engine in too tall a gear. It returns after a cooldown.
export function createShiftReminder() {
  let taught = false, shown: ShiftHint = 0, pending: ShiftHint = 0, gear = 0;
  let dwell = 0, age = 0, idle = 0, quiet = 0, cooldown: number = reminder.cooldown;

  function hide() {
    shown = pending = 0;
    dwell = age = idle = 0;
  }

  return {
    get hint() {
      return shown;
    },
    // Call after a shift that went through, with the new state.
    shifted(step: 1 | -1, car: Readonly<ShiftState>) {
      taught = true;
      gear = car.gear;
      if (!shown) {
        hide();
        return;
      }
      if (step !== shown) {
        // Still worth following, unless that gear is gone.
        if (car.gear < 1 || (shown > 0 ? car.gear >= top : car.gear === 1)) hide();
        return;
      }
      cooldown = reminder.cooldown;
      // One downshift may not be enough from a tall gear.
      if (shown < 0 && wanted(car, true) < 0) {
        age = idle = 0;
        return;
      }
      hide();
    },
    hide,
    // `gas` is whether the driver is asking for acceleration.
    update(car: Readonly<ShiftState>, gas: boolean, dt: number): ShiftHint {
      if (car.gear !== gear || !car.manual) hide();
      gear = car.gear;
      if (quiet > 0) {
        quiet = Math.max(0, quiet - dt);
        return 0;
      }
      const want = wanted(car, gas);
      if (shown) {
        age += dt;
        idle = want === shown ? 0 : idle + dt;
        if (age >= reminder.maxHold || (age >= reminder.minHold && idle >= reminder.release)) {
          hide();
          quiet = cooldown;
          cooldown = Math.min(reminder.maxCooldown, cooldown * 2);
        }
      } else if (want && (want === pending || !pending)) {
        pending = want;
        dwell += dt;
        if (dwell >= (want < 0 ? reminder.lugDwell : taught ? reminder.dwell : reminder.firstDwell)) {
          shown = want;
          age = idle = 0;
        }
      } else if ((dwell -= dt) <= 0) {
        dwell = 0;
        pending = 0;
      }
      return shown;
    },
  };
}

// Shared across drives in one page load.
export const shiftReminder = createShiftReminder();
