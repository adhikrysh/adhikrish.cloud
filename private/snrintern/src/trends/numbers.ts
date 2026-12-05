// Every number of the page as a line to draw, with garmin's word for a day and when he slept, for that day's card.
import { amount, hhmm } from "../units.ts";
import { at, TODAY } from "../shared/dates.ts";
import { form, type Form } from "./form.ts";
import type { NumberOf, Table } from "./model.ts";
import { PAGE } from "./page.ts";
import { weekly, type Point, type Series } from "./series.ts";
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
    name: n.name, months: 3, better: n.better, show, points, week: !n.rare, parts: n.parts?.map(toSeries),
    on: (day) => { const r = byDay.get(day); return r && { text: [show(r.value), wordOf(n, t, r)].filter(Boolean).join(", "), ...(n.table !== PAGE.slug && { href: `/${n.table}/${t.id[r.row]}` }) }; },
  };
}

/** Garmin's word for a day's number: its own, or the band it falls in. */
const wordOf = (n: NumberOf, t: Table, r: Reading) => (n.word ? String(t.columns[n.word][r.row] ?? "") : n.scale?.find((b) => r.value <= b.upTo)?.word ?? "");

type Night = { day: string; from: number; to: number };
/** Every night as minutes from its morning's midnight, so 11pm is -60 and falls before 1am. */
function nights(t: Table, [from, to]: [string, string]): Night[] {
  const minutes = (day: string, time: unknown) => (Date.parse(`${time}Z`) - at(day)) / 60_000; // both are the clock where he slept
  return t.day.map((day, i) => ({ day, from: minutes(day, t.columns[from][i]), to: minutes(day, t.columns[to][i]) })).filter((n) => Number.isFinite(n.from) && Number.isFinite(n.to));
}
const slept = (n: { from: number; to: number }) => `${hhmm(n.from)} to ${hhmm(n.to)}`;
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
