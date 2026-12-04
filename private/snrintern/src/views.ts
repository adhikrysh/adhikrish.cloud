// Views: what a tab opens on, under its search. Each answers one question from the rows, configured in the
// tab definition (`views`), so a tab added later can use them too. A view with nothing to say renders nothing.
// Charts are small inline svgs; green is good, red is bad, everything else is grey.
// Each view computes once and returns both its numbers (`data`, served as json at /api/<tab>/_views for the agents) and its
// html (the page), built from the same values, so what an agent reads and what the page shows can't disagree.
import { escape } from "../../../design/html.ts";
import { chart, type ChartPoint, type ChartStream } from "./charts.ts";
import * as db from "./db.ts";
import { dailyData } from "./daily.ts";
import { mapBox } from "./graph.ts";
import { todayHere } from "./here.ts";
import { graph } from "./refs.ts";
import { ago, amount, DAY, dateField, dayOf, dotBox, filled, finite, fmt, instantOf, isoDay, liftSeries, mean, metricName, metricsOf, perDay, pill, quantile, result, section, short, title, type Ctx, type Pt, type ViewResult } from "./measure.ts";
import { overall, overallPage } from "./overall.ts";
import { type Metric, type Tab, type View } from "./schema.ts";
import { sports, year } from "./sports.ts";

export const VIEW_CSS = `
  .views { display: grid; grid-template-columns: minmax(0, 1fr); gap: 40px; }
  .view h2 { line-height: 1; margin-bottom: 14px; }
  .view .big { font-size: var(--fs-title); color: var(--bright); letter-spacing: -0.02em; line-height: 1.2; }
  .view .sub { color: var(--muted); font-size: var(--fs-small); margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px 16px; }
  .view a { color: inherit; }
  .score { display: flex; flex-wrap: wrap; gap: 4px 24px; color: var(--muted); font-size: var(--fs-small); }
  .score b { font-weight: 450; color: var(--bright); font-size: var(--fs-title); letter-spacing: -0.02em; }
  .countdown { list-style: none; display: grid; gap: 14px; }
  .countdown li { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; row-gap: 6px; align-items: baseline; }
  .countdown.led li { grid-template-columns: 3.2em minmax(0, 1fr) auto; }
  .countdown .lead { color: var(--bright); }
  .countdown small { color: var(--muted); font-size: var(--fs-tiny); white-space: nowrap; }
  .countdown small.bad { color: var(--bad); }
  /* two beside each other on a phone, as many as fit on a wider screen */
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(clamp(148px, 18vw, 240px), 1fr)); gap: clamp(10px, 1.2vw, 16px); }
  .card { display: flex; flex-direction: column; min-width: 0; min-height: 150px; padding: clamp(14px, 1.7vw, 24px); border-radius: 20px; background: var(--surface); text-decoration: none; transition: background 220ms ease; }
  .card:hover, .card:focus-visible { color: inherit; background: var(--raised); }
  .card.now { box-shadow: inset 0 0 0 1px var(--text); }
  .card h3 { font-size: var(--fs-body); font-weight: 380; line-height: 1.35; letter-spacing: -0.02em; color: var(--bright); overflow-wrap: anywhere; }
  .card p { margin-top: 4px; font-size: var(--fs-small); color: var(--muted); }
  .card .lead { font-size: var(--fs-heading); font-weight: 450; color: var(--bright); }
  .card.over h3, .card.over .lead { color: var(--muted); } .card.struck h3 { text-decoration: line-through; }
  .card p.lead { margin: 0 0 4px; } .card footer { display: flex; justify-content: space-between; align-items: flex-end; gap: 8px; margin-top: auto; padding-top: 20px; }
  .card small { font-size: var(--fs-tiny); color: var(--faint); min-width: 0; overflow-wrap: anywhere; }
  .card svg { flex: none; width: 18px; height: 18px; fill: none; stroke: var(--muted); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
  .rowlist { list-style: none; display: grid; gap: 10px; }
  .rowlist li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: baseline; }
  .rowlist small { color: var(--muted); font-size: var(--fs-tiny); white-space: nowrap; }
  .rowlist small.good { color: var(--good); } .rowlist small.bad { color: var(--bad); }
  .metrics { display: grid; gap: 22px; }
  /* records: one horizontal line of cards, scrolling sideways when they don't fit */
  .metrics.records { display: flex; gap: 10px; overflow-x: auto; padding-bottom: 6px; scroll-snap-type: x mandatory; }
  .records .metric { flex: 0 0 160px; display: flex; flex-direction: column; gap: 4px; padding: 12px; border-radius: 10px; background: var(--surface); scroll-snap-align: start; }
  .records .metric .val { text-align: left; font-size: var(--fs-title); }
  .records .metric .why { flex-direction: column; gap: 2px; font-size: var(--fs-tiny); }
  .metric { display: grid; grid-template-columns: minmax(0, 1fr) auto 120px; grid-template-rows: auto auto; column-gap: 16px; align-items: baseline; color: inherit; text-decoration: none; }
  .metric .name { color: var(--bright); }
  a.metric .name { text-decoration: underline; text-underline-offset: 2px; }
  a.metric:hover .name { color: var(--hover); }
  .metric .val { color: var(--bright); text-align: right; white-space: nowrap; }
  .metric .val.good, .metric .why .good { color: var(--good); } .metric .val.bad, .metric .why .bad { color: var(--bad); }
  .metric .why { grid-column: 1 / span 2; color: var(--muted); font-size: var(--fs-small); display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 2px; }
  svg.box { grid-column: 3; grid-row: 1 / span 2; align-self: center; width: 120px; height: 36px; overflow: visible; }
  svg.box .usual { fill: var(--muted); opacity: 0.28; }
  svg.box polyline { fill: none; stroke: var(--text); stroke-width: 1.2; stroke-linejoin: round; }
  svg.box circle { fill: var(--text); } svg.box circle.today { fill: var(--bright); }
  svg.box circle.today.good { fill: var(--good); } svg.box circle.today.bad { fill: var(--bad); }
`;

