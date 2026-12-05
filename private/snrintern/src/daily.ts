// The daily tab: one item shape at three levels (life, week, day), shown as three pages behind one switch (daily, weekly, visions).
//   /daily                  today: the bottleneck, then the board (with the backlog) beside three days by the hour
//   /daily/<yyyy-mm-dd>     any day, the same
//   ...?calendar=week|month the calendar on its own, around that day; &from=<date> is the day it goes back to
//   /daily/week[/<date>]    four weeks, the last one around today or a date: each week's goals, with their tasks under the days
//   /daily/visions          a life by decade, each vision over its years
// All three are adhi's to change: this file sends a page as data (the models below) and src/day draws and edits it in the browser,
// through the same api the agents use. A tab opts in with the `horizons` view, which needs the fields below. What the agent decides,
// this file only shows:
//   week       a week is seven days from the first day of its goals, or fewer when the next one starts sooner (weekAround)
//   bottleneck the week item marked bottleneck: yes; beside the switch on the day page, first among its week's goals
//   carried    an item still open, or in progress, after its day (or its week's end): shown in the backlog and on this week until it's closed
import { escape } from "../../../design/html.ts";
import * as db from "./db.ts";
import { drawnBy } from "./browser.ts";
import { felt, lifeYears, liveLabel } from "./live.ts";
import { anchor, at, chain, dateOf, DAY, dayMonth, fedBy, isCarried, isLate, isOpen, latelyFed, monday, reach, shift, taskOf, titlesOf, weekEnd, type DayModel, type Meeting, type Task, type Titles, type Week } from "./day/model.ts";
import dayCss from "./day/day.css?raw";
import type { Tab } from "./schema.ts";
import { path } from "virtual:day"; // the page's browser code (src/day), a file named after its contents

export const HORIZON_FIELDS = ["level", "start", "end", "block", "status", "serves", "result", "bottleneck"] as const;
export type Route = { kind: "day"; date?: string; calendar?: "week" | "month"; from?: string } | { kind: "week"; date?: string } | { kind: "visions" }; // no date: today

type Ctx = { tab: Tab; rows: db.Row[]; items: Task[]; titles: Titles; today: string };
const ctx = (tab: Tab, rows: db.Row[], today: string): Ctx => { const items = rows as unknown as Task[]; return { tab, rows, items, titles: titlesOf(items), today }; };
const level = (c: Ctx, l: string) => c.items.filter((r) => r.level === l);

/** The week around a date. A planned week starts with its first goal, whatever the weekday, and runs seven days, or until the next
 * one starts. Where nothing was planned the weeks keep the same weekday, counted in sevens; before there are any, they start on monday. */
function weekAround(c: Ctx, date: string): Week & { items: Task[] } {
  const weeks = level(c, "week").filter((w) => dateOf(w)).sort((a, b) => dateOf(a).localeCompare(dateOf(b))), starts: string[] = [];
  let until = "";
  for (const w of weeks) { // a goal added midweek belongs to the week it's in; one that starts after that week's end begins another
    if (!starts.length || dateOf(w) > until || dateOf(w) > shift(starts.at(-1)!, 6)) { starts.push(dateOf(w)); until = weekEnd(w); }
    else if (weekEnd(w) > until) until = weekEnd(w);
  }
  const from = starts.filter((s) => s <= date).at(-1) ?? starts[0] ?? monday(date), next = starts.find((s) => s > date);
  const start = shift(from, 7 * Math.floor((at(date) - at(from)) / DAY / 7)), last = shift(start, 6), end = next && next <= last ? shift(next, -1) : last;
  return { start, end, items: weeks.filter((w) => dateOf(w) >= start && dateOf(w) <= end).sort((a, b) => a.id - b.id) };
}
const bare = ({ start, end }: Week): Week => ({ start, end });
const bottleneckOf = (items: Task[]) => items.filter((w) => w.bottleneck === "yes").at(-1);
const weekHref = (c: Ctx, date: string) => (weekAround(c, date).start === weekAround(c, c.today).start ? `/${c.tab.slug}/week` : `/${c.tab.slug}/week/${date}`);

