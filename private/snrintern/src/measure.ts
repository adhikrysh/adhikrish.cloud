// What every view is built from: dates where you are, numbers in their units, a small box of dots, and the shape of an answer.
import { escape } from "../../../design/html.ts";
import type { ChartPoint } from "./charts.ts";
import type * as db from "./db.ts";
import { fmt } from "./units.ts";
import { parseLifts, type Metric, type Tab, type View } from "./schema.ts";

export const DAY = 86_400_000;
// `today` everywhere below is the date where you are (src/here.ts), as a utc midnight, never the utc clock
// dates are parsed many times per page (every view reads every row), always to the same answer, so each string is parsed once
// per isolate; the caches are cleared if they ever grow past a few years of distinct dates
export const DAYS_SEEN = new Map<string, number | null>(), INSTANTS_SEEN = new Map<string, number>();
export const remember = <T>(cache: Map<string, T>, key: string, make: () => T): T => {
  let v = cache.get(key);
  if (v === undefined && !cache.has(key)) { if (cache.size > 20_000) cache.clear(); cache.set(key, (v = make())); }
  return v as T;
};
/** A date's utc midnight from its first ten characters (yyyy-mm-dd), or null. */
export const dayOf = (v: unknown) => { const s = String(v ?? ""); return remember(DAYS_SEEN, s, () => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; }); };
/** Date.parse, remembered. */
export const instantOf = (v: unknown) => { const s = String(v); return remember(INSTANTS_SEEN, s, () => Date.parse(s)); };
export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export const short = (t: number) => { const d = new Date(t); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
export function ago(t: number, today: number): string {
  const days = Math.round((t - today) / DAY);
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  const n = Math.abs(days);
  const [c, u] = n < 14 ? [n, "day"] : n < 60 ? [Math.round(n / 7), "week"] : n < 730 ? [Math.round(n / 30.44), "month"] : [Math.round(n / 365.25), "year"];
  const span = `${c} ${u}${c === 1 ? "" : "s"}`;
  return days < 0 ? `${span} ago` : `in ${span}`;
}

export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Every number the tab itself measures; a metrics view that shows another tab's has none of its own. */
export const metricsOf = (tab: Tab): Metric[] => (tab.views ?? []).flatMap((v) => (v.kind === "metrics" ? v.metrics ?? [] : []));
export const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const finite = (y: number) => Number.isFinite(y);
export type Pt = { t: number; y: number };
/** The q-th quantile (0..1) of numbers, interpolated. */
export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b), i = (s.length - 1) * q, lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}
export const filled = (v: unknown) => v !== undefined && v !== null && v !== "";
export type Ctx = { tab: Tab; rows: db.Row[]; database: D1Database; recent: () => Promise<db.Row[]>; today: number };
export const dateField = (tab: Tab) => (tab.sort !== "id" ? tab.sort : tab.group ?? "created_at");
export const title = (tab: Tab, row: db.Row) => escape(row[tab.title] ?? "untitled");
// every view is headed by a white pill, the way admin labels its sections
export const pill = (heading: string) => `<h2><span class="pill">${escape(heading)}</span></h2>`;
export const section = (heading: string, body: string) => `<section class="view">${pill(heading)}${body}</section>`;
/** A view's answer: its numbers for the api and its html for the page. */
export type ViewResult = { kind: View["kind"]; label: string; data: Record<string, unknown>; html: string; page?: boolean };
export const result = (kind: View["kind"], label: string, data: Record<string, unknown>, body: string): ViewResult => ({ kind, label, data, html: section(label, body) });

export type Point = { t: number; top: number; reps: number; label: string; sets: string[]; row: db.Row };
export const setLabel = (s: { load: number | null; added: boolean; reps: number }, bodyweight: boolean, unit: string) =>
  s.load === null ? `bw × ${s.reps}` : `${bodyweight ? "+" : ""}${fmt(s.load)}${bodyweight ? "" : ` ${unit}`} × ${s.reps}`;

/** Every exercise's sessions in date order: the best set (bodyweight work counts added weight, bw = 0) and all sets. */
export function liftSeries(tab: Tab, rows: db.Row[], field: string): Map<string, Point[]> {
  const unit = tab.fields.find((f) => f.name === field)?.unit ?? "lb";
  const series = new Map<string, Point[]>();
  for (const row of rows) {
    const t = dayOf(row[dateField(tab)]);
    const lifts = typeof row[field] === "string" ? parseLifts(String(row[field])) : [];
    if (t === null || typeof lifts === "string") continue;
    for (const lift of lifts) {
      const bodyweight = lift.sets.some((s) => s.load === null || s.added);
      const load = (s: (typeof lift.sets)[number]) => s.load ?? 0;
      const best = lift.sets.reduce((a, s) => (load(s) > load(a) || (load(s) === load(a) && s.reps > a.reps) ? s : a));
      series.set(lift.exercise, [...(series.get(lift.exercise) ?? []),
        { t, top: load(best), reps: best.reps, label: setLabel(best, bodyweight, unit), sets: lift.sets.map((s) => setLabel(s, bodyweight, unit)), row }]);
    }
  }
  for (const pts of series.values()) pts.sort((a, b) => a.t - b.t);
  return series;
}

/** Values as dots joined by a line in a small box, evenly spaced, the last one white: the shape of a recent run at a glance. */
export function dotBox(values: number[]): string {
  const W = 120, H = 36, P = 4, lo = Math.min(...values), hi = Math.max(...values), range = hi - lo || 1;
  const X = (i: number) => (values.length === 1 ? W / 2 : P + (i / (values.length - 1)) * (W - 2 * P)), Y = (y: number) => (hi === lo ? H / 2 : P + (1 - (y - lo) / range) * (H - 2 * P));
  const line = values.length > 1 ? `<polyline points="${values.map((y, i) => `${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")}"/>` : "";
  return `<svg class="box" viewBox="0 0 ${W} ${H}" aria-hidden="true">${line}${values.map((y, i) => `<circle${i === values.length - 1 ? ' class="today"' : ""} cx="${X(i).toFixed(1)}" cy="${Y(y).toFixed(1)}" r="${i === values.length - 1 ? 3.5 : 2}"/>`).join("")}</svg>`;
}

/** Chart points, one per day (a day with two rows keeps the later). */
export function perDay(pts: { t: number; y: number; id: number }[]): ChartPoint[] {
  const byDay = new Map<string, ChartPoint>();
  for (const p of pts) { const d = isoDay(p.t); byDay.set(d, [d, p.y, p.id]); }
  return [...byDay.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
