/** "up 12%", or "up 5" when it's points of a score. Green when that's better and red when it's worse; white when it's no more than it normally moves. an outlined pill. */
export function Change({ by, better, points, normal }: { by: number; better?: "higher" | "lower"; points?: boolean; normal?: boolean }) {
  const size = Math.round(Math.abs(by) * (points ? 1 : 100));
  if (!size) return <span className="pill outline">usual</span>;
  const tone = better && !normal ? ((by > 0) === (better === "higher") ? "good" : "bad") : "outline";
  return <span className={`pill ${tone}`}>{by > 0 ? "up" : "down"} {size}{!points && "%"}</span>;
}