/** Under the time left, on all three pages: the switch between them, and what the one you're on says and leads to. */
function ways(c: Ctx, on: Route["kind"], says: string, links: [name: string, href: string][] = []): string {
  const pages = ([["daily", "day", ""], ["weekly", "week", "/week"], ["visions", "visions", "/visions"]] as const)
    .map(([label, k, href]) => `<a class="${k === on ? "on" : ""}" href="/${c.tab.slug}${href}"${k === on ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<div class="ways"><nav class="horizons">${pages}</nav>${says}${links.length ? `<p class="acts">${links.map(([name, href]) => `<a href="${href}">${escape(name)}</a>`).join("")}</p>` : ""}</div>`;
}
/** On top, beside the search: the time left, which the page counts down. */
export const timeLeft = (birthday: string, today: number) => { const f = felt(birthday, today); return `<p class="life"><b data-felt='${JSON.stringify(f)}'>${f.left.toFixed(2)}%</b> of perceptive time left</p>`; };

/** a page's data: the items it draws, and everything those feed, so every link on it can be followed there */
function model(c: Ctx, page: DayModel["page"], date: string, weeks: Week[], drawn: Task[], more: Partial<DayModel> = {}): DayModel {
  const items = new Set([...drawn, ...drawn.flatMap((t) => chain(t, c.titles))]);
  return { slug: c.tab.slug, hint: c.tab.search ?? "search", page, date, today: c.today, now: bare(weekAround(c, c.today)), weeks: weeks.map(bare), items: [...items].map(taskOf), ...more };
}
const drawn = (m: DayModel) => drawnBy(path, "day", JSON.stringify(m));

/** The days a day's page can draw. Asked before the database has said where he is, so today is utc's and a day is left on each side. */
export function drawnDays(route: { date?: string }): [first: string, last: string] {
  const { first, last } = reach(route.date ?? new Date().toISOString().slice(0, 10));
  return [shift(first, -1), shift(last, 1)];
}
/** the day: every day it can show, what's carried or never had a day, and its week's goals to feed */
function dayBody(c: Ctx, route: Extract<Route, { kind: "day" }>, meetings: Meeting[]): string {
  const base = `/${c.tab.slug}`, date = route.date ?? c.today, week = weekAround(c, date), bn = bottleneckOf(week.items), { first, last } = reach(date);
  const items = [...level(c, "day").filter((r) => (dateOf(r) >= first && dateOf(r) <= last) || (isOpen(r) && dateOf(r) < c.today)), ...week.items], data = drawn(model(c, "day", date, [week], items, { calendar: route.calendar, from: route.from, meetings }));
  if (route.calendar) return data;
  return ways(c, "day", bn ? `<a class="bottleneck" href="${weekHref(c, date)}#${anchor(bn.title)}"><span>bottleneck</span> ${escape(bn.title)}</a>` : "",
    [...(date === c.today ? [] : [["today", base] as [string, string]]), ["calendar", `${base}/${date}?calendar=week&amp;from=${date}`]]) + data;
}
/** four weeks, the last one around the date: their goals and tasks, and on this week's the goals still open from before */
function weekBody(c: Ctx, date: string): string {
  const base = `/${c.tab.slug}`, now = weekAround(c, c.today), weeks = [weekAround(c, date)];
  while (weeks.length < 4) weeks.unshift(weekAround(c, shift(weeks[0].start, -1)));
  const [first, last] = [weeks[0], weeks[3]], shows = (t: Task) => dateOf(t) >= first.start && dateOf(t) <= last.end;
  const items = [...level(c, "day").filter(shows), ...level(c, "week").filter((t) => shows(t) || (weeks.some((w) => w.start === now.start) && isLate(t, now))), ...level(c, "life")];
  const arrow = (href: string, name: string, sign: string) => `<a class="arrow" href="${href}" aria-label="${name}">${sign}</a>`;
  return ways(c, "week", `<p class="when4">${arrow(`${base}/week/${shift(last.start, -1)}`, "earlier", "‹")}<b>${escape(`${dayMonth(first.start)} to ${dayMonth(last.end)}`)}</b>${arrow(weekHref(c, shift(last.end, 1)), "later", "›")}</p>`,
    [["a month back", `${base}/week/${shift(first.start, -1)}`], ...(last.start === now.start ? [] : [["this week", `${base}/week`] as [string, string]]), ["a month on", weekHref(c, shift(last.start, 28))]])
    + drawn(model(c, "week", date, weeks, items));
}
/** a life: the visions, and the last goals that fed each */
function visionsBody(c: Ctx, birthday: string | undefined): string {
  const life = level(c, "life"), items = [...life, ...life.flatMap((v) => latelyFed(v, c.items, c.titles))];
  return ways(c, "visions", birthday ? `<p class="left">${escape(liveLabel("weeks_left", birthday, at(c.today)))} left</p>` : "") + drawn(model(c, "visions", c.today, [], items, birthday ? lifeYears(birthday) : {}));
}

export function dailyBody(tab: Tab, rows: db.Row[], today: string, route: Route, birthday?: string, meetings: Meeting[] = []): string {
  const c = ctx(tab, rows, today);
  return route.kind === "visions" ? visionsBody(c, birthday) : route.kind === "week" ? weekBody(c, route.date ?? today) : dayBody(c, route, meetings);
}

/** After a goal or vision got a new title: what fed it names it by the new one. */
export async function renamedGoal(database: D1Database, tab: Tab, before: db.Row, after: db.Row, who: string): Promise<void> {
  if (before.level === "day" || before.title === after.title || !tab.views?.some((v) => v.kind === "horizons")) return;
  const items = (await db.list(database, tab)).map((r) => (r.id === before.id ? before : r)) as unknown as Task[], at = new Date().toISOString();
  const fed = fedBy(before as unknown as Task, items);
  if (fed.length) await database.batch(fed.map((t) => database.prepare("UPDATE rows SET data = json_set(data, '$.serves', ?), updated_at = ?, updated_by = ? WHERE id = ?").bind(after.title, at, who, t.id)));
}

/** The same as numbers, for GET /api/<tab>/_views: the visions, today's tasks, the week and its bottleneck, and what's carried. */
export function dailyData(tab: Tab, rows: db.Row[], today: string): Record<string, unknown> {
  const c = ctx(tab, rows, today), week = weekAround(c, today), bn = bottleneckOf(week.items);
  const brief = (r: Task) => ({ id: r.id, title: r.title, start: r.start ?? null, status: r.status ?? null, serves: r.serves ?? null });
  return {
    today,
    life: level(c, "life").sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, title: r.title, start: r.start ?? null, end: r.end ?? null, status: r.status ?? null, why: r.why ?? null, description: r.description ?? null })),
    week: { start: week.start, end: week.end, items: week.items.map(brief) },
    bottleneck: bn ? { ...brief(bn), why: bn.why ?? null } : null,
    today_items: level(c, "day").filter((r) => dateOf(r) === today).map((r) => ({ ...brief(r), block: r.block ?? null, done_when: r.done_when ?? null, end: r.end ?? null })),
    carried: [...level(c, "day").filter((r) => isCarried(r, today)), ...level(c, "week").filter((w) => isLate(w, week))].map(brief),
  };
}

