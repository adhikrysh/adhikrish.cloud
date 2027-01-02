import { tabIcon } from "./navigation.ts";
import { path as libraryPath } from "virtual:library";
import libraryCss from "./library/library.css?raw";
import { path as brainPath } from "virtual:brain";
import controlsCss from "./brain/controls.css?raw";
import brainCss from "./brain/brain.css?raw";
// The read-only pages: a tab (the search, its views, then its rows unless the views already show them all), a row (everything about it).
// Every page has the same frame, as wide as the window: on top the tabs, and at the right the skills and what the agents are told. On a
// phone they are one line, swiped sideways. Under it a tab's search, centered above the content, then the page: the whole width, or a reading column in the middle.
// Everything comes from the tab definition, so a tab added through the api gets the same layout and its place in the line.
import { escape, page as shell, type Design } from "../../../design/html.ts";
import { TRAINING } from "./activities.ts";
import { bets, BETS_CSS, betsOf } from "./bets.ts";
import { BROWSER_CSS, FILLS_CSS } from "./browser.ts";
import { DAILY_CSS, dailyBody, timeLeft, type Route } from "./daily.ts";
import * as db from "./db.ts";
import type { Meeting } from "./day/model.ts";
import { todayHere } from "./here.ts";
import { NOTES } from "./memory.ts";
import { coaches as coachSkills } from "./skills.ts";
import { parseLifts } from "./lifts.ts";
import { people, PEOPLE_CSS } from "./people.ts";
import { graph } from "./refs.ts";
import type { Field, Tab, Value } from "./schema.ts";
import { paces, splits, type Point, type Track } from "./track.ts";
import { amount, grouped, hhmm, metricName } from "./units.ts";
import { isBirthday, weeksLived } from "./live.ts";
import { isTrend, trends, TRENDS_CSS } from "./trends.ts";
import { matches, renderViews, VIEW_CSS } from "./views.ts";

/** Asks the browser to fetch a page when you point at its link or start to press it, so it's already here when you click. Browsers
 * that don't know this skip it. Every page is a plain read, and a write from the site drops what was fetched (src/index.ts). */
const AHEAD = `\n<script type="speculationrules">${JSON.stringify({ prefetch: [{ where: { and: [{ href_matches: "/*" }, { not: { href_matches: "/api/*" } }] }, eagerness: "moderate" }] })}</script>`;
/** What every page is framed with: the tabs and everyone who has written notes (db.frame), and the shared css. */
export type Site = { design: Design; tabs: Tab[]; writers: string[] };
type Page = { title: string; body: string; css?: string; at?: string; here?: "brain" | "skills" | "agents"; back?: { href: string; label: string }; schema?: Tab; search?: string; wide?: boolean };

/** Every page goes through here. `at` is the tab it belongs to, lit in the bar, and `here` the link at its right; `back` puts an arrow to its parent before the bar, on
 * every page below a tab; `schema` links the tab's definition at the bottom; `search` is centered over the page; `wide` is a page that uses
 * the whole window. */
