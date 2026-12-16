// The weekly page: four weeks, the latest first, each a list of its goals. A goal says which vision it feeds, or that it feeds none; under
// it, the tasks that feed it. Tasks that feed no goal come last.
import { Add, Dot, matches, Title, useUi } from "./bits.tsx";
import { anchor, dateOf, dayMonth, feeds, inWeek, isLate, visionOf, weekEnd, type Task, type Week } from "./model.ts";

function Tasks({ tasks }: { tasks: Task[] }) {
  const { q } = useUi();
  return <ul className="gt">{tasks.map((t) => <li key={t.id} className={q && !matches(t, q) ? "nomatch" : ""}><Dot t={t} /><Title t={t} /></li>)}</ul>;
}
/** A goal: its circle and title, what vision it feeds, and its tasks. */
function Goal({ g, tasks, late }: { g: Task; tasks: Task[]; late: boolean }) {
  const { titles, q } = useUi(), vision = visionOf(g, titles), through = feeds(g, titles);
  return <li data-goal={anchor(g.title)} className={`goal${g.bottleneck === "yes" ? " bn" : ""}${q && !matches(g, q) ? " nomatch" : ""}`}>
    <div className="gl"><Dot t={g} /><Title t={g} /></div>
    <p className={`gv${vision ? "" : " none"}`}>{late && "carried, "}{g.bottleneck === "yes" && "bottleneck, "}{vision ? (through && through.level === "week" ? `${through.title}, ${vision.title}` : vision.title) : "feeds no vision"}</p>
    {tasks.length > 0 && <Tasks tasks={tasks} />}
  </li>;
}
function OneWeek({ week }: { week: Week }) {
  const { store, items, tasks, titles, today } = useUi(), { now } = store.state.model, isNow = week.start === now.start;
  const mine = tasks.filter((t) => inWeek(t, week)).sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || Math.abs(a.id) - Math.abs(b.id));
  const goals = items.filter((g) => g.level === "week" && inWeek(g, week)), late = isNow ? items.filter((g) => g.level === "week" && isLate(g, now)) : [];
  // the bottleneck, what attacks it, the rest, then what was carried
  const limit = goals.find((g) => g.bottleneck === "yes"), rank = (g: Task) => (g === limit ? 0 : limit && feeds(g, titles) === limit ? 1 : 2), rows = [...goals.sort((a, b) => rank(a) - rank(b) || Math.abs(a.id) - Math.abs(b.id)), ...late];
  const loose = mine.filter((t) => !feeds(t, titles) || feeds(t, titles)!.level !== "week");
  return <section className={`wk${isNow ? " now" : ""}`} aria-label={`${dayMonth(week.start)} to ${dayMonth(week.end)}`}>
    <h2><span className={isNow ? "pill" : "pill outline"}>{dayMonth(week.start)} to {dayMonth(week.end)}</span></h2>
    <ul className="goals">{rows.map((g) => <Goal key={g.id} g={g} late={late.includes(g)} tasks={mine.filter((t) => feeds(t, titles) === g)} />)}</ul>
    {loose.length > 0 && <div className="loose"><p className="gv none">tasks that feed no goal</p><Tasks tasks={loose} /></div>}
    {week.end >= today && <Add what="add a goal" add={(title) => store.add({ title, level: "week", status: "open", start: week.start, end: goals.map(weekEnd).sort().at(-1) ?? week.end })} />}
  </section>;
}
export function Weeks() {
  const { store } = useUi(), { weeks } = store.state.model;
  return <div className="wlist">{[...weeks].reverse().map((w) => <OneWeek key={w.start} week={w} />)}</div>;
}
