// Training's two views: the last year as github draws one, a square a day, and under it every sport you've done in that year with
// its own numbers. Nothing here names a sport, an exercise or a number: a sport is a value of the tab's `by` field, an exercise is
// whatever its lifts say, and the numbers are the view's, so whatever an agent logs tomorrow has its row tomorrow (docs/training.md).
import { escape } from "../../../design/html.ts";
import { chart } from "./charts.ts";
import * as db from "./db.ts";
import { DAY, dateField, dayOf, dotBox, filled, finite, isoDay, liftSeries, perDay, pill, quantile, short, title, type Ctx, type ViewResult } from "./measure.ts";
import type { Field, SportNumber, Tab, View } from "./schema.ts";
import { amount, metricName } from "./units.ts";

type Year = Extract<View, { kind: "year" }>;
type Sports = Extract<View, { kind: "sports" }>;
const WEEKS = 53;
const weekday = (t: number) => (new Date(t).getUTCDay() + 6) % 7; // monday is 0
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/** The grid's first day: the monday 52 weeks before this week's. */
const yearStart = (today: number) => today - (weekday(today) + (WEEKS - 1) * 7) * DAY;
/** "today", "yesterday", "nov 29", "aug 4, 2025" */
const when = (t: number, today: number) => (t === today ? "today" : t === today - DAY ? "yesterday" : today - t > 300 * DAY ? `${short(t)}, ${new Date(t).getUTCFullYear()}` : short(t));

/** A square per day of the last 53 weeks, darker to lighter green by how long you trained against your own days (its quarters). A
 * session with no length logged still happened, so it gets the middle shade. A day opens its sessions, and a sport's button
 * leaves only that sport's days. */
export function year(v: Year, { tab, rows, today }: Ctx): ViewResult | null {
  const dated = rows.map((row) => ({ row, t: dayOf(row[v.field]), kind: String(row[v.by] ?? "") })).filter((s): s is { row: db.Row; t: number; kind: string } => s.t !== null && s.t <= today);
  if (!dated.length) return null;
  const from = yearStart(today), inYear = dated.filter((s) => s.t >= from).sort((a, b) => b.t - a.t);
  const length = (row: db.Row) => (filled(row[v.amount]) && Number(row[v.amount]) > 0 ? Number(row[v.amount]) : null);
  const days = new Map<number, typeof inYear>();
  for (const s of inYear) days.set(s.t, [...(days.get(s.t) ?? []), s]);
  const total = (ss: typeof inYear) => { const known = ss.map((s) => length(s.row)).filter((x): x is number => x !== null); return known.length ? known.reduce((a, b) => a + b, 0) : null; };
  const sums = [...days.values()].map(total).filter((x): x is number => x !== null), quarters = sums.length ? [0.25, 0.5, 0.75].map((q) => quantile(sums, q)) : [];
  const shade = (ss: typeof inYear) => { const sum = total(ss); return sum === null ? 2 : 1 + quarters.filter((q) => sum > q).length; };
  const kinds = [...new Set(inYear.map((s) => s.kind).filter(Boolean))].sort((a, b) => inYear.filter((s) => s.kind === b).length - inYear.filter((s) => s.kind === a).length);
  const field = tab.fields.find((f) => f.name === v.amount);
  const months: string[] = [], cells: string[] = [];
  for (let w = 0; w < WEEKS; w++) {
    const monday = from + w * 7 * DAY, d = new Date(monday);
    if (w && w < WEEKS - 1 && d.getUTCDate() <= 7) months.push(`<span style="grid-column:${w + 2}">${MONTHS[d.getUTCMonth()]}</span>`);
    for (let i = 0; i < 7; i++) {
      const t = monday + i * DAY, ss = days.get(t), place = `style="grid-column:${w + 2};grid-row:${i + 2}"`;
      if (t > today) break;
      if (!ss) { cells.push(`<i ${place}></i>`); continue; }
      const sum = total(ss), by = kinds.filter((k) => ss.some((s) => s.kind === k)).map((k) => `${k}:${shade(ss.filter((s) => s.kind === k))}`);
      const said = `${DAYS[i]} ${short(t)}: ${ss.map((s) => String(s.row[tab.title] ?? s.kind)).join(", ")}${sum === null ? "" : `, ${amount(field, sum)}`}`;
      cells.push(`<button type="button" class="g${shade(ss)}" data-day="${isoDay(t)}" data-all="${shade(ss)}" data-by="${escape(by.join("|"))}" title="${escape(said)}" aria-label="${escape(said)}" ${place}></button>`);
    }
  }
  // every session of the year is in the page, hidden until its day is picked
  const sessions = inYear.map((s) => {
    const n = length(s.row), facts = [s.kind, ...(n === null ? [] : [amount(field, n)]), ...(v.also ?? []).filter((name) => filled(s.row[name])).map((name) => { const f = tab.fields.find((x) => x.name === name); return f?.type === "int" || f?.type === "number" ? amount(f, Number(s.row[name])) : String(s.row[name]); })];
    return `<li data-on="${isoDay(s.t)}" data-kind="${escape(s.kind)}" hidden><a href="/${tab.slug}/${s.row.id}">${title(tab, s.row)}</a><small>${when(s.t, today)}</small><span>${facts.filter(Boolean).map((x) => `<span>${escape(x)}</span>`).join("")}</span></li>`;
  }).join("");
  const chips = `<div class="chips" role="group" aria-label="sport">${["", ...kinds].map((k) => `<button type="button" data-kind="${escape(k)}" aria-pressed="${!k}">${escape(k || "all")}</button>`).join("")}</div>`;
  const html = `<section class="view year">${chips}<div class="yearbox"><div class="squares">${months.join("")}${[0, 2, 4].map((i) => `<small style="grid-row:${i + 2}">${DAYS[i]}</small>`).join("")}${cells.join("")}</div></div>
<p class="shades">less ${[0, 1, 2, 3, 4].map((n) => `<i class="g${n}"></i>`).join("")} more</p><ul class="picked">${sessions}</ul></section>${SCRIPT}`;
  const sorted = [...new Set(dated.map((s) => s.t))].sort((a, b) => a - b), last = sorted.at(-1)!, longest = sorted.slice(1).reduce((gap, t, i) => Math.max(gap, t - sorted[i]), 0);
  return { kind: "year", label: "year", html, data: { since: isoDay(from), sessions: inYear.length, days: days.size, by: Object.fromEntries(kinds.map((k) => [k, inYear.filter((s) => s.kind === k).length])),
    last: isoDay(last), days_since_last: Math.round((today - last) / DAY), longest_gap_days: Math.round(longest / DAY), longer_gap_than_ever: sorted.length > 1 && today - last > longest } };
}

