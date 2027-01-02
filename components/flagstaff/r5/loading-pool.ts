// A small pool of workers fed from one priority queue. Lower priority
// numbers run first. Any failure resolves the job with null so the
// caller can do the same work on the main thread.

import type { Span } from "./loading-trace";

export interface JobResult<T> { value: T; ms: number; worker: number; start: number; sent: number; spans?: Span[] }
type Spawn = () => Worker;
interface Job {
  name: string; kind: string; input: unknown; transfer: Transferable[]; priority: number; order: number;
  lane?: string; shared?: unknown; sent: number; resolve(result: JobResult<unknown> | null): void;
}
interface Slot { id: number; born: number; worker: Worker; job?: Job; lanes: Set<string>; ready: boolean; timer?: ReturnType<typeof setTimeout> }

export function poolSize(cores = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency || 4) {
  // Leave one core for the page.
  return Math.max(1, Math.min(6, cores - 1));
}

export function workerPool(spawn: Spawn, size: number, signal: AbortSignal, bootMs = 15000, jobMs = 20000,
                           watch?: { now(): number; boot(worker: number, start: number, end: number): void }) {
  const queue: Job[] = [], slots: Slot[] = [];
  let order = 0, dead = false, born = 0;

  // After a long stall of the page a timer can fire ahead of a reply
  // that is already queued, so look once more before giving up.
  const expire = (slot: Slot, ms: number) => setTimeout(() => { slot.timer = setTimeout(() => drop(slot), 50); }, ms);
  function finish(slot: Slot, result: JobResult<unknown> | null) {
    const job = slot.job;
    clearTimeout(slot.timer);
    slot.job = undefined;
    job?.resolve(result);
    pump();
  }
  function drop(slot: Slot) {
    clearTimeout(slot.timer);
    slot.worker.terminate();
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    slot.job?.resolve(null);
    slot.job = undefined;
    // A worker that never started will not start on a second try.
    if (!slot.ready) close(); else pump();
  }
  function open(): Slot | undefined {
    let worker: Worker;
    try { worker = spawn(); } catch { close(); return; }
    const slot: Slot = { id: born++, born: watch?.now() ?? 0, worker, lanes: new Set(), ready: false };
    slots.push(slot);
    slot.timer = expire(slot, bootMs);
    worker.onerror = event => { event.preventDefault?.(); drop(slot); };
    worker.onmessageerror = () => drop(slot);
    worker.onmessage = ({ data }) => {
      if (data.boot !== undefined) {
        if (!data.boot) return drop(slot);
        slot.ready = true;
        watch?.boot(slot.id, slot.born, watch.now());
        clearTimeout(slot.timer);
        return pump();
      }
      if (data.last) {
        slot.worker.terminate();
        slots.splice(slots.indexOf(slot), 1);
      }
      finish(slot, data.error ? null : { value: data.value, ms: data.ms, worker: slot.id, start: data.start, sent: slot.job?.sent ?? 0, spans: data.spans });
    };
    return slot;
  }
  function pump() {
    if (dead) return;
    queue.sort((a, b) => a.priority - b.priority || a.order - b.order);
    while (queue.length) {
      const idle = slots.filter(s => s.ready && !s.job);
      if (!idle.length) {
        const booting = slots.filter(s => !s.ready).length;
        if (slots.length < size && booting < queue.length) { if (!open()) return; continue; }
        return;
      }
      const job = queue.shift()!;
      // Prefer a worker that already holds this job's shared inputs.
      const slot = (job.lane && idle.find(s => s.lanes.has(job.lane!))) || idle.find(s => !s.lanes.size) || idle[0];
      // Shared inputs cross to each worker once.
      const shared = job.lane && !slot.lanes.has(job.lane) ? job.shared : undefined;
      if (job.lane) slot.lanes.add(job.lane);
      slot.job = job;
      slot.timer = expire(slot, jobMs);
      job.sent = watch?.now() ?? 0;
      try { slot.worker.postMessage({ kind: job.kind, input: job.input, shared, trace: !!watch }, job.transfer); }
      catch { finish(slot, null); return; }
    }
  }
  function close() {
    dead = true;
    for (const job of queue.splice(0)) job.resolve(null);
    for (const slot of slots.splice(0)) {
      clearTimeout(slot.timer);
      slot.worker.terminate();
      slot.job?.resolve(null);
      slot.job = undefined;
    }
  }
  signal.addEventListener("abort", close, { once: true });

  return {
    size,
    // Start workers ahead of the first job.
    warm(count = size) { for (let i = slots.length; i < Math.min(count, size) && !dead; i++) open(); },
    run<T>(kind: string, input: unknown, { priority = 5, transfer = [] as Transferable[], lane = undefined as string | undefined, name = kind,
                                               shared = undefined as unknown } = {}) {
      return new Promise<JobResult<T> | null>(resolve => {
        if (dead) return resolve(null);
        queue.push({ name, kind, input, transfer, priority, lane, shared, sent: 0, order: order++, resolve: resolve as Job["resolve"] });
        pump();
      });
    },
    // Move a queued job forward once the page is waiting on it.
    hurry(name: string) {
      for (const job of queue) if (job.name === name) job.priority = -1;
    },
    // Withdraw a job no worker has started. True if it was withdrawn.
    withdraw(name: string) {
      const i = queue.findIndex(job => job.name === name);
      if (i < 0) return false;
      queue.splice(i, 1)[0].resolve(null);
      return true;
    },
    get alive() { return !dead; },
    close,
  };
}