/** A number over time: the latest, the change since the first, and a line. `tab` reads another tab's rows. No targets: it shows what happened. */
async function line(v: Extract<View, { kind: "line" }>, { tab, rows, database }: Ctx): Promise<ViewResult | null> {
  const source = v.tab ? await db.tab(database, v.tab) : tab;
  if (!source) return null;
  const sourceRows = v.tab ? await db.list(database, source) : rows;
  const unit = source.fields.find((f) => f.name === v.field)?.unit;
  const u = unit ? (unit === "%" ? "%" : ` ${unit}`) : "";
  const pts = sourceRows.map((row) => ({ t: dayOf(row[dateField(source)]), y: Number(row[v.field]), id: row.id }))
    .filter((p): p is { t: number; y: number; id: number } => p.t !== null && Number.isFinite(p.y) && p.y !== 0).sort((a, b) => a.t - b.t);
  if (!pts.length) return null;
  const first = pts[0], last = pts.at(-1)!, change = last.y - first.y;
  const sub = pts.length > 1 ? `<span>${change >= 0 ? "+" : ""}${fmt(change)}${u} since ${short(first.t)}</span>` : `<span>${short(last.t)}</span>`;
  // every day since the first, zoomable; a dot opens that day's row
  const plot = pts.length > 1 ? chart({ points: perDay(pts), base: `/${source.slug}/`, unit, int: source.fields.find((f) => f.name === v.field)?.type === "int" }) : "";
  const name = v.field.replaceAll("_", " ").replace(/ (kg|lb|percentage|cm)$/, "");
  return result("line", name, { field: v.field, tab: source.slug, unit: unit ?? null, latest: last.y, on: isoDay(last.t), first: first.y, since: isoDay(first.t), change: Math.round(change * 10) / 10 },
    `<p class="big">${fmt(last.y)}${escape(u)}</p><p class="sub">${sub}</p>${plot}`);
}

/** Does a row match a view's `where` (every key equal)? */
export const matches = (where: Record<string, string> | undefined, row: db.Row) => Object.entries(where ?? {}).every(([k, val]) => row[k] === val);

/** The next `limit` (default 3) rows matching `where`, soonest first; a date already past is overdue, in red. */
function upcoming(v: Extract<View, { kind: "upcoming" }>, { tab, rows, today: now }: Ctx): ViewResult | null {
  const next = rows.filter((row) => matches(v.where, row)).map((row) => ({ row, t: dayOf(row[v.field]) }))
    .filter((x): x is { row: db.Row; t: number } => x.t !== null).sort((a, b) => a.t - b.t).slice(0, v.limit ?? 3);
  if (!next.length) return null;
  const unit = tab.fields.find((f) => f.name === v.lead)?.unit ?? "";
  const html = next.map(({ row, t }) => {
    const over = t < now;
    const lead = v.lead && Number.isFinite(Number(row[v.lead])) && row[v.lead] !== null && row[v.lead] !== "" ? `<span class="lead">${escape(fmt(Number(row[v.lead])))}${escape(unit)}</span>` : "";
    return `<li>${lead}<a href="/${tab.slug}/${row.id}">${title(tab, row)}</a><small class="${over ? "bad" : ""}">${over ? `overdue ${ago(t, now).replace(" ago", "")}` : ago(t, now)}</small></li>`;
  });
  return result("upcoming", "upcoming", { rows: next.map(({ row, t }) => ({ id: row.id, title: row[tab.title] ?? null, date: isoDay(t), overdue: t < now, ...(v.lead ? { [v.lead]: row[v.lead] ?? null } : {}) })) },
    `<ul class="countdown${v.lead ? " led" : ""}">${html.join("")}</ul>`);
}

/** The rows matching `where`, headed by `label`: largest `sort` first (empty last, then the tab's order), or the tab's order; `aside` shows one field at the right (a date as "2 weeks ago").
 * No dates are judged here: a book on the reading list for a year is not overdue. */
function list(v: Extract<View, { kind: "list" }>, { tab, rows, today }: Ctx): ViewResult | null {
  const key = (row: db.Row) => (v.sort && row[v.sort] !== undefined && row[v.sort] !== "" ? String(row[v.sort]) : null);
  const matching = rows.filter((row) => matches(v.where, row));
  if (v.sort) matching.sort((a, b) => { const x = key(a), y = key(b); return x === y ? 0 : x === null ? 1 : y === null ? -1 : y.localeCompare(x, undefined, { numeric: true }); });
  if (!matching.length) return null;
  const type = tab.fields.find((f) => f.name === v.aside)?.type;
  const aside = (row: db.Row) => {
    if (!v.aside || row[v.aside] === undefined || row[v.aside] === "") return "";
    const t = type === "date" || type === "datetime" ? dayOf(row[v.aside]) : null;
    return `<small>${t !== null ? ago(t, today) : escape(row[v.aside])}</small>`;
  };
  const html = matching.map((row) => `<li><a href="/${tab.slug}/${row.id}">${title(tab, row)}</a>${aside(row)}</li>`);
  return result("list", v.label, { rows: matching.map((row) => ({ id: row.id, title: row[tab.title] ?? null, ...(v.aside ? { [v.aside]: row[v.aside] ?? null } : {}) })) },
    `<ul class="rowlist">${html.join("")}</ul>`);
}

// ---- metrics: numbers that come every day (health) ----
//
// A metric row is a verdict and its evidence: one short phrase judging one day, and a box of the last 14 days. The phrase
// comes from the closest thing to a source of truth (see Metric in schema.ts): garmin's own word for the day, garmin's
// published bands, garmin's goal, and only where garmin has nothing, your own history (higher or lower than 80% of the 28
// days before). Fixed rules, no model: no cost, and the same numbers always read the same. Green is good, red is bad.

const RECENT = 125; // rows a metrics view reads: 90 days for "highest in 3 months", 28 for the band, 7 to spare
const BOX = 14; // days in a row's box
export type Verdict = { day: db.Row; value: number; word: string; tone: "" | "good" | "bad"; band: [number, number] | null; box: { t: number; y: number }[]; soFar?: number };

/** Judges one metric's newest day (or newest finished day), or the day `on`, by the first rule it has. rows: oldest first. */
/** A metric's points from a set of rows, parsed once per rows array and metric: the health list judges every metric on every
 * day it shows, from the same rows, so without this each call re-parsed the whole window (about 500 calls a page). */