type Reading = { t: number; y: number; id: number };
/** A number's name: what the view calls it, else its field's. It is also its address, /training/run/pace. */
const nameOf = (n: SportNumber) => n.label ?? metricName(n.field);
/** How a number reads: its field's unit, or for one divided by another (minutes over km), minutes and seconds for each. */
const unitOf = (tab: Tab, n: SportNumber): Field => {
  const f = tab.fields.find((x) => x.name === n.field)!, over = n.over ? tab.fields.find((x) => x.name === n.over) : undefined;
  return over ? { name: nameOf(n), type: "number", unit: `${f.unit}/${over.unit}` } : f;
};
const readings = (tab: Tab, n: SportNumber, rows: db.Row[]): Reading[] => rows.flatMap((row) => {
  const t = dayOf(row[dateField(tab)]), y = Number(row[n.field]), per = n.over ? Number(row[n.over]) : 1;
  return t === null || !filled(row[n.field]) || !finite(y) || y <= 0 || !(per > 0) ? [] : [{ t, y: y / per, id: row.id }];
}).sort((a, b) => a.t - b.t || a.id - b.id);
const bestOf = (n: SportNumber, pts: Reading[]) => (n.better ? pts.reduce((a, p) => ((n.better === "higher" ? p.y > a.y : p.y < a.y) ? p : a)) : null);
/** What a sport is measured by: the view's numbers that are for it and that it has twice, else how long it took. */
function numbersFor(tab: Tab, v: Sports, kind: string, rows: db.Row[], otherwise: boolean) {
  const has = (n: SportNumber) => ({ n, pts: readings(tab, n, rows) }), some = v.numbers.filter((n) => !n.only || n.only.includes(kind)).map(has).filter((x) => x.pts.length > 1);
  return some.length || !otherwise ? some : [has({ field: v.time })].filter((x) => x.pts.length > 1);
}

/** Each sport of the last year under its own heading, the most often done first: its exercises, the last trained on top, then its
 * numbers. The latest reading on the right, the best under the name, the last 14 in the box. */
