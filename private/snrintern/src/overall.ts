// One line for the whole tab: how much of what you need did you get? (docs/health.md)
//
//   1. every number with a `goal` (the need or goal garmin sets for that day) is a share of it over 7 days: the average day against the
//      average goal, or with `per: "week"` the week's total against the week's goal. past the goal is still 100%, so one can't hide another.
//   2. the line is the average of those shares. a day missing one of them isn't drawn: a number dropping out would look like a change in you.
//
// Under it, what is short of good and what is good, by the same standards and never by your own history, which can be a bad one: goals
// first, the furthest from met on top, then what garmin calls good or bad (its word for most of the days, or the band the average is in).
import { escape } from "../../../design/html.ts";
import { chart } from "./charts.ts";
import * as db from "./db.ts";
import { amount, DAY, dateField, dayOf, isoDay, mean, metricName, metricsOf, short, type Ctx, type ViewResult } from "./measure.ts";
import type { Field, Metric, Tab } from "./schema.ts";

const WEEK = 7, ENOUGH = 4; // days in a week, and how many of them a number needs
const GLANCE = 30; // days the tab's own page shows

/** A number this week by its standard: `share` of its goal, or garmin's `word` for it; `text` says it. */
type Part = { metric: Metric; field: Field; week: number; need?: number; share?: number; word?: string; tone: "" | "good" | "bad"; text: string };
export type Overall = { line: [date: string, value: number, id: number][]; week: number; on: number; way: "up" | "down" | "steady"; parts: Part[] };

export async function computeOverall(tab: Tab, database: D1Database, today: number): Promise<Overall | null> {
  const metrics = metricsOf(tab).filter((m) => !m.change), goals = metrics.filter((m) => m.goal), dateF = dateField(tab);
  if (!goals.length) return null;
  const days = await db.history(database, tab, dateF, goals.flatMap((m) => [m.field, m.goal!]));
  const first = days.length ? dayOf(days[0].date) : null, last = days.length ? dayOf(days.at(-1)!.date) : null;
  if (first === null || last === null) return null;
  const n = Math.round((last - first) / DAY) + 1, ids = new Array<number>(n).fill(0);
  const at = days.map((d) => { const i = Math.round((dayOf(d.date)! - first) / DAY); ids[i] = d.id; return i; });
  /** the week a number is judged on, ending on day i; today's tally isn't done, so then it ends yesterday */
  const ends = (m: Metric, i: number) => (m.finished && i === n - 1 && last >= today ? i - 1 : i);
  const numbers = goals.map((m, k) => {
    // running totals over the days with both, so any week is two subtractions
    const sum = new Float64Array(n + 1), need = new Float64Array(n + 1), count = new Int32Array(n + 1);
    let next = 0;
    for (let i = 0; i < n; i++) {
      let v: number | null = null, g: number | null = null;
      while (next < at.length && at[next] === i) { v = days[next].values[k * 2] ?? v; g = days[next].values[k * 2 + 1] ?? g; next++; }
      const both = v !== null && g !== null && g > 0;
      sum[i + 1] = sum[i] + (both ? v! : 0); need[i + 1] = need[i] + (both ? g! : 0); count[i + 1] = count[i] + Number(both);
    }
    return (i: number) => {
      const to = ends(m, i) + 1, from = Math.max(0, to - WEEK), c = count[to] - count[from];
      if (c < ENOUGH) return null;
      const got = (sum[to] - sum[from]) / (m.per === "week" ? 1 : c), want = (need[to] - need[from]) / c;
      return { got, want, share: Math.min(1, got / want) };
    };
  });
  const line: Overall["line"] = [];
  let on = -1;
  for (let i = 0; i < n; i++) {
    const shares = numbers.map((x) => x(i)?.share);
    if (shares.some((s) => s === undefined)) continue;
    line.push([isoDay(first + i * DAY), Math.round(mean(shares as number[]) * 1000) / 10, ids[i]]); on = i;
  }
  if (on < 0) return null;

  // garmin's words and bands, over the same week
  const rows = (await db.since(database, tab, dateF, isoDay(first + (on - WEEK) * DAY))).map((row) => ({ row, i: Math.round((dayOf(row[dateF])! - first) / DAY) }));
  const parts = metrics.flatMap((metric): Part[] => {
    const field = tab.fields.find((f) => f.name === metric.field)!, k = goals.indexOf(metric);
    if (k >= 0) {
      const x = numbers[k](on)!;
      return [{ metric, field, week: x.got, need: x.want, share: x.share, tone: x.share === 1 ? "good" : "bad", text: `${amount(field, x.got)} of ${amount(field, x.want)}${metric.per === "week" ? " a week" : ""}` }];
    }
    const to = ends(metric, on), week = rows.filter(({ row, i }) => i <= to && i > to - WEEK && typeof row[metric.field] === "number").map(({ row }) => row);
    if (week.length < ENOUGH) return [];
    const average = mean(week.map((row) => Number(row[metric.field]))), part = { metric, field, week: average };
    if (metric.label) {
      const said = new Map<string, number>();
      for (const row of week) { const w = row[metric.label.field]; if (w) said.set(String(w), (said.get(String(w)) ?? 0) + 1); }
      const most = [...said].sort((a, b) => b[1] - a[1])[0];
      if (!most) return [];
      return [{ ...part, word: most[0], tone: metric.label.bad?.includes(most[0]) ? "bad" : metric.label.good?.includes(most[0]) ? "good" : "", text: `${amount(field, average)}, ${most[0]} on ${most[1]} of ${week.length} days` }];
    }
    if (metric.scale) { const b = metric.scale.find((x) => average <= x.upTo) ?? metric.scale.at(-1)!; return [{ ...part, word: b.word, tone: b.tone ?? "", text: `${amount(field, average)}, ${b.word}` }]; }
    return metric.limit !== undefined && average > metric.limit ? [{ ...part, tone: "bad", text: `${amount(field, average)}, above ${amount(field, metric.limit)}` }] : [];
  });
  return { line, week: Math.round(line.at(-1)![1]), on: first + on * DAY, way: direction(line.map((p) => p[1])), parts: parts.sort((a, b) => (a.share ?? 2) - (b.share ?? 2)) };
}

