// A number over time, and how it stands against your usual.
import { add, ago, at, DAY } from "../shared/dates.ts";

/** `says` is what a day reads as when hovered, if the number alone doesn't say it. */
export type Point = { day: string; value: number; says?: string };
export type Series = {
  name: string;
  /** what it's known by, when its name alone isn't enough: two sports have a distance */
  id?: string;
  points: Point[];
  /** how far back your usual goes: 1 for training, which can change in weeks, 3 for health */
  months: 1 | 3;
  /** each point is the average of the 7 days to it, so now is a week, not a day */
  week?: boolean;
  show: (value: number) => string;
  better?: "higher" | "lower";
  /** what it's made of: their graphs open under its own */
  parts?: Series[];
  /** a score: its usual is a fixed number, and a percentage of it means nothing */
  usual?: number;
  /** what its row says, when that isn't the last number */
  latest?: string;
  /** what else there is to know about it, said under its graph */
  facts?: string[];
  /** what it was on a day, for that day's card; `href` when it came from another page's row */
  on?: (day: string) => { text: string; href?: string } | undefined;
};

export const within = (points: Point[], months: number) => points.filter((p) => ago(p.day) <= (months * 365) / 12);
/** What your usual is made of: those months without now, or now would be compared with itself. */
export const before = (s: Series) => {
  const last = s.points.at(-1);
  return last ? within(s.points, s.months).filter((p) => at(last.day) - at(p.day) >= (s.week ? 7 : 1) * DAY) : [];
};
export const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** How far a number normally is from its average: one standard deviation. */
export const swing = (values: number[]) => {
  const usual = average(values);
  return Math.sqrt(average(values.map((v) => (v - usual) ** 2)));
};
/** fewer readings than this can't say what's normal */
const ENOUGH = 10;

/** The one way anything here is judged: where it is now, against your usual, which is the average of its last 1 or 3 months before now.
 * `by` 0.1 is 10% above it, or for a score, its points.
 * `normal` is a health number no further from usual than it normally is, or read too rarely to tell. Null when it was done less than twice in them. */
export function standing(s: Series): { now: number; usual: number; by: number; normal: boolean } | null {
  const now = within(s.points, s.months).at(-1)?.value, others = before(s);
  if (now === undefined || !others.length) return null;
  const values = others.map((p) => p.value), usual = s.usual ?? average(values);
  const normal = s.months === 3 && (values.length < ENOUGH || Math.abs(now - usual) <= swing(values));
  if (s.usual !== undefined) return { now, usual, by: Math.round(now) - usual, normal };
  return usual ? { now, usual, by: now / usual - 1, normal } : null;
}

/** The average of the 7 days to each day that has a number, once 4 of them do. */
export function weekly(points: Point[], show: (value: number) => string): Point[] {
  return points.flatMap((p, i) => {
    const week = points.slice(Math.max(0, i - 6), i + 1).filter((q) => at(p.day) - at(q.day) < 7 * DAY);
    if (week.length < 4) return [];
    return [{ day: p.day, value: average(week.map((q) => q.value)), says: `${show(p.value)} that day` }];
  });
}

/** Every day from the first to the last, so the graph's days are evenly spaced whether or not they have a number. */
export function everyDay(points: Point[]): string[] {
  const days = [];
  for (let day = points[0].day; day <= points.at(-1)!.day; day = add(day, 1)) days.push(day);
  return days;
}
