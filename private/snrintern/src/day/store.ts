// The page's items (tasks, goals, visions): what the server last said, with the changes still being saved drawn on top. A change shows at once. When it
// is saved the server's row replaces it; when it fails it is taken off again, so the page never shows something that isn't stored.
// Saves go one at a time, in order, and send only the fields that changed (an agent may be editing the same task).
import { useEffect, useSyncExternalStore } from "react";
import { dateOf, dayMonth, fedBy, reach, taskOf, type CalendarState, type DayModel, type Meeting, type Task } from "./model.ts";

export type Change = { [K in keyof Omit<Task, "id">]?: Task[K] | null }; // null removes the field
type Edit = (tasks: Task[]) => Task[];
type Op = { show: Edit; save: () => Promise<Edit> };
type State = { model: DayModel; items: Task[]; meetings: Meeting[]; calendars: CalendarState[]; problem: string };

const merge = (t: Task, change: Change): Task => Object.fromEntries(Object.entries({ ...t, ...change }).filter(([, v]) => v !== null)) as Task;
/** A goal or vision with a new title takes what feeds it along, as the server does. */
const renamed = (id: number, title: unknown): Edit => (items) => {
  const was = items.find((t) => t.id === id);
  if (!was || was.level === "day" || typeof title !== "string" || title === was.title) return items;
  const fed = new Set(fedBy(was, items).map((t) => t.id));
  return items.map((t) => (fed.has(t.id) ? { ...t, serves: title } : t));
};
const replace = (id: number, next: Task): Edit => (tasks) => tasks.map((t) => (t.id === id ? next : t));

export class Store {
  private ops: Op[] = [];
  private saving = false;
  private listeners = new Set<() => void>();
  private ids = new Map<number, number>(); // a new task's stand-in id, until the server gives it a real one
  private next = -1;
  private saved: Task[];
  state: State;

  constructor(private model: DayModel) {
    this.saved = model.items;
    this.state = { model, items: model.items, meetings: model.meetings ?? [], calendars: [], problem: "" };
  }
  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  snapshot = () => this.state;
  /** The task an id means now: a stand-in id keeps working after its task is saved. */
  find = (id: number) => this.state.items.find((t) => t.id === this.real(id));
  private revision = 0;
  get updateBlocked() {
    return this.busy || !!this.state.problem || !!document.querySelector(".sheet, input.card, form.words") ||
      Array.from(document.querySelectorAll<HTMLInputElement>("form.add input, input[type=search]")).some(input => input.value);
  }
  get busy() { return this.ops.length > 0; }
  private real = (id: number) => this.ids.get(id) ?? id;

