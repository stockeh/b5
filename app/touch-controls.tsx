"use client";

import type { Ref } from "react";
import type { Controls } from "@/components/flagstaff/game";
import { suppressLongPress } from "./pointers";
import styles from "./touch-controls.module.css";

// Separate from the pedal group so a drag between controls can't reset.
export function ResetButton({ ref }: { ref: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref} type="button" className={styles.reset} hidden aria-keyshortcuts="R" title="Reset (R)"
      onPointerDown={event => {
        // A second finger doesn't generate a click while a pedal is held.
        if (event.pointerType === "touch" && !event.isPrimary) event.currentTarget.click();
      }}
    >
      <span>RESET</span>
    </button>
  );
}

export default function TouchControls({ ref }: { ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} role="group" aria-label="Driving controls" className={styles.controls}>
      <div role="slider" aria-label="Steering" aria-valuemin={-100} aria-valuemax={100}
        aria-valuenow={0} tabIndex={0} className={styles.steering}>
        <span className={styles.thumb} />
      </div>
      <div className={styles.pedals}>
        <button type="button" name="handbrake" aria-label="Handbrake">Handbrake</button>
        <button type="button" name="brake" aria-label="Brake">Brake</button>
        <button type="button" name="throttle" aria-label="Gas">Gas</button>
      </div>
    </div>
  );
}

export function bindTouchControls(root: HTMLElement, input: Controls, apply: () => void) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  suppressLongPress(root, controller.signal);
  const slider = root.querySelector<HTMLElement>('[role="slider"]')!;
  const thumb = slider.querySelector("span")!;
  const buttons = root.querySelectorAll("button");
  const brake = root.querySelector<HTMLButtonElement>('button[name="brake"]')!;
  const held = new Map<number, HTMLButtonElement>();
  let keyButton: HTMLButtonElement | undefined;
  let steering: number | undefined;
  let center = 0, travel = 0;

  function steer(value: number) {
    input.steer = Math.max(-1, Math.min(1, value));
    slider.setAttribute("aria-valuenow", String(Math.round(input.steer * 100)));
    thumb.style.transform = `translateX(${input.steer * travel}px)`;
  }

  function pedals() {
    const pressed = new Set(held.values());
    for (const button of buttons) {
      const active = button === keyButton || pressed.has(button);
      button.toggleAttribute("data-pressed", active);
      if (button.name === "handbrake") input.handbrake = active;
      else if (button.name === "brake") input.brake = Number(active);
      else input.throttle = Number(active);
    }
  }

  function measure() {
    const box = slider.getBoundingClientRect();
    center = box.left + box.width / 2;
    travel = (box.width - thumb.offsetWidth) / 2 - 6;
  }

  function down(event: PointerEvent) {
    if (event.button !== 0) return;
    if (event.target === slider && steering === undefined) {
      steering = event.pointerId;
      measure();
      slider.setAttribute("data-pressed", "");
      track(event.clientX);
    } else if (event.target instanceof HTMLButtonElement) {
      held.set(event.pointerId, event.target);
      pedals();
    } else return;
    event.preventDefault();
    root.setPointerCapture(event.pointerId);
    apply();
  }

  // Keep tracking horizontal position even when the thumb drifts off the rail.
  function track(clientX: number) {
    const x = clientX - center;
    // Ignore rounding at the center pixel. Everywhere else track the finger 1:1.
    steer(Math.abs(x) < 1 ? 0 : x / travel);
  }

  function move(event: PointerEvent) {
    if (event.pointerId === steering) {
      track(event.clientX);
      apply();
    } else if (held.has(event.pointerId)) {
      // Roll directly between pedals. Small excursions into the gaps keep the hold.
      const next = document.elementFromPoint(event.clientX, event.clientY);
      if (next instanceof HTMLButtonElement && root.contains(next) && next !== held.get(event.pointerId)) {
        held.set(event.pointerId, next);
        pedals();
        apply();
      }
    }
  }

  function up(event: PointerEvent) {
    if (event.pointerId === steering) {
      steering = undefined;
      slider.removeAttribute("data-pressed");
      steer(0);
    } else if (held.delete(event.pointerId)) pedals();
    else return;
    apply();
  }

  function reset() {
    for (const id of held.keys()) {
      if (root.hasPointerCapture(id)) root.releasePointerCapture(id);
    }
    if (steering !== undefined && root.hasPointerCapture(steering)) root.releasePointerCapture(steering);
    steering = undefined;
    keyButton = undefined;
    held.clear();
    slider.removeAttribute("data-pressed");
    steer(0);
    pedals();
  }

  function key(event: KeyboardEvent) {
    const down = event.type === "keydown";
    if (event.target === slider && steering === undefined && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      measure();
      steer(down ? input.steer + (event.key === "ArrowLeft" ? -0.1 : 0.1) : 0);
    } else if (event.target instanceof HTMLButtonElement && (event.key === "Enter" || event.key === " ")) {
      keyButton = down ? event.target : undefined;
      pedals();
      event.stopPropagation();
    } else return;
    event.preventDefault();
    apply();
  }
  root.addEventListener("keydown", key, options);
  root.addEventListener("keyup", key, options);
  root.addEventListener("focusout", () => {
    if (steering === undefined) steer(0);
    keyButton = undefined;
    pedals();
    apply();
  }, options);
  root.addEventListener("pointerdown", down, options);
  root.addEventListener("pointermove", move, options);
  root.addEventListener("pointerup", up, options);
  root.addEventListener("pointercancel", up, options);
  root.addEventListener("lostpointercapture", up, options);
  function cancel() {
    reset();
    apply();
  }
  window.addEventListener("resize", cancel, options);
  window.addEventListener("pagehide", cancel, options);
  return {
    setReverse(reverse: boolean) {
      const label = reverse ? "revse" : "Brake";
      if (brake.textContent === label) return;
      brake.textContent = label;
      brake.setAttribute("aria-label", reverse ? "Reverse" : "Brake");
    },
    reset,
    dispose() {
      controller.abort();
      reset();
    },
  };
}
