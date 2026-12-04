// One line for every number that has a better direction: are you doing better or worse than you were? (docs/health.md)
//
//   1. each number starts from its own first 90 readings. that is zero points, 100 on the line.
//   2. its last 7 days, averaged, are some distance from that start. divided by how much the number normally swings (its standard
//      deviation), minutes of sleep and beats per minute become the same thing; one swing is 10 points, up when the move is for the better.
//   3. the line is 100 plus the average of every number's points. the baseline is the same sum over 90 days instead of 7, so it
//      rises when a better week becomes your normal.
//
// Days the watch was off would make the line jump as a number drops out and comes back. So a number counts only with enough of
// its days there, and a day is drawn only when most of the numbers count; otherwise the line has a gap.
import { escape } from "../../../design/html.ts";
import { chart } from "./charts.ts";
import * as db from "./db.ts";
import { amount, DAY, dateField, dayOf, isoDay, mean, metricName, metricsOf, short, type Ctx, type ViewResult } from "./measure.ts";
import type { Field, Metric, Tab } from "./schema.ts";

const WEEK = 7, NORMAL = 90, START = 90, SWING = 10;
const ENOUGH = { [WEEK]: 4, [NORMAL]: 30 } as Record<number, number>; // days of readings a number needs in each window
const MOST = 0.75; // of the numbers must count for a day to be drawn
const GLANCE = 30; // days the tab's own page shows

type Part = { metric: Metric; field: Field; week: number; normal: number; points: number };
export type Overall = {
  line: [date: string, value: number, id: number][]; baseline: [date: string, value: number][];
  week: number; normal: number; on: number; way: "up" | "down" | "steady"; parts: Part[]; exact: boolean;
};

/** The metrics that make the line: every number on the tab with a better direction, except slow ones judged over months. */
const counted = (tab: Tab): Metric[] => metricsOf(tab).filter((m) => m.better && !m.change);

export async function computeOverall(tab: Tab, database: D1Database, today: number): Promise<Overall | null> {
  const metrics = counted(tab);
  if (metrics.length < 2) return null;
  const days = await db.history(database, tab, dateField(tab), metrics.map((m) => m.field));
  const first = days.length ? dayOf(days[0].date) : null, last = days.length ? dayOf(days.at(-1)!.date) : null;
  if (first === null || last === null) return null;
  const n = Math.round((last - first) / DAY) + 1, ids = new Array<number>(n).fill(0);
  const at = days.map((d) => { const i = Math.round((dayOf(d.date)! - first) / DAY); ids[i] = d.id; return i; });
  const numbers = metrics.map((metric, k) => {
    // running totals, so any window's average is two subtractions
    const sum = new Float64Array(n + 1), count = new Int32Array(n + 1), all: number[] = [];
    let next = 0;
    for (let i = 0; i < n; i++) {
      let v: number | null = null;
      while (next < at.length && at[next] === i) v = days[next++].values[k] ?? v;
      if (metric.finished && i === n - 1 && last >= today) v = null; // today's tally isn't done
      sum[i + 1] = sum[i] + (v ?? 0); count[i + 1] = count[i] + (v === null ? 0 : 1);
      if (v !== null) all.push(v);
    }
    const start = mean(all.slice(0, START)), middle = mean(all), swing = Math.sqrt(mean(all.map((v) => (v - middle) ** 2))) || 1, sign = metric.better === "higher" ? 1 : -1;
    /** the average of the `w` days ending on day i, or null when too few of them were measured */
    const average = (i: number, w: number) => { const from = Math.max(0, i + 1 - w), c = count[i + 1] - count[from]; return c >= ENOUGH[w] ? (sum[i + 1] - sum[from]) / c : null; };
    return { metric, field: tab.fields.find((f) => f.name === metric.field)!, size: all.length, average, worth: (v: number) => (sign * (v - start) * SWING) / swing };
  }).filter((x) => x.size > START);
  if (numbers.length < 2) return null;
  const points = (i: number, w: number): number | null => {
    let total = 0, c = 0;
    for (const x of numbers) { const v = x.average(i, w); if (v !== null) { total += x.worth(v); c++; } }
    return c >= Math.ceil(numbers.length * MOST) ? 100 + total / c : null;
  };
  const round = (v: number) => Math.round(v * 10) / 10, line: Overall["line"] = [], baseline: Overall["baseline"] = [];
  let on = -1;
  for (let i = 0; i < n; i++) {
    const week = points(i, WEEK), normal = points(i, NORMAL);
    if (week === null || normal === null) continue;
    const date = isoDay(first + i * DAY);
    line.push([date, round(week), ids[i]]); baseline.push([date, round(normal)]); on = i;
  }
  if (on < 0) return null;
  const parts = numbers.flatMap(({ metric, field, average, worth }) => {
    const week = average(on, WEEK), normal = average(on, NORMAL);
    return week === null || normal === null ? [] : [{ metric, field, week, normal, points: (worth(week) - worth(normal)) / numbers.length }];
  }).sort((a, b) => a.points - b.points);
  return { line, baseline, week: line.at(-1)![1], normal: baseline.at(-1)![1], on: first + on * DAY, way: direction(line.map((p) => p[1])), parts, exact: parts.length === numbers.length };
}

/** The last week of the line against the four before it, in its own spread: under 0.4 of it is no change. */
function direction(ys: number[]): Overall["way"] {
  const now = ys.slice(-7), was = ys.slice(-35, -7);
  if (was.length < 14) return "steady";
  const both = [...was, ...now], middle = mean(both), spread = Math.sqrt(mean(both.map((y) => (y - middle) ** 2))) || 1, d = (mean(now) - mean(was)) / spread;
  return d > 0.4 ? "up" : d < -0.4 ? "down" : "steady";
}
const WAY = { up: ["trending up", "good"], down: ["trending down", "bad"], steady: ["holding steady", ""] } as const;