function page(site: Site, { title, body, css = "", at, here, back, schema, search, wide }: Page): string {
  const link = (href: string, name: string, on: boolean) => `<a href="${href}"${on ? ' class="on" aria-current="page"' : ""}>${tabIcon(href)}${escape(name)}</a>`;
  // Brain is a dedicated collection, so it has no schema row in the saved tab order.
  const visible = site.tabs.filter(t => !t.hidden);
  const links = visible.map(t => t.slug === "recommendations"
    ? link("/library", "library", t.slug === at)
    : link(`/${t.slug}`, t.label, t.slug === at));
  links.splice(visible.findIndex(t => t.slug === "daily") + 1, 0, link("/brain", "brain", here === "brain"));
  const tabs = (back ? `<a class="back" href="${back.href}" aria-label="back to ${escape(back.label)}">←</a>` : "")
    + links.join("");
  const side = link("/skills", "skills", here === "skills") + link("/agents", "agents", here === "agents");
  return shell({ design: site.design, title: `${title} | senior intern`, nav: `<div class="tabs">${tabs}</div><div class="elsewhere">${side}</div>${LIT}${DRAG}`, head: title === "library" ? HEAD + '<meta name="referrer" content="no-referrer">' : HEAD,
    body: `${search ? `      <header class="top">${search}</header>\n` : ""}      <div class="${wide ? "wide" : "column"}">\n${body}\n      </div>${schema ? `\n      <a class="schema" href="/api/_tabs/${schema.slug}">schema</a>` : ""}${AHEAD}`,
    css: CSS + css })
    // Replace the shared favicon so browsers never choose it over the home screen photo.
    .replace(/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/png" sizes="180x180" href="/apple-touch-icon.png">');
}
/** Let iOS keep the page below the opaque status bar, even while scrolling. */
const HEAD = `${import.meta.env.RESUME_SCRIPT}<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="senior intern">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="theme-color" content="#000">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
`;
/** On a phone the bar is one line that scrolls sideways: this brings the lit link into it, before the first paint. */
const LIT = `<script>{const n=document.currentScript.parentElement,a=n.querySelector("a.on");const reveal=()=>{if(a&&n.scrollWidth>n.clientWidth)n.scrollLeft=a.offsetLeft-n.clientWidth/3};reveal();addEventListener("resize",reveal)}</script>`;

/** The tabs move: drag one sideways with a mouse, or hold it about half a second on a phone until it lifts and then slide it (a plain
 * swipe still scrolls the bar). The others make way as it passes them, and letting go saves the order (PUT /api/_order) and keeps you
 * where you were. A click that didn't drag still opens the tab. */
const DRAG = `<script>{
const nav = document.currentScript.parentElement, strip = nav.querySelector(".tabs");
let held = null, timer = 0, startX = 0, moved = false;
const tabs = () => [...strip.querySelectorAll("a:not(.back):not([href='/brain'])")];
const order = () => tabs().map((a) => a.pathname === "/library" ? "recommendations" : a.getAttribute("href").slice(1));
let before = order();
function lift(a) { held = a; a.classList.add("held"); nav.classList.add("dragging"); }
function slide(x) {
  const r = nav.getBoundingClientRect();
  if (x < r.left + 32) nav.scrollLeft -= 8; else if (x > r.right - 32) nav.scrollLeft += 8;
  for (const t of tabs()) {
    if (t === held) continue;
    const b = t.getBoundingClientRect(), mid = b.left + b.width / 2;
    if (x < mid && t.compareDocumentPosition(held) & Node.DOCUMENT_POSITION_FOLLOWING) { strip.insertBefore(held, t); return; }
    if (x > mid && t.compareDocumentPosition(held) & Node.DOCUMENT_POSITION_PRECEDING) { strip.insertBefore(held, t.nextSibling); return; }
  }
}
async function drop() {
  clearTimeout(timer);
  if (!held) return;
  held.classList.remove("held"); nav.classList.remove("dragging"); held = null; moved = true;
  const daily = strip.querySelector('a:not(.back)[href="/daily"]');
  if (daily) daily.after(strip.querySelector('a:not(.back)[href="/brain"]'));
  const now = order();
  if (now.join() === before.join()) return;
  const r = await fetch("/api/_order", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tabs: now }) }).catch(() => null);
  if (r && r.ok) before = now; else location.reload();
}
const tabAt = (e) => { const a = e.target.closest && e.target.closest("a"); return a && a.pathname !== "/brain" && strip.contains(a) && !a.classList.contains("back") ? a : null; };
nav.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || e.button !== 0) return;
  const a = tabAt(e); if (!a) return;
  startX = e.clientX; moved = false;
  const move = (m) => { if (!held && Math.abs(m.clientX - startX) > 5) lift(a); if (held) slide(m.clientX); };
  const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); drop(); };
  addEventListener("pointermove", move); addEventListener("pointerup", up);
});
nav.addEventListener("touchstart", (e) => {
  const a = tabAt(e); if (!a || e.touches.length > 1) return;
  startX = e.touches[0].clientX; moved = false;
  timer = setTimeout(() => { lift(a); navigator.vibrate && navigator.vibrate(10); }, 450);
}, { passive: true });
nav.addEventListener("touchmove", (e) => {
  if (held) { e.preventDefault(); slide(e.touches[0].clientX); }
  else if (Math.abs(e.touches[0].clientX - startX) > 8) clearTimeout(timer);
}, { passive: false });
nav.addEventListener("touchend", (e) => { if (held) e.preventDefault(); drop(); });
nav.addEventListener("touchcancel", drop);
nav.addEventListener("click", (e) => { if (moved && tabAt(e)) { e.preventDefault(); moved = false; } }, true);
nav.addEventListener("contextmenu", (e) => { if (tabAt(e)) e.preventDefault(); });
nav.addEventListener("dragstart", (e) => e.preventDefault());
}</script>`;

const CSS = `
  /* senior intern is blacker than the other sites, so what you move around in or pick up stands out from the page without a border */
  :root { --bg: #000; --surface: #0c0c0b; --raised: #161614; --line: #1e1e1c; --block: #262624; --edge: clamp(20px, 3.4vw, 56px); --fs-figure: 34px; }
  body { padding: 0 var(--edge) 64px; }
  .reading { max-width: none; }
  :is(#day .acts, #brain .actions, #brain .selected, #brain .local-root, #brain .graph-results, #people .about, #graph-options) button {
    padding: var(--graph-inset) var(--graph-gap);
    border-radius: var(--action-radius);
    min-height: var(--graph-row);
    font-size: var(--fs-small);
    background: var(--block);
    color: var(--bright);
    text-decoration: none;
  }
  :is(#day .acts, #brain .actions) button:is([type=submit], :not([type])) { background: var(--bright); color: var(--bg); }
  @media (pointer: coarse) {
    :is(#day .acts, #brain .actions, #people .about) button { min-height: var(--graph-hit); }
  }
  /* the bar: every tab, on every page, the one you're in lit, and the rest of the site at the right. it is the site's only menu, so
     its links go without underlines */
  nav[aria-label="site"] { justify-content: space-between; overflow-x: auto; scrollbar-width: none; gap: 0 var(--lib-line); padding: calc(16px + var(--app-top)) 0 12px; }
  nav[aria-label="site"] > div { display: flex; flex: none; gap: 0 var(--editor-edge); align-items: center; }
  nav[aria-label="site"] a { display: inline-flex; align-items: center; gap: var(--graph-inset); min-height: var(--graph-hit); white-space: nowrap; font-size: var(--fs-small); text-decoration: none; }
  nav[aria-label="site"] svg { width: var(--fs-body); height: var(--fs-body); fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
  nav a.on { color: var(--bright); font-weight: 500; }
  .pill:not(.outline,.good,.bad) { background: var(--bright); font-weight: 500; border-radius: var(--action-radius); }
  .pill { padding-inline: var(--graph-gap); }
  .project-list li > a { color: var(--bright); font-weight: 450; }
  .project-list li > a:hover { color: var(--hover); }
  nav .elsewhere a { color: var(--muted); } nav a:hover, nav .elsewhere a:hover, nav .elsewhere a.on { color: var(--bright); }
  nav .tabs a { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; } nav .tabs a.held { color: var(--bright); cursor: grabbing; } nav.dragging { cursor: grabbing; }
  nav[aria-label="site"] a.back { margin: 0; padding: 4px 0; font-size: var(--fs-body); color: var(--text); }
  main { margin-top: 12px; } article { margin-top: 0; }
  .top { display: flex; flex-direction: column-reverse; align-items: center; gap: 16px; margin-bottom: 32px; }
  .top > * { min-width: 0; max-width: 100%; }
  .top > :is(.search, .finder, #day-search) { width: min(100%, 560px); }
  .life { flex: 0 0 auto !important; margin-right: auto; padding-right: 20px; text-wrap: balance; font-size: var(--fs-title); line-height: 44px; letter-spacing: -0.03em; color: var(--muted); } .life b { font-weight: 380; color: var(--bright); font-variant-numeric: tabular-nums; }
  .column { max-width: 640px; margin-inline: auto; }
  .schema { display: inline-block; margin-top: 64px; font-size: var(--fs-tiny); color: var(--ghost); }
  .search { position: relative; }
  .search svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: var(--fs-body); height: var(--fs-body); stroke: var(--muted); fill: none; stroke-width: 1.6; pointer-events: none; }
  .search input { width: 100%; background: var(--raised); border: 0; border-radius: var(--graph-space); color: var(--bright);
                  font: inherit; font-size: var(--fs-body); line-height: var(--editor-edge); padding: var(--fs-micro) var(--lib-line) var(--fs-micro) calc(var(--lib-pad) + var(--editor-edge)); outline: none; transition: background 220ms ease; -webkit-appearance: none; }
  .search input::placeholder { color: var(--muted); opacity: 1; }
  .search input:hover, .search input:focus { background: var(--line); }
  .search input:focus-visible { box-shadow: inset 0 0 0 1px var(--muted); }
  .search kbd { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); font: var(--fs-tiny) ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--faint); }
  .search kbd { pointer-events: none; } .search input:focus + kbd, .search input:not(:placeholder-shown) + kbd { display: none; }
  .project-list { margin-top: 24px; }
  .project-list li + li { margin-top: 26px; }
  .project-list a.head { padding-block: 0; }
  .bits { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; }
  .project-list .line { color: var(--muted); font-size: var(--fs-small); margin-top: 4px; }
  .project-list .snippet { color: var(--muted); font-size: var(--fs-small); line-height: 1.6; margin-top: 6px;
                           display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .links { margin-top: 6px; font-size: var(--fs-small); display: flex; gap: 16px; flex-wrap: wrap; }
  .links a { color: var(--muted); }
  .aside { display: inline-flex; gap: 12px; align-items: baseline; font-size: var(--fs-tiny); }
  .meta { color: var(--muted); font-size: var(--fs-small); margin-top: 10px; }
  .detail h2 { font-size: var(--fs-small); font-weight: 450; color: var(--faint); margin-top: 32px; }
  .prose { margin-top: 8px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.7; }
  .steps { margin-top: 8px; list-style: none; line-height: 1.8; }
  .steps li:has(.sets) { display: grid; grid-template-columns: minmax(110px, 180px) minmax(0, 1fr); gap: 16px; }
  .steps .ex { color: var(--muted); } .steps .sets { display: flex; flex-wrap: wrap; gap: 0 18px; } .steps .sets span { white-space: nowrap; }
  /* the one way to show labels and their values, on every page: two columns at any width. the label column takes what its
     longest label needs, up to 40%; past that a label wraps, and a long value wraps inside its column */
  .pairs { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 6px 24px; margin: 0; }
  .pairs dt { color: var(--muted); }
  .pairs dd { margin: 0; overflow-wrap: anywhere; }
  dl.pairs { margin-top: 32px; }
  /* a search looks through what the page shows. a page that ends in a list gives way to its results */
  .searching .views:not(.found) { display: none; } .views.found .miss { display: none; }
  .empty { color: var(--muted); margin-top: 32px; }
  /* pages as white rounded squares; the one you're on is outlined, like a state pill */
  .pager { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 40px; }
  .pager a, .pager span { display: inline-flex; align-items: center; justify-content: center; min-width: 28px; height: 28px; padding: 0 8px;
                          border-radius: 6px; font-size: var(--fs-tiny); text-decoration: none; }
  .pager a { background: var(--text); color: var(--bg); transition: background 220ms ease; }
  .pager a:hover, .pager a:focus-visible { background: var(--hover); color: var(--bg); }
  .pager .at { color: var(--text); box-shadow: inset 0 0 0 1px currentColor; }
  .pager .gap { color: var(--faint); min-width: 0; padding: 0 2px; }
  .day { margin-top: 36px; }
  .day h2 { font-size: var(--fs-small); font-weight: 450; color: var(--faint); }
  .day .project-list { margin-top: 12px; }
  .day .project-list li + li { margin-top: 18px; }
  .rows > details.group:first-child { margin-top: 24px; } /* the same gap under the search as a flat list gets */
  details.group summary { list-style: none; cursor: pointer; padding: 10px 0; }
  details.group summary::-webkit-details-marker { display: none; }
  /* the arrow turns about its own centre, so open and closed sit on the same line */
  details.group summary::before { content: "›"; color: var(--faint); display: inline-block; width: 10px; margin-right: 8px; line-height: 1; text-align: center; transition: transform 220ms ease; }
  details.group[open] summary::before { transform: rotate(90deg); }
  details.group .project-list { margin: 4px 0 18px 18px; }
  .section h2 { margin-top: 36px; }
  .section dl { margin-top: 12px; }
  .part { margin-top: 14px; }
  .part .bar { display: flex; height: 10px; border-radius: 2px; overflow: hidden; gap: 1px; margin-top: 6px; }
  .part .bar i { display: block; background: var(--muted); }
  .part .bar i:nth-child(2) { background: var(--faint); } .part .bar i:nth-child(3) { background: var(--ghost); } .part .bar i:nth-child(4) { background: var(--line); }
  .part .keys { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--muted); font-size: var(--fs-small); margin-top: 6px; }
  .boxes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 16px; align-items: start; margin-top: 24px; }
  .numbers { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 40px 48px; align-items: start; margin-top: 48px; font-size: var(--fs-small); }
  .numbers > div > :first-child, .numbers .section h2 { margin-top: 0; }
  .numbers dl + .section { margin-top: 28px; }
  .timeline { padding: 20px 24px; border-radius: 20px; background: var(--surface); } .detail .timeline h2 { margin: 0; color: var(--text); }
  .timeline svg { width: 100%; max-width: 460px; height: auto; display: block; margin-top: 12px; overflow: visible; }
  .timeline polyline { fill: none; stroke: var(--muted); stroke-width: 1.5; stroke-linejoin: round; }
  .timeline text { fill: var(--faint); font-size: var(--fs-tiny); }
  .timeline line { stroke: var(--line); } .timeline rect { fill: var(--raised); } .timeline circle { fill: var(--bright); } .timeline dl { margin-top: 12px; }
  .route polyline { stroke: var(--text); stroke-width: 2; }
  /* a phone gets the same page with its sides under each other, and the search across it */
  @media (max-width: 720px) { .top { gap: 12px; margin-bottom: 24px; } .life { padding: 0; } nav[aria-label="site"] { flex-wrap: nowrap; gap: 0 24px; padding: calc(12px + var(--app-top)) 0 8px; overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); } nav[aria-label="site"]::-webkit-scrollbar { display: none; } nav[aria-label="site"] > div { flex-wrap: nowrap; flex: none; column-gap: 18px; } nav .elsewhere { padding-right: 24px; } nav[aria-label="site"] a { padding-block: 8px; white-space: nowrap; } .life { font-size: min(var(--fs-heading), 5vw); line-height: 1.3; } }
  /* an iphone zooms the whole page into any field smaller than 16px, and it has no key to press */
  @media (pointer: coarse) { .search input { font-size: var(--fs-body); } .search kbd { display: none; } }
  @media (prefers-reduced-motion: reduce) { .search input, details.group summary::before { transition: none; } }
`;

// Live search. What the page already shows is matched as you type: a metric's row, a card (by everything its row holds, data-s). On a page whose views show every row that is the whole search; on the others the server is
// asked for the matching rows too, and answers that arrive out of order are dropped. The url follows, so back and reload keep the search.
const LIVE_SEARCH = `<script>(()=>{const f=document.querySelector(".search"),i=f?.querySelector("input"),box=document.querySelector(".results");if(!i||!box)return;
const views=document.querySelector(".views.found"),whole=f.hasAttribute("data-whole");
const look=q=>{document.body.classList.toggle("searching",!!q);if(!views)return;const w=q.toLowerCase().split(/\\s+/).filter(Boolean);let any=false;
for(const s of views.querySelectorAll(".view")){const h=s.querySelector("h2")?.textContent??"",rows=[...s.querySelectorAll(".metric,.card")];
for(const r of rows){const miss=!w.every(x=>(h+" "+(r.dataset.s??r.textContent)).toLowerCase().includes(x));r.classList.toggle("miss",miss);any||=!miss}
s.classList.toggle("miss",!!w.length&&!rows.some(r=>!r.classList.contains("miss")))}
if(whole){box.replaceChildren();if(q&&!any){const p=document.createElement("p");p.className="empty";p.textContent='nothing matches "'+q+'".';box.append(p)}}};look(i.value.trim());
let n=0,t;const run=()=>{const q=i.value.trim(),k=++n,u=new URL(location.href);u.search=q?"?q="+encodeURIComponent(q):"";look(q);clearTimeout(t);
t=setTimeout(()=>{if(whole)return history.replaceState(null,"",u);fetch(u).then(r=>r.text()).then(h=>{if(k!==n)return;const d=new DOMParser().parseFromString(h,"text/html").querySelector(".results");if(d)box.innerHTML=d.innerHTML;history.replaceState(null,"",u)})},180)};
i.addEventListener("input",run);f.addEventListener("submit",e=>e.preventDefault());
i.addEventListener("keydown",e=>{if(e.key==="Escape"&&i.value){e.preventDefault();i.value="";i.dispatchEvent(new Event("input"))}});
addEventListener("keydown",e=>{if(e.key==="/"&&document.activeElement!==i){e.preventDefault();i.focus();i.select()}})})()</script>`;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const label = (name: string) => name.replaceAll("_", " ");
type Parts = { y: number; mo: number; d: number; h?: number; mi?: string };
const parse = (value: string): Parts | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(value);
  return m ? { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: m[4] === undefined ? undefined : Number(m[4]), mi: m[5] } : null;
};
const clock = (p: Parts) => (p.h === undefined ? "" : `${p.h % 12 || 12}:${p.mi} ${p.h < 12 ? "am" : "pm"}`);

