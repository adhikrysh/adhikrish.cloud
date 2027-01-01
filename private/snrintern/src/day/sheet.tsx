// A task, a goal, a vision or a meeting, opened beside what was clicked: everything written on it, and the ways to change it. What
// you pick saves as you pick it and a checklist line as you tick it; the words save together, also when you leave by clicking away.
import { useLayoutEffect, useRef, useState } from "react";
import { Pop } from "../shared/pop.tsx";
import { NAMES, TASK_STATES, statusClass, statusOf, useUi, type Opened } from "./bits.tsx";
import { clockOf, dateOf, dayMonth, feeds, inWeek, isBacklog, isLate, latelyFed, nice, spanOf, visionOf, weekEnd, yearsOf, type Meeting, type Task } from "./model.ts";
import { canLeave, limit, move, takeAlong, toColumn } from "./moves.ts";
import type { Change } from "./store.ts";
import { clock, lengthOf, partsOf, startOf } from "./time.ts";

const CHECK = /^\s*\[( |x|X)\]\s*(.*)$/;
type Cursor = { field: "title" | "description"; offset: number };
function EditableText({ text, edit, start }: { text: string; edit: (cursor: Cursor) => void; start?: number }) {
  return <button type="button" className={text ? "editable" : "editable empty"} onClick={(event) => {
    const { clientX, clientY, currentTarget } = event;
    const caret = event.detail && document.caretPositionFromPoint?.(clientX, clientY);
    const offset = caret && caret.offsetNode === currentTarget.firstChild ? caret.offset : text.length;
    edit({ field: start === undefined ? "title" : "description", offset: (start ?? 0) + offset });
  }}>{text || "write notes here…"}</button>;
}
function Words({ t, edit }: { t: Task; edit: (cursor: Cursor) => void }) {
  const { store } = useUi(), lines = [...(t.description ?? "").matchAll(/[^\n]+/g)];
  const tick = (start: number) => {
    const notes = t.description ?? "";
    store.edit(t.id, { description: notes.slice(0, start) + notes.slice(start).replace(/\[( |x|X)\]/, m => m === "[ ]" ? "[x]" : "[ ]") });
  };
  const urls = (t.links ?? "").split("\n").map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u));
  return <div className="more">
    {!(t.description ?? "").trim() && <EditableText text="" edit={edit} start={0} />}
    {lines.map(({ 0: line, index }) => {
      const match = CHECK.exec(line);
      if (!match) return line.trim() ? <EditableText key={index} text={line} edit={edit} start={index} /> : null;
      return <div key={index} className={`chk${match[1] === " " ? "" : " ok"}`}>
        <input type="checkbox" aria-label={match[2] || "checklist item"} checked={match[1] !== " "} onChange={() => tick(index)} />
        <EditableText text={match[2]} edit={edit} start={index + line.length - match[2].length} />
      </div>;
    })}
    {t.done_when && <p><em>done when</em> {t.done_when}</p>}{t.why && <p><em>why</em> {t.why}</p>}
    {urls.length > 0 && <p><em>links</em> {urls.map((u) => <a key={u} href={u} target="_blank" rel="noopener noreferrer">{u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>)}</p>}
    {t.result && <p><em>result</em> {t.result}</p>}
  </div>;
}
function Edit({ t, cursor, form, close }: { t: Task; cursor: Cursor; form: React.RefObject<HTMLFormElement | null>; close: () => void }) {
  const { store } = useUi();
  useLayoutEffect(() => {
    const field = form.current?.elements.namedItem(cursor.field);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      field.focus();
      field.setSelectionRange(cursor.offset, cursor.offset);
    }
  }, [cursor, form]);
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget), change: Change = {};
    for (const f of ["title", "description"] as const) {
      if (!form.has(f)) continue;
      const now = String(form.get(f)).replaceAll("\r\n", "\n").trim();
      if (now !== (t[f] ?? "").trim() && (now || f !== "title")) change[f] = now || null; // an emptied field is removed; an item keeps its title
    }
    if (Object.keys(change).length) store.edit(t.id, change);
    close();
  };
  return <form ref={form} className="words" onSubmit={save}>
    <input aria-label="title" name="title" defaultValue={t.title} required placeholder="title" />
    <textarea aria-label="notes" name="description" rows={7} defaultValue={t.description ?? ""} placeholder="write notes here…" />
    <p className="acts"><button type="submit">save</button><button type="button" onClick={close}>cancel</button></p>
  </form>;
}
const Pick = ({ names, on, pick }: { names: Record<string, string>; on: string; pick: (s: string) => void }) =>
  <div className="pick">{Object.keys(names).map((s) => <button key={s} type="button" className={on === s ? "on" : ""} aria-pressed={on === s} onClick={() => pick(s)}>{names[s]}</button>)}</div>;

