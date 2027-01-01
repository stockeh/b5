// `?gfx=1` shows the first round of graphics work without the second.
// `?gfx=0` restores the original game.
export function secondRound(query: URLSearchParams) {
  const gfx = query.get("gfx");
  return gfx !== "0" && gfx !== "1";
}
