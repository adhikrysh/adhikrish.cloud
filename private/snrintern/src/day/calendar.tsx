// The day by the hour, beside the board; and the calendar on its own, filling the window: a week by the hour or a month.
// What's yours is solid and can be picked up and stretched. A meeting is striped and can't be moved.
import { useEffect, useRef, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { Dot, statusClass, statusOf, Title, usePick, useUi } from "./bits.tsx";
import { clockOf, dateOf, dayMonth, monday, MONTH, monthOf, shift, weekday, type DayModel, type Task } from "./model.ts";
import { clock, lanes, lengthOf, startOf, type Part, type Span } from "./time.ts";

export const PX = 54 / 60; // an hour is 54px
const SHORT = 45; // up to this long, the title and times share a line
const drawn = (t: Task | Part) => "meeting" in t || statusOf(t) !== "dropped";
const times = (t: Task | Part) => `${clock(startOf(t)!)} to ${clock(startOf(t)! + lengthOf(t))}`;

/** The first hour drawn: six, or earlier when something starts earlier. */
export const firstMinute = (tasks: (Task | Part)[], days: string[]) => Math.min(360, ...tasks.filter((t) => drawn(t) && days.includes(dateOf(t)) && startOf(t) !== null).map((t) => Math.floor(startOf(t)! / 60) * 60));

const box = (s: Span, from: number) => ({ top: (s.from - from) * PX, height: Math.max(20, (s.to - s.from) * PX - 2), left: `${(s.lane / s.of) * 100}%`, width: `calc(${100 / s.of}% - 3px)` });
function Mine({ s, from, stretch }: { s: Span<Task>; from: number; stretch: number | null }) {
  const { props, more } = usePick(s.item, "block"), grip = useDraggable({ id: `grip:${s.item.id}`, data: { kind: "stretch", task: s.item } });
  const style = box(stretch === null ? s : { ...s, to: s.from + stretch }, from);
  return <div className={`ev mine ${statusClass(s.item)}${s.to - s.from <= SHORT ? " short" : ""}${more}`} style={style} {...props}>
    <Dot t={s.item} /><Title t={s.item} /><span>{stretch === null ? times(s.item) : `${clock(s.from)} to ${clock(s.from + stretch)}`}</span>
    <i className="grip" ref={grip.setNodeRef} {...grip.listeners} onMouseDown={(e) => { e.stopPropagation(); grip.listeners?.onMouseDown(e); }} onTouchStart={(e) => { e.stopPropagation(); grip.listeners?.onTouchStart(e); }} />
  </div>;
}
const missed = ({ meeting: { title, place = "" } }: Part, q: string) => (q.toLowerCase().split(/\s+/).every((w) => `${title} ${place}`.toLowerCase().includes(w)) ? "" : " nomatch");
const Meeting = ({ s, from }: { s: Span<Part>; from: number }) => {
  const { q } = useUi();
  return <div className={`ev theirs${s.to - s.from <= SHORT ? " short" : ""}${missed(s.item, q)}`} style={box(s, from)}><b>{s.item.meeting.title}</b><span>{times(s.item)}</span></div>;
};
/** The day's own page: what lasts all day, above the hours. */
export function AllDay({ date }: { date: string }) {
  const { meetings, q } = useUi(), here = meetings.filter((m) => m.start === date);
  return here.length ? <div className="allday">{here.map((m, i) => <p key={i} className={`theirs${missed(m, q)}`}>{m.meeting.title}</p>)}</div> : null;
}

function Now({ from }: { from: number }) {
  const [now, set] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => set(new Date()), 30_000); return () => clearInterval(id); }, []);
  const m = now.getHours() * 60 + now.getMinutes();
  return m < from ? null : <div className="nowline" style={{ top: (m - from) * PX }} />;
}
function Hours({ date, from, stretch }: { date: string; from: number; stretch: Stretch }) {
  const { tasks, meetings, today, landing } = useUi(), { setNodeRef, isOver } = useDroppable({ id: `time:${date}`, data: { kind: "time", date, from } });
  return <div ref={setNodeRef} data-date={date} className={`calday${isOver ? " over" : ""}`} style={{ "--hour": `${60 * PX}px` } as React.CSSProperties}>
    {date === today && <Now from={from} />}
    {lanes<Task | Part>([...tasks, ...meetings].filter((t) => drawn(t) && dateOf(t) === date && startOf(t) !== null)).map((s, i) => "meeting" in s.item ? <Meeting key={`m${i}`} s={s as Span<Part>} from={from} /> : <Mine key={s.item.id} s={s as Span<Task>} from={from} stretch={stretch?.id === s.item.id ? stretch.length : null} />)}
    {landing?.date === date && <div className="landing" style={{ top: (landing.start - from) * PX, height: landing.length * PX - 2 }}>{clock(landing.start)} to {clock(landing.start + landing.length)} {landing.title}</div>}
  </div>;
}
export type Stretch = { id: number; length: number } | null;
export function Grid({ days, stretch }: { days: string[]; stretch: Stretch }) {
  const { tasks, meetings } = useUi(), from = firstMinute([...tasks, ...meetings], days), hours = Array.from({ length: (1440 - from) / 60 }, (_, i) => from + i * 60);
  return <div className="calbody" style={{ height: (1440 - from) * PX, gridTemplateColumns: `42px repeat(${days.length}, minmax(0, 1fr))` }}>
    <div className="hours">{hours.map((h) => <span key={h} style={{ top: (h - from) * PX }}>{clock(h)}</span>)}</div>
    {days.map((d) => <Hours key={d} date={d} from={from} stretch={stretch} />)}
  </div>;
}

