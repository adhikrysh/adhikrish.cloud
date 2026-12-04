// What the daily page is made of, shared by the worker that sends it (src/daily.ts) and the browser that edits it (this folder).
// Plain functions and types only: both sides import this.

/** One item of the daily tab, as the api stores it: what the page reads and writes. */
export type Task = {
  id: number; title: string; level: string; start?: string; end?: string; block?: string; status?: string; serves?: string;
  description?: string; done_when?: string; links?: string; why?: string; result?: string; source?: string;
};
const FIELDS = ["id", "title", "level", "start", "end", "block", "status", "serves", "description", "done_when", "links", "why", "result", "source"] as const satisfies (keyof Task)[];
/** Only the fields above: the row's own bookkeeping (who, when) stays behind. */
export const taskOf = (t: Task) => Object.fromEntries(FIELDS.filter((f) => t[f] !== undefined).map((f) => [f, t[f]])) as Task;
/** What a task can feed: a week item's title, the vision it reaches, and whether it belongs to the week being looked at. */
export type Goal = { title: string; vision?: string; now: boolean };
/** The page's data: a date, today's date, every item of the weeks its month touches and whatever was carried, and the goals
 * they can feed. `calendar` is the full calendar, with `from` the day it was opened on. */
export type DayModel = { slug: string; date: string; today: string; calendar?: "week" | "month"; from?: string; tasks: Task[]; goals: Goal[] };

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
export const nice = (d: string) => `${weekday(d)} ${dayMonth(d)}`;

type Dated = { id?: number; start?: unknown; end?: unknown; status?: unknown; source?: unknown };
/** An item's day: the date part of its start. */
export const dateOf = (t: Dated) => String(t.start ?? "").slice(0, 10);
/** Its wall clock, as written: "08:30", or "" when it has a date only. */
export const clockOf = (v: unknown) => (String(v ?? "").includes("T") ? String(v).slice(11, 16) : "");
export const isMeeting = (t: Dated) => t.source === "calendar";
/** Not finished either way: still to do, or being done. */
export const isOpen = (t: Dated) => !t.status || t.status === "open" || t.status === "in progress";
/** Still open after its day: today's page brings it along. */
export const isCarried = (t: Dated, today: string) => !isMeeting(t) && isOpen(t) && dateOf(t) !== "" && dateOf(t) < today;
