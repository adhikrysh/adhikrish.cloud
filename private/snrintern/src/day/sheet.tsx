// A task, a goal, a vision or a meeting, opened beside what was clicked: everything written on it, and the ways to change it. What
// you pick saves as you pick it and a checklist line as you tick it; the words save together, also when you leave by clicking away.
import { useRef, useState } from "react";
import { Pop } from "../shared/pop.tsx";
import { NAMES, statusClass, statusOf, useUi, type Opened } from "./bits.tsx";
import { clockOf, dateOf, dayMonth, feeds, inWeek, isBacklog, isLate, latelyFed, nice, spanOf, visionOf, weekEnd, yearsOf, type Meeting, type Task } from "./model.ts";
import { canLeave, limit, move, takeAlong, toColumn } from "./moves.ts";
import type { Change } from "./store.ts";
import { clock, lengthOf, partsOf, startOf } from "./time.ts";

const CHECK = /^\s*\[( |x|X)\]\s*(.*)$/;
function Words({ t }: { t: Task }) {
  const { store } = useUi(), lines = (t.description ?? "").split("\n");
  const tick = (i: number) => store.edit(t.id, { description: lines.map((l, n) => (n === i ? l.replace(/\[( |x|X)\]/, (m) => (m === "[ ]" ? "[x]" : "[ ]")) : l)).join("\n") });
  const urls = (t.links ?? "").split("\n").map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u));
  return <div className="more">
    {lines.map((l, i) => { const m = CHECK.exec(l); return m ? <label key={i} className={`chk${m[1] === " " ? "" : " ok"}`}><input type="checkbox" checked={m[1] !== " "} onChange={() => tick(i)} />{m[2]}</label> : l.trim() ? <p key={i}>{l}</p> : null; })}
    {t.done_when && <p><em>done when</em> {t.done_when}</p>}{t.why && <p><em>why</em> {t.why}</p>}
    {urls.length > 0 && <p><em>links</em> {urls.map((u) => <a key={u} href={u} target="_blank" rel="noopener noreferrer">{u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>)}</p>}
    {t.result && <p><em>result</em> {t.result}</p>}
  </div>;
}
const AREAS = [["description", "what to do"], ["done_when", "done when"], ["links", "links, one per line"], ["why", "why"], ["result", "result"]] as const;
/** What an item may feed: a task the goals of its week, a goal the visions and its week's bottleneck, a vision nothing. */
function useChoices(t: Task): string[] | null {
  const { store, items } = useUi(), { weeks } = store.state.model, week = weeks.find((w) => inWeek(t, w)) ?? weeks.at(-1);
  if (t.level === "life" || !week) return null;
  const goals = items.filter((g) => g.level === "week" && inWeek(g, week) && g.id !== t.id);
  const named = t.level === "day" ? goals : [...goals.filter((g) => g.bottleneck === "yes"), ...items.filter((v) => v.level === "life" && statusOf(v) !== "dropped")];
  return [...new Set([...(t.serves ? [t.serves] : []), ...named.map((g) => g.title)])];
}
function Edit({ t, form, close }: { t: Task; form: React.RefObject<HTMLFormElement | null>; close: () => void }) {
  const { store } = useUi(), choices = useChoices(t), areas = AREAS.filter(([f]) => t.level !== "life" || f === "description" || f === "why");
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget), change: Change = {};
    for (const f of ["title", "serves", ...AREAS.map(([n]) => n)] as const) {
      if (!form.has(f)) continue;
      const now = String(form.get(f)).replaceAll("\r\n", "\n").trim();
      if (now !== (t[f] ?? "").trim() && (now || f !== "title")) change[f] = now || null; // an emptied field is removed; an item keeps its title
    }
    if (Object.keys(change).length) store.edit(t.id, change);
    close();
  };
  return <form ref={form} className="words" onSubmit={save}>
    <label>title<input name="title" defaultValue={t.title} required /></label>
    {choices && <label>feeds<select name="serves" defaultValue={t.serves ?? ""}><option value="">nothing</option>{choices.map((g) => <option key={g}>{g}</option>)}</select></label>}
    {areas.map(([f, label]) => <label key={f}>{label}<textarea name={f} rows={f === "description" ? 4 : 1} defaultValue={t[f] ?? ""} /></label>)}
    <p className="acts"><button>save</button><button type="button" onClick={close}>cancel</button></p>
  </form>;
}
const Pick = ({ names, on, pick }: { names: Record<string, string>; on: string; pick: (s: string) => void }) =>
  <div className="pick">{Object.keys(names).map((s) => <button key={s} type="button" className={on === s ? "on" : ""} aria-pressed={on === s} onClick={() => pick(s)}>{names[s]}</button>)}</div>;

/** A task's status, day, time and length. */
function TaskFields({ t, show }: { t: Task; show: (id: number) => void }) {
  const { store, date, today, board } = useUi(), day = dateOf(t), fixed = !canLeave(t, today), time = clockOf(t.start);
  const go = (m: Parameters<typeof move>[2]) => show(move(store, t.id, m));
  return <>
    {board ? <Pick names={{ backlog: "backlog", ...NAMES }} on={isBacklog(t, today) ? "backlog" : statusOf(t)} pick={(column) => show(toColumn(store, t.id, column, date))} />
      : <Pick names={NAMES} on={statusOf(t)} pick={(status) => go({ status })} />}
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
function AboutItem({ t, show, form }: { t: Task; show: (id: number) => void; form: React.RefObject<HTMLFormElement | null> }) {
  const { titles } = useUi(), [editing, edit] = useState(false), up = feeds(t, titles), vision = visionOf(t, titles), life = t.level === "life";
  if (editing) return <Edit t={t} form={form} close={() => edit(false)} />;
  return <><h2>{t.title}</h2>
    {!life && <><p className="when"><When t={t} /></p><p className="feeds">{t.serves ? <>{t.serves}{vision && vision !== up && <><i>›</i>{vision.title}</>}</> : "feeds nothing"}</p></>}
    {life ? <VisionFields t={t} /> : t.level === "week" ? <GoalFields t={t} show={show} /> : <TaskFields t={t} show={show} />}
    <Words t={t} />
    <p className="acts"><button type="button" onClick={() => edit(true)}>edit</button></p></>;
}
export function Sheet({ what, at, show, close }: { what: Opened; at: DOMRect; show: (id: number) => void; close: () => void }) {
  const { store } = useUi(), form = useRef<HTMLFormElement>(null), t = "id" in what ? store.find(what.id) : undefined;
  if (!t && !("meeting" in what)) return null; // deleted meanwhile
  const leave = () => { if (form.current && !form.current.reportValidity()) return; form.current?.requestSubmit(); close(); };
  return <Pop at={at} close={leave}><div className="sheet">{"meeting" in what ? <AboutMeeting m={what.meeting} /> : <AboutItem key={t!.id} t={t!} show={show} form={form} />}</div></Pop>;
}
