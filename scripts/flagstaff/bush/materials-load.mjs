import { registerHooks, createRequire } from "node:module";

// Loads the generated shrub materials in Node.
const src = new URL("../../../components/flagstaff/", import.meta.url);
registerHooks({
  resolve(name, context, next) {
    const local = context.parentURL?.startsWith(src.href);
    if (local && /^\.\.?\//.test(name) && !/\.\w+$/.test(name)) name += ".ts";
    const r = next(name, context);
    return r.url.startsWith(src.href) && r.url.endsWith(".ts") ? { ...r, format: "module-typescript" } : r;
  },
});
export const load = name => import(new URL(`bush/${name}.ts`, src));
export const sharp = () => { const require = createRequire(import.meta.url); return createRequire(require.resolve("next/package.json"))("sharp"); };
