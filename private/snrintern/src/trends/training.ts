// Sessions: what each one was, and the numbers of every sport as lines to draw. Nothing here names a sport, an exercise or a number:
// they are what the sessions and the tab's definition say.
import { parseLifts, type Lift } from "../lifts.ts";
import { amount } from "../units.ts";
import { ago, short } from "../shared/dates.ts";
import { gym } from "./lifts.ts";
import type { Fact, SessionsOf, SportNumberOf } from "./model.ts";
import { PAGE } from "./page.ts";
import type { Series } from "./series.ts";
import type { Group } from "./trends.tsx";

export type Session = { id: number; day: string; kind: string; sport: string; name: string; lifts: Lift[]; value: (field: string) => number | string | null };

const KG: Record<string, number> = { kg: 1, lb: 0.45359237 };
/** What he weighed on a day, in the lifts' unit: the last weigh-in before it, or the first one after. */
function weighed(of: SessionsOf): (day: string) => number | undefined {
  const t = of.weight && PAGE.tables[of.weight.table], all = t ? t.day.flatMap((day, i) => { const v = t.columns[of.weight!.field][i]; return typeof v === "number" ? [{ day, v }] : []; }) : [];
  const unit = of.weight && of.lifts ? KG[of.weight.unit] / KG[of.lifts.unit] : NaN;
  return (day) => { const w = (all.findLast((x) => x.day <= day) ?? all[0])?.v; return w && unit ? w * unit : undefined; };
}

export function sessionsOf(of: SessionsOf): Session[] {
  const t = PAGE.tables[PAGE.slug], column = (name?: string) => (name ? t.columns[name] : undefined);
  return t.id.map((id, i) => {
    const kind = String(column(of.by)?.[i] ?? ""), sport = of.names[kind] ?? kind, title = column(of.title)?.[i], lifts = parseLifts(String(column(of.lifts?.field)?.[i] ?? ""));
    return { id, day: t.day[i], kind, sport, name: title && title !== kind ? String(title) : sport || "session", lifts: typeof lifts === "string" ? [] : lifts, value: (field) => t.columns[field]?.[i] ?? null };
  });
}

const valueOf = (n: Fact & { over?: string }, s: Session) => {
  const v = s.value(n.field), per = n.over ? s.value(n.over) : 1;
  return typeof v === "number" && v > 0 && typeof per === "number" && per > 0 ? v / per : undefined;
};
const numbersFor = (of: SessionsOf, kind: string) => of.numbers.filter((n) => !n.only || n.only.includes(kind));

/** The sports, the one done most in the last year first. A watch started by accident and stopped at once (no minutes) is not a sport. */
export function kindsOf(of: SessionsOf, sessions: Session[]): string[] {
  const year = (kind: string) => sessions.filter((s) => s.kind === kind && ago(s.day) < 365).length;
  return [...new Set(sessions.filter((s) => s.value(of.time.field) !== 0).map((s) => s.kind).filter(Boolean))].sort((a, b) => year(b) - year(a));
}

/** Every lift by the part of the body it's for, then every sport with its numbers. One with nothing to measure shows how long it took. */
export function groupsOf(of: SessionsOf, sessions: Session[]): Group[] {
  const series = (kind: string, n: SportNumberOf): Series => {
    const days = new Map<string, number>(), better = (a: number, b: number) => (n.better === "lower" ? Math.min(a, b) : Math.max(a, b)), show = (v: number) => amount(n.unit, v);
    for (const s of sessions) {
      const v = s.kind === kind ? valueOf(n, s) : undefined, had = days.get(s.day);
      if (v !== undefined) days.set(s.day, had === undefined ? v : better(v, had)); // the better one, when there were two in a day
    }
    const points = [...days].map(([day, value]) => ({ day, value })), best = points.length > 1 && n.better ? points.reduce((a, p) => (p.value !== a.value && better(p.value, a.value) === p.value ? p : a)) : null;
    return { name: n.name, id: `${of.names[kind] ?? kind} ${n.name}`, months: 1, better: n.better, show, points, facts: points.length ? [`${short(points.at(-1)!.day)} ${show(points.at(-1)!.value)}`, ...(best ? [`best ${show(best.value)}, ${short(best.day)}`] : [])] : [] };
  };
  const sports = kindsOf(of, sessions).map((kind) => {
    const lifted = sessions.some((s) => s.kind === kind && s.lifts.length), numbers = numbersFor(of, kind).map((n) => series(kind, n)).filter((s) => s.points.length);
    return { name: of.names[kind] ?? kind, series: numbers.length || lifted ? numbers : [series(kind, { ...of.time, better: "higher" })].filter((s) => s.points.length) };
  });
  return [...gym(sessions, of, weighed(of)), ...sports].filter((g) => g.series.length);
}

/** What there is to say about one session: its sport's numbers, then whatever else is worth saying of any. */
export function factsOf(of: SessionsOf, s: Session): { name: string; text: string }[] {
  const facts = [...numbersFor(of, s.kind), ...of.facts.filter((f) => !of.numbers.some((n) => n.field === f.field && !n.over && numbersFor(of, s.kind).includes(n)))];
  return facts.flatMap((f) => { const raw = s.value(f.field), v = valueOf(f, s); return v !== undefined ? [{ name: f.name, text: amount(f.unit, v) }] : typeof raw === "string" && raw ? [{ name: f.name, text: raw }] : []; });
}
export const lengthOf = (of: SessionsOf, s: Session) => { const v = valueOf(of.time, s); return v === undefined ? undefined : amount(of.time.unit, v); };
