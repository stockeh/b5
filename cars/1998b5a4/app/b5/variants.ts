import * as THREE from "three";
import type { View } from "./assembly";
export const options = {
  Bonnet: "Hood and grille",
  Lights: "Headlights",
  Front: "Front bumper",
  Sills: "Side skirts",
  Rear: "Rear bumper",
  Tail: "Trunk",
  Mirrors: "Side mirrors",
  Rolling: "Wheels and brakes",
};
export type Part = keyof typeof options;
export const parts = Object.keys(options) as Part[];
export interface Build {
  scan: boolean;
  donor: Part[];
}
export function configuration(params: URLSearchParams): Build {
  return {
    scan: params.get("model") === "scan",
    donor:
      params.get("model") === "s4"
        ? parts
        : parts.filter((key) => params.get("parts")?.split(",").includes(key)),
  };
}
export function variants(car: THREE.Group, previous: THREE.Group) {
  function find(name: string) {
    const part = car.getObjectByName(name);
    if (!part) throw new Error("Missing B5 component " + name);
    return part;
  }
  const sets = parts.map((key) => ({
    key,
    own: find("A4" + key),
    s4: find("S4" + key),
  }));
  const hinge = new THREE.Group();
  hinge.position.set(-0.925, 0.929, 0);
  car.add(hinge);
  const inner = find("Hood");
  for (const obj of [inner, find("A4Bonnet"), find("S4Bonnet")])
    hinge.attach(obj);
  const power = find("Powertrain"),
    support = find("BonnetStrut"),
    wheel = find("WheelFL"),
    tag = find("FrontRegistration");
  const decals = [18, 25, 26, 27].map((year) => ({
    year,
    group: car.getObjectByName("Sticker" + year),
  }));
  return (state: Build, view: View, photo: string) => {
    previous.visible = state.scan;
    car.visible = !state.scan;
    const inspection = view === "Brakes" || photo === "5613";
    for (const { key, own, s4 } of sets) {
      s4.visible =
        state.donor.includes(key) && !(key === "Rolling" && inspection);
      own.visible = !s4.visible;
    }
    const engine = view === "Engine";
    hinge.rotation.z = engine ? -0.995 : 0;
    inner.visible = power.visible = support.visible = engine;
    wheel.visible = !inspection;
    tag.visible = photo !== "3463";
    let year = 27;
    if (photo.startsWith("Video")) year = 18;
    else if (photo === "2180") year = 26;
    else if (photo === "4417" || photo === "4418") year = 25;
    for (const decal of decals) {
      if (decal.group) decal.group.visible = decal.year === year;
    }
  };
}
