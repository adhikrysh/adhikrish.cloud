// The weekly page: four weeks, the latest last. Each is its days across, then a line per goal with that goal's tasks under the days
// they're on. Let a task go on another day and it moves there; on another goal's line and it feeds that goal instead.
import { useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { Add, Dot, matches, Title, useUi } from "./bits.tsx";
import { blockFrom } from "./board.tsx";
import { Line } from "./calendar.tsx";
import { anchor, dateOf, dayMonth, feeds, inWeek, isLate, shift, visionOf, weekday, weekEnd, type Task, type Week } from "./model.ts";

const daysOf = (w: Week) => { const out: string[] = []; for (let d = w.start; d <= w.end; d = shift(d, 1)) out.push(d); return out; };

/** One goal's day. `row` is what its tasks feed: the goal, or nothing. */
function Cell({ week, row, date, tasks }: { week: Week; row: Task | null; date: string; tasks: Task[] }) {
  const { today } = useUi(), { setNodeRef, isOver } = useDroppable({ id: `goal:${week.start}:${row?.id ?? "none"}:${date}`, data: { kind: "goal", date, row } });
  return <div ref={setNodeRef} data-day={date} className={`wc${date === today ? " now" : ""}${isOver ? " over" : ""}`}>{tasks.map((t) => <Line key={t.id} t={t} timed={false} />)}</div>;
}
/** What a goal feeds, at the end of its line. A tap leaves only that vision's lines lit. */
function Feeds({ row, late, lit, light }: { row: Task; late: boolean; lit: number | null; light: (id: number | null) => void }) {
  const { titles } = useUi(), vision = visionOf(row, titles), limit = row.bottleneck === "yes" ? "bottleneck" : "";
  return <span className="wf">{late && <b className="late">carried </b>}{vision
    ? <button type="button" aria-pressed={lit === vision.id} onClick={() => light(lit === vision.id ? null : vision.id)}>{[limit, vision.title].filter(Boolean).join(", ")}</button>
    : [limit, "feeds nothing"].filter(Boolean).join(", ")}</span>;
}
function Four({ week, lit, light }: { week: Week; lit: number | null; light: (id: number | null) => void }) {
  const { store, items, tasks, titles, today, q } = useUi(), { now, slug } = store.state.model, days = daysOf(week), isNow = week.start === now.start;
  const mine = tasks.filter((t) => t.source !== "calendar" && inWeek(t, week)).sort((a, b) => blockFrom(a) - blockFrom(b) || Math.abs(a.id) - Math.abs(b.id));
  const goals = items.filter((g) => g.level === "week" && inWeek(g, week)), limit = goals.find((g) => g.bottleneck === "yes");
  // the bottleneck, what attacks it, the rest, then what was carried, and last what this week's tasks feed from anywhere else
  const rank = (g: Task) => (g === limit ? 0 : limit && feeds(g, titles) === limit ? 1 : 2);
  const rows = goals.sort((a, b) => rank(a) - rank(b) || Math.abs(a.id) - Math.abs(b.id)), late = isNow ? items.filter((g) => g.level === "week" && isLate(g, now)) : [];
  const lines = [...new Set([...rows, ...late, ...mine.map((t) => feeds(t, titles)).filter((x) => x !== undefined)])], loose = mine.filter((t) => !feeds(t, titles));
  const line = (row: Task | null, ts: Task[]) => <section key={row?.id ?? "none"} data-goal={row ? anchor(row.title) : ""} aria-label={row?.title ?? "feeds nothing"}
    className={`wl${lit !== null && (!row || (row.id !== lit && visionOf(row, titles)?.id !== lit)) ? " dim" : ""}`}>
    <div className={`wg${q && !(row && matches(row, q)) ? " nomatch" : ""}${row?.bottleneck === "yes" ? " bn" : ""}`}>
      {row ? <>{row.level === "week" ? <Dot t={row} /> : <i />}<Title t={row} />{row.level === "week" && <Feeds row={row} late={late.includes(row)} lit={lit} light={light} />}</> : <><i /><span className="loose">feeds nothing</span></>}</div>
    <div className="w7">{days.map((d) => <Cell key={d} week={week} row={row} date={d} tasks={ts.filter((t) => dateOf(t) === d)} />)}</div></section>;
  return <section className={`wk4${isNow ? " now" : ""}`} aria-label={`${dayMonth(week.start)} to ${dayMonth(week.end)}`}>
    <div className="w7 wd">{days.map((d, i) => <a key={d} className={d === today ? "now" : ""} href={d === today ? `/${slug}` : `/${slug}/${d}`}>{weekday(d)} {i === 0 || d.endsWith("-01") ? dayMonth(d) : Number(d.slice(8))}</a>)}</div>
    {lines.map((g) => line(g, mine.filter((t) => feeds(t, titles) === g)))}
    {loose.length > 0 && line(null, loose)}
    {week.end >= today && <Add what="add a goal" add={(title) => store.add({ title, level: "week", status: "open", start: week.start, end: goals.map(weekEnd).sort().at(-1) ?? week.end })} />}
  </section>;
}
export function Weeks() {
  const { store } = useUi(), { weeks } = store.state.model, [lit, light] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const b = box.current!, today = b.querySelector<HTMLElement>(".wd .now"), goal = location.hash.slice(1), week = b.querySelector(".wk4.now");
    if (today) b.scrollLeft = today.offsetLeft + today.offsetWidth / 2 - b.clientWidth / 2; // a phone shows part of a week: start on today
    const line = goal ? [...b.querySelectorAll(`[data-goal="${CSS.escape(goal)}"]`)].at(-1) : undefined;
    if (line) line.scrollIntoView({ block: "center" });
    else if (week && week.getBoundingClientRect().top > innerHeight * 0.7) week.scrollIntoView(); // full weeks above pushed this one out of sight
  }, []);
  return <div className="scroll" ref={box}><div className="w4">{weeks.map((w) => <Four key={w.start} week={w} lit={lit} light={light} />)}</div></div>;
}
