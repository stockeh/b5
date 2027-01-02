// Imported first by the worker. Feature switches read location.search
// when their modules load, so give the worker the page's query string.
const scope = globalThis as unknown as { name?: string; location?: Location };
export let envReady = false;
if (typeof document === "undefined" && typeof scope.name === "string" && scope.name.startsWith("r5?") && scope.location) {
  const real = scope.location, search = scope.name.slice(3);
  const view = { href: real.href, origin: real.origin, protocol: real.protocol, host: real.host,
    hostname: real.hostname, port: real.port, pathname: real.pathname, hash: real.hash, search,
    toString: () => real.href };
  try {
    Object.defineProperty(scope, "location", { value: view, configurable: true });
    envReady = location.search === search;
  } catch { /* The pool falls back to the main thread. */ }
}
