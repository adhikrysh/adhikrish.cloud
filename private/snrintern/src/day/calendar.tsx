// Three days by the hour, beside the board (one on a phone); and the calendar on its own, filling the window: a week by the hour or a
// month. What's yours is grey and can be picked up and stretched. A meeting is white and can't be moved.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { matches as matchesText } from "../shared/search.tsx";
import { Dot, statusClass, statusOf, Title, usePick, useUi } from "./bits.tsx";
import { clockOf, dateOf, dayMonth, monday, MONTH, monthOf, reach, shift, weekday, type DayModel, type Task } from "./model.ts";
import { clock, lanes, lengthOf, startOf, type Part, type Span } from "./time.ts";

export const PX = 1; // a minute is a pixel
const HOURS = 42; // how wide the hours are, which stay at the left
const TWO = 45; // from this long there is room for the times under the title
const size = (minutes: number) => (minutes < 28 ? " tiny" : "");
const drawn = (t: Task | Part) => "meeting" in t || statusOf(t) !== "dropped";
const times = (t: Task | Part) => `${clock(startOf(t)!)} to ${clock(startOf(t)! + lengthOf(t))}`;

/** The first hour drawn: six, or earlier when something starts earlier. */
export const firstMinute = (tasks: (Task | Part)[], days: string[]) => Math.min(360, ...tasks.filter((t) => drawn(t) && days.includes(dateOf(t)) && startOf(t) !== null).map((t) => Math.floor(startOf(t)! / 60) * 60));

