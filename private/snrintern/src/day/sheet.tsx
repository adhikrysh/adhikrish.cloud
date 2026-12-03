// A task, opened: everything written on it, and the ways to change it. The status, day and time save as you pick them and a
// checklist line as you tick it; the words save together.
import { useEffect, useRef, useState } from "react";
import { Dot, NAMES, statusOf, useUi } from "./bits.tsx";
import { clockOf, dateOf, type Goal, type Task } from "./model.ts";
import { canLeave, move } from "./moves.ts";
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
function Edit({ t, goals, close }: { t: Task; goals: Goal[]; close: () => void }) {
  const { store } = useUi();
  const save = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget), change: Change = {};
    for (const f of ["title", "serves", ...AREAS.map(([n]) => n)] as const) {
      const now = String(form.get(f) ?? "").replaceAll("\r\n", "\n").trim();
      if (now !== (t[f] ?? "").trim() && (now || f !== "title")) change[f] = now || null; // an emptied field is removed; a task keeps its title
    }
    if (Object.keys(change).length) store.edit(t.id, change);
    close();
  };
  const choices = goals.filter((g) => g.now || g.title === t.serves);
  return <form className="words" onSubmit={save}>
    <label>title<input name="title" defaultValue={t.title} required /></label>
    <label>feeds<select name="serves" defaultValue={t.serves ?? ""}><option value="">nothing</option>{t.serves && !choices.some((g) => g.title === t.serves) && <option>{t.serves}</option>}{choices.map((g) => <option key={g.title}>{g.title}</option>)}</select></label>
    {AREAS.map(([f, label]) => <label key={f}>{label}<textarea name={f} rows={f === "description" ? 4 : 1} defaultValue={t[f] ?? ""} /></label>)}
    <p className="acts"><button>save</button><button type="button" onClick={close}>cancel</button></p>
  </form>;
}
export function Sheet({ t, goals, show, close }: { t: Task; goals: Goal[]; show: (id: number) => void; close: () => void }) {
  const { store, date, today } = useUi(), box = useRef<HTMLDialogElement>(null), [editing, edit] = useState(false);
  useEffect(() => { box.current!.showModal(); }, []);
  const goal = goals.find((g) => g.title === t.serves), day = dateOf(t), fixed = !canLeave(t, today);
  const go = (m: Parameters<typeof move>[2]) => show(move(store, t.id, m));
  const setStatus = (status: string) => go({ status, ...(status !== "dropped" && day < today && date === today && !fixed ? { date: today, start: null } : {}) });
  const time = clockOf(t.start);
  return <dialog ref={box} onClose={close} onClick={(e) => { if (e.target === box.current && !editing) box.current.close(); }}>
    {editing ? <Edit t={t} goals={goals} close={() => edit(false)} /> : <>
      <div className="big"><Dot t={t} /><div><h2 className="bt">{t.title}</h2><span className="feeds">{t.serves ? <>{t.serves}{goal?.vision && <><i>›</i>{goal.vision}</>}</> : "feeds nothing"}</span></div></div>
      <Words t={t} />
      <div className="pick">{Object.keys(NAMES).map((s) => <button key={s} type="button" className={statusOf(t) === s ? "on" : ""} aria-pressed={statusOf(t) === s} onClick={() => setStatus(s)}>{NAMES[s]}</button>)}</div>
      <div className="fields">
        <label>day<input type="date" value={day} disabled={fixed} onChange={(e) => { if (e.target.value) go({ date: e.target.value }); }} /></label>
        <label>time<input type="time" step={900} key={time} defaultValue={time} onBlur={(e) => { const v = e.target.value; if (v !== time) go({ start: v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null }); }} /></label>
        <label>minutes<input type="number" min={5} step={5} key={lengthOf(t)} defaultValue={startOf(t) === null ? "" : lengthOf(t)} disabled={startOf(t) === null} onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 5 && n <= 1440 && n !== lengthOf(t)) go({ length: n }); }} /></label>
      </div>
      <p className="acts"><button type="button" onClick={() => edit(true)}>edit</button><button type="button" onClick={() => box.current!.close()}>close</button></p>
    </>}
  </dialog>;
}
