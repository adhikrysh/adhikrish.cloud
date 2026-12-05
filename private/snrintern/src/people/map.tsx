// The map. css places the names, this draws the lines between them, and d3-zoom does the zooming and dragging.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { select } from "d3-selection";
import { zoom, zoomIdentity } from "d3-zoom";
import "d3-transition";
import type { Node } from "./graph.ts";
import { groups, lines, shared, under } from "./network.ts";

/** Brings someone into sight. */
export type Go = (id: string) => void;
type Props = { lit: Set<string> | null; open: string; pick: (id: string) => void; over: (id: string) => void; go: RefObject<Go> };
const READABLE = 0.8; // it opens no smaller than this, so every name reads; a map taller than that is dragged, or zoomed out of
export const STACKED = "(max-width: 1000px)"; // a phone: the groups under each other, and the page scrolls

export function PeopleMap({ lit, open, pick, over, go }: Props) {
  const box = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  const drawn = useLines(content);
  useZoom(box, content, go);
  const name = (n: Node, small?: string) => (
    <button key={n.id} data-id={n.id} className={lit && !lit.has(n.id) ? "dim" : ""} aria-pressed={n.id === open} onClick={() => pick(n.id === open ? "" : n.id)}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") over(n.id); }} onPointerLeave={() => over("")}>
      {n.label}{small !== undefined && <small>{small}</small>}
    </button>
  );
  const shelf = (which: typeof groups, side: "above" | "below") => (
    <div className={`shelf ${side}`}>
      {which.map((g) => (
        <section key={g.name} style={{ flexGrow: g.people.length, flexBasis: side === "above" ? 0 : 134 * Math.min(g.people.length, 2) }}>
          {g.name && <h2 className={lit ? "dim" : ""}><span className="pill">{g.name}</span></h2>}
          <div className="names">{g.people.map((p) => name(p, under(p) ?? ""))}</div>
        </section>
      ))}
    </div>
  );
  return (
    <div className="map" ref={box}>
      <div className="content" ref={content}>
        <svg aria-hidden>{drawn.map(({ ends: [a, b], d }) => <path key={a + b} d={d} className={lit ? (lit.has(a) && lit.has(b) ? "lit" : "dim") : ""} />)}</svg>
        {shelf(groups.slice(0, 2), "above")}
        {shared.length > 0 && <div className="shared">{shared.map((n) => name(n))}</div>}
        {shelf(groups.slice(2), "below")}
      </div>
    </div>
  );
}

/** A curve for each line, from where css put its two ends. Measured again when the content changes size. */
function useLines(content: RefObject<HTMLDivElement | null>) {
  const [drawn, setDrawn] = useState<{ ends: string[]; d: string }[]>([]);
  useLayoutEffect(() => {
    const root = content.current!;
    const place = (id: string) => { const el = root.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)!; return { x: el.offsetLeft + el.offsetWidth / 2, top: el.offsetTop - 6, bottom: el.offsetTop + el.offsetHeight + 6 }; };
    const curve = (ends: string[]) => {
      const [upper, lower] = ends.map(place).sort((a, b) => a.top - b.top);
      if (lower.top < upper.bottom) { const low = Math.max(upper.bottom, lower.bottom); return `M${upper.x} ${low}C${upper.x} ${low + 22} ${lower.x} ${low + 22} ${lower.x} ${low}`; } // beside each other: under both
      const middle = (upper.bottom + lower.top) / 2;
      return `M${upper.x} ${upper.bottom}C${upper.x} ${middle} ${lower.x} ${middle} ${lower.x} ${lower.top}`;
    };
    const observer = new ResizeObserver(() => setDrawn(lines.map((ends) => ({ ends, d: curve(ends) }))));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  return drawn;
}

/** Scroll or pinch to zoom, drag to move, never past the map's own edge; a double click is back where it opened. */
function useZoom(box: RefObject<HTMLDivElement | null>, content: RefObject<HTMLDivElement | null>, go: RefObject<Go>) {
  useLayoutEffect(() => {
    const el = box.current!, inner = content.current!, view = select(el), stacked = matchMedia(STACKED);
    const behavior = zoom<HTMLDivElement, unknown>().on("zoom", ({ transform: t }) => { inner.style.transform = `translate(${t.x}px,${t.y}px) scale(${t.k})`; });
    const opening = () => { const { clientWidth: w, clientHeight: h } = el, k = Math.max(READABLE, Math.min(1, h / inner.offsetHeight)); return zoomIdentity.translate((w * (1 - k)) / 2, 0).scale(k); };
    const fit = () => {
      if (stacked.matches) { view.on(".zoom", null); inner.style.transform = ""; return; }
      const { clientWidth: w, clientHeight: h } = el, tall = inner.offsetHeight;
      view.call(behavior).on("dblclick.zoom", (e: Event) => { if (!(e.target as Element).closest("button")) view.transition().duration(250).call(behavior.transform, opening()); });
      behavior.extent([[0, 0], [w, h]]).scaleExtent([Math.min(1, h / tall), 3]).translateExtent([[0, 0], [w, tall]]);
      view.call(behavior.transform, opening());
    };
    go.current = (id) => {
      const who = inner.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
      if (!who || stacked.matches) return;
      const at = who.getBoundingClientRect(), b = el.getBoundingClientRect();
      if (at.left < b.left || at.right > b.right || at.top < b.top || at.bottom > b.bottom) view.transition().duration(250).call(behavior.translateTo, who.offsetLeft + who.offsetWidth / 2, who.offsetTop + who.offsetHeight / 2);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => { observer.disconnect(); view.interrupt().on(".zoom", null); };
  }, []);
}