/** "sep 17" this year, "jun 25, 2025" otherwise; "long" is "thu, sep 17, 2026". The day as written, no timezone shift. */
function day(p: Parts, style: "short" | "long"): string {
  const base = `${MONTHS[p.mo - 1]} ${p.d}`;
  if (style === "long") return `${DAYS[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()]}, ${base}, ${p.y}`;
  return p.y === new Date().getUTCFullYear() ? base : `${base}, ${p.y}`;
}

/** "yesterday", "2 weeks ago", "in 3 days", counted from `today`: the date where you are (src/here.ts), never the utc clock. */
function relative(p: Parts, today: number): string {
  const days = Math.round((Date.UTC(p.y, p.mo - 1, p.d) - today) / 86_400_000);
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  if (days === 1) return "tomorrow";
  const n = Math.abs(days);
  const [count, unit] = n < 14 ? [n, "day"] : n < 60 ? [Math.round(n / 7), "week"] : n < 730 ? [Math.round(n / 30.44), "month"] : [Math.round(n / 365.25), "year"];
  const span = `${count} ${unit}${count === 1 ? "" : "s"}`;
  return days < 0 ? `${span} ago` : `in ${span}`;
}

/** "https://www.linkedin.com/in/x" -> "linkedin"; "https://x.com/y" -> "x". */
const site = (url: string) => {
  try { const parts = new URL(url).hostname.replace(/^www\./, "").split("."); return parts.length > 1 ? parts.at(-2)! : parts[0]; } catch { return "link"; }
};

