// One score out of 100 for his health, from everything the watch measures that a study ties to disease or death, over 90 days. (docs/health.md)
//
//   1. each of six numbers becomes a risk: the log of its hazard ratio (how much more often people at that number fall ill or die),
//      with the weights that stop overlapping numbers counting twice. The curves and the weights are from "Coachable Health Age"
//      (google research, 2026, arxiv 2611.08568), copied as they are.
//   2. the risk becomes points, which is our step: 0 points at about two standard deviations below average, full points where the paper's
//      curve stops improving (vo2max's never does, so two standard deviations above average for his age). A number is worth as many
//      points as its risk can move, so vo2max is worth the most because it moves the risk the most.
//   3. the score is the points added up. A day is scored only when the 90 days to it hold enough (the paper's rule), and vo2max, which garmin
//      measures only on a run, is the last one it gave.
// The paper also corrects vo2max for age, sex and weight. That moves 0 and 100 by the same amount, so the score doesn't need them.
import * as db from "./db.ts";
import { DAY, dateField, dayOf, instantOf, isoDay, short, type Ctx, type ViewResult } from "./measure.ts";
import type { Field, Tab } from "./schema.ts";
import { amount } from "./units.ts";

const WINDOW = 90, WEEK = 7, WEEKS = 5, DAYS = 2; // a window counts when 5 of its weeks have 2 days with steps, sleep and a resting heart rate
const MONTH = 30; // days back the score is compared with
export const FIELDS = ["vo2max", "bedtime", "wake_time", "intensity_min", "steps", "sleep_min", "resting_hr"] as const; // what the tab must have

const { log } = Math;
/** A curve through points, flat past its ends. */
const through = (points: [x: number, y: number][]) => (x: number) => {
  const i = points.findIndex((p) => x <= p[0]);
  if (i <= 0) return i ? points.at(-1)![1] : points[0][1];
  const [a, u] = points[i - 1], [b, v] = points[i];
  return u + ((v - u) * (x - a)) / (b - a);
};
type Name = "vo2max" | "sleep timing" | "exercise" | "steps" | "sleep" | "resting hr";
/** `risk` is the paper's weight times its curve; `none` and `full` are the numbers worth no points and all of them. */
const PARTS: { name: Name; field: string; risk: (x: number) => number; none: number; full: number; says: (shown: string) => string; best: string }[] = [
  { name: "vo2max", field: "vo2max", risk: (x) => (x / 3.5) * log(0.88), none: 25, full: 70.2, says: (s) => s, best: "70" }, // men of 20 to 29: 47.6 ± 11.3 (friend registry)
  { name: "sleep timing", field: "bedtime", risk: through([[30, 0], [60, log(1.16)], [90, log(1.52)], [120, log(2.11)]]), none: 120, full: 30, says: (s) => `${s} apart from night to night`, best: "30 min or less" },
  { name: "steps", field: "steps", risk: (x) => 0.4773 * ((Math.min(x, 9000) - 8000) / 1000) * log(0.88), none: 698, full: 9000, says: (s) => `${s} a day`, best: "9,000" },
  { name: "sleep", field: "sleep_min", risk: (x) => 0.879 * (x < 360 ? (6 - x / 60) * log(1.2) : x > 540 ? (x / 60 - 9) * log(1.34) : 0), none: 237.6, full: 420, says: (s) => `${s} a night`, best: "6h to 9h" },
  { name: "exercise", field: "intensity_min", risk: (x) => 0.695 * through([[115, 0], [245, log(0.76)], [418, log(0.71)], [500, log(0.68)]])(x), none: 0, full: 500, says: (s) => `${s} a week`, best: "500 min" },
  { name: "resting hr", field: "resting_hr", risk: (x) => 0.7066 * through([[60, 0], [70, log(1.08)], [90, log(1.33)]])(x), none: 69.8, full: 60, says: (s) => s, best: "60 bpm or less" },
];
const SPAN = PARTS.reduce((sum, p) => sum + p.risk(p.none) - p.risk(p.full), 0);
const worth = (p: (typeof PARTS)[number], x: number) => (100 * (p.risk(p.none) - Math.min(p.risk(p.none), Math.max(p.risk(p.full), p.risk(x))))) / SPAN;

type Part = { name: Name; field: string; value: number; points: number; of: number; text: string };
type Overall = { score: number; on: number; change: number | null; parts: Part[] };

/** Running totals of one number by day, so any window's count, sum and spread are subtractions. */
function totals(n: number) {
  const count = new Float64Array(n + 1), sum = new Float64Array(n + 1), squares = new Float64Array(n + 1);
  return {
    put(i: number, x: number | null) { count[i + 1] = count[i] + Number(x !== null); sum[i + 1] = sum[i] + (x ?? 0); squares[i + 1] = squares[i] + (x ?? 0) ** 2; },
    /** over days `from` up to but not including `to` */
    over(from: number, to: number) {
      const c = count[to] - count[from], mean = (sum[to] - sum[from]) / c;
      return { count: c, mean, spread: Math.sqrt(Math.max(0, squares[to] - squares[from] - c * mean ** 2) / (c - 1)) };
    },
  };
}

