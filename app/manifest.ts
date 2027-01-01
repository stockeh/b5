import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Flagstaff Road",
    short_name: "Flagstaff",
    start_url: "/",
    display: "standalone",
    background_color: "#181818",
    theme_color: "#252820",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
