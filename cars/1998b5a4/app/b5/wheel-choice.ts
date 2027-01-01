export const wheelOptions = {
  b7: { label: "17″ B7 A4", finish: "Silver" },
  avus: { label: "17″ B5 Avus", finish: "Gunmetal" },
  v710: { label: "18″ VMR V710", finish: "Hyper Silver" },
};
export type WheelChoice = keyof typeof wheelOptions;
export const defaultWheels: WheelChoice = "v710";

const preference = "b5.wheels";
let session: WheelChoice | undefined;
function valid(value: string | null): value is WheelChoice {
  return !!value && Object.hasOwn(wheelOptions, value);
}

export function selectedWheels(): WheelChoice {
  const query = new URLSearchParams(location.search).get("wheels");
  if (valid(query)) return query;
  if (session) return session;
  try {
    const saved = localStorage.getItem(preference);
    if (valid(saved)) return saved;
  } catch { /* Storage is optional. */ }
  return defaultWheels;
}

export function rememberWheels(choice: WheelChoice) {
  session = choice;
  try {
    localStorage.setItem(preference, choice);
  } catch { /* An in-app visit still updates the drive. */ }
  const url = new URL(location.href);
  if (url.searchParams.has("wheels")) {
    url.searchParams.set("wheels", choice);
    history.replaceState(null, "", url);
  }
}
