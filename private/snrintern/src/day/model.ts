// What the daily, weekly and visions pages are made of, shared by the worker that sends them (src/daily.ts) and the browser that
// edits them (this folder).
// Plain functions and types only: both sides import this.

/** One item of the daily tab, as the api stores it: what the page reads and writes. */
export type Task = {
  id: number; title: string; level: string; start?: string; end?: string; block?: string; status?: string; serves?: string;
  description?: string; done_when?: string; links?: string; why?: string; result?: string; bottleneck?: string;
};
const FIELDS = ["id", "title", "level", "start", "end", "block", "status", "serves", "description", "done_when", "links", "why", "result", "bottleneck"] as const satisfies (keyof Task)[];
/** Only the fields above: the row's own bookkeeping (who, when) stays behind. */
export const taskOf = (t: Task) => Object.fromEntries(FIELDS.filter((f) => t[f] !== undefined).map((f) => [f, t[f]])) as Task;
/** A meeting from his own calendars: when, with its offset, or dates when it's all day, the end being the day after its last. */
export type Meeting = { title: string; start: string; end: string; place?: string };
/** One of his calendars: when it last answered, and why it didn't the last time it was asked. */
export type CalendarState = { name: string; read_at: string | null; problem: string | null };
export type Week = { start: string; end: string };
/** A page's data: which page, its date, today's date, and the items it draws at every level, with whatever those feed. `weeks` is
 * what it shows (the day's own week, or four of them), `now` the week today is in. `calendar` is the full calendar, with `from`
 * the day it was opened on. `meetings` are the ones stored; the browser asks for newer. `born` and `last` are the first and last year of a life, and `birth` the day it began. */
export type DayModel = {
  slug: string; hint: string; page: "day" | "week" | "visions"; date: string; today: string; now: Week; weeks: Week[]; items: Task[];
  calendar?: "week" | "month"; from?: string; born?: number; last?: number; birth?: string; meetings?: Meeting[];
};

export const BLOCKS: [name: string, from: number, to: number][] = [["morning", 0, 720], ["afternoon", 720, 1020], ["evening", 1020, 1260], ["night", 1260, 1440]];
export const DAY = 86_400_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const shift = (d: string, n: number) => new Date(at(d) + n * DAY).toISOString().slice(0, 10);
export const weekday = (d: string) => DAYS[new Date(at(d)).getUTCDay()];
export const dayMonth = (d: string) => `${new Date(at(d)).getUTCDate()} ${MONTHS[new Date(at(d)).getUTCMonth()]}`;
export const monday = (d: string) => shift(d, -((new Date(at(d)).getUTCDay() + 6) % 7));
export const MONTH = (d: string) => `${MONTHS[new Date(at(d)).getUTCMonth()]} ${d.slice(0, 4)}`;
/** The month's whole weeks, monday to sunday: the first and last day a month calendar shows. */
export function monthOf(d: string): { first: string; last: string } {
  const [y, m] = d.split("-").map(Number), end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { first: monday(`${d.slice(0, 7)}-01`), last: shift(monday(end), 6) };
}
/** The days a day's page holds: its whole month, and two months on to plan into. */
export const reach = (d: string) => ({ first: shift(d, -38), last: shift(d, 62) });
export const nice = (d: string) => `${weekday(d)} ${dayMonth(d)}`;

