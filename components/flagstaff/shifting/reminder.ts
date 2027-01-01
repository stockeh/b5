import { powertrain } from "../powertrain";
import type { ShiftState } from "./state";

export const reminderMargin = 500; // rpm below redline that counts as near it
export const reminderDwell = 0.8;  // seconds spent there before the hint shows
export const reminderHold = 5;     // seconds the hint stays up

// Reminds a driver who has never shifted which keys to use. It shows at
// most once and never after the driver has pressed a shift key.
export function createShiftReminder() {
  let done = false, dwell = 0, left = 0;
  return {
    get visible() {
      return left > 0;
    },
    shifted() {
      done = true;
      left = 0;
    },
    hide() {
      dwell = left = 0;
    },
    update(car: Readonly<ShiftState>, dt: number) {
      if (left > 0) {
        left = car.manual ? Math.max(0, left - dt) : 0;
      } else if (!done) {
        const high = car.manual && car.gear > 0 && car.gear < powertrain.ratios.length
          && (car.limiter || car.rpm >= car.redlineRpm - reminderMargin);
        dwell = high ? dwell + dt : Math.max(0, dwell - dt);
        if (dwell >= reminderDwell) {
          done = true;
          left = reminderHold;
        }
      }
      return left > 0;
    },
  };
}

// Shared across drives in one page load.
export const shiftReminder = createShiftReminder();
