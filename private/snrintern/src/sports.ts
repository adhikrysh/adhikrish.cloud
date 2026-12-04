// What the agents read of training: how often, and every sport of the last year with its own numbers, the latest next to the best. The
// page draws the same sessions in the browser (src/trends). Nothing here names a sport, an exercise or a number: a sport is a value of
// the tab's `by` field, an exercise is whatever its lifts say, and the numbers are the view's, so whatever an agent logs tomorrow is in
// tomorrow's answer (docs/training.md).
import type * as db from "./db.ts";
import { DAY, dateField, dayOf, filled, finite, isoDay, liftSeries, type Ctx, type ViewResult } from "./measure.ts";
import type { Field, SportNumber, Tab, View } from "./schema.ts";
import { amount, metricName } from "./units.ts";

type Year = Extract<View, { kind: "year" }>;
type Sports = Extract<View, { kind: "sports" }>;
const WEEKS = 53;
/** The year starts on the monday 52 weeks before this week's. */
const yearStart = (today: number) => today - (((new Date(today).getUTCDay() + 6) % 7) + (WEEKS - 1) * 7) * DAY;

/** How often he trained, and how long it has been. */
export function year(v: Year, { rows, today }: Ctx): ViewResult | null {
  const dated = rows.map((row) => ({ t: dayOf(row[v.field]), kind: String(row[v.by] ?? "") })).filter((s): s is { t: number; kind: string } => s.t !== null && s.t <= today);
  if (!dated.length) return null;
  const from = yearStart(today), inYear = dated.filter((s) => s.t >= from), count = (kind: string) => inYear.filter((s) => s.kind === kind).length;
  const kinds = [...new Set(inYear.map((s) => s.kind).filter(Boolean))].sort((a, b) => count(b) - count(a));
  const sorted = [...new Set(dated.map((s) => s.t))].sort((a, b) => a - b), last = sorted.at(-1)!, longest = sorted.slice(1).reduce((gap, t, i) => Math.max(gap, t - sorted[i]), 0);
  return { kind: "year", label: "year", html: "", data: { since: isoDay(from), sessions: inYear.length, days: new Set(inYear.map((s) => s.t)).size, by: Object.fromEntries(kinds.map((k) => [k, count(k)])),
    last: isoDay(last), days_since_last: Math.round((today - last) / DAY), longest_gap_days: Math.round(longest / DAY), longer_gap_than_ever: sorted.length > 1 && today - last > longest } };
}

type Reading = { t: number; y: number; id: number };
/** A number's name: what the view calls it, else its field's. */
export const nameOf = (n: SportNumber) => n.label ?? metricName(n.field);
/** How a number reads: its field's unit, or for one divided by another (minutes over km), minutes and seconds for each. */
export const unitOf = (tab: Tab, n: SportNumber): Field => {
  const f = tab.fields.find((x) => x.name === n.field)!, over = n.over ? tab.fields.find((x) => x.name === n.over) : undefined;
  return over ? { name: nameOf(n), type: "number", unit: `${f.unit}/${over.unit}` } : f;
};
const readings = (tab: Tab, n: SportNumber, rows: db.Row[]): Reading[] => rows.flatMap((row) => {
  const t = dayOf(row[dateField(tab)]), y = Number(row[n.field]), per = n.over ? Number(row[n.over]) : 1;
  return t === null || !filled(row[n.field]) || !finite(y) || y <= 0 || !(per > 0) ? [] : [{ t, y: y / per, id: row.id }];
}).sort((a, b) => a.t - b.t || a.id - b.id);
const bestOf = (n: SportNumber, pts: Reading[]) => (n.better ? pts.reduce((a, p) => ((n.better === "higher" ? p.y > a.y : p.y < a.y) ? p : a)) : null);
/** What a sport is measured by: the view's numbers that are for it and that it has twice, else how long it took. */
function numbersFor(tab: Tab, v: Sports, kind: string, rows: db.Row[], otherwise: boolean) {
  const has = (n: SportNumber) => ({ n, pts: readings(tab, n, rows) }), some = v.numbers.filter((n) => !n.only || n.only.includes(kind)).map(has).filter((x) => x.pts.length > 1);
  return some.length || !otherwise ? some : [has({ field: v.time })].filter((x) => x.pts.length > 1);
}

/** Each sport of the last year, the most often done first: its exercises, the last trained on top, then its numbers. */
export function sports(v: Sports, { tab, rows, today }: Ctx): ViewResult | null {
  const from = yearStart(today), count = new Map<string, number>();
  for (const row of rows) { const t = dayOf(row[dateField(tab)]), kind = String(row[v.by] ?? ""); if (kind && t !== null && t >= from && t <= today) count.set(kind, (count.get(kind) ?? 0) + 1); }
  const data = [...count].sort((a, b) => b[1] - a[1]).map(([kind, n]) => {
    const mine = rows.filter((row) => String(row[v.by] ?? "") === kind);
    const exercises = (v.lifts ? [...liftSeries(tab, mine, v.lifts)] : []).filter(([, pts]) => pts.length > 1 && pts.at(-1)!.t >= from).sort((a, b) => b[1].at(-1)!.t - a[1].at(-1)!.t).map(([exercise, pts]) => {
      const last = pts.at(-1)!, best = pts.reduce((a, p) => (p.top > a.top || (p.top === a.top && p.reps > a.reps) ? p : a));
      return { exercise, latest: last.label, latest_on: isoDay(last.t), best: best.label, best_on: isoDay(best.t), sessions: pts.length, trend: last === best && last.top > pts[0].top ? "new best" : last.top < best.top ? "below best" : "steady" };
    });
    const numbers = numbersFor(tab, v, kind, mine, !exercises.length).map(({ n: number, pts }) => {
      const last = pts.at(-1)!, best = bestOf(number, pts), f = unitOf(tab, number);
      return { name: nameOf(number), latest: amount(f, last.y), latest_on: isoDay(last.t), ...(best ? { best: amount(f, best.y), best_on: isoDay(best.t) } : {}), sessions: pts.length };
    });
    return { sport: kind, sessions_last_year: n, ...(exercises.length ? { exercises } : {}), ...(numbers.length ? { numbers } : {}) };
  });
  return data.length ? { kind: "sports", label: "sports", data: { sports: data }, html: "" } : null;
}