  private draw(problem = this.state.problem) {
    this.state = { ...this.state, model: this.model, items: this.ops.reduce((items, op) => op.show(items), this.saved), problem };
    for (const f of this.listeners) f();
  }
  private async request(method: string, path: string, body?: unknown): Promise<any> {
    // an expired sign-in answers with a redirect to the login page, which a fetch must not follow
    const r = await fetch(`/api/${this.model.slug}${path}`, { method, redirect: "manual", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
      .catch(() => { throw new Error("no connection"); });
    if (r.type === "opaqueredirect") throw new Error("you're signed out: reload the page");
    const answer = await r.json().catch(() => ({})) as any;
    if (!r.ok) throw new Error(answer.error ?? `the server answered ${r.status}`);
    return answer.row;
  }
  private push(op: Op) {
    this.revision++;
    this.ops.push(op);
    this.draw("");
    if (!this.saving) void this.drain();
  }
  private async drain() {
    this.saving = true;
    while (this.ops.length) {
      const op = this.ops[0];
      let problem: string | undefined;
      try { this.saved = (await op.save())(this.saved); } catch (e) { problem = `not saved: ${(e as Error).message}`; }
      this.ops.shift();
      this.draw(problem);
    }
    this.saving = false;
  }

  edit(id: number, change: Change) {
    this.push({
      show: (items) => renamed(this.real(id), change.title)(items).map((t) => (t.id === this.real(id) ? merge(t, change) : t)),
      save: async () => { const row = await this.request("PATCH", `/${this.real(id)}`, change); return (items) => replace(this.real(id), row)(renamed(this.real(id), row.title)(items)); },
    });
  }
  deleteTask(id: number) {
    if (this.find(id)?.level !== "day") return;
    const remove: Edit = (items) => items.filter(t => t.id !== this.real(id));
    this.push({
      show: remove,
      save: async () => {
        const key = this.real(id);
        if (key > 0) await this.request("DELETE", `/${key}`);
        return remove;
      },
    });
  }
  add(fields: Omit<Task, "id">): number {
    const id = this.next--;
    this.push({
      show: (tasks) => [...tasks, { ...fields, id }],
      save: async () => { const row = await this.request("POST", "", fields); this.ids.set(id, row.id); return (tasks) => [...tasks, row]; },
    });
    return id;
  }
  /** Plans again something from a day, or a goal from a week, that is over: that day keeps its task, dropped, saying where it went, and the new day gets
   * its own. The new one is written first, so a failure halfway can't lose the task. */
  again(id: number, change: Change): number {
    const old = this.find(id)!, stand = this.next--;
    const { id: _id, result, status: _status, end: _end, bottleneck: _limit, ...rest } = taskOf(old);
    const { id: _none, ...fields } = merge({ ...rest, id: 0 }, { status: "open", ...change });
    const gone: Change = { status: "dropped", result: [result, `moved to ${dayMonth(dateOf(fields))}`].filter(Boolean).join("; ") };
    this.push({
      show: (tasks) => [...tasks.map((t) => (t.id === this.real(id) ? merge(t, gone) : t)), { ...fields, id: stand }],
      save: async () => {
        const row = await this.request("POST", "", fields);
        let dropped: Task;
        try { dropped = await this.request("PATCH", `/${this.real(id)}`, gone); } catch (e) {
          await this.request("DELETE", `/${row.id}`).catch(() => {}); // best effort: at worst it is there twice, never gone
          throw e;
        }
        this.ids.set(stand, row.id);
        return (tasks) => [...replace(this.real(id), dropped)(tasks), row];
      },
    });
    return stand;
  }
  /** Reads the page again, unless something is still being saved: an agent may have changed the day since. */
  async refresh() {
    if (this.busy) return;
    const revision = this.revision;
    const r = await fetch(location.href, { redirect: "manual" }).catch(() => null);
    if (!r?.ok || this.busy) return;
    const fresh = read(new DOMParser().parseFromString(await r.text(), "text/html"));
    if (!fresh || revision !== this.revision || this.busy) return;
    if (fresh.date !== this.model.date || fresh.today !== this.model.today) {
      if (!this.updateBlocked) location.reload(); // left open past midnight
      return;
    }
    this.model = fresh;
    this.saved = fresh.items;
    this.draw();
  }
  /** Has his calendars asked, and draws their meetings as they are now. Until it answers, and when it doesn't, the last known ones stay. */
  async meet() {
    if (this.model.page !== "day") return;
    const { first, last } = reach(this.model.date);
    const r = await fetch(`/api/_meetings?from=${first}&to=${last}`, { redirect: "manual" }).catch(() => null);
    if (!r?.ok) return;
    const { meetings, calendars } = (await r.json()) as Pick<State, "meetings" | "calendars">;
    this.state = { ...this.state, meetings, calendars }; // copied after the wait: a task may have changed during it
    for (const f of this.listeners) f();
  }
}

export const read = (doc: Document): DayModel | null => { const el = doc.querySelector("#page-data"); return el && JSON.parse(el.textContent!); };

export function useStore(store: Store): State {
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    const look = () => { if (document.visibilityState === "visible") { void store.refresh(); void store.meet(); } }, every = setInterval(look, 60_000);
    void store.meet();
    const leave = (e: BeforeUnloadEvent) => { if (store.busy) e.preventDefault(); }; // a save is on its way: the browser asks first
    const guard = (e: Event) => { if (store.updateBlocked) e.preventDefault(); };
    document.addEventListener("beforeappupdate", guard);
    document.addEventListener("visibilitychange", look);
    addEventListener("focus", look);
    addEventListener("beforeunload", leave);
    return () => { clearInterval(every); document.removeEventListener("beforeappupdate", guard); document.removeEventListener("visibilitychange", look); removeEventListener("focus", look); removeEventListener("beforeunload", leave); };
  }, [store]);
  return state;
}
