// A graph with its name and how it stands against your usual. Hovering turns that into the day under the pointer.
import { useState } from "react";
import { Change } from "./change.tsx";
import { short, weekday } from "../shared/dates.ts";
import { Graph, type View } from "./graph.tsx";
import { Mark } from "./notes.tsx";
import { standing, type Point, type Series } from "./series.ts";

type Props = { of: Series; open: (day: string, where: DOMRect) => void; see?: (view: View) => void; follow?: View; mark?: number };

export function Chart({ of: s, open, see, follow, mark }: Props) {
  const [under, hover] = useState<Point | null>(null);
  const hovered = under && s.points.includes(under) ? under : null;
  return (
    <section className="chart">
      <h2>
        {s.name}{mark && <Mark n={mark} />}{" "}
        {hovered
          ? <><b>{s.show(hovered.value)}</b> <small>{weekday(hovered.day)} {short(hovered.day)}{hovered.says && `, ${hovered.says}`}</small></>
          : <Standing s={s} />}
      </h2>
      <Graph points={s.points} broken={s.week} show={s.show} see={see} follow={follow} hover={hover} click={(p, where) => open(p.day, where)} />
    </section>
  );
}

function Standing({ s }: { s: Series }) {
  const at = standing(s);
  if (!at) return <b>{s.show(s.points.at(-1)!.value)}</b>;
  const now = s.show(at.now), usual = s.show(at.usual);
  if (now === usual) return <><b>{now}</b> <small>as usual</small></>;
  return <><b>{now}</b> <Change by={at.by} better={s.better} normal={at.normal} points={s.usual !== undefined} /> <small>usually {usual}</small></>;
}
