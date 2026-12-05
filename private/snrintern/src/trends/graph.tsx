// The one graph: lightweight-charts with our colours. It opens on the last 3 months; scroll to zoom, drag to move along.
// One that follows another shows the same days as it, and leaves scrolling to the page.
// It says which days are in view, which is under the pointer, and which was clicked.
import { useEffect, useRef } from "react";
import { ColorType, createChart, LineSeries, type Coordinate, type IChartApi, type ISeriesApi, type MouseEventParams, type Time } from "lightweight-charts";
import { add, at, DAY } from "../shared/dates.ts";
import { everyDay, within, type Point } from "./series.ts";

export type View = { from: string; to: string };

type Props = {
  points: Point[];
  /** measured every day, so a week or more without it is a gap, not a line across */
  broken?: boolean;
  show: (value: number) => string;
  see?: (view: View) => void;
  follow?: View;
  hover: (point: Point | null) => void;
  click: (point: Point, where: DOMRect) => void;
};
const OPENS = 3; // months
const LONG = 30; // days. with more than this a day is narrower than its dot, so the line ends a day early to leave the last one whole
const CROWDED = 60; // more dots than this are a smear
const PAUSE = 200; // ms without a scroll, after which the next one is a new one

export function Graph({ points, broken, show, see, follow, hover, click }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi>(null);
  const line = useRef<ISeriesApi<"Line">>(null);
  const latest = useRef({ points, see, hover, click });
  latest.current = { points, see, hover, click };

  useEffect(() => {
    const colour = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const c = createChart(box.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: colour("--faint"), fontSize: 12, fontFamily: getComputedStyle(document.body).fontFamily, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { borderVisible: false, entireTextOnly: true, scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true, minBarSpacing: 0.1, maxBarSpacing: 80, tickMarkFormatter: tick },
      crosshair: { vertLine: { color: colour("--ghost"), labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
      handleScroll: follow ? false : { vertTouchDrag: false },
      handleScale: !follow,
    });
    const l = c.addSeries(LineSeries, { color: colour("--bright"), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerRadius: 5, pointMarkersRadius: 3 });
    chart.current = c;
    line.current = l;

    const nearest = (e: MouseEventParams<Time>) => {
      if (!e.point || !latest.current.points.length) return null;
      const time = c.timeScale().coordinateToTime((e.sourceEvent?.localX ?? e.point.x) as Coordinate); // the point itself snaps to the left
      return time ? latest.current.points.reduce((a, b) => (Math.abs(at(b.day) - at(String(time))) < Math.abs(at(a.day) - at(String(time))) ? b : a)) : null;
    };
    c.subscribeCrosshairMove((e) => {
      if (e.point && !e.sourceEvent) return; // our own move, to the nearest day that has a number
      const p = nearest(e);
      if (p) c.setCrosshairPosition(p.value, p.day, l);
      latest.current.hover(p);
    });
    c.timeScale().subscribeVisibleLogicalRangeChange((bars) => {
      const first = latest.current.points[0]?.day;
      if (!bars || !first) return;
      const view = { from: add(first, Math.round(bars.from)), to: add(first, Math.round(bars.to)) }; // a bar is a day
      l.applyOptions({ pointMarkersVisible: latest.current.points.filter((p) => p.day >= view.from && p.day <= view.to).length <= CROWDED });
      latest.current.see?.(view);
    });
    c.subscribeClick((e) => {
      const p = nearest(e), { left, top } = box.current!.getBoundingClientRect();
      if (p) latest.current.click(p, new DOMRect(left + (c.timeScale().timeToCoordinate(p.day) ?? 0), top + (l.priceToCoordinate(p.value) ?? 0), 0, 0));
    });
    return () => c.remove();
  }, []);

  useEffect(() => {
    chart.current!.clearCrosshairPosition();
    // a point's colour is the colour of the line that leaves it
    const values = new Map(points.map((p, i) => [p.day, { value: p.value, ...(broken && points[i + 1] && at(points[i + 1].day) - at(p.day) >= 7 * DAY && { color: "transparent" }) }]));
    line.current!.applyOptions({ priceFormat: { type: "custom", formatter: show, minMove: 0.01 } });
    const days = points.length ? everyDay(points) : [];
    line.current!.setData((days.length > LONG ? [...days, add(days.at(-1)!, 1)] : days).map((day) => (values.has(day) ? { time: day, ...values.get(day)! } : { time: day })));
  }, [points, show, broken]);

  useEffect(() => {
    if (!points.length) return;
    const recent = within(points, OPENS);
    if (follow) chart.current!.timeScale().setVisibleRange(follow);
    else if (recent.length < 2 || recent.length === points.length) chart.current!.timeScale().fitContent(); // something not done lately is shown whole
    else chart.current!.timeScale().setVisibleRange({ from: recent[0].day, to: add(points.at(-1)!.day, 1) });
  }, [points, follow]);

  // a scroll that began outside the graph is still moving the page, even as the graph passes under the pointer
  useEffect(() => {
    let last = 0, ours = false, top = scrollY;
    const wheel = (e: WheelEvent) => {
      const inside = box.current!.contains(e.target as Node);
      if (e.timeStamp - last > PAUSE) ours = inside && scrollY === top; // the browser can move the page before it tells us
      last = e.timeStamp;
      if (inside && !ours) e.stopPropagation();
    };
    const stop = new AbortController(), { signal } = stop;
    document.addEventListener("scroll", () => { top = scrollY; }, { signal });
    document.addEventListener("wheel", wheel, { capture: true, passive: true, signal });
    return () => stop.abort();
  }, []);

  return <div className="graph"><div ref={box} /></div>;
}

const tick = (time: Time, kind: number) =>
  new Date(`${time}T00:00`).toLocaleDateString("en-US", kind === 0 ? { year: "numeric" } : kind === 1 ? { month: "short" } : { month: "short", day: "numeric" }).toLowerCase();
