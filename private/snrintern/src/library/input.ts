export type Point = { x: number; y: number };
type Actions = {
  editing(): boolean;
  start(point: Point, eraser: boolean): boolean;
  move(points: Point[]): void;
  finish(): void;
  cancel(): void;
  pan(dx: number, dy: number): void;
  zoom(center: Point, ratio: number): void;
  reset(): void;
  turn(direction: number): void;
  type(point: Point): void;
  typing(): boolean;
  book: boolean;
  settle(): void;
};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const center = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function gestures(stage: HTMLElement, actions: Actions) {
  const fingers = new Map<number, Point>();
  let readingPen: number | undefined,
    pen: number | undefined,
    first: Point | undefined,
    multi = false;
  let lastTap: Point | undefined,
    tapped = 0,
    sawPen = false;
  let touchInk: { id: number; origin: Point; at: number } | undefined;
  const drawing = () => actions.editing() && stage.dataset.tool !== "type";
  let bounds = stage.getBoundingClientRect();
  const point = (e: MouseEvent) => ({ x: e.clientX - bounds.left, y: e.clientY - bounds.top });
  const editor = (e: Event) => e.target instanceof HTMLTextAreaElement;
  let frames = 0,
    wheelTimer = 0,
    wheelX = 0,
    turned = false;
  let lastTime = 0,
    speed = 0;
  function stop() {
    cancelAnimationFrame(frames);
    speed = 0;
  }
  function coast() {
    const now = performance.now(),
      elapsed = Math.min(32, now - lastTime);
    lastTime = now;
    speed *= Math.exp(-elapsed / 210);
    if (Math.abs(speed) < 0.04) {
      actions.settle();
      return;
    }
    actions.pan(0, speed * elapsed);
    frames = requestAnimationFrame(coast);
  }
  function capture(e: PointerEvent) {
    if (stage.isConnected && stage.hasPointerCapture(e.pointerId) === false && e.isTrusted)
      stage.setPointerCapture(e.pointerId);
  }
  stage.onpointerdown = (e) => {
    if (editor(e)) return;
    const stylus = e.pointerType === "pen",
      touch = e.pointerType === "touch";
    if (touch && (readingPen !== undefined || Math.max(e.width, e.height) > 55)) return;
    if (stylus) sawPen = true;
    if (pen !== undefined) {
      // Give a real tip priority over a palm. Undo the provisional stroke
      // if a second fingertip turns the movement into a pinch.
      if (!touchInk || !(stylus || (touch && performance.now() - touchInk.at < 90))) return;
      actions.cancel();
      pen = undefined;
      touchInk = undefined;
    }
    if (actions.typing()) {
      (document.activeElement as HTMLElement)?.blur();
      return;
    }
    if (e.button !== 0 && e.button !== 5 && e.button !== 1) return;
    stop();
    bounds = stage.getBoundingClientRect();
    const p = point(e);
    if (!touch && actions.editing() && e.button !== 1 && !e.altKey) {
      e.preventDefault();
      fingers.clear();
      first = undefined;
      if (actions.start(p, e.button === 5)) {
        pen = e.pointerId;
        capture(e);
      }
      return;
    }
    if (stylus) {
      readingPen = e.pointerId;
      fingers.clear();
      capture(e);
      return;
    }
    if (!touch && e.button === 0 && !e.altKey && (e.target as Element).closest(".textLayer span")) return;

    if (touch && drawing()) {
      // Some third-party pencils report only touch. Keep the first sample
      // until the first move (or lift for dots), so a pinch leaves no ink.
      if (!sawPen && !fingers.size) touchInk = { id: e.pointerId, origin: p, at: performance.now() };
      else touchInk = undefined;
    }
    fingers.set(e.pointerId, p);
    if (fingers.size === 1) {
      first = p;
      multi = false;
      lastTime = performance.now();
    } else {
      multi = true;
      lastTap = undefined;
    }
    if (!touch || actions.editing()) capture(e);
  };
  function beginTouch(e: PointerEvent) {
    if (pen === undefined && touchInk?.id === e.pointerId && actions.start(touchInk.origin, false)) pen = e.pointerId;
  }
  stage.onpointermove = (e) => {
    beginTouch(e);
    if (e.pointerId === pen) {
      if (touchInk) fingers.set(e.pointerId, point(e));
      const events = e.getCoalescedEvents?.();
      const points = events?.map(point) ?? [];
      points.push(point(e));
      actions.move(points);
      return;
    }
    const before = fingers.get(e.pointerId);
    if (!before || pen !== undefined) return;
    const p = point(e);
    fingers.set(e.pointerId, p);
    if (fingers.size === 2) {
      const other = [...fingers].find(([id]) => id !== e.pointerId)![1];
      const a = center(before, other),
        b = center(p, other);
      const d = distance(before, other);
      if (d > 6) actions.zoom(a, distance(p, other) / d);
      actions.pan(b.x - a.x, b.y - a.y);
      return;
    }
    if (multi || !first || (drawing() && e.pointerType === "touch") || distance(first, p) < 4) return;
    const dx = p.x - before.x,
      dy = p.y - before.y;
    if (e.pointerType === "mouse") {
      actions.pan(dx, dy);
      return;
    }
    if (actions.book && Math.abs(p.x - first.x) > Math.abs(p.y - first.y)) return;
    actions.pan(0, dy);
    const now = performance.now();
    speed = 0.6 * speed + (0.4 * dy) / Math.max(6, now - lastTime);
    lastTime = now;
  };
  function up(e: PointerEvent) {
    if (e.type === "lostpointercapture" && stage.hasPointerCapture(e.pointerId)) return;
    const cancelled = e.type !== "pointerup";
    if (!cancelled) beginTouch(e);
    if (touchInk?.id === e.pointerId) touchInk = undefined;
    if (readingPen === e.pointerId) {
      readingPen = undefined;
      return;
    }
    if (pen === e.pointerId) {
      if (!cancelled) actions.move([point(e)]);
      finish();
      return;
    }
    if (!fingers.delete(e.pointerId)) return;
    if (!multi && !cancelled && first && e.pointerType === "touch" && !drawing()) {
      const p = point(e),
        dx = p.x - first.x,
        dy = p.y - first.y;
      if (actions.book && Math.abs(dx) > 48 && Math.abs(dx) > 1.4 * Math.abs(dy)) actions.turn(dx < 0 ? 1 : -1);
      else if (distance(first, p) < 7) {
        const now = performance.now();
        if (actions.editing() && actions.typing() === false && stage.dataset.tool === "type") actions.type(p);
        else if (lastTap && now - tapped < 300 && distance(p, lastTap) < 32) {
          actions.reset();
          lastTap = undefined;
        } else {
          lastTap = p;
          tapped = now;
        }
      } else if (Math.abs(speed) > 0.2 && performance.now() - lastTime < 70) {
        frames = requestAnimationFrame(coast);
      }
    }
    if (!fingers.size) {
      first = undefined;
      actions.settle();
    }
  }
  function finish() {
    stop();
    readingPen = undefined;
    if (pen !== undefined) {
      pen = undefined;
      actions.finish();
    }
    touchInk = undefined;
    fingers.clear();
  }
  stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = up;
  stage.ondblclick = (e) => {
    if (!actions.editing() && !(e.target as Element).closest(".textLayer span")) actions.reset();
  };
  stage.addEventListener(
    "wheel",
    (e) => {
      if (editor(e)) return;
      e.preventDefault();
      if (pen !== undefined) return;
      stop();
      bounds = stage.getBoundingClientRect();
      const units = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bounds.height : 1;
      if (e.ctrlKey || e.metaKey) actions.zoom(point(e), Math.exp(-e.deltaY * units * 0.008));
      else if (actions.book && Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.shiftKey) {
        wheelX += e.deltaX * units;
        if (!turned && Math.abs(wheelX) > 65) {
          actions.turn(Math.sign(wheelX));
          turned = true;
        }
      } else actions.pan(-e.deltaX * units, -e.deltaY * units);
      clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        actions.settle();
        wheelX = 0;
        turned = false;
      }, 140);
    },
    { passive: false },
  );
  return () => {
    clearTimeout(wheelTimer);
    finish();
  };
}
