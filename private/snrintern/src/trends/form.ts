// Form: one line, half one thing and half another (his heart, his sleep), each against his usual. No goals.
//   50 is his usual. 10 points is how far a number normally is from it (a t-score, against his own past instead of a group).
//   a half is the average of its numbers: resting heart rate and hrv mostly say the same thing, and counted apart they'd be two thirds of it.
//   vo2max and heart rate recovery stay out: they say how fit he is, over months. this is about the week.
import { average, before, swing, type Point, type Series } from "./series.ts";

const USUAL = 50, SWING = 10;

/** One number in it: now, his usual, and its score. */
export type Made = { s: Series; now: number; usual: number; score: number };
export type Half = { name: string; made: Made[]; score: number };
export type Form = { line: Series; halves: Half[] };

const scored = (s: Series) => {
  const others = before(s).map((p) => p.value), usual = average(others), far = swing(others);
  const days = new Map(s.points.map((p) => [p.day, p.value]));
  return (day: string): Made[] => {
    const now = days.get(day);
    if (now === undefined || !others.length) return [];
    const above = s.better === "lower" ? usual - now : now - usual;
    return [{ s, now, usual, score: USUAL + (far ? (above / far) * SWING : 0) }]; // a number that has never moved is at its usual
  };
};

/** A day without all of its numbers has no point. */
export function form(of: { name: string; series: Series[] }[]): Form | null {
  const halves = of.map((h) => ({ name: h.name, of: h.series.map(scored) }));
  const days = of[0].series[0].points.flatMap(({ day }) => {
    const made = halves.map((h): Half => { const m = h.of.flatMap((on) => on(day)); return { name: h.name, made: m, score: average(m.map((x) => x.score)) }; });
    return made.every((h, i) => h.made.length === halves[i].of.length) ? [{ day, made, value: average(made.map((h) => h.score)) }] : [];
  });
  if (!days.length) return null;
  const points = days.map(({ day, made, value }): Point => ({ day, value, says: made.flatMap((h) => h.made).map((m) => `${m.s.name} ${m.s.show(m.now)}`).join(", ") }));
  return { halves: days.at(-1)!.made, line: { name: "form", months: 3, week: true, better: "higher", points, show: (v) => `${Math.round(v)}`, usual: USUAL } };
}
