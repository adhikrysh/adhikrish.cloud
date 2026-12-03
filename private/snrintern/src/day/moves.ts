// What a drag, a tap on a circle or the sheet does to a task. One place, so all three follow the same rules:
//   - a day that's over keeps its record: moving something still open out of it plans it again (store.again), and something
//     already closed stays where it happened
//   - everything else is an edit of the task itself
import { dateOf, isOpen, type Task } from "./model.ts";
import type { Change, Store } from "./store.ts";
import { lengthOf, placed, startOf } from "./time.ts";

/** Where it goes: a status, a day, a time in minutes (null: no time) and a length. What's left out stays as it is. */
export type Move = { status?: string; date?: string; start?: number | null; length?: number };

export const canLeave = (t: Task, today: string) => dateOf(t) >= today || isOpen(t);

/** Returns the task's id afterwards: planning it again gives it a new one. */
export function move(store: Store, id: number, m: Move): number {
  const t = store.find(id), { today } = store.state.model;
  if (!t) return id; // deleted meanwhile
  const was = dateOf(t), date = m.date ?? was, had = startOf(t), start = m.start === undefined ? had : m.start, length = m.length ?? lengthOf(t);
  const change: Change = {};
  if (m.status && m.status !== (t.status ?? "open")) change.status = m.status;
  if (date !== was || start !== had || (m.length !== undefined && (m.length !== lengthOf(t) || !t.end))) Object.assign(change, start === null ? { start: date, end: null } : placed(date, start, length));
  if (!Object.keys(change).length) return id;
  if (was >= today || date === was) { store.edit(id, change); return id; }
  return canLeave(t, today) ? store.again(id, change) : id;
}