export function sports(v: Sports, { tab, rows, today }: Ctx): ViewResult | null {
  const from = yearStart(today), count = new Map<string, number>();
  for (const row of rows) { const t = dayOf(row[dateField(tab)]), kind = String(row[v.by] ?? ""); if (kind && t !== null && t >= from && t <= today) count.set(kind, (count.get(kind) ?? 0) + 1); }
  const data: Record<string, unknown>[] = [];
  const line = (href: string, name: string, shown: string, best: string, tone: string, t: number, ys: number[]) =>
    `<a class="metric" href="${href}"><span class="name">${escape(name)}</span><span class="val">${escape(shown)}</span><span class="why">${best ? `<span${tone ? ` class="${tone}"` : ""}>best ${escape(best)}</span>` : ""}<span>${when(t, today)}</span></span>${dotBox(ys.slice(-14))}</a>`;
  const html = [...count].sort((a, b) => b[1] - a[1]).map(([kind, n]) => {
    const mine = rows.filter((row) => String(row[v.by] ?? "") === kind), exercises: Record<string, unknown>[] = [], numbers: Record<string, unknown>[] = [];
    const lifts = (v.lifts ? [...liftSeries(tab, mine, v.lifts)] : []).filter(([, pts]) => pts.length > 1 && pts.at(-1)!.t >= from).sort((a, b) => b[1].at(-1)!.t - a[1].at(-1)!.t).map(([name, pts]) => {
      const last = pts.at(-1)!, best = pts.reduce((a, p) => (p.top > a.top || (p.top === a.top && p.reps > a.reps) ? p : a));
      // green: the latest session is the best and beats the first. red: the latest is below the best
      const tone = last === best && last.top > pts[0].top ? "good" : last.top < best.top ? "bad" : "";
      exercises.push({ exercise: name, latest: last.label, latest_on: isoDay(last.t), best: best.label, best_on: isoDay(best.t), sessions: pts.length, trend: tone === "good" ? "new best" : tone === "bad" ? "below best" : "steady" });
      // bodyweight work is drawn by its reps until weight is added
      return line(`/${tab.slug}/lifts/${encodeURIComponent(name)}`, name, last.label, best.label, tone, last.t, pts.map((p) => (best.top ? p.top : p.reps)));
    });
    const rest = numbersFor(tab, v, kind, mine, !lifts.length).map(({ n: number, pts }) => {
      const last = pts.at(-1)!, best = bestOf(number, pts), f = unitOf(tab, number), name = nameOf(number);
      numbers.push({ name, latest: amount(f, last.y), latest_on: isoDay(last.t), ...(best ? { best: amount(f, best.y), best_on: isoDay(best.t) } : {}), sessions: pts.length });
      return line(`/${tab.slug}/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`, name, amount(f, last.y), best ? amount(f, best.y) : "", best === last ? "good" : "", last.t, pts.map((p) => p.y));
    });
    data.push({ sport: kind, sessions_last_year: n, ...(exercises.length ? { exercises } : {}), ...(numbers.length ? { numbers } : {}) });
    return lifts.length + rest.length ? `<section class="view" data-sport="${escape(kind)}">${pill(kind)}<div class="metrics">${[...lifts, ...rest].join("")}</div></section>` : "";
  }).filter(Boolean);
  return data.length ? { kind: "sports", label: "sports", data: { sports: data }, html: html.join("\n") } : null;
}

/** One number of one sport: every session on a zoomable chart, the best in green, and the last 14 listed. */
export async function sportPage(tab: Tab, database: D1Database, kind: string, name: string): Promise<{ title: string; body: string } | null> {
  const v = tab.views?.find((x): x is Sports & { page?: boolean } => x.kind === "sports");
  if (!v) return null;
  const rows = (await db.list(database, tab)).filter((row) => String(row[v.by] ?? "") === kind), number = [...v.numbers, { field: v.time }].find((n) => nameOf(n) === name);
  const pts = number && (!number.only || number.only.includes(kind)) ? readings(tab, number, rows) : [];
  if (!number || !pts.length) return null;
  const f = unitOf(tab, number), best = bestOf(number, pts), last = pts.at(-1)!, shown = (p: Reading) => escape(amount(f, p.y));
  return { title: `${kind}, ${name}`, body: `<h1>${escape(name)}</h1>
<p class="lift-best">${escape(kind)}</p>
<p class="verdict"><span${best === last ? ' class="good"' : ""}>${shown(last)}</span> <span>${best && best !== last ? `best ${shown(best)} on ${short(best.t)}, ${new Date(best.t).getUTCFullYear()}` : best ? "best ever" : ""}</span></p>
${chart({ points: perDay(pts), base: `/${tab.slug}/`, unit: f.unit, int: f.type === "int", best: best ? [isoDay(best.t), isoDay(best.t)] : undefined })}
<ul class="sessions">${[...pts].reverse().slice(0, 14).map((p) => `<li><a href="/${tab.slug}/${p.id}">${short(p.t)}</a><span class="sets"><span${p === best ? ' class="good"' : ""}>${shown(p)}</span></span></li>`).join("")}</ul>` };
}