async function computeOverall(tab: Tab, database: D1Database, today: number): Promise<Overall | null> {
  const days = (await db.columns(database, tab, dateField(tab), [...FIELDS])).filter((d) => d.values.some((v) => v !== null));
  const first = days.length ? dayOf(days[0].date) : null, last = days.length ? dayOf(days.at(-1)!.date) : null;
  if (first === null || last === null) return null;
  const n = Math.round((last - first) / DAY) + 1, ids = new Array<number>(n).fill(0), by = new Array<(number | string | null)[] | undefined>(n);
  for (const d of days) { const i = Math.round((dayOf(d.date)! - first) / DAY); ids[i] = d.id; by[i] = d.values; }
  const [middle, exercise, steps, sleep, hr, whole] = Array.from({ length: 6 }, () => totals(n));
  const fitness = new Array<{ value: number; i: number } | null>(n).fill(null); // garmin's last vo2max as of each day
  const number = (v: unknown) => (typeof v === "number" ? v : null);
  for (let i = 0; i < n; i++) {
    const [vo2, bed, wake, ex, st, sl, rhr] = by[i] ?? [];
    const halfway = bed && wake ? (instantOf(`${bed}Z`) + instantOf(`${wake}Z`)) / 2 : NaN; // both are the clock where he slept
    middle.put(i, Number.isFinite(halfway) ? (halfway - (first + i * DAY)) / 60_000 : null);
    exercise.put(i, number(ex)); steps.put(i, number(st)); sleep.put(i, number(sl)); hr.put(i, number(rhr));
    whole.put(i, number(st) !== null && number(sl) !== null && number(rhr) !== null ? 1 : null);
    fitness[i] = number(vo2) !== null ? { value: number(vo2)!, i } : fitness[i - 1] ?? null;
  }
  /** the six numbers over the 90 days to day i; null when they hold too little */
  const numbers = (i: number): Record<Name, number> | null => {
    const to = i + 1, from = Math.max(0, to - WINDOW), done = i === n - 1 && last >= today ? i : to; // today's steps and exercise aren't finished
    let weeks = 0;
    for (let end = to; end > from; end -= WEEK) if (whole.over(Math.max(from, end - WEEK), end).count >= DAYS) weeks++;
    const nights = middle.over(from, to), moved = exercise.over(from, done), walked = steps.over(from, done);
    if (!ids[i] || weeks < WEEKS || !fitness[i] || nights.count < 2 || !moved.count || !walked.count) return null;
    return { vo2max: fitness[i]!.value, "sleep timing": nights.spread, exercise: moved.mean * WEEK, steps: walked.mean, sleep: sleep.over(from, to).mean, "resting hr": hr.over(from, to).mean };
  };
  const total = (x: Record<Name, number>) => Math.round(PARTS.reduce((sum, p) => sum + worth(p, x[p.name]), 0) * 10) / 10;
  let on = n - 1, now: Record<Name, number> | null = null;
  while (on >= 0 && !(now = numbers(on))) on--; // the newest day that can be scored
  if (!now) return null;
  const made = now, score = total(made), then = on >= MONTH ? numbers(on - MONTH) : null;
  const parts = PARTS.map((p): Part => {
    const value = made[p.name], f: Field | undefined = p.name === "sleep timing" ? { name: "", type: "int", unit: "min" } : tab.fields.find((x) => x.name === p.field);
    const shown = p.name === "sleep timing" || p.name === "exercise" ? `${Math.round(value)} min` : amount(f, value);
    const when = p.name === "vo2max" ? ` on ${short(first + fitness[on]!.i * DAY)}` : "";
    return { name: p.name, field: p.field, value, points: worth(p, value), of: worth(p, p.full), text: `${p.says(shown)}${when}. full points: ${p.best}` };
  });
  return { score, on: first + on * DAY, change: then && Math.round(score) - Math.round(total(then)), parts: parts.sort((a, b) => b.of - b.points - (a.of - a.points)) };
}

/** The score and what makes it, for the agents: nothing of it is on the page. */
export async function overall(tab: Tab, { database, today }: Ctx): Promise<ViewResult | null> {
  const o = await computeOverall(tab, database, today);
  if (!o) return null;
  const round = (v: number) => Math.round(v * 10) / 10;
  return { kind: "overall", label: "overall", html: "", data: { score: Math.round(o.score), out_of: 100, days: WINDOW, on: isoDay(o.on), change_in_a_month: o.change,
    parts: o.parts.map((p) => ({ name: p.name, field: p.field, value: round(p.value), points: round(p.points), of: round(p.of), says: p.text })) } };
}