const pointCache = new WeakMap<db.Row[], Map<string, (Pt & { row: db.Row })[]>>();
function points(rows: db.Row[], dateF: string, field: string): (Pt & { row: db.Row })[] {
  let byField = pointCache.get(rows);
  if (!byField) pointCache.set(rows, (byField = new Map()));
  const key = `${dateF}\u0000${field}`;
  let pts = byField.get(key);
  if (!pts) byField.set(key, (pts = rows.map((r) => ({ t: dayOf(r[dateF]), y: Number(r[field]), row: r })).filter((p): p is Pt & { row: db.Row } => p.t !== null && filled(p.row[field]) && finite(p.y))));
  return pts;
}

export function judge(tab: Tab, m: Metric, rows: db.Row[], newestDate: string | null, today: number, on?: string): Verdict | null {
  const dateF = dateField(tab), f = tab.fields.find((x) => x.name === m.field);
  const pts = points(rows, dateF, m.field);
  if (!pts.length) return null;
  let at = pts.length - 1, soFar: number | undefined;
  if (on !== undefined) { at = pts.findIndex((p) => String(p.row[dateF]).slice(0, 10) === on); if (at < 0) return null; }
  else if (m.finished && pts.length > 1 && String(pts[at].row[dateF]) === liveDay(newestDate, today)) { soFar = pts[at].y; at--; } // today isn't done: judge yesterday
  const day = pts[at];
  let value = day.y, word = "", tone: Verdict["tone"] = "", band: [number, number] | null = null;
  const label = m.label ? String(day.row[m.label.field] ?? "") : "";
  if (m.label && label) { // garmin's own word
    word = label;
    tone = m.label.good?.includes(label) ? "good" : m.label.bad?.includes(label) ? "bad" : "";
  } else if (m.scale) { // garmin's bands
    const b = m.scale.find((x) => day.y <= x.upTo) ?? m.scale.at(-1)!;
    word = b.word; tone = b.tone ?? "";
  } else if (m.goal) { // garmin's goal, for the day or the week ending it
    const goal = Number(day.row[m.goal]);
    if (m.per === "week") value = pts.filter((p) => p.t <= day.t && p.t > day.t - 7 * DAY).reduce((sum, p) => sum + p.y, 0);
    if (finite(goal) && goal > 0) {
      word = m.per === "week" ? `${Math.round(value)} of ${Math.round(goal)}${f?.unit ? ` ${f.unit}` : ""} this week` : value >= goal ? "goal met" : `${amount(f, goal - value)} short of goal`;
      if (value >= goal) tone = "good";
    }
  } else if (m.change) { // a slow number: how it moved
    const old = pts.filter((p) => p.t <= day.t - 60 * DAY).at(-1);
    if (old) {
      const d = day.y - old.y, months = Math.max(2, Math.round((day.t - old.t) / (30.44 * DAY))), still = Math.abs(d) < (f?.type === "int" ? 1 : 0.1);
      word = still ? `no change in ${months} months` : `${d > 0 ? "up" : "down"} ${amount(f, Math.abs(d))} in ${months} months`;
      if (m.better && !still) tone = (d > 0) === (m.better === "higher") ? "good" : "bad";
    }
  } else { // your own history, and a clinical bound if there is one
    const before = pts.filter((p) => p.t < day.t && p.t >= day.t - 28 * DAY).map((p) => p.y);
    if (before.length >= 14) band = [quantile(before, 0.1), quantile(before, 0.9)];
    if (m.limit !== undefined && day.y > m.limit) { word = `above ${amount(f, m.limit)}`; tone = "bad"; }
    else if (band && day.y > band[1]) { word = "higher than usual"; tone = m.better ? (m.better === "higher" ? "good" : "bad") : ""; }
    else if (band && day.y < band[0]) { word = "lower than usual"; tone = m.better ? (m.better === "lower" ? "good" : "bad") : ""; }
    else if (band) word = "usual";
  }
  const box = pts.filter((p) => p.t <= day.t && p.t > day.t - BOX * DAY).map((p) => ({ t: p.t, y: p.y }));
  return { day: day.row, value, word, tone, band, box, soFar };
}
/** The newest date if it is today where you are (garmin's dates are local, so today or yesterday in utc), else null: a tab that
 * hasn't synced for days has no "today", so nothing reads as today, yesterday or "so far". */
const liveDay = (d: string | null, today: number) => (d !== null && (dayOf(d) ?? 0) >= today - DAY ? d : null);

/**
 * A day's big picture in a few words: each metric with `log` words is judged on that day, and the ones judged good or bad
 * give their words, bad first, at most two, repeats merged ("well recovered" from both hrv and resting hr counts once).
 * Nothing outside usual: "an ordinary day". Today's tallies aren't finished, so they say nothing yet. rows: oldest first,
 * including the 28 days before `date`.
 */
export function dayWords(tab: Tab, rows: db.Row[], date: string, newestDate: string | null, today: number): { text: string; tone: "" | "good" | "bad" }[] {
  const out: { text: string; tone: "good" | "bad" }[] = [];
  for (const m of metricsOf(tab)) {
    if ((!m.log?.good && !m.log?.bad) || m.change || (m.finished && date === liveDay(newestDate, today))) continue;
    const v = judge(tab, m, rows, newestDate, today, date);
    const text = v?.tone === "good" ? m.log?.good : v?.tone === "bad" ? m.log?.bad : undefined;
    if (text && v && !out.some((o) => o.text === text)) out.push({ text, tone: v.tone as "good" | "bad" });
  }
  out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "bad" ? -1 : 1));
  return out.length ? out.slice(0, 2) : [{ text: "an ordinary day", tone: "" }];
}

/** A row's box: its last 14 days as dots joined by a line, on a scale fitted to them and the band, the band shaded, the judged
 * day white (or green / red with the words). A gap of more than 2 days (watch off) leaves the line open. Static svg: the box
 * is evidence to glance at; the full page is where you explore. */