const present = (v: Value | undefined): v is Value => v !== undefined && v !== null && v !== "";
const field = (tab: Tab, name: string) => tab.fields.find((f) => f.name === name)!;

/**
 * One value, formatted for where it appears.
 * aside (right of a row): short dates, numbers with units, enums as a pill (tinted green or red by the field's colors).
 * line (under a row): dates as "review in 3 years" / "met 5 months ago" (the field name minus "date").
 * detail (a row's page): the full date and how long ago.
 */
function show(f: Field, value: Value, where: "aside" | "line" | "detail", today: number): string {
  switch (f.type) {
    case "date":
    case "datetime": {
      const p = parse(String(value));
      if (!p) return escape(value);
      if (where === "line") return escape([label(f.name).replace(/ ?date$/, ""), relative(p, today)].filter(Boolean).join(" "));
      if (where === "detail") return escape(`${[day(p, "long"), clock(p)].filter(Boolean).join(", ")}, ${relative(p, today)}`);
      return escape([day(p, "short"), clock(p)].filter(Boolean).join(", "));
    }
    case "int":
    case "number": return escape(f.unit ? amount(f, Number(value)) : where === "aside" ? amount(f, Number(value)) : `${label(f.name)} ${value}`);
    case "enum": {
      const tone = f.colors?.[String(value)];
      return `<span class="pill${tone ? ` ${tone}` : ""}">${escape(value)}</span>`;
    }
    case "url": return `<a href="${escape(value)}" target="_blank" rel="noopener noreferrer">${escape(site(String(value)))}</a>`;
    case "ref": {
      // on a row's page, a link to the named row through its tab's search; in a list, only the row's title is a link
      const titles = Array.isArray(value) ? value : [String(value)];
      return titles.map((t) => (where !== "detail" ? escape(t) : `<a href="/${escape(f.to)}?q=${escape(encodeURIComponent(t))}">${escape(t)}</a>`)).join(", ");
    }
    case "lifts": {
      const lifts = parseLifts(String(value));
      return escape(typeof lifts === "string" ? value : lifts.map((l) => l.exercise).join(", "));
    }
    default: return escape(value);
  }
}

/** Under a row, a past date that an upcoming view watches reads as done ("reviewed 7 weeks ago"), or overdue in red while the row still matches it. */
function lineDate(tab: Tab, row: db.Row, f: Field, today: number): string | null {
  const view = tab.views?.find((v) => v.kind === "upcoming" && v.field === f.name);
  const p = parse(String(row[f.name]));
  if (!view || view.kind !== "upcoming" || !p || !relative(p, today).endsWith(" ago")) return null;
  const name = label(f.name).replace(/ ?date$/, "");
  if (matches(view.where, row)) return `<span class="bad">${escape(`${name} overdue by ${relative(p, today).replace(" ago", "")}`)}</span>`;
  return escape(`${name.endsWith("e") ? `${name}d` : `${name}ed`} ${relative(p, today)}`);
}
// onPage: on the row's own page, where its refs are links (nothing around them is one)
const bits = (tab: Tab, row: db.Row, names: string[], where: "aside" | "line", today: number, onPage = false) =>
  names.filter((n) => present(row[n])).map((n) => {
    const f = field(tab, n);
    return `<span>${(where === "line" && (f.type === "date" || f.type === "datetime") && lineDate(tab, row, f, today)) || show(f, row[n] as Value, onPage && f.type === "ref" ? "detail" : where, today)}</span>`;
  }).join("");
const links = (tab: Tab, row: db.Row, today: number) => {
  const urls = tab.fields.filter((f) => f.type === "url" && present(row[f.name]) && !tab.aside.includes(f.name) && !tab.line.includes(f.name));
  return urls.length ? `<p class="links">${urls.map((f) => show(f, row[f.name] as Value, "detail", today)).join("")}</p>` : "";
};
/** A row's title; a date title reads "sep 17" in lists and the full date on its own page. */
const titleOf = (tab: Tab, row: db.Row, where: "aside" | "detail") => {
  const f = field(tab, tab.title), v = row[tab.title];
  if (!present(v)) return "untitled";
  if (f.type !== "date" && f.type !== "datetime") return escape(v);
  const p = parse(String(v));
  return p ? escape(day(p, where === "detail" ? "long" : "short")) : escape(v);
};

