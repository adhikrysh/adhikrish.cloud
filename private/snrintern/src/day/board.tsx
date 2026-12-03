// The board: in progress, to do, done, and under a fold what was partly done or dropped. Today's also has what was carried.
import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { Dot, statusClass, statusOf, Title, usePick, useUi } from "./bits.tsx";
import { BLOCKS, clockOf, dateOf, isCarried, isMeeting, weekday, type Task } from "./model.ts";
import { startOf } from "./time.ts";

/** A card's own words, also what you hold while dragging. */
export function CardBody({ t }: { t: Task }) {
  const { date, today } = useUi(), when = isCarried(t, today) && dateOf(t) !== date ? <b className="late">from {weekday(dateOf(t))}</b> : clockOf(t.start) || t.block;
  return <div><Title t={t} />{when && <p className="cw">{when}</p>}<span className="feeds">{t.serves || "feeds nothing"}</span></div>;
}
function Card({ t }: { t: Task }) {
  const { props, more } = usePick(t, "card");
  return <div className={`card ${statusClass(t)}${more}`} {...props}><Dot t={t} /><CardBody t={t} /></div>;
}
function Add() {
  const { store, date } = useUi(), [title, set] = useState("");
  return <form className="add" onSubmit={(e) => { e.preventDefault(); if (title.trim()) store.add({ title: title.trim(), level: "day", start: date, status: "open" }); set(""); }}>
    <input value={title} onChange={(e) => set(e.target.value)} placeholder="add a task" aria-label="add a task" autoComplete="off" enterKeyHint="done" /></form>;
}
const blockFrom = (t: Task) => startOf(t) ?? BLOCKS.find(([n]) => n === t.block)?.[1] ?? 1440;
const order = (a: Task, b: Task) => dateOf(a).localeCompare(dateOf(b)) || blockFrom(a) - blockFrom(b) || Math.abs(a.id) - Math.abs(b.id);

function Column({ status, label, tasks }: { status: string; label: string; tasks: Task[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: `status:${status}`, data: { kind: "status", status } });
  return <section ref={setNodeRef} className={`col${isOver ? " over" : ""}`} aria-label={label}>
    <h2><span className="pill">{label}</span></h2>
    {tasks.length ? tasks.map((t) => <Card key={t.id} t={t} />) : <p className="none">nothing</p>}
    {status === "open" && <Add />}
  </section>;
}
export function Board() {
  const { tasks, date, today } = useUi();
  const here = tasks.filter((t) => !isMeeting(t) && (dateOf(t) === date || (date === today && isCarried(t, today)))).sort(order), by = (s: string) => here.filter((t) => statusOf(t) === s);
  const rest = [...by("partly"), ...by("dropped")];
  return <div className="side">
    <Column status="in progress" label="in progress" tasks={by("in progress")} />
    <Column status="open" label="to do" tasks={by("open")} />
    <Column status="done" label="done" tasks={by("done")} />
    {rest.length > 0 && <details className="rest"><summary>partly and dropped</summary><div className="col">{rest.map((t) => <Card key={t.id} t={t} />)}</div></details>}
  </div>;
}
