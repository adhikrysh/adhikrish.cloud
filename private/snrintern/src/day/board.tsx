// The board: backlog, to do, in progress, done, and under done's fold what was partly done or dropped. The backlog is what has no
// day, or one that's over, so old tasks never bury the day. A day that's over has no backlog: nothing can be planned into it.
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { matches, statusClass, statusOf, usePick, useUi } from "./bits.tsx";
import { backlogOf, BLOCKS, dateOf, feeds, isCarried, type Task } from "./model.ts";
import { startOf } from "./time.ts";

/** A task, and under it the goal it feeds, when it feeds one. */
function Card({ t }: { t: Task }) {
  const { open, titles } = useUi(), { props, more } = usePick(t, "card"), goal = feeds(t, titles);
  return <button type="button" className={`card ${statusClass(t)}${more}`} {...props} onClick={(e) => open({ id: t.id }, e.currentTarget)}>{t.title}{goal?.level === "week" && <small className="feeds">{goal.title}</small>}</button>;
}
export const blockFrom = (t: Task) => startOf(t) ?? BLOCKS.find(([n]) => n === t.block)?.[1] ?? 1440;
/** The day's own first, then what was carried, latest day first. */
const order = (a: Task, b: Task) => dateOf(b).localeCompare(dateOf(a)) || blockFrom(a) - blockFrom(b) || Math.abs(a.id) - Math.abs(b.id);

function Column({ name, status = name, tasks, add, children }: { name: string; status?: string; tasks: Task[]; add?: (title: string) => void; children?: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${name}`, data: { kind: "column", column: status } }), [adding, set] = useState(false);
  return <section ref={setNodeRef} className={`col${isOver ? " over" : ""}`} aria-label={name}>
    <header><h2 className="pill">{name}</h2>{add && <button type="button" className="plus" aria-label={`add to ${name}`} onClick={() => set(true)}>+</button>}</header>
    <div className="stack">{adding && <NewTask add={add!} close={() => set(false)} />}{tasks.map((t) => <Card key={t.id} t={t} />)}{children}</div>
  </section>;
}
/** Enter keeps it and waits for the next one; leaving keeps what's typed too. */
function NewTask({ add, close }: { add: (title: string) => void; close: () => void }) {
  const [title, set] = useState(""), keep = () => { if (title.trim()) add(title.trim()); set(""); };
  return <input className="card" autoFocus value={title} onChange={(e) => set(e.target.value)} aria-label="a new task" autoComplete="off" enterKeyHint="done"
    onBlur={() => { keep(); close(); }} onKeyDown={(e) => { if (e.key === "Enter") keep(); if (e.key === "Escape") { e.preventDefault(); close(); } }} />;
}
/** Tasks out of the way until you want them. A search opens it when what you're looking for is inside. */
function Fold({ label, tasks }: { label: string; tasks: Task[] }) {
  const { q } = useUi(), [open, set] = useState(false);
  if (!tasks.length) return null;
  return <details className="rest" open={open || (q !== "" && tasks.some((t) => matches(t, q)))}><summary onClick={(e) => { e.preventDefault(); set(!open); }}>{label}</summary>
    <div className="stack">{tasks.map((t) => <Card key={t.id} t={t} />)}</div></details>;
}
/** What the board of a day shows: what waits, and what's on that day or, today, still being done. */
export function boardOf(tasks: Task[], date: string, today: string): { waits: Task[]; here: Task[] } {
  const doing = (t: Task) => date === today && statusOf(t) === "in progress" && (isCarried(t, today) || !dateOf(t));
  return { waits: date >= today ? backlogOf(tasks, today).sort(order) : [], here: tasks.filter((t) => dateOf(t) === date || doing(t)).sort(order) };
}
export function Board() {
  const { store, tasks, date, today, board } = useUi(), { waits, here } = boardOf(tasks, date, today), by = (s: string) => here.filter((t) => statusOf(t) === s);
  return <div className="side">
    {board && <Column name="backlog" tasks={waits} add={(title) => store.add({ title, level: "day", status: "open" })} />}
    <Column name="to do" status="open" tasks={by("open")} add={(title) => store.add({ title, level: "day", start: date, status: "open" })} />
    <Column name="in progress" tasks={by("in progress")} />
    <Column name="done" tasks={by("done")}><Fold label="partly and dropped" tasks={[...by("partly"), ...by("dropped")]} /></Column>
  </div>;
}
