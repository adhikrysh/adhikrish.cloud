// How often: a pill for each day, lit if he trained. As many days as fit, up to a year. A sport's button leaves only that sport.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { add, at, DAY, MONTHS, short, TODAY, weekday } from "../shared/dates.ts";
import type { SessionsOf } from "./model.ts";
import { lengthOf, type Session } from "./training.ts";

type SportsProps = { of: SessionsOf; kinds: string[]; picked: string; pick: (kind: string) => void };
export const Sports = ({ of, kinds, picked, pick }: SportsProps) => (
  <div className="sports" role="group" aria-label="sport">
    {["", ...kinds].map((k) => <button key={k} aria-pressed={k === picked} onClick={() => pick(k)}>{k ? of.names[k] ?? k : "all"}</button>)}
  </div>
);

type Props = { of: SessionsOf; sessions: Session[]; open: (day: string, where: DOMRect) => void };
const PILL = 3.6; // px a day needs
const MONTH = 28; // px a month's name needs

export function Days({ of, sessions, open }: Props) {
  const line = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hot, setHot] = useState<string | null>(null);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => setWidth(line.current!.clientWidth));
    watch.observe(line.current!);
    return () => watch.disconnect();
  }, []);

  const count = Math.max(1, Math.min(365, Math.floor(width / PILL))), first = add(TODAY, 1 - count);
  const days = Array.from({ length: count }, (_, i) => add(first, i));
  const trained = new Set(sessions.map((s) => s.day)), lit = days.filter((d) => trained.has(d));
  const index = (day: string) => Math.round((at(day) - at(first)) / DAY), place = (day: string) => (index(day) + 0.5) / count;

  const nearest = (x: number) => {
    const { left, width } = line.current!.getBoundingClientRect(), under = (x - left) / width;
    return lit.length ? lit.reduce((a, b) => (Math.abs(place(b) - under) < Math.abs(place(a) - under) ? b : a)) : null;
  };
  const show = (day: string | null) => { if (day) open(day, line.current!.children[index(day)].getBoundingClientRect()); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter") show(hot);
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setHot(hot ? lit[lit.indexOf(hot) + step] ?? hot : lit.at(-1) ?? null);
  };
  const did = (day: string) => sessions.filter((s) => s.day === day).map((s) => [s.name, lengthOf(of, s)].filter(Boolean).join(" ")).join(", ");

  return (
    <div className="days-line">
      <div className="pills" ref={line} tabIndex={0} role="group" aria-label="the days you trained. arrow keys to move, enter to open"
        onPointerMove={(e) => setHot(nearest(e.clientX))} onPointerLeave={() => setHot(null)} onBlur={() => setHot(null)} onClick={(e) => show(nearest(e.clientX))} onKeyDown={key}>
        {days.map((d) => <i key={d} className={`${trained.has(d) ? "did" : ""}${d === hot ? " hot" : ""}`} />)}
      </div>
      <div className="under">
        {hot
          ? <span className="now" style={place(hot) > 0.5 ? { right: `${(1 - place(hot)) * 100}%` } : { left: `${place(hot) * 100}%` }}>{weekday(hot)} {short(hot)}, {did(hot)}</span>
          : days.map((d) => d.endsWith("-01") && <span key={d} style={(1 - place(d)) * width < MONTH ? { right: 0 } : { left: `${place(d) * 100}%` }}>{MONTHS[+d.slice(5, 7) - 1]}</span>)}
      </div>
    </div>
  );
}
