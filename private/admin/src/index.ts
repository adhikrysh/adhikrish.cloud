// uptime.adhikrish.cloud
//   scheduled (every 5 minutes): probe the public site and the cloudflare workers right here, and hand the self-hosted
//     apps to this worker's own fetch handler through SELF. Placement pins that handler near singapore, next to the
//     thinkpad, but never moves the timer. Drop rows older than 30 days once a day.
//     A `heartbeat` service isn't probed: its row is up while its last report is recent.
//     Once every row is stored, email the owner what went down or came back (src/alerts.ts).
//   fetch /_probe (only with the timer's key): probe the self-hosted apps from singapore and store the results.
//   fetch POST /_heartbeat/<name> (only with HEARTBEAT_KEY): a job on the thinkpad says it finished.
//   fetch: read only what the timer stored. A visit never probes, so reloading the page can't push traffic
//   through the tunnel to the thinkpad, and the page is at most 5 minutes old.
import { alert } from "./alerts.ts";
import { privateSites, probe, publicSites, type ProbeResult, type Service } from "./probe.ts";
import { render, type Uptime } from "./page.ts";

type Env = { DB: D1Database; SELF: Fetcher; EMAIL: SendEmail; ACCESS_CLIENT_ID: string; ACCESS_CLIENT_SECRET: string; HEARTBEAT_KEY: string };

const HOUR = 3_600_000;
const KEEP = 30 * 24 * HOUR;
// Where each probe starts. Self-hosted apps sit behind the tunnel in singapore, so they're probed from there. The public
// site is answered at the nearest edge and a cloudflare worker runs where its own placement says, so both are probed
// straight from the timer.
const heartbeats = privateSites.filter((s) => s.heartbeat);
const probed = privateSites.filter((s) => !s.heartbeat);
const selfHosted = probed.filter((s) => !s.cloudflare);
const direct = [...publicSites, ...probed.filter((s) => s.cloudflare)];
const token = (env: Env) => ({ id: env.ACCESS_CLIENT_ID, secret: env.ACCESS_CLIENT_SECRET });
// Everything private sits behind access; the public site doesn't.
const needsToken = (s: Service) => !publicSites.includes(s);

/** Per service: the last 24 hours as hourly ticks (true = every probe up, false = any down, null = no data) and 30-day uptime. */
async function uptime(db: D1Database, now: number): Promise<Map<string, Uptime>> {
  const start = Math.floor(now / HOUR) * HOUR - 23 * HOUR;
  const [hours, month] = await Promise.all([
    db.prepare("SELECT service, (at / 3600000) * 3600000 AS hour, MIN(up) AS up FROM probes WHERE at >= ? GROUP BY service, hour").bind(start).all<{ service: string; hour: number; up: number }>(),
    db.prepare("SELECT service, AVG(up) AS ratio FROM probes WHERE at >= ? GROUP BY service").bind(now - KEEP).all<{ service: string; ratio: number }>(),
  ]);
  const out = new Map<string, Uptime>();
  for (const s of [...publicSites, ...privateSites]) out.set(s.name, { ticks: Array.from({ length: 24 }, () => null), ratio: null });
  for (const h of hours.results) {
    const i = Math.round((h.hour - start) / HOUR);
    const u = out.get(h.service);
    if (u && i >= 0 && i < 24) u.ticks[i] = h.up === 1;
  }
  for (const m of month.results) { const u = out.get(m.service); if (u) u.ratio = m.ratio; }
  return out;
}

/** The newest stored probe of each service, or a placeholder until the first timer run. One index seek per service, all in
 * one batch: the old single query ran a max() per row and read about twice the table (44,000 rows) on every visit. */
async function latest(db: D1Database): Promise<Map<string, ProbeResult>> {
  const newest = db.prepare("SELECT service, at, up, status, ms, error FROM probes WHERE service = ? ORDER BY at DESC LIMIT 1");
  const found = await db.batch<{ service: string; at: number; up: number; status: number | null; ms: number | null; error: string | null }>(
    [...publicSites, ...privateSites].map((s) => newest.bind(s.name)));
  const out = new Map<string, ProbeResult>();
  for (const r of found.flatMap((f) => f.results)) out.set(r.service, { ...r, up: r.up === 1 });
  return out;
}
const waiting = (service: string): ProbeResult => ({ service, at: 0, up: false, status: null, ms: null, error: "no probe yet" });