// ---- skills: each coach's procedure and its memory (the hidden notes tab), on their own pages. a coach reads many tabs, so it sits outside them ----
const coachSlug = (coach: string) => coach.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const coachNames = coachSkills.map(name=>name.replaceAll("-", " "));
const coaches = (site: Site) => [...new Set([...coachNames, ...site.writers])].sort();

export function skillsPage(site: Site, procedures: Map<string,string>): string {
  const items = coaches(site).map(c => {
    const purpose = procedures.get(coachSlug(c))?.split(/\n\s*\n/).find(p=>!p.startsWith("#"))?.trim();
    return `        <li><a href="/skills/${coachSlug(c)}">${escape(c)}</a>${purpose ? `<p class="snippet">${escape(purpose)}</p>` : ""}</li>`;
  });
  return page(site, { title: "skills", here: "skills", body: `      <ul class="project-list">\n${items.join("\n")}\n      </ul>` });
}

/** One coach's notes, newest first: when it wrote each, readable and in the time it was written, on the left; the thought on the right. */
export async function coachPage(site: Site, database: D1Database, slug: string): Promise<string | null> {
  const coach = coaches(site).find((c) => coachSlug(c) === slug), notes = site.tabs.find((t) => t.slug === NOTES);
  if (!coach) return null;
  const rows = notes ? (await db.list(database, notes)).filter((r) => r.coach === coach) : [];
  const when = (v: unknown) => { const p = parse(String(v ?? "")); return p ? `${day(p, "short")}${clock(p) ? `, ${clock(p)}` : ""}` : ""; };
  const items = rows.map((r) => `        <li><time>${escape(when(r.at))}</time><p>${escape(String(r.note ?? ""))}</p></li>`);
  // a coach with a skill links to it: the instructions it follows, rendered, so he can read what it was told
  const body = `      <h1>${escape(coach)}</h1>${coachNames.includes(coach) ? `\n      <p class="links"><a href="/skills/${slug}/skill">skill</a></p>` : ""}
${rows.length ? `      <ul class="notes">\n${items.join("\n")}\n      </ul>` : `      <p class="empty">nothing remembered yet.</p>`}`;
  return page(site, { title: coach, here: "skills", back: { href: "/skills", label: "skills" }, body, css: NOTES_CSS });
}

async function rendered(text:string) {
  // Private repository Markdown must not run scripts in a signed-in browser.
  const md = new (await import("marked")).Marked({ renderer: {
    html: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^https:\/\//i.test(href) ? `<a href="${escape(href)}" rel="noreferrer">${label}</a>` : label;
    },
  } });
  return md.parse(text, { async: false });
}

export async function agentsPage(site: Site, instructions: string): Promise<string> {
  const body = `      <article class="skill">\n${await rendered(instructions)}      </article>`;
  return page(site, { title: "what the agents are told", here: "agents", body, css: SKILL_CSS });
}

/** A coach's skill, the markdown file agents read at /api/_skills/<name>, rendered as a page; back goes to the coach. */
export async function skillPage(site: Site, slug: string, procedure: string): Promise<string | null> {
  const coach = coachNames.find((c) => coachSlug(c) === slug);
  if (!coach) return null;
  const body = `      <article class="skill">\n${await rendered(procedure)}      </article>`;
  return page(site, { title: `${coach}'s skill`, here: "skills", back: { href: `/skills/${slug}`, label: coach }, body, css: SKILL_CSS });
}
const SKILL_CSS = `
  .skill { margin-top: 0; overflow-wrap: anywhere; }
  .skill h2 { font-size: var(--fs-heading); font-weight: 500; color: var(--bright); margin-top: var(--graph-row); }
  .skill p, .skill ul, .skill ol { margin-top: 12px; }
  .skill ul, .skill ol { padding-left: 20px; display: grid; gap: 8px; }
  .skill li::marker { color: var(--faint); }
  .skill strong { font-weight: 450; color: var(--bright); }
  .skill hr { border: 0; margin: var(--graph-hit) 0; }
  .skill h1 + * { margin-top: 16px; }
  .skill code { font: var(--fs-small) ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); }
`;
const NOTES_CSS = `
  .notes { list-style: none; margin-top: 32px; display: grid; gap: 18px; }
  /* the time over its note, at every width */
  .notes li { display: grid; row-gap: 4px; }
  .notes time { color: var(--muted); font-size: var(--fs-small); }
  .notes p { white-space: pre-wrap; overflow-wrap: anywhere; }
`;

/** A tab with the horizons view (daily): its day, week or visions page instead of the list. */
export function dailyPage(site: Site, tab: Tab, rows: db.Row[], today: number, route: Route, birthday?: string, meetings: Meeting[] = []): string {
  const day = route.kind === "day" && !route.calendar, search = route.kind === "day" && route.calendar ? undefined : `${isBirthday(birthday) ? timeLeft(birthday, today) : ""}<div id="day-search"></div>`;
  return page(site, { title: tab.label, at: tab.slug, wide: true, search, body: dailyBody(tab, rows, new Date(today).toISOString().slice(0, 10), route, birthday, meetings), css: BROWSER_CSS + (day ? FILLS_CSS : "") + DAILY_CSS });
}

/** Rows a page shows. A tab grouped by a value is one page: its groups are collapsed, and pages would split one. */
const PAGE = 50;

