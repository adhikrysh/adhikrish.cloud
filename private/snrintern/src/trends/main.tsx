// A page of numbers: the main thing on top (how he is doing in one line, or which days he trained), then every number in a list, and the
// one you pick as a graph beside it.
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Chart } from "./chart.tsx";
import { full, weekday } from "../shared/dates.ts";
import type { Form, Made } from "./form.ts";
import { Example, Notes } from "./notes.tsx";
import { everything, sleptOn } from "./numbers.ts";
import { PAGE } from "./page.ts";
import { Pop } from "../shared/pop.tsx";
import { Search } from "../shared/search.tsx";
import { Days, Sports } from "./days.tsx";
import { standing, type Series } from "./series.ts";
import { WholeSession } from "./session.tsx";
import { groupsOf, kindsOf, sessionsOf } from "./training.ts";
import { seriesIn, Trends, type Group } from "./trends.tsx";

type Opened = { day: string; where: DOMRect };
const of = PAGE.sessions;
/** The picked number is in the address, so coming back from a day's page comes back to it. */
const idOf = (s: Series) => s.id ?? s.name, inAddress = () => decodeURIComponent(location.hash.slice(1));

function Page() {
  const { form, groups: numbers } = useMemo(everything, []);
  const sessions = useMemo(() => (of ? sessionsOf(of) : []), []), kinds = useMemo(() => (of ? kindsOf(of, sessions) : []), []);
  const [sport, setSport] = useState("");
  const shown = useMemo(() => (sport ? sessions.filter((s) => s.kind === sport) : sessions), [sport]);
  const groups = useMemo(() => [...(sport ? [] : numbers), ...(of ? groupsOf(of, shown) : [])], [shown]);
  const all = groups.flatMap((g) => g.series);
  const [id, setId] = useState(inAddress);
  const picked = all.find((s) => idOf(s) === id) ?? all[0];
  const [opened, setOpened] = useState<Opened | null>(null);
  const pick = (s: Series) => { setId(idOf(s)); history.replaceState(null, "", `#${encodeURIComponent(idOf(s))}`); };
  const open = (day: string, where: DOMRect) => setOpened({ day, where });
  const things = useMemo(() => [
    ...seriesIn(groups, pick),
    ...(of
      ? [...shown].reverse().map((s) => ({ key: `session ${s.id}`, name: s.name, about: `${weekday(s.day)} ${full(s.day)}`, says: [s.day, s.kind, s.sport, ...s.lifts.map((l) => l.exercise), ...of.facts.map((f) => s.value(f.field)), of.notes && s.value(of.notes)].join(" "), open: (where: DOMRect) => open(s.day, where) }))
      : [...(PAGE.tables[PAGE.slug]?.day ?? [])].reverse().map((day) => ({ key: day, name: full(day), about: `${weekday(day)} ${day}`, open: (where: DOMRect) => open(day, where) }))),
  ], [groups]);
  const finder = document.getElementById("finder");
  if (!picked && !sessions.length) return <p className="empty">nothing yet.</p>;
  return <>
    {finder && createPortal(<Search hint={PAGE.hint} things={things} />, finder)}
    {form && <Chart of={form.line} mark={1} open={open} />}
    {of && <><Sports of={of} kinds={kinds} picked={sport} pick={setSport} /><Days of={of} sessions={shown} open={open} /></>}
    {picked && <>
      <Trends mark={form ? 2 : 1} groups={groups} picked={picked} pick={pick} open={open} />
      <Notes>
        {form && <OfForm form={form} />}
        {of ? <OfTimes of={all.find((s) => standing(s)) ?? all[0]} lifts={groups.find((g) => g.together)} /> : <OfWeeks of={all[0]} />}
      </Notes>
    </>}
    {opened && <Pop at={opened.where} close={() => setOpened(null)}>{of ? shown.filter((s) => s.day === opened.day).map((s) => <WholeSession key={s.id} of={of} s={s} />) : <Day day={opened.day} all={all} />}</Pop>}
  </>;
}

/** How a number that comes every day is judged. */
const OfWeeks = ({ of }: { of: Series }) => (
  <li>
    <h3>up and down</h3>
    <p>this week's average, next to your average for the rest of the last 3 months.</p>
    <Example s={of} now="this week" />
    <p>it's green or red only when it moved more than it normally does. anything not measured every day uses its last reading.</p>
  </li>
);
/** How something he trains is judged. */
const OfTimes = ({ of, lifts }: { of: Series; lifts?: Group }) => (
  <li>
    <h3>up and down</h3>
    <p>the last time you did it, next to your average for the other times in the last month.</p>
    <Example s={of} now="last time" />
    {lifts && <p>each day counts your heaviest set. with your own weight it's your most reps, and added weight counts as extra reps. {lifts.name} is the average of its lifts.</p>}
  </li>
);

/** A day's numbers, and the way to its page. */
function Day({ day, all }: { day: string; all: Series[] }) {
  const row = PAGE.tables[PAGE.slug]?.day.lastIndexOf(day) ?? -1, slept = sleptOn(day);
  const numbers = all.flatMap((s) => [s, ...(s.parts ?? [])].flatMap((n) => { const on = n.on?.(day); return on ? [{ key: `${s.name} ${n.name}`, part: n !== s, name: n.name, ...on }] : []; }));
  return <>
    <h2>{weekday(day)} {full(day)}</h2>
    <dl>
      {slept && <div><dt>asleep</dt><dd>{slept}</dd></div>}
      {numbers.map((n) => <div key={n.key} className={n.part ? "of" : ""}><dt>{n.name}</dt><dd>{n.href ? <a href={n.href}>{n.text}</a> : n.text}</dd></div>)}
    </dl>
    {row >= 0 && <p className="whole"><a href={`/${PAGE.slug}/${PAGE.tables[PAGE.slug].id[row]}`}>the whole day</a></p>}
  </>;
}

const Row = ({ m }: { m: Made }) => <tr><td>{m.s.name}</td><td>{m.s.show(m.now)}</td><td>{m.s.show(m.usual)}</td><td>{Math.round(m.score)}</td></tr>;
const Sum = ({ of, score }: { of: string; score: number }) => <tr><td>{of}</td><td /><td /><td>{Math.round(score)}</td></tr>;
/** How this week's form is made. */
const OfForm = ({ form: { line, halves } }: { form: Form }) => (
  <li>
    <h3>form</h3>
    <p>how your body is doing this week, half {halves[0].name} and half {halves[1].name}. 50 is normal for you, and higher is better.</p>
    <table>
      <thead><tr><th /><th>this week</th><th>usually</th><th>score</th></tr></thead>
      <tbody>
        {halves.map((h) => [...h.made.map((m) => <Row key={m.s.name} m={m} />), h.made.length > 1 && <Sum key={h.name} of={`${h.name}, average`} score={h.score} />])}
        <Sum of={`form, average of ${halves[0].name} and ${halves[1].name}`} score={line.points.at(-1)!.value} />
      </tbody>
    </table>
  </li>
);

createRoot(document.getElementById("trends")!).render(<Page />);