/** Probe the given services in parallel and store one row each. */
async function probeAndStore(env: Env, services: Service[], at: number): Promise<void> {
  const results = await Promise.all(services.map((s) => probe(s, needsToken(s) ? token(env) : null)));
  const insert = env.DB.prepare("INSERT INTO probes (service, at, up, status, ms, error) VALUES (?, ?, ?, ?, ?, ?)");
  await env.DB.batch(results.map((r) => insert.bind(r.service, at, r.up ? 1 : 0, r.status, r.ms, r.error)));
}

/** Each heartbeat service as a probe row: up while its last report is younger than its `heartbeat` hours. */
async function checkHeartbeats(env: Env, at: number): Promise<void> {
  if (!heartbeats.length) return;
  const { results } = await env.DB.prepare("SELECT service, at FROM heartbeats").all<{ service: string; at: number }>();
  const last = new Map(results.map((r) => [r.service, r.at]));
  const insert = env.DB.prepare("INSERT INTO probes (service, at, up, status, ms, error) VALUES (?, ?, ?, ?, ?, ?)");
  await env.DB.batch(heartbeats.map((s) => {
    const seen = last.get(s.name);
    const up = seen !== undefined && at - seen < s.heartbeat! * HOUR;
    const error = up ? null : seen === undefined ? "never reported" : `no report in ${Math.floor((at - seen) / HOUR)}h`;
    return insert.bind(s.name, at, up ? 1 : 0, null, null, error);
  }));
}

/** Constant time, so the key can't be guessed a character at a time from how fast a wrong one is refused. */
async function sameKey(given: string, key: string): Promise<boolean> {
  if (!key) return false;
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return crypto.subtle.timingSafeEqual(await digest(given), await digest(key));
}

export default {
  async scheduled(controller, env) {
    const at = controller.scheduledTime;
    const [, , singapore] = await Promise.all([
      probeAndStore(env, direct, at),
      checkHeartbeats(env, at),
      // The prober's secret proves the call came from inside this worker: it never leaves cloudflare's secret storage.
      env.SELF.fetch(`https://self/_probe?at=${at}`, { headers: { "x-probe-key": env.ACCESS_CLIENT_SECRET } }),
    ]);
    if (!singapore.ok) console.log(`self-hosted probe run failed: ${singapore.status}`);
    const t = new Date(at);
    if (t.getUTCHours() === 0 && t.getUTCMinutes() < 5) await env.DB.prepare("DELETE FROM probes WHERE at < ?").bind(at - KEEP).run();
    // Last, so an email that won't send can't hold up anything else. It throws, and the next run tries again.
    await alert(env, [...publicSites, ...privateSites], at);
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/_probe") {
      // Only the timer knows the key. Props would be cleaner, but cloudflare delivers them only to named entrypoints,
      // and placement doesn't move named entrypoints, so the run has to land on this default fetch handler.
      if (request.headers.get("x-probe-key") !== env.ACCESS_CLIENT_SECRET) return new Response("not found", { status: 404 });
      await probeAndStore(env, selfHosted, Number(url.searchParams.get("at")) || Date.now());
      return new Response("ok");
    }
    if (url.pathname.startsWith("/_heartbeat/") && request.method === "POST") {
      const service = heartbeats.find((s) => s.name === decodeURIComponent(url.pathname.slice("/_heartbeat/".length)));
      const given = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      if (!service || !(await sameKey(given, env.HEARTBEAT_KEY))) return new Response("not found", { status: 404 });
      await env.DB.prepare("INSERT INTO heartbeats (service, at) VALUES (?, ?) ON CONFLICT (service) DO UPDATE SET at = excluded.at")
        .bind(service.name, Date.now()).run();
      return new Response("ok");
    }
    if (url.pathname !== "/") return new Response("not found", { status: 404 });
    const [now, history] = await Promise.all([latest(env.DB), uptime(env.DB, Date.now())]);
    const results = (services: Service[]) => services.map((s) => now.get(s.name) ?? waiting(s.name));
    const [pub, priv] = [results(publicSites), results(privateSites)];
    return new Response(render([["public", publicSites, pub], ["private/self-hosted", privateSites, priv]], history), {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  },
} satisfies ExportedHandler<Env>;
