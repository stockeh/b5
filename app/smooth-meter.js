// Takes over from asset-meter.js unless `?smooth=0`, `?gfx=1` or `?gfx=0`.
// One bar covers the whole start: transfer, decoding, scene construction,
// shader compilation and warmup. Each task owns a share of the bar in
// proportion to its typical cost (components/flagstaff/smooth-loading.ts).
(() => {
  const query = new URLSearchParams(location.search);
  const gfx = query.get("gfx");
  if (query.get("smooth") === "0" || gfx === "0" || gfx === "1") return;
  const root = document.querySelector("[data-scene-loader]");
  if (!root || !root.meter) return;
  const { mobile } = root.meter;
  root.meter.stop();
  const inventory = JSON.parse(script.dataset.sizes);
  const files = {
    ...inventory.shared,
    ...(mobile ? inventory.mobile : inventory.desktop),
    ...(query.get("model") === "scan" ? inventory.scan : {}),
  };
  let total = Object.values(files).reduce((a, b) => a + b, 0);
  const loaded = new Map();
  const [route, trace] = root.querySelectorAll("polyline");
  trace.points.clear();
  const marker = root.querySelector("g");
  const label = root.querySelector("[data-label]");
  const value = root.querySelector("[data-value]");
  const bar = root.querySelector("[data-fill]");
  const detail = root.querySelector("[data-detail]");
  const mb = bytes => (bytes / 1e6).toFixed(1);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.setAttribute("data-smooth", "");
  root.setAttribute("aria-label", "Loading Flagstaff Road");

  // Shares are milliseconds on a fast desktop. Before the viewer starts
  // only the transfer is known, so reserve the usual cost of the rest.
  const transferShare = 400;
  let tasks = [];
  let planned = 4860;
  let received = 0, frame = 0, index = -1, shown = 0, finished = false, stopped = false;
  let title = "Downloading the mountain", note = "";
  let pace = 1, glide = null, glideFrom = 0, glideTo = 0, glideMs = 1, glideAt = 0;

  // Ease out inside a running task. The estimate never reaches the end
  // of that task's share; only real completion does.
  const reach = .95;
  // Nearly linear up to the expected time, then easing out.
  const ease = t => t < .8 ? t : 1 - .2 * Math.exp(-(t - .8) * 5);

  // `at` projects the estimate forward for the compositor glide.
  function measure(at) {
    let done = transferShare * (total > 0 ? received / total : 1), span = 0;
    // Jobs started together share one main thread. Credit the time since
    // the latest completion once, up to what those jobs still owe.
    let owed = 0, since = 0;
    for (const task of tasks) {
      done += task.cost * task.part;
      // Cold shader compiles vary widely on phones. The viewer reports
      // actual groups, so the estimate cannot race past them and sit still.
      if (mobile && task.id === "shaders") continue;
      if (task.started && task.part < 1) {
        owed += task.cost * (1 - task.part);
        since = Math.max(since, task.started, task.marked || 0);
      }
    }
    if (owed > 0) {
      span = owed * pace;
      done += owed * reach * ease(Math.max(0, at - Math.max(since, latest)) / span);
    }
    return { share: Math.min(done / (transferShare + planned), .995), span };
  }

  function glided(now) {
    if (!glide) return shown;
    const t = Math.min(1, (now - glideAt) / glideMs);
    return glideFrom + (glideTo - glideFrom) * t;
  }

  // The compositor keeps this transform moving while the main thread is
  // busy inside one long build step.
  function move(now, from, to, ms) {
    if (glide) glide.cancel();
    glide = null;
    bar.style.transform = "scaleX(" + from + ")";
    if (calm || !bar.animate || to - from < .002 || ms <= 0) return;
    glideFrom = from; glideTo = to; glideMs = ms; glideAt = now;
    glide = bar.animate([{ transform: "scaleX(" + from + ")" }, { transform: "scaleX(" + to + ")" }],
      { duration: ms, easing: "linear", fill: "forwards" });
  }

  function paint(replan) {
    const now = performance.now();
    const m = finished ? { share: 1, span: 0 } : measure(now);
    // Never step back, even when an optional file is dropped.
    shown = Math.max(shown, m.share, Math.min(glided(now), finished ? 1 : .995));
    if (finished) move(now, 1, 1, 0);
    else if (replan || (glide ? now - glideAt > glideMs || m.share > glided(now) + .01 : m.span > 0) || (!glide && m.span === 0)) {
      const ms = Math.max(300, m.span * 1.1);
      move(now, shown, Math.max(shown, measure(now + ms).share), ms);
    }
    const next = Math.floor(shown * (route.points.length - 1));
    if (next > index) {
      for (let i = index + 1; i <= next; i++) trace.points.appendItem(route.points.getItem(i));
      index = next;
      const point = route.points.getItem(index);
      marker.setAttribute("transform", "translate(" + point.x + " " + point.y + ")");
    }
    const percent = finished ? 100 : Math.min(99, Math.floor(100 * shown));
    const text = finished ? "Ready" : title;
    const sub = finished ? " " : note || (received < total ? mb(received) + " / " + mb(total) + " MB" : mb(total) + " MB received");
    if (label.textContent !== text) label.textContent = text;
    if (value.textContent !== percent + "%") value.textContent = percent + "%";
    if (detail && detail.textContent !== sub) detail.textContent = sub;
    if (root.getAttribute("aria-valuenow") !== String(percent)) root.setAttribute("aria-valuenow", percent);
    const spoken = text + ", " + percent + "%";
    if (root.getAttribute("aria-valuetext") !== spoken) root.setAttribute("aria-valuetext", spoken);
  }

  function loop() {
    frame = 0;
    if (stopped || finished) return;
    paint(false);
    frame = requestAnimationFrame(loop);
  }
  const wake = () => { if (!frame && !stopped && !finished) frame = requestAnimationFrame(loop); };

  function bytes(path, count = files[path]) {
    const previous = loaded.get(path) ?? 0;
    if (!files[path] || count <= previous) return;
    const current = Math.min(count, files[path]);
    loaded.set(path, current);
    received += current - previous;
    wake();
  }
  const observer = typeof PerformanceObserver === "undefined" ? null : new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (!entry.decodedBodySize || entry.responseStatus >= 400) continue;
      const url = new URL(entry.name);
      if (url.origin === location.origin) bytes(url.pathname, entry.decodedBodySize);
    }
  });
  try { observer?.observe({ type: "resource", buffered: true }); } catch { /* Stream counts still work. */ }

  let spent = 0, expected = 0, begun = 0, latest = 0;
  const find = id => tasks.find(task => task.id === id);
  function show(task) {
    if (task) { title = task.title; note = task.note; }
  }

  root.meter = {
    mobile, bytes,
    omit(path) {
      if (!files[path]) return;
      total -= files[path];
      received -= loaded.get(path) ?? 0;
      delete files[path];
      wake();
    },
    stage(text) { title = text; note = ""; paint(true); wake(); },
    plan(list) {
      tasks = list.map(([id, cost, title, note]) => ({ id, cost, title, note, part: 0, started: 0 }));
      planned = tasks.reduce((a, task) => a + task.cost, 0);
      paint(true); wake();
    },
    step(id) {
      const task = find(id);
      if (!task || task.part >= 1) return;
      if (!task.started) task.started = performance.now();
      if (!begun) begun = task.started;
      show(task);
      paint(true); wake();
    },
    work(id, part, text) {
      const task = find(id);
      if (!task || task.part >= 1) return;
      if (part > task.part + .02) { task.part = Math.min(part, .99); task.marked = performance.now(); }
      if (text) { task.note = text; if (title === task.title) note = text; }
      wake();
    },
    done(id) {
      const task = find(id);
      if (!task || task.part >= 1) return;
      task.part = 1;
      latest = performance.now();
      // Learn how this device compares with the reference costs.
      if (task.started) {
        expected += task.cost;
        spent = performance.now() - begun;
        if (expected > 150) pace = Math.min(6, Math.max(.5, spent / expected));
      }
      let open;
      for (const other of tasks) if (other.started && other.part < 1 && (!open || other.cost > open.cost)) open = other;
      if (open) show(open);
      paint(true); wake();
    },
    finish() {
      finished = true;
      cancelAnimationFrame(frame); frame = 0;
      paint(true);
    },
    stop() {
      stopped = true;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      if (glide) { bar.style.transform = "scaleX(" + shown + ")"; glide.cancel(); glide = null; }
    },
  };
  paint(true);
  wake();
})();
