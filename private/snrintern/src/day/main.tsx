// The daily page in the browser: the board beside the day, or the calendar on its own, over the data the worker put in the page.
import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent } from "@dnd-kit/core";
import { UiContext, type Landing, type Ui } from "./bits.tsx";
import { Board } from "./board.tsx";
import { Full, Grid, PX, type Stretch } from "./calendar.tsx";
import { dateOf, isCarried, type Task } from "./model.ts";
import { canLeave, move } from "./moves.ts";
import { Search } from "./search.tsx";
import { Sheet } from "./sheet.tsx";
import { read, Store, useStore } from "./store.ts";
import { lengthOf, snap, STEP } from "./time.ts";

type Held = { kind: "move" | "stretch"; task: Task };
type Zone = { kind: "status"; status: string } | { kind: "time"; date: string; from: number } | { kind: "day" | "untimed"; date: string };
const held = (e: { active: DragMoveEvent["active"] }) => e.active.data.current as Held;

/** Where a block would land: its top edge, measured against the day as it is on screen now (it may have scrolled). */
function landingAt(e: DragMoveEvent, today: string): Landing | null {
  const zone = e.over?.data.current as Zone | undefined, { kind, task } = held(e), top = e.active.rect.current.translated?.top;
  if (kind !== "move" || zone?.kind !== "time" || top === undefined || (zone.date !== dateOf(task) && !canLeave(task, today))) return null;
  const day = document.querySelector(`[data-date="${zone.date}"]`)!.getBoundingClientRect(), length = lengthOf(task);
  const start = Math.max(zone.from, Math.min(1440 - STEP, snap(zone.from + (top - day.top) / PX)));
  return { date: zone.date, start, length, title: task.title };
}
const stretched = (e: DragMoveEvent): Stretch => (held(e).kind === "stretch" ? { id: held(e).task.id, length: Math.max(STEP, snap(lengthOf(held(e).task) + e.delta.y / PX)) } : null);
const same = (a: object | null, b: object | null) => JSON.stringify(a) === JSON.stringify(b);

function App({ store }: { store: Store }) {
  const { model, tasks, problem } = useStore(store), { date, today } = model;
  const [open, setOpen] = useState<number | null>(null), [q, setQ] = useState("");
  const [drag, setDrag] = useState<Held | null>(null), [landing, setLanding] = useState<Landing | null>(null), [stretch, setStretch] = useState<Stretch>(null);
  // a mouse picks up after a few pixels; a finger after a short hold, so the page still scrolls
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }));
  const show = useCallback((id: number) => setOpen(id), []);
  const ui = useMemo<Ui>(() => ({ store, date, today, tasks, q, open: show, landing }), [store, date, today, tasks, q, show, landing]);

  const over = () => { setDrag(null); setLanding(null); setStretch(null); };
  // a move still names the zone it came from, so crossing into one is followed too
  const follow = (e: DragMoveEvent) => { const l = landingAt(e, today), s = stretched(e); setLanding((was) => (same(was, l) ? was : l)); setStretch((was) => (same(was, s) ? was : s)); };
  const drop = (e: DragEndEvent) => {
    over();
    const { kind, task } = held(e), zone = e.over?.data.current as Zone | undefined;
    if (kind === "stretch") return void move(store, task.id, { length: stretched(e)!.length });
    if (!zone) return;
    if (zone.kind === "status") {
      const carried = isCarried(task, today) && date === today;
      if (zone.status === (task.status ?? "open") && !(carried && zone.status === "open")) return; // an old task let go on to do is planned for today
      return void move(store, task.id, { status: zone.status, ...(carried ? { date, start: null } : {}) });
    }
    if (zone.kind === "time") { const at = landingAt(e, today); return at ? void move(store, task.id, { date: at.date, start: at.start }) : undefined; }
    move(store, task.id, { date: zone.date, ...(zone.kind === "untimed" ? { start: null } : {}) });
  };
  const t = open === null ? undefined : store.find(open), slot = document.querySelector("#day-search");
  return <UiContext value={ui}>
    {slot && createPortal(<Search slug={model.slug} shown={tasks.filter((x) => dateOf(x) === date || (date === today && isCarried(x, today)))} q={q} set={setQ} />, slot)}
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={(e) => { setDrag(held(e)); document.body.classList.add("dragging"); }}
      onDragMove={follow} onDragOver={follow}
      onDragEnd={(e) => { document.body.classList.remove("dragging"); drop(e); }} onDragCancel={() => { document.body.classList.remove("dragging"); over(); }}>
      {model.calendar ? <Full model={model} stretch={stretch} /> : <div className="day2"><Board /><div className="cal2"><Grid days={[date]} stretch={stretch} /></div></div>}
      <DragOverlay dropAnimation={null}>{drag?.kind === "move" ? <div className="ghost" hidden={!!landing}>{drag.task.title}</div> : null}</DragOverlay>
    </DndContext>
    {t && <Sheet t={t} goals={model.goals} show={show} close={() => setOpen(null)} />}
    {problem && <p className="problem" role="alert">{problem}</p>}
  </UiContext>;
}

const model = read(document);
if (model) createRoot(document.querySelector("#day")!).render(<App store={new Store(model)} />);
