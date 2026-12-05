// Every number of the page as a line to draw, with what else there is to know about it: garmin's word, how far from its goal, its best
// week, and when he sleeps.
import { amount, hhmm } from "../units.ts";
import { add, at, when, short, TODAY } from "../shared/dates.ts";
import { form, type Form } from "./form.ts";
import type { NumberOf, Table } from "./model.ts";
import { PAGE } from "./page.ts";
import { average, swing, weekly, within, type Point, type Series } from "./series.ts";
import type { Group } from "./trends.tsx";

type Reading = Point & { row: number };
/** A number's values, one a day, oldest first: the better one when a day has two. */
function readings(n: NumberOf, t: Table): Reading[] {
  const days = new Map<string, Reading>();
  t.columns[n.field].forEach((value, row) => {
    const day = t.day[row], had = days.get(day);
    if (typeof value !== "number" || (had && (n.better === "lower" ? had.value <= value : n.better === "higher" && had.value >= value))) return;
    days.set(day, { day, value, row });
  });
  return [...days.values()];
}

function toSeries(n: NumberOf): Series {
  const t = PAGE.tables[n.table], show = (v: number) => amount(n.unit, v), all = readings(n, t), byDay = new Map(all.map((r) => [r.day, r]));
  const done = n.unfinished ? all.filter((r) => r.day !== TODAY) : all;
  const points = n.rare ? done.map(({ day, value }) => ({ day, value })) : weekly(done, show);
  return {
    name: n.name, months: 3, better: n.better, show, points, week: !n.rare, parts: n.parts?.map(toSeries), facts: factsOf(n, t, done, points, show),
    on: (day) => { const r = byDay.get(day); return r && { text: [show(r.value), wordOf(n, t, r)].filter(Boolean).join(", "), ...(n.table !== PAGE.slug && { href: `/${n.table}/${t.id[r.row]}` }) }; },
  };
}

/** Garmin's word for a day's number: its own, or the band it falls in. */
const wordOf = (n: NumberOf, t: Table, r: Reading) => (n.word ? String(t.columns[n.word][r.row] ?? "") : n.scale?.find((b) => r.value <= b.upTo)?.word ?? "");

function factsOf(n: NumberOf, t: Table, done: Reading[], points: Point[], show: (v: number) => string): string[] {
  const last = done.at(-1);
  if (!last) return [];
  const word = wordOf(n, t, last), goal = n.goal ? Number(t.columns[n.goal][last.row] ?? 0) : 0, short_ = goal - last.value;
  const week = done.filter((r) => r.day > add(last.day, -7)).reduce((sum, r) => sum + r.value, 0);
  const judged = n.per === "week" ? "" : goal ? (short_ > 0 ? `, ${show(short_)} short of your goal of ${show(goal)}` : `, past your goal of ${show(goal)}`) : word ? `, garmin says ${word}` : "";
  const best = n.better && points.length > 1 ? points.reduce((a, p) => ((n.better === "higher" ? p.value > a.value : p.value < a.value) ? p : a)) : null;
  return [
    `${when(last.day)} ${show(last.value)}${judged}`,
    n.per === "week" && goal ? `the 7 days to it ${show(week)}, your goal is ${show(goal)}` : "",
    n.limit !== undefined && last.value > n.limit ? `above ${show(n.limit)}, which is too high for anyone` : "",
    best ? `best${n.rare ? "" : " week"} ${show(best.value)}, ${short(best.day)}` : "",
    ...(n.times ? asleep(t, n.times) : []),
  ].filter(Boolean);
}

type Night = { day: string; from: number; to: number };
/** Every night as minutes from its morning's midnight, so 11pm is -60 and falls before 1am. */
function nights(t: Table, [from, to]: [string, string]): Night[] {
  const minutes = (day: string, time: unknown) => (Date.parse(`${time}Z`) - at(day)) / 60_000; // both are the clock where he slept
  return t.day.map((day, i) => ({ day, from: minutes(day, t.columns[from][i]), to: minutes(day, t.columns[to][i]) })).filter((n) => Number.isFinite(n.from) && Number.isFinite(n.to));
}
const slept = (n: { from: number; to: number }) => `${hhmm(n.from)} to ${hhmm(n.to)}`;
function asleep(t: Table, times: [string, string]): string[] {
  const all = nights(t, times), last = all.at(-1);
  if (!last) return [];
  const recent = new Set(within(all.map((n) => ({ day: n.day, value: 0 })), 3).map((p) => p.day)), others = all.filter((n) => n !== last && recent.has(n.day));
  const usual = others.length > 1 ? `, usually ${slept({ from: average(others.map((n) => n.from)), to: average(others.map((n) => n.to)) })}, give or take ${amount({ type: "int", unit: "min" }, swing(others.map((n) => (n.from + n.to) / 2)))}` : "";
  return [`asleep ${slept(last)}${usual}`];
}
/** When he slept, for a day's card. */
export function sleptOn(day: string): string | undefined {
  for (const n of PAGE.groups.flatMap((g) => g.numbers)) {
    const night = n.times && nights(PAGE.tables[n.table], n.times).find((x) => x.day === day);
    if (night) return slept(night);
  }
}

export function everything(): { form: Form | null; groups: Group[] } {
  const made = new Map<string, Series>();
  const groups = PAGE.groups.map((g) => ({ name: g.name, series: g.numbers.map((n) => { const s = toSeries(n); made.set(n.field, s); return s; }).filter((s) => s.points.length) })).filter((g) => g.series.length);
  const halves = PAGE.form?.map((h) => ({ name: h.name, series: h.fields.flatMap((f) => made.get(f) ?? []) }));
  return { groups, form: halves?.every((h) => h.series.length && h.series.every((s) => s.points.length)) ? form(halves) : null };
}