export async function tabPage(site: Site, database: D1Database, tab: Tab, q: string, at: number, birthday?: string): Promise<string> {
  const bet = betsOf(tab);
  if (bet) { // every bet is on its timeline, and the page is that
    const [rows, today] = await Promise.all([db.list(database, tab), todayHere(database)]);
    return page(site, { title: tab.label, at: tab.slug, schema: tab, wide: true, css: BROWSER_CSS + FILLS_CSS + BETS_CSS, body: bets(tab, bet, rows, today), search: '<div id="lead"></div><div id="finder" class="finder"></div>' });
  }
  if (tab.list === false && tab.views?.some((v) => v.page !== false && v.kind === "graph")) { // everyone is on the map, which has its own search
    const [all, today] = await Promise.all([graph(database, tab), todayHere(database)]);
    return page(site, { title: tab.label, at: tab.slug, schema: tab, wide: true, css: BROWSER_CSS + FILLS_CSS + PEOPLE_CSS, search: '<div class="finder" id="people-search"></div>', body: people(tab, all, today) });
  }
  const groupBy = tab.group ? field(tab, tab.group) : undefined;
  const byDay = groupBy && (groupBy.type === "date" || groupBy.type === "datetime") ? groupBy : undefined;
  const drawn = !!tab.views?.some(isTrend) && ((!q && at === 1) || tab.list === false); // graphs, from src/trends
  const whole = tab.list === false && !!tab.views?.some((v) => v.page !== false && v.kind === "cards"); // its views show every row
  const paged = !groupBy || !!byDay, listed = !whole && (tab.list !== false || (!!q && !drawn)); // a tab without a list shows its rows only to a search
  const [rows, views, total, today] = await Promise.all([
    listed ? db.list(database, tab, { q: q || undefined, ...(paged ? { limit: PAGE, offset: (at - 1) * PAGE } : {}) }) : Promise.resolve([]),
    (q || at > 1) && tab.list !== false ? Promise.resolve("") : renderViews(tab, database),
    listed && paged ? db.countMatching(database, tab, q || undefined) : Promise.resolve(0),
    todayHere(database),
  ]);
  const item = (row: db.Row) => {
    // inside a day group the day is the heading, so the row leaves its date (and time) out
    const aside = bits(tab, row, tab.aside.filter((n) => n !== byDay?.name), "aside", today);
    const line = bits(tab, row, tab.line, "line", today);
    const snippet = tab.snippet && present(row[tab.snippet]) ? `\n            <p class="snippet">${escape(row[tab.snippet])}</p>` : "";
    return `          <li>
            <a class="head" href="/${tab.slug}/${row.id}"><span>${titleOf(tab, row, "aside")}</span><small class="aside">${aside}</small></a>${line ? `\n            <p class="line bits">${line}</p>` : ""}${snippet}
            ${links(tab, row, today)}
          </li>`;
  };
  const ul = (r: db.Row[]) => `<ul class="project-list">\n${r.map(item).join("\n")}\n</ul>`;
  let list: string;
  if (byDay) {
    const days = new Map<string, db.Row[]>();
    for (const row of rows) {
      const key = present(row[byDay.name]) ? String(row[byDay.name]).slice(0, 10) : "";
      days.set(key, [...(days.get(key) ?? []), row]);
    }
    list = [...days].map(([key, dayRows]) => {
      const p = parse(key);
      const heading = p ? day(p, "long").replace(`, ${new Date().getUTCFullYear()}`, "") : "no date";
      return `<section class="day"><h2>${heading}</h2>${ul(dayRows)}</section>`;
    }).join("\n");
  } else if (groupBy) {
    // grouped by value, collapsed: enum options in order, free text largest first, then rows without one
    const size = new Map<string, number>();
    for (const r of rows) size.set(String(r[groupBy.name] ?? ""), (size.get(String(r[groupBy.name] ?? "")) ?? 0) + 1);
    const keys = groupBy.type === "enum" ? [...groupBy.options!, ""] : [...size.keys()].filter(Boolean).sort((a, b) => size.get(b)! - size.get(a)! || a.localeCompare(b)).concat("");
    list = keys.filter((key) => size.get(key)).map((key) =>
      `<details class="group"${q ? " open" : ""}><summary>${escape(key || `no ${label(groupBy.name)}`)}</summary>${ul(rows.filter((r) => String(r[groupBy.name] ?? "") === key))}</details>`).join("\n");
  } else list = ul(rows);
  const icon = `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5"/><path d="M11 11l3.5 3.5"/></svg>`;
  const search = `<form class="search" action="/${tab.slug}" role="search"${whole ? " data-whole" : ""}>${icon}<input type="search" name="q" value="${escape(q)}" placeholder="${escape(tab.search ?? "search")}" aria-label="search ${escape(tab.label)}" autocomplete="off" spellcheck="false"><kbd>/</kbd></form>`;
  const empty = `      <p class="empty">${q ? `nothing matches "${escape(q)}"` : at > 1 ? "nothing older" : "nothing yet"}.</p>`;
  const graphs = drawn ? await trends(database, tab, site.tabs, today) : "";
  if (drawn && tab.list === false) { // the graphs list every day, so their own search finds them
    const life = tab.live === "weeks_left" && isBirthday(birthday) ? weeksLived(birthday, today) : null;
    return page(site, { title: tab.label, at: tab.slug, schema: tab, wide: true, css: VIEW_CSS + BROWSER_CSS + TRENDS_CSS, body: `${graphs}\n${views}`,
      search: `${life ? `<p class="life"><b>${grouped(life.lived)}</b> / ${grouped(life.of)} weeks</p>` : ""}<div id="finder" class="finder"></div>` });
  }
  const body = `${graphs}${tab.list === false ? views.replace('class="views"', 'class="views found"') : views}
      <div class="results">
${listed ? (rows.length ? `      <div class="rows">\n${list}\n      </div>` : empty) : whole && !views ? empty : ""}
${pager(tab, q, at, Math.ceil(total / PAGE))}
      </div>
      ${LIVE_SEARCH}`;
  const has = (...kinds: string[]) => tab.views?.some((v) => kinds.includes(v.kind));
  return page(site, { title: tab.label, at: tab.slug, schema: tab, search, wide: has("cards") || drawn, body, css: VIEW_CSS + (drawn ? BROWSER_CSS + TRENDS_CSS : "") });
}

/** The pages under a paged list, newest first: every page when there are few, else 1 2 3, the pages beside the one you're on and
 * the last, with "…" for the rest (1 2 3 … 9 10 11 … 21). The search, if any, comes along. */
function pager(tab: Tab, q: string, at: number, pages: number): string {
  if (pages < 2) return "";
  const href = (p: number) => `/${tab.slug}${p > 1 || q ? `?${new URLSearchParams({ ...(q ? { q } : {}), ...(p > 1 ? { page: String(p) } : {}) })}` : ""}`;
  const shown = [...new Set(pages <= 7 ? Array.from({ length: pages }, (_, i) => i + 1) : [1, 2, 3, at - 1, at, at + 1, pages])]
    .filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const items = shown.flatMap((p, i) => [
    ...(i && p - shown[i - 1] > 1 ? ['<span class="gap">…</span>'] : []),
    p === at ? `<span class="at" aria-current="page">${p}</span>` : `<a href="${escape(href(p))}">${p}</a>`,
  ]);
  return `      <nav class="pager" aria-label="pages">${items.join("")}</nav>`;
}

/** What a timeline measures time in, and how it reads; `flip` puts the smallest value on top (a pace: faster is higher). */
type Scale = { ticks?: number[]; time: (m: number) => string; value: (v: number) => string; gap?: number; flip?: boolean; about: string };
/** One series as a timeline: a whole day on a shared axis when it spans the day, its own span otherwise (overnight hrv, a run).
 * Plain grey, only the highest and lowest labelled, so the stack reads as one picture. What moved the line is shaded behind it. */
