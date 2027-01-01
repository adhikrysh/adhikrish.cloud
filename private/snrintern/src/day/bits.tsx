// The small pieces every part of the daily page draws a task with.
import { createContext, useContext, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import type { Meeting, Task, Titles } from "./model.ts";
import type { Part } from "./time.ts";
import { canLeave, move, toColumn } from "./moves.ts";
import type { Store } from "./store.ts";

/** What can be opened beside what was clicked: an item by its id, or a meeting. */
export type Opened = { id: number } | { meeting: Meeting };
/** `tasks` are the items that are a day's; `meetings` are his calendars', a part per day; `board` is a day's page that can still be planned, where
 * working on something from the backlog plans it for that day. */
export type Ui = { store: Store; date: string; today: string; board: boolean; items: Task[]; tasks: Task[]; meetings: Part[]; titles: Titles; q: string; open: (what: Opened, by: Element) => void; landing: Landing | null };
/** Where what's being dragged would land on a day's hours. */
export type Landing = { date: string; start: number; length: number; title: string };
export const UiContext = createContext<Ui>(null!);
export const useUi = () => useContext(UiContext);

export const statusOf = (t: Task) => t.status ?? "open";
export const statusClass = (t: Task) => statusOf(t).replace(" ", "-");
export const TASK_STATES = { open: "to do", "in progress": "in progress", done: "done" };
export const NAMES: Record<string, string> = { ...TASK_STATES, partly: "partly", dropped: "dropped" };
const NEXT: Record<string, string> = { open: "in progress", "in progress": "done", done: "open", partly: "done", dropped: "open" };

/** What the search box makes of a task: the words on it, all of them somewhere. */
export const matches = (t: Task, q: string) => { const text = `${t.title} ${t.serves ?? ""} ${t.description ?? ""}`.toLowerCase(); return q.toLowerCase().split(/\s+/).every((w) => text.includes(w)); };

/** The circle: shows the state, and a tap moves it to the next one. */
export function Dot({ t }: { t: Task }) {
  const { store, board, date } = useUi(), next = NEXT[statusOf(t)];
  const tap = () => (board && t.level === "day" ? toColumn(store, t.id, next, date) : move(store, t.id, { status: next }));
  return <button type="button" className={`dot ${statusClass(t)}`} aria-label={`${NAMES[statusOf(t)]}: make it ${NAMES[next]}`} onClick={tap} />;
}
export function Title({ t, children }: { t: Task; children?: React.ReactNode }) {
  const { open } = useUi();
  return <button type="button" className="tt" onClick={(e) => open({ id: t.id }, e.currentTarget)}>{children}{t.title}</button>;
}
/** Makes a task something you can pick up. `where` keeps the ids apart when one task is drawn twice on a page. */
export function usePick(t: Task, where: string) {
  const { today, q } = useUi();
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `${where}:${t.id}`, data: { kind: "move", task: t }, disabled: !canLeave(t, today) && where === "cell" });
  return { props: { ref: setNodeRef, ...listeners }, more: `${isDragging ? " lifted" : ""}${q && !matches(t, q) ? " nomatch" : ""}` };
}
/** What you type into to add something, where it would go. */
export function Add({ what, add }: { what: string; add: (title: string) => void }) {
  const [title, set] = useState("");
  return <form className="add" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add(title.trim()); set(""); }}>
    <input value={title} onChange={(e) => set(e.target.value)} placeholder={what} aria-label={what} autoComplete="off" enterKeyHint="done" /></form>;
}
