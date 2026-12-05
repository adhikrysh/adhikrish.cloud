// Bets on a timeline you can zoom: what has room is written out, the rest are dots, and dots too close to tell apart are a number.
import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import "d3-transition";
import { at, DAY, TODAY } from "../shared/dates.ts";
import { standing, tone, type Dated } from "./bet.ts";
import { CARD, CLOSEST, opening, place, ticks, whole, type View } from "./layout.ts";

type Props = { bets: Dated[]; open: (b: Dated, where: DOMRect) => void };

export function Timeline({ bets, open }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const { view, width, height, go } = useView(box, bets);
  const middle = Math.round(height / 2), now = at(TODAY);
  const x = (time: number) => ((time - view.from) / (view.to - view.from)) * width;
  const { cards, groups } = place(bets, view, width, levelsIn(height));
  const show = (b: Dated) => (e: MouseEvent) => open(b, e.currentTarget.getBoundingClientRect());
  const into = (group: Dated[]) => {
    const from = at(group[0].due), to = at(group.at(-1)!.due), room = Math.max(8 * DAY, (to - from) / 4);
    go({ from: from - room, to: to + room });
  };

  return (
    <div className="timeline" ref={box}>
      <i className="axis" style={{ top: middle }} />
      {ticks(view, width).map((t) => <span key={t.time} className={`tick ${t.year ? "jan" : ""}`} style={{ left: x(t.time), top: middle }}>{t.text}</span>)}
      {now >= view.from && now <= view.to && <span className="today" style={{ left: x(now), top: middle - 30 }}>today</span>}
      {cards.map(({ b, x, left, side, level }) => {
        const stem = CARD.stem + level * CARD.height;
        return (
          <div key={b.id}>
            <i className="stem" style={{ left: x, top: side > 0 ? middle - stem : middle, height: stem }} />
            <i className={`dot ${tone(b)}`} style={{ left: x, top: middle }} />
            <button
              className={`bet ${cards.every((c) => c.level === 0) ? "roomy" : ""}`} onClick={show(b)}
              style={{ left, width: CARD.width, ...(side > 0 ? { bottom: height - middle + stem + 6 } : { top: middle + stem + 6 }) }}
            >
              {b.sure !== undefined && <b>{b.sure}%</b>}
              <span className="what">{b.what}</span>
              <small className={tone(b)}>{standing(b)}</small>
            </button>
          </div>
        );
      })}
      {groups.map(({ x: left, bets: [b, ...more] }) =>
        more.length
          ? <button key={b.id} className="many" style={{ left: (left + x(at(more.at(-1)!.due))) / 2, top: middle }} aria-label={`${more.length + 1} bets, zoom in`} onClick={() => into([b, ...more])}>{more.length + 1}</button>
          : <button key={b.id} className={`dot tap ${tone(b)}`} style={{ left, top: middle }} title={b.what} aria-label={b.what} onClick={show(b)} />,
      )}
    </div>
  );
}

const levelsIn = (height: number) => Math.max(1, Math.floor((height / 2 - CARD.stem) / CARD.height));

/** The stretch of time in sight. Scroll or pinch to zoom, drag or swipe to move, double click to go back to the opening one. */
function useView(box: React.RefObject<HTMLDivElement | null>, bets: Dated[]) {
  const all = useMemo(() => whole(bets), [bets]);
  const [state, setState] = useState({ view: all, width: 0, height: 0 });
  const go = useRef<(view: View) => void>(() => {});

  useLayoutEffect(() => {
    const el = box.current!, line = select(el), span = all.to - all.from;
    const behavior: ZoomBehavior<HTMLDivElement, unknown> = zoom<HTMLDivElement, unknown>().on("zoom", ({ transform: t }) => {
      const { clientWidth: width, clientHeight: height } = el, from = all.from - (t.x / t.k / width) * span;
      setState({ width, height, view: { from, to: from + span / t.k } });
    });
    const transform = (v: View) => {
      const k = span / (v.to - v.from);
      return zoomIdentity.translate(((all.from - v.from) / span) * k * el.clientWidth, 0).scale(k);
    };
    const first = () => opening(bets, el.clientWidth, levelsIn(el.clientHeight));
    go.current = (view) => line.transition().duration(320).call(behavior.transform, transform(view));

    line.call(behavior).style("touch-action", "pan-y"); // the zoom would keep every touch for itself
    // one finger going up or down is moving the page, not the timeline
    let start: Touch | null = null, page = false;
    const touch = (e: TouchEvent) => {
      const [one, two] = e.touches;
      if (e.type === "touchstart") { start = two ? null : one; page = false; return; }
      if (start && !two) { page = Math.abs(one.clientY - start.clientY) > Math.abs(one.clientX - start.clientX); start = null; }
      if (page) e.stopPropagation();
    };
    for (const type of ["touchstart", "touchmove"] as const) el.addEventListener(type, touch, { capture: true, passive: true });
    const wheel = line.on("wheel.zoom")!;
    line.on("wheel.zoom", function (this: HTMLDivElement, e: WheelEvent, d: unknown) {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return wheel.call(this, e, d);
      e.preventDefault();
      line.call(behavior.translateBy, -e.deltaX / (el as HTMLDivElement & { __zoom: { k: number } }).__zoom.k, 0);
    });
    line.on("dblclick.zoom", (e: Event) => { if (!(e.target as Element).closest("button")) go.current(first()); });

    const observer = new ResizeObserver(() => {
      const size: [number, number] = [el.clientWidth, el.clientHeight];
      behavior.extent([[0, 0], size]).translateExtent([[0, 0], size]).scaleExtent([1, span / CLOSEST]);
      line.call(behavior.transform, transform(first()));
    });
    observer.observe(el);
    return () => { observer.disconnect(); line.interrupt().on(".zoom", null); for (const type of ["touchstart", "touchmove"] as const) el.removeEventListener(type, touch, { capture: true }); };
  }, [bets, all]);

  return { ...state, go: (view: View) => go.current(view) };
}
