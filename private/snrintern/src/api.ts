import { brain } from "./brain.ts";
import { acquirePdf, libraryPdf, type LibraryPdfEnv } from "./library-pdf.ts";
import { librarySync } from "./library-sync.ts";
// The json api. dots and scripts go through these handlers; the pages (src/page.ts) read the same db.
//
//   data                                   schema (tabs and their fields; every change is logged)
//   GET    /api                            GET    /api/_tabs/<slug>
//   GET    /api/<tab>?q=&limit=&offset=    PUT    /api/_tabs/<slug>      create or replace a tab definition
//   GET    /api/<tab>/<id>                 DELETE /api/_tabs/<slug>      only when the tab has no rows
//   POST   /api/<tab>                      GET    /api/_log?limit=       recent schema changes
//   PATCH  /api/<tab>/<id>                 GET    /api/_docs             the core contract (docs/core.md), as markdown
//                                          GET    /api/_docs/<name>      a tab's rules (docs/<tab>.md), or the schema's
//                                          GET    /api/_skills           skill names and paths at a single commit
//                                          GET    /api/_skills/<name>    one approved GitHub file as markdown
//   DELETE /api/<tab>/<id>
//   GET    /api/<tab>/<id>/series          a row's detail through time (a health day's heart rate, a run's track)
//   GET    /api/<tab>/_views               what the tab's page opens on, as numbers (verdicts, load, limits, records)
//   GET    /api/_agents                    read AGENTS.md on main and its ETag
//   PUT    /api/_agents                    commit Markdown to main with If-Match
//   GET    /api/_meetings?from=&to=        his meetings, read from his own calendars when asked (src/meetings.ts)
// the contract, bundled at deploy so it always matches the running code: core.md, then a page per tab and schema.md
const DOCS = Object.fromEntries(Object.entries(import.meta.glob<string>("../docs/*.md", { query: "?raw", import: "default", eager: true }))
  .map(([path, text]) => [path.slice("../docs/".length, -".md".length), text]));
const markdown = (text: string) => new Response(text, { headers: { "content-type": "text/markdown; charset=utf-8" } });
import { claim, TRAINING } from "./activities.ts";
import { renamedGoal } from "./daily.ts";
import { github, mainRevision, skillDirectory, readFileAt, readSkill, validSha, type AgentConfig } from "./skills.ts";
import * as db from "./db.ts";
import { todayHere } from "./here.ts";
import { described } from "./live.ts";
import { linksTo, renamed, resolve } from "./refs.ts";
import { meetings } from "./meetings.ts";
import { NOTES, overCap, report, usage } from "./memory.ts";
import { checkDefinition, checkRow, SLUG } from "./schema.ts";
import { computeViews } from "./views.ts";

