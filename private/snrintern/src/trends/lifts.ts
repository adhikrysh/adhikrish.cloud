// What was lifted: how it reads, and each lift as a line to draw, listed by the part of the body it's for.
import type { Lift, LiftSet } from "../lifts.ts";
import { before, standing, type Series } from "./series.ts";
import { short } from "../shared/dates.ts";
import type { SessionsOf } from "./model.ts";
import type { Group } from "./trends.tsx";

const load = (s: LiftSet) => (s.load === null ? "bodyweight" : `${s.load}${s.added ? " added" : ""}`);
/** "40 × 8, 6, 6": sets in order, a weight said once while it stays the same. */
export const say = (sets: LiftSet[]) => sets.map((s, i) => (i && load(s) === load(sets[i - 1]) ? `${s.reps}` : `${load(s)} × ${s.reps}`)).join(", ");

/** The reps with nothing added that would be as hard (epley's formula, 1985): weighing 150, 25 added for 6 is 12 without. */
const plain = (s: LiftSet, weighs: number) => 30 * ((1 + (s.load ?? 0) / weighs) * (1 + s.reps / 30) - 1);

const round = (v: number) => Math.round(v * 10) / 10;

/** for an exercise nobody has said the part of yet */
const OTHER = "other lifts";

type Day = { day: string; sets: LiftSet[] };
/** A group for each part of the body, its lifts by which was done last. `weighed`: what he weighed on a day, in the lifts' unit. */
export function gym(sessions: { day: string; lifts: Lift[] }[], of: SessionsOf, weighed: (day: string) => number | undefined): Group[] {
  const done = new Map<string, Map<string, LiftSet[]>>();
  for (const { day, lifts } of sessions) for (const l of lifts) {
    const days = done.get(l.exercise) ?? done.set(l.exercise, new Map()).get(l.exercise)!;
    days.set(day, [...(days.get(day) ?? []), ...l.sets]);
  }
  const lifts = [...done].map(([name, days]) => ({ name, days: [...days].map(([day, sets]): Day => ({ day, sets })) })).sort((a, b) => b.days.at(-1)!.day.localeCompare(a.days.at(-1)!.day));
  const series = ({ name, days }: { name: string; days: Day[] }): Series => {
    // a day is its heaviest set. a lift done with his own weight is followed by its reps, and weight added to it counts as more of them
    const reps = days.some((d) => d.sets.some((s) => s.load === null));
    const number = (s: LiftSet, day: string) => { const weighs = reps ? weighed(day) : undefined; return weighs ? plain(s, weighs) : reps ? s.reps : s.load ?? 0; };
    const top = ({ day, sets }: Day) => sets.reduce((a, b) => ((number(b, day) - number(a, day) || b.reps - a.reps) > 0 ? b : a));
    const tops = days.map((d) => ({ day: d.day, set: top(d), value: number(top(d), d.day) })), last = days.at(-1)!;
    const best = tops.reduce((a, b) => ((b.value - a.value || b.set.reps - a.set.reps) > 0 ? b : a));
    const show = (v: number) => `${round(v)} ${reps ? "reps" : of.lifts!.unit}`;
    const s: Series = {
      name, id: name, months: 1, better: "higher", latest: say([tops.at(-1)!.set]), show,
      points: days.map((d, i) => ({ day: d.day, value: tops[i].value, says: say(d.sets) })),
    };
    // each fact in the number it's judged by, the sets as they were beside it, and the days its usual is the average of
    const at = standing(s);
    s.facts = [
      `${short(last.day)}, ${show(tops.at(-1)!.value)}: ${say(last.sets)}`,
      ...(at ? [`usually ${show(at.usual)}: ${before(s).map((p) => `${round(p.value)} on ${short(p.day)}`).join(", ")}`] : []),
      `best ${show(best.value)}: ${say([best.set])}, ${short(best.day)}`,
    ];
    return s;
  };
  const partOf = (name: string) => of.parts.of[name] ?? OTHER;
  return [...of.parts.order, OTHER].map((part) => ({ name: part, together: true, series: lifts.filter((l) => partOf(l.name) === part).map(series) }));
}
