// What training and health have under their main thing: everything listed on the left, and the one you click as a graph on the right,
// with a smaller one for each of its parts.
import { useState } from "react";
import { Change } from "./change.tsx";
import { Chart } from "./chart.tsx";
import type { View } from "./graph.tsx";
import { Mark } from "./notes.tsx";
import type { Thing } from "../shared/search.tsx";
import { average, standing, type Series } from "./series.ts";

/** `together`: its pill also says how its rows did on average. */
export type Group = { name: string; series: Series[]; together?: boolean };
/** `mark`: the footnote on how they're all judged, shown on the first one only. */
type Props = { mark: number; groups: Group[]; picked: Series; pick: (s: Series) => void; open: (day: string, where: DOMRect) => void };

export function Trends({ mark, groups, picked, pick, open }: Props) {
  const [view, see] = useState<View>();
  return (
    <div className="trends">
      <div className="list">
        {groups.map((g, i) => (
          <section key={g.name}>
            <header><span className="pill">{g.name}</span>{g.together && <Together group={g} mark={i ? undefined : mark} />}</header>
            {g.series.map((s, j) => <Row key={s.name} s={s} mark={i + j || g.together ? undefined : mark} on={s === picked} pick={pick} />)}
          </section>
        ))}
      </div>
      <div className="shown">
        <Chart of={picked} open={open} see={see} />
        {picked.facts && picked.facts.length > 0 && <p className="facts">{picked.facts.map((f) => <span key={f}>{f}</span>)}</p>}
        {view && picked.parts && <div className="parts">{picked.parts.map((s) => <Chart key={s.name} of={s} open={open} follow={view} />)}</div>}
      </div>
    </div>
  );
}

function Together({ group, mark }: { group: Group; mark?: number }) {
  const all = group.series.flatMap((s) => standing(s)?.by ?? []);
  return <small>{all.length > 0 && <Change by={average(all)} better="higher" />}{mark && <Mark n={mark} />}</small>;
}

type RowProps = { s: Series; mark?: number; on: boolean; pick: (s: Series) => void };
function Row({ s, mark, on, pick }: RowProps) {
  const at = standing(s);
  return (
    <button className="row" aria-pressed={on} onClick={() => pick(s)}>
      <span>{s.name}</span>
      <b>{s.latest ?? s.show(s.points.at(-1)!.value)}</b>
      <small>{at && <Change by={at.by} better={s.better} normal={at.normal} />}{mark && <Mark n={mark} />}</small>
    </button>
  );
}

/** Every series, for the page's search. A part opens what it's part of. */
export const seriesIn = (groups: Group[], pick: (s: Series) => void): Thing[] =>
  groups.flatMap((g) => g.series.flatMap((s) => [
    { key: `${g.name} ${s.name}`, name: s.name, about: g.name, open: () => pick(s) },
    ...(s.parts ?? []).map((p) => ({ key: `${g.name} ${s.name} ${p.name}`, name: p.name, about: `${g.name}, ${s.name}`, open: () => pick(s) })),
  ]));
