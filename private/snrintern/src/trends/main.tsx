// A page of numbers: how he is doing in one line on top (form), then every number in a list, and the one you pick as a graph beside it.
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { Chart } from "./chart.tsx";
import { full, weekday } from "./dates.ts";
import type { Form, Made } from "./form.ts";
import { Example, Notes } from "./notes.tsx";
import { everything, sleptOn } from "./numbers.ts";
import { PAGE } from "./page.ts";
import { Pop } from "./pop.tsx";
import { Search } from "./search.tsx";
import type { Series } from "./series.ts";
import { seriesIn, Trends } from "./trends.tsx";

type Opened = { day: string; where: DOMRect };
/** The picked number is in the address, so coming back from a day's page comes back to it. */
const named = (s: Series) => `#${encodeURIComponent(s.name)}`;

function Page() {
  const { form, groups } = useMemo(everything, []);
  const all = groups.flatMap((g) => g.series);
  const [picked, setPicked] = useState(all.find((s) => named(s) === location.hash) ?? all[0]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const pick = (s: Series) => { setPicked(s); history.replaceState(null, "", named(s)); };
  const open = (day: string, where: DOMRect) => setOpened({ day, where });
  const days = PAGE.tables[PAGE.slug]?.day ?? [];
  const things = useMemo(() => [...seriesIn(groups, pick), ...[...days].reverse().map((day) => ({ key: day, name: full(day), about: `${weekday(day)} ${day}`, open: (where: DOMRect) => open(day, where) }))], []);
  const finder = document.getElementById("finder");
  if (!picked) return <p className="empty">nothing yet.</p>;
  return <>
    {finder && createPortal(<Search hint={PAGE.hint} things={things} />, finder)}
    {form && <Chart of={form.line} mark={1} open={open} />}
    <Trends mark={form ? 2 : 1} groups={groups} picked={picked} pick={pick} open={open} />
    <Notes>
      {form && <OfForm form={form} />}
      <li>
        <h3>up and down</h3>
        <p>this week's average, next to your average for the rest of the last 3 months.</p>
        <Example s={all[0]} now="this week" />
        <p>it's green or red only when it moved more than it normally does. anything not measured every day uses its last reading.</p>
      </li>
    </Notes>
    {opened && <Pop at={opened.where} close={() => setOpened(null)}><Day day={opened.day} all={all} /></Pop>}
  </>;
}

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