/** What's furthest above your normal, and what's below it: the things you do before the things your body answers with, since
 * those you can change. Three of each; a tenth of a point is nothing. */
const well = (o: Overall) => o.parts.filter((p) => p.points > 0.1).reverse().slice(0, 3);
const workOn = (o: Overall) => o.parts.filter((p) => p.points < -0.1).sort((a, b) => Number(b.metric.yours ?? false) - Number(a.metric.yours ?? false) || a.points - b.points).slice(0, 3);
const against = (p: Part) => `${amount(p.field, p.week)}, normally ${amount(p.field, p.normal)}`;
const href = (tab: Tab, p: Part) => `/${tab.slug}/metrics/${p.metric.field}`;

/** The tab's opening: which way you're going, the line and baseline of the last month, and what to keep and what to change. */
export async function overall(tab: Tab, { database, today }: Ctx): Promise<ViewResult | null> {
  const o = await computeOverall(tab, database, today);
  if (!o) return null;
  const from = isoDay(o.on - (GLANCE - 1) * DAY), [word, tone] = WAY[o.way];
  const list = (name: string, parts: Part[], none: string) => `<div><h3>${name}</h3>${parts.map((p) => `<a href="${href(tab, p)}"><b>${escape(metricName(p.metric.field))}</b><span>${escape(against(p))}</span></a>`).join("") || `<p>${none}</p>`}</div>`;
  const say = (p: Part) => ({ field: p.metric.field, this_week: Math.round(p.week * 10) / 10, normally: Math.round(p.normal * 10) / 10, points: Math.round(p.points * 10) / 10 });
  const html = `<section class="view overall"><a class="way ${tone}" href="/${tab.slug}/metrics/overall">${word}</a>
<p class="sub"><span><b>${o.week}</b> this week</span><span><b>${o.normal}</b> your baseline</span></p>
${chart({ points: o.line.filter((p) => p[0] >= from), against: o.baseline.filter((p) => p[0] >= from), mini: true, href: `/${tab.slug}/metrics/overall`, base: `/${tab.slug}/` })}
<div class="sides">${list("going well", well(o), "nothing is above your normal")}${list("work on", workOn(o), "nothing is below your normal")}</div></section>`;
  return { kind: "overall", label: "overall", html, data: { this_week: o.week, baseline: o.normal, trend: word, on: isoDay(o.on), going_well: well(o).map(say), work_on: workOn(o).map(say), every_number: o.parts.map(say) } };
}

/** The line's own page: all of it, and how many points each number put between this week and the baseline. */
export async function overallPage(tab: Tab, database: D1Database, today: number): Promise<string | null> {
  const o = await computeOverall(tab, database, today);
  if (!o) return null;
  const [word, tone] = WAY[o.way], signed = (n: number) => `${n > 0.05 ? "+" : n < -0.05 ? "−" : ""}${Math.abs(n).toFixed(1)}`;
  return `<h1>overall</h1>
<p class="verdict"><span class="${tone}">${o.week}</span> <span class="${tone}">${word}</span></p>
<p class="lift-best">${short(o.on)}, the 7 days to it. your baseline, the 90 days to it, is ${o.normal}</p>
${chart({ points: o.line, against: o.baseline, base: `/${tab.slug}/` })}
<section class="section"><h2><span class="pill">this week against your baseline</span></h2><ul class="parts">${[...o.parts].reverse().map((p) => `<li><a href="${href(tab, p)}">${escape(metricName(p.metric.field))}</a><b class="${p.points > 0.1 ? "good" : p.points < -0.1 ? "bad" : ""}">${signed(p.points)}</b><span>${escape(against(p))}</span></li>`).join("")}</ul></section>
<p class="prose note">${o.exact ? "these points add up to the gap between the two lines. " : ""}each number is measured from its own first 90 days, which is 100. moving by as much as it normally swings is worth 10 points, and the line is the average of them all. a day with too few readings is left out.</p>`;
}

export const OVERALL_CSS = `
  .overall .way { display: inline-block; font-size: var(--fs-title); font-weight: 450; line-height: 1.3; color: var(--bright); text-decoration: none; }
  .overall .way.good { color: var(--good); } .overall .way.bad { color: var(--bad); } .overall .way:hover { color: var(--hover); }
  .overall .sub b { font-weight: 380; color: var(--text); margin-right: 4px; }
  .sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; margin-top: 18px; }
  .sides > div { display: grid; gap: 10px; align-content: start; font-size: var(--fs-small); color: var(--muted); }
  .sides h3 { font-size: var(--fs-tiny); font-weight: 380; } .sides div:first-child h3 { color: var(--good); } .sides div:last-child h3 { color: var(--bad); }
  .sides a { display: grid; gap: 2px; text-decoration: none; } .sides b { justify-self: start; font-weight: 380; color: var(--bright); text-decoration: underline; text-underline-offset: 2px; }
  .sides a:hover b { color: var(--hover); }
`;
export const PARTS_CSS = `
  .parts { list-style: none; display: grid; gap: 12px; margin-top: 16px; }
  .parts li { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; } .parts b { font-weight: 380; color: var(--muted); }
  .parts b.good { color: var(--good); } .parts b.bad { color: var(--bad); } .parts span { grid-column: 1; color: var(--muted); font-size: var(--fs-small); }
  .note { color: var(--muted); font-size: var(--fs-small); margin-top: 24px; }
`;
