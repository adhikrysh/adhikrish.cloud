// seniorintern.adhikrish.cloud
//   /_health         readiness for the uptime page (underscored like every system path, so no tab slug can shadow it)
//   /api/...         json api (src/api.ts): dots and scripts
//   /                the first tab (daily)
//   /<tab>, /<tab>/<id>, /skills (every coach), /skills/<coach>, /skills/<coach>/skill, /agents (what the agents are told)  read-only pages (src/page.ts). all writes go through the api,
//   except the hourly garmin sync (src/garmin.ts), which writes the health, training and body tabs directly.
//   /_map-*.js, /_day-*.js, /_trends-*.js   browser code: files cloudflare serves without running this (vite.config.ts)
// Every request that gets here, except /_health, must carry the jwt cloudflare access signs for requests it let in.
import base from "../../../design/base.css?raw";
import local from "./base.css?raw";
import list from "../../../design/list.css?raw";
import { TRAINING } from "./activities.ts";
import { handleApi, instructions } from "./api.ts";
import type { LibraryPdfEnv } from "./library-pdf.ts";
import { coaches, mainRevision, readSkill, skillDirectory, type AgentConfig } from "./skills.ts";
import { dayAt, offsetOf, offsetStatement, todayHere } from "./here.ts";
import { verifier } from "./auth.ts";
import * as db from "./db.ts";
import { backup } from "./wispr.ts";
import { sync, syncTrack } from "./garmin.ts";
import { dailyRoute, drawnDays } from "./daily.ts";
import { meetingsStatement, written } from "./meetings.ts";
import type { Meeting } from "./day/model.ts";
import { libraryPage, brainPage, agentsPage, coachPage, dailyPage, rowPage, skillPage, skillsPage, tabPage, type Site } from "./page.ts";

type Env = AgentConfig & LibraryPdfEnv & Parameters<typeof backup>[0] & { ACCESS_TEAM: string; ACCESS_AUD: string; AGENT_CLIENT_IDS: string; ACCESS_CERTS_URL?: string; GARMIN_API_KEY?: string; GARMIN_URL?: string; BIRTHDAY?: string; CALENDARS?: string };