function timeline(name: string, s: db.Series[string], scale?: Scale, sessions: db.Row[] = []): string {
  const pts = s.points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return "";
  const W = 360, H = 120, L = scale ? 72 : 52, T = 10, B = 22;
  const ms = pts.map((p) => p[0]), vs = pts.map((p) => p[1]);
  const fullDay = !scale && Math.min(...ms) >= 0 && Math.max(...ms) <= 1440 && Math.max(...ms) - Math.min(...ms) > 720;
  const [m0, m1] = fullDay ? [0, 1440] : [Math.min(...ms), Math.max(...ms)];
  const lo = Math.min(...vs), hi = Math.max(...vs), range = hi - lo || 1;
  const X = (m: number) => L + ((m - m0) / (m1 - m0 || 1)) * (W - L - 4), Y = (v: number) => T + (scale?.flip ? v - lo : hi - v) / range * (H - T - B);
  const value = scale?.value ?? ((v: number) => `${v}${s.unit ? ` ${s.unit}` : ""}`), time = scale?.time ?? hhmm;
  const ticks = scale?.ticks ?? (fullDay ? [0, 360, 720, 1080, 1440] : [m0, m1]);
  // a gap (watch off) breaks the line instead of bridging it: three times the stream's usual spacing, never under 20 minutes
  const steps = pts.slice(1).map((p, i) => p[0] - pts[i][0]).sort((a, b) => a - b);
  const gap = scale?.gap ?? Math.max(20, 3 * (steps[Math.floor(steps.length / 2)] ?? 0));
  const runs: [number, number][][] = [];
  for (const p of pts) { const last = runs.at(-1)?.at(-1); if (!last || p[0] - last[0] > gap) runs.push([p]); else runs.at(-1)!.push(p); }
  const events = (s.events ?? []).map(([at, long, change, what]) => ({ at, from: Math.max(m0, at), to: Math.min(m1, at + long), change: `${change > 0 ? "+" : "−"}${Math.abs(change)}`, what })).filter((e) => e.to > e.from).sort((a, b) => a.at - b.at);
  /** garmin only says "activity"; the training log has what it was, by when it started */
  const named = (e: (typeof events)[number]) => {
    const was = e.what === "activity" && sessions.find((r) => { const m = /T(\d\d):(\d\d)/.exec(String(r.at)); return m && Math.abs(+m[1] * 60 + +m[2] - e.at) <= 5; });
    return was ? `<a href="/${TRAINING}/${was.id}">${escape(was.type ?? "session")}</a>` : escape(e.what);
  };
  return `<section class="timeline"><h2>${escape(name)}</h2><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escape(name)} through the ${scale?.about ?? "day"}">
${events.map((e) => `<rect x="${X(e.from).toFixed(1)}" y="${T}" width="${Math.max(2, X(e.to) - X(e.from)).toFixed(1)}" height="${H - T - B}"><title>${escape(`${e.what} ${e.change}`)}</title></rect>`).join("")}
<text x="${L - 8}" y="${Y(hi) + 4}" text-anchor="end">${escape(value(hi))}</text><text x="${L - 8}" y="${Y(lo) + 4}" text-anchor="end">${escape(value(lo))}</text>
${ticks.map((m, i) => `<text x="${X(m).toFixed(1)}" y="${H - 4}" text-anchor="${i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}">${time(m)}</text>`).join("")}
${runs.filter((r) => r.length > 1).map((r) => `<polyline points="${r.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(" ")}"/>`).join("")}
</svg>${events.length ? `<dl class="pairs">${events.map((e) => `<dt>${hhmm(e.at)} ${named(e)}</dt><dd>${e.change}</dd>`).join("")}</dl>` : ""}</section>`;
}

/** Where a run went, north up: the line itself with no map under it, so no map company learns where he runs. The start is the dot. */
function route(track: Point[]): string {
  const at = track.flatMap(([, , , , lat, lng]) => (lat === null || lng === null ? [] : [[lng, lat]]));
  if (at.length < 2) return "";
  const lats = at.map((p) => p[1]), lngs = at.map((p) => p[0]), top = Math.max(...lats), left = Math.min(...lngs);
  const narrow = Math.cos((((top + Math.min(...lats)) / 2) * Math.PI) / 180); // a degree east is shorter than a degree north, the more so away from the equator
  const w = (Math.max(...lngs) - left) * narrow || 1e-5, h = top - Math.min(...lats) || 1e-5, W = 360, H = 260, P = 8, k = Math.min((W - 2 * P) / w, (H - 2 * P) / h);
  const x = (p: number[]) => ((W - w * k) / 2 + (p[0] - left) * narrow * k).toFixed(1), y = (p: number[]) => (P + (top - p[1]) * k).toFixed(1);
  return `<section class="timeline route"><h2>route</h2><svg viewBox="0 0 ${W} ${(h * k + 2 * P).toFixed(0)}" role="img" aria-label="the way the run went"><polyline points="${at.map((p) => `${x(p)},${y(p)}`).join(" ")}"/><circle cx="${x(at[0])}" cy="${y(at[0])}" r="4"/></svg></section>`;
}

/** A run from its track: pace, heart rate and height through it and the way it went as graphs, and its kilometres. */
function run(track: Point[]): { graphs: string[]; kilometres: string } {
  const end = track.at(-1)![0] / 60, every = [5, 10, 15, 30, 60].find((n) => end / n <= 6) ?? 120, ticks = Array.from({ length: Math.floor(end / every) + 1 }, (_, i) => i * every);
  const clock = (m: number) => (m ? `${m} min` : "0"), pace = (v: number) => amount({ unit: "min/km" }, v);
  const base = { ticks: [...ticks.filter((t) => end - t > every * 0.8), end], time: (m: number) => clock(Math.round(m)), gap: 1, about: "run" };
  const through = (value: (p: Point, i: number) => number | null) => track.flatMap((p, i): [number, number][] => { const v = value(p, i); return v === null ? [] : [[p[0] / 60, v]]; });
  const speeds = paces(track), kms = splits(track);
  return { graphs: [
    timeline("pace", { points: through((_, i) => speeds[i]) }, { ...base, value: pace, flip: true }),
    timeline("heart rate", { points: through((p) => p[1]) }, { ...base, value: (v) => `${v} bpm` }),
    timeline("height", { points: through((p) => p[3]) }, { ...base, value: (v) => `${Math.round(v)} m` }),
    route(track),
  ], kilometres: kms.length ? `<section class="section"><h2><span class="pill">kilometres</span></h2><dl class="pairs">${kms.map((k, i) => `<dt>${k.km === 1 ? i + 1 : `last ${Math.round(k.km * 100) * 10} m`}</dt><dd>${pace(k.seconds / 60 / k.km)}${k.heart === null ? "" : ` <small>${Math.round(k.heart)} bpm</small>`}</dd>`).join("")}</dl></section>` : "" };
}

