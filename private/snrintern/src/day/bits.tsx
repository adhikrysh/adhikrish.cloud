// The small pieces every part of the daily page draws a task with.
import { createContext, useContext } from "react";
import { useDraggable } from "@dnd-kit/core";
import { isCarried, type Task } from "./model.ts";
import { canLeave, move } from "./moves.ts";
import type { Store } from "./store.ts";

export type Ui = { store: Store; date: string; today: string; tasks: Task[]; q: string; open: (id: number) => void; landing: Landing | null };
/** Where what's being dragged would land on a day's hours. */
export type Landing = { date: string; start: number; length: number; title: string };
export const UiContext = createContext<Ui>(null!);
export const useUi = () => useContext(UiContext);

export const statusOf = (t: Task) => t.status ?? "open";
export const statusClass = (t: Task) => statusOf(t).replace(" ", "-");
export const NAMES: Record<string, string> = { open: "to do", "in progress": "in progress", done: "done", partly: "partly", dropped: "dropped" };
const NEXT: Record<string, string> = { open: "in progress", "in progress": "done", done: "open", partly: "done", dropped: "open" };

/** What the search box makes of a task: the words on it, all of them somewhere. */
export const matches = (t: Task, q: string) => { const text = `${t.title} ${t.serves ?? ""} ${t.description ?? ""}`.toLowerCase(); return q.toLowerCase().split(/\s+/).every((w) => text.includes(w)); };

/** The circle: shows the state, and a tap moves it to the next one. Working on or finishing something carried happens today. */
export function Dot({ t }: { t: Task }) {
  const { store, date, today } = useUi(), next = NEXT[statusOf(t)];
  const tap = () => move(store, t.id, { status: next, ...(isCarried(t, today) && date === today ? { date: today, start: null } : {}) });
  return <button type="button" className={`dot ${statusClass(t)}`} aria-label={`${NAMES[statusOf(t)]}: make it ${NAMES[next]}`} onClick={tap} />;
}
export function Title({ t, children }: { t: Task; children?: React.ReactNode }) {
  const { open } = useUi();
  return <button type="button" className="tt" onClick={() => open(t.id)}>{children}{t.title}</button>;
}
/** Makes a task something you can pick up. `where` keeps the ids apart when one task is drawn twice on a page. */
export function usePick(t: Task, where: string) {
  const { today, q } = useUi();
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `${where}:${t.id}`, data: { kind: "move", task: t }, disabled: !canLeave(t, today) && where === "cell" });
  return { props: { ref: setNodeRef, ...listeners }, more: `${isDragging ? " lifted" : ""}${q && !matches(t, q) ? " nomatch" : ""}` };
}
