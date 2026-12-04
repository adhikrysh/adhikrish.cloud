/** "up 12%", or "up 5" when it's points of a score. Green when that's better and red when it's worse; grey when it's no more than it normally moves. */
export function Change({ by, better, points, normal }: { by: number; better?: "higher" | "lower"; points?: boolean; normal?: boolean }) {
  const size = Math.round(Math.abs(by) * (points ? 1 : 100));
  if (!size) return <span className="flat">usual</span>;
  const tone = better && !normal ? ((by > 0) === (better === "higher") ? "good" : "bad") : "flat";
  return <span className={tone}>{by > 0 ? "up" : "down"} {size}{!points && "%"}</span>;
}
