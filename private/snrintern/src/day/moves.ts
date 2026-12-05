// What a drag, a tap on a circle or the sheet does to a task. One place, so all three follow the same rules:
//   - a day that's over keeps its record: moving something still open out of it plans it again (store.again), and something
//     already closed stays where it happened
//   - everything else is an edit of the task itself
import { dateOf, isOpen, type Task } from "./model.ts";
import type { Change, Store } from "./store.ts";
import { lengthOf, placed, startOf } from "./time.ts";

/** Where it goes: a status, a day ("": none, the backlog), a time in minutes (null: no time) a length, and what it feeds (null: nothing). What's left out stays as it is. */
export type Move = { status?: string; date?: string; start?: number | null; length?: number; serves?: string | null };

export const canLeave = (t: Task, today: string) => dateOf(t) >= today || isOpen(t);

/** Returns the task's id afterwards: planning it again gives it a new one. */
export function move(store: Store, id: number, m: Move): number {
  const t = store.find(id), { today } = store.state.model;
  if (!t) return id; // deleted meanwhile
  const was = dateOf(t), date = m.date ?? was, had = startOf(t), start = m.start === undefined ? had : m.start, length = m.length ?? lengthOf(t);
  const change: Change = {};
  if (m.status && m.status !== (t.status ?? "open")) change.status = m.status;
  if (date !== was || start !== had || (m.length !== undefined && (m.length !== lengthOf(t) || !t.end))) Object.assign(change, !date ? { start: null, end: null, block: null } : start === null ? { start: date, end: null } : placed(date, start, length));
  if (m.serves !== undefined && m.serves !== (t.serves ?? null)) change.serves = m.serves;
  if (!Object.keys(change).length) return id;
  if (!was || was >= today || date === was) { store.edit(id, change); return id; } // one that never had a day has no record to keep
  return canLeave(t, today) ? store.again(id, change) : id;
}
/** Into a column of a day's board (the backlog, or a status), let go on it or picked. What has no day, or one that's over, is done on the board's day; one dropped stays on its own. */
export function toColumn(store: Store, id: number, column: string, day: string): number {
  const t = store.find(id), { today } = store.state.model;
  if (!t) return id;
  const was = dateOf(t), over = was < today && isOpen(t);
  if (column === "backlog") return move(store, id, { status: "open", ...(was >= today ? { date: "" } : {}) });
  return move(store, id, { status: column, ...(over && was !== day && (column !== "dropped" || !was) ? { date: day, start: null } : {}) });
}
/** A goal whose week is over, taken into this one: that week keeps it, dropped, saying where it went. */
export const takeAlong = (store: Store, id: number) => store.again(id, store.state.model.now);
/** The one limit of its week: marking a goal unmarks whichever was. */
export function limit(store: Store, goal: Task, goals: Task[], on: boolean) {
  for (const g of goals) if (g.id !== goal.id && g.bottleneck === "yes") store.edit(g.id, { bottleneck: null });
  store.edit(goal.id, { bottleneck: on ? "yes" : null });
}
