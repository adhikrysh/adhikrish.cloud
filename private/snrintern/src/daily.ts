// The daily tab: one item shape at three levels (life, week, day), shown as three pages behind one switch (daily, weekly, visions).
//   /daily                  today: the bottleneck under the date, then the board (with what was carried) beside the day by the hour
//   /daily/<yyyy-mm-dd>     any day, the same
//   ...?calendar=week|month the calendar on its own, around that day; &from=<date> is the day it goes back to
//   /daily/week[/<date>]    the week around today or a date: its goals, each with the days that worked on it
//   /daily/visions          the life items, as written
// The day page is adhi's to change: this file sends it as data (dayModel) and src/day draws and edits it in the browser, through
// the same api the agents use. The weekly page and visions are read-only html from here. A tab opts in with the `horizons` view,
// which needs the fields below. What the agent decides, this file only shows:
//   week       the week items covering a date set its span, so a week starts whenever one is started (else monday)
//   bottleneck the week item marked bottleneck: yes; under the date on both pages, first among the goals
//   carried    an item still open, or in progress, after its day (or its week's end): shown on today and this week until it's closed
import { escape } from "../../../design/html.ts";
import type * as db from "./db.ts";
import { at, BLOCKS, dateOf, dayMonth, isCarried, isMeeting, isOpen, monday, monthOf, nice, shift, weekday, type DayModel, type Goal, type Task } from "./day/model.ts";
import dayCss from "./day/day.css?raw";
import type { Tab } from "./schema.ts";
import { code, path } from "virtual:day";