const box = (s: Span, from: number) => ({ top: (s.from - from) * PX, height: Math.max(20, (s.to - s.from) * PX - 2), left: `${(s.lane / s.of) * 100}%`, width: `calc(${100 / s.of}% - 6px)` });
function Mine({ s, from, over, stretch }: { s: Span<Task>; from: number; over: boolean; stretch: number | null }) {
  const { open } = useUi(), t = s.item, { props, more } = usePick(t, "block"), grip = useDraggable({ id: `grip:${t.id}`, data: { kind: "stretch", task: t } });
  const to = stretch === null ? s.to : s.from + stretch, keep = (e: { stopPropagation: () => void }) => e.stopPropagation(); // its edge pulled isn't the block picked up, or opened
  return <div className={`ev mine ${statusClass(t)}${over || statusOf(t) === "done" || statusOf(t) === "partly" ? " past" : ""}${size(to - s.from)}${more}`} style={box({ ...s, to }, from)} {...props}
    role="button" tabIndex={0} onClick={(e) => open({ id: t.id }, e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") open({ id: t.id }, e.currentTarget); }}>
    <b>{t.title}</b>{to - s.from >= TWO && <span>{clock(s.from)} to {clock(to)}</span>}
    <i className="grip" ref={grip.setNodeRef} {...grip.listeners} onClick={keep} onMouseDown={(e) => { keep(e); grip.listeners?.onMouseDown(e); }} onTouchStart={(e) => { keep(e); grip.listeners?.onTouchStart(e); }} />
  </div>;
}
const missed = ({ meeting: { title, place = "" } }: Part, q: string) => (matchesText(`${title} ${place}`, q) ? "" : " nomatch");
function Theirs({ s, from, over }: { s: Span<Part>; from: number; over: boolean }) {
  const { q, open } = useUi(), { meeting } = s.item;
  return <button type="button" className={`ev theirs${over ? " past" : ""}${size(s.to - s.from)}${missed(s.item, q)}`} style={box(s, from)} onClick={(e) => open({ meeting }, e.currentTarget)}><b>{meeting.title}</b>{s.to - s.from >= TWO && <span>{times(s.item)}</span>}</button>;
}
/** This screen's clock, in minutes from midnight. */
function useNow() {
  const read = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }, [now, set] = useState(read);
  useEffect(() => { const id = setInterval(() => set(read()), 20_000); return () => clearInterval(id); }, []);
  return now;
}
function Hours({ date, from, stretch }: { date: string; from: number; stretch: Stretch }) {
  const { tasks, meetings, today, landing } = useUi(), { setNodeRef } = useDroppable({ id: `time:${date}`, data: { kind: "time", date, from } }), now = useNow();
  const here = lanes<Task | Part>([...tasks, ...meetings].filter((t) => drawn(t) && dateOf(t) === date && startOf(t) !== null)), over = (s: Span) => date < today || (date === today && s.to <= now);
  return <div ref={setNodeRef} data-date={date} className="calday">
    {here.map((s, i) => "meeting" in s.item ? <Theirs key={`m${i}`} s={s as Span<Part>} from={from} over={over(s)} /> : <Mine key={s.item.id} s={s as Span<Task>} from={from} over={over(s)} stretch={stretch?.id === s.item.id ? stretch.length : null} />)}
    {landing?.date === date && <div className="landing" style={{ top: (landing.start - from) * PX, height: landing.length * PX - 2 }}>{clock(landing.start)} {landing.title}</div>}
    {date === today && now >= from && <div className="nowline" style={{ top: (now - from) * PX }} />}
  </div>;
}
export type Stretch = { id: number; length: number } | null;
export function Grid({ days, stretch }: { days: string[]; stretch: Stretch }) {
  const { tasks, meetings } = useUi(), from = firstMinute([...tasks, ...meetings], days), hours = Array.from({ length: (1440 - from) / 60 }, (_, i) => from + i * 60);
  return <div className="calbody" data-from={from} style={{ height: (1440 - from) * PX, gridTemplateColumns: `${HOURS}px repeat(${days.length}, minmax(0, 1fr))`, "--hour": `${60 * PX}px` } as React.CSSProperties}>
    <div className="hours">{hours.map((h) => <span key={h} style={{ top: (h - from) * PX }}>{clock(h)}</span>)}</div>
    {days.map((d) => <Hours key={d} date={d} from={from} stretch={stretch} />)}
  </div>;
}

const PHONE = matchMedia("(max-width: 1000px)");
const useDays = () => useSyncExternalStore((f) => { PHONE.addEventListener("change", f); return () => PHONE.removeEventListener("change", f); }, () => (PHONE.matches ? 1 : 3));

/** Beside the board: the board's day first. The arrows move these days and leave the board, so a task on it can go on any of them. */
export function Calendar({ stretch }: { stretch: Stretch }) {
  const { store, date, today } = useUi(), { slug } = store.state.model, [from, set] = useState(date), count = useDays(), box = useRef<HTMLDivElement>(null);
  const days = Array.from({ length: count }, (_, i) => shift(from, i)), day = (d: string) => (d === today ? `/${slug}` : `/${slug}/${d}`);
  const go = (n: number) => { const to = shift(from, n), { first, last } = reach(date); if (to < first || shift(to, count - 1) > last) location.href = day(to); else set(to); };
  useEffect(() => { // it opens an hour before now, or on the morning of another day
    const d = new Date(), first = Number(box.current!.querySelector<HTMLElement>(".calbody")!.dataset.from);
    box.current!.scrollTop = ((date === today ? d.getHours() * 60 + d.getMinutes() : 540) - 60 - first) * PX;
  }, []);
  return <div className="cal2">
    <header style={{ gridTemplateColumns: `${HOURS}px repeat(${count}, minmax(0, 1fr))` }}>
      <span />{days.map((d) => <a key={d} className={`pill${d === date ? "" : " off"}`} href={day(d)}>{weekday(d)} {Number(d.slice(8))}</a>)}
      <nav><button type="button" className="plus" aria-label="a day earlier" onClick={() => go(-1)}>‹</button><button type="button" className="plus" aria-label="a day later" onClick={() => go(1)}>›</button></nav>
      <span />{days.map((d) => <Cell key={d} date={d} untimed board={d === date} />)}
    </header>
    <div className="hoursbox" ref={box}><Grid days={days} stretch={stretch} /></div>
  </div>;
}

/* ---------- the calendar on its own ---------- */
export function Line({ t, timed }: { t: Task; timed: boolean }) {
  const { props, more } = usePick(t, "cell"), at = timed ? clockOf(t.start) : "";
  return <div className={`wt ${statusClass(t)}${more}`} {...props}><Dot t={t} /><Title t={t}>{at && <time>{at} </time>}</Title></div>;
}
/** A day as a box of lines: the month's cells, and the row of things with no time above the hours. The board's own day leaves its tasks to the board. */
function Cell({ date, untimed, board, className = "", children }: { date: string; untimed?: boolean; board?: boolean; className?: string; children?: React.ReactNode }) {
  const { tasks, meetings, q, open } = useUi(), { setNodeRef, isOver } = useDroppable({ id: `cell:${date}`, data: { kind: untimed ? "untimed" : "day", date } });
  const here = [...(board ? [] : tasks), ...meetings].filter((t) => drawn(t) && dateOf(t) === date && (!untimed || startOf(t) === null)).sort((a, b) => (startOf(a) ?? -1) - (startOf(b) ?? -1));
  return <div ref={setNodeRef} data-cell={date} className={`fc${className}${isOver ? " over" : ""}`}>{children}
    {here.map((t, i) => ("meeting" in t ? <button type="button" key={`m${i}`} className={`fe${missed(t, q)}`} onClick={(e) => open({ meeting: t.meeting }, e.currentTarget)}>{clockOf(t.start)} {t.meeting.title}</button> : <Line key={t.id} t={t} timed={!untimed} />))}</div>;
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
    if (now) b.scrollLeft += now.getBoundingClientRect().left - b.getBoundingClientRect().left - (week ? HOURS : 0); // a phone shows part of the week: start on today
    if (week) b.scrollTop = Math.max(0, (now ? hour - 2 : 8) * 60 - 360) * PX;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".pop")) location.href = day(from); };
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
