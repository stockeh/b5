// Flagstaff supplies the same build hashes for the drive and the showroom.
// The independent car project keeps its ordinary public URLs.
const revisions: Record<string, string> = JSON.parse(process.env.NEXT_PUBLIC_B5_REVISIONS || "{}");

export function b5URL(path: string) {
  return revisions[path] ? path + "?v=" + revisions[path] : path;
}
