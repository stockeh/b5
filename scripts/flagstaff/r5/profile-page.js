// In-page half of profile-trace.mjs. Records WebGL calls, nested spans
// for every frame operation and per-object draw submission.
(() => {
  const cfg = window.__profileConfig || {};
  let seed = 0x2f6e2b1;
  Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const now = performance.now.bind(performance);
  const proto = WebGL2RenderingContext.prototype;
  const native = {};
  for (const k of Object.getOwnPropertyNames(proto)) if (typeof Object.getOwnPropertyDescriptor(proto, k).value === "function" && k !== "constructor") native[k] = proto[k];

  const CATS = ["draw", "uniform", "program", "texture", "vao", "buffer", "upload", "target", "state", "query", "create", "other"];
  const catOf = (k) => {
    if (/^(multi)?[dD]raw(Elements|Arrays|Range)/.test(k)) return 0;
    if (k.startsWith("uniform")) return 1;
    if (k === "useProgram") return 2;
    if (k === "bindTexture" || k === "activeTexture" || k === "bindSampler" || k.startsWith("texParameter")) return 3;
    if (k === "bindVertexArray" || k.includes("VertexAttrib") || k === "vertexAttribDivisor") return 4;
    if (k.startsWith("bindBuffer")) return 5;
    if (/^(bufferData|bufferSubData|copyBufferSubData|texImage|texSubImage|texStorage|compressedTex|generateMipmap|pixelStorei)/.test(k)) return 6;
    if (/^(bindFramebuffer|bindRenderbuffer|viewport|scissor|clear|blitFramebuffer|framebuffer|renderbuffer|drawBuffers|readBuffer|invalidate|copyTex)/.test(k)) return 7;
    if (/^(enable|disable|blend|depth|cullFace|frontFace|colorMask|stencil|polygonOffset|lineWidth|sampleCoverage)/.test(k)) return 8;
    if (/^(get|is|readPixels|checkFramebuffer|clientWaitSync|fenceSync|finish|flush)/.test(k)) return 9;
    if (/^(create|delete|shaderSource|compileShader|linkProgram|attachShader|bindAttribLocation)/.test(k)) return 10;
    return 11;
  };

  const P = (window.__prof = {
    CATS, native, skip: !!cfg.skip, count: false, trace: false, detail: false, log: false,
    totals: new Float64Array(CATS.length), perCall: {}, bytes: { buffer: 0, texture: 0, uniform: 0 }, tris: 0,
    spans: [], stack: [], draws: [], redundant: {}, uniformsByName: {}, uniformsByObject: {},
    events: [], layers: [], names: new Map(), owners: new Map(),
  });

  // ---- WebGL interception ----
  const skippable = new Set(["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements", "blitFramebuffer", "clear", "clearBufferfv", "clearBufferfi", "clearBufferiv", "clearBufferuiv", "generateMipmap", "copyTexSubImage2D", "copyTexSubImage3D", "copyTexImage2D"]);
  const uniformNames = new WeakMap(), uniformValues = new WeakMap();
  const lastState = new Map();
  let unit = 0; const boundTex = new Map(); let boundFb = null, boundProg = null, boundVao = null;
  const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

  function same(prev, a, from) {
    if (!prev) return false;
    let j = 0;
    for (let i = from; i < a.length; i++) {
      const v = a[i];
      if (v && typeof v === "object") { for (let k = 0; k < v.length; k++) if (prev[j++] !== v[k]) return false; }
      else if (prev[j++] !== v) return false;
    }
    return j === prev.length;
  }
  function snap(a, from) {
    const out = [];
    for (let i = from; i < a.length; i++) { const v = a[i]; if (v && typeof v === "object") for (let k = 0; k < v.length; k++) out.push(v[k]); else out.push(v); }
    return out;
  }
  function viewBytes(v, off = 0, len = 0) {
    if (!v) return 0;
    if (ArrayBuffer.isView(v)) return (len || v.length - off) * (v.BYTES_PER_ELEMENT || 1);
    if (v.width) return v.width * v.height * 4;
    return v.byteLength || 0;
  }
  const owner = () => P.uploading || (P.current ? P.label(P.current) : P.stack.length ? P.stack[P.stack.length - 1].name : "(outside)");

  function record(k, c, a) {
    P.totals[c]++;
    if (!P.detail) return;
    bump(P.perCall, k);
    if (c === 0) {
      const n = k.startsWith("drawElements") ? a[1] : a[2];
      const inst = k.endsWith("Instanced") ? a[a.length - 1] : 1;
      P.tris += (a[0] === 4 ? n / 3 : 0) * inst;
      if (!n || !inst) bump(P.redundant, "empty draw");
    } else if (c === 1) {
      const loc = a[0];
      const from = k.startsWith("uniformMatrix") ? 2 : 1;
      const name = (loc && uniformNames.get(loc)) || "?";
      bump(P.uniformsByName, name);
      bump(P.uniformsByObject, owner());
      const v = a[from];
      P.bytes.uniform += 4 * (v && typeof v === "object" ? v.length : a.length - from);
      if (loc) {
        if (same(uniformValues.get(loc), a, from)) { bump(P.redundant, "uniform (same value)"); bump(P.sameUniforms ||= {}, name); }
        else uniformValues.set(loc, snap(a, from));
      }
    } else if (c === 2) { if (a[0] === boundProg) bump(P.redundant, "useProgram"); boundProg = a[0]; }
    else if (k === "activeTexture") { if (unit === a[0] - 0x84c0) bump(P.redundant, k); unit = a[0] - 0x84c0; }
    else if (k === "bindTexture") { const key = unit * 65536 + a[0]; if (boundTex.has(key) && boundTex.get(key) === a[1]) bump(P.redundant, k); boundTex.set(key, a[1]); }
    else if (k === "bindVertexArray") { if (a[0] === boundVao) bump(P.redundant, k); boundVao = a[0]; }
    else if (k === "bindFramebuffer") { if (a[0] !== 0x8ca8) { if (a[1] === boundFb) bump(P.redundant, k); boundFb = a[1]; } }
    else if (c === 6) {
      let b = 0, kind = "texture";
      if (k === "bufferSubData") { b = viewBytes(a[2], a[3], a[4]); kind = "buffer"; }
      else if (k === "bufferData") { b = typeof a[1] === "number" ? a[1] : viewBytes(a[1], a[3], a[4]); kind = "buffer"; }
      else if (/^tex(Sub)?Image/.test(k)) { const v = a.find((x) => x && typeof x === "object"); b = viewBytes(v); }
      if (b) { P.bytes[kind] += b; bump(P.uploadBy ||= {}, k + " " + owner(), b); bump(P.uploadN ||= {}, k + " " + owner()); }
    } else if (c === 8 || k === "viewport" || k === "scissor") {
      let key = k, val = a.join(",");
      if (k === "enable" || k === "disable") { key = "cap" + a[0]; val = k; }
      else if (k === "clearBufferfv" || k.startsWith("clear")) key = null;
      if (key) { if (lastState.get(key) === val) bump(P.redundant, "state " + (key.startsWith("cap") ? "enable/disable" : k)); lastState.set(key, val); }
    }
    if (c === 9 || c === 10) bump(P.rare ||= {}, k + " @ " + owner());
  }

  // Fast path when not counting: draws are dropped on software GL, all else passes through.
  const wrapped = {};
  for (const k of Object.keys(native)) {
    const f = native[k], c = catOf(k), drop = skippable.has(k);
    wrapped[k] = function (...a) {
      if (P.count) record(k, c, a);
      if (drop && P.skip) return;
      const r = f.apply(this, a);
      if (k === "getUniformLocation" && r) uniformNames.set(r, a[1].replace(/\[0\]$/, ""));
      return r;
    };
  }
  const fast = {};
  for (const k of skippable) if (native[k]) fast[k] = function () {};
  fast.getUniformLocation = function (p, n) { const r = native.getUniformLocation.call(this, p, n); if (r) uniformNames.set(r, n.replace(/\[0\]$/, "")); return r; };
  fast.getExtension = function (n) {
    if (cfg.noBptc && n === "EXT_texture_compression_bptc") return null;
    const e = native.getExtension.call(this, n);
    if (e && n === "WEBGL_multi_draw" && !e.__w) {
      e.__w = 1;
      for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(e))) if (k.startsWith("multiDraw")) {
        const f = e[k];
        e[k] = function (...a) {
          if (P.count) {
            P.totals[0]++;
            if (P.detail) {
              bump(P.perCall, k);
              if (k === "multiDrawElementsWEBGL") { bump(P.perCall, "(ranges inside multi-draws)", a[6]); for (let i = 0; i < a[6]; i++) P.tris += a[1][a[2] + i] / 3; }
            }
          }
          if (!P.skip) return f.apply(this, a);
        };
      }
    }
    return e;
  };
  wrapped.getExtension = fast.getExtension;
  P.mode = (m) => {
    P.count = m !== "off"; P.detail = m === "detail";
    for (const k of Object.keys(native)) proto[k] = P.count ? wrapped[k] : (fast[k] && (P.skip || !skippable.has(k))) ? fast[k] : native[k];
  };
  P.mode("off");
  P.reset = () => {
    P.totals.fill(0); P.perCall = {}; P.bytes = { buffer: 0, texture: 0, uniform: 0 }; P.tris = 0;
    P.spans = []; P.stack = []; P.draws = []; P.redundant = {}; P.uniformsByName = {}; P.uniformsByObject = {};
    P.sameUniforms = {}; P.uploadBy = {}; P.uploadN = {}; P.rare = {}; P.agg = {}; P.objAgg = {}; P.attrBy = {}; P.attrN = {};
  };
  P.reset();

  // ---- spans ----
  P.begin = (name) => {
    if (!P.trace) return null;
    const parent = P.stack[P.stack.length - 1];
    const s = { name, path: parent ? parent.path + "/" + name : name, d: P.stack.length, t: now(), c: P.totals.slice(), child: 0 };
    P.stack.push(s);
    if (P.log) P.spans.push(s);
    return s;
  };
  P.end = (s) => {
    if (!s) return;
    s.ms = now() - s.t;
    P.stack.pop();
    const parent = P.stack[P.stack.length - 1];
    if (parent) parent.child += s.ms;
    const a = (P.agg[s.path] ||= { ms: 0, self: 0, n: 0, max: 0, c: new Array(CATS.length).fill(0) });
    a.ms += s.ms; a.self += s.ms - s.child; a.n++; if (s.ms > a.max) a.max = s.ms;
    for (let i = 0; i < CATS.length; i++) { s.c[i] = P.totals[i] - s.c[i]; a.c[i] += s.c[i]; }
  };
  P.op = (name, fn) => {
    if (!P.trace) return fn();
    const s = P.begin(name);
    try { return fn(); } finally { P.end(s); }
  };
  P.wrap = (obj, key, name) => {
    const f = obj && obj[key];
    if (typeof f !== "function") return;
    obj[key] = function (...a) {
      if (!P.trace) return f.apply(this, a);
      const s = P.begin(name || key);
      try { return f.apply(this, a); } finally { P.end(s); }
    };
  };
  // Startup spans are recorded unconditionally and cheaply.
  P.mark = (name, t0) => { P.events.push({ name, t: t0, ms: now() - t0 }); };
  P.boot = (name, fn) => {
    const t0 = now();
    const r = fn();
    const sync = now() - t0;
    if (r && typeof r.then === "function") r.then(() => P.events.push({ name, t: t0, ms: now() - t0, sync }), () => {});
    else P.events.push({ name, t: t0, ms: sync, sync });
    return r;
  };

  // ---- object labels ----
  const labelCache = new WeakMap();
  P.group = (o) => {
    let g = o;
    while (g.parent && g.parent !== P.scene) g = g.parent;
    if (g === P.carRoot) return "car";
    return P.owners.get(g) || g.name || "scene";
  };
  P.label = (o) => {
    let l = labelCache.get(o);
    if (l) return l;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    let key = "";
    try { key = m && m.customProgramCacheKey ? String(m.customProgramCacheKey()) : ""; } catch { /* ignore */ }
    if (/onBeforeCompile|=>|function|\{/.test(key)) key = "";
    const nm = (o.name && !/^mesh_\d/.test(o.name) ? o.name : "") || (m && m.name) || (o.parent && o.parent.name) || key.slice(0, 40) || o.name || (m ? m.type : o.type);
    l = P.group(o) + ":" + nm;
    labelCache.set(o, l);
    return l;
  };

  const callers = new Map();
  function caller() {
    const lines = new Error().stack.split("\n").slice(2);
    for (const l of lines) {
      const m = /at (?:async )?([\w.$<>]+)? ?\(?http:\/\/[^/]+\/((?:components|cars)\/[^:]+):(\d+)/.exec(l);
      if (!m) continue;
      const file = m[2].replace(/^components\/flagstaff\//, "").replace(/^cars\/1998b5a4\/app\/b5\//, "car/").replace(/\.ts$/, "");
      if (file === "render-budget" || file === "display-filter" || file.startsWith("r5/profile")) continue;
      return file + (m[1] ? "." + m[1].replace(/^Object\./, "") : "");
    }
    return "three";
  }

  P.attach = (renderer) => {
    P.renderer = renderer;
    const render = renderer.render, direct = renderer.renderBufferDirect, shadow = renderer.shadowMap.render;
    let pass = null;
    renderer.render = function (root, cam) {
      if (!P.trace) return render.call(this, root, cam);
      let key = callers.get(cam);
      if (!key) callers.set(cam, (key = new Map()));
      const rt = renderer.getRenderTarget();
      const k2 = rt ? rt : "canvas";
      let name = key.get(k2);
      if (!name) key.set(k2, (name = caller()));
      if (root === P.scene && cam === P.world?.camera) name = "main scene";
      else if (!rt && name.startsWith("lighting")) name = "final composite";
      const prev = pass;
      pass = name;
      const s = P.begin("render " + name);
      s.rt = rt ? `${rt.width}x${rt.height}${rt.samples ? "x" + rt.samples : ""}` : "canvas";
      try { return render.call(this, root, cam); } finally { P.end(s); P.agg[s.path].rt = s.rt; pass = prev; }
    };
    renderer.shadowMap.render = function (lights, scene, cam) {
      if (!P.trace) return shadow.call(this, lights, scene, cam);
      const sm = renderer.shadowMap;
      if (!sm.enabled || (!sm.autoUpdate && !sm.needsUpdate) || !lights.length) return shadow.call(this, lights, scene, cam);
      const prev = pass; pass = "shadow";
      const s = P.begin("shadow map");
      try { return shadow.call(this, lights, scene, cam); } finally { P.end(s); pass = prev; }
    };
    renderer.renderBufferDirect = function (cam, scene, geometry, material, object, group) {
      if (!P.trace || !P.objects) return direct.call(this, cam, scene, geometry, material, object, group);
      const prev = P.current; P.current = object;
      const before = P.totals.slice();
      const t = now();
      direct.call(this, cam, scene, geometry, material, object, group);
      const ms = now() - t;
      P.current = prev;
      const label = P.label(object);
      const key = pass + "|" + label;
      const a = (P.objAgg[key] ||= { pass, label, group: P.group(object), ms: 0, n: 0, c: new Array(CATS.length).fill(0), mat: material.type, mats: new Set(), geos: new Set(), progs: new Set(), transparent: material.transparent, inst: object.isInstancedMesh ? object.count : 0, tris: 0 });
      a.ms += ms; a.n++;
      a.mats.add(material.id); a.geos.add(geometry.id);
      const prog = renderer.properties.get(material).currentProgram; if (prog) a.progs.add(prog.id);
      const cnt = Math.min(geometry.drawRange.count, group ? group.count : Infinity, geometry.index ? geometry.index.count : (geometry.attributes.position?.count || 0));
      a.tris += cnt / 3 * (object.isInstancedMesh ? object.count : geometry.isInstancedBufferGeometry ? Math.min(geometry.instanceCount, 1e6) : 1);
      for (let i = 0; i < CATS.length; i++) a.c[i] += P.totals[i] - before[i];
      if (P.log) P.draws.push({ t, ms, label, group: a.group, pass, calls: P.totals.reduce((x, y, i) => x + y - before[i], 0) });
    };
  };

  // Attribute scene roots to the layer that added them.
  P.layer = (name, fn) => {
    const scene = P.scene;
    if (!P.addHooked) {
      P.addHooked = true;
      const add = scene.add;
      scene.add = function (...objs) {
        for (const o of objs) if (!P.owners.has(o)) P.owners.set(o, P.building || ownerFromStack() || "scene");
        return add.apply(this, objs);
      };
    }
    const prev = P.building; P.building = name;
    let r;
    try { r = P.boot(name, fn); } finally { P.building = prev; }
    const tag = (l) => { if (l && typeof l === "object") P.names.set(l, name); };
    if (r && r.then) r.then(tag, () => {}); else tag(r);
    return r;
  };
  function ownerFromStack() {
    const st = new Error().stack;
    const map = [[/\/(forest|trees)/, "forest"], [/\/(terrain|landform)/, "terrain"], [/\/rocks/, "rocks"], [/\/(signs|roadside-signs|trailheads)/, "signs"],
      [/\/(verge|undergrowth|bush|shrub)/, "verge"], [/\/(road|pavement|tire)/, "road"], [/\/boulder/, "boulder"], [/\/sunlight/, "sunlight"],
      [/\/(lighting|clouds|stars|night|sky)/, "lighting"]];
    for (const [re, n] of map) if (re.test(st)) return n;
    return null;
  }

  // Name the attribute behind each buffer upload.
  P.watchUploads = (THREE) => {
    const owners = new Map();
    const scan = () => P.scene.traverse((o) => {
      if (!o.geometry) return;
      const l = P.label(o);
      const put = (a, n) => { if (a && !owners.has(a.data || a)) owners.set(a.data || a, l + "." + n); };
      put(o.instanceMatrix, "instanceMatrix"); put(o.instanceColor, "instanceColor"); put(o.geometry.index, "index");
      for (const [n, a] of Object.entries(o.geometry.attributes)) put(a, a.data ? "(interleaved)" : n);
    });
    for (const proto of [THREE.BufferAttribute.prototype, THREE.InterleavedBuffer.prototype]) {
      const d = Object.getOwnPropertyDescriptor(proto, "needsUpdate");
      Object.defineProperty(proto, "needsUpdate", { configurable: true, set(v) {
        if (v && P.detail) {
          if (!owners.has(this) && !this.__miss) { scan(); if (!owners.has(this)) this.__miss = 1; }
          let n = this.array.length, calls = 1;
          if (this.updateRanges.length) { n = 0; calls = this.updateRanges.length; for (const r of this.updateRanges) n += r.count; }
          const k = owners.get(this) || "(offscreen)";
          bump(P.attrBy ||= {}, k, n * this.array.BYTES_PER_ELEMENT); bump(P.attrN ||= {}, k, calls);
        }
        d.set.call(this, v);
      } });
    }
  };

  // ---- driving ----
  P.setup = (viewer) => {
    const { world, car } = P;
    P.viewer = viewer; P.scene = world.scene;
    let r = car; while (r.parent && r.parent !== world.scene) r = r.parent; P.carRoot = r;
    const scene = world.scene;
    const umw = scene.updateMatrixWorld;
    scene.updateMatrixWorld = function (force) {
      if (!P.trace) return umw.call(this, force);
      const s = P.begin("updateMatrixWorld");
      try { return umw.call(this, force); } finally { P.end(s); }
    };
    for (const layer of P.layers) {
      if (!layer.update) continue;
      const src = layer.update.toString();
      const name = P.names.get(layer) || (src.includes("reflect") ? "car bake + reflect" : src.slice(0, 30));
      P.wrap(layer, "update", "layer " + name);
    }
  };

  const controls = { throttle: 0, brake: 0, steer: 0, analogSteer: true, handbrake: false };
  P.place = (v) => {
    P.view = v;
    const d = P.viewer.drive;
    d.trip.setTime(v.minutes ?? 1007);
    d.place(v.m, v.parked ? 0 : v.speed ?? 14);
    P.world.windTime.value = 10;
    P.frame(0);
  };
  P.frame = (dt = 1 / 60) => {
    const v = P.view, d = P.viewer.drive, w = P.world;
    const t0 = now();
    const s = P.begin("frame");
    d.trip.tick(dt * 1000);
    if (!v.parked && dt > 0) {
      const st = d.state, speed = Math.hypot(st.vx, st.vz);
      const p = w.sample(Math.min(d.station + 6 + speed * 0.6, 11948));
      const tx = p.x - p.dz * 1.61 - st.x, tz = p.z + p.dx * 1.61 - st.z;
      let err = Math.atan2(tx, -tz) - st.yaw;
      err = Math.atan2(Math.sin(err), Math.cos(err));
      const target = v.speed ?? 14;
      controls.steer = Math.max(-1, Math.min(1, err * 3));
      controls.throttle = speed < target ? Math.min(1, (target - speed) * 0.5 + 0.2) : 0;
      controls.brake = speed > target + 3 ? 0.5 : 0;
      P.op("physics", () => d.advance(controls, dt, "casual"));
    }
    P.viewer.redraw("play", { fov: 60, driverFov: 48, minutes: d.trip.minutes, headlights: !!v.headlights }, dt, 0, 0, v.camera || "chase");
    P.end(s);
    return now() - t0;
  };
  P.run = (n, dt = 1 / 60) => { const out = []; for (let i = 0; i < n; i++) out.push(P.frame(dt)); return out; };
  P.stats = (a) => {
    const s = [...a].sort((x, y) => x - y), q = (f) => +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(3);
    return { mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3), p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
  };
})();