/** The last week of the line against the four before it, in its own spread: under 0.4 of it is no change. */
function direction(ys: number[]): Overall["way"] {
  const now = ys.slice(-7), was = ys.slice(-35, -7);
  if (was.length < 14) return "steady";
  const both = [...was, ...now], middle = mean(both), spread = Math.sqrt(mean(both.map((y) => (y - middle) ** 2))) || 1, d = (mean(now) - mean(was)) / spread;
  return d > 0.4 ? "up" : d < -0.4 ? "down" : "steady";
}
const WAY = { up: ["trending up", "good"], down: ["trending down", "bad"], steady: ["holding steady", ""] } as const;

const href = (tab: Tab, p: Part) => `/${tab.slug}/metrics/${p.metric.field}`;
/** All you need, as a dashed line over the days drawn. */
const enough = (line: Overall["line"]) => line.map((p): [string, number] => [p[0], 100]);

/** The tab's opening: how much of what you need you got, the last month of it, and what to keep and what to change. */
export async function overall(tab: Tab, { database, today }: Ctx): Promise<ViewResult | null> {
  const o = await computeOverall(tab, database, today);
  if (!o) return null;
  const from = isoDay(o.on - (GLANCE - 1) * DAY), [word, tone] = WAY[o.way], shown = o.line.filter((p) => p[0] >= from), well = o.parts.filter((p) => p.tone === "good"), workOn = o.parts.filter((p) => p.tone === "bad");
  const list = (name: string, parts: Part[], none: string) => `<div><h3>${name}</h3>${parts.map((p) => `<a href="${href(tab, p)}"><b>${escape(metricName(p.metric.field))}</b><span>${escape(p.text)}</span></a>`).join("") || `<p>${none}</p>`}</div>`;
  const round = (v: number) => Math.round(v * 10) / 10;
  const say = (p: Part) => ({ field: p.metric.field, this_week: round(p.week), ...(p.share === undefined ? {} : { needed: round(p.need!), percent: Math.round(p.share * 100) }), ...(p.word ? { word: p.word } : {}), says: p.text });
  const html = `<section class="view overall"><a class="way" href="/${tab.slug}/metrics/overall">${o.week}% of what you need</a>
<p class="sub"><span>last 7 days</span><span class="${tone}">${word}</span></p>
${chart({ points: shown, against: enough(shown), unit: "%", mini: true, href: `/${tab.slug}/metrics/overall`, base: `/${tab.slug}/` })}
<div class="sides">${list("going well", well, "nothing yet")}${list("work on", workOn, "nothing")}</div></section>`;
  return { kind: "overall", label: "overall", html, data: { percent_of_need: o.week, trend: word, on: isoDay(o.on), going_well: well.map(say), work_on: workOn.map(say), every_number: o.parts.map(say) } };
}

/** The line's own page: all of it, and the share of each need that makes today's point. */
export async function overallPage(tab: Tab, database: D1Database, today: number): Promise<string | null> {
  const o = await computeOverall(tab, database, today);
  if (!o) return null;
  const [word, tone] = WAY[o.way];
  return `<h1>overall</h1>
<p class="verdict"><span>${o.week}% of what you need</span> <span class="${tone}">${word}</span></p>
<p class="lift-best">${short(o.on)}, the 7 days to it</p>
${chart({ points: o.line, against: enough(o.line), unit: "%", base: `/${tab.slug}/` })}
<section class="section"><h2><span class="pill">what makes it</span></h2><ul class="parts">${o.parts.filter((p) => p.share !== undefined).map((p) => `<li><a href="${href(tab, p)}">${escape(metricName(p.metric.field))}</a><b class="${p.tone}">${Math.round(p.share! * 100)}%</b><span>${escape(p.text)}</span></li>`).join("")}</ul></section>
<p class="prose note">the line is the average of these. each is your last 7 days against the need or goal garmin sets for you, and counts as 100% at most. a day missing one of them is left out.</p>`;
}

export const OVERALL_CSS = `
  .overall .way { display: inline-block; font-size: var(--fs-title); font-weight: 450; line-height: 1.3; color: var(--bright); text-decoration: none; }
  .overall .way:hover { color: var(--hover); }
  .overall .sub .good { color: var(--good); } .overall .sub .bad { color: var(--bad); }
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
