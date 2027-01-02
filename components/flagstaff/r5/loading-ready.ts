// Hand-off between the background bakes and the layers that use them.
// No imports, so any layer can ask without pulling in the loader.
// Every lookup misses when no loader is running for that session.

export interface Prepared {
  // Resolves to null when the bake failed; the caller then bakes itself.
  take<T>(name: string): Promise<T | null> | undefined;
  settle(name: string): Promise<void> | undefined;
  peek<T>(name: string): T | undefined;
}

export interface EarlyRelief { bytes: Uint8Array; grids: unknown[]; exposure: Uint8Array }

const sessions = new WeakMap<object, Prepared>();

let active = 0;
export const loadingActive = () => active > 0;

export function openSession(signal: AbortSignal, session: Prepared) {
  sessions.set(signal, session);
  active++;
  signal.addEventListener("abort", () => closeSession(signal), { once: true });
}
export function closeSession(signal: AbortSignal) { if (sessions.delete(signal)) active--; }
export const sessionOf = (signal?: AbortSignal) => signal ? sessions.get(signal) : undefined;

export function prepared<T>(signal: AbortSignal | undefined, name: string): Promise<T | null> | undefined {
  return sessionOf(signal)?.take<T>(name);
}
export function preparedNow<T>(signal: AbortSignal | undefined, name: string): T | undefined {
  return sessionOf(signal)?.peek<T>(name);
}
// Waits for a bake that a synchronous caller will then peek at.
export const settle = (signal: AbortSignal | undefined, name: string) => sessionOf(signal)?.settle(name);
