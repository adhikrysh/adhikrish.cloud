// A page of numbers (health, training): the numbers its tab's views name, each with every value it ever had, for src/trends to draw. Averages,
// percentages and form are worked out in the browser; here sqlite writes the values straight to json, so years of days cost nothing.
import * as db from "./db.ts";
import { dateField, isoDay } from "./measure.ts";
import type { Metric, Tab, View } from "./schema.ts";
import { nameOf, unitOf } from "./sports.ts";
import type { Data, Fact, NumberOf, SessionsOf } from "./trends/model.ts";
import css from "./trends/trends.css?raw";
import { metricName } from "./units.ts";
import { path } from "virtual:trends";

export const TRENDS_CSS = css;
/** Views that are drawn in the browser, together. */
export const isTrend = (v: View) => v.page !== false && ["metrics", "form", "year", "sports"].includes(v.kind);

/** A metric as the page draws it, from the tab that has its field; nothing when that tab doesn't have it (yet). */
function number(tab: Tab, m: Metric, rare: boolean): NumberOf[] {
  const field = tab.fields.find((f) => f.name === m.field);
  if (!field) return [];
  return [{ table: tab.slug, field: m.field, unit: { type: field.type, ...(field.unit && { unit: field.unit }) }, name: m.name ?? metricName(m.field), better: m.better, rare: rare || m.change, unfinished: m.finished,
    parts: m.parts?.flatMap((p) => number(tab, p, rare)), word: m.label?.field, scale: m.scale?.map(({ upTo, word }) => ({ upTo, word })), goal: m.goal, per: m.per, limit: m.limit, times: m.times }];
}
const fieldsOf = (n: NumberOf): string[] => [n.field, n.word, n.goal, ...(n.times ?? []), ...(n.parts ?? []).flatMap(fieldsOf)].filter((f): f is string => !!f);

const unit = ({ type, unit }: { type?: string; unit?: string }) => ({ type, ...(unit && { unit }) });
/** A tab of sessions, as the page draws them: its days, its sports and their numbers. Nothing when its views don't say how. */
async function sessions(database: D1Database, tab: Tab, views: View[], named: (slug?: string) => Tab | undefined): Promise<SessionsOf | undefined> {
  const year = views.find((v) => v.kind === "year"), sports = views.find((v) => v.kind === "sports");
  if (!year || !sports) return undefined;
  const fact = (name: string): Fact => ({ field: name, name: metricName(name), unit: unit(tab.fields.find((f) => f.name === name)!) });
  const lifts = tab.fields.find((f) => f.name === sports.lifts), exercises = named(sports.parts?.tab), part = exercises?.fields.find((f) => f.name === sports.parts?.by), weighed = named(sports.weight?.tab), weight = weighed?.fields.find((f) => f.name === sports.weight?.field);
  const rows = lifts && exercises && part ? await db.list(database, exercises) : [];
  return {
    by: sports.by, title: tab.title, time: { ...fact(sports.time), name: "time" }, notes: tab.snippet, facts: (year.also ?? []).map(fact), zones: year.zones ?? [], names: sports.names ?? {},
    numbers: sports.numbers.map((n) => ({ field: n.field, over: n.over, name: nameOf(n), unit: unit(unitOf(tab, n)), better: n.better, only: n.only })),
    ...(lifts && { lifts: { field: lifts.name, unit: lifts.unit ?? "lb" } }),
    parts: { order: part?.options ?? [], of: Object.fromEntries(rows.flatMap((r) => (part && r[part.name] ? [[String(r[exercises!.title]), String(r[part.name])]] : []))) },
    ...(weight && { weight: { table: weighed!.slug, field: weight.name, unit: weight.unit ?? "" } }),
  };
}
const columnsOf = (s: SessionsOf): string[] => [s.by, s.title, s.time.field, s.notes, s.lifts?.field, ...s.facts.map((f) => f.field), ...s.zones, ...s.numbers.flatMap((n) => [n.field, n.over])].filter((f): f is string => !!f);

/** The page's place and its data. */
export async function trends(database: D1Database, tab: Tab, tabs: Tab[], today: number): Promise<string> {
  const views = tab.views?.filter(isTrend) ?? [], named = (slug?: string) => (slug ? tabs.find((t) => t.slug === slug) : tab);
  const groups = views.flatMap((v) => {
    if (v.kind !== "metrics") return [];
    const own = named(v.tab), metrics = v.tab ? own?.views?.flatMap((w) => (w.kind === "metrics" ? w.metrics ?? [] : [])) : v.metrics;
    return [{ name: v.label, numbers: (metrics ?? []).flatMap((m) => { const from = m.tab ? named(m.tab) : own; return from ? number(from, m, from !== tab) : []; }) }]; // what another tab measures comes when it comes
  });
  const wanted = new Map<string, Set<string>>([[tab.slug, new Set()]]);
  for (const n of groups.flatMap((g) => g.numbers)) wanted.set(n.table, new Set([...(wanted.get(n.table) ?? []), ...fieldsOf(n)]));
  const train = await sessions(database, tab, views, named);
  if (train) wanted.set(tab.slug, new Set([...wanted.get(tab.slug)!, ...columnsOf(train)]));
  if (train?.weight) wanted.set(train.weight.table, new Set([...(wanted.get(train.weight.table) ?? []), train.weight.field]));
  const tables = await db.columnsAsJson(database, [...wanted].map(([slug, fields]) => ({ slug, date: dateField(named(slug)!), fields: [...fields] })));
  const form = views.find((v) => v.kind === "form")?.of;
  const data: Omit<Data, "tables"> = { slug: tab.slug, hint: tab.search ?? "search", today: isoDay(today), groups, ...(form && { form }), ...(train && { sessions: train }) };
  const json = `${JSON.stringify(data).slice(0, -1)},"tables":{${tables.map((t) => `${JSON.stringify(t.slug)}:${t.json}`).join(",")}}}`;
  return `<div id="trends"></div><script type="application/json" id="trends-data">${json.replaceAll("<", "\\u003c")}</script><script src="${path}"></script>`;
}