const design = { base: base + local, list };
const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
const RESERVED = new Set(["library", "brain", "api", "agents", "skills"]); // paths that are never a tab
let caller: ReturnType<typeof verifier> | undefined; // one key cache per isolate

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Readiness for the uptime worker, which calls it over a service binding: a trivial query, so uptime turns red when
    // the database is unreachable, not only when the worker is. No jwt needed: from the internet, access still stands in
    // front of it (only you and the agent get through), and all it can do is answer "1".
    // It reports how long its own query took, so uptime shows the database's speed for senior intern.
    if (url.pathname === "/_health") {
      const start = Date.now();
      try {
        await env.DB.prepare("SELECT 1").first();
        return Response.json({ ok: true, ms: Date.now() - start });
      } catch {
        return Response.json({ ok: false, ms: Date.now() - start }, { status: 503 });
      }
    }

    caller ??= verifier({ team: env.ACCESS_TEAM, aud: env.ACCESS_AUD, certsUrl: env.ACCESS_CERTS_URL });
    // Each trip to the database is about 20 ms, most of it getting there. A page reads its frame, and a daily page its rows, in one,
    // while the signature is being checked; nothing is answered from it until the check has passed.
    const [, slug, id, name] = url.pathname.split("/"), route = RESERVED.has(slug) ? null : dailyRoute(id, name, url.searchParams);
    const reading = request.method === "GET" && slug !== "api" && request.headers.has("cf-access-jwt-assertion") ? db.frame<[{ at: string }[], Required<Meeting>[]]>(env.DB, route ? slug : null, [offsetStatement(env.DB), ...(route?.kind === "day" ? [meetingsStatement(env.DB, ...drawnDays(route))] : [])]) : null;
    reading?.catch(() => {}); // awaited below, if it's still wanted
    const who = await caller(request, ctx);
    if (!who) return Response.json({ error: "not signed by cloudflare access" }, { status: 401 });
    // People (an email) get everything. A service token gets in only if it is a listed agent.
    if (who.who.startsWith("service:") && !env.AGENT_CLIENT_IDS.split(",").includes(who.who.slice("service:".length))) {
      return Response.json({ error: "this service token may only call /_health" }, { status: 403 });
    }

    // You are signed in by cookie, and the daily page writes. A browser names the site a write came from; refuse any but this
    // one, or a page elsewhere could write as you. Agents and scripts aren't browsers and send no origin.
    const origin = request.headers.get("origin");
    if (request.method !== "GET" && origin !== null && origin !== url.origin) return Response.json({ error: "writes from another site are refused" }, { status: 403 });

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const answer = await handleApi(request, who.who, env, ctx);
      if (request.method === "GET" || origin === null) return answer;
      const headers = new Headers(answer.headers); // a page the browser fetched ahead (src/page.ts) may show what this write changed
      headers.set("clear-site-data", '"prefetchCache"');
      return new Response(answer.body, { status: answer.status, headers });
    }
    if (request.method !== "GET") return new Response("method not allowed", { status: 405 });

    const read = await reading;
    if (!read) return html("not found", 404);
    const site: Site = { design, tabs: read.tabs, writers: read.writers };
    if (slug === "library" || (!slug && read.tabs.find(t => !t.hidden)?.slug === "recommendations")) return id || name ? html("not found", 404) : html(libraryPage(site));
    if (slug === "brain") return name || (id && !/^(?:graph|[1-9]\d*)$/.test(id)) ? html("not found", 404) : html(brainPage(site, id || url.searchParams.get("topic") || undefined));
    if (slug === "agents") {
      if (id) return html("not found", 404);
      const rules = await instructions(env);
      if (!rules.ok) return html("GitHub instructions unavailable", 503);
      const page = html(await agentsPage(site, await rules.text()));
      page.headers.set("cache-control", "private, no-store");
      return page;
    }
    if (slug === "skills") {
      if (id && !name) {
        const notes = await coachPage(site, env.DB, id);
        return notes ? html(notes) : html("not found", 404);
      }
      if (id && (name !== "skill" || !coaches.includes(id))) return html("not found", 404);
      try {
        const revision = await mainRevision(env);
        const directory = await skillDirectory(env, revision);
        const found = id
          ? await skillPage(site, id, await readSkill(env, id, revision, directory))
          : skillsPage(site, new Map(await Promise.all(coaches.map(async coach =>
              [coach, await readSkill(env, coach, revision, directory)] as const))));
        if (!found) return html("not found", 404);
        const response = html(found);
        response.headers.set("cache-control", "private, no-store");
        return response;
      } catch {
        return html("GitHub skills unavailable", 503);
      }
    }
    const tab = read.tabs.find((t) => (slug ? t.slug === slug : !t.hidden));
    if (!tab) return html("not found", 404);
    // day, week and visions pages; a number is still a row's own page
    if (route && tab.views?.some((v) => v.kind === "horizons")) {
      const offset = offsetOf(read.also[0][0]);
      return html(dailyPage(site, tab, read.rows, dayAt(offset), route, env.BIRTHDAY, written(read.also[1] ?? [], offset)));
    }
    if (!id) return html(await tabPage(site, env.DB, tab, url.searchParams.get("q") ?? "", Math.max(1, Math.floor(Number(url.searchParams.get("page"))) || 1), env.BIRTHDAY));
    const row = await db.get(env.DB, tab.slug, Number(id));
    if (!row) return html("not found", 404);
    const [series, today] = await Promise.all([db.getSeries(env.DB, row.id), todayHere(env.DB)]);
    const trained = Object.values(series ?? {}).some((s) => "events" in s && s.events?.some((e: unknown[]) => e[3] === "activity"));
    return html(rowPage(site, tab, row, series, trained ? await db.sameDay(env.DB, TRAINING, "at", String(row.date)) : [], today));
  },

  // hourly: garmin's recent days, one month further back, and owed intraday detail (src/garmin.ts)
  // three times an hour after it: one run's track from the watch's file
  async scheduled(controller, env) {
    if (controller.cron === "*/5 * * * *") return backup(env);
    if (controller.cron === "24,39,54 * * * *") await syncTrack(env);
    else await sync(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
