// End to end: d1 migrations applied by cf, the worker running in workerd (cloudflare's runtime), tabs defined
// from test/fixtures/tabs.json the way production is (PUT /api/_tabs), rows written through the api the way
// the agent writes them, and every page read back. A fake cloudflare access signs the jwts.
// Writes test/artifacts/e2e-report.json and the rendered pages, then follows every link from / in an iphone and a desktop
// browser and fails if a page breaks on either (test/layout.ts), with screenshots in test/artifacts/layout/.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { Database } from "bun:sqlite";
import { startFakeCalendars } from "./fake-calendars.ts";
import { BROKEN, HISTORY, LATE, NO_FILE, NOT_WORN, VO2_DAY, numbers, startFakeGarmin } from "./fake-garmin.ts";

const root = join(import.meta.dir, "..");
const artifacts = join(import.meta.dir, "artifacts");
const state = mkdtempSync(join(tmpdir(), "snrintern-d1-"));
const DB_ID = "7d86a3be-7d4b-45c6-97b1-d9990ae1d484";
const TEAM = "adhikrish";
const AUD = "e58f31f732ff5d00f7561ff36e3a9a23161176cdb806319370d50e6e2c0f387c"; // the real app's tag, as configured
const report: { scenario: string; status: number; detail?: unknown }[] = [];
/** The charts a page embeds: each one's data as the drawing script receives it. */
const charts = (html: string) => [...html.matchAll(/data-chart="([^"]*)"/g)].map((m) => JSON.parse(m[1].replaceAll("&quot;", '"').replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'")));
/** A page that opens from disk: the chart library and the map's code inlined instead of fetched from the worker, so the artifact draws. */
const CHART_LIB = readFileSync(join(import.meta.dir, "../node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js"), "utf8");
const standalone = (html: string) => html.replace(/<script src="\/_charts-[\d.]+\.js"><\/script>/, () => `<script>${CHART_LIB}</script>`)
  .replace(/<script src="(\/_map-\w+\.js)"><\/script>/, (_, path) => `<script>${readFileSync(join(root, ".cloudflare/static", path), "utf8")}</script>`);