/** /<tab>, /<tab>/<date>, /<tab>/week[/<date>], /<tab>/visions; anything else (a row's id) is not a horizons page */
export function dailyRoute(id: string | undefined, name: string | undefined, query: URLSearchParams): Route | null {
  const DATE = /^\d{4}-\d{2}-\d{2}$/, calendar = (["week", "month"] as const).find((c) => c === query.get("calendar")), from = query.get("from") ?? "";
  if (!id) return { kind: "day", calendar };
  if (DATE.test(id) && !name && !Number.isNaN(at(id))) return { kind: "day", date: id, calendar, from: DATE.test(from) ? from : undefined };
  if (id === "week" && (!name || (DATE.test(name) && !Number.isNaN(at(name))))) return { kind: "week", date: name };
  if (id === "visions" && !name) return { kind: "visions" };
  return null;
}

export const DAILY_CSS = `
  .ways { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 20px; margin-bottom: 24px; font-size: var(--fs-small); }
  .horizons { display: flex; gap: 6px; }
  .horizons a { text-decoration: none; padding: 2px 14px; border-radius: 999px; box-shadow: inset 0 0 0 1px var(--line); color: var(--muted); font-size: var(--fs-small); }
  .horizons a.on { background: var(--text); color: var(--bg); box-shadow: none; }
  .bottleneck { text-decoration: none; color: var(--text); line-height: 1.35; } .bottleneck span { margin-right: 4px; font-size: var(--fs-tiny); color: var(--faint); }
  .when4 { display: flex; align-items: center; gap: 8px; } .when4 b { font-weight: 450; color: var(--bright); } .when4 .arrow { padding: 0 8px; text-decoration: none; color: var(--muted); font-size: var(--fs-heading); line-height: 1.2; }
  .ways .left { color: var(--faint); } .ways .acts { margin: 0 0 0 auto; }
  .dot { width: 13px; height: 13px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--muted); }
  .dot.done { background: var(--good); box-shadow: none; }
  .dot.in-progress { background: linear-gradient(90deg, var(--bright) 50%, transparent 50%); box-shadow: inset 0 0 0 1.5px var(--bright); }
  .dot.partly { background: linear-gradient(90deg, var(--muted) 50%, transparent 50%); }
  .dot.dropped { box-shadow: inset 0 0 0 1.5px var(--bad); }
${dayCss}`;
