import { readFileSync } from "node:fs";
import { alignment } from "@/components/flagstaff/survey";

// Both the loading map and direct showroom links use the driving survey.
// Keep the full route on the server for these single-position lookups.
export const { sample } = alignment(JSON.parse(readFileSync("public/flagstaff/route.json", "utf8")));
