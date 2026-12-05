// The daily, weekly and visions pages in the browser, over the data the worker put in the page: the board beside the day or the
// calendar on its own, four weeks of goals, and a life by decade.
import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from "@dnd-kit/core";
import { UiContext, type Landing, type Opened, type Ui } from "./bits.tsx";
import { Board, boardOf } from "./board.tsx";
import { Calendar, Full, PX, type Stretch } from "./calendar.tsx";
import { countDown } from "./left.ts";
import { dateOf, feeds, spanOf, titlesOf, type CalendarState, type Task } from "./model.ts";
import { canLeave, move, toColumn } from "./moves.ts";
import { Search } from "./search.tsx";
import { Sheet } from "./sheet.tsx";
import { read, Store, useStore } from "./store.ts";
import { lengthOf, partsOf, snap, STEP } from "./time.ts";
import { grabbed, landsOn, Visions, type Vision } from "./visions.tsx";
import { Weeks } from "./weeks.tsx";

type Held = { kind: "move" | "stretch"; task: Task } | Vision;
type Zone = { kind: "column"; column: string } | { kind: "time"; date: string; from: number } | { kind: "day" | "untimed"; date: string }
  | { kind: "goal"; date: string; row: Task | null } | { kind: "year"; year: number };
const held = (e: { active: DragMoveEvent["active"] }) => e.active.data.current as Held;

const HELD = 12; // a card is put on the hours from a little above the pointer: it's taller than half an hour
/** Where a task would land: a block's top edge, measured against the day as it is on screen now (it may have scrolled). */
function landingAt(e: DragMoveEvent, today: string): Landing | null {
  const zone = e.over?.data.current as Zone | undefined, { kind, task } = held(e), { initial, translated } = e.active.rect.current;
  if (kind !== "move" || zone?.kind !== "time" || !initial || !translated || (zone.date !== dateOf(task) && !canLeave(task, today))) return null;
  const top = translated.top + (String(e.active.id).startsWith("block") ? 0 : pressed(e).y - initial.top - HELD);
  const day = document.querySelector(`[data-date="${zone.date}"]`)!.getBoundingClientRect(), length = lengthOf(task);
  const start = Math.max(zone.from, Math.min(1440 - STEP, snap(zone.from + (top - day.top) / PX)));
  return { date: zone.date, start, length, title: task.title };
}
/** Where the drag was picked up. */
const pressed = ({ activatorEvent: e }: { activatorEvent: Event }) => { const p = "touches" in e ? (e as TouchEvent).touches[0] ?? (e as TouchEvent).changedTouches[0] : (e as MouseEvent); return { x: p.clientX, y: p.clientY }; };
const stretched = (e: DragMoveEvent): Stretch => (held(e).kind === "stretch" ? { id: held(e).task.id, length: Math.max(STEP, snap(lengthOf(held(e).task) + e.delta.y / PX)) } : null);
function grab(e: DragStartEvent) {
  const h = held(e), { x, y } = pressed(e);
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
  const { model, items, meetings, calendars, problem } = useStore(store), { page, date, today } = model, board = page === "day" && date >= today;
  const [opened, setOpened] = useState<{ what: Opened; at: DOMRect } | null>(null), [q, setQ] = useState("");
  const [drag, setDrag] = useState<Held | null>(null), [landing, setLanding] = useState<Landing | null>(null), [stretch, setStretch] = useState<Stretch>(null);
  // a mouse picks up after a few pixels; a finger after a short hold, so the page still scrolls
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }));
  const open = useCallback((what: Opened, by: Element) => setOpened({ what, at: by.getBoundingClientRect() }), []);
  const lists = useMemo(() => ({ items, tasks: items.filter((t) => t.level === "day"), titles: titlesOf(items) }), [items]), { tasks, titles } = lists;
  const parts = useMemo(() => meetings.flatMap(partsOf), [meetings]);
  const ui = useMemo<Ui>(() => ({ store, date, today, board, ...lists, meetings: parts, q, open, landing }), [store, date, today, board, lists, parts, q, open, landing]);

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
    if (zone.kind === "column") return void toColumn(store, task.id, zone.column, date);
    if (zone.kind === "time") { const at = landingAt(e, today); return at ? void move(store, task.id, { date: at.date, start: at.start }) : undefined; }
    move(store, task.id, { date: zone.date, ...(zone.kind === "untimed" ? { start: null } : {}) });
  };
  const slot = document.querySelector("#day-search");
  return <UiContext value={ui}>
    {slot && createPortal(<Search model={model} shown={page === "day" ? Object.values(boardOf(tasks, date, today)).flat() : items} q={q} set={setQ} />, slot)}
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={(e) => { setDrag(grab(e)); document.body.classList.add("dragging"); }}
      onDragMove={follow} onDragOver={follow}
      onDragEnd={(e) => { document.body.classList.remove("dragging"); drop(e); }} onDragCancel={() => { document.body.classList.remove("dragging"); over(); }}>
      {page === "week" ? <Weeks /> : page === "visions" ? <Visions /> : model.calendar ? <Full model={model} stretch={stretch} /> : <><Quiet calendars={calendars} /><div className="day2"><Board /><Calendar stretch={stretch} /></div></>}
      <DragOverlay dropAnimation={null}>{drag && drag.kind !== "stretch" ? <div className="ghost" hidden={!!landing}>{drag.task.title}</div> : null}</DragOverlay>
    </DndContext>
    {opened && <Sheet {...opened} show={(id) => setOpened({ ...opened, what: { id } })} close={() => setOpened(null)} />}
    {problem && <p className="problem" role="alert">{problem}</p>}
  </UiContext>;
}

const model = read(document), left = document.querySelector<HTMLElement>("[data-felt]");
if (left) countDown(left);
if (model) createRoot(document.querySelector("#day")!).render(<App store={new Store(model)} />);