// a sport's button: its days stay lit, in the shade of that sport alone, and the other sports' numbers go. a day: its sessions show.
const SCRIPT = `<script>(()=>{const y=document.querySelector(".year");if(!y)return;const all=(q,r=y)=>[...r.querySelectorAll(q)];let kind="",day="";
const box=y.querySelector(".yearbox");box.scrollLeft=box.scrollWidth;
const draw=()=>{all(".chips button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.kind===kind)));
all("button[data-day]").forEach(b=>{const own=kind&&b.dataset.by.split("|").find(x=>x.slice(0,x.lastIndexOf(":"))===kind);b.className="g"+(kind?own?own.slice(own.lastIndexOf(":")+1):0:b.dataset.all);b.disabled=!!kind&&!own;b.setAttribute("aria-pressed",String(b.dataset.day===day))});
all(".picked li").forEach(l=>l.hidden=l.dataset.on!==day||(!!kind&&l.dataset.kind!==kind));
all("[data-sport]",document).forEach(s=>s.classList.toggle("off",!!kind&&s.dataset.sport!==kind))};
y.addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;if(b.dataset.day)day=day===b.dataset.day?"":b.dataset.day;else{kind=b.dataset.kind;day=""}draw()})})()</script>`;

export const SPORTS_CSS = `
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chips button { font: inherit; font-size: var(--fs-small); color: var(--muted); background: none; border: 0; border-radius: 999px; padding: 2px 14px; box-shadow: inset 0 0 0 1px var(--line); cursor: pointer; }
  .chips button:hover { color: var(--hover); } .chips button[aria-pressed="true"] { color: var(--bg); background: var(--text); box-shadow: none; }
  /* a year is 53 weeks wide: where they don't fit it scrolls sideways in its own box, opened at today */
  .yearbox { overflow-x: auto; margin-top: 20px; padding-bottom: 4px; }
  .squares { display: grid; grid-template-columns: 26px repeat(53, minmax(0, 1fr)); grid-template-rows: 18px repeat(7, auto); gap: 2px; min-width: 600px; }
  .squares > span { grid-row: 1; width: 0; font-size: var(--fs-micro); color: var(--muted); } .squares > small { grid-column: 1; align-self: center; font-size: var(--fs-micro); line-height: 1; color: var(--faint); }
  .squares > button, .squares > i, .shades i { display: block; aspect-ratio: 1; border: 0; padding: 0; border-radius: 2px; background: var(--raised); }
  .squares > button { cursor: pointer; } .squares > button:disabled { cursor: default; } .squares > button[aria-pressed="true"] { outline: 1.5px solid var(--bright); }
  .year .g1 { background: color-mix(in srgb, var(--good) 32%, var(--bg)); } .year .g2 { background: color-mix(in srgb, var(--good) 55%, var(--bg)); }
  .year .g3 { background: color-mix(in srgb, var(--good) 78%, var(--bg)); } .year .g4 { background: color-mix(in srgb, var(--good) 88%, white); }
  .shades { display: flex; justify-content: flex-end; align-items: center; gap: 3px; margin-top: 8px; font-size: var(--fs-micro); color: var(--faint); } .shades i { width: 10px; }
  .picked { list-style: none; display: grid; gap: 12px; margin-top: 12px; }
  .picked li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 16px; align-items: baseline; padding: 12px 14px; border-radius: 10px; background: var(--surface); } .picked li[hidden] { display: none; }
  .picked small { color: var(--muted); font-size: var(--fs-tiny); } .picked li > span { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 2px 14px; color: var(--muted); font-size: var(--fs-small); }
  .view.off { display: none; }
`;
