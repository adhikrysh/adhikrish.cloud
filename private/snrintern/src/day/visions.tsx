// The visions page: his life in weeks, and beside it each vision with its years. A vision's weeks are green on the grid; one with no
// time waits under the list until it's given years.
import { useState } from "react";
import { Add, matches, statusOf, useUi } from "./bits.tsx";
import { yearsOf, type Task } from "./model.ts";

/** A vision with no years yet, or dropped: a tap opens it, to give it years or want it again. */
function Chip({ v }: { v: Task }) {
  const { open, q } = useUi();
  return <button type="button" className={`vchip${q && !matches(v, q) ? " nomatch" : ""}`} onClick={(e) => open({ id: v.id }, e.currentTarget)}>{v.title}</button>;
}
const Tray = ({ label, visions }: { label: string; visions: Task[] }) => (visions.length
  ? <section className="tray" aria-label={label}><h2><span className="pill">{label}</span></h2><div>{visions.map((v) => <Chip key={v.id} v={v} />)}</div></section> : null);

const W = 10, COLS = 52, GUTTER = 26; // a week is a pill W wide; a line is a year of his age, from his birthday

/** The date a week of his life starts: `age` years after he was born, and `week` weeks into that year. */
const weekStart = (birth: string, age: number, week: number) => {
  const b = new Date(`${birth}T00:00:00Z`), d = new Date(Date.UTC(b.getUTCFullYear() + age, b.getUTCMonth(), b.getUTCDate()) + week * 7 * 86_400_000);
  return d.toISOString().slice(0, 10);
};
/** His life in weeks: a pill per week, a line per year of his age. Lived is white, to come is grey, and the weeks he means to spend on a
 * vision are green. Point at a vision, or open it, and only its weeks stay green. */
function Life({ visions, lit }: { visions: Task[]; lit: number | null }) {
  const { store, today } = useUi(), { birth, born, last } = store.state.model, years = last! - born! + 1;
  const spans = visions.map((v) => ({ id: v.id, ...(yearsOf(v)!) }));
  const pills: React.ReactNode[] = [];
  for (let age = 0; age < years; age++) for (let w = 0; w < COLS; w++) {
    const from = weekStart(birth!, age, w), to = weekStart(birth!, age, w + 1), year = Number(from.slice(0, 4));
    const state = to <= today ? "lived" : from <= today ? "now" : spans.some((s) => (lit === null || s.id === lit) && s.from <= year && year <= s.to) ? "plan" : "left";
    pills.push(<rect key={`${age}:${w}`} className={state} x={GUTTER + w * W + 1} y={age * W + 1} width={W - 2} height={W - 2} rx={2} />);
  }
  const ages = Array.from({ length: Math.ceil(years / 10) }, (_, i) => i * 10);
  return <svg className="life-weeks" viewBox={`0 0 ${GUTTER + COLS * W} ${years * W}`} role="img" aria-label="his life in weeks">
    {ages.map((a) => <text key={a} x={GUTTER - 8} y={a * W + W - 1.5}>{a}</text>)}{pills}</svg>;
}
/** A vision in the list: its name and its years. Pointing at it lights its weeks; a tap opens it. */
function Row({ v, light }: { v: Task; light: (id: number | null) => void }) {
  const { open, q } = useUi(), y = yearsOf(v)!;
  return <li><button type="button" className={`vrow ${statusOf(v)}${q && !matches(v, q) ? " nomatch" : ""}`} onPointerEnter={() => light(v.id)} onPointerLeave={() => light(null)} onFocus={() => light(v.id)} onBlur={() => light(null)}
    onClick={(e) => { light(v.id); open({ id: v.id }, e.currentTarget); }}><span>{v.title}</span><small>{y.from === y.to ? y.from : `${y.from} to ${y.to}`}</small></button></li>;
}

export function Visions() {
  const { store, items } = useUi(), [lit, light] = useState<number | null>(null);
  const all = items.filter((v) => v.level === "life").sort((a, b) => Math.abs(a.id) - Math.abs(b.id)), kept = all.filter((v) => statusOf(v) !== "dropped");
  const placed = kept.filter(yearsOf).sort((a, b) => yearsOf(a)!.from - yearsOf(b)!.from || a.id - b.id);
  return <div className="lifeview">
    {store.state.model.birth && <Life visions={placed.filter((v) => statusOf(v) !== "done")} lit={lit} />}
    <div className="vlist">
      <ul>{placed.map((v) => <Row key={v.id} v={v} light={light} />)}</ul>
      <Tray label="no time yet" visions={kept.filter((v) => !yearsOf(v))} />
      <Add what="add a vision" add={(title) => store.add({ title, level: "life", status: "open" })} />
      <Tray label="dropped" visions={all.filter((v) => statusOf(v) === "dropped")} />
    </div>
  </div>;
}
