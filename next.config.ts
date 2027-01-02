import type { NextConfig } from "next";
import { hash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";

// Files served from public/ normally revalidate on every trip. Give each
// scene download its own key so a changed scan doesn't expire the DEM,
// car or other maps. Keep ordinary file URLs revalidatable, including in dev.
const revisions: Record<string, string> = {};
if (process.env.NODE_ENV === "production") {
  const files = globSync([
    "flagstaff/materials/**/*.*", "flagstaff/r5/**/*.*", "flagstaff/terrain-*.{jpg,webp}", "flagstaff/forest/bough-atlas.webp",
    "flagstaff/elevation*.dem", "flagstaff/elevation.json", "flagstaff/route.json", "flagstaff/boulder.bin",
    "flagstaff/relief.webp", "flagstaff/sky.webp", "flagstaff/probe.webp", "flagstaff/forest/trees.bin",
    "flagstaff/rocks.glb", "flagstaff/stars.bin", "flagstaff/signs.json",
    "b5/rebuilt.glb", "b5/upholstery.webp", "b5/showroom*.webp",
  ], { cwd: "public" });
  for (const file of files.sort()) {
    revisions["/" + file.replaceAll("\\", "/")] = hash("sha256", readFileSync("public/" + file)).slice(0, 24);
  }
}

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_SCENE_REVISIONS: JSON.stringify(revisions),
    // Direct showroom visits do not need the landscape inventory.
    NEXT_PUBLIC_B5_REVISIONS: JSON.stringify(Object.fromEntries(
      Object.entries(revisions).filter(([path]) => path.startsWith("/b5/")),
    )),
  },
  // Keep test routes such as /crash out of the production build.
  pageExtensions: [
    "tsx", "ts", "jsx", "js",
    ...(process.env.NODE_ENV === "development" ? ["dev.tsx"] : []),
  ],
  // The standalone showroom has its own installation. Both renderers must
  // share Three's constructors when that project is also installed locally.
  turbopack: {
    resolveAlias: {
      three: "./node_modules/three/build/three.module.js",
      "three/addons/*": "./node_modules/three/examples/jsm/*",
    },
  },
  // The RL side project never ships with the app.
  outputFileTracingExcludes: { "*": ["rl/**"] },
  devIndicators: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  async headers() {
    return [
      // Only cache an exact file/revision match. An older tab requesting a
      // replaced file after a deploy must not cache new bytes under an old key.
      ...Object.entries(revisions).map(([source, value]) => ({
        source,
        has: [{ type: "query" as const, key: "v", value }],
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      })),
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
