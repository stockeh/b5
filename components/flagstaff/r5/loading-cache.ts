// Persistent store for generated data that is costly to rebuild.
// Every operation fails soft: without storage the caller just rebuilds.

const DB = "flagstaff-r5-loading", STORE = "bakes";
interface Entry { key: string; build: string; value: unknown; at: number }

let opening: Promise<IDBDatabase | null> | undefined;
function open() {
  return opening ??= new Promise<IDBDatabase | null>(resolve => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "key" });
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); opening = undefined; };
        resolve(request.result);
      };
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

function ask<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>) {
  return open().then(db => db && new Promise<T | null>(resolve => {
    try {
      const tx = db.transaction(STORE, mode), request = act(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => resolve(null);
    } catch { resolve(null); }
  }));
}

// Storage can hang in some private modes. Never hold startup for it.
export async function recall<T>(key: string, build: string, limitMs = 1500): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), limitMs); });
  const entry = await Promise.race([ask<Entry | undefined>("readonly", s => s.get(key)), late]);
  clearTimeout(timer);
  return entry && entry.build === build ? entry.value as T : null;
}

export async function keep(key: string, build: string, value: unknown) {
  return (await ask("readwrite", s => s.put({ key, build, value, at: Date.now() } satisfies Entry))) !== null;
}

// Two independent 32-bit lanes per pass over the exact inputs, plus a
// second pair folded in every block, give a 128-bit key.
export function digest() {
  let a = 0x811c9dc5 | 0, b = 0x9e3779b9 | 0, c = 0x85ebca6b | 0, d = 0x27d4eb2f | 0;
  const fold = () => {
    c = Math.imul(c ^ a ^ (c >>> 15), 0x2c1b3c6d); d = Math.imul(d ^ b ^ (d >>> 13), 0x297a2d39);
    a = Math.imul(a ^ d, 0x85ebca6b); b = Math.imul(b ^ c, 0xc2b2ae35);
  };
  const word = (w: number) => { a = Math.imul(a ^ w, 0x01000193); b = Math.imul((b + w) | 0, 0x5bd1e995) ^ (b >>> 15); };
  const api = {
    view(v: ArrayBufferView | null | undefined) {
      if (!v) { word(-1); fold(); return api; }
      word(v.byteLength);
      const n = v.byteLength >> 2;
      const words = v.byteOffset % 4 ? new Uint32Array(new Uint8Array(v.buffer, v.byteOffset, n * 4).slice().buffer)
        : new Uint32Array(v.buffer, v.byteOffset, n);
      let x = a, y = b;
      for (let i = 0; i < n;) {
        const end = Math.min(n, i + 256);
        for (; i < end; i++) {
          const w = words[i];
          x = Math.imul(x ^ w, 0x01000193);
          y = (Math.imul(y ^ w, 0x5bd1e995) + (y >>> 13)) | 0;
        }
        a = x; b = y; fold(); x = a; y = b;
      }
      const tail = new Uint8Array(v.buffer, v.byteOffset + n * 4, v.byteLength - n * 4);
      for (let i = 0; i < tail.length; i++) word(tail[i]);
      fold();
      return api;
    },
    text(s: string) { word(s.length); for (let i = 0; i < s.length; i++) word(s.charCodeAt(i)); fold(); return api; },
    numbers(list: ArrayLike<number>) { return api.view(Float64Array.from(list)); },
    end() {
      fold(); fold();
      return [a, b, c, d].map(x => (x >>> 0).toString(36)).join(".");
    },
  };
  return api;
}
