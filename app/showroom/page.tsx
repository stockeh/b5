import Showroom from "@/cars/1998b5a4/app/b5/showroom";
import { end, start } from "@/components/flagstaff/course";
import { sample } from "../course-sample";
import { pageMetadata } from "../social";
import Performance from "./performance";

export const metadata = pageMetadata(
  "/showroom",
  "B5 Showroom · 1998 Audi A4 1.8T",
  "Explore the pearl white Audi A4 from Flagstaff Road. Choose wheels, inspect the car and see the game's Stage III power, torque and road tests.",
);

export default async function ShowroomPage({ searchParams }: {
  searchParams: Promise<{ m?: string | string[] }>;
}) {
  const { m } = await searchParams;
  const meters = Number(Array.isArray(m) ? m[0] : m);
  const station = Number.isFinite(meters) ? Math.max(start, Math.min(end, meters)) : start;
  return (
    <Showroom showHome>
      <Performance elevation={sample(station).y} />
    </Showroom>
  );
}