/* ---------- the calendar on its own ---------- */
export function Line({ t, timed }: { t: Task; timed: boolean }) {
  const { props, more } = usePick(t, "cell"), at = timed ? clockOf(t.start) : "";
  return <div className={`wt ${statusClass(t)}${more}`} {...props}><Dot t={t} /><Title t={t}>{at && <time>{at} </time>}</Title></div>;
}
/** A day as a box of lines: the month's cells, and the week's row of things with no time. */
function Cell({ date, untimed, className = "", children }: { date: string; untimed?: boolean; className?: string; children?: React.ReactNode }) {
  const { tasks, meetings, q } = useUi(), { setNodeRef, isOver } = useDroppable({ id: `cell:${date}`, data: { kind: untimed ? "untimed" : "day", date } });
  const here = [...tasks, ...meetings].filter((t) => drawn(t) && dateOf(t) === date && (!untimed || startOf(t) === null)).sort((a, b) => (startOf(a) ?? -1) - (startOf(b) ?? -1));
  return <div ref={setNodeRef} data-cell={date} className={`fc${className}${isOver ? " over" : ""}`}>{children}
    {here.map((t, i) => ("meeting" in t ? <p key={`m${i}`} className={`fe${missed(t, q)}`}>{clockOf(t.start)} {t.meeting.title}</p> : <Line key={t.id} t={t} timed={!untimed} />))}</div>;
}
export function Full({ model, stretch }: { model: DayModel; stretch: Stretch }) {
  const { slug, date, today, calendar, from = today } = model, body = useRef<HTMLDivElement>(null), week = calendar === "week";
  const days = Array.from({ length: 7 }, (_, i) => shift(monday(date), i)), month = monthOf(date);
  const cells: string[] = []; for (let d = month.first; d <= month.last; d = shift(d, 1)) cells.push(d);
  const day = (d: string) => (d === today ? `/${slug}` : `/${slug}/${d}`), to = (d: string, c = calendar) => `/${slug}/${d}?calendar=${c}&from=${from}`;
  const step = (n: number) => { if (week) return shift(date, 7 * n); const [y, m] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  useEffect(() => {
    document.body.classList.add("isfull");
    const b = body.current!, now = b.querySelector<HTMLElement>(".now"), hour = new Date().getHours();
    if (now) b.scrollLeft = now.offsetLeft - 60; // a phone shows part of the week: start on today
    if (week) b.scrollTop = Math.max(0, (now ? hour - 2 : 8) * 60 - 360) * PX;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) location.href = day(from); };
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); document.body.classList.remove("isfull"); };
  }, []);
  return <div className="full1">
    <header><a className="arrow" href={day(from)} aria-label="back to the day">←</a><a className="arrow" href={to(step(-1))} aria-label="earlier">‹</a>
      <b>{week ? `${dayMonth(days[0])} to ${dayMonth(days[6])}` : MONTH(date)}</b><a className="arrow" href={to(step(1))} aria-label="later">›</a>
      <nav className="horizons">{(["week", "month"] as const).map((c) => <a key={c} className={c === calendar ? "on" : ""} href={to(date, c)}>{c}</a>)}</nav></header>
    <div className="fbody" ref={body}><div className="fin">{week
      ? <><div className="calhead">
        <span />{days.map((d) => <a key={d} className={d === today ? "now" : ""} href={day(d)}>{weekday(d)} {dayMonth(d)}</a>)}
        <span />{days.map((d) => <Cell key={d} date={d} untimed />)}</div><Grid days={days} stretch={stretch} /></>
      : <div className="fm">{days.map((d) => <small key={d}>{weekday(d)}</small>)}
        {cells.map((d) => <Cell key={d} date={d} className={`${d.slice(0, 7) === date.slice(0, 7) ? "" : " out"}${d === today ? " now" : ""}`}><a className="dn" href={day(d)}>{Number(d.slice(8))}</a></Cell>)}</div>}
    </div></div>
  </div>;
}