export const HORIZON_FIELDS = ["level", "start", "end", "block", "status", "serves", "result", "bottleneck", "source"] as const;
export type Route = { kind: "day"; date?: string; calendar?: "week" | "month"; from?: string } | { kind: "week"; date?: string } | { kind: "visions" }; // no date: today
/** The day page's browser code (src/day), its path named after its contents, so browsers may keep it forever. */
export const DAY_PATH = path;
export const dayAsset = () => new Response(code, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=31536000, immutable" } });

const span = (a: string, b: string) => `${a.slice(0, 7) === b.slice(0, 7) ? Number(a.slice(8)) : dayMonth(a)} to ${dayMonth(b)}`;
const anchor = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

type Ctx = { tab: Tab; rows: db.Row[]; today: string };
const title = (c: Ctx, row: db.Row) => String(row[c.tab.title] ?? "untitled");
const level = (c: Ctx, l: string) => c.rows.filter((r) => r.level === l);
const byTitle = (c: Ctx, t: unknown) => c.rows.find((r) => title(c, r) === t);

/** The week around a date: the week items covering it set the span; with none, monday to sunday. */
function weekAround(c: Ctx, date: string): { start: string; end: string; items: db.Row[] } {
  const weeks = level(c, "week").filter((w) => dateOf(w));
  const endOf = (w: db.Row) => String(w.end ?? "").slice(0, 10) || shift(dateOf(w), 6);
  const covering = weeks.filter((w) => dateOf(w) <= date && date <= endOf(w));
  const start = covering.length ? covering.map(dateOf).sort()[0] : monday(date);
  const end = covering.length ? covering.map(endOf).sort().at(-1)! : shift(start, 6);
  return { start, end, items: weeks.filter((w) => dateOf(w) >= start && dateOf(w) <= end).sort((a, b) => a.id - b.id) };
}
const weekEnd = (w: db.Row) => String(w.end ?? "").slice(0, 10) || shift(dateOf(w), 6);
const bottleneckOf = (items: db.Row[]) => items.filter((w) => w.bottleneck === "yes").at(-1);
/** the chain an item feeds, one level up at a time, down to a vision */
function chain(c: Ctx, row: db.Row): db.Row[] {
  const out: db.Row[] = [];
  for (let at = byTitle(c, row.serves); at && !out.includes(at) && out.length < 4; at = byTitle(c, at.serves)) out.push(at);
  return out;
}
const dayBlock = (r: db.Row) => { const i = BLOCKS.findIndex(([name]) => name === r.block); return i < 0 ? BLOCKS.length : i; };

const dot = (status: unknown) => `<span class="dot ${escape(String(status ?? "open").replace(" ", "-"))}" title="${escape(status ?? "open")}"></span>`;
const weekHref = (c: Ctx, date: string) => (weekAround(c, date).start === weekAround(c, c.today).start ? `/${c.tab.slug}/week` : `/${c.tab.slug}/week/${date}`);

/** top right of a ticket: the weekly goal it feeds (outlined when it is or attacks the bottleneck), then the vision. the word
 * bottleneck is written once, in the top line: its ticket comes first among the goals, what attacks it right after */
function links(c: Ctx, row: db.Row): string {
  const up = chain(c, row), base = `/${c.tab.slug}`;
  const hot = up.some((x) => x.bottleneck === "yes");
  const goal = row.level === "day" ? up.find((x) => x.level === "week" && x.bottleneck !== "yes") ?? up.find((x) => x.level === "week") : undefined;
  const vision = up.find((x) => x.level === "life");
  const parts = [
    goal ? `<a class="lk${hot ? " hot" : ""}" href="${weekHref(c, dateOf(goal) || c.today)}#${anchor(title(c, goal))}">${escape(title(c, goal))}</a>` : "",
    vision ? `<a class="lk vision" href="${base}/visions">${escape(title(c, vision))}</a>` : "",
  ].filter(Boolean);
  // a week item attacking the bottleneck feeds it: it sits right under it, so it needs no link of its own
  if (!parts.length && row.level === "week" && hot) return "";
  return parts.length ? `<span class="links">${parts.join("<i>›</i>")}</span>` : `<span class="links none">feeds nothing</span>`;
}
/** a link's text: the site and path, without the scheme or a trailing slash */
const linkText = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
/** a ticket's body, the way an issue tracker shows one: the description (its "[ ]" and "[x]" lines as a checklist that
 * shows what's done), when it counts as done, its links, why (where given), and what happened */
function context(row: db.Row): string {
  const lines = String(row.description ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const box = /^\[( |x|X)\]\s*(.*)$/;
  const desc: string[] = [];
  for (const l of lines) {
    const m = box.exec(l);
    const html = m ? `<li class="${m[1] === " " ? "" : "ok"}">${escape(m[2])}</li>` : `<p class="desc">${escape(l)}</p>`;
    if (m && desc.at(-1)?.endsWith("</ul>")) desc[desc.length - 1] = desc.at(-1)!.replace(/<\/ul>$/, `${html}</ul>`);
    else desc.push(m ? `<ul class="check">${html}</ul>` : html);
  }
  const links = String(row.links ?? "").split("\n").map((s) => s.trim()).filter((u) => /^https?:\/\//.test(u));
  const line = (k: string, v: unknown, cls = "") => (v ? `<p class="ln${cls}"><em>${k}</em>${escape(v)}</p>` : "");
  return [
    desc.join(""),
    line("done when", row.done_when),
    links.length ? `<p class="ln"><em>links</em>${links.map((u) => `<a href="${escape(u)}" target="_blank" rel="noopener noreferrer">${escape(linkText(u))}</a>`).join(" ")}</p>` : "",
    line("why", row.why), line("result", row.result, " result"),
  ].join("");
}
/** one ticket: a small first line with its block, day or why it's here on the left and what it feeds on the right, then its
 * title, its context, and anything after */
const ticket = (c: Ctx, row: db.Row, left: string, after = "") =>
  `<article class="ticket${row.bottleneck === "yes" ? " bn" : ""}" id="${anchor(title(c, row))}"><div class="head"><div class="when">${left}</div>${links(c, row)}</div><div class="body"><div class="top">${dot(row.status)}<a class="t" href="/${c.tab.slug}/${row.id}">${escape(title(c, row))}</a></div>${context(row)}${after}</div></article>`;

/** the switch and the top line every page shares: ‹ where you are ›, and the bottleneck under it */
function header(c: Ctx, on: Route["kind"], step?: { prev: string; next: string; label: string; links: [string, string][] }, bn?: { row: db.Row; href: string }): string {
  const base = `/${c.tab.slug}`;
  const sw = `<nav class="horizons">${([["daily", "day", base], ["weekly", "week", `${base}/week`], ["visions", "visions", `${base}/visions`]] as const)
    .map(([label, k, href]) => `<a class="${k === on ? "on" : ""}" href="${href}"${k === on ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
  if (!step) return sw;
  // ‹ and › at the two ends of the line; between them where you are, the bottleneck and the ways on, all centred
  return `${sw}<div class="topline"><a class="arrow" href="${step.prev}" aria-label="earlier">‹</a><div><b class="here">${escape(step.label)}</b>`
    + (bn ? `<a class="bottleneck" href="${bn.href}"><span>bottleneck</span> ${escape(title(c, bn.row))}</a>` : "")
    + (step.links.length ? `<p class="acts">${step.links.map(([label, href]) => `<a href="${href}">${escape(label)}</a>`).join("")}</p>` : "")
    + `</div><a class="arrow" href="${step.next}" aria-label="later">›</a></div>`;
}
const section = (label: string, body: string) => `<h2 class="sec"><span class="pill">${escape(label)}</span></h2>${body}`;

/** what the day page is drawn from: the items of every week its month touches, whatever is carried, and the goals to feed */
function dayModel(c: Ctx, route: Extract<Route, { kind: "day" }>): DayModel {
  const date = route.date ?? c.today, { first, last } = monthOf(date), now = weekAround(c, date).items;
  const tasks = level(c, "day").filter((r) => (dateOf(r) >= first && dateOf(r) <= last) || isCarried(r, c.today)) as unknown as Task[];
  const fed = new Set(tasks.map((t) => t.serves)), goals = new Map<string, Goal>();
  for (const g of level(c, "week")) if (now.includes(g) || fed.has(title(c, g))) {
    const up = chain(c, g), was = goals.get(title(c, g)); // a goal's title can come back in another week
    goals.set(title(c, g), { title: title(c, g), vision: up.filter((x) => x.level === "life").map((x) => title(c, x))[0], now: now.includes(g) || !!was?.now });
  }
  return { slug: c.tab.slug, date, today: c.today, calendar: route.calendar, from: route.from, tasks, goals: [...goals.values()] };
}
/** the day page: the top line from here, everything under it drawn in the browser from the model (src/day) */
function dayBody(c: Ctx, route: Extract<Route, { kind: "day" }>): string {
  const base = `/${c.tab.slug}`, date = route.date ?? c.today, isToday = date === c.today, bn = bottleneckOf(weekAround(c, date).items);
  const data = JSON.stringify(dayModel(c, route)).replaceAll("<", "\\u003c"); // a "</script>" written in a task can't end this one
  return `${route.calendar ? "" : `<div id="day-search"></div>${header(c, "day", { prev: `${base}/${shift(date, -1)}`, next: `${base}/${shift(date, 1)}`, label: isToday ? "today" : nice(date),
    links: [["calendar", `${base}/${date}?calendar=week&amp;from=${date}`], ...(isToday ? [] : [["today", base] as [string, string]])] },
    bn ? { row: bn, href: `${weekHref(c, date)}#${anchor(title(c, bn))}` } : undefined)}`}<div id="day"></div><script type="application/json" id="day-data">${data}</script><script src="${DAY_PATH}"></script>`;
}

function weekBody(c: Ctx, date: string): string {
  const base = `/${c.tab.slug}`, week = weekAround(c, date), bn = bottleneckOf(week.items);
  const isNow = week.start <= c.today && c.today <= week.end, wasLast = !isNow && weekAround(c, shift(weekAround(c, c.today).start, -1)).start === week.start;
  const label = `${isNow ? "this week" : wasLast ? "last week" : "week"}: ${span(week.start, week.end)}`;
  const days = level(c, "day").filter((r) => !isMeeting(r) && dateOf(r) >= week.start && dateOf(r) <= week.end)
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || dayBlock(a) - dayBlock(b));
  const carried = isNow ? level(c, "week").filter((w) => isOpen(w) && dateOf(w) && weekEnd(w) < week.start) : [];
  const attacks = bn ? week.items.filter((w) => w !== bn && w.serves === title(c, bn)) : [];
  const goals = [...(bn ? [bn] : []), ...attacks, ...week.items.filter((w) => w !== bn && !attacks.includes(w))];
  const fed = (g: db.Row) => {
    const mine = days.filter((r) => r.serves === title(c, g));
    return mine.length ? `<ul class="fed">${mine.map((r) => `<li>${dot(r.status)}<a href="${base}/${dateOf(r)}">${escape(weekday(dateOf(r)))}</a><span>${escape(title(c, r))}</span>${r.result ? `<small>${escape(r.result)}</small>` : ""}</li>`).join("")}</ul>` : "";
  };
  const left = (g: db.Row) => (carried.includes(g) ? `<span class="late">carried</span>` : "");
  return header(c, "week", { prev: `${base}/week/${shift(week.start, -1)}`, next: `${base}/week/${shift(week.end, 1)}`, label, links: isNow ? [] : [["back to this week", `${base}/week`]] },
    bn ? { row: bn, href: `#${anchor(title(c, bn))}` } : undefined)
    + (carried.length ? section("carried", carried.map((g) => ticket(c, g, left(g), fed(g))).join("")) : "")
    + section("goals", goals.map((g) => ticket(c, g, left(g), fed(g))).join("") || `<p class="empty">nothing planned.</p>`);
}

function visionsBody(c: Ctx): string {
  const base = `/${c.tab.slug}`, life = level(c, "life").sort((a, b) => a.id - b.id);
  return header(c, "visions") + (life.length ? `<ol class="visions">${life.map((v) => `<li id="${anchor(title(c, v))}"><a href="${base}/${v.id}">${escape(title(c, v))}</a></li>`).join("")}</ol>` : `<p class="empty">nothing yet.</p>`);
}

export function dailyBody(tab: Tab, rows: db.Row[], today: string, route: Route): string {
  const c = { tab, rows, today };
  return route.kind === "visions" ? visionsBody(c) : route.kind === "week" ? weekBody(c, route.date ?? today) : dayBody(c, route);
}

/** The same as numbers, for GET /api/<tab>/_views: the visions, today's tasks, the week and its bottleneck, and what's carried. */
export function dailyData(tab: Tab, rows: db.Row[], today: string): Record<string, unknown> {
  const c = { tab, rows, today }, week = weekAround(c, today), bn = bottleneckOf(week.items);
  const brief = (r: db.Row) => ({ id: r.id, title: title(c, r), start: r.start ?? null, status: r.status ?? null, serves: r.serves ?? null });
  return {
    today,
    life: level(c, "life").sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, title: title(c, r), why: r.why ?? null, description: r.description ?? null })),
    week: { start: week.start, end: week.end, items: week.items.map(brief) },
    bottleneck: bn ? { ...brief(bn), why: bn.why ?? null } : null,
    today_items: level(c, "day").filter((r) => dateOf(r) === today).map((r) => ({ ...brief(r), block: r.block ?? null, done_when: r.done_when ?? null, end: r.end ?? null, source: r.source ?? null })),
    carried: [...level(c, "day").filter((r) => isCarried(r, today)),
      ...level(c, "week").filter((w) => isOpen(w) && dateOf(w) && weekEnd(w) < week.start)].map(brief),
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
  .horizons { display: flex; gap: 6px; margin-top: 20px; }
  .horizons a { text-decoration: none; padding: 2px 14px; border-radius: 999px; box-shadow: inset 0 0 0 1px var(--line); color: var(--muted); font-size: var(--fs-small); }
  .horizons a.on { background: var(--text); color: var(--bg); box-shadow: none; }
  /* one layout at every width: ‹ and › at the ends, and where you are centred over the bottleneck. the title wraps instead of
     pushing the arrows off the screen */
  .topline { display: grid; grid-template-columns: 24px minmax(0, 1fr) 24px; align-items: start; gap: 4px 16px; margin-top: 22px; text-align: center; }
  .topline .arrow { text-decoration: none; color: var(--muted); font-size: var(--fs-title); line-height: 1.3; }
  .topline .here { display: block; font-weight: 450; font-size: var(--fs-title); color: var(--bright); line-height: 1.3; }
  .bottleneck { text-decoration: none; color: var(--text); font-size: var(--fs-small); line-height: 1.35; }
  .bottleneck span { font-size: var(--fs-tiny); color: var(--faint); }
  .topline .acts { display: flex; justify-content: center; gap: 16px; margin-top: 6px; font-size: var(--fs-small); color: var(--muted); }
  .sec { margin: 30px 0 4px; }
  /* one layout at every width: a small first line, its block and time (or why it's here) on the left and what it feeds at the
     top right, faint and tiny, then its dot and title, and everything else under those. nothing sits beside the title */
  .ticket { display: grid; gap: 4px; padding: 12px 0; margin: 0; border-bottom: 1px solid var(--line); }
  .ticket .head { display: flex; align-items: baseline; justify-content: space-between; gap: 2px 16px; }
  .ticket .head:has(> .when:empty):not(:has(> .links)) { display: none; }
  .ticket .when { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 10px; }
  .late { font-size: var(--fs-tiny); color: var(--bad); }
  .ticket .body { display: grid; gap: 5px; min-width: 0; }
  .ticket .top { display: grid; grid-template-columns: 13px minmax(0, 1fr); gap: 10px; align-items: center; }
  .ticket .top a.t { color: var(--text); }
  .ticket.bn .top a.t { color: var(--bright); }
  .dot { width: 13px; height: 13px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--muted); }
  .dot.done { background: var(--good); box-shadow: none; }
  .dot.in-progress { background: linear-gradient(90deg, var(--bright) 50%, transparent 50%); box-shadow: inset 0 0 0 1.5px var(--bright); }
  .dot.partly { background: linear-gradient(90deg, var(--muted) 50%, transparent 50%); }
  .dot.dropped { box-shadow: inset 0 0 0 1.5px var(--bad); }
  .links { margin-left: auto; min-width: 0; max-width: 60%; display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: baseline; gap: 0 5px; font-size: var(--fs-micro); line-height: 1.4; text-align: right; color: var(--faint); }
  .links i { font-style: normal; color: var(--ghost); }
  .lk { color: var(--faint); overflow-wrap: anywhere; }
  .lk.hot { color: var(--muted); }
  .desc { margin-left: 23px; font-size: var(--fs-small); color: var(--text); }
  .check { list-style: none; margin-left: 23px; display: grid; gap: 2px; font-size: var(--fs-small); color: var(--muted); }
  .check li { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 8px; align-items: baseline; }
  .check li::before { content: ""; width: 10px; height: 10px; border-radius: 3px; box-shadow: inset 0 0 0 1.5px var(--faint); transform: translateY(1px); }
  .check li.ok { color: var(--faint); text-decoration: line-through; text-decoration-color: var(--ghost); }
  .check li.ok::before { background: var(--good); box-shadow: none; }
  .ln { margin-left: 23px; font-size: var(--fs-small); color: var(--text); display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 8px; }
  .ln em { font-style: normal; color: var(--faint); font-size: var(--fs-tiny); padding-top: 2px; }
  .ln a { color: var(--muted); margin-right: 10px; }
  .ln.result { color: var(--muted); }
  .fed { list-style: none; margin: 4px 0 0 23px; display: grid; gap: 3px; font-size: var(--fs-small); }
  .fed li { display: grid; grid-template-columns: 13px 36px minmax(0, 1fr); gap: 2px 10px; align-items: center; }
  .fed li a { color: var(--faint); font-size: var(--fs-tiny); }
  .fed small { grid-column: 3; color: var(--faint); font-size: var(--fs-tiny); }
  .visions { margin-top: 24px; padding-left: 22px; display: grid; gap: 10px; }
  .visions li::marker { color: var(--faint); font-size: var(--fs-small); }
  .visions a { color: var(--text); }
  .empty { margin-top: 16px; color: var(--faint); }
${dayCss}`;
