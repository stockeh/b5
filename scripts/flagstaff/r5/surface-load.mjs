import { registerHooks, createRequire } from "node:module";

// Loads the surface module in Node without the shared test loader.
const src = new URL("../../../components/flagstaff/", import.meta.url);
registerHooks({
  resolve(name, context, next) {
    const local = context.parentURL?.startsWith(src.href);
    if (local && /^\.\.?\//.test(name) && !/\.\w+$/.test(name)) name += ".ts";
    const r = next(name, context);
    return r.url.startsWith(src.href) && r.url.endsWith(".ts") ? { ...r, format: "module-typescript" } : r;
  },
});
export const load = () => import(new URL("r5/surface.ts", src));
export const sharp = () => { const require = createRequire(import.meta.url); return createRequire(require.resolve("next/package.json"))("sharp"); };
