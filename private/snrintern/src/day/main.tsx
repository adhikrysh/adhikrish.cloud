// The daily, weekly and visions pages in the browser, over the data the worker put in the page: the board beside the day or the
// calendar on its own, four weeks of goals, and a life by decade.
import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from "@dnd-kit/core";
import { UiContext, type Landing, type Ui } from "./bits.tsx";
import { Board } from "./board.tsx";
import { AllDay, Full, Grid, PX, type Stretch } from "./calendar.tsx";
import { dateOf, feeds, isCarried, spanOf, titlesOf, type CalendarState, type Task } from "./model.ts";
import { canLeave, move } from "./moves.ts";
import { Search } from "./search.tsx";
import { Sheet } from "./sheet.tsx";
import { read, Store, useStore } from "./store.ts";
import { lengthOf, partsOf, snap, STEP } from "./time.ts";
import { grabbed, landsOn, Visions, type Vision } from "./visions.tsx";
import { Weeks } from "./weeks.tsx";

type Held = { kind: "move" | "stretch"; task: Task } | Vision;
type Zone = { kind: "status"; status: string } | { kind: "time"; date: string; from: number } | { kind: "day" | "untimed"; date: string }
  | { kind: "goal"; date: string; row: Task | null } | { kind: "year"; year: number };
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
function grab(e: DragStartEvent) {
  const h = held(e), { clientX: x, clientY: y } = "touches" in e.activatorEvent ? (e.activatorEvent as TouchEvent).touches[0] : (e.activatorEvent as MouseEvent);
  if (h.kind === "vision") grabbed.year = Number(document.elementsFromPoint(x, y).map((n) => n.closest<HTMLElement>("[data-year]")).find(Boolean)?.dataset.year ?? 0);
  return h;
}
/** A calendar that hasn't answered for a quarter of an hour: what's drawn from it may be old. */
function Quiet({ calendars }: { calendars: CalendarState[] }) {
  const lost = calendars.filter((c) => c.problem && Date.now() - Date.parse(c.read_at ?? "1970-01-01") > 900_000);
  return lost.map((c) => <p key={c.name} className="quiet">{c.name}'s meetings {c.read_at ? `are from ${new Date(c.read_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).toLowerCase()}` : "are missing"}: {c.problem}</p>);
}
const same = (a: object | null, b: object | null) => JSON.stringify(a) === JSON.stringify(b);

function App({ store }: { store: Store }) {
  const { model, items, meetings, calendars, problem } = useStore(store), { page, date, today } = model, live = page === "day" && date === today;
  const [open, setOpen] = useState<number | null>(null), [q, setQ] = useState("");
  const [drag, setDrag] = useState<Held | null>(null), [landing, setLanding] = useState<Landing | null>(null), [stretch, setStretch] = useState<Stretch>(null);
  // a mouse picks up after a few pixels; a finger after a short hold, so the page still scrolls
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }));
  const show = useCallback((id: number) => setOpen(id), []);
  const lists = useMemo(() => ({ items, tasks: items.filter((t) => t.level === "day"), titles: titlesOf(items) }), [items]), { tasks, titles } = lists;
  const parts = useMemo(() => meetings.flatMap(partsOf), [meetings]);
  const ui = useMemo<Ui>(() => ({ store, date, today, live, ...lists, meetings: parts, q, open: show, landing }), [store, date, today, live, lists, parts, q, show, landing]);

  const over = () => { setDrag(null); setLanding(null); setStretch(null); };
  // a move still names the zone it came from, so crossing into one is followed too
  const follow = (e: DragMoveEvent) => { const l = landingAt(e, today), s = stretched(e); setLanding((was) => (same(was, l) ? was : l)); setStretch((was) => (same(was, s) ? was : s)); };
  const drop = (e: DragEndEvent) => {
    over();
    const h = held(e), { kind, task } = h, zone = e.over?.data.current as Zone | undefined;
    if (kind === "stretch") return void move(store, task.id, { length: stretched(e)!.length });
    if (!zone) return;
    // a dropped vision put back on a year is wanted again
    if (zone.kind === "year") { if (h.kind === "vision") { const { from, to } = landsOn(task, zone.year, model); store.edit(task.id, { ...spanOf(from, to), ...(task.status === "dropped" ? { status: "open" } : {}) }); } return; }
    if (zone.kind === "goal") return void move(store, task.id, { date: zone.date, ...(feeds(task, titles)?.id === zone.row?.id ? {} : { serves: zone.row?.title ?? null }) });
    if (zone.kind === "status") {
      const carried = isCarried(task, today) && live;
      if (zone.status === (task.status ?? "open") && !(carried && zone.status === "open")) return; // an old task let go on to do is planned for today
      return void move(store, task.id, { status: zone.status, ...(carried ? { date, start: null } : {}) });
    }
    if (zone.kind === "time") { const at = landingAt(e, today); return at ? void move(store, task.id, { date: at.date, start: at.start }) : undefined; }
    move(store, task.id, { date: zone.date, ...(zone.kind === "untimed" ? { start: null } : {}) });
  };
  const t = open === null ? undefined : store.find(open), slot = document.querySelector("#day-search");
  return <UiContext value={ui}>
    {slot && createPortal(<Search model={model} shown={page === "day" ? tasks.filter((x) => dateOf(x) === date || (live && isCarried(x, today))) : items} q={q} set={setQ} />, slot)}
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={(e) => { setDrag(grab(e)); document.body.classList.add("dragging"); }}
      onDragMove={follow} onDragOver={follow}
      onDragEnd={(e) => { document.body.classList.remove("dragging"); drop(e); }} onDragCancel={() => { document.body.classList.remove("dragging"); over(); }}>
      {page === "week" ? <Weeks /> : page === "visions" ? <Visions /> : model.calendar ? <Full model={model} stretch={stretch} /> : <div className="day2"><Board /><div className="cal2"><AllDay date={date} /><Grid days={[date]} stretch={stretch} /><Quiet calendars={calendars} /></div></div>}
      <DragOverlay dropAnimation={null}>{drag && drag.kind !== "stretch" ? <div className="ghost" hidden={!!landing}>{drag.task.title}</div> : null}</DragOverlay>
    </DndContext>
    {t && <Sheet t={t} show={show} close={() => setOpen(null)} />}
    {problem && <p className="problem" role="alert">{problem}</p>}
  </UiContext>;
}

const model = read(document);
if (model) createRoot(document.querySelector("#day")!).render(<App store={new Store(model)} />);