type Dated = { id?: number; start?: unknown; end?: unknown; status?: unknown };
/** An item's day: the date part of its start. */
export const dateOf = (t: Dated) => String(t.start ?? "").slice(0, 10);
/** Its wall clock, as written: "08:30", or "" when it has a date only. */
export const clockOf = (v: unknown) => (String(v ?? "").includes("T") ? String(v).slice(11, 16) : "");
/** Not finished either way: still to do, or being done. */
export const isOpen = (t: Dated) => !t.status || t.status === "open" || t.status === "in progress";
/** Still open after its day: today's page brings it along. */
export const isCarried = (t: Dated, today: string) => isOpen(t) && dateOf(t) !== "" && dateOf(t) < today;
/** Waiting for a day: still to do, and either its day is over or it never had one. */
export const isBacklog = (t: Dated, today: string) => (t.status ?? "open") === "open" && dateOf(t) < today;
/** The backlog as it's shown. A task that came back on a later day under the same title is that one now, so only the last one waits. */
export function backlogOf(tasks: Task[], today: string): Task[] {
  const last = new Map<string, string>();
  for (const t of tasks) if (dateOf(t) > (last.get(t.title) ?? "")) last.set(t.title, dateOf(t));
  return tasks.filter((t) => isBacklog(t, today) && (!dateOf(t) || dateOf(t) === last.get(t.title)));
}
export const inWeek = (t: Dated, w: Week) => dateOf(t) >= w.start && dateOf(t) <= w.end;
/** A goal's last day, as written, or a week from its first. */
export const weekEnd = (t: Dated) => String(t.end ?? "").slice(0, 10) || shift(dateOf(t), 6);
/** A goal still open after its week: this week's page brings it along. */
export const isLate = (t: Dated, now: Week) => isOpen(t) && dateOf(t) !== "" && weekEnd(t) < now.start;
/** What a link to a goal ends in. */
export const anchor = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/* ---------- what feeds what: `serves` names a title, one level up ---------- */
type Named = Dated & { id: number; title?: unknown; level?: unknown; serves?: unknown };
/** The goals and visions by title, so a whole page of links is looked up without searching. */
export type Titles<T extends Named = Task> = Map<string, T[]>;
export function titlesOf<T extends Named>(items: T[]): Titles<T> {
  const out: Titles<T> = new Map();
  for (const x of items) if (x.level !== "day") out.set(String(x.title), [...(out.get(String(x.title)) ?? []), x]);
  return out;
}
/** What an item feeds. A goal's title can come back in a later week, so it is the latest one that had started by then. */
export function feeds<T extends Named>(t: T, titles: Titles<T>): T | undefined {
  const named = (titles.get(String(t.serves ?? "")) ?? []).filter((x) => x.id !== t.id);
  return named.filter((x) => dateOf(x) <= dateOf(t)).sort((a, b) => dateOf(b).localeCompare(dateOf(a)))[0] ?? named[0];
}
/** Everything it feeds, one level up at a time, down to a vision. */
export function chain<T extends Named>(t: T, titles: Titles<T>): T[] {
  const out: T[] = [];
  for (let up = feeds(t, titles); up && !out.includes(up) && out.length < 4; up = feeds(up, titles)) out.push(up);
  return out;
}
export const visionOf = <T extends Named>(t: T, titles: Titles<T>) => chain(t, titles).find((x) => x.level === "life");
/** The items that feed a goal or a vision: a new title for it is a new `serves` for each of them. */
export const fedBy = <T extends Named>(t: T, items: T[]) => { const titles = titlesOf(items); return items.filter((x) => x.serves === t.title && feeds(x, titles)?.id === t.id); };
/** The goals that ended up feeding a vision, latest week first. */
export const latelyFed = <T extends Named>(vision: T, items: T[], titles: Titles<T>) =>
  items.filter((x) => x.level === "week" && visionOf(x, titles)?.id === vision.id).sort((a, b) => dateOf(b).localeCompare(dateOf(a)) || a.id - b.id).slice(0, 6);

/** A vision's years, first and last: whole calendar years, so what is stored never says when a birthday is. */
export const yearsOf = (v: Dated) => (dateOf(v) ? { from: Number(dateOf(v).slice(0, 4)), to: Math.max(Number(dateOf(v).slice(0, 4)), Number(String(v.end ?? "").slice(0, 4)) || 0) } : null);
export const spanOf = (from: number, to: number) => ({ start: `${from}-01-01`, end: `${to}-12-31` });