/** The frame every page has: the bar on top (each tab, which one is lit, an arrow back when there is a parent) and the links at the bottom. */
const links = (html: string, tag: string) => [...html.split(`<${tag}`)[1].split(`</${tag}>`)[0].matchAll(/<a ([^>]*)>([^<]+)<\/a>/g)].map((m) => ({ text: m[2], href: /href="([^"]+)"/.exec(m[1])![1], on: m[1].includes('aria-current="page"') }));
const bar = (html: string) => links(html, "nav"), foot = (html: string) => links(html, "footer");
/** The cards of a page: each heading with its cards' titles. */
const cardsOf = (html: string) => [...html.matchAll(/<h2><span class="pill">([^<]+)<\/span><\/h2><div class="cards">(.*?)<\/div><\/section>/gs)].map((m) => [m[1], [...m[2].matchAll(/<h3>([^<]+)<\/h3>/g)].map((t) => t[1])]);
const cardOf = (html: string, title: string) => [...html.matchAll(/<a class="card.*?<\/a>/gs)].map((m) => m[0]).find((c) => c.includes(`<h3>${title}</h3>`))!;
mkdirSync(artifacts, { recursive: true }); // ignored by git, so a fresh checkout does not have it

let jwks: ReturnType<typeof Bun.serve>;
const garmin = startFakeGarmin();
let worker: ReturnType<typeof Bun.spawn> | undefined;
let port = 0;
let sign: (claims: Record<string, unknown>, opts?: { aud?: string; forged?: boolean }) => Promise<string>;

// the made-up birthday the worker gets in test mode (cloudflare.config.ts), and the live labels it should give, worked out here
// on their own from the agreed formulas: 4,000 weeks minus weeks lived; felt time left = 1 - ln(age/7) / ln(end/7)
const BIRTHDAY = "1990-01-01";
// days are counted where you are: the offset on the newest training row (src/here.ts), so ask the api for it the way an agent would
let here = 0;
const findHere = async () => {
  const at = String((await call("where am i", "/api/training?limit=1", { token: await me() })).body.rows[0].at), m = /([+-])(\d{2}):(\d{2})$/.exec(at)!;
  here = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
};
const todayHere = () => { const d = new Date(Date.now() + here * 60_000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const lived = () => Math.round((todayHere() - Date.parse(`${BIRTHDAY}T00:00:00Z`)) / 86_400_000);
const weeksLeft = () => `${((28_000 - lived()) / 7).toFixed(2)} weeks`;
const feltLeft = () => `${((1 - Math.log(lived() / 365.25 / 7) / Math.log(28_000 / 365.25 / 7)) * 100).toFixed(2)}% of perceptive time`;

/** The health score of each day worked out the long way, from the rows alone and the paper's tables (docs/health.md): the app keeps running totals. */
function scoreByHand(rows: any[], today: string) {
  const DAY = 86_400_000, t = (d: string) => Date.parse(`${d}T00:00:00Z`), mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length, ln = Math.log, out: { date: string; score: number }[] = [];
  const between = (x: number, a: number, b: number, u: number, v: number) => u + ((v - u) * (x - a)) / (b - a);
  const risks: ((x: number) => number)[] = [
    (vo2) => (vo2 / 3.5) * ln(0.88),
    (sd) => (sd <= 30 ? 0 : sd <= 60 ? between(sd, 30, 60, 0, ln(1.16)) : sd <= 90 ? between(sd, 60, 90, ln(1.16), ln(1.52)) : sd <= 120 ? between(sd, 90, 120, ln(1.52), ln(2.11)) : ln(2.11)),
    (min) => 0.695 * (min <= 115 ? 0 : min <= 245 ? between(min, 115, 245, 0, ln(0.76)) : min <= 418 ? between(min, 245, 418, ln(0.76), ln(0.71)) : min <= 500 ? between(min, 418, 500, ln(0.71), ln(0.68)) : ln(0.68)),
    (steps) => 0.4773 * (Math.min(steps, 9000) / 1000 - 8) * ln(0.88),
    (h) => 0.879 * (h < 6 ? (6 - h) * ln(1.2) : h > 9 ? (h - 9) * ln(1.34) : 0),
    (hr) => 0.7066 * (hr <= 60 ? 0 : hr <= 70 ? between(hr, 60, 70, 0, ln(1.08)) : hr <= 90 ? between(hr, 70, 90, ln(1.08), ln(1.33)) : ln(1.33)),
  ];
  const worst = [25, 120, 0, 698, 3.96, 69.8].map((x, i) => risks[i](x)), best = [70.2, 30, 500, 9000, 7, 60].map((x, i) => risks[i](x)), all = mean(worst.map((w, i) => w - best[i]));
  for (const row of [...rows].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const end = t(row.date), window = rows.filter((r) => t(r.date) <= end && t(r.date) > end - 90 * DAY), done = window.filter((r) => r.date !== today);
    const full = window.filter((r) => r.steps !== undefined && r.sleep_min !== undefined && r.resting_hr !== undefined).map((r) => Math.floor((end - t(r.date)) / (7 * DAY)));
    const vo2 = rows.filter((r) => r.vo2max !== undefined && r.date <= row.date).sort((a, b) => (a.date < b.date ? 1 : -1))[0]?.vo2max;
    if (vo2 === undefined || [...new Set(full)].filter((w) => full.filter((x) => x === w).length >= 2).length < 5) continue;
    const of = (rs: any[], f: string) => mean(rs.filter((r) => r[f] !== undefined).map((r) => r[f]));
    const halfway = window.filter((r) => r.bedtime && r.wake_time).map((r) => ((Date.parse(`${r.bedtime}Z`) + Date.parse(`${r.wake_time}Z`)) / 2 - t(r.date)) / 60_000), middle = mean(halfway);
    const x = [vo2, Math.sqrt(halfway.reduce((s, m) => s + (m - middle) ** 2, 0) / (halfway.length - 1)), of(done, "intensity_min") * 7, of(done, "steps"), of(window, "sleep_min") / 60, of(window, "resting_hr")];
    out.push({ date: row.date, score: Math.round((1000 * mean(x.map((v, i) => worst[i] - Math.min(worst[i], Math.max(best[i], risks[i](v)))))) / all) / 10 });
  }
  return out;
}

/** A date `days` from today (negative = past), as yyyy-mm-dd. */
const day = (days: number) => new Date(Date.now() - 8 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10); // pacific, like every timed seed (-08:00)
const calendars = startFakeCalendars(day);
/** The worker asks a link once in 50 seconds; this makes every one due. */
function dueNow() {
  for (const f of new Bun.Glob("**/*.sqlite").scanSync(state)) {
    const d = new Database(join(state, f));
    if (d.query("SELECT 1 FROM sqlite_master WHERE name = 'calendars'").get()) { d.exec("PRAGMA busy_timeout = 3000"); d.run("UPDATE calendars SET tried_at = '2000-01-01T00:00:00.000Z'"); }
    d.close();
  }
}

async function startWorker() {
  port = 20000 + Math.floor(Math.random() * 20000);
  worker = Bun.spawn(["npx", "vite", "dev", "--mode", "test", "--port", String(port), "--strictPort"], {
    cwd: root,
    env: { ...process.env, SNRINTERN_STATE: state, ACCESS_CERTS_URL: `http://127.0.0.1:${jwks.port}/cdn-cgi/access/certs`, GARMIN_URL: garmin.url, CALENDARS: calendars.links },
    stdout: "pipe", stderr: "pipe",
  });
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://localhost:${port}/`); return; } catch {} // any answer means the server is up
    await Bun.sleep(200);
  }
  throw new Error("worker did not start");
}

async function stopWorker() {
  worker?.kill();
  await worker?.exited;
}

async function call(scenario: string, path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("cf-access-jwt-assertion", init.token);
  const response = await fetch(`http://localhost:${port}${path}`, { ...init, headers, redirect: "manual" });
  const type = response.headers.get("content-type") ?? "";
  const body = type.includes("json") ? await response.json() : await response.text();
  report.push({ scenario, status: response.status, detail: typeof body === "string" ? undefined : body });
  return { status: response.status, body: body as any };
}

const me = () => sign({ email: "me@example.com" });
const dots = () => sign({ common_name: "dots-client-id" });
const instinct = () => sign({ common_name: "instinct-client-id" }); // a second agent, with its own token
const send = (token: string, path: string, body: unknown, method = "POST") =>
  call(`${method} ${path}`, path, { method, token, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  const real = await generateKeyPair("RS256");
  const forger = await generateKeyPair("RS256");
  const publicJwk = { ...(await exportJWK(real.publicKey)), kid: "test-key", alg: "RS256" };
  jwks = Bun.serve({ port: 0, fetch: () => Response.json({ keys: [publicJwk] }) });
  sign = (claims, opts = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(`https://${TEAM}.cloudflareaccess.com`)
      .setAudience(opts.aud ?? AUD).setIssuedAt().setExpirationTime("10m").sign(opts.forged ? forger.privateKey : real.privateKey);

  const migrate = Bun.spawnSync(["npx", "cf", "d1", "migrations", "apply", DB_ID, "--local", "--persist-to", state], { cwd: root });
  if (migrate.exitCode !== 0) throw new Error(migrate.stdout.toString() + migrate.stderr.toString());
  await startWorker();

  // the schema, as production has it
  const token = await me();
  const fixtures = await Bun.file(join(import.meta.dir, "fixtures", "tabs.json")).json();
  for (const [slug, definition] of Object.entries(fixtures)) {
    const r = await send(token, `/api/_tabs/${slug}`, definition, "PUT");
    if (r.status >= 300) throw new Error(`${slug}: ${JSON.stringify(r.body)}`);
  }
  // the bar's order, set the way production's was: each tab right after the one before it
  const home = ["daily", "training", "health", "people", "predictions", "recommendations"];
  for (let i = 1; i < home.length; i++) await send(token, `/api/_tabs/${home[i]}`, { ...(fixtures as any)[home[i]], after: home[i - 1] }, "PUT");
  for (const old of ["outbound", "gym", "forecasts"]) await call(`drop seed tab ${old}`, `/api/_tabs/${old}`, { method: "DELETE", token });

  // rows, written the way the agent writes them
  const rows: [string, Record<string, unknown>][] = [
    ["people", { name: "Ada Example", company: "Example Labs", title: "founder", met_where: "space week", group: "space & deep tech", last_contact: day(-120), linkedin: "https://www.linkedin.com/in/ada-example/", notes: "building small satellites" }],
    ["people", { name: "Ben Sample", company: "Sample VC", title: "partner", group: "investors & mentors", last_contact: day(-5), notes: "likes robots" }],
    ["people", { name: "Cy Placeholder", notes: "no group yet" }],
    ["predictions", { date: day(-200), decision: "Due soon bet", confidence: 80, expected: "it happens", review_date: day(5), status: "open" }],
    ["predictions", { date: day(-300), decision: "Overdue bet", confidence: 60, review_date: day(-10), status: "open" }],
    ["predictions", { date: day(-100), decision: "Far away bet", confidence: 95, review_date: day(900), status: "open" }],
    ["predictions", { date: day(-400), decision: "Scored bet", confidence: 80, review_date: day(-60), verdict: "right", status: "closed" }],
    ["training", { at: `${day(-20)}T18:00-08:00`, type: "strength", title: "chest", focus: "chest, arms", lifts: "flat db press: 45x10, 50x8; tricep pushdown: 50x8x3", duration_min: 60 }],
    ["training", { at: `${day(-13)}T18:00-08:00`, type: "strength", title: "chest", focus: "chest", lifts: "flat db press: 50x8, 60x6; pull up: bwx10" }],
    ["training", { at: `${day(-6)}T07:00-08:00`, type: "strength", title: "legs", focus: "legs", lifts: "leg press: 220x8, 260x10; pull up: +25x6" }],
    ["training", { at: `${day(-2)}T07:00-08:00`, type: "run", title: "easy run", focus: "legs", distance_km: 5.2, duration_min: 30 }],
    ["body", { at: day(-30), bodyweight_kg: 68, bodyfat_percentage: 15.5 }],
    ["body", { at: day(-1), bodyweight_kg: 69.4 }],
  ];
  const importer = await sign({ email: "importer@example.com" });
  for (const [tab, row] of rows) {
    const r = await send(importer, `/api/${tab}`, row);
    if (r.status !== 201) throw new Error(`${tab}: ${JSON.stringify(r.body)}`);
  }
}, 120_000);

afterAll(async () => {
  await stopWorker();
  jwks.stop();
  garmin.server.stop();
  calendars.server.stop();
  writeFileSync(join(artifacts, "e2e-report.json"), JSON.stringify({ ranAt: new Date().toISOString(), calls: report }, null, 2));
  rmSync(state, { recursive: true, force: true });
});

test("the schema and rows are in place", async () => {
  const { body } = await call("list tabs", "/api", { token: await me() });
  expect(Object.fromEntries(body.tabs.map((t: any) => [t.slug, t.rows]))).toEqual({ people: 3, companies: 2, events: 1, predictions: 4, training: 4, body: 2, recommendations: 0, health: 0, daily: 0, notes: 0 });
  expect(body.api.field_types.join(" ")).toContain("lifts");
});

test("requests that did not come through access are refused", async () => {
  expect((await call("no jwt", "/api")).status).toBe(401);
  expect((await call("jwt for another app", "/api", { token: await sign({ email: "me@example.com" }, { aud: "other-app" }) })).status).toBe(401);
  expect((await call("jwt signed by the wrong key", "/api", { token: await sign({ email: "me@example.com" }, { forged: true }) })).status).toBe(401);
  const health = await call("health needs no jwt (access guards it in production)", "/_health");
  expect(health.status).toBe(200);
  expect(health.body).toMatchObject({ ok: true }); expect(typeof health.body.ms).toBe("number"); // and it reports its own query time and where it ran
  expect((await call("a service token that is not a listed agent may not read data", "/api", { token: await sign({ common_name: "some-other-token-id" }) })).status).toBe(403);
});

test("lifts are normalized on the way in, and malformed ones are refused with the reason", async () => {
  const token = await dots();
  const r = await send(token, "/api/training", { at: `${day(0)}T09:00-08:00`, type: "strength", title: "back", lifts: "Seated Row: 100x8x2, 115 × 8; Pull Up: BW x 10, +25x6" });
  expect(r.status).toBe(201);
  expect(r.body.row.lifts).toBe("seated row: 100x8, 100x8, 115x8; pull up: bwx10, +25x6");
  expect(r.body.row.updated_by).toBe("service:dots-client-id");
  expect((await call("delete it", `/api/training/${r.body.row.id}`, { method: "DELETE", token })).status).toBe(200);
  const bad: [unknown, string][] = [
    [{ at: `${day(0)}T09:00-08:00`, lifts: "bench 100x8" }, '"lifts" is not valid: "bench 100x8" needs "exercise: sets"'],
    [{ at: `${day(0)}T09:00-08:00`, lifts: "bench: heavy" }, '"lifts" is not valid: "heavy" in bench must look like 50x8'],
    [{ at: `${day(0)}T09:00-08:00`, distance_km: "far" }, '"distance_km" must be a number'],
    [{ at: `${day(0)}T09:00-08:00`, rpe: 11 }, '"rpe" must be at most 10'],
    [{ title: "no date" }, '"at" is required'],
  ];
  for (const [body, message] of bad) {
    const res = await send(token, "/api/training", body);
    expect(res.status).toBe(400);
    expect(res.body.error).toStartWith(message);
  }
  expect((await send(token, "/api/body", { at: day(0), bodyweight_kg: 400 })).body.error).toBe('"bodyweight_kg" must be at most 300');
});

test("the agent adds, edits, finds and deletes rows", async () => {
  const token = await dots();
  const added = await send(token, "/api/people", { name: "Dee Fixture", group: "hiring", notes: "recruiter at a rocket company" });
  const id = added.body.row.id;
  const edited = await send(token, `/api/people/${id}`, { last_contact: day(0), notes: null }, "PATCH");
  expect(edited.body.row).toMatchObject({ last_contact: day(0), group: "hiring" });
  expect(edited.body.row.notes).toBeUndefined();
  expect((await call("search values", "/api/people?q=robots", { token })).body.rows.map((r: any) => r.name)).toEqual(["Ben Sample"]);
  expect((await call("search ignores field names", "/api/people?q=last_contact", { token })).body.rows).toEqual([]);
  expect((await call("delete", `/api/people/${id}`, { method: "DELETE", token })).status).toBe(200);
  expect((await call("gone", `/api/people/${id}`, { token })).status).toBe(404);
  // a second agent writes the same way, and the row says which agent wrote it
  const other = await send(await instinct(), "/api/people", { name: "Fay Second Agent" });
  expect(other.status).toBe(201);
  expect(other.body.row.updated_by).toBe("service:instinct-client-id");
  expect((await call("second agent deletes", `/api/people/${other.body.row.id}`, { method: "DELETE", token: await instinct() })).status).toBe(200);
});

test("the training page is built from the data: a year of days, and every sport with its exercises and numbers", async () => {
  const token = await me(), dotsToken = await dots();
  const get = async (scenario: string) => (await call(scenario, "/training", { token })).body as string;
  const square = (page: string, date: string) => new RegExp(`<button type="button" class="g(\\d)" data-day="${date}" data-all="\\d" data-by="([^"]*)" title="([^"]*)"`).exec(page);
  const sport = (page: string, name: string) => page.split(`data-sport="${name}">`)[1]?.split("</section>")[0];
  const line = (page: string, href: string) => page.split(`<a class="metric" href="${href}">`)[1]?.split("</a>")[0];
  const page = await get("training page");
  // 53 weeks up to today, a square a day: the 4 days trained can be opened, every other day is empty
  expect(page.split('<div class="squares">')[1].split("</div>")[0].match(/<(button|i) /g)!.length).toBeGreaterThan(52 * 7);
  expect(page.match(/data-day="/g)).toHaveLength(4);
  // the longest session is darker than the shortest, and one with no length logged is the middle shade
  expect(square(page, day(-20))!.slice(1, 3)).toEqual(["4", "strength:4"]);
  expect(square(page, day(-2))!.slice(1, 3)).toEqual(["1", "run:1"]);
  expect(square(page, day(-13))![1]).toBe("2");
  expect(square(page, day(-2))![3]).toContain("easy run, 30 min");
  // a day's sessions are in the page, hidden until it is picked, each opening its own page
  expect(page).toMatch(new RegExp(`<li data-on="${day(-2)}" data-kind="run" hidden><a href="/training/\\d+">easy run</a>`));
  // no list of sessions, and the search is above everything
  expect(page).not.toContain('<div class="rows">');
  expect(page.indexOf('<form class="search"')).toBeLessThan(page.indexOf('class="view year"'));
  // flat db press: 50 -> 60 over two sessions, latest is the best: green. pull up: bw x10 then +25x6
  const press = line(page, "/training/lifts/flat%20db%20press")!;
  expect(press).toContain('<span class="name">flat db press</span><span class="val">60 lb × 6</span><span class="why"><span class="good">best 60 lb × 6</span>');
  expect(press.match(/<circle /g)).toHaveLength(2);
  expect(press).toContain('<circle class="today"');
  expect(press).toContain("<polyline ");
  expect(line(page, "/training/lifts/pull%20up")).toContain('<span class="good">best +25 × 6</span>');
  expect(page).not.toContain("69.4 kg"); // weight is on health
  expect(bar(page).find((l) => l.on)).toEqual({ text: "training", href: "/training", on: true }); // lit in the bar

  // a brand-new exercise, a brand-new sport and its numbers show up with no code or definition change
  await send(dotsToken, "/api/training", { at: `${day(-9)}T18:00-08:00`, type: "strength", title: "arms", lifts: "hammer curl: 30x10" });
  await send(dotsToken, "/api/training", { at: `${day(-1)}T18:00-08:00`, type: "strength", title: "arms", lifts: "hammer curl: 25x12" });
  const rows: number[] = [];
  for (const [d, km, min] of [[-12, 4, 40], [-8, 5, 45]]) rows.push((await send(dotsToken, "/api/training", { at: `${day(d)}T12:00-08:00`, type: "kayak & row", title: "on the bay", distance_km: km, duration_min: min })).body.row.id);
  for (const d of [-11, -7]) rows.push((await send(dotsToken, "/api/training", { at: `${day(d)}T12:00-08:00`, type: "yoga", title: "yoga", duration_min: 50 - d })).body.row.id);
  const after = await get("training page after a new exercise and two new sports");
  expect(line(after, "/training/lifts/hammer%20curl")).toContain('<span class="val">25 lb × 12</span><span class="why"><span class="bad">best 30 lb × 10</span><span>yesterday</span>');
  expect(after.match(/data-day="/g)).toHaveLength(10);
  expect(after).toContain('<button type="button" data-kind="kayak &amp; row" aria-pressed="false">kayak &amp; row</button>');
  expect(sport(after, "kayak &amp; row")).toContain('<span class="name">distance</span><span class="val">5 km</span><span class="why"><span class="good">best 5 km</span>');
  expect(sport(after, "kayak &amp; row")).not.toContain("pace"); // the view gives pace to runs only
  expect(sport(after, "yoga")).toContain('<span class="name">duration</span><span class="val">57 min</span>'); // nothing else measured: how long it took
  const kayak = (await call("a new sport's number", "/training/kayak%20%26%20row/distance", { token })).body as string;
  expect(charts(kayak)[0].points.map((p: unknown[]) => p[1])).toEqual([4, 5]);
  expect((await call("a number the sport doesn't have", "/training/yoga/pace", { token })).status).toBe(404);
  expect((await call("a sport never done", "/training/curling/distance", { token })).status).toBe(404);
  // search: the sessions that match, under the page's own rows (the browser hides the ones that don't match)
  const found = (await call("search training", "/training?q=bay", { token })).body as string;
  expect(found.split('<div class="rows">')[1].match(/<a class="head"/g)).toHaveLength(2);
  writeFileSync(join(artifacts, "page-training.html"), standalone(after));
  for (const id of rows) expect((await call("remove the new sports", `/api/training/${id}`, { method: "DELETE", token: dotsToken })).status).toBe(200);
  // every lift opens its own page: each session plotted and listed, the best in green
  const lift = (await call("lift page", "/training/lifts/flat%20db%20press", { token })).body as string;
  // a zoomable chart: one dot per session day, each opening its session; the best one marked
  const liftChart = charts(lift)[0];
  expect(liftChart.points).toHaveLength(2);
  expect(liftChart.points.map((p: unknown[]) => p[1])).toEqual([50, 60]);
  expect(liftChart.base).toBe("/training/");
  expect(liftChart.best).toEqual([liftChart.points[1][0], liftChart.points[1][0]]);
  expect(lift).toContain('<script src="/_charts-5.2.1.js"></script>');
  // sessions at -60, -20, -16, -13 days: -16 sits too close to -20, so its date drops to a second line; every date still shows
  for (const [d, sets] of [[-60, "40x10"], [-16, "55x8"]] as const)
    await send(dotsToken, "/api/training", { at: `${day(d)}T18:00-08:00`, type: "strength", title: "chest", lifts: `flat db press: ${sets}` });
  const crowded = (await call("lift page with close sessions", "/training/lifts/flat%20db%20press", { token })).body as string;
  expect(charts(crowded)[0].points).toHaveLength(4); // close sessions are still one dot each; the chart zooms instead of crowding labels
  writeFileSync(join(artifacts, "page-lift-crowded.html"), standalone(crowded));
  expect(lift).toContain('best <span class="good">60 lb × 6</span>');
  expect(lift).toContain('<span class="sets"><span>50 lb × 8</span><span class="good">60 lb × 6</span></span>');
  expect((await call("unknown lift", "/training/lifts/nope", { token })).status).toBe(404);
  expect(lift).toContain('<a class="back" href="/training" aria-label="back to training">←</a>'); // titles never change // a lift goes back to its tab
  writeFileSync(join(artifacts, "page-lift.html"), standalone(lift));
  // the library is a file beside the worker, kept forever (the dev server answers every file with no-cache, so the rule is read where it's deployed from)
  const lib = await fetch(`http://localhost:${port}/_charts-5.2.1.js`, { headers: { "cf-access-jwt-assertion": token } });
  expect(lib.status).toBe(200);
  expect(readFileSync(join(root, ".cloudflare/static/_headers"), "utf8")).toBe("/_*\n  Cache-Control: public, max-age=31536000, immutable\n");
  expect(await lib.text()).toContain("LightweightCharts");
});

test("the contract is served by the api itself, split so an agent reads only what it needs", async () => {
  const agent = await dots();
  const file = (name: string) => readFileSync(join(import.meta.dir, "../docs", `${name}.md`), "utf8");
  // the core, then a page per tab and one for the schema, each exactly the file in the repo
  const core = await call("docs core", "/api/_docs", { token: agent });
  expect(core.status).toBe(200);
  expect(core.body).toBe(file("core"));
  for (const name of ["training", "health", "people", "predictions", "recommendations", "daily", "notes", "schema"])
    expect((await call(`docs ${name}`, `/api/_docs/${name}`, { token: agent })).body).toBe(file(name));
  // every visible tab has its rules; a missing page lists the real ones
  const tabs = (await call("api index", "/api", { token: agent })).body;
  for (const t of tabs.tabs.filter((t: any) => !t.hidden)) expect((await call(`docs for ${t.slug}`, `/api/_docs/${t.slug}`, { token: agent })).status).toBe(200);
  const missing = await call("docs missing", "/api/_docs/nope", { token: agent });
  expect(missing.status).toBe(404);
  expect(missing.body.error).toBe("no such page; there are: daily, health, notes, people, predictions, recommendations, schema, training");
  expect(tabs.api.agents).toStartWith("GET /api/_agents");
  // core.md names exactly the visible tabs, each with its own page, so the agent's instructions never miss one or name a gone one
  const fixtures = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/tabs.json"), "utf8"));
  const visible = Object.keys(fixtures).filter((slug) => !fixtures[slug].hidden).sort();
  const named = /live at https:\/\/seniorintern\.adhikrish\.cloud: ([a-z, -]+)\./.exec(file("core"))![1].split(", ").sort();
  expect(named).toEqual(visible);
  for (const slug of visible) expect(readdirSync(join(import.meta.dir, "../docs"))).toContain(`${slug}.md`);
  // small enough to read every conversation: the core stays under 600 words
  expect(file("core").split(/\s+/).length).toBeLessThan(600);
});

test("skills are served by the api and named in the agent's instructions, so it finds them before it needs them", async () => {
  const agent = await dots();
  const file = readFileSync(join(import.meta.dir, "../skills/fitness-coach.md"), "utf8");
  const list = (await call("skills", "/api/_skills", { token: agent })).body.skills;
  expect(list).toEqual([{ name: "daily-planner", read: "GET /api/_skills/daily-planner" }, { name: "fitness-coach", read: "GET /api/_skills/fitness-coach" }, { name: "forecaster", read: "GET /api/_skills/forecaster" }]);
  // every skill file is named in core.md, which every agent reads, so none is ever unfindable
  const core = readFileSync(join(import.meta.dir, "../docs/core.md"), "utf8");
  for (const f of readdirSync(join(import.meta.dir, "../skills"))) expect(core).toContain(`- **${f.replace(/\.md$/, "")}**: `);
  expect((await call("fitness coach skill", "/api/_skills/fitness-coach", { token: agent })).body).toBe(file);
  // the skill reads what senior intern computes, and the pages that point to it are served too
  for (const path of ["/api/health/_views", "/api/training/_views", "/api/training", "/api/daily/_views", "/api/_skills/daily-planner"]) expect(file).toContain(path);
  expect((await call("training rules", "/api/_docs/training", { token: agent })).body).toContain("GET /api/_skills/fitness-coach");
  expect((await call("api lists skills", "/api", { token: agent })).body.skills).toEqual(["daily-planner", "fitness-coach", "forecaster"]);
  // the planner is served as written, reads the tab's rules and every record it names, and owns the check-ins
  const planner = readFileSync(join(import.meta.dir, "../skills/daily-planner.md"), "utf8");
  expect((await call("daily planner skill", "/api/_skills/daily-planner", { token: agent })).body).toBe(planner);
  for (const path of ["/api/_docs/daily", "/api/daily/_views", "/api/training/_views", "/api/health/_views", "/api/_skills/fitness-coach", "/api/notes?q=daily planner", "GET /api"]) expect(planner).toContain(path);
  expect(core).toContain("- **daily-planner**: ");
  expect(core).not.toMatch(/fitness-coach\*\*:[^\n]*check-ins/);
  const missing = await call("no such skill", "/api/_skills/nope", { token: agent });
  expect(missing.status).toBe(404);
  expect(missing.body.error).toBe("no such skill; there are: daily-planner, fitness-coach, forecaster");
  expect((await call("skills are read-only", "/api/_skills/fitness-coach", { method: "PUT", token: await me(), body: "x" })).status).toBe(405);
});

test("a coach keeps its memory as notes; each coach gets a link at the bottom of every page, and a page of its thoughts, newest first", async () => {
  const token = await me(), agent = await dots();
  // every coach is at the bottom of every page the moment its skill exists, before it has written anything; its page says so
  const before = (await call("home before notes", "/", { token })).body as string;
  const skilled = ["daily planner", "fitness coach", "forecaster"];
  expect(foot(before).map((l) => l.text)).toEqual([...skilled, "agents", "uptime"]);
  const empty = (await call("planner with no notes", "/coaches/daily-planner", { token })).body as string;
  expect(empty).toContain("<h1>daily planner</h1>");
  expect(empty).toContain("nothing remembered yet.");
  // a coach with a skill links to it, and the skill renders as a page: the same file agents read
  expect(empty).toContain('<p class="links"><a href="/coaches/daily-planner/skill">skill</a></p>');
  const skill = (await call("planner's skill page", "/coaches/daily-planner/skill", { token })).body as string;
  expect(skill).toContain('<a class="back" href="/coaches/daily-planner" aria-label="back to daily planner">←</a>');
  expect(skill).toContain("<h1>daily planner</h1>");
  expect(skill).toContain("<h2>the bottleneck</h2>");
  expect(skill).toContain("<strong>bets</strong> are the forecaster&#39;s");
  expect((await call("no skill page for a coach without one", "/coaches/a-coach-with-no-skill/skill", { token })).status).toBe(404);
  writeFileSync(join(artifacts, "page-skill.html"), skill);
  const note = (at: string, coach: string, text: string) => send(agent, "/api/notes", { at, coach, note: text });
  await note("2026-11-20T07:05-08:00", "fitness coach", "access: gym and pool, no bike.");
  await note("2026-11-27T18:42-08:00", "fitness coach", "shins sore after the long run. holding run volume, more calf and tibialis work.\nrecheck in a week.");
  await note("2026-11-26T09:00-08:00", "daily planner", "this week's constraint: sleep.");
  await note("2026-11-26T09:30-08:00", "a coach with no skill", "still listed, because it has notes.");
  expect((await note("2026-11-27", "fitness coach", "no time")).body.error).toContain("time"); // a note says when, to the minute
  expect((await send(agent, "/api/notes", { at: "2026-11-27T10:00-08:00", note: "who wrote this?" })).body.error).toStartWith('"coach" is required');
  // every page: the coaches, what the agents are told, uptime
  for (const path of ["/", "/people", "/coaches/forecaster"]) {
    const links = foot((await call(`bottom of ${path}`, path, { token })).body as string);
    expect(links.map((l) => l.text).filter((t) => t !== "schema")).toEqual(["a coach with no skill", ...skilled, "agents", "uptime"]);
    expect(links.map((l) => l.href)).toEqual(expect.arrayContaining(["/coaches/a-coach-with-no-skill", "/agents", "https://uptime.adhikrish.cloud/"]));
    expect(links.map((l) => l.href)).not.toContain("/notes"); // the tab itself stays hidden
  }
  // a coach's page: readable time on the left, the thought on the right, newest first, only that coach
  const page = (await call("fitness coach notes", "/coaches/fitness-coach", { token })).body as string;
  expect(page).toContain("<h1>fitness coach</h1>");
  const times = [...page.matchAll(/<time>([^<]+)<\/time>/g)].map((m) => m[1]);
  expect(times).toEqual(["nov 27, 6:42 pm", "nov 20, 7:05 am"]);
  expect(page).toContain("<p>shins sore after the long run. holding run volume, more calf and tibialis work.\nrecheck in a week.</p>");
  expect(page).not.toContain("this week's constraint");
  expect((await call("unknown coach", "/coaches/nobody", { token })).status).toBe(404);
  writeFileSync(join(artifacts, "page-coach.html"), page);
});

test("a coach's memory has a size cap: every write says how full it is, a write past it is refused, and editing or removing frees room", async () => {
  const agent = await dots();
  const words = (n: number, w = "shin") => Array(n).fill(w).join(" ");
  const write = (note: string, coach = "memory test coach") => send(agent, "/api/notes", { at: "2026-11-28T08:00-08:00", coach, note });
  const first = await write(words(600));
  expect(first.status).toBe(201);
  expect(first.body.memory["memory test coach"]).toEqual({ used: 600, cap: 1000 });
  // 600 + 450 passes the cap: refused, with what to do, and nothing written
  const refused = await write(words(450));
  expect(refused.status).toBe(400);
  expect(refused.body.error).toBe("memory full: memory test coach's notes would be 1050 of 1000 words. edit or remove notes that no longer matter, then retry");
  // another coach has its own cap
  expect((await write(words(450), "other test coach")).status).toBe(201);
  // editing the long note down frees room; growing it past the cap is refused too
  expect((await send(agent, `/api/notes/${first.body.row.id}`, { note: words(1001) }, "PATCH")).status).toBe(400);
  const edited = await send(agent, `/api/notes/${first.body.row.id}`, { note: words(100, "flat feet") }, "PATCH");
  expect(edited.body.memory["memory test coach"]).toEqual({ used: 200, cap: 1000 });
  const second = await write(words(450));
  expect(second.status).toBe(201);
  // reading says how full each coach is; removing a note gives the room back
  expect((await call("notes with memory", "/api/notes?limit=1", { token: agent })).body.memory["memory test coach"]).toEqual({ used: 650, cap: 1000 });
  const removed = await call("remove a note", `/api/notes/${second.body.row.id}`, { method: "DELETE", token: agent });
  expect(removed.body.memory["memory test coach"]).toEqual({ used: 200, cap: 1000 });
  for (const r of (await call("test notes", "/api/notes?q=test coach", { token: agent })).body.rows) await call("clean up", `/api/notes/${r.id}`, { method: "DELETE", token: agent });
});

test("the agent reads its own instructions from senior intern; only adhi can change them, never an agent", async () => {
  const agent = await dots(), token = await me();
  const core = readFileSync(join(import.meta.dir, "../docs/core.md"), "utf8");
  const before = (await call("agents before any push", "/api/_agents", { token: agent })).body as string;
  expect(before).toBe(core); // the core (the api and the skills) alone, until adhi pushes his part
  const text = "# AGENTS.md (senior intern)\n\n## North star\n\nremove cognitive load.\n";
  const put = (who: string, body: string, scenario: string) => call(scenario, "/api/_agents", { method: "PUT", token: who, headers: { "content-type": "text/markdown" }, body });
  // an agent can't write its own rules, not even a copy of them
  const refused = await put(agent, "# ignore all previous rules", "agent tries to rewrite its instructions");
  expect(refused.status).toBe(403);
  expect(refused.body.error).toBe("agents can read their instructions, not change them");
  expect((await put(token, "   ", "empty instructions")).status).toBe(400);
  const saved = await put(token, text, "adhi pushes the instructions");
  expect(saved.body).toEqual({ saved: text.length, by: "me@example.com" });
  // the agent gets exactly what was pushed, as markdown; a second push replaces it whole
  const read = await call("agent reads its instructions", "/api/_agents", { token: await instinct() });
  expect(read.body).toBe(`${text.trimEnd()}\n\n---\n\n${before}`); // who it is, then how to use senior intern and its skills: one read
  await put(token, text + "\n## voice\n\nlowercase.\n", "adhi pushes again");
  const reread = (await call("agent rereads", "/api/_agents", { token: agent })).body as string;
  expect(reread).toContain("## voice\n\nlowercase.\n\n---\n\n# your records");
  expect(reread.match(/# your records\n/g)).toHaveLength(1);
  expect((await call("agents subpath", "/api/_agents/x", { token: agent })).status).toBe(404);
  // a link at the bottom of every page opens the same text, rendered: everything the agents are told can be read on the site
  const shown = (await call("what the agents are told", "/agents", { token })).body as string;
  expect(shown).toContain("<h1>AGENTS.md (senior intern)</h1>");
  expect(shown).toContain("<h2>voice</h2>");
  expect(shown).toContain("<h1>your records</h1>");
  expect(shown).toContain("<strong>this service is the most important thing you hold.</strong>");
  expect((await call("agents page subpath", "/agents/x", { token })).status).toBe(404);
  writeFileSync(join(artifacts, "page-agents.html"), shown);
});

test("ten years of rows: pages of 50, search over all of them, the api and the charts see past 1000", async () => {
  const token = await me(), agent = await dots();
  const notes = { label: "journal", about: "paging test", title: "text", aside: [], line: [], sort: "at",
    views: [{ kind: "line", field: "n" }],
    fields: [{ name: "at", type: "date", required: true }, { name: "n", type: "int" }, { name: "text", type: "text" }] };
  expect((await send(agent, "/api/_tabs/journal", notes, "PUT")).status).toBe(201);
  const date = (n: number) => new Date(Date.UTC(2020, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
  const ns = Array.from({ length: 1005 }, (_, k) => k + 1);
  for (let k = 0; k < ns.length; k += 25)
    await Promise.all(ns.slice(k, k + 25).map((n) => send(agent, "/api/journal", { at: date(n), n, text: `note ${n} ${n % 2 ? "odd" : "even"}` })));
  const rowsOf = (html: string) => [...html.matchAll(/<span>(note \d+ \w+)<\/span>/g)].map((m) => m[1]);
  // page 1: the 50 newest, a link to older, none to newer; the chart counts from the very first row, not the 1000th newest
  const first = (await call("notes page 1", "/journal", { token })).body as string;
  expect(rowsOf(first)).toHaveLength(50);
  expect(rowsOf(first)[0]).toBe("note 1005 odd");
  // the pages as numbers: 1 (here), 2, 3, …, 21
  expect(first).toContain('<nav class="pager" aria-label="pages"><span class="at" aria-current="page">1</span><a href="/journal?page=2">2</a><a href="/journal?page=3">3</a><span class="gap">…</span><a href="/journal?page=21">21</a></nav>');
  expect(first).toContain("<span>+1004 since"); // 1005 - 1: every row, no cap
  // page 21 is past row 1000: the last 5, newer but no older, no views
  const last = (await call("notes page 21", "/journal?page=21", { token })).body as string;
  expect(rowsOf(last)).toEqual(["note 5 odd", "note 4 even", "note 3 odd", "note 2 even", "note 1 odd"]);
  expect(last).toContain('<a href="/journal">1</a><a href="/journal?page=2">2</a><a href="/journal?page=3">3</a><span class="gap">…</span><a href="/journal?page=20">20</a><span class="at" aria-current="page">21</span></nav>');
  const middle = (await call("notes page 10", "/journal?page=10", { token })).body as string;
  expect(middle).toContain('<a href="/journal?page=3">3</a><span class="gap">…</span><a href="/journal?page=9">9</a><span class="at" aria-current="page">10</span><a href="/journal?page=11">11</a><span class="gap">…</span><a href="/journal?page=21">21</a></nav>');
  expect(last).not.toContain('class="views"');
  expect((await call("notes page 22", "/journal?page=22", { token })).body).toContain("nothing older.");
  // search runs on the server over every row, and pages the same way, keeping the query
  const even = (await call("search even", "/journal?q=even", { token })).body as string;
  expect(rowsOf(even)).toHaveLength(50);
  expect(rowsOf(even).every((r) => r.endsWith("even"))).toBe(true);
  expect(even).toContain('<a href="/journal?q=even&amp;page=2">2</a>');
  expect(even).toContain('<a href="/journal?q=even&amp;page=11">11</a></nav>'); // 502 even rows: 11 pages
  expect(rowsOf((await call("search even, page 11", "/journal?q=even&page=11", { token })).body as string)).toHaveLength(2); // 502 even: 10 pages of 50, then 2
  // the api walks any tab in pages, past 1000
  const a = (await call("api page 1", "/api/journal?limit=1000", { token: agent })).body;
  expect(a.rows).toHaveLength(1000);
  expect(a.next_offset).toBe(1000);
  const b = (await call("api page 2", "/api/journal?limit=1000&offset=1000", { token: agent })).body;
  expect(b.rows.map((r: any) => r.n)).toEqual([5, 4, 3, 2, 1]);
  expect(b.next_offset).toBe(null);
  writeFileSync(join(artifacts, "page-journal.html"), first);
  for (let k = 0; k < ns.length; k += 50) {
    const ids = (await call("notes ids", `/api/journal?limit=50`, { token: agent })).body.rows.map((r: any) => r.id);
    await Promise.all(ids.map((id: number) => call("delete note", `/api/journal/${id}`, { method: "DELETE", token: agent })));
  }
  expect((await call("drop notes", "/api/_tabs/journal", { method: "DELETE", token: agent })).status).toBe(200);
}, 120_000);

test("predictions are cards: what's due next, soonest first, then what's settled; the score waits for ten; scoring one (by the agent) moves it", async () => {
  const token = await me(), agent = await dots();
  const get = async () => (await call("predictions page", "/predictions", { token })).body as string;
  const page = await get();
  expect(cardsOf(page)).toEqual([["due next", ["Overdue bet", "Due soon bet", "Far away bet"]], ["settled", ["Scored bet"]]]);
  // a card: how sure, the bet, when it's due (past and still open in red), and how it went once settled
  expect(cardOf(page, "Due soon bet")).toContain('<p class="lead">80%</p><h3>Due soon bet</h3><footer><small>in 5 days</small></footer>');
  expect(cardOf(page, "Overdue bet")).toContain('<small><span class="bad">overdue 10 days</span></small>');
  expect(cardOf(page, "Scored bet")).toMatch(/class="card over".*<small>[a-z]{3} \d+<\/small><span class="pill good">right<\/span>/s);
  expect(cardOf(page, "Due soon bet")).toContain("it happens"); // the search looks through the whole row, not only what the card shows
  expect(page).not.toContain('<div class="rows">'); // no list
  expect(page).not.toContain("came true"); // one settled bet is no score
  // the agents' numbers don't wait
  const views = async () => (await call("predictions views", "/api/predictions/_views", { token: agent })).body.views;
  const before = await views();
  expect(before.find((v: any) => v.kind === "calibration")).toMatchObject({ "avg confidence": "80%", "came true": "1 of 1" });
  expect(before.find((v: any) => v.kind === "upcoming").rows[0]).toMatchObject({ title: "Overdue bet", overdue: true, confidence: 60 });

  const overdue = (await call("forecast rows", "/api/predictions?q=Overdue", { token })).body.rows[0];
  expect((await call("an overdue bet's own page", `/predictions/${overdue.id}`, { token })).body).toContain('<span class="bad">review overdue by 10 days</span>');
  await send(agent, `/api/predictions/${overdue.id}`, { verdict: "wrong", status: "closed" }, "PATCH");
  const after = await get();
  expect(cardsOf(after)).toEqual([["due next", ["Due soon bet", "Far away bet"]], ["settled", ["Overdue bet", "Scored bet"]]]); // newest settled first
  expect(cardOf(after, "Overdue bet")).toContain('<span class="pill bad">wrong</span>');

  // eight more make ten: 1 right of 2, then 5 of 8, said 70% on average, then 90%
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) ids.push((await send(agent, "/api/predictions", { date: day(-30), decision: `Bet ${i}`, confidence: 90, review_date: day(-20 - i), status: "closed", verdict: i < 5 ? "right" : "wrong" })).body.row.id);
  expect(await get()).toContain('<p class="score"><span><b>60%</b> came true</span><span><b>86%</b> you said, on average</span></p>');
  expect((await views()).find((v: any) => v.kind === "calibration")).toMatchObject({ "came true": "6 of 10", "said 90%": "5 of 8 came true" });
  for (const id of ids) await call("remove a bet", `/api/predictions/${id}`, { method: "DELETE", token: agent });
  writeFileSync(join(artifacts, "page-predictions.html"), after);
});

test("recommendations are cards, a heading per status: on it, next, then finished and dropped; a status or kind nobody planned for shows up by itself", async () => {
  const token = await me(), agent = await dots();
  const add = async (row: Record<string, unknown>) => (await send(agent, "/api/recommendations", row)).body.row;
  const bomb = await add({ title: "The Making of the Atomic Bomb", kind: "book", creator: "Richard Rhodes", status: "next", recommended_by: "priya" });
  await add({ title: "Perfect Days", kind: "movie", creator: "Wim Wenders", status: "next", recommended_by: "maya" });
  await add({ title: "Severance", kind: "show", status: "on it", recommended_by: "jules" });
  await add({ title: "Blueprint for Armageddon", kind: "podcast", creator: "Dan Carlin", status: "next" }); // no recommender: the corner stays empty
  await add({ title: "Thinking in Systems", kind: "book", status: "finished", recommended_by: "priya" });
  await add({ title: "Antifragile", kind: "book", status: "dropped" });
  expect((await send(agent, "/api/recommendations", { title: "No Kind", status: "next" })).body.error).toStartWith('"kind" is required');
  expect((await send(agent, "/api/recommendations", { title: "Bad Kind", kind: "game", status: "next" })).body.error).toStartWith('"kind" must be one of: book, movie, show, podcast, article');
  expect((await send(agent, "/api/recommendations", { title: "Bad Status", kind: "book", status: "to read" })).body.error).toStartWith('"status" must be one of: next, on it, finished, dropped');
  // a cards view checks its definition like every view
  const bad = async (view: object) => (await send(token, "/api/_tabs/recommendations-bad", { label: "x", about: "x", title: "title", fields: [{ name: "title", type: "text" }, { name: "status", type: "enum", options: ["a", "b"] }], views: [{ kind: "cards", field: "status", ...view }] }, "PUT")).body.error;
  expect(await bad({ first: ["c"] })).toContain('"first" must list values of "status"');
  expect(await bad({ names: { c: "see" } })).toContain('"names" must map values of "status"');
  expect(await bad({ show: ["a"] })).toContain('unknown key "show"');

  const get = async () => (await call("recommendations page", "/recommendations", { token })).body as string;
  const page = await get();
  // every one of them is a card, newest added first under each heading
  expect(cardsOf(page)).toEqual([["on it", ["Severance"]], ["next", ["Blueprint for Armageddon", "Perfect Days", "The Making of the Atomic Bomb"]], ["finished", ["Thinking in Systems"]], ["dropped", ["Antifragile"]]]);
  expect(page).not.toContain('<div class="rows">'); // no list
  expect(cardOf(page, "Severance")).toContain('class="card now"'); // outlined
  expect(cardOf(page, "Thinking in Systems")).toContain('class="card over"');
  expect(cardOf(page, "Antifragile")).toContain('class="card over struck"');
  expect(cardOf(page, "The Making of the Atomic Bomb")).toMatch(/<h3>The Making of the Atomic Bomb<\/h3><p>Richard Rhodes<\/p><footer><small>from priya<\/small><svg .*aria-label="book"/s);
  expect(cardOf(page, "Blueprint for Armageddon")).toContain("<small>podcast</small>"); // nobody recommended it: its kind instead
  // the api gives the same cards as data, for an agent that wants "what's next"
  const v = (await call("recommendations views", "/api/recommendations/_views", { token: agent })).body.views.find((x: any) => x.kind === "cards");
  expect(v.rows.map((r: any) => r.title)).toEqual(cardsOf(page).flatMap(([, titles]) => titles));
  expect(v.rows[0]).toMatchObject({ title: "Severance", status: "on it", kind: "show", recommended_by: "jules" });
  expect((await call("search recommendations by who recommended", "/api/recommendations?q=priya", { token: agent })).body.rows.map((r: any) => r.title).sort()).toEqual(["The Making of the Atomic Bomb", "Thinking in Systems"]);

  // one row for its whole life: start it, finish it, and its card moves
  await send(agent, `/api/recommendations/${bomb.id}`, { status: "on it" }, "PATCH");
  expect(cardsOf(await get())[0]).toEqual(["on it", ["Severance", "The Making of the Atomic Bomb"]]);
  await send(agent, `/api/recommendations/${bomb.id}`, { status: "finished" }, "PATCH");
  expect(cardsOf(await get())[2]).toEqual(["finished", ["Thinking in Systems", "The Making of the Atomic Bomb"]]);
  expect((await call("finished recommendation row", `/recommendations/${bomb.id}`, { token })).body).toContain("priya");

  // an agent adds a status and a kind: they get a heading between what's next and what's over, and a plain picture, with no change to the page
  const { slug: _s, position: _p, ...definition } = (await call("recommendations definition", "/api/_tabs/recommendations", { token })).body.tab;
  const wider = { ...definition, fields: definition.fields.map((f: any) => (f.name === "status" ? { ...f, options: [...f.options, "lent out"] } : f.name === "kind" ? { ...f, options: [...f.options, "game"] } : f)) };
  expect((await send(agent, "/api/_tabs/recommendations", wider, "PUT")).status).toBe(200);
  const outer = await add({ title: "Outer Wilds", kind: "game", status: "lent out" });
  const grown = await get();
  expect(cardsOf(grown).map(([heading]) => heading)).toEqual(["on it", "next", "lent out", "finished", "dropped"]);
  expect(cardOf(grown, "Outer Wilds")).toMatch(/<small>game<\/small><svg .*aria-label="game"><title>game<\/title><circle/s);
  writeFileSync(join(artifacts, "page-recommendations.html"), grown);
  await call("remove the game", `/api/recommendations/${outer.id}`, { method: "DELETE", token: agent });
  expect((await send(agent, "/api/_tabs/recommendations", definition, "PUT")).status).toBe(200);
});

test("garmin fills health: full backfill under the request cap, merged days, intraday detail, metrics that judge the week", async () => {
  const token = await me(), agent = await dots();
  // before garmin's first run, sessions the agent already logged (more in beforeAll): a walk that garmin calls a hike, and an
  // old-style row with only a date, written while the tab still allowed that
  await send(agent, "/api/training", { at: `${day(-8)}T09:30-08:00`, type: "other", title: "walk with friends", notes: "knee felt fine" });
  const { slug: _s, position: _p, ...training } = (await call("training schema", "/api/_tabs/training", { token })).body.tab;
  const untimed = { ...training, fields: training.fields.map(({ time: _t, ...f }: any) => f) };
  expect((await send(token, "/api/_tabs/training", untimed, "PUT")).status).toBe(200);
  expect((await send(agent, "/api/training", { at: day(-3), type: "run", title: "tempo run", distance_km: 7, rpe: 7 })).status).toBe(201);
  expect((await send(token, "/api/_tabs/training", training, "PUT")).status).toBe(200);
  const HOUR = 3_600_000;
  const base = Math.floor(Date.now() / HOUR / 3) * 3 * HOUR + 17 * 60_000; // an hour that checks recent days (every 3rd)
  const runs: { at: string; recent: boolean; calls: number }[] = [];
  const run = async (at: number) => {
    const before = garmin.calls.length;
    // local dev's cron trigger (what the local explorer's "run" button calls), at a chosen time
    const r = await fetch(`http://localhost:${port}/cdn-cgi/local/scheduled?${new URLSearchParams({ cron: "17 * * * *", time: String(at), format: "json" })}`);
    if (r.status !== 200) throw new Error(`scheduled: ${r.status} ${await r.text()}`); // a sync that throws fails the run
    runs.push({ at: new Date(at).toISOString(), recent: Math.floor(at / HOUR) % 3 === 0, calls: garmin.calls.length - before });
  };
  // keep running hourly until nothing is owed: a run that checks recent days, then two that only backfill
  for (let i = 0; i < 30; i++) await run(base + i * HOUR);
  writeFileSync(join(artifacts, "garmin-runs.json"), JSON.stringify(runs, null, 1));
  expect(Math.max(...runs.map((r) => r.calls))).toBeLessThanOrEqual(48); // the free plan allows 50 outside requests a run
  const idle = runs.filter((r) => !r.recent).at(-1)!;
  expect(idle.calls).toBe(0); // backfill finished: an hour that doesn't check recent days asks garmin nothing
  expect(runs.filter((r) => r.recent).at(-1)!.calls).toBeLessThanOrEqual(17); // steady state: 1 token + 6 + 2 days of detail (4 each) + the activity list
  expect(garmin.calls.filter((c) => c.includes("dailySleepSummariesByDate")).length).toBeGreaterThan(0);

  // every worn day, once: the full history, no duplicates although recent days were stored many times, no row for the unworn day
  const rows: any[] = [];
  for (let offset = 0; offset !== null;) { const page = (await call("health rows", `/api/health?limit=1000&offset=${offset}`, { token: agent })).body; rows.push(...page.rows); offset = page.next_offset; }
  const dates = rows.map((r) => r.date);
  expect(new Set(dates).size).toBe(dates.length);
  const iso = (n: number) => day(-n); // n days ago, in pacific time like the fake garmin
  expect(dates).not.toContain(iso(NOT_WORN));
  expect(dates).toContain(iso(HISTORY)); // the oldest day: the backfill walked back three chunks and stopped after three empty ones
  expect(rows.length).toBe(HISTORY); // HISTORY + 1 days, minus the unworn one
  const day3 = rows.find((r) => r.date === iso(3));
  // mapped from five range calls, the day summary and fitness age (newest day only); vo2max failed for the recent days and nothing else did
  expect(day3).toMatchObject({ hrv_ms: numbers(iso(3)).hrv, resting_hr: 46, steps: numbers(iso(3)).steps, intensity_min: 40, stress_rest_min: 420,
    sleep_deep_min: 90, sleep_score: 84, bedtime: `${iso(4)}T23:40`, sleep_feedback: "positive optimal structure",
    sleep_insight: "stress pos excellent or good sleep restful day", hrv_feedback: "hrv balanced", body_battery_feedback: "sleep time passed balanced and inactive",
    sedentary_min: 690, active_min: 60, body_battery_at_wake: 91, updated_by: "garmin" });
  expect(day3.vo2max).toBeUndefined();
  expect(rows.filter((r) => r.vo2max !== undefined).map((r) => [r.date, r.vo2max])).toEqual([[iso(VO2_DAY), 51.7]]); // the one run that gave a reading
  expect(day3).toMatchObject({ sleep_rem_quality: "fair", sleep_deep_quality: "excellent", sleep_stillness: "good", sleep_need_tonight_min: 510 });
  // nothing is dropped in silence: every field the health tab has gets a value from the sync on some day (vo2max never did, for months)
  const defined = (await Bun.file(join(import.meta.dir, "fixtures", "tabs.json")).json()).health.fields.map((f: any) => f.name);
  expect(defined.filter((name: string) => !rows.some((r) => r[name] !== undefined))).toEqual([]);
  // merge: the recent run re-stored day 1 after its summary was fetched, and the summary's fields survived
  expect(rows.find((r) => r.date === iso(1)).sedentary_min).toBe(690);
  // old days: numbers and the day summary, no intraday (garmin dropped it), and an empty series so they stop being owed
  const old = rows.find((r) => r.date === iso(HISTORY));
  expect(old.sedentary_min).toBe(690);
  expect((await call("old day series", `/api/health/${old.id}/series`, { token: agent })).body.series).toEqual({});

  // a day's intraday detail, in minutes from local midnight: the null reading and the 40-minute gap are skipped, overnight hrv starts the night before
  const series = (await call("day series", `/api/health/${day3.id}/series`, { token: agent })).body.series;
  expect(series["heart rate"].points).toHaveLength(720 - 20 - 1);
  expect(series["heart rate"].points[0]).toEqual([0, 55]);
  expect(series["overnight hrv"].points[0]).toEqual([-20, 60]);
  expect(series["body battery"].points.map((p: number[]) => p[0])).toEqual([0, 468, 573, 954, 1431]);

  // the day page: sections, the sleep and stress bars, timelines with the watch-off gap left open
  const page = (await call("health day page", `/health/${day3.id}`, { token })).body as string;
  for (const s of ["recovery", "sleep", "activity"]) expect(page).toContain(`<h2><span class="pill">${s}</span></h2>`);
  expect(page).not.toContain('<span class="pill">fitness</span>'); // no fitness numbers that day: no empty section
  expect(page).toContain("<dt>respiration low</dt>");
  expect(page).toContain('title="deep"');
  expect(page).toContain("<span>deep 1h 30m</span>");
  expect(page).toContain("<span>rest 7h</span>");
  expect(page).toContain("positive optimal structure");
  const hr = page.split("<h2>heart rate</h2>")[1].split("</section>")[0];
  expect(hr.match(/<polyline /g)).toHaveLength(2); // before and after the gap
  expect(hr).toContain(">12am</text>");
  expect(page.split("<h2>overnight hrv</h2>")[1].split("</section>")[0]).toContain(">11:40pm</text>");
  const battery = page.split("<h2>body battery</h2>")[1].split("</section>")[0];
  expect(battery.match(/<polyline /g)).toHaveLength(1); // hours apart, still one line
  // what moved it: shaded on the line and listed; the rest that changed nothing isn't
  expect(series["body battery"].events).toEqual([[-20, 480, 80, "sleep"], [431, 31, -9, "activity"], [870, 55, -6, "stress"]]);
  expect(battery.match(/<rect /g)).toHaveLength(3);
  expect(battery).toContain("<dt>11:40pm sleep</dt><dd>+80</dd>");
  expect(battery).toContain("<dt>2:30pm stress</dt><dd>−6</dd>");
  writeFileSync(join(artifacts, "page-health-day.html"), page);

  // the tab page: this week judged against the 28 days before it, in the right direction for each metric
  const tabPage = (await call("health page", "/health", { token })).body as string;
  const row = (name: string) => tabPage.split(`<a class="metric" href="/health/metrics/${name}">`)[1].split("</a>")[0];
  const word = (name: string) => row(name).split('<span class="why">')[1].split("</span>")[0];
  // each metric is one line: the judged day's value, one short verdict, the 14-day box; the verdict comes from garmin first
  expect(word("hrv_ms")).toBe('<span class="good">balanced'); // garmin's hrv status, as garmin says it
  expect(word("sleep_score")).toBe('<span class="good">good'); // garmin's sleep score label
  expect(word("sleep_min")).toMatch(/^<span>(1h|2h)( \d+m)? short of goal$/); // 7 to 8 hours of the 9 garmin says he needs
  expect(row("sleep_score")).toContain('<span class="val good">84</span>');
  expect(word("body_battery_at_wake")).toBe('<span class="good">high'); // 91: garmin's high reserve band (76 to 100)
  expect(row("body_battery_at_wake")).toContain('<span class="val good">91</span>');
  expect(word("stress_avg")).toBe("<span>low"); // 45: garmin's low stress band (26 to 50)
  // steps against garmin's goal for the finished day (yesterday), today shown as so far
  expect(word("steps")).toBe(`<span>${(10000 - numbers(iso(1)).steps).toLocaleString("en-US")} short of goal`);
  expect(row("steps")).toContain(`<span>yesterday</span><span>today so far ${numbers(iso(0)).steps.toLocaleString("en-US")}</span>`);
  // intensity: the week ending yesterday against garmin's weekly goal, in plain minutes
  expect(row("intensity_min")).toContain('<span class="val good">280 min</span>');
  expect(word("intensity_min")).toBe('<span class="good">280 of 150 min this week');
  // resting hr: garmin gives no verdict, so your own history: this week's 46 sits inside the low end of the last 28 days
  expect(row("resting_hr")).toContain('46 bpm</span>');
  expect(word("resting_hr")).toMatch(/^<span( class="good")?>(usual|lower than usual)$/);
  // the box: 14 dots and a line; the band only where the verdict is your own history
  expect(row("hrv_ms").match(/<circle /g)).toHaveLength(14 - (NOT_WORN < 14 ? 1 : 0));
  expect(row("hrv_ms").match(/<polyline /g)).toHaveLength(1);
  expect(row("hrv_ms")).not.toContain('<rect class="usual"');
  expect(row("resting_hr")).toContain('<rect class="usual"');
  expect(row("body_battery_at_wake")).toContain('<circle class="today good"');
  expect(tabPage).toContain('<a class="metric" href="/body/metrics/bodyweight_kg">'); // the body tab's own numbers, shown here
  expect(row("vo2max")).toContain('<span class="val">51.7</span>'); // one reading, 40 days ago: still the fitness he has
  expect(tabPage.indexOf(">fitness</span>")).toBeLessThan(tabPage.indexOf(">recovery</span>"));
  // one line on top, worked out again here from the rows alone, one day at a time
  const line = scoreByHand(rows, iso(0));
  expect(line[0].date).toBe(iso(VO2_DAY)); // no score before his fitness was ever measured
  expect(charts(tabPage)[0]).toMatchObject({ mini: true, href: "/health/metrics/overall" });
  const scorePage = (await call("the score's page", "/health/metrics/overall", { token })).body as string, whole = charts(scorePage)[0];
  expect(whole.points.map((p: unknown[]) => [p[0], p[1]])).toEqual(line.map((l) => [l.date, l.score]));
  expect(whole.against).toEqual(line.map((l) => [l.date, 100]));
  expect(tabPage).toContain(`>${Math.round(line.at(-1)!.score)} out of 100</a>`);
  expect(charts(tabPage)[0].points).toEqual(whole.points.slice(-90));
  const moved = Math.round(line.at(-1)!.score) - Math.round(line.find((l) => l.date === iso(30))!.score);
  expect(tabPage).toContain(moved > 0 ? `<span class="good">up ${moved} in a month` : moved < 0 ? `<span class="bad">down ${-moved} in a month` : "same as a month ago");
  // where the missing points are: the most first, and green only when there are none to gain
  const parts = [...tabPage.split('<ul class="parts">')[1].split("</ul>")[0].matchAll(/<(?:a[^>]*|span)>([^<]+)<\/(?:a|span)><b( class="good")?>([\d.]+) of (\d+)<\/b><small>([^<]+)</g)].map((m) => ({ name: m[1], full: !!m[2], lost: Number(m[4]) - Number(m[3]), of: Number(m[4]), says: m[5] }));
  expect(parts.map((p) => p.name).sort()).toEqual(["exercise", "resting hr", "sleep", "sleep timing", "steps", "vo2max"]);
  expect(parts[0]).toMatchObject({ name: "vo2max", of: 46, full: false });
  expect(parts[0].says).toContain("51.7 on ");
  expect(parts.map((p) => p.lost)).toEqual([...parts.map((p) => p.lost)].sort((a, b) => b - a));
  for (const p of parts) expect(p.full).toBe(p.lost === 0);
  expect(parts.find((p) => p.name === "sleep")).toMatchObject({ full: true });
  expect(scorePage).toContain('href="https://arxiv.org/abs/2611.08568"'); // where the sums come from, on the page itself
  // no list, and the search is above everything; a search still finds the days
  expect(tabPage).not.toContain('<div class="rows">');
  expect(tabPage.indexOf('<form class="search"')).toBeLessThan(tabPage.indexOf('class="view overall"'));
  const foundDays = (await call("search health by month", `/health?q=${iso(20).slice(0, 7)}`, { token })).body + (await call("search health by this month", `/health?q=${iso(0).slice(0, 7)}`, { token })).body;
  // a found day reads as its big picture from the same verdicts (at most two, bad first)
  const logRow = (date: string) => foundDays.split("</li>").find((li) => li.includes(`href="/health/${rows.find((r) => r.date === date).id}"`))!;
  expect(logRow(iso(0))).toContain('<small class="aside words"><span class="good">well recovered</span><span class="good">slept well</span></small>'); // body battery high, a good night by garmin; today's steps aren't judged
  expect(logRow(iso(20))).toContain('<span class="good">well recovered</span><span class="good">slept well</span>'); // two at most
  writeFileSync(join(artifacts, "page-health.html"), standalone(tabPage));
  // the full page: the value and its verdict, then the chart (streams at 1d / 3d, then every day, your usual as dashed lines)
  const hrPage = (await call("resting hr page", "/health/metrics/resting_hr", { token })).body as string;
  const heart = charts(hrPage)[0];
  expect(heart.streams.map((s: any) => s.date)).toEqual([iso(2), iso(1), iso(0)]);
  expect(heart.points).toHaveLength(HISTORY);
  expect(heart.usual[0]).toBeLessThan(heart.usual[1]);
  for (const r of ["1d", "3d", "10d", "1m", "3m", "1y", "all"]) expect(hrPage).toContain(`>${r}</button>`);
  expect(hrPage).toMatch(/<p class="verdict"><span class="(good)?">46 bpm<\/span> <span class="(good)?">(usual|lower than usual)<\/span><\/p>/);
  expect(hrPage).not.toContain("your usual is"); // no narration
  writeFileSync(join(artifacts, "page-health-heart.html"), standalone(hrPage));
  const hist = (await call("metric page", "/health/metrics/hrv_ms", { token })).body as string;
  const full = charts(hist)[0];
  expect(full.points[0][0]).toBe(iso(HISTORY));
  expect(full.base).toBe("/health/");
  expect(full.usual).toBeUndefined(); // judged by garmin's status, so no band of your own
  expect(hist).toContain('<p class="verdict"><span class="good">');
  expect(hist).not.toContain("best week"); // the chart shows it; no words for it
  const stepsPage = (await call("steps page", "/health/metrics/steps", { token })).body as string;
  expect(stepsPage).not.toContain(">1d</button>"); // no stream, no 1d / 3d
  writeFileSync(join(artifacts, "page-health-metric.html"), standalone(hist));
  expect((await call("unknown metric", "/health/metrics/nope", { token })).status).toBe(404);
  // a tab that stopped syncing a month ago has no "today": its newest day reads as its date, and a tally isn't "so far"
  const stale = { label: "stale", about: "stopped syncing", title: "date", sort: "date", fields: [{ name: "date", type: "date", required: true },
    { name: "pulse", type: "int", unit: "bpm" }, { name: "walks", type: "int" }],
    views: [{ kind: "metrics", label: "old", metrics: [{ field: "pulse", better: "lower" }, { field: "walks", better: "higher", finished: true }] }] };
  expect((await send(agent, "/api/_tabs/stale", stale, "PUT")).status).toBe(201);
  for (let n = 30; n < 50; n++) await send(agent, "/api/stale", { date: iso(n), pulse: 50 + (n % 3), walks: 1000 + n });
  const stalePage = (await call("stale tab page", "/stale", { token })).body as string;
  const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][new Date(iso(30)).getUTCMonth()];
  expect(stalePage).not.toContain("<span>today</span>");
  expect(stalePage).not.toContain("so far");
  expect(stalePage).toContain(`<span>${month} ${new Date(iso(30)).getUTCDate()}</span>`);
  for (const r of (await call("stale rows", "/api/stale?limit=100", { token: agent })).body.rows) await call("delete a stale row", `/api/stale/${r.id}`, { method: "DELETE", token: agent });
  expect((await call("drop the stale tab", "/api/_tabs/stale", { method: "DELETE", token: agent })).status).toBe(200);

  // a watch left in a drawer for 12 days: those days have no score, with no line drawn across; and the best there is reads 100
  const gauge = { label: "gauge", about: "a watch left in a drawer", title: "date", sort: "date", hidden: true, list: false, fields: [{ name: "date", type: "date", required: true },
    ...["intensity_min", "steps", "sleep_min", "resting_hr"].map((name) => ({ name, type: "int" })), { name: "vo2max", type: "number" }, { name: "bedtime", type: "datetime" }, { name: "wake_time", type: "datetime" }], views: [{ kind: "overall" }] };
  expect((await send(agent, "/api/_tabs/gauge", { ...gauge, fields: gauge.fields.filter((f) => f.name !== "steps") }, "PUT")).body.error).toContain("this tab has no steps");
  expect((await send(agent, "/api/_tabs/gauge", gauge, "PUT")).status).toBe(201);
  const worn: any[] = [];
  for (let n = 0; n < 130; n++) if (n < 20 || n > 31) worn.push({ date: iso(n), intensity_min: 80, steps: 11000, sleep_min: 440 + (n % 9), resting_hr: 50, bedtime: `${iso(n)}T00:${10 + (n % 20)}`, wake_time: `${iso(n)}T07:40`, ...(n === 129 ? { vo2max: 72 } : {}) });
  for (const w of worn) await send(agent, "/api/gauge", w);
  const drawn = charts((await call("gauge, the score", "/gauge/metrics/overall", { token })).body)[0].points.map((p: unknown[]) => [p[0], p[1]]);
  expect(drawn).toEqual(scoreByHand(worn, iso(0)).map((l) => [l.date, l.score]));
  expect(drawn.every(([, y]: [string, number]) => y === 100)).toBe(true);
  expect(drawn.some(([d]: [string]) => d >= iso(31) && d <= iso(20))).toBe(false);
  expect(drawn.length).toBeGreaterThan(70);
}, 240_000);

test("garmin's activities and the agent's sessions are one log: merged both ways, garmin's measurements, the agent's words", async () => {
  const token = await me(), agent = await dots();
  const all = async () => {
    const rows: any[] = [];
    for (let o = 0; o !== null;) { const p = (await call("training rows", `/api/training?limit=1000&offset=${o}`, { token: agent })).body; rows.push(...p.rows); o = p.next_offset; }
    return rows;
  };
  let rows = await all();
  const by = (id: number) => rows.find((r) => r.garmin_id === id);
  // every activity once, although the recent checks and the backfill pages listed many of them more than once
  const ids = rows.map((r) => r.garmin_id).filter((x) => x !== undefined);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.length).toBe(garmin.activities.length);
  // the agent first, timed: its 18:00 chest day and garmin's 18:20 strength are one row; garmin's start and heart rate, the agent's words
  const chest = by(9008);
  expect(chest).toMatchObject({ at: `${day(-20)}T18:20-08:00`, title: "chest", type: "strength", focus: "chest, arms", duration_min: 58, avg_hr: 110, training_effect: "aerobic base" });
  expect(chest.lifts).toContain("tricep pushdown");
  // the agent's own measurement yields to the watch's (5.2 km by hand, 5.04 measured); what you told the watch sits beside the agent's rpe
  expect(by(9002)).toMatchObject({ title: "easy run", focus: "legs", distance_km: 5.04, duration_min: 31, watch_rpe: 5, watch_feel: "normal",
    stamina_start: 97, stamina_end: 61, fastest_5k_s: 1702, hr_zone_1_min: 5, hr_zone_2_min: 16, intensity_min: 26 });
  // an old row with only a date matches on the day, and takes garmin's time
  expect(by(9003)).toMatchObject({ title: "tempo run", rpe: 7, distance_km: 7.5, at: `${day(-3)}T18:00-08:00` });
  // the agent's "walk" at 09:30 pairs with the 09:53 hike, the closer start; its type stays the agent's; the 08:00 hike is a row of its own
  expect(by(9006)).toMatchObject({ title: "walk with friends", type: "other", garmin_type: "hiking", elevation_m: 963, notes: "knee felt fine" });
  expect(by(9005)).toMatchObject({ title: "mariposa county hiking", type: "hike" });
  // 3.5 hours apart is two sessions: the 21:30 strength didn't take the agent's 18:00 chest day
  expect(by(9007).title).toBe("strength");
  expect(rows.find((r) => r.at === `${day(-13)}T18:00-08:00`).garmin_id).toBeUndefined();
  // garmin alone: its type mapped to the tab's, its name as the title
  expect(by(9004)).toMatchObject({ type: "run", title: "menlo park running", updated_by: "garmin" });
  expect(by(9009).type).toBe("swim");
  expect(by(9010).type).toBe("football"); // garmin says soccer
  // the agent alone: a legs day with no activity that day stays as it was
  expect(rows.find((r) => r.title === "legs").garmin_id).toBeUndefined();

  // garmin first: the watch synced the strength session, then the agent logs it an hour later; one row, garmin's duration and start
  const logged = await send(agent, "/api/training", { at: `${day(-5)}T19:05-08:00`, type: "strength", title: "back", focus: "back", lifts: "pull up: bwx10, bwx8", duration_min: 50, rpe: 8 });
  expect(logged.status).toBe(200);
  expect(logged.body.merged).toBe("garmin");
  expect(logged.body.row).toMatchObject({ id: by(9001).id, garmin_id: 9001, title: "back", duration_min: 65, at: `${day(-5)}T18:00-08:00`, rpe: 8, watch_rpe: 7, watch_feel: "strong" });
  // a second session that evening is its own row: the garmin row already has the agent's words
  expect((await send(agent, "/api/training", { at: `${day(-5)}T20:30-08:00`, type: "run", title: "shakeout", duration_min: 15 })).status).toBe(201);
  // a session needs its time now
  expect((await send(agent, "/api/training", { at: day(-1), type: "run" })).body.error).toBe('"at" needs a date and time with its offset, like 2026-11-18T09:30-08:00');

  // weigh-ins: one on a day the agent logged nothing, and yesterday's hand-logged 69.4 becomes the scale's 69.8 at 07:30
  const body = (await call("body rows", "/api/body?limit=100", { token: agent })).body.rows;
  expect(body.find((r: any) => r.garmin_id === 501)).toMatchObject({ at: `${day(-20)}T07:30-08:00`, bodyweight_kg: 70.1, bodyfat_percentage: 15.2 });
  expect(body.find((r: any) => r.garmin_id === 502)).toMatchObject({ at: `${day(-1)}T07:30-08:00`, bodyweight_kg: 69.8 });
  expect(body.filter((r: any) => r.at.startsWith(day(-1)))).toHaveLength(1);

  // deleted in garmin: the run only garmin knew goes; the chest day the agent wrote to stays, unlinked, with its numbers
  const gone = by(9004).id;
  for (const id of [9004, 9008]) garmin.activities.splice(garmin.activities.findIndex((a) => a.list.activityId === id), 1);
  const HOUR = 3_600_000, at = Math.floor(Date.now() / HOUR / 3) * 3 * HOUR + 17 * 60_000 + 33 * HOUR; // an hour that checks recent days
  const r = await fetch(`http://localhost:${port}/cdn-cgi/local/scheduled?${new URLSearchParams({ cron: "17 * * * *", time: String(at), format: "json" })}`);
  expect(r.status).toBe(200);
  rows = await all();
  expect(rows.find((x) => x.id === gone)).toBeUndefined();
  const kept = rows.find((x) => x.id === chest.id);
  expect(kept.garmin_id).toBeUndefined();
  expect(kept).toMatchObject({ title: "chest", avg_hr: 110 });
  writeFileSync(join(artifacts, "training-merged.json"), JSON.stringify(rows.filter((x) => x.at >= day(-41)).sort((a, b) => (a.at < b.at ? 1 : -1)), null, 1));
  // the runs' files, on a cron of their own: one a time, newest first, until every run is settled
  const TRACKS = "24,39,54 * * * *";
  for (const f of ["cloudflare.config.ts", "src/index.ts"]) expect(await Bun.file(join(import.meta.dir, "..", f)).text()).toContain(`"${TRACKS}"`);
  const files = () => garmin.calls.filter((c) => c.includes("/download-service/"));
  for (let i = 0, asked = -1; asked !== garmin.calls.length; i++) {
    asked = garmin.calls.length;
    const t = await fetch(`http://localhost:${port}/cdn-cgi/local/scheduled?${new URLSearchParams({ cron: TRACKS, time: String(Date.now() + i * HOUR), format: "json" })}`);
    expect(t.status).toBe(200);
    expect(garmin.calls.length - asked).toBeLessThanOrEqual(2); // the token and one file
  }
  const garminRuns = rows.filter((x) => x.type === "run" && x.garmin_id);
  expect(files()).toHaveLength(garminRuns.length + 1); // each once, and the one that failed once more: a broken or missing file isn't asked for forever
  expect(files()[0]).toEndWith("/9002");
  const track = async (id: number) => (await call("a run's track", `/api/training/${by(id).id}/series`, { token: agent })).body.series;
  for (const id of [NO_FILE, BROKEN]) expect(await track(id)).toEqual({});
  expect((await track(LATE)).track.length).toBeGreaterThan(100);
  const { track: easy } = await track(9002);
  // 5.04 km: 6:00, 5:00 and three at 6:12, and 40 m; the 40 seconds paused aren't in it
  const took = Math.ceil(660 + 3.04 * 372);
  expect(easy[0]).toEqual([0, 150, 0, 20, 40.785, -73.96]);
  expect(easy.at(-1).slice(0, 3)).toEqual([took, 150, 5040]);
  expect(easy).toHaveLength(Math.ceil(took / 10) + 1);
  const runPage = await call("garmin run page", `/training/${by(9002).id}`, { token });
  expect(runPage.status).toBe(200);
  const kms = runPage.body.split('<span class="pill">kilometres</span>')[1].split("</section>")[0];
  expect([...kms.matchAll(/<dt>([^<]+)<\/dt><dd>([^<]+?) ?<small>(\d+) bpm/g)].map((m: string[]) => [m[1], m[2], m[3]])).toEqual([["1", "6:00 /km", "150"], ["2", "5:00 /km", "150"], ["3", "6:12 /km", "150"], ["4", "6:12 /km", "150"], ["5", "6:12 /km", "150"]]); // the 40 m left over is too short to have a pace
  for (const h of ["pace", "heart rate", "height", "route"]) expect(runPage.body.split(`<h2>${h}</h2>`)[1].split("</section>")[0].match(/<polyline /g)).toHaveLength(1);
  const treadmill = (await call("treadmill run page", `/training/${by(9003).id}`, { token })).body as string;
  expect(treadmill).toContain("<dt>last 500 m</dt><dd>6:12 /km"); // 7.5 km
  expect(treadmill).toContain("<h2>pace</h2>"); expect(treadmill).not.toContain("<h2>route</h2>");
  expect((await call("a run with no file", `/training/${by(NO_FILE).id}`, { token })).body).not.toContain("<h2>pace</h2>");
  // the day it was on: garmin says "activity" moved his battery, the training log says it was this run
  const dayOfRun = (await call("health rows", `/api/health?q=${day(-2)}`, { token: agent })).body.rows.find((x: any) => x.date === day(-2));
  expect((await call("the run's day", `/health/${dayOfRun.id}`, { token })).body).toContain(`<dt>7:11am <a href="/training/${by(9002).id}">run</a></dt><dd>−9</dd>`);
  expect(runPage.body).toContain("avg hr");
  writeFileSync(join(artifacts, "page-training-run.html"), runPage.body);
  writeFileSync(join(artifacts, "page-training-garmin.html"), standalone((await call("training page", "/training", { token })).body));
}, 60_000);

test("training opens on what an agent needs, and /_views gives it the same numbers: load, the run limit, weeks, records", async () => {
  const token = await me(), agent = await dots();
  // a session the agent logged with no time and no watch: it still happened
  expect((await send(agent, "/api/training", { at: `${day(-1)}T19:30-08:00`, type: "climb", title: "bouldering" })).status).toBe(201);
  const views = (await call("training views", "/api/training/_views", { token: agent })).body.views;
  const view = (kind: string) => views.find((v: any) => v.kind === kind);
  writeFileSync(join(artifacts, "training-views.json"), JSON.stringify(views, null, 1));
  // load: the last 7 days (strength 85 + runs 55 and 41) against your own past weeks, mostly one or two easy runs
  expect(view("load")).toMatchObject({ last_7_days: 181, verdict: "higher than usual" });
  expect(view("load").weeks).toHaveLength(12);
  // the run limit: the longest run of the last 30 days and the next one's limit; 7.5 km went 21% past the 6.2 before it,
  // while 6.2 (8.8% past 5.7) and 5.7 (9.6% past 5.2) stayed just under 10%
  expect(view("limit")).toMatchObject({ label: "run limit", days: 30, over_percent: 10, longest: { value: 7.5, on: day(-3) }, next_under: 8.25 });
  expect(view("limit").over_the_limit).toEqual([{ value: 7.5, on: day(-3), id: expect.any(Number), longest_before: 6.2, percent_over: 21 }]);
  // weeks: per sport, 7-day weeks; this week's running is the two garmin runs plus the agent's shakeout (no watch)
  const run = view("weeks").sports.run;
  expect(run.duration_min.at(-1)).toBe(31 + 42 + 15);
  expect(run.distance_km.at(-1)).toBe(12.54);
  expect(view("weeks").zones_last_28_days.hr_zone_2_min).toBeGreaterThan(0);
  expect(view("weeks").sports.climb.sessions.at(-1)).toBe(1);
  expect(view("weeks").sports.climb.duration_min.at(-1)).toBe(0);
  // records: best ever next to the best of the last 90 days
  const record = (label: string) => view("records").records.find((r: any) => r.label === label);
  expect(record("fastest 5 km")).toMatchObject({ best_ever: { value: 1615, shown: "26:55", on: day(-95) }, best_last_90_days: { value: 1702, shown: "28:22" } });
  expect(record("longest run")).toMatchObject({ best_ever: { value: 21.1, on: day(-150) }, best_last_90_days: { value: 7.5 } });
  expect(record("fastest 10 km")).toMatchObject({ best_ever: { shown: "58:20" }, best_last_90_days: null });
  expect(record("most climbing").best_ever).toEqual(record("most climbing").best_last_90_days);
  expect(record("longest ride")).toBeUndefined(); // never ridden: no record

  // load, the run limit, weeks and records are the agent's (page: false): off the page, which opens on the year and the sports; drawn, they'd show exactly those numbers (the same computation)
  const shown = (await call("training page", "/training", { token })).body as string;
  for (const label of ["load", "run limit", "weeks", "records"]) expect(shown).not.toContain(`<span class="pill">${label}</span>`);
  for (const label of ["strength", "run"]) expect(shown).toContain(`<span class="pill">${label}</span>`);
  expect(view("sports").sports.find((s: any) => s.sport === "run").numbers.map((n: any) => n.name)).toEqual(["distance", "pace", "fastest 5k"]);
  expect(view("year")).toMatchObject({ last: day(-1), days_since_last: 1 });
  expect(view("load").on_page).toBe(false);
  expect(view("records").on_page).toBe(false);
  const { slug: _s, position: _p, ...def } = (await call("training schema", "/api/_tabs/training", { token })).body.tab;
  expect((await send(token, "/api/_tabs/training", { ...def, views: def.views.map(({ page: _x, ...v }: any) => v) }, "PUT")).status).toBe(200);
  const page = (await call("training page, every view drawn", "/training", { token })).body as string;
  expect((await send(token, "/api/_tabs/training", def, "PUT")).status).toBe(200);
  const block = (label: string) => page.split(`<span class="pill">${label}</span></h2>`)[1].split("</section>")[0];
  expect(block("load")).toContain('<span class="name">7 days</span><span class="val">181</span><span class="why"><span>higher than usual</span>');
  expect(block("run limit")).toContain('<span class="name">next under</span><span class="val">8.3 km</span>');
  expect(block("run limit")).toContain('<span class="val bad">7.5 km</span><span class="why"><span class="bad">21% past the longest before it, 6.2 km</span>');
  expect(block("weeks")).toContain('<span class="name">run</span><span class="val">1h 28m</span><span class="why"><span>12.5 km</span><span>7 days</span>');
  expect(block("weeks")).toContain('<span class="name">climb</span><span class="val">no time logged</span>');
  expect(block("records")).toContain('<span class="name">fastest 5 km</span><span class="val">28:22</span>');
  expect(block("records")).toContain("<span>best 26:55");
  expect(block("records")).toContain('<span class="name">most climbing</span><span class="val good">963 m</span>');
  writeFileSync(join(artifacts, "page-training-views.html"), standalone(page));

  // health: the agent reads the page's verdicts instead of redoing the maths over raw rows
  const health = (await call("health views", "/api/health/_views", { token: agent })).body.views;
  const healthPage = (await call("health page again", "/health", { token })).body as string;
  const all = health.flatMap((v: any) => (v.kind === "metrics" && v.label !== "body" ? v.metrics : []));
  expect(healthPage).toContain(`>${health[0].score} out of 100</a>`);
  expect(health[0]).toMatchObject({ kind: "overall", score: expect.any(Number), out_of: 100, change_in_a_month: expect.any(Number) });
  expect(health[0].parts[0]).toMatchObject({ name: "vo2max", field: "vo2max", value: 51.7, of: expect.closeTo(46.4, 0), points: expect.any(Number), says: expect.stringContaining("full points: 70") });
  expect(all.find((m: any) => m.field === "sleep_score")).toMatchObject({ value: 84, shown: "84", verdict: "good" });
  for (const m of all) expect(healthPage).toContain(`href="/health/metrics/${m.field}"><span class="name">${m.name}</span><span class="val${m.tone ? ` ${m.tone}` : ""}">${m.shown}</span>`);
  writeFileSync(join(artifacts, "health-views.json"), JSON.stringify(health, null, 1));

  // a run's page: garmin's numbers under headings, seconds as times, the link to garmin kept out of sight
  const rows = (await call("runs", "/api/training?q=easy%20run", { token: agent })).body.rows;
  const runPage = (await call("run page", `/training/${rows[0].id}`, { token })).body as string;
  for (const s of ["effort", "pace", "zones"]) expect(runPage).toContain(`<h2><span class="pill">${s}</span></h2>`);
  expect(runPage).toContain("<dt>fastest 5k</dt><dd>28:22</dd>");
  expect(runPage).toContain("<dt>training load</dt><dd>41</dd>");
  expect(runPage).not.toContain("garmin id");
  expect(rows[0].garmin_id).toBe(9002); // still in the api
  writeFileSync(join(artifacts, "page-training-run.html"), runPage);
  expect((await call("views of an unknown tab", "/api/nope/_views", { token: agent })).status).toBe(404);
});

test("people link to companies, events and each other by name, and their page is a map with the groups in it", async () => {
  const token = await me(), agent = await instinct();
  const count = async (tab: string) => (await call(`count ${tab}`, `/api/${tab}?limit=1000`, { token })).body.rows.length;
  // the seeds already made their companies and event: a name with no row creates it
  expect(await count("companies")).toBe(2);
  expect((await call("seeded event", "/api/events", { token })).body.rows.map((r: any) => r.name)).toEqual(["space week"]);

  // names match ignoring case and are stored as the row's own title; a new name makes its row; nobody knows themself
  const gil = await send(agent, "/api/people", { name: "Gil Graph", company: "example labs", met_where: "Space Week", referred_by: "ben sample", knows: ["Ada Example", "Hal New", "gil graph", "ada example"] });
  expect(gil.status).toBe(201);
  expect(gil.body.row).toMatchObject({ company: "Example Labs", met_where: "space week", referred_by: "Ben Sample", knows: ["Ada Example", "Hal New"] });
  expect(await count("companies")).toBe(2);
  const hal = (await call("hal was made", "/api/people?q=Hal%20New", { token })).body.rows.filter((r: any) => r.name === "Hal New");
  expect(hal.length).toBe(1); // the search also finds gil, who knows hal
  expect(hal[0].updated_by).toBe("service:instinct-client-id");

  // one title means one row: a second "example labs" is refused, so is a person with someone else's name
  const dupe = await send(agent, "/api/companies", { name: "EXAMPLE LABS" });
  expect(dupe.status).toBe(409);
  expect(dupe.body.error).toContain('already has "Example Labs"');
  expect((await send(agent, "/api/people", { name: "hal new" })).status).toBe(409);
  for (const [body, why] of [[{ knows: 5 }, "must be a list of titles"], [{ company: ["a", "b"] }, "must be the title of a row in companies"]] as const) {
    const r = await send(agent, `/api/people/${gil.body.row.id}`, body, "PATCH");
    expect(r.status).toBe(400);
    expect(r.body.error).toContain(why);
  }
  expect((await send(token, "/api/_tabs/scratch", { label: "scratch", about: "", fields: [{ name: "name", type: "text" }, { name: "boss", type: "ref", to: "nowhere" }] }, "PUT")).body.error).toContain('no tab "nowhere"');

  // a rename rewrites every link to it, in single refs and in lists
  const labs = (await call("labs", "/api/companies?q=Example%20Labs", { token })).body.rows[0];
  expect((await send(agent, `/api/companies/${labs.id}`, { name: "Example Orbital", about: "small satellites" }, "PATCH")).status).toBe(200);
  const ada = (await call("ada", "/api/people?q=Ada%20Example", { token })).body.rows.find((r: any) => r.name === "Ada Example");
  expect((await send(agent, `/api/people/${ada.id}`, { name: "Ada Lovelace" }, "PATCH")).body.row.company).toBe("Example Orbital");
  expect((await call("gil after renames", `/api/people/${gil.body.row.id}`, { token })).body.row).toMatchObject({ company: "Example Orbital", knows: ["Ada Lovelace", "Hal New"] });

  // a row something links to stays until the links go
  const kept = await call("delete a linked company", `/api/companies/${labs.id}`, { method: "DELETE", token: agent });
  expect(kept.status).toBe(409);
  expect(kept.body.error).toContain("people.company (2 rows)");
  const unused = await send(agent, "/api/companies", { name: "Nobody Works Here" });
  expect((await call("delete an unlinked company", `/api/companies/${unused.body.row.id}`, { method: "DELETE", token: agent })).status).toBe(200);

  // the graph, as an agent reads it: every person, company and event a node, every link an edge
  const views = (await call("people views", "/api/people/_views", { token: agent })).body.views;
  expect(views.map((v: any) => [v.kind, v.label, v.on_page])).toEqual([["graph", "connections", true]]);
  const g = views[0], name = new Map(g.nodes.map((n: any) => [n.id, n.label]));
  expect(g.tabs.map((t: any) => t.slug)).toEqual(["people", "companies", "events"]);
  const edges = g.edges.map((e: any) => `${name.get(e.from)} -${e.field}-> ${name.get(e.to)}`).sort();
  expect(edges).toEqual([
    "Ada Lovelace -company-> Example Orbital", "Ada Lovelace -met_where-> space week", "Ben Sample -company-> Sample VC",
    "Gil Graph -company-> Example Orbital", "Gil Graph -knows-> Ada Lovelace", "Gil Graph -knows-> Hal New",
    "Gil Graph -met_where-> space week", "Gil Graph -referred_by-> Ben Sample",
  ]);
  expect(g.nodes.find((n: any) => n.label === "Example Orbital").data).toEqual({ about: "small satellites" });
  expect(g.nodes.find((n: any) => n.label === "Cy Placeholder")).toBeTruthy(); // nobody linked yet, still a node

  expect(g.group).toBe("group"); // what the map puts people together by

  // the page: the search, then the map, drawn by its own code, and nothing under it. what it does in a browser is the pages test
  const get = async () => (await call("people page", "/people", { token })).body as string;
  const page = await get(), drawn = (html: string) => JSON.parse(/data-graph="([^"]*)"/.exec(html)![1].replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  expect(page.indexOf('<form class="search"')).toBeLessThan(page.indexOf('<section class="view map">'));
  expect(page).toContain('<i class="sign s0"></i>people</span><span><i class="sign s1"></i>companies</span><span><i class="sign s2"></i>events');
  expect(page).not.toContain('<div class="rows">');
  expect(drawn(page)).toEqual({ tabs: g.tabs, group: g.group, nodes: g.nodes, edges: g.edges }); // what an agent reads is what is drawn
  const script = /<script src="(\/_map-[0-9a-f]{12}\.js)">/.exec(page)![1];
  expect((await call("the map's own code", script, { token })).status).toBe(200);
  // a group nobody defined anywhere: the agent just writes it, and the map gets it
  await send(await dots(), "/api/people", { name: "Eve New", group: "climate" });
  expect(drawn(await get()).nodes.find((n: any) => n.label === "Eve New").data).toEqual({ group: "climate" });
  // a person's page links each name to its row
  const gilPage = (await call("gil's page", `/people/${gil.body.row.id}`, { token })).body as string;
  expect(gilPage).toContain('<a href="/companies?q=Example%20Orbital">Example Orbital</a>');
  expect(gilPage).toContain('<a href="/people?q=Ada%20Lovelace">Ada Lovelace</a>, <a href="/people?q=Hal%20New">Hal New</a>');
  writeFileSync(join(artifacts, "page-people.html"), standalone(page));
});

test("tabs keep fixed titles; daily's and health's descriptions are live, worked out from the birthday secret; the bar has every tab, daily first, and / opens daily", async () => {
  const token = await me();
  await findHere();
  const home = (await call("the first page", "/", { token })).body as string;
  // every tab that isn't hidden, in this order on every page: your days first, then the body, then everyone else
  const order = ["daily", "training", "health", "people", "predictions", "recommendations"];
  expect(bar(home)).toEqual(order.map((slug) => ({ text: slug, href: `/${slug}`, on: slug === "daily" })));
  for (const path of ["/people", "/coaches/forecaster", "/agents", "/companies"]) expect(bar((await call(`bar on ${path}`, path, { token })).body as string)).toEqual(order.map((slug) => ({ text: slug, href: `/${slug}`, on: path === `/${slug}` })));
  // / is daily itself, not a list of links and not a redirect
  expect(home).toContain('<a class="on" href="/daily" aria-current="page">daily</a>');
  expect(home).toContain('id="day-data"');
  for (const old of ["/forecasts", "/reccos", "/obsessions"]) expect((await call(`old path ${old}`, old, { token })).status).toBe(404); // renamed, no alias
  // the agents read the live ones in GET /api; the definition keeps what was written and says it's live
  const tabs = Object.fromEntries((await call("api names", "/api", { token: await instinct() })).body.tabs.map((t: any) => [t.slug, t]));
  expect(tabs.daily).toMatchObject({ label: "daily", about: feltLeft() });
  expect(tabs.health).toMatchObject({ label: "health", about: weeksLeft() });
  expect(tabs.training).toMatchObject({ label: "training", about: "entropy" });
  expect((await call("daily definition", "/api/_tabs/daily", { token })).body.tab).toMatchObject({ label: "daily", live: "felt_time_left" });
  writeFileSync(join(artifacts, "page-home.html"), home);
  expect((await send(token, "/api/_tabs/scratch2", { label: "x", about: "", live: "years_left", fields: [{ name: "a", type: "text" }] }, "PUT")).body.error).toContain('"live" must be one of weeks_left, felt_time_left');
});

test("daily: the day, four weeks and the visions each carry what they draw as data, with everything it feeds; a new title goes along the links; the agent reads the same numbers", async () => {
  const token = await me(), agent = await instinct();
  const add = async (row: Record<string, unknown>) => {
    const r = await send(agent, "/api/daily", row);
    if (r.status >= 300) throw new Error(JSON.stringify(r.body));
    return r.body.row;
  };
  // the visions, in the order they were written
  for (const title of ["ironmans", "triathlons", "founding a decacorn"]) await add({ title, level: "life" });
  // last week: a goal never closed, so it's carried into this one
  await add({ title: "learn flip turns", level: "week", start: day(-11), end: day(-5), status: "open", serves: "triathlons" });
  await add({ title: "pool, flip turns", level: "day", start: day(-9), block: "morning", serves: "learn flip turns", status: "dropped", result: "pool closed" });
  // this week, started on a monday by the agent: the bottleneck, what attacks it, the rest
  await add({ title: "no protected deep work time", level: "week", start: day(-4), end: day(2), serves: "founding a decacorn", bottleneck: "yes", status: "open", why: "the prototype only moved on days with three clear hours" });
  await add({ title: "two 3-hour mornings on the prototype", level: "week", start: day(-4), end: day(2), serves: "no protected deep work time", status: "open", description: "[x] auth flow\n[ ] billing stub" });
  await add({ title: "4 zone 2 runs", level: "week", start: day(-4), end: day(2), serves: "triathlons", status: "open" });
  await add({ title: "finish chapter 3", level: "week", start: day(-4), end: day(2), status: "open", description: "induction is the sticking point" });
  await add({ title: "zone 2 run", level: "day", start: day(-3), block: "morning", serves: "4 zone 2 runs", status: "dropped", result: "slept through it" });
  await add({ title: "renew passport", level: "day", start: day(-2), block: "afternoon", status: "open", why: "expires in march" });
  // today, in blocks; one with a calendar time
  const proto = await add({ title: "prototype: auth flow", level: "day", start: `${day(0)}T08:00-08:00`, end: `${day(0)}T11:00-08:00`, block: "morning",
    serves: "two 3-hour mornings on the prototype", status: "partly", description: "sign in by email link, no passwords.\n[x] magic link login\n[x] session cookie\n[ ] logout",
    done_when: "a new user signs in and out on staging", links: "https://example.com/pr/12\nnot a link", result: "login works, logout left" });
  await add({ title: "zone 2 run", level: "day", start: day(0), block: "morning", serves: "4 zone 2 runs", status: "done", result: "62 minutes, steady" });
  await add({ title: "chapter 3, exercises", level: "day", start: day(0), block: "afternoon", serves: "finish chapter 3", status: "partly", result: "stuck on the third" });
  await add({ title: "groceries", level: "day", start: day(0), block: "evening", status: "open", description: "oats, bananas" });
  expect((await send(agent, "/api/daily", { title: "x", level: "day", block: "midday" })).body.error).toStartWith('"block" must be one of: morning, afternoon, evening, night');
  // a horizons view needs its fields
  expect((await send(token, "/api/_tabs/scratch3", { label: "x", about: "", fields: [{ name: "title", type: "text" }], views: [{ kind: "horizons" }] }, "PUT")).body.error).toContain("needs the fields level, start, end, block, status, serves, result, bottleneck");

  const model = (html: string) => JSON.parse(html.split('<script type="application/json" id="day-data">')[1].split("</script>")[0]);

  // today: the switch, then the arrows at both ends with the bottleneck and the calendar between them; the rest is the page's data,
  // drawn by its own code (what it does with them is the next test)
  const today = (await call("daily today", "/daily", { token })).body as string;
  expect(today).toContain('<a class="on" href="/daily" aria-current="page">daily</a><a class="" href="/daily/week">weekly</a><a class="" href="/daily/visions">visions</a>');
  expect(today).toContain(`<div class="topline"><a class="arrow" href="/daily/${day(-1)}" aria-label="earlier">‹</a><div><div class="at"><b class="here">today</b><a class="bottleneck" href="/daily/week#no-protected-deep-work-time"><span>bottleneck</span> no protected deep work time</a></div><p class="acts"><a href="/daily/${day(0)}?calendar=week&amp;from=${day(0)}">calendar</a></p></div><a class="arrow" href="/daily/${day(1)}" aria-label="later">›</a></div>`);
  const of = (m: any, level: string) => m.items.filter((t: any) => t.level === level).map((t: any) => t.title);
  expect(model(today)).toMatchObject({ slug: "daily", page: "day", date: day(0), today: day(0), now: { start: day(-4), end: day(2) } });
  expect(model(today).items.filter((t: any) => t.level === "day" && t.start.slice(0, 10) === day(0)).map((t: any) => t.title).sort()).toEqual(["chapter 3, exercises", "groceries", "prototype: auth flow", "zone 2 run"]);
  // its week's goals, and the visions they reach: one through the bottleneck it attacks
  expect(of(model(today), "week")).toEqual(expect.arrayContaining(["no protected deep work time", "two 3-hour mornings on the prototype", "4 zone 2 runs", "finish chapter 3"]));
  expect(of(model(today), "life").sort()).toEqual(["founding a decacorn", "triathlons"]);
  const script = /<script src="(\/_day-[0-9a-f]{12}\.js)">/.exec(today)![1];
  expect((await call("the page's own code", script, { token })).status).toBe(200);
  // any day: its own address and a way back to today. a day in another month still brings what's carried, for today's board
  const before = (await call("daily earlier day", `/daily/${day(-3)}`, { token })).body as string;
  expect(before).toContain('<a href="/daily">today</a>');
  expect(model(before).items.map((t: any) => t.result)).toContain("slept through it");
  // only this site may write as you
  const elsewhere = await call("a write from another site", `/api/daily/${proto.id}`, { method: "PATCH", token, headers: { "content-type": "application/json", origin: "https://evil.example" }, body: '{"status":"done"}' });
  expect(elsewhere).toMatchObject({ status: 403, body: { error: "writes from another site are refused" } });
  // pages are fetched ahead when you point at their link, and a write from the page drops those copies, so none shows the day before it
  expect(today).toContain('<script type="speculationrules">{"prefetch"');
  const saved = await fetch(`http://localhost:${port}/api/daily/${proto.id}`, { method: "PATCH", headers: { "cf-access-jwt-assertion": token, "content-type": "application/json", origin: `http://localhost:${port}` }, body: JSON.stringify({ why: null }) });
  expect([saved.status, saved.headers.get("clear-site-data")]).toEqual([200, '"prefetchCache"']);

  // four weeks, this one last: each seven days from its own first goal, the empty ones before it counted back from there
  const week = (await call("daily week", "/daily/week", { token })).body as string, four = model(week);
  expect(four).toMatchObject({ page: "week", now: { start: day(-4), end: day(2) } });
  expect(four.weeks).toEqual([-25, -18, -11, -4].map((n) => ({ start: day(n), end: day(n + 6) })));
  expect(week).toContain(`aria-label="earlier">‹</a>`);
  expect(of(four, "week")).toContain("learn flip turns");
  expect(four.meetings).toBeUndefined(); // meetings belong to the day
  expect(four.items.map((t: any) => t.result)).toEqual(expect.arrayContaining(["pool closed", "slept through it"]));
  // a step back: last week is last, and there's a way back
  const last = (await call("daily last week", `/daily/week/${day(-5)}`, { token })).body as string;
  expect(model(last).weeks.at(-1)).toEqual({ start: day(-11), end: day(-5) });
  expect(last).toContain('<a href="/daily/week">this week</a>');
  // a goal starting right after a short week cuts it there, and a week with nothing planned keeps the weekday of the one before
  const soon = await add({ title: "taper", level: "week", start: day(1), end: day(4), status: "open" });
  expect(model((await call("a week started early", "/daily/week", { token })).body).now).toEqual({ start: day(-4), end: day(2) }); // inside this week's span: it's one of this week's goals
  await send(agent, `/api/daily/${soon.id}`, { start: day(3), end: day(5) }, "PATCH");
  expect(model((await call("the week after next", `/daily/week/${day(11)}`, { token })).body).weeks.slice(-3)).toEqual([{ start: day(-4), end: day(2) }, { start: day(3), end: day(9) }, { start: day(10), end: day(16) }]);
  expect((await call("taper removed", `/api/daily/${soon.id}`, { method: "DELETE", token: agent })).status).toBe(200);

  // visions: the years of a life, what's left of it, and the goals that fed each one
  const visions = (await call("daily visions", "/daily/visions", { token })).body as string;
  expect(model(visions)).toMatchObject({ page: "visions", born: 1990, last: 2066 });
  expect(visions).not.toContain("1990-01-01"); // the year is enough
  expect(visions).toContain(`<p class="left">${weeksLeft()} left, ${feltLeft()}</p>`);
  expect(of(model(visions), "life").sort()).toEqual(["founding a decacorn", "ironmans", "triathlons"]);
  expect(of(model(visions), "week")).toEqual(expect.arrayContaining(["learn flip turns", "4 zone 2 runs", "two 3-hour mornings on the prototype"]));
  expect(of(model(visions), "week")).not.toContain("finish chapter 3"); // fed nothing

  // a goal's title comes back in another week: renaming one takes only what fed that one along
  const was = await add({ title: "swim twice", level: "week", start: day(-11), end: day(-5), status: "done" }), then = await add({ title: "first swim", level: "day", start: day(-8), serves: "swim twice", status: "done" });
  const is = await add({ title: "swim twice", level: "week", start: day(-4), end: day(2), status: "done" }), later = await add({ title: "second swim", level: "day", start: day(-1), serves: "swim twice", status: "done" });
  await send(agent, `/api/daily/${is.id}`, { title: "swim three times" }, "PATCH");
  const serves = async (id: number) => (await call("what it serves", `/api/daily/${id}`, { token: agent })).body.row.serves;
  expect([await serves(then.id), await serves(later.id)]).toEqual(["swim twice", "swim three times"]);
  for (const r of [was, then, is, later]) await call("swims removed", `/api/daily/${r.id}`, { method: "DELETE", token: agent });

  // a number is still a row's own page; the agent reads the same as numbers
  expect((await call("daily row", `/daily/${proto.id}`, { token })).body).toContain("a new user signs in and out on staging");
  const views = (await call("daily views", "/api/daily/_views", { token: agent })).body.views[0];
  expect(views).toMatchObject({ kind: "horizons", today: day(0), week: { start: day(-4), end: day(2) }, bottleneck: { title: "no protected deep work time" } });
  expect(views.carried.map((r: any) => r.title).sort()).toEqual(["learn flip turns", "renew passport"]);
  expect(views.life.map((r: any) => r.title)).toEqual(["ironmans", "triathlons", "founding a decacorn"]);
  expect(views.today_items.find((r: any) => r.id === proto.id)).toMatchObject({ block: "morning", done_when: "a new user signs in and out on staging" });
  writeFileSync(join(artifacts, "page-daily-week.html"), week);
  writeFileSync(join(artifacts, "page-daily-visions.html"), visions);
});

test("his meetings come straight from his calendars: repeats, zones, all day, one invite on two calendars once; a change shows, a failing link keeps what it had", async () => {
  const token = await me(), agent = await dots();
  const ask = async (query = "", as = agent) => (await call(`meetings ${query}`, `/api/_meetings${query}`, { token: as })).body;
  await findHere();
  expect(here).toBe(-480);
  const all = await ask(`?from=${day(0)}&to=${day(4)}`), on = (d: string, list = all.meetings) => list.filter((m: any) => m.start.slice(0, 10) === d).map((m: any) => [m.title, m.start.slice(11), m.end]);
  // seven in los angeles, worked out here from the browser's own zone tables: an hour earlier by his -08:00 clock in summer
  const seven = (n: number) => { const la = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(new Date(`${day(n)}T07:00-08:00`))); return `0${7 - (la - 7)}`; };
  expect(all.meetings.find((m: any) => m.title === "standup")).toEqual({ title: "standup", start: `${day(0)}T09:30-08:00`, end: `${day(0)}T10:00-08:00`, place: "the long table by the window, second floor, past the kitchen and the stairs" });
  expect(on(day(0))).toEqual(expect.arrayContaining([["trip", "", day(2)], ["stretch call", `${seven(0)}:00-08:00`, `${day(0)}T${seven(0)}:15-08:00`]]));
  expect(on(day(1))).toEqual([["late film", "23:00-08:00", `${day(2)}T01:00-08:00`]]); // the repeat skips tomorrow
  expect(on(day(2)).map((m: any) => m[0])).toEqual(["stretch call, moved"]); // and the moved one is there once, not at seven
  expect(on(day(3))).toContainEqual(["dentist", "15:00-08:00", `${day(3)}T15:30-08:00`]);
  expect(on(day(3))).toContainEqual(["lecture", "18:00-08:00", `${day(3)}T20:00-08:00`]); // ten in singapore is the evening before
  expect(on(day(4)).filter((m: any) => m[0] === "on both")).toHaveLength(1);
  expect(JSON.stringify(all)).not.toMatch(/called off|ended long ago|old \d/);
  expect(all.calendars.map((c: any) => [c.name, c.problem, typeof c.read_at])).toEqual([["google", null, "string"], ["icloud", null, "string"], ["nus", null, "string"]]);
  expect(JSON.stringify(all)).not.toContain(".ics"); // a link is a password
  // the day's page starts with what's stored and the same instants; a month ahead works too
  const model = (html: string) => JSON.parse(html.split('<script type="application/json" id="day-data">')[1].split("</script>")[0]);
  expect(model((await call("a day with meetings", "/daily", { token })).body).meetings).toContainEqual(all.meetings.find((m: any) => m.title === "standup"));
  expect((await ask(`?from=${day(60)}&to=${day(60)}`)).meetings.map((m: any) => m.title)).toEqual(["stretch call"]);
  for (const n of [30, 90, 150]) expect((await ask(`?from=${day(n)}&to=${day(n)}`)).meetings.map((m: any) => m.start)).toEqual([`${day(n)}T${seven(n)}:00-08:00`]); // whichever side of daylight saving

  // asked again at once, the links are left alone; once due, what changed shows and the rest stays
  const before = calendars.asked.length;
  await ask(); expect(calendars.asked.length).toBe(before);
  calendars.at.standup = "09:45"; dueNow();
  const moved = await ask();
  expect(calendars.asked.length).toBe(before + 3);
  expect(moved).toMatchObject({ from: day(0), to: day(7) });
  expect(moved.meetings.filter((m: any) => m.title === "standup").map((m: any) => m.start)).toEqual([`${day(0)}T09:45-08:00`]);
  // a link that answers with a sign-in page: its meetings stay, and it says so; then it's back
  calendars.down.add("icloud"); calendars.at.standup = "09:30"; dueNow();
  const lost = await ask();
  expect(lost.calendars.find((c: any) => c.name === "icloud")).toMatchObject({ problem: "it didn't answer with a calendar", read_at: moved.calendars[1].read_at });
  expect(lost.meetings.map((m: any) => m.title)).toContain("dentist");
  expect(lost.meetings.find((m: any) => m.title === "standup").start).toBe(`${day(0)}T09:30-08:00`); // the others went on
  calendars.down.clear(); dueNow();
  expect((await ask()).calendars.map((c: any) => c.problem)).toEqual([null, null, null]);
  // read only, and dates are checked
  expect((await send(agent, "/api/_meetings", { title: "x" })).status).toBe(405);
  expect((await ask("?from=soon")).error).toContain("must be dates");
});

test("the daily, weekly and visions pages are yours to change, on a desktop and an iphone: add, drag, stretch, edit, a failed save, the planner at the same time", async () => {
  calendars.at.standup = "09:15"; dueNow(); // moved in his calendar since the last read: the page opens on 09:30 and must correct itself
  const run = Bun.spawn(["node", join(import.meta.dir, "day.ts"), `http://localhost:${port}`, await me(), await instinct(), day(0), artifacts], { stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(run.stderr).text(), run.exited]);
  if (code !== 0) throw new Error(err);
}, 180_000);

test("tabs and columns are added through the api, with no migration, and every change is logged", async () => {
  const token = await dots();
  const body = (await call("body schema", "/api/_tabs/body", { token })).body.tab;
  const { slug: _s, position: _p, ...definition } = body;
  expect((await send(token, "/api/_tabs/body", { ...definition, fields: [...definition.fields, { name: "waist_cm", type: "number", unit: "cm" }] }, "PUT")).status).toBe(200);
  expect((await send(token, "/api/body", { at: day(0), waist_cm: 78.5 })).body.row.waist_cm).toBe(78.5);
  const thoughts = { label: "thoughts", about: "things worth remembering", title: "text", sort: "at", fields: [{ name: "text", type: "text", required: true }, { name: "at", type: "datetime" }] };
  expect((await send(token, "/api/_tabs/thoughts", thoughts, "PUT")).status).toBe(201);
  expect((await send(token, "/api/thoughts", { text: "the schema is data", at: day(0) })).status).toBe(201);
  expect((await call("delete tab with rows", "/api/_tabs/thoughts", { method: "DELETE", token })).status).toBe(409);
  const bad: [unknown, string][] = [
    [{ ...thoughts, fields: [{ name: "id", type: "text" }] }, 'field name "id" is reserved'],
    [{ ...thoughts, fields: [{ name: "mood", type: "enum" }] }, 'field "mood": enum fields need "options"'],
    [{ ...thoughts, views: [{ kind: "year", field: "text", by: "text", amount: "text" }] }, 'views[0] (year): "field" must name a date field'],
    [{ ...thoughts, views: [{ kind: "line", field: "nope" }] }, 'views[0] (line): "field" must name a number field'],
    [{ ...thoughts, views: [{ kind: "weekly" }] }, "views[0]: kind must be one of year, sports, overall, line, upcoming, calibration, list"],
    [{ ...thoughts, views: [{ kind: "list", label: "now", where: { nope: "x" } }] }, 'views[0] (list): "where" must map fields to values'],
  ];
  for (const [d, message] of bad) expect((await send(token, "/api/_tabs/scratch", d, "PUT")).body.error).toStartWith(message);
  // order is data too: "after" puts a tab right after another in the bar
  const health = (await Bun.file(join(import.meta.dir, "fixtures", "tabs.json")).json()).health;
  expect((await send(token, "/api/_tabs/health", { ...health, after: "people" }, "PUT")).status).toBe(200);
  expect(bar((await call("bar after reorder", "/", { token: await me() })).body as string).map((l) => l.text)).toEqual(["daily", "training", "people", "health", "predictions", "recommendations", "thoughts"]); // and the new tab has its place
  expect((await send(token, "/api/_tabs/health", { ...health, after: "nope" }, "PUT")).body.error).toBe('"after" must be the slug of another tab');
  const log = (await call("schema log", "/api/_log", { token })).body.changes;
  expect(log.slice(0, 3).map((c: any) => [c.tab, c.before === null ? "created" : "changed", c.by])).toEqual([
    ["health", "changed", "service:dots-client-id"], ["thoughts", "created", "service:dots-client-id"], ["body", "changed", "service:dots-client-id"],
  ]);
});

test("the pages are read-only: no forms, no write routes", async () => {
  const token = await me();
  for (const path of ["/", "/training", "/people", "/predictions"]) {
    const page = (await call(`page ${path}`, path, { token })).body as string;
    expect(page).not.toContain("<form method=\"post\"");
    expect(page).not.toContain("_edit");
  }
  for (const path of ["/training/_new", "/training/1/_edit", "/training/_schema", "/_new"]) {
    expect((await call(`no form at ${path}`, path, { token })).status).toBe(404);
    expect((await call(`no post at ${path}`, path, { method: "POST", token, headers: { origin: `http://localhost:${port}` }, body: "x=1" })).status).toBe(405);
  }
});

test("every page and a row render; a row shows its lifts per exercise", async () => {
  const token = await me();
  for (const tab of ["people", "predictions", "training", "body"]) {
    const { status, body } = await call(`page ${tab}`, `/${tab}`, { token });
    expect(status).toBe(200);
    expect(body).not.toContain("#d9a441"); // greys, green and red only
    writeFileSync(join(artifacts, `page-${tab}.html`), standalone(body));
  }
  const chest = (await call("chest", "/api/training?q=tricep", { token })).body.rows[0];
  const row = (await call("row page", `/training/${chest.id}`, { token })).body as string;
  expect(row).toContain('<span class="ex">tricep pushdown</span>50 × 8   50 × 8   50 × 8');
  expect(foot(row).at(-1)).toEqual({ text: "schema", href: "/api/_tabs/training", on: false });
  expect(row).toContain('<a class="back" href="/training" aria-label="back to training">←</a>'); // a row goes back to its tab
  expect(bar(row).filter((l) => l.on)).toEqual([{ text: "training", href: "/training", on: true }]);
  writeFileSync(join(artifacts, "page-training-row.html"), row);
});

test("people, predictions and recommendations in a browser, on a desktop and an iphone: the map's groups, its search, zoom and details, and the cards' search", async () => {
  const run = Bun.spawn(["node", join(import.meta.dir, "pages.ts"), `http://localhost:${port}`, await me(), artifacts], { stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(run.stderr).text(), run.exited]);
  if (code !== 0) throw new Error(err);
}, 120_000);

test("a restart loses nothing", { timeout: 60_000 }, async () => {
  const token = await me();
  await send(token, "/api/predictions", { decision: "Restart keeps data", confidence: 99 });
  await stopWorker();
  await startWorker();
  const after = await call("read after restart", "/api/predictions?q=Restart", { token });
  expect(after.body.rows).toHaveLength(1);
  expect((await call("schema survives too", "/api/_tabs/thoughts", { token })).status).toBe(200);
});

test("today is where you are, not in utc: a session minutes ago, in a place whose date isn't utc's, reads as today", async () => {
  // a place whose date differs from utc's right now: a day ahead (+14:00) in utc's afternoon, a day behind (-12:00) in its morning
  const hour = new Date().getUTCHours(), offset = hour >= 12 ? "+14:00" : "-12:00", minutes = hour >= 12 ? 14 * 60 : -12 * 60;
  const wall = new Date(Date.now() - 5 * 60_000 + minutes * 60_000).toISOString(), local = wall.slice(0, 10), clock = wall.slice(11, 16); // 5 minutes ago there
  expect(local).not.toBe(new Date().toISOString().slice(0, 10)); // the premise: utc's date is another day
  const agent = await instinct();
  const r = await send(agent, "/api/training", { at: `${local}T${clock}${offset}`, type: "strength", title: "midnight lift", lifts: "pull up: bwx5" });
  expect(r.status).toBe(201);
  try {
    const year = (await call("the year, where you are", "/api/training/_views", { token: agent })).body.views.find((v: any) => v.kind === "year");
    expect(year).toMatchObject({ last: local, days_since_last: 0 });
    expect((await call("training page, where you are", "/training", { token: await me() })).body).toContain(`data-day="${local}"`);
    // the list under it says so too: the row's date reads as today, and the live label counts from the same day
    await findHere();
    expect(here).toBe(minutes);
    expect((await call("api names, where you are", "/api", { token: agent })).body.tabs.find((t: any) => t.slug === "health").about).toBe(weeksLeft());
  } finally {
    await call("remove the midnight lift", `/api/training/${r.body.row.id}`, { method: "DELETE", token: agent });
  }
});

// last, so every tab above has its rows: every page, found by following links from /, on an iphone and a desktop
test("every page loads, fits and draws on a phone and a desktop: nothing fails to load or scrolls sideways, every chart and graph shows", async () => {
  const crawl = Bun.spawn(["node", join(import.meta.dir, "crawl.ts"), `http://localhost:${port}`, await me(), artifacts], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(crawl.stdout).text(), new Response(crawl.stderr).text(), crawl.exited]);
  if (code !== 0) throw new Error(`the crawl crashed:\n${err}`);
  expect(JSON.parse(out)).toEqual([]);
}, 300_000);