/** A task's status, day, time and length. */
function TaskFields({ t, show }: { t: Task; show: (id: number) => void }) {
  const { store, date, today, board } = useUi(), day = dateOf(t), fixed = !canLeave(t, today), time = clockOf(t.start);
  const go = (m: Parameters<typeof move>[2]) => show(move(store, t.id, m));
  return <>
    {board ? <Pick names={{ backlog: "backlog", ...TASK_STATES }} on={isBacklog(t, today) ? "backlog" : statusOf(t)} pick={(column) => show(toColumn(store, t.id, column, date))} />
      : <Pick names={TASK_STATES} on={statusOf(t)} pick={(status) => go({ status })} />}
    <div className="fields">
      <label>day<input type="date" value={day} disabled={fixed} onChange={(e) => { if (e.target.value) go({ date: e.target.value }); }} /></label>
      <label>time<input type="time" step={900} key={time} defaultValue={time} onBlur={(e) => { const v = e.target.value; if (v !== time) go({ start: v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null }); }} /></label>
      <label>minutes<input type="number" min={5} step={5} key={lengthOf(t)} defaultValue={startOf(t) === null ? "" : lengthOf(t)} disabled={startOf(t) === null} onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 5 && n <= 1440 && n !== lengthOf(t)) go({ length: n }); }} /></label>
    </div></>;
}
/** A goal's status, whether it's the limit of its week, and the way into this week for one that was left open. */
function GoalFields({ t, show }: { t: Task; show: (id: number) => void }) {
  const { store, items } = useUi(), { weeks, now } = store.state.model, week = [...weeks, now].find((w) => inWeek(t, w)), is = t.bottleneck === "yes";
  return <>
    <Pick names={NAMES} on={statusOf(t)} pick={(status) => store.edit(t.id, { status })} />
    <p className="acts">{week && <button type="button" onClick={() => limit(store, t, items.filter((g) => g.level === "week" && inWeek(g, week)), !is)}>{is ? "not the bottleneck" : "make it the bottleneck"}</button>}
      {isLate(t, now) && <button type="button" onClick={() => show(takeAlong(store, t.id))}>take it into this week</button>}</p></>;
}
const WANTED = { open: "still want it", done: "done", dropped: "dropped" };
/** A vision's years, as ages, and the goals that fed it. */
function VisionFields({ t }: { t: Task }) {
  const { store, items, titles } = useUi(), { born, last, slug } = store.state.model, years = yearsOf(t), lately = latelyFed(t, items, titles);
  const place = (from: number, to: number) => { const a = Math.max(born!, Math.min(last!, from)); store.edit(t.id, spanOf(a, Math.max(a, Math.min(last!, to)))); };
  const age = (v: string) => (v === "" ? null : born! + Math.round(Number(v)));
  return <>
    <Pick names={WANTED} on={statusOf(t)} pick={(status) => store.edit(t.id, { status })} />
    {born !== undefined && <div className="fields two">
      <label>from age<input type="number" min={0} max={last! - born} key={`a${years?.from}`} defaultValue={years ? years.from - born : ""} onBlur={(e) => {
        const a = age(e.target.value);
        if (a === (years?.from ?? null)) return;
        if (a === null) store.edit(t.id, { start: null, end: null }); else place(a, years ? Math.max(a, years.to) : a + 4);
      }} /></label>
      <label>to age<input type="number" min={0} max={last! - born} key={`b${years?.to}`} defaultValue={years ? years.to - born : ""} disabled={!years} onBlur={(e) => { const b = age(e.target.value); if (b !== null && b !== years!.to) place(years!.from, b); }} /></label>
    </div>}
    <div className="more lately">{lately.length ? <><em>lately</em>{lately.map((g) => <p key={g.id}><i className={`dot ${statusClass(g)}`} /><a href={`/${slug}/week/${dateOf(g)}`}>{g.title}</a></p>)}</> : <p className="none">no week has fed this yet</p>}</div></>;
}
/** When it is, in words. One waiting in the backlog says from when. */
function When({ t }: { t: Task }) {
  const { today } = useUi(), from = startOf(t), day = dateOf(t);
  if (t.level === "week") return <>{dayMonth(day)} to {dayMonth(weekEnd(t))}</>;
  if (isBacklog(t, today)) return day ? <>from {nice(day)}</> : null;
  return <>{nice(day)}{from !== null && `, ${clock(from)} to ${clock(from + lengthOf(t))}`}{from === null && t.block && `, ${t.block}`}</>;
}
export function AboutMeeting({ m }: { m: Meeting }) {
  const parts = partsOf(m), [first, last] = [parts[0], parts.at(-1)!], day = nice(dateOf(first)), end = nice(dateOf(last)), url = /https?:\/\/\S+/.exec(m.place ?? "")?.[0], place = (m.place ?? "").replace(url ?? "", "").trim();
  return <><h2>{m.title}</h2>
    <p className="when">{first.end ? `${day}, ${clockOf(first.start)} to ${day === end ? "" : `${end}, `}${clockOf(last.end)}` : day === end ? day : `${day} to ${end}`}</p>
    {place && <p className="more">{place}</p>}{url && <a className="join" href={url} target="_blank" rel="noopener noreferrer">join</a>}</>;
}
function AboutItem({ t, show, form, close }: { t: Task; close: () => void; show: (id: number) => void; form: React.RefObject<HTMLFormElement | null> }) {
  const { titles, store } = useUi(), [cursor, edit] = useState<Cursor>(), up = feeds(t, titles), vision = visionOf(t, titles), life = t.level === "life";
  if (cursor) return <Edit t={t} cursor={cursor} form={form} close={() => edit(undefined)} />;
  const remove = () => {
    if (!window.confirm(`delete “${t.title}” and its notes? this can’t be undone.`)) return;
    store.deleteTask(t.id);
    close();
  };
  return <><div className="task-heading">
    <h2><EditableText text={t.title} edit={edit} /></h2>
    {t.level === "day" && <button className="trash" type="button" aria-label="delete task" title="delete task" onClick={remove}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6h16M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7" /></svg>
    </button>}
  </div>
    {!life && <><p className="when"><When t={t} /></p><p className="feeds">{t.serves ? <>{t.serves}{vision && vision !== up && <><i>›</i>{vision.title}</>}</> : "feeds nothing"}</p></>}
    {life ? <VisionFields t={t} /> : t.level === "week" ? <GoalFields t={t} show={show} /> : <TaskFields t={t} show={show} />}
    <Words t={t} edit={edit} /></>;
}
export function Sheet({ what, at, show, close }: { what: Opened; at: DOMRect; show: (id: number) => void; close: () => void }) {
  const { store } = useUi(), form = useRef<HTMLFormElement>(null), t = "id" in what ? store.find(what.id) : undefined;
  if (!t && !("meeting" in what)) return null; // deleted meanwhile
  const leave = () => { if (form.current && !form.current.reportValidity()) return; form.current?.requestSubmit(); close(); };
  return <Pop at={at} close={leave}><div className="sheet">{"meeting" in what ? <AboutMeeting m={what.meeting} /> : <AboutItem key={t!.id} t={t!} show={show} form={form} close={close} />}</div></Pop>;
}
