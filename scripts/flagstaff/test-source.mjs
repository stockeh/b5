// Load the actual WebGL and simulation modules in Node 26. Match the
// extensionless TypeScript and JSON imports supported by the app bundler.
import { registerHooks } from "node:module";

const repo = new URL("../../", import.meta.url);
const src = new URL("components/flagstaff/", repo);
const b5 = new URL("cars/1998b5a4/app/b5/", repo);
const internal = url => url?.startsWith(src.href) || url?.startsWith(b5.href);
export const root = new URL("public/", repo);

registerHooks({
  resolve(name, context, next) {
    const local = internal(context.parentURL);
    // Match next.config.ts even when the standalone car has its own copy
    // of Three. Otherwise paintB5's Mesh checks skip the entire test car.
    if (local && (name === "three" || name.startsWith("three/addons/")))
      return next(name, { ...context, parentURL: import.meta.url });
    if (local && name.startsWith("@/")) name = new URL(name.slice(2) + ".ts", repo).href;
    if (local && /^\.\.?\/(?:(?:bush|glass|shifting|r5)\/)?[\w-]+$/.test(name)) name += ".ts";
    const result = next(name, context);
    if (local && result.url.endsWith(".json"))
      return { ...result, importAttributes: { type: "json" } };
    return internal(result.url) && result.url.endsWith(".ts")
      ? { ...result, format: "module-typescript" }
      : result;
  },
});

export function source(name) {
  return import(new URL(name + ".ts", src));
}
