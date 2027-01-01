import { readFileSync, statSync } from "node:fs";
import { compact, fullSize, landscapeScans, roadScans } from "@/components/flagstaff/assets";
import { sceneURL } from "@/components/flagstaff/loading";
import { meters } from "@/components/flagstaff/course";
import { sample } from "./course-sample";
import elevation from "../public/flagstaff/elevation.json";
import Drive from "./drive";
import { pageMetadata } from "./social";

export const metadata = pageMetadata(
  "/",
  "Flagstaff Road · Boulder, Colorado",
  "Drive a pearl white B5 A4 through the switchbacks of Flagstaff Road from Gregory Canyon above Boulder, Colorado, to the Walker Ranch Loop trailhead.",
);

const car = ["/b5/rebuilt.glb", "/b5/upholstery.webp"];
const landscape = [
  "sky.webp", "probe.webp", "rocks.glb", "forest/trees.bin", "boulder.bin", "elevation.json", "route.json", "signs.json", "stars.bin",
  ...elevation.grids.map((grid) => grid.packed),
];
// Only the earlier trees (`?trees=0`) fetch the bough atlas, on demand.
const images = [...landscapeScans, ...roadScans].filter(image => image.file !== "bough");

// A single build-time inventory drives both the preload hints and the
// meter. Sizes are the response body bytes, independent of HTTP compression.
function bytes(paths: string[]) {
  return Object.fromEntries(paths.map(url => [url, statSync(process.cwd() + "/public" + url).size]));
}
const sizes = {
  shared: bytes([
    ...car, ...["relief.webp", ...landscape].map(name => "/flagstaff/" + name),
    ...images.filter(image => !image.small).map(image => image.full),
  ]),
  desktop: bytes(images.filter(image => image.small).map(image => image.full)),
  mobile: bytes(images.flatMap(image => image.small ? [image.small] : [])),
  scan: bytes(["/b5/assemblies.glb", "/b5/quattro.glb"]),
};
// Start before hydration, and expose the same meter to a replacement canvas
// after WebGL context loss. Each attempt gets its own DOM and observers.
const meter = `((script) => {
  script.startMeter = () => {
    ${readFileSync("app/asset-meter.js", "utf8")}
    ;${readFileSync("app/smooth-meter.js", "utf8")}
  };
  script.startMeter();
})(document.currentScript);`;

// Sample the playable stretch on the server so the first paint has the
// switchbacks without sending the full survey through React.
function coursePath() {
  const segments = 800;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const { x, z } = sample(meters(100 * i / segments));
    return Math.round(x) + " " + Math.round(z);
  });
}
const loading = { points: coursePath() };

export default function Flagstaff() {
  return (
    <>
      <link rel="preload" as="image" href={sceneURL("/flagstaff/relief.webp")} fetchPriority="high" />
      {car.map(path => (
        <link key={path} rel="preload" as="fetch" href={sceneURL(path)} crossOrigin="anonymous" />
      ))}
      {/* Give the largest elevation grid a head start on the other terrain files. */}
      {landscape.map((name) => (
        <link
          key={name}
          rel="preload"
          as="fetch"
          fetchPriority={name === elevation.grids[0].packed ? "auto" : "low"}
          crossOrigin="anonymous"
          href={sceneURL("/flagstaff/" + name)}
        />
      ))}
      {images.map(({ full, small }) => (
        <link
          key={full}
          rel="preload"
          as="fetch"
          fetchPriority="low"
          crossOrigin="anonymous"
          href={sceneURL(full)}
          media={small ? fullSize : undefined}
        />
      ))}
      {images.map(
        ({ small }) =>
          small && (
            <link
              key={small}
              rel="preload"
              as="fetch"
              fetchPriority="low"
              crossOrigin="anonymous"
              href={sceneURL(small)}
              media={compact}
            />
          ),
      )}
      <Drive loading={loading} />
      <script
        id="scene-meter"
        data-sizes={JSON.stringify(sizes)}
        data-compact={compact}
        dangerouslySetInnerHTML={{ __html: meter }}
      />
    </>
  );
}