/** A part (sleep: deep, light, rem, awake) as one bar, each field its share, with the amounts under it. */
function part(tab: Tab, row: db.Row, p: { label: string; fields: string[] }): string {
  const xs = p.fields.map((n) => ({ f: field(tab, n), v: Number(row[n]) })).filter((x) => Number.isFinite(x.v) && x.v > 0);
  const total = xs.reduce((a, x) => a + x.v, 0);
  if (!xs.length || !total) return "";
  const word = (n: string) => metricName(n).replace(new RegExp(`^${p.label} `), "");
  return `<div class="part"><span>${escape(p.label)}</span><div class="bar">${xs.map((x) => `<i style="width:${((x.v / total) * 100).toFixed(1)}%" title="${escape(word(x.f.name))}"></i>`).join("")}</div>
<div class="keys">${xs.map((x) => `<span>${escape(`${word(x.f.name)} ${amount(x.f, x.v)}`)}</span>`).join("")}</div></div>`;
}

/** A value in a row page's list: numbers in their unit ("28:22", "148 bpm"), everything else as on the row's aside. */
const detailValue = (f: Field, v: Value, today: number) => (f.type === "int" || f.type === "number" ? escape(amount(f, Number(v))) : show(f, v, f.type === "ref" ? "detail" : "aside", today));

/** A day of numbers (a tab with parts: health): each section's numbers under its heading, the parts as bars. */
function sectioned(tab: Tab, row: db.Row, today: number): string[] {
  const inParts = new Set((tab.parts ?? []).flatMap((p) => p.fields));
  const order = [...new Set(tab.fields.map((f) => f.section ?? ""))];
  const sections = order.map((name) => {
    const fs = tab.fields.filter((f) => (f.section ?? "") === name && f.name !== tab.title && !f.hidden && present(row[f.name]));
    const parts = (tab.parts ?? []).filter((p) => p.fields.some((n) => fs.some((f) => f.name === n))).map((p) => part(tab, row, p)).join("");
    const dl = fs.filter((f) => !inParts.has(f.name)).map((f) => `<dt>${escape(metricName(f.name))}</dt><dd>${detailValue(f, row[f.name] as Value, today)}</dd>`);
    if (!dl.length && !parts) return "";
    return `<section class="section">${name ? `<h2><span class="pill">${escape(name)}</span></h2>` : ""}${parts}${dl.length ? `<dl class="pairs">${dl.join("")}</dl>` : ""}</section>`;
  });
  return sections.filter(Boolean);
}

/** A page under a tab: the tab lit, and an arrow back to it. */
const below = (tab: Tab) => ({ at: tab.slug, back: { href: `/${tab.slug}`, label: tab.label } });

/** A row's page: its graphs on top, each in its own box, and its numbers under them, a column for each heading; with no graphs, a column to read. */
const detail = (site: Site, tab: Tab, row: db.Row, top: string, said: string[], graphs: string[]): string => {
  const drawn = graphs.filter(Boolean);
  return page(site, { title: String(row[tab.title] ?? "untitled"), ...below(tab), schema: tab, wide: drawn.length > 0,
    body: `      <article class="detail">\n      <h1>${titleOf(tab, row, "detail")}</h1>\n      ${top}\n${drawn.length ? `      <div class="boxes">\n${drawn.join("\n")}\n      </div>\n      <div class="numbers">${said.map((x) => `<div>${x}</div>`).join("\n")}</div>` : said.join("\n")}\n      </article>` });
};

/** A row's own page. `kept`: its streams or its track; `sessions`: what he trained that day, when a stream of it was moved by training. */
export function rowPage(site: Site, tab: Tab, row: db.Row, kept: db.Series | Track | null, sessions: db.Row[], today: number): string {
  const track = kept && Array.isArray(kept.track) ? kept.track : null, series = track ? {} : (kept ?? {}) as db.Series;
  if (tab.parts?.length) return detail(site, tab, row, "", sectioned(tab, row, today), Object.entries(series).map(([name, x]) => timeline(name, x, undefined, sessions)));
  const shown = new Set([tab.title, ...tab.line, ...tab.aside]);
  const long = (f: Field) => f.type === "text" && present(row[f.name]) && (f.name === tab.snippet || /\n| · /.test(String(row[f.name])) || String(row[f.name]).length > 120);
  const sections = tab.fields.filter((f) => present(row[f.name]) && (f.type === "lifts" || (!shown.has(f.name) && long(f)))).map((f) => {
    const value = String(row[f.name]);
    if (f.type === "lifts") {
      const lifts = parseLifts(value);
      if (typeof lifts !== "string") {
        const sets = (l: (typeof lifts)[number]) => l.sets.map((s) => (s.load === null ? `bw × ${s.reps}` : `${s.added ? "+" : ""}${s.load} × ${s.reps}`));
        return `<h2>${label(f.name)} (${escape(f.unit ?? "lb")})</h2><ul class="steps">${lifts.map((l) => `<li><span class="ex">${escape(l.exercise)}</span><span class="sets">${sets(l).map((x) => `<span>${escape(x)}</span>`).join("")}</span></li>`).join("")}</ul>`;
      }
    }
    const content = value.includes(" · ") ? `<ul class="steps">${value.split(" · ").map((s) => `<li>${escape(s)}</li>`).join("")}</ul>` : `<p class="prose">${escape(value)}</p>`;
    return `<h2>${label(f.name)}</h2>${content}`;
  });
  // the remaining fields: those without a section first, then each section under its heading (a run: effort, pace, zones)
  const restFields = tab.fields.filter((f) => !shown.has(f.name) && !f.hidden && f.type !== "url" && f.type !== "lifts" && !long(f) && present(row[f.name]));
  const dlOf = (fs: Field[]) => `<dl class="pairs">${fs.map((f) => `<dt>${escape(metricName(f.name))}</dt><dd>${f.type === "date" || f.type === "datetime" ? show(f, row[f.name] as Value, "detail", today) : detailValue(f, row[f.name] as Value, today)}</dd>`).join("")}</dl>`;
  const ran = track ? run(track) : null;
  const rest = [...new Set(["", ...restFields.map((f) => f.section ?? "")])].map((name) => {
    const fs = restFields.filter((f) => (f.section ?? "") === name);
    return name ? `<section class="section"><h2><span class="pill">${escape(name)}</span></h2>${dlOf(fs)}</section>` : (fs.length ? dlOf(fs) : "") + (ran?.kilometres ?? ""); // a run: how far and how long, then its kilometres
  });
  const meta = [bits(tab, row, tab.line, "line", today, true), bits(tab, row, tab.aside, "aside", today, true)].filter(Boolean).map((m) => `<p class="meta bits">${m}</p>`).join("\n");
  return detail(site, tab, row, `${meta}\n${links(tab, row, today)}`, [...sections, ...rest].filter(Boolean), ran?.graphs ?? []);
}

export function libraryPage(site: Site) {
  return page(site, { title: "library", at: "recommendations", wide: true, css: libraryCss,
    body: `<div id="library" data-connected></div><script defer src="${libraryPath}"></script>` });
}

export function brainPage(site: Site, id?: string) {
  return page(site, { title: "brain", here: "brain", wide: true, css: VIEW_CSS + brainCss + controlsCss,
    back: id ? { href: "/brain", label: "brain" } : undefined,
    body: `<div id="brain"></div><script src="${brainPath}"></script>` });
}
