// A task, a goal or a vision, opened: everything written on it, and the ways to change it. What you pick saves as you pick it and a
// checklist line as you tick it; the words save together.
import { useEffect, useRef, useState } from "react";
import { Dot, NAMES, statusClass, statusOf, useUi } from "./bits.tsx";
import { clockOf, dateOf, dayMonth, feeds, inWeek, isLate, latelyFed, spanOf, visionOf, weekEnd, yearsOf, type Task } from "./model.ts";
import { canLeave, limit, move, takeAlong } from "./moves.ts";
import type { Change } from "./store.ts";
import { lengthOf, startOf } from "./time.ts";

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
function Edit({ t, close }: { t: Task; close: () => void }) {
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
  return <form className="words" onSubmit={save}>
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
  const { store, today, live } = useUi(), day = dateOf(t), fixed = !canLeave(t, today), time = clockOf(t.start);
  const go = (m: Parameters<typeof move>[2]) => show(move(store, t.id, m));
  return <>
    <Pick names={NAMES} on={statusOf(t)} pick={(status) => go({ status, ...(status !== "dropped" && day < today && live && !fixed ? { date: today, start: null } : {}) })} />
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
export function Sheet({ t, show, close }: { t: Task; show: (id: number) => void; close: () => void }) {
  const { titles } = useUi(), box = useRef<HTMLDialogElement>(null), [editing, edit] = useState(false);
  useEffect(() => { box.current!.showModal(); }, []);
  const up = feeds(t, titles), vision = visionOf(t, titles), life = t.level === "life";
  return <dialog ref={box} onClose={close} onClick={(e) => { if (e.target === box.current && !editing) box.current.close(); }}>
    {editing ? <Edit t={t} close={() => edit(false)} /> : <>
      {life ? <h2 className="bt">{t.title}</h2> : <div className="big"><Dot t={t} /><div><h2 className="bt">{t.title}</h2>
        <span className="feeds">{t.serves ? <>{t.serves}{vision && vision !== up && <><i>›</i>{vision.title}</>}</> : "feeds nothing"}{t.level === "week" && `, ${dayMonth(dateOf(t))} to ${dayMonth(weekEnd(t))}`}</span></div></div>}
      <Words t={t} />
      {life ? <VisionFields t={t} /> : t.level === "week" ? <GoalFields t={t} show={show} /> : <TaskFields t={t} show={show} />}
      <p className="acts"><button type="button" onClick={() => edit(true)}>edit</button><button type="button" onClick={() => box.current!.close()}>close</button></p>
    </>}
  </dialog>;
}
