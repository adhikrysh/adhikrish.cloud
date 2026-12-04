// Clock arithmetic for the day: minutes from midnight, and how blocks that overlap share the width.
import { BLOCKS, clockOf, dateOf, shift, type Meeting, type Task } from "./model.ts";

export const STEP = 15; // minutes a drag snaps to
const NO_END = 30; // a task with no end yet is drawn this long
const parse = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const snap = (m: number) => Math.round(m / STEP) * STEP;
export const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** Minutes from its day's midnight, or null when it has no time. */
type Timed = { start?: string; end?: string };
export const startOf = (t: Timed) => (clockOf(t.start) ? parse(clockOf(t.start)) : null);
/** How long it lasts. An end on the next day counts past midnight; a missing or backwards end falls back. */
export function lengthOf(t: Timed): number {
  const from = startOf(t), to = clockOf(t.end);
  if (from === null || !to) return NO_END;
  const length = parse(to) + (dateOf({ start: t.end }) > dateOf(t) ? 1440 : 0) - from;
  return length > 0 ? length : NO_END;
}
/** A date and minutes as the api wants it, with the offset your clock has then: 2026-11-18T09:30-08:00. */
export function stamp(date: string, minutes: number): string {
  const day = shift(date, Math.floor(minutes / 1440)), time = clock(minutes % 1440);
  const east = -new Date(`${day}T${time}`).getTimezoneOffset(), abs = Math.abs(east);
  return `${day}T${time}${east < 0 ? "-" : "+"}${clock(abs)}`;
}
/** The fields that put a task at a time. */
export const placed = (date: string, start: number, length: number) =>
  ({ start: stamp(date, start), end: stamp(date, start + length), block: BLOCKS.find(([, from, to]) => start >= from && start < to)![0] });

/** A meeting as one day draws it, in this screen's clock: a part per day it's on. No time: it's all that day. */
export type Part = { meeting: Meeting; start: string; end?: string };
export function partsOf(m: Meeting): Part[] {
  const out: Part[] = [], local = (v: string) => { const d = new Date(v), two = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`; };
  if (!m.start.includes("T")) { for (let d = m.start; d < m.end; d = shift(d, 1)) out.push({ meeting: m, start: d }); return out; }
  const end = local(m.end);
  for (let start = local(m.start); ; ) {
    const next = `${shift(dateOf({ start }), 1)}T00:00`;
    out.push({ meeting: m, start, end: end < next ? end : next });
    if (end <= next) return out;
    start = next;
  }
}

export type Span<T = Task | Part> = { item: T; from: number; to: number; lane: number; of: number };
/** Side by side where they overlap: each takes the first free lane, and a run of overlapping blocks shares one lane count. */
export function lanes<T extends Timed>(items: T[]): Span<T>[] {
  const spans = items.map((item) => { const from = startOf(item)!; return { item, from, to: Math.min(1440, from + lengthOf(item)), lane: 0, of: 1 }; })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  let run: Span<T>[] = [], until = -1;
  const close = () => { const of = Math.max(0, ...run.map((s) => s.lane)) + 1; for (const s of run) s.of = of; run = []; };
  for (const s of spans) {
    if (s.from >= until) close();
    while (run.some((o) => o.lane === s.lane && o.to > s.from)) s.lane++;
    run.push(s);
    until = Math.max(until, s.to);
  }
  close();
  return spans;
}