function box(v: Verdict, end: number): string {
  const W = 120, H = 36, P = 4, ys = [...v.box.map((p) => p.y), ...(v.band ?? [])];
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (hi === lo) { lo -= 1; hi += 1; }
  const X = (t: number) => P + ((t - (end - (BOX - 1) * DAY)) / ((BOX - 1) * DAY)) * (W - 2 * P), Y = (y: number) => P + (1 - (y - lo) / (hi - lo)) * (H - 2 * P);
  const band = v.band ? `<rect class="usual" x="0" y="${Y(v.band[1]).toFixed(1)}" width="${W}" height="${Math.max(1, Y(v.band[0]) - Y(v.band[1])).toFixed(1)}"/>` : "";
  const dots = v.box.map((p, i) => i === v.box.length - 1
    ? `<circle class="today${v.tone ? ` ${v.tone}` : ""}" cx="${X(p.t).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="3.5"/>`
    : `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="2"/>`).join("");
  const runs: { t: number; y: number }[][] = [];
  for (const p of v.box) { const last = runs.at(-1)?.at(-1); if (!last || p.t - last.t > 2 * DAY) runs.push([p]); else runs.at(-1)!.push(p); }
  const lines = runs.filter((r) => r.length > 1).map((r) => `<polyline points="${r.map((p) => `${X(p.t).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ")}"/>`).join("");
  return `<svg class="box" viewBox="0 0 ${W} ${H}" aria-hidden="true">${band}${lines}${dots}</svg>`;
}

/** Every reading of the tab's slow numbers (`change`), oldest first: vo2max comes with a run, so the window the daily numbers
 * use can hold one reading or none, and how it moved is the point. */
async function slowRows(tab: Tab, database: D1Database, list: Metric[]): Promise<db.Row[]> {
  const names = list.filter((m) => m.change).map((m) => m.field), dateF = dateField(tab);
  if (!names.length) return [];
  return (await db.history(database, tab, dateF, names)).map((h) =>
    ({ id: h.id, [dateF]: h.date, ...Object.fromEntries(names.flatMap((n, i) => (h.values[i] === null ? [] : [[n, h.values[i]]]))) }) as unknown as db.Row);
}

/** The last 14 readings, evenly spaced, for a number that doesn't come daily. */
const rare = (rows: db.Row[], dateF: string, field: string) => { const ys = points(rows, dateF, field).map((p) => p.y); return ys.length > 1 ? dotBox(ys.slice(-BOX)) : "<span></span>"; };

/** Each metric as one line: its name and the judged day's value, the words under them, the 14-day box on the right.
 * The whole row opens the metric's full page. */
async function metrics(v: Extract<View, { kind: "metrics" }>, { tab: own, recent, database, today }: Ctx): Promise<ViewResult | null> {
  const tab = v.tab ? await db.tab(database, v.tab) : own;
  if (!tab) return null;
  // another tab's numbers come when they come (a weigh-in), so all of them are read, not the last months'
  const rows = v.tab ? (await db.list(database, tab)).reverse() : await recent(), list = v.tab ? metricsOf(tab) : v.metrics ?? [], dateF = dateField(tab);
  const slow = v.tab ? rows : await slowRows(tab, database, list);
  const newestDate = rows.length ? String(rows.at(-1)![dateF]) : null, newestT = newestDate ? dayOf(newestDate) : null;
  const data: Record<string, unknown>[] = [];
  const items = list.map((m) => {
    const from = m.change ? slow : rows, f = tab.fields.find((x) => x.name === m.field), verdict = judge(tab, m, from, newestDate, today);
    if (!verdict) return "";
    const t = dayOf(verdict.day[dateF])!;
    const live = liveDay(newestDate, today) ? newestT : null;
    const when = live === null ? short(t) : t === live ? "today" : t === live - DAY ? "yesterday" : short(t);
    const words = [...(verdict.word ? [`<span${verdict.tone ? ` class="${verdict.tone}"` : ""}>${escape(verdict.word)}</span>`] : []),
      `<span>${escape(when)}</span>`, ...(verdict.soFar !== undefined ? [`<span>today so far ${escape(amount(f, verdict.soFar))}</span>`] : [])];
    const shown = m.per === "week" ? `${Math.round(verdict.value)}${f?.unit ? ` ${f.unit}` : ""}` : amount(f, verdict.value);
    data.push({ field: m.field, name: metricName(m.field), value: verdict.value, shown, verdict: verdict.word || null, tone: verdict.tone || null,
      day: String(verdict.day[dateF]).slice(0, 10), when, ...(m.per === "week" ? { per: "week" } : {}),
      ...(verdict.soFar !== undefined ? { today_so_far: verdict.soFar } : {}), ...(verdict.band ? { usual: verdict.band.map((x) => Math.round(x * 10) / 10) } : {}) });
    return `<a class="metric" href="/${tab.slug}/metrics/${m.field}"><span class="name">${escape(metricName(m.field))}</span><span class="val${verdict.tone ? ` ${verdict.tone}` : ""}">${escape(shown)}</span><span class="why">${words.join("")}</span>${!m.change && verdict.box.length > 1 ? box(verdict, t) : rare(from, dateF, m.field)}</a>`;
  }).filter(Boolean);
  return items.length ? result("metrics", v.label, { metrics: data }, `<div class="metrics">${items.join("")}</div>`) : null;
}

const STREAM_DAYS = 3; // the newest days whose streams a full page carries (1d, 3d)

/** One metric's full page: its streams first (1d, 3d) when it has them, then every day since the first as dots on a scale
 * fitted to them; your usual band as two dashed lines; the best week in green; the last two weeks listed, each opening its day. */
export async function metricPage(tab: Tab, database: D1Database, name: string): Promise<string | null> {
  if (name === "overall" && tab.views?.some((v) => v.kind === "overall")) return overallPage(tab, database, await todayHere(database));
  const metric = metricsOf(tab).find((m) => m.field === name);
  const f = tab.fields.find((x) => x.name === name);
  if (!metric || !f) return null;
  const today = await todayHere(database);
  const [entries, recentStreams, recentRows] = await Promise.all([db.history(database, tab, dateField(tab), [name]),
    metric.stream ? db.recentSeries(database, tab.slug, dateField(tab), STREAM_DAYS) : Promise.resolve([]),
    metric.change ? slowRows(tab, database, [metric]) : db.since(database, tab, dateField(tab), isoDay(today - (RECENT - 1) * DAY))]);
  const pts = entries.map((h) => ({ t: dayOf(h.date), y: Number(h.values[0]), id: h.id })).filter((p): p is { t: number; y: number; id: number } => p.t !== null && finite(p.y));
  const head = `<h1>${escape(metricName(name))}</h1>`;
  if (!pts.length) return `${head}<p class="lift-best">nothing yet</p>`;
  const verdict = judge(tab, metric, recentRows, recentRows.length ? String(recentRows.at(-1)![dateField(tab)]) : null, today);
  let best: { from: number; to: number; avg: number } | null = null;
  if (metric.better) { // the seven days with a value whose average is best; fewer than seven, the best day
    const n = Math.min(7, pts.length), better = (a: number, b: number) => (metric.better === "higher" ? a > b : a < b);
    for (let i = n - 1; i < pts.length; i++) {
      const avg = mean(pts.slice(i - n + 1, i + 1).map((p) => p.y));
      if (!best || better(avg, best.avg)) best = { from: i - n + 1, to: i, avg };
    }
  }
  const week = best ? pts.slice(best.from, best.to + 1) : [];
  const byDay = new Map<string, ChartPoint>();
  for (const p of pts) byDay.set(isoDay(p.t), [isoDay(p.t), p.y, p.id]);
  const plot = chart({ points: [...byDay.values()], streams: metric.stream ? streamsOf(recentStreams, metric.stream) : undefined, base: `/${tab.slug}/`,
    unit: f.unit, int: f.type === "int", usual: verdict?.band ?? undefined, best: week.length > 1 ? [isoDay(week[0].t), isoDay(week.at(-1)!.t)] : undefined });
  const inBest = new Set(week.map((p) => p.id));
  const lastDays = [...pts].reverse().slice(0, 14).map((p) => `<li><a href="/${tab.slug}/${p.id}">${short(p.t)}</a><span class="sets"><span${inBest.has(p.id) ? ' class="good"' : ""}>${escape(amount(f, p.y))}</span></span></li>`);
  // just the value and its verdict: the chart says the rest (the best week is drawn in green on it)
  const lines = verdict ? `<p class="verdict"><span class="${verdict.tone}">${escape(amount(f, verdict.value))}</span>${verdict.word ? ` <span class="${verdict.tone}">${escape(verdict.word)}</span>` : ""}</p>` : "";
  return `${head}
${lines}
${plot}
<ul class="sessions">${lastDays.join("")}</ul>`;
}
/** The streams of the newest days that have this one, oldest first. */
const streamsOf = (recent: { id: number; date: string; series: db.Series }[], name: string): ChartStream[] =>
  recent.filter((r) => r.series[name]?.points?.length).map((r) => ({ date: r.date, id: r.id, points: r.series[name].points })).reverse();

/** How many came true next to how sure you said you were, and for the agents the same for each confidence level. On the page once
 * `min` (10) are settled: a share of fewer says little. Nothing until one is. */
function calibration(v: Extract<View, { kind: "calibration" }>, { rows }: Ctx): ViewResult | null {
  const scored = rows.filter((row) => row[v.verdict] !== undefined && Number.isFinite(Number(row[v.confidence])));
  if (!scored.length) return null;
  const right = (rs: db.Row[]) => rs.filter((row) => row[v.verdict] === v.right).length;
  const said = Math.round(mean(scored.map((row) => Number(row[v.confidence])))), enough = scored.length >= (v.min ?? 10);
  const data: Record<string, string> = { "avg confidence": `${said}%`, "came true": `${right(scored)} of ${scored.length}` };
  if (enough) {
    const buckets = new Map<number, db.Row[]>();
    for (const row of scored) { const b = Math.round(Number(row[v.confidence]) / 10) * 10; buckets.set(b, [...(buckets.get(b) ?? []), row]); }
    for (const [b, rs] of [...buckets].sort((a, z) => a[0] - z[0])) data[`said ${b}%`] = `${right(rs)} of ${rs.length} came true`;
  }
  const share = Math.round((right(scored) / scored.length) * 100);
  return { ...result("calibration", "calibration", data, ""), html: enough ? `<section class="view"><p class="score"><span><b>${share}%</b> came true</span><span><b>${said}%</b> you said, on average</span></p></section>` : "" };
}

/** One exercise: every session on a zoomable chart (a dot opens its session), then every session's sets, the best in green. */
export async function liftPage(tab: Tab, database: D1Database, exercise: string): Promise<string | null> {
  const field = tab.views?.find((v): v is Extract<View, { kind: "sports" }> => v.kind === "sports")?.lifts;
  if (!field) return null;
  const pts = liftSeries(tab, await db.list(database, tab), field).get(exercise);
  if (!pts) return null;
  const best = pts.reduce((a, p) => (p.top > a.top || (p.top === a.top && p.reps > a.reps) ? p : a));
  // one dot per session day (a day with two sessions keeps its heavier best set); the best session in green
  const byDay = new Map<string, (typeof pts)[number]>();
  for (const p of pts) { const d = isoDay(p.t), had = byDay.get(d); if (!had || p.top >= had.top) byDay.set(d, p); }
  const bestDay = isoDay(best.t);
  const plot = chart({ points: [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, p]) => [d, p.top, p.row.id]), base: `/${tab.slug}/`,
    unit: tab.fields.find((f) => f.name === field)?.unit ?? "lb", int: false, best: [bestDay, bestDay] });
  const sessions = [...pts].reverse().map((p) => `<li><a href="/${tab.slug}/${p.row.id}">${short(p.t)}</a><span class="sets">${p.sets.map((s) => { const cls = s === p.label ? (p === best ? "good" : "top") : ""; return `<span${cls ? ` class="${cls}"` : ""}>${escape(s)}</span>`; }).join("")}</span></li>`);
  return `<h1>${escape(exercise)}</h1>
<p class="lift-best">best <span class="good">${escape(best.label)}</span> on ${short(best.t)}</p>
${plot}
<ul class="sessions">${sessions.join("")}</ul>`;
}

export const LIFT_CSS = `
  .lift-best { color: var(--muted); font-size: var(--fs-small); margin-top: 8px; }
  .verdict { margin-top: 8px; font-size: var(--fs-heading); color: var(--bright); }
  .verdict span + span { color: var(--muted); font-size: var(--fs-body); margin-left: 8px; }
  .verdict span.good { color: var(--good); } .verdict span.bad { color: var(--bad); }
  .sessions { list-style: none; margin-top: 36px; display: grid; gap: 12px; }
  .sessions li { display: grid; grid-template-columns: 70px 1fr; gap: 16px; align-items: baseline; }
  .sessions li > a { color: var(--muted); font-size: var(--fs-small); }
  .sets { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--muted); }
  .sets .top { color: var(--bright); }
`;

// ---- sessions: load, the run limit, weeks, records (training) ----
//
// Sessions don't come every day, so these count whole local days in windows that end today where you are: the newest row's
// own offset (`at` is written with one) says what "today" is. No model and no invented threshold: load is judged only
// against your own past weeks, and the run limit is the 2025 study's (a run over 10% longer than the longest of the 30 days
// before it raised overuse injuries, Frandsen et al., BJSM; docs/training.md).

type Session = { t: number; at: number; y: number; row: db.Row };
/** Rows matching `where` with a number in `field`, by local day (and instant, for order within a day), oldest first. */
function sessions(rows: db.Row[], dateF: string, field: string, where?: Record<string, string>): Session[] {
  return rows.filter((r) => matches(where, r) && filled(r[field]) && finite(Number(r[field])))
    .map((r) => ({ t: dayOf(r[dateF]), at: instantOf(r[dateF]), y: Number(r[field]), row: r }))
    .filter((s): s is Session => s.t !== null).map((s) => ({ ...s, at: finite(s.at) ? s.at : s.t })).sort((a, b) => a.at - b.at);
}
const total = (ss: Session[], from: number, to: number) => ss.filter((s) => s.t >= from && s.t <= to).reduce((a, s) => a + s.y, 0);
const fieldOf = (tab: Tab, name: string) => tab.fields.find((f) => f.name === name);
const row = (name: string, val: string, why: string[], tone = "", extra = "") =>
  `<div class="metric"><span class="name">${escape(name)}</span><span class="val${tone ? ` ${tone}` : ""}">${escape(val)}</span><span class="why">${why.join("")}</span>${extra || "<span></span>"}</div>`;
const why = (text: string, tone = "") => `<span${tone ? ` class="${tone}"` : ""}>${escape(text)}</span>`;

/** The last 7 days' load next to the 28 days' weekly average. "higher" or "lower than usual" when the 7 days sit outside the
 * 10th to 90th percentile of your own past weeks (8 or more of them, up to a year), else "usual". No colour: more load is
 * neither good nor bad by itself. The box: the last 12 weeks, this one white. */
function load(v: Extract<View, { kind: "load" }>, { tab, rows, today }: Ctx): ViewResult | null {
  const dateF = dateField(tab), ss = sessions(rows, dateF, v.field);
  if (!ss.length) return null;
  const now = today, acute = total(ss, now - 6 * DAY, now), chronic = total(ss, now - 27 * DAY, now) / 4;
  const past: number[] = []; // the 7 days ending 1, 2, ... weeks ago, while they're after the first session
  for (let k = 1; k <= 52 && now - 7 * k * DAY - 6 * DAY >= ss[0].t; k++) past.push(total(ss, now - 7 * k * DAY - 6 * DAY, now - 7 * k * DAY));
  const band = past.length >= 8 ? [quantile(past, 0.1), quantile(past, 0.9)] : null;
  const word = !band ? "" : acute > band[1] ? "higher than usual" : acute < band[0] ? "lower than usual" : "usual";
  const label = v.label ?? "load", f = fieldOf(tab, v.field), weeks = [...past.slice(0, 11).reverse(), acute];
  const html = row("7 days", amount(f, acute), [...(word ? [why(word)] : [])], "", weeks.length > 1 ? dotBox(weeks) : "")
    + row("4-week average", amount(f, chronic), []);
  return result("load", label, { field: v.field, last_7_days: Math.round(acute), per_week_last_28_days: Math.round(chronic), verdict: word || null,
    ...(band ? { usual_week: band.map(Math.round) } : {}), weeks: weeks.map(Math.round) }, `<div class="metrics">${html}</div>`);
}

/** The longest session in the last `days` (30) and the next one's limit, `over` (10) % past it; every session in that window
 * that went past the longest of the `days` before it, in red. */
function limit(v: Extract<View, { kind: "limit" }>, { tab, rows, today }: Ctx): ViewResult | null {
  const dateF = dateField(tab), ss = sessions(rows, dateF, v.field, v.where).filter((s) => s.y > 0);
  if (!ss.length) return null;
  const days = v.days ?? 30, over = v.over ?? 10, f = fieldOf(tab, v.field), now = today, from = now - (days - 1) * DAY;
  const recent = ss.filter((s) => s.t >= from && s.t <= now);
  const longest = recent.length ? recent.reduce((a, s) => (s.y >= a.y ? s : a)) : null;
  const spikes = recent.map((s) => {
    const before = ss.filter((p) => p.at < s.at && p.t > s.t - days * DAY);
    const prior = before.length ? Math.max(...before.map((p) => p.y)) : null;
    return prior !== null && s.y > prior * (1 + over / 100) ? { s, prior, pct: Math.round((s.y / prior - 1) * 100) } : null;
  }).filter((x): x is { s: Session; prior: number; pct: number } => x !== null);
  const label = v.label ?? "limit", next = longest ? longest.y * (1 + over / 100) : null;
  const html = (longest ? row(`longest in ${days} days`, amount(f, longest.y), [why(short(longest.t))]) + row("next under", amount(f, next!), [])
    : row(`longest in ${days} days`, "none", []))
    + spikes.map((x) => row(short(x.s.t), amount(f, x.s.y), [why(`${x.pct}% past the longest before it, ${amount(f, x.prior)}`, "bad")], "bad")).join("");
  return result("limit", label, { field: v.field, where: v.where ?? null, days, over_percent: over,
    longest: longest ? { value: longest.y, on: isoDay(longest.t), id: longest.row.id } : null, next_under: next === null ? null : Math.round(next * 100) / 100,
    over_the_limit: spikes.map((x) => ({ value: x.s.y, on: isoDay(x.s.t), id: x.s.row.id, longest_before: x.prior, percent_over: x.pct })) }, `<div class="metrics">${html}</div>`);
}

/** Each value of `by` (a sport) over the last `weeks` (12) 7-day weeks: `fields` summed, the newest week shown with a box of all
 * of them; `zones` as each field's share of the last 28 days. */
function weeks(v: Extract<View, { kind: "weeks" }>, { tab, rows, today }: Ctx): ViewResult | null {
  const dateF = dateField(tab), n = v.weeks ?? 12, now = today, from = now - (7 * n - 1) * DAY;
  const inRange = rows.filter((r) => { const t = dayOf(r[dateF]); return t !== null && t >= from && t <= now; });
  if (!inRange.length) return null;
  const kinds = [...new Set(inRange.map((r) => String(r[v.by] ?? "")).filter(Boolean))];
  const per = (kind: string, field: string) => Array.from({ length: n }, (_, i) => {
    const end = now - (n - 1 - i) * 7 * DAY;
    return total(sessions(inRange, dateF, field, { [v.by]: kind }), end - 6 * DAY, end);
  });
  // the sports of the last 4 weeks, most time first: one you stopped months ago isn't today's picture (the json keeps every sport)
  // sessions per week too: a session logged without a time (a gym day the agent wrote, no watch) still happened
  const count = (kind: string) => Array.from({ length: n }, (_, i) => {
    const end = now - (n - 1 - i) * 7 * DAY;
    return inRange.filter((r) => String(r[v.by]) === kind && (dayOf(r[dateF]) ?? 0) > end - 7 * DAY && (dayOf(r[dateF]) ?? 0) <= end).length;
  });
  const all = kinds.map((kind) => ({ kind, sessions: count(kind), sums: Object.fromEntries(v.fields.map((field) => [field, per(kind, field)])) }));
  const lately = (x: (typeof all)[number]) => x.sums[v.fields[0]].slice(-4).reduce((a, y) => a + y, 0);
  const sports = all.filter((x) => inRange.some((r) => String(r[v.by]) === x.kind && (dayOf(r[dateF]) ?? 0) > now - 28 * DAY)).sort((a, b) => lately(b) - lately(a));
  const main = fieldOf(tab, v.fields[0]);
  if (!sports.length) return null;
  const html = sports.map(({ kind, sums, sessions: done }) => {
    const last = (field: string) => sums[field][n - 1];
    const time = last(v.fields[0]) > 0 ? amount(main, last(v.fields[0])) : done[n - 1] > 0 ? "no time logged" : "none";
    const rest = v.fields.slice(1).filter((field) => last(field) > 0).map((field) => why(amount(fieldOf(tab, field), last(field))));
    return row(kind, time, [...rest, why("7 days")], "", dotBox(sums[v.fields[0]]));
  }).join("");
  let zones = "", zoneData: Record<string, number> | null = null;
  if (v.zones) {
    const xs = v.zones.map((z) => ({ z, v: total(sessions(inRange, dateF, z), now - 27 * DAY, now) })), sum = xs.reduce((a, x) => a + x.v, 0);
    if (sum > 0) {
      zoneData = Object.fromEntries(xs.map((x) => [x.z, Math.round(x.v)]));
      const word = (z: string) => metricName(z).replace(/^hr /, "");
      zones = `<div class="part"><span>28 days</span><div class="bar">${xs.filter((x) => x.v > 0).map((x) => `<i style="width:${((x.v / sum) * 100).toFixed(1)}%" title="${escape(word(x.z))}"></i>`).join("")}</div>
<div class="keys">${xs.filter((x) => x.v > 0).map((x) => `<span>${escape(`${word(x.z)} ${amount(fieldOf(tab, x.z), x.v)}`)}</span>`).join("")}</div></div>`;
    }
  }
  const label = v.label ?? "weeks";
  return result("weeks", label, { by: v.by, weeks: n, week_ends: Array.from({ length: n }, (_, i) => isoDay(now - (n - 1 - i) * 7 * DAY)),
    sports: Object.fromEntries(all.map(({ kind, sums, sessions: done }) => [kind, { sessions: done, ...Object.fromEntries(Object.entries(sums).map(([k, xs]) => [k, xs.map((x) => Math.round(x * 100) / 100)])) }])),
    ...(zoneData ? { zones_last_28_days: zoneData } : {}) }, `<div class="metrics">${html}</div>${zones}`);
}

/** Each record's best ever next to its best in the last `days` (90), each opening its session. The recent one is green when it
 * is the best ever. */
function records(v: Extract<View, { kind: "records" }>, { tab, rows, today }: Ctx): ViewResult | null {
  const dateF = dateField(tab), days = v.days ?? 90, now = today, from = now - (days - 1) * DAY;
  const out: Record<string, unknown>[] = [];
  const html = v.records.map((r) => {
    const ss = sessions(rows, dateF, r.field, r.where).filter((s) => s.y > 0);
    if (!ss.length) return "";
    // best ever: the first time it was reached; the recent best: the latest time (a tie today shows today)
    const pick = (xs: Session[], latest: boolean) => xs.reduce((a, s) => ((r.best === "max" ? s.y > a.y : s.y < a.y) || (latest && s.y === a.y) ? s : a));
    const best = pick(ss, false), recentOnes = ss.filter((s) => s.t >= from), recent = recentOnes.length ? pick(recentOnes, true) : null;
    const f = fieldOf(tab, r.field), isBest = recent !== null && recent.y === best.y;
    const at = (s: Session) => ({ value: s.y, shown: amount(f, s.y), on: isoDay(s.t), id: s.row.id });
    out.push({ label: r.label, field: r.field, best: r.best, best_ever: at(best), [`best_last_${days}_days`]: recent ? at(recent) : null });
    const shown = recent ?? best;
    const words = !recent ? [why(`best ${short(best.t)}`), why(`none in ${days} days`)] : isBest ? [why(short(recent.t)), why("best ever")] : [why(short(recent.t)), why(`best ${amount(f, best.y)} ${short(best.t)}`)];
    return `<a class="metric" href="/${tab.slug}/${shown.row.id}"><span class="name">${escape(r.label)}</span><span class="val${isBest ? " good" : ""}">${escape(amount(f, shown.y))}</span><span class="why">${words.join("")}</span><span></span></a>`;
  }).filter(Boolean);
  if (!html.length) return null;
  return result("records", v.label ?? "records", { days, records: out }, `<div class="metrics records">${html.join("")}</div>`);
}

/** The rows and the tabs their refs reach as a graph: its nodes and edges are the data, drawn as a map by src/map. */
async function graphView(v: Extract<View, { kind: "graph" }>, { tab, database }: Ctx): Promise<ViewResult | null> {
  const g = await graph(database, tab);
  return g.nodes.length ? { ...result("graph", v.label ?? "connections", g, ""), html: mapBox(g) } : null; // no heading: the map is the page
}

// a card's picture, by the value of its icon field: monoline, 16px, in currentColor so it follows the design's colours.
// a value without one gets a circle.
const ICONS: Record<string, string> = {
  book: '<path d="M2 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2zM22 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7z"/>',
  movie: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="7.5" r="1.6"/><circle cx="12" cy="16.5" r="1.6"/><circle cx="7.5" cy="12" r="1.6"/><circle cx="16.5" cy="12" r="1.6"/>',
  show: '<rect x="2.5" y="6" width="19" height="13" rx="2"/><path d="M8 2l4 4 4-4"/>',
  podcast: '<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3.5"/>',
  article: '<path d="M6 2.5h9l4 4v15H6z"/><path d="M9 11h7M9 15h7M9 7h3"/>',
};
const icon = (value: string) => `<svg viewBox="0 0 24 24" role="img" aria-label="${escape(value)}"><title>${escape(value)}</title>${ICONS[value] ?? '<circle cx="12" cy="12" r="3"/>'}</svg>`;

/** Every row as a card, under a heading per value of `field`; what goes where is in View (schema.ts). */
function cards(v: Extract<View, { kind: "cards" }>, { tab, rows, today }: Ctx): ViewResult | null {
  if (!rows.length) return null;
  const field = (name: string) => tab.fields.find((f) => f.name === name)!, text = (x: unknown) => (Array.isArray(x) ? x.join(", ") : String(x ?? ""));
  const first = v.first ?? [], last = v.last ?? [], between = [...(field(v.field).options ?? []), ...rows.map((r) => text(r[v.field]))].filter((x) => !first.includes(x) && !last.includes(x));
  const groups = [...new Set([...first, ...between, ...last])].map((value) => ({ value, over: last.includes(value), rows: rows.filter((r) => text(r[v.field]) === value) })).filter((g) => g.rows.length);
  if (v.sort) for (const g of groups) g.rows.sort((a, b) => {
    const [x, y] = [dayOf(a[v.sort!]), dayOf(b[v.sort!])];
    return x === null || y === null ? Number(x === null) - Number(y === null) : g.over ? y - x : x - y;
  });
  const name = (value: string) => v.names?.[value] ?? (value || `no ${v.field.replaceAll("_", " ")}`);
  const foot = (row: db.Row, over: boolean) => {
    const at = v.foot && ["date", "datetime"].includes(field(v.foot).type) ? dayOf(row[v.foot]) : null;
    if (at !== null) return over ? short(at) : at < today ? `<span class="bad">overdue ${ago(at, today).replace(" ago", "")}</span>` : ago(at, today);
    const said = v.foot ? text(row[v.foot]) : "";
    return escape(said ? `${v.say ? `${v.say} ` : ""}${said}` : v.icon ? text(row[v.icon]) : "");
  };
  const card = (row: db.Row, { value, over }: { value: string; over: boolean }) => {
    const lead = v.lead && row[v.lead] !== undefined ? `<p class="lead">${escape(fmt(Number(row[v.lead])))}${escape(field(v.lead).unit ?? "")}</p>` : "", sub = v.sub ? text(row[v.sub]) : "", mark = v.mark ? text(row[v.mark]) : "";
    const searched = [name(value), ...tab.fields.filter((f) => !f.hidden).map((f) => text(row[f.name]))].filter(Boolean).join(" ");
    return `<a class="card${value && value === v.now ? " now" : ""}${over ? " over" : ""}${value && value === v.strike ? " struck" : ""}" href="/${tab.slug}/${row.id}" data-s="${escape(searched)}">${lead}<h3>${title(tab, row)}</h3>${sub ? `<p>${escape(sub)}</p>` : ""}`
      + `<footer><small>${foot(row, over)}</small>${mark ? `<span class="pill ${field(v.mark!).colors?.[mark] ?? "outline"}">${escape(mark)}</span>` : ""}${v.icon && row[v.icon] ? icon(text(row[v.icon])) : ""}</footer></a>`;
  };
  const keep = [v.field, v.lead, v.sub, v.foot, v.icon, v.mark].filter((f): f is string => !!f);
  const data = { rows: groups.flatMap((g) => g.rows).map((row) => ({ id: row.id, title: row[tab.title] ?? null, ...Object.fromEntries(keep.map((f) => [f, row[f] ?? null])) })) };
  return { ...result("cards", "cards", data, ""), html: groups.map((g) => section(name(g.value), `<div class="cards">${g.rows.map((row) => card(row, g)).join("")}</div>`)).join("\n") };
}

/** Every view of a tab that has something to say, in order: its numbers and its html. Every row is loaded only for views that
 * need them all; metrics read a window of recent rows and let sqlite find the bests, so a tab with years of days stays cheap. */
export async function computeViews(all: Tab, database: D1Database, only: (v: View) => boolean = () => true): Promise<ViewResult[]> {
  const tab = { ...all, views: (all.views ?? []).filter(only) };
  if (!tab.views.length) return [];
  let recent: Promise<db.Row[]> | undefined;
  const [rows, today] = await Promise.all([tab.views.some((v) => v.kind !== "metrics" && v.kind !== "overall") ? db.list(database, tab) : [], todayHere(database)]);
  const ctx: Ctx = { tab, rows, database, today, recent: () => (recent ??= db.since(database, tab, dateField(tab), isoDay(today - (RECENT - 1) * DAY))) };
  const parts = await Promise.all(tab.views.map((v) => {
    switch (v.kind) {
      case "year": return year(v, ctx);
      case "sports": return sports(v, ctx);
      case "overall": return overall(all, ctx);
      case "line": return line(v, ctx);
      case "upcoming": return upcoming(v, ctx);
      case "calibration": return calibration(v, ctx);
      case "list": return list(v, ctx);
      case "metrics": return metrics(v, ctx);
      case "load": return load(v, ctx);
      case "limit": return limit(v, ctx);
      case "weeks": return weeks(v, ctx);
      case "records": return records(v, ctx);
      case "graph": return graphView(v, ctx);
      case "cards": return cards(v, ctx);
      case "horizons": return { kind: "horizons" as const, label: "daily", data: dailyData(tab, rows, isoDay(today)), html: "" };
    }
  }));
  const out: ViewResult[] = [];
  parts.forEach((p, i) => { if (p) out.push({ ...p, page: tab.views![i].page !== false }); });
  return out;
}

/** The views as the page shows them; the ones kept for the agents aren't worked out. */
export async function renderViews(tab: Tab, database: D1Database): Promise<string> {
  const html = (await computeViews(tab, database, (v) => v.page !== false)).map((v) => v.html).join("\n");
  return html ? `<div class="views">\n${html}\n</div>` : "";
}
