// A small card beside whatever was clicked. Escape or a click anywhere else closes it. A finger's tap elsewhere only closes it: it lands on
// a sheet of nothing over the page, since a link it happened to be on would be followed too.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const GAP = 10, EDGE = 12;

export function Pop({ at, close, children }: { at: DOMRect; close: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const put = () => {
      const { offsetWidth: w, offsetHeight: h } = box.current!;
      const right = at.right + GAP, left = at.left - GAP - w;
      const fitsRight = right + w < innerWidth - EDGE;
      const x = fitsRight ? right : left > EDGE ? left : Math.max(EDGE, innerWidth - w - EDGE);
      const y = Math.max(EDGE, Math.min(innerHeight - h - EDGE, at.top - 8));
      setPlace({ left: x, top: y, transformOrigin: `${fitsRight ? "left" : "right"} ${at.top - y + 12}px` });
    };
    put();
    const grown = new ResizeObserver(put); // what's in it can change
    grown.observe(box.current!);
    return () => grown.disconnect();
  }, [at]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") latest.current(); };
    const press = (e: PointerEvent) => { if (e.pointerType !== "touch" && !box.current?.contains(e.target as Node)) latest.current(); };
    addEventListener("keydown", key);
    addEventListener("pointerdown", press, true);
    return () => {
      removeEventListener("keydown", key);
      removeEventListener("pointerdown", press, true);
      before?.focus({ preventScroll: true });
    };
  }, []);

  return <><div className="away" onClick={() => latest.current()} /><div className="pop" role="dialog" ref={box} style={place}>{children}</div></>;
}