// The session uses a commit SHA. Only the file SHA goes in If-Match for edits.
export async function instructions(config: AgentConfig, update?: Request): Promise<Response> {
  const unavailable = () => fail(503, "GitHub instructions unavailable. Read again before editing.");
  if (!config.AI_CONFIGS_TOKEN) return unavailable();
  let body: string | undefined;
  if (update) {
    const match = update.headers.get("if-match");
    if (!match) return fail(428, "send the ETag from GET /api/_agents in If-Match");
    const sha = /^"([a-f0-9]{40})"$/.exec(match)?.[1];
    if (!sha) return fail(400, "expected a quoted GitHub file SHA");
    const text = await update.text();
    if (!text.trim()) return fail(400, "send the complete instructions as Markdown");
    if (text.length > 100_000) return fail(413, "instructions too long");
    let binary = "";
    for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
    body = JSON.stringify({ branch: "main", message: "Update AGENTS.md through Senior Intern", content: btoa(binary), sha });
  }
  try {
    let answer: Response, sha: string;
    if (body !== undefined) {
      const result = await github(config, "/contents/AGENTS.md", body);
      if (result.status === 409) return fail(409, "AGENTS.md changed. Read it again and reconcile your edits.");
      if (result.status !== 200) return unavailable();
      const saved = await result.json<{content: {sha: string}; commit: {sha: string}}>();
      sha = saved.content.sha;
      answer = json({ sha, commit: saved.commit.sha });
    } else {
      const revision = await mainRevision(config);
      const file = await readFileAt(config, "AGENTS.md", revision);
      sha = file.sha;
      answer = markdown(file.text);
      answer.headers.set("X-AI-Configs-Revision", revision);
    }
    if (!validSha(sha)) return unavailable();
    answer.headers.set("ETag", `"${sha}"`);
    answer.headers.set("Cache-Control", "private, no-store, no-transform");
    return answer;
  } catch {
    // Never expose the private GitHub response, request or token.
    return unavailable();
  }
}
const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error }, status);
const API = {
  brain: "GET /api/_brain/topics, /api/_brain?q=words&topic=label, /api/_brain/<id>, /api/_brain/graph?local=<id>&depth=1. See /api/_docs/brain.",
  agents: "GET /api/_agents for AGENTS.md, then GET /api/_docs. PUT /api/_agents with Markdown and If-Match from GET only when authorized.",
  skills: "GET /api/_skills?ref=<commit> lists skills and their read URLs",
  docs: "GET /api/_docs/<tab> (that tab's rules: read before your first write to it); GET /api/_docs/schema (changing tabs)",
  data: ["GET /api", "GET /api/<tab>?q=&limit=&offset= (pages: next_offset is null on the last)", "GET /api/<tab>/_views (the page's views as numbers: start here)", "GET /api/<tab>/<id>", "POST /api/<tab>", "PATCH /api/<tab>/<id>", "DELETE /api/<tab>/<id>"],
  meetings: "GET /api/_meetings?from=&to= (his own calendars' meetings, read now; dates, today and a week on without them)",
  schema: ["GET /api/_tabs/<slug>", "PUT /api/_tabs/<slug>", "DELETE /api/_tabs/<slug>", "PUT /api/_order ({ tabs: [slug, ...] }: the bar's order)", "GET /api/_log"],
  field_types: ["text", "int (min, max, unit)", "number (decimals; min, max, unit)", "date (2026-11-18)", "datetime (2026-11-18 or 2026-11-18T09:30-08:00; time: true requires the time and offset)",
    "url", "enum (options: [...])", "lifts ('flat db press: 45x10, 50x8; pull up: bwx10, +25x6'; 50x8x3 = three sets; unit lb by default)",
    "ref (to: <tab>; the title of a row there, like \"Acme\"; many: true for a list; a name with no row creates it)"],
  views: ["year (field: a date, by, amount, also)", "sports (by, time, lifts, numbers: [{ field, over, label, better, only }])", "overall: health as one score out of 100, from garmin's numbers over 90 days", "line (field, tab)", "upcoming (date field, where, limit)", "bets (due, made, sure, must, why, outcome, verdict, right, over)", "calibration (confidence, verdict, right, min)", "list (label, where, sort, aside)", "metrics (label, metrics: [{ field, better, finished, change, yours, stream, limit, per, goal, label, scale, log }], or tab: that tab's metrics)",
    "load (field)", "limit (field, where, days, over)", "weeks (by, fields, zones, weeks)", "records (records: [{ label, field, best: max|min, where }], days)", "graph (label): rows as nodes, refs as edges"],
};

