// The visions page: a life, a line per decade and a column per year. A vision is a bar over its years and keeps its place from one
// decade to the next; one with no time waits on top until it's dragged onto a year.
import { useDndContext, useDraggable, useDroppable } from "@dnd-kit/core";
import { Add, matches, statusOf, useUi } from "./bits.tsx";
import { yearsOf, type DayModel, type Task } from "./model.ts";

const NEW = 5; // years a vision gets when it's first put somewhere
export type Vision = { kind: "vision"; task: Task };
/** The year under the pointer when a bar was picked up: there is only ever one thing held. */
export const grabbed = { year: 0 };
/** Where a vision held over a year would go: the year you grabbed stays under the pointer, and it stays inside the life. */
export function landsOn(v: Task, year: number, { born, last }: DayModel): { from: number; to: number } {
  const was = yearsOf(v), n = was ? was.to - was.from : NEW - 1, from = Math.max(born!, Math.min(last! - n, year - (was ? grabbed.year - was.from : 0)));
  return { from, to: Math.min(last!, from + n) };
}
function usePickVision(v: Task, where: string) {
  const { open, q } = useUi(), { setNodeRef, listeners, isDragging } = useDraggable({ id: `${where}:${v.id}`, data: { kind: "vision", task: v } });
  return { props: { ref: setNodeRef, ...listeners, type: "button" as const, onClick: (e: React.MouseEvent) => open({ id: v.id }, e.currentTarget), title: v.title }, more: `${isDragging ? " lifted" : ""}${q && !matches(v, q) ? " nomatch" : ""}` };
}
function Chip({ v }: { v: Task }) { const { props, more } = usePickVision(v, "chip"); return <button {...props} className={`vchip${more}`}>{v.title}</button>; }
function Bar({ v, decade, top, thisYear }: { v: Task; decade: number; top: number; thisYear: number }) {
  const { props, more } = usePickVision(v, `bar${decade}`), { from, to } = yearsOf(v)!, a = Math.max(from, decade), b = Math.min(to, decade + 9);
  const live = from <= thisYear && thisYear <= to && statusOf(v) !== "done";
  return <button {...props} className={`vbar${from < decade ? " cl" : ""}${to > decade + 9 ? " cr" : ""}${live ? " live" : ""}${more}`} style={{ left: `${(a - decade) * 10}%`, width: `${(b - a + 1) * 10}%`, top }}>{v.title}</button>;
}
function Year({ year, age, className }: { year: number; age: number; className: string }) {
  const { setNodeRef } = useDroppable({ id: `year:${year}`, data: { kind: "year", year } });
  return <div ref={setNodeRef} data-year={year} className={`yr${className}`}><span>{age}</span></div>;
}
const Tray = ({ label, visions }: { label: string; visions: Task[] }) => (visions.length
  ? <section className="tray" aria-label={label}><h2><span className="pill">{label}</span></h2><div>{visions.map((v) => <Chip key={v.id} v={v} />)}</div></section> : null);

export function Visions() {
  const { store, items, today } = useUi(), model = store.state.model, { born, last } = model, { active, over } = useDndContext();
  const all = items.filter((v) => v.level === "life").sort((a, b) => Math.abs(a.id) - Math.abs(b.id)), kept = all.filter((v) => statusOf(v) !== "dropped");
  const placed = kept.filter(yearsOf).sort((a, b) => yearsOf(a)!.from - yearsOf(b)!.from || yearsOf(b)!.to - yearsOf(a)!.to || a.id - b.id);
  const thisYear = Number(today.slice(0, 4)), through = (Date.parse(today) - Date.parse(`${thisYear}-01-01`)) / (366 * 86_400_000);
  const lane = new Map<number, number>(), clash = (a: Task, b: Task) => yearsOf(a)!.from <= yearsOf(b)!.to && yearsOf(b)!.from <= yearsOf(a)!.to;
  for (const v of placed) { let l = 0; while (placed.some((o) => lane.get(o.id) === l && clash(o, v))) l++; lane.set(v.id, l); }
  const held = active?.data.current as Vision | undefined, year = over?.data.current?.year as number | undefined;
  const landing = held?.kind === "vision" && year !== undefined ? landsOn(held.task, year, model) : null;
  const decades: number[] = []; for (let d = born!; d <= last!; d += 10) decades.push(d);
  return <>
    <Tray label="no time yet" visions={kept.filter((v) => !yearsOf(v))} />
    <div className="decades">{decades.map((d) => {
      const here = placed.filter((v) => yearsOf(v)!.from <= d + 9 && yearsOf(v)!.to >= d), lanes = [...new Set(here.map((v) => lane.get(v.id)!))].sort((a, b) => a - b);
      return <div className="dec" key={d}><small>{d}</small><div className="yrs" style={{ height: 26 + lanes.length * 27 }}>
        {Array.from({ length: 10 }, (_, i) => d + i).map((y) => (y > last! ? <div key={y} className="yr end" /> : <Year key={y} year={y} age={y - born!}
          className={`${y < thisYear ? " past" : ""}${y === thisYear ? " now" : ""}${landing && landing.from <= y && y <= landing.to ? " over" : ""}`} />))}
        {d <= thisYear && thisYear <= d + 9 && <i className="nowv" style={{ left: `${(thisYear - d + through) * 10}%` }} />}
        {here.map((v) => <Bar key={v.id} v={v} decade={d} thisYear={thisYear} top={22 + lanes.indexOf(lane.get(v.id)!) * 27} />)}</div></div>;
    })}</div>
    <Add what="add a vision" add={(title) => store.add({ title, level: "life", status: "open" })} />
    <Tray label="dropped" visions={all.filter((v) => statusOf(v) === "dropped")} />
  </>;
}
