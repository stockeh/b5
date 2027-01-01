// Inlined after the server-rendered route so preloads can move the marker
// even while the browser is still fetching React and the WebGL viewer.
(() => {
  const root = document.querySelector("[data-scene-loader]");
  if (!root) return;
  const { sizes, compact } = script.dataset;
  const mobile = matchMedia(compact).matches;
  const scan = new URLSearchParams(location.search).get("model") === "scan";
  const inventory = JSON.parse(sizes);
  const files = {
    ...inventory.shared,
    ...(mobile ? inventory.mobile : inventory.desktop),
    ...(scan ? inventory.scan : {}),
  };
  let total = Object.values(files).reduce((a, b) => a + b, 0);
  const loaded = new Map();
  const [route, trace] = root.querySelectorAll("polyline");
  trace.points.clear();
  const marker = root.querySelector("g");
  const label = root.querySelector("[data-label]");
  const value = root.querySelector("[data-value]");
  const bar = root.querySelector("[data-fill]");
  const mb = bytes => (bytes / 1e6).toFixed(1);
  let received = 0, frame = 0, index = -1, stage = "Preparing scene";

  function paint() {
    frame = 0;
    const fraction = received / total;
    const next = Math.floor(fraction * (route.points.length - 1));
    if (next !== index) {
      for (let i = index + 1; i <= next; i++) trace.points.appendItem(route.points.getItem(i));
      index = next;
      const point = route.points.getItem(index);
      marker.setAttribute("transform", "translate(" + point.x + " " + point.y + ")");
    }
    const percent = Math.floor(100 * fraction);
    bar.style.transform = "scaleX(" + fraction + ")";
    root.setAttribute("aria-valuenow", percent);
    if (received === total) {
      // There is no honest percentage for the GPU work after the transfer.
      label.textContent = mb(total) + " MB loaded";
      value.textContent = stage;
      root.setAttribute("aria-valuetext", label.textContent + ", " + stage);
    } else {
      label.textContent = mb(received) + " / " + mb(total) + " MB";
      value.textContent = percent + "%";
    }
  }

  // Preload timing and the stream reader can see the same response. Count
  // only the largest byte offset seen for a file, regardless of event order.
  function bytes(path, count = files[path]) {
    const previous = loaded.get(path) ?? 0;
    if (!files[path] || count <= previous) return;
    const current = Math.min(count, files[path]);
    loaded.set(path, current);
    received += current - previous;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  const observer = typeof PerformanceObserver === "undefined" ? null : new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (!entry.decodedBodySize || entry.responseStatus >= 400) continue;
      const url = new URL(entry.name);
      if (url.origin === location.origin) bytes(url.pathname, entry.decodedBodySize);
    }
  });
  try { observer?.observe({ type: "resource", buffered: true }); } catch { /* Stream counts still work. */ }
  root.meter = {
    mobile, bytes,
    omit(path) {
      if (!files[path]) return;
      // The relief behind the trace is optional. Don't claim it arrived.
      total -= files[path];
      received -= loaded.get(path) ?? 0;
      delete files[path];
      if (!frame) frame = requestAnimationFrame(paint);
    },
    stage(text) {
      stage = text;
      if (!frame) frame = requestAnimationFrame(paint);
    },
    stop() {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    },
  };
  paint();
})();