export async function handleApi(request: Request, who: string, config: AgentConfig & LibraryPdfEnv & { BIRTHDAY?: string; CALENDARS?: string }, ctx: ExecutionContext): Promise<Response> {
  const { DB: database, BIRTHDAY: birthday, CALENDARS } = config;
  const url = new URL(request.url);
  const [, , first, second, extra] = url.pathname.split("/"); // "", "api", first, second
  const body = () => request.json().catch(() => undefined);
  const limit = (fallback: number) => Math.min(Math.max(Number(url.searchParams.get("limit") ?? fallback) || fallback, 1), 1000);

  if (!first) {
    if (request.method !== "GET") return fail(405, "use GET");
    const [tabs, counts, today] = await Promise.all([db.tabs(database), db.counts(database), todayHere(database)]);
    // Records remain available even when GitHub is down. A null directory means discovery failed.
    const names = await mainRevision(config).then(ref => skillDirectory(config, ref))
      .then(directory => [...directory.keys()].sort()).catch(() => null);
    // each tab with its description as it reads today (a live one is worked out now); GET /api/_tabs/<slug> keeps the definition as written
    return json({ tabs: tabs.map((t) => ({ ...described(t, birthday, today), rows: counts.get(t.slug) ?? 0 })), skills: names, api: API });
  }

  if (first === "_docs") {
    if (request.method !== "GET") return fail(405, "use GET");
    const name = second ?? "core";
    if (extra !== undefined || !Object.hasOwn(DOCS, name)) return fail(404, `no such page; there are: ${Object.keys(DOCS).filter((n) => n !== "core").sort().join(", ")}`);
    return markdown(DOCS[name]);
  }

  if (first === "_library") {
    // Only the signed-in owner syncs raw marks and originals. Agents add catalog entries.
    if (who.startsWith("service:")) return fail(403, "library sync requires a signed-in owner");
    if (extra === undefined && second === "pdfs") return libraryPdf(request, config);
    if (extra === "pdf" && url.pathname === `/api/_library/${second}/pdf`) return libraryPdf(request, config);
    if (extra !== undefined) return fail(404, "unknown library path");
    return librarySync(request, database, second);
  }

  if (first === "_brain") return extra === undefined ? brain(request, database, second) : fail(404, "unknown brain path");
  if (first === "_skills") {
    if (request.method !== "GET") return fail(405, "use GET");
    if (extra !== undefined) return fail(404, "no such skill");
    const ref = url.searchParams.get("ref");
    if (ref !== null && !validSha(ref)) return fail(400, "use a full commit SHA");
    try {
      const revision = ref ?? await mainRevision(config);
      const directory = await skillDirectory(config, revision);
      if (second !== undefined && !directory.has(second)) return fail(404, "no such skill");
      const response = second === undefined
        ? json({revision, skills: [...directory.keys()].sort().map(name=>({name, path: directory.get(name), read: `GET /api/_skills/${name}?ref=${revision}`}))})
        : markdown(await readSkill(config, second, revision, directory));
      response.headers.set("X-AI-Configs-Revision", revision);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    } catch {
      return fail(503, "GitHub skills unavailable. Check access and the requested revision.");
    }
  }

  if (first === "_agents") {
    if (second !== undefined) return fail(404, "use /api/_agents");
    if (request.method === "GET") return instructions(config);
    if (request.method === "PUT") return instructions(config, request);
    return fail(405, "use GET or PUT");
  }

  if (first === "_meetings") {
    if (second !== undefined) return fail(404, "use /api/_meetings?from=&to=");
    if (request.method !== "GET") return fail(405, "use GET: his meetings are changed in his own calendars");
    const answer = await meetings(database, CALENDARS, url.searchParams);
    return typeof answer === "string" ? fail(400, answer) : json(answer);
  }

  if (first === "_log") {
    if (request.method !== "GET") return fail(405, "use GET");
    return json({ changes: await db.schemaLog(database, limit(50)) });
  }

  if (first === "_order") {
    // the bar's order, as adhi drags it (src/page.ts): every tab named once, first to last; hidden tabs keep their place after them
    if (second !== undefined) return fail(404, "use /api/_order");
    if (request.method !== "PUT") return fail(405, "use PUT");
    const raw = await body(), slugs = raw && typeof raw === "object" ? (raw as Record<string, unknown>).tabs : undefined;
    const known = new Set((await db.tabs(database)).map((t) => t.slug));
    if (!Array.isArray(slugs) || !slugs.length || slugs.some((s) => typeof s !== "string" || !known.has(s)) || new Set(slugs).size !== slugs.length) return fail(400, '"tabs" must list tab slugs, each once');
    await db.setOrder(database, slugs as string[]);
    return json({ tabs: (await db.tabs(database)).map((t) => t.slug) });
  }

  if (first === "_tabs") {
    if (!second || extra !== undefined) return fail(404, "use /api/_tabs/<slug>");
    if (second === "brain" || second === "library") return fail(400, second + " is reserved");
    if (!SLUG.test(second)) return fail(400, "tab slug must be lowercase letters, digits and hyphens, starting with a letter");
    const current = await db.tab(database, second);
    if (request.method === "GET") return current ? json({ tab: current }) : fail(404, "no such tab");
    if (request.method === "PUT") {
      // "after": a tab slug to sit right after in the bar's order; it isn't part of the definition
      const raw = await body(), after = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).after : undefined;
      if (after !== undefined && (typeof after !== "string" || after === second || !(await db.tab(database, after)))) return fail(400, '"after" must be the slug of another tab');
      const { after: _a, ...rest } = (raw ?? {}) as Record<string, unknown>;
      const definition = checkDefinition(after === undefined ? raw : rest);
      if (typeof definition === "string") return fail(400, definition);
      for (const f of definition.fields) if (f.type === "ref" && f.to !== second && !(await db.tab(database, f.to!))) return fail(400, `field "${f.name}": no tab "${f.to}" to link to; define it first`);
      const { created } = await db.putTab(database, second, definition, who);
      if (after !== undefined) await db.placeAfter(database, second, after as string);
      return json({ tab: await db.tab(database, second) }, created ? 201 : 200);
    }
    if (request.method === "DELETE") {
      if (!current) return fail(404, "no such tab");
      return (await db.deleteTab(database, current, who)) ? json({ deleted: second }) : fail(409, "tab still has rows; delete them first");
    }
    return fail(405, "use GET, PUT or DELETE");
  }

  const tab = await db.tab(database, first);
  if (tab && second === "_views" && extra === undefined) {
    // what the tab's page opens on, as numbers: the same computation as the page, so an agent reads exactly what it shows
    if (request.method !== "GET") return fail(405, "use GET");
    return json({ views: (await computeViews(tab, database)).map(({ kind, label, data, page }) => ({ kind, label, on_page: page, ...data })) });
  }
  if (tab && extra === "series" && Number.isInteger(Number(second))) {
    if (request.method !== "GET") return fail(405, "use GET; the garmin sync writes series");
    const row = await db.get(database, tab.slug, Number(second));
    if (!row) return fail(404, "no such row");
    return json({ series: (await db.getSeries(database, row.id)) ?? {} });
  }
  if (!tab || extra !== undefined) {
    const known = (await db.tabs(database)).map((t) => t.slug).join(", ");
    return fail(404, `no such tab. tabs: ${known}`);
  }

  if (second === undefined || second === "") {
    if (request.method === "GET") {
      // pages: ask for one more than the limit to know whether there is a next page
      const n = limit(100), offset = Math.max(0, Math.floor(Number(url.searchParams.get("offset") ?? 0)) || 0);
      const rows = await db.list(database, tab, { q: url.searchParams.get("q") ?? undefined, limit: n + 1, offset });
      return json({ rows: rows.slice(0, n), next_offset: rows.length > n ? offset + n : null, ...(tab.slug === NOTES ? { memory: report(await usage(database, tab)) } : {}) });
    }
    if (request.method === "POST") {
      const change = checkRow(tab, await body(), { partial: false });
      if (typeof change === "string") return fail(400, change);
      const refused = await resolve(database, tab, change.set, who, {});
      if (refused) return fail(409, refused);
      // a session garmin already stored (the watch synced first) becomes one row with it, not two
      const merged = tab.slug === TRAINING ? await claim(database, tab, change.set, who) : null;
      if (merged) return json({ row: merged, merged: "garmin" }, 200);
      if (tab.slug === NOTES) { // a coach's memory: refused past its cap (src/memory.ts), and every write says how full it is
        const used = await usage(database, tab, { coach: String(change.set.coach), note: String(change.set.note) });
        const full = overCap(used, String(change.set.coach));
        if (full) return fail(400, full);
        return json({ row: await db.insert(database, tab.slug, change.set, who), memory: report(used) }, 201);
      }
      const row = await db.insert(database, tab.slug, change.set, who);
      if (tab.slug === "recommendations" && who.startsWith("service:")) acquirePdf(config, ctx, row);
      return json({ row }, 201);
    }
    return fail(405, "use GET or POST");
  }

  const id = Number(second);
  if (!Number.isInteger(id)) return fail(404, "id must be a number");
  if (request.method === "GET") {
    const row = await db.get(database, tab.slug, id);
    return row ? json({ row }) : fail(404, "no such row");
  }
  if (request.method === "PATCH") {
    const change = checkRow(tab, await body(), { partial: true });
    if (typeof change === "string") return fail(400, change);
    const before = await db.get(database, tab.slug, id);
    if (!before) return fail(404, "no such row");
    const refused = await resolve(database, tab, change.set, who, { id, title: before[tab.title] as string | undefined });
    if (refused) return fail(409, refused);
    let used: Map<string, number> | undefined;
    if (tab.slug === NOTES) {
      const coach = String(change.set.coach ?? before.coach), note = String(change.set.note ?? before.note);
      used = await usage(database, tab, { id, coach, note });
      const full = overCap(used, coach);
      if (full) return fail(400, full);
    }
    const row = await db.update(database, tab.slug, id, change, who);
    if (!row) return fail(404, "no such row"); // deleted since it was read
    if (before[tab.title] !== undefined && row[tab.title] !== undefined) await renamed(database, tab, String(before[tab.title]), String(row[tab.title]), who);
    await renamedGoal(database, tab, before, row, who);
    if (tab.slug === "recommendations" && who.startsWith("service:") && ("link" in change.set || "kind" in change.set))
      acquirePdf(config, ctx, row);
    return json({ row, ...(used ? { memory: report(used) } : {}) });
  }
  if (request.method === "DELETE") {
    const row = await db.get(database, tab.slug, id);
    if (!row) return fail(404, "no such row");
    const linked = row[tab.title] === undefined ? [] : await linksTo(database, tab, String(row[tab.title]));
    if (linked.length) return fail(409, `still linked from ${linked.join(", ")}: unlink them first`);
    await db.remove(database, tab.slug, id);
    return json({ deleted: id, ...(tab.slug === NOTES ? { memory: report(await usage(database, tab)) } : {}) });
  }
  return fail(405, "use GET, PATCH or DELETE");
}
