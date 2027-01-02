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
import { checkLibrarySync } from "./library-sync.ts";
import { startLibraryPdfSource, checkLibraryPdfs } from "./library-pdf.ts";
import { startFakeCalendars } from "./fake-calendars.ts";
import { BROKEN, HISTORY, LATE, NO_FILE, NOT_WORN, VO2_DAY, numbers, startFakeGarmin } from "./fake-garmin.ts";

// one clock on every machine: the mac is in california and github's runner in utc, and a page in the browser reads local time.
// every process the test starts gets the zone every seeded time is in (-08:00, with no daylight saving): the worker, the browser
// scripts and every browser they open (each sets timezoneId from it). bun test itself always runs in utc. so a run gives the same
// verdict on any machine, and once is enough.
const env = { ...process.env, TZ: "Etc/GMT+8" };
const root = join(import.meta.dir, "..");
const artifacts = join(import.meta.dir, "artifacts");
const state = mkdtempSync(join(tmpdir(), "snrintern-d1-"));
const DB_ID = "7d86a3be-7d4b-45c6-97b1-d9990ae1d484";
const TEAM = "adhikrish";
const AUD = "e58f31f732ff5d00f7561ff36e3a9a23161176cdb806319370d50e6e2c0f387c"; // the real app's tag, as configured
const report: { scenario: string; status: number; detail?: unknown }[] = [];
/** What a page of graphs gives the browser to draw. */
const drawnOf = (html: string) => JSON.parse(html.split('id="page-data">')[1].split("</script>")[0]);
/** A page that opens from disk: its browser code inlined instead of fetched from the worker, so the artifact draws. */
const standalone = (html: string) => html.replace(/<script src="(\/_(?:people|trends|bets)-\w+\.js)"><\/script>/, (_, path) => `<script>${readFileSync(join(root, ".cloudflare/static", path), "utf8").replaceAll("</script", "<\\/script")}</script>`);
/** The frame every page has: the bar on top (each tab, which one is lit, an arrow back when there is a parent) and the links at its right. */
const links = (html: string, part: number) => [...html.replace(/<svg aria-hidden="true" viewBox="0 0 24 24"><path [^>]*\/><\/svg>/g, "").split("<nav")[1].split("</nav>")[0].split("<div")[part].matchAll(/<a ([^>]*)>([^<]+)<\/a>/g)].map((m) => ({ text: m[2], href: /href="([^"]+)"/.exec(m[1])![1], on: m[1].includes('aria-current="page"') }));
const bar = (html: string) => links(html, 1), side = (html: string) => links(html, 2);
/** The cards of a page: each heading with its cards' titles. */
const cardsOf = (html: string) => [...html.matchAll(/<h2><span class="pill">([^<]+)<\/span><\/h2><div class="cards">(.*?)<\/div><\/section>/gs)].map((m) => [m[1], [...m[2].matchAll(/<h3>([^<]+)<\/h3>/g)].map((t) => t[1])]);
const cardOf = (html: string, title: string) => [...html.matchAll(/<a class="card.*?<\/a>/gs)].map((m) => m[0]).find((c) => c.includes(`<h3>${title}</h3>`))!;
mkdirSync(artifacts, { recursive: true }); // ignored by git, so a fresh checkout does not have it

let jwks: ReturnType<typeof Bun.serve>;
const garmin = startFakeGarmin();
// Fake private repo. The branch moves independently of the AGENTS.md blob used for optimistic writes.
const skillPaths = {
  "brain-yeet": "skills/personal/brain-yeet/SKILL.md",
  coaching: "skills/personal/senior-intern/services/coaching.md",
  consolidate: "skills/personal/brain-yeet/consolidate.md",
  "daily-planner": "skills/personal/senior-intern/services/daily-planner.md",
  "fitness-coach": "skills/personal/senior-intern/services/fitness-coach.md",
  forecaster: "skills/personal/senior-intern/services/forecaster.md",
  "senior-intern": "skills/personal/senior-intern/SKILL.md",
  "write-like-a-human-for-petes-sake": "skills/personal/write-like-a-human-for-petes-sake/SKILL.md",
};
const initialCommit = "d".repeat(40), changedCommit = "e".repeat(40);
const newSkills = {
  "travel-notes": "skills/personal/travel-notes/SKILL.md",
  "travel-notes~references~packing.md": "skills/personal/travel-notes/references/packing.md",
};
const filesAt = (ref: string) => ref === changedCommit ? {...skillPaths, ...newSkills} : skillPaths;
let main = initialCommit, rulesSha = "a".repeat(40), rulesText = "# Shared rules\n", offline = false;
const skillText = (name: string, ref: string) => {
  if (name === "forecaster") return "# forecaster\n\nCompare predictions with outcomes.\n";
  if (name === "daily-planner") return "# daily planner\n\n## the bottleneck\n\n**bets** are the forecaster's\n\n<script>alert(1)</script>\n";
  if (name === "brain-yeet") return "GET /api/_docs/brain\n" + (ref === initialCommit ? "first version\n" : "new version → café\n");
  return "# " + name.replaceAll("-", " ") + "\n";
};
const github = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
  const url = new URL(request.url);
  if (request.headers.get("authorization") !== "Bearer test-ai-configs" || request.headers.has("cf-access-jwt-assertion"))
    return new Response(null, { status: 401 });
  if (offline) return new Response("private GitHub error", { status: 403 });
  const repo = "/repos/adhikrysh/ai-configs";
  if (request.method === "GET" && url.pathname === repo + "/git/ref/heads/main")
    return Response.json({ object: { sha: main } });
  const trees = repo + "/git/trees/";
  if (request.method === "GET" && url.pathname.startsWith(trees) && url.search === "?recursive=1") {
    const ref = url.pathname.slice(trees.length);
    const tree = [...Object.values(filesAt(ref)), "skills/coding/debug/SKILL.md", "skills/personal/orphan/notes.md", "AGENTS.md"]
      .map(path => ({type: "blob", mode: "100644", path}));
    tree.push({type: "blob", mode: "120000", path: "skills/personal/link/SKILL.md"});
    return Response.json({truncated: ref === "f".repeat(40), tree});
  }
  const contents = repo + "/contents/";
  if (request.method === "GET" && url.pathname.startsWith(contents)) {
    const path = url.pathname.slice(contents.length), ref = url.searchParams.get("ref");
    const file = (sha: string, text: string) => Response.json({ sha, encoding: "base64", content: Buffer.from(text).toString("base64") + "\n" });
    if (path === "AGENTS.md" && ref === main) return file(rulesSha, rulesText);
    const skill = Object.entries(filesAt(ref ?? "")).find(([, expected]) => path === expected);
    if (skill && ref && [initialCommit, changedCommit, main].includes(ref)) {
      const text = skillText(skill[0], ref);
      return file(new Bun.CryptoHasher("sha1").update(text).digest("hex"), text);
    }
  }
  if (request.method === "PUT" && url.pathname === contents + "AGENTS.md" && !url.search) return request.json().then(({branch, content, sha, message}) => {
    if (branch !== "main" || !message) return new Response(null, { status: 422 });
    if (sha !== rulesSha) return new Response(null, { status: 409 });
    rulesText = Buffer.from(content, "base64").toString("utf8");
    rulesSha = "b".repeat(40);
    main = "c".repeat(40);
    return Response.json({ content: { sha: rulesSha }, commit: { sha: main } });
  });
  return new Response(null, { status: 404 });
} });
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

/** A script that uses the pages in real browsers: playwright runs in node, not bun. */
async function inBrowser(script: string, ...args: string[]) {
  const run = Bun.spawn(["node", join(import.meta.dir, script), `http://localhost:${port}`, await me(), ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [err, code] = await Promise.all([new Response(run.stderr).text(), run.exited]);
  if (code !== 0) throw new Error(err);
}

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
const pdfSource = startLibraryPdfSource();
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
    env: { ...env, LIBRARY_PDF_TEST_ORIGIN: pdfSource.origin, WISPR_TEST_URL: "http://127.0.0.1:"+wispr.port, SNRINTERN_STATE: state, ACCESS_CERTS_URL: `http://127.0.0.1:${jwks.port}/cdn-cgi/access/certs`, AI_CONFIGS_URL: `http://127.0.0.1:${github.port}`, GARMIN_URL: garmin.url, CALENDARS: calendars.links },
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
  return { status: response.status, body: body as any, etag: response.headers.get("etag"), revision: response.headers.get("X-AI-Configs-Revision") };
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
  const home = ["daily", "training", "health", "recommendations", "people", "predictions"];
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
    ["exercises", { exercise: "flat db press", part: "chest" }],
    ["exercises", { exercise: "pull up", part: "back" }],
    ["exercises", { exercise: "leg press", part: "legs" }],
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
  wispr.stop();
  github.stop();
  calendars.server.stop();
  pdfSource.stop();
  writeFileSync(join(artifacts, "e2e-report.json"), JSON.stringify({ ranAt: new Date().toISOString(), calls: report }, null, 2));
  rmSync(state, { recursive: true, force: true });
});

test("home screen tabs share one standalone app", async () => {
  const token = await me();
  const fixture = await Bun.file(join(import.meta.dir, "fixtures", "tabs.json")).json();
  const tabs = ["brain", ...Object.keys(fixture).filter(key => !fixture[key].hidden).map(k => k === "recommendations" ? "library" : k)];
  for (const path of ["/", ...tabs.map(key => "/" + key)]) {
    const {status, body} = await call("home screen " + path, path, { token });
    expect(status).toBe(200);
    expect(body).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">');
    expect(body).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="black">');
    expect(body).not.toContain('viewport-fit=cover');
    for (const tab of tabs) expect(body).toMatch(new RegExp('<a href="/' + tab + '"(?: class="on" aria-current="page")?>'));
  }
  const response = await fetch(`http://localhost:${port}/manifest.webmanifest`, {
    headers: { "cf-access-jwt-assertion": token }, redirect: "manual"
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toMatch(/^application\/(manifest\+)?json/);
  expect(await response.json()).toMatchObject({start_url: "/daily", scope: "/", display: "standalone"});
});

test("the schema and rows are in place", async () => {
  const { body } = await call("list tabs", "/api", { token: await me() });
  expect(Object.fromEntries(body.tabs.map((t: any) => [t.slug, t.rows]))).toEqual({ people: 3, companies: 2, events: 1, predictions: 4, training: 4, body: 2, recommendations: 0, health: 0, daily: 0, notes: 0, exercises: 3 });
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

test("the training page is built from the data: every session, and every sport and exercise there is, with nothing named in the code", async () => {
  const token = await me(), agent = await dots();
  const page = (await call("training page", "/training", { token })).body as string, drawn = drawnOf(page);
  // every session with all the page says of it, oldest first; the browser works the rest out (test/trends.ts)
  expect(drawn.tables.training.day).toEqual([-20, -13, -6, -2].map(day));
  expect(drawn.tables.training.columns.lifts[2]).toBe("leg press: 220x8, 260x10; pull up: +25x6");
  expect(drawn.sessions).toMatchObject({ by: "type", names: { run: "running" }, lifts: { field: "lifts", unit: "lb" }, weight: { table: "body", field: "bodyweight_kg", unit: "kg" },
    parts: { order: ["chest", "back", "legs", "arms", "shoulders"], of: { "flat db press": "chest", "pull up": "back", "leg press": "legs" } } });
  expect(drawn.sessions.numbers.find((n: any) => n.name === "pace")).toMatchObject({ field: "moving_min", over: "distance_km", unit: { unit: "min/km" }, better: "lower", only: ["run"] });
  expect(drawn.tables.body.columns.bodyweight_kg).toEqual([68, 69.4]);
  expect(page).not.toContain('<div class="rows">'); // no list of sessions: the days, the graphs and the search open them
  expect(bar(page).find((l) => l.on)).toEqual({ text: "training", href: "/training", on: true }); // lit in the bar
  // the agents read the same sports as words: the latest next to the best, and weight added beats more reps without
  const sport = async (name: string) => (await call("training views", "/api/training/_views", { token: agent })).body.views.find((v: any) => v.kind === "sports").sports.find((x: any) => x.sport === name);
  const lift = async (name: string) => (await sport("strength")).exercises.find((e: any) => e.exercise === name);
  expect(await lift("flat db press")).toMatchObject({ latest: "60 lb × 6", best: "60 lb × 6", trend: "new best" });
  expect(await lift("pull up")).toMatchObject({ latest: "+25 × 6", best: "+25 × 6", trend: "new best" });
  // a brand-new exercise, a brand-new sport and its numbers show up with no code or definition change
  await send(agent, "/api/training", { at: `${day(-9)}T18:00-08:00`, type: "strength", title: "arms", lifts: "hammer curl: 30x10" });
  await send(agent, "/api/training", { at: `${day(-1)}T18:00-08:00`, type: "strength", title: "arms", lifts: "hammer curl: 25x12" });
  const rows: number[] = [];
  for (const [d, km, min] of [[-12, 4, 40], [-8, 5, 45]]) rows.push((await send(agent, "/api/training", { at: `${day(d)}T12:00-08:00`, type: "kayak & row", title: "on the bay", distance_km: km, duration_min: min })).body.row.id);
  for (const d of [-11, -7]) rows.push((await send(agent, "/api/training", { at: `${day(d)}T12:00-08:00`, type: "yoga", title: "yoga", duration_min: 50 - d })).body.row.id);
  expect(await lift("hammer curl")).toMatchObject({ latest: "25 lb × 12", best: "30 lb × 10", trend: "below best" });
  expect((await sport("kayak & row")).numbers).toMatchObject([{ name: "distance", latest: "5 km", best: "5 km" }]); // the view gives pace to runs only
  expect((await sport("yoga")).numbers).toMatchObject([{ name: "duration", latest: "57 min" }]); // nothing else measured: how long it took
  const after = (await call("training page after new sports", "/training", { token })).body as string;
  expect(drawnOf(after).tables.training.day).toHaveLength(10);
  writeFileSync(join(artifacts, "page-training.html"), standalone(after));
  for (const id of rows) expect((await call("remove the new sports", `/api/training/${id}`, { method: "DELETE", token: agent })).status).toBe(200);
  // what the browser runs is a file beside the worker, kept forever (the dev server answers every file with no-cache, so the rule is read where it's deployed from)
  const code = await fetch(`http://localhost:${port}${/<script src="(\/_trends-\w+\.js)"/.exec(page)![1]}`, { headers: { "cf-access-jwt-assertion": token } });
  expect(code.status).toBe(200);
  expect(readFileSync(join(root, ".cloudflare/static/_headers"), "utf8")).toBe("/_*\n  Cache-Control: public, max-age=31536000, immutable\n");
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
  expect(missing.body.error).toBe("no such page; there are: brain, daily, health, notes, people, predictions, recommendations, schema, training");
  expect(tabs.api.agents).toStartWith("GET /api/_agents");
  // core.md names exactly the visible tabs, each with its own page, so the agent's instructions never miss one or name a gone one
  const fixtures = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/tabs.json"), "utf8"));
  // Brain is a built-in page outside the configurable tabs.
  const visible = ["brain", ...Object.keys(fixtures).filter((slug) => !fixtures[slug].hidden)].sort();
  const named = /live at https:\/\/seniorintern\.adhikrish\.cloud: ([a-z, -]+)\./.exec(file("core"))![1].split(", ").sort();
  expect(named).toEqual(visible);
  for (const slug of visible) expect(readdirSync(join(import.meta.dir, "../docs"))).toContain(`${slug}.md`);
  // small enough to read every conversation: the core stays under 600 words
  expect(file("core").split(/\s+/).length).toBeLessThan(600);
});

test("agents discover only personal GitHub skills and can keep reading one commit after main moves", async () => {
  const token = await dots(), names = Object.keys(skillPaths).sort();
  const list = (await call("skills", "/api/_skills", { token })).body;
  expect(list).toEqual({
    revision: initialCommit,
    skills: Object.entries(skillPaths).map(([name, path]) => ({ name, path, read: `GET /api/_skills/${name}?ref=${initialCommit}` })),
  });
  expect((await call("api lists skills", "/api", { token })).body.skills).toEqual(names);
  expect((await call("training rules", "/api/_docs/training", { token })).body).toContain("GET /api/_skills/fitness-coach");
  for (const { name, read } of list.skills)
    expect((await call("read " + name, read.slice(4), { token })).body).toBe(skillText(name, initialCommit));

  const path = "/api/_skills/brain-yeet";
  expect((await call("current skill", path, { token })).body).toBe(skillText("brain-yeet", initialCommit));
  main = changedCommit;
  const updated = (await call("updated skill list", "/api/_skills", { token })).body;
  expect(updated.revision).toBe(changedCommit);
  for (const [name, path] of Object.entries(newSkills)) {
    const read = `GET /api/_skills/${name}?ref=${changedCommit}`;
    expect(updated.skills).toContainEqual({name, path, read});
    expect((await call("new personal file", read.slice(4), { token })).body).toBe(skillText(name, changedCommit));
    expect((await call("absent in old revision", read.slice(4).replace(changedCommit, initialCommit), { token })).status).toBe(404);
  }
  expect((await call("truncated directory", "/api/_skills?ref=" + "f".repeat(40), { token })).status).toBe(503);
  main = initialCommit;
  expect((await call("removed personal skill", "/api/_skills/travel-notes", { token })).status).toBe(404);
  main = changedCommit;
  expect((await call("updated skill", path, { token })).body).toBe(skillText("brain-yeet", changedCommit));
  expect((await call("pinned skill", path + "?ref=" + list.revision, { token })).body).toBe(skillText("brain-yeet", initialCommit));
  for (const ref of ["main", "a".repeat(39), "z".repeat(40)])
    expect((await call("invalid skill revision", path + "?ref=" + ref, { token })).status).toBe(400);
  for (const name of ["nope", "constructor", "AGENTS.md", "debug", "link", "orphan~notes.md"])
    expect((await call("no such skill", "/api/_skills/" + name, { token })).status).toBe(404);
  expect((await call("skills are read-only", path, { method: "PUT", token: await me(), body: "x" })).status).toBe(405);

  offline = true;
  try {
    for (const url of ["/api/_skills", path, path + "?ref=" + initialCommit, "/skills/daily-planner/skill"]) {
      const result = await call("skills unavailable", url, { token });
      expect(result.status).toBe(503);
      expect(JSON.stringify(result.body)).not.toMatch(/private GitHub error|test-ai-configs/);
    }
  } finally { offline = false; }
});

test("a coach keeps its memory as notes; the skills page lists every coach, each with a page of its thoughts, newest first", async () => {
  const token = await me(), agent = await dots();
  // every coach is on the skills page the moment its skill exists, before it has written anything; its page says so
  const coachesOf = (html: string) => [...html.matchAll(/<li><a href="(\/skills\/[^"]+)">([^<]+)<\/a>/g)].map((m) => m[2]);
  const before = (await call("skills before notes", "/skills", { token })).body as string;
  const skilled = ["daily planner", "fitness coach", "forecaster"];
  expect(coachesOf(before)).toEqual(skilled);
  expect(before).toContain('<p class="snippet">Compare predictions with outcomes.');
  expect(side(before)).toEqual([{ text: "skills", href: "/skills", on: true }, { text: "agents", href: "/agents", on: false }]);
  const empty = (await call("planner with no notes", "/skills/daily-planner", { token })).body as string;
  expect(empty).toContain("<h1>daily planner</h1>");
  expect(empty).toContain("nothing remembered yet.");
  // a coach with a skill links to it, and the skill renders as a page: the same file agents read
  expect(empty).toContain('<p class="links"><a href="/skills/daily-planner/skill">skill</a></p>');
  const skill = (await call("planner's skill page", "/skills/daily-planner/skill", { token })).body as string;
  expect(skill).toContain('<a class="back" href="/skills/daily-planner" aria-label="back to daily planner">←</a>');
  expect(skill).toContain("<h1>daily planner</h1>");
  expect(skill).toContain("<h2>the bottleneck</h2>");
  expect(skill).toContain("<strong>bets</strong> are the forecaster&#39;s");
  expect(skill).not.toContain("<script>alert(1)</script>");
  expect((await call("no skill page for a coach without one", "/skills/a-coach-with-no-skill/skill", { token })).status).toBe(404);
  writeFileSync(join(artifacts, "page-skill.html"), skill);
  const note = (at: string, coach: string, text: string) => send(agent, "/api/notes", { at, coach, note: text });
  await note("2026-11-20T07:05-08:00", "fitness coach", "access: gym and pool, no bike.");
  await note("2026-11-27T18:42-08:00", "fitness coach", "shins sore after the long run. holding run volume, more calf and tibialis work.\nrecheck in a week.");
  await note("2026-11-26T09:00-08:00", "daily planner", "this week's constraint: sleep.");
  await note("2026-11-26T09:30-08:00", "a coach with no skill", "still listed, because it has notes.");
  expect((await note("2026-11-27", "fitness coach", "no time")).body.error).toContain("time"); // a note says when, to the minute
  expect((await send(agent, "/api/notes", { at: "2026-11-27T10:00-08:00", note: "who wrote this?" })).body.error).toStartWith('"coach" is required');
  // a coach that only writes notes is listed too; every page has the skills and what the agents are told at its right, nothing else
  expect(coachesOf((await call("skills after notes", "/skills", { token })).body as string)).toEqual(["a coach with no skill", ...skilled]);
  for (const path of ["/", "/people", "/skills/forecaster"]) {
    const links = side((await call(`top of ${path}`, path, { token })).body as string);
    expect(links.map((l) => [l.text, l.href, l.on])).toEqual([["skills", "/skills", path.startsWith("/skills")], ["agents", "/agents", false]]);
  }
  expect((await call("forecaster notes", "/skills/forecaster", { token })).body).toContain('<a class="back" href="/skills" aria-label="back to skills">←</a>');
  // added to the home screen, every page names its own icon, and it's there
  expect(before).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
  const icon = await fetch(`http://localhost:${port}/apple-touch-icon.png`, { headers: { "cf-access-jwt-assertion": token } });
  expect([icon.status, icon.headers.get("content-type")]).toEqual([200, "image/png"]);
  // a coach's page: readable time on the left, the thought on the right, newest first, only that coach
  const page = (await call("fitness coach notes", "/skills/fitness-coach", { token })).body as string;
  expect(page).toContain("<h1>fitness coach</h1>");
  const times = [...page.matchAll(/<time>([^<]+)<\/time>/g)].map((m) => m[1]);
  const year = new Date().getUTCFullYear() === 2026 ? "" : ", 2026";
  expect(times).toEqual([`nov 27${year}, 6:42 pm`, `nov 20${year}, 7:05 am`]);
  expect(page).toContain("<p>shins sore after the long run. holding run volume, more calf and tibialis work.\nrecheck in a week.</p>");
  expect(page).not.toContain("this week's constraint");
  expect((await call("unknown coach", "/skills/nobody", { token })).status).toBe(404);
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

test("agents read and commit only GitHub AGENTS.md, reject stale writes and fail closed", async () => {
  const path = "/api/_agents", agent = await dots(), other = await instinct(), token = await me();
  const put = (who: string, body: string, tag: string) => call("edit instructions", path, {
    token: who, method: "PUT", body, headers: { "if-match": tag, "content-type": "text/markdown" },
  });
  expect((await call("agents subpath", path+"/x", { token: agent })).status).toBe(404);
  const first = await call("dots reads rules", path, { token: agent });
  expect((await call("codex reads rules", path, { token: await sign({ common_name: "codex-client-id" }) })).body).toBe(rulesText);
  expect(first.body).toBe(rulesText);
  expect(first.revision).toBe(main);
  expect((await call("directory for this conversation", "/api/_skills?ref="+first.revision, {token: agent})).body.revision).toBe(main);
  expect(first.etag).toBe('"'+rulesSha+'"');
  expect((await put(agent, "rewrite", "")).status).toBe(428);
  expect((await put(agent, "rewrite", "*")).status).toBe(400);
  expect((await put(agent, " ", first.etag!)).status).toBe(400);
  expect((await put("", "rewrite", first.etag!)).status).toBe(401);
  const text = "# Shared rules\n\n世界 → café\n\n<script>alert(1)</script>\n";
  const write = await put(agent, text, first.etag!);
  expect(write.status).toBe(200);
  expect(write.body.commit).toBe("c".repeat(40));
  expect((await put(other, "stale", first.etag!)).status).toBe(409);
  const next = await call("instinct reads updated rules", path, { token: other });
  expect(next.body).toBe(text);
  expect(next.etag).toBe(write.etag);
  const shown = (await call("what the agents are told", "/agents", { token })).body as string;
  expect(shown).toContain("<h1>Shared rules</h1>");
  expect(shown).not.toContain("<script>alert(1)</script>");
  expect((await call("agents page subpath", "/agents/x", { token })).status).toBe(404);
  writeFileSync(join(artifacts, "page-agents.html"), shown);
  offline = true;
  try {
    for (const response of [await call("GitHub unavailable", path, {token: agent}),
      await call("page unavailable", "/agents", {token}), await put(other, "offline", next.etag!)]) {
      expect(response.status).toBe(503);
      expect(JSON.stringify(response.body)).not.toContain("private GitHub error");
    }
  } finally { offline = false; }
  expect(rulesText).toBe(text);
});

test("ten years of rows: pages of 50, search over all of them, the api and the charts see past 1000", async () => {
  const token = await me(), agent = await dots();
  const notes = { label: "journal", about: "paging test", title: "text", aside: [], line: [], sort: "at",
    views: [{ kind: "metrics", label: "count", metrics: [{ field: "n", change: true }] }],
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
  expect(drawnOf(first).tables.journal.columns.n).toEqual(ns); // the graph has every row, no cap
  // page 21 is past row 1000: the last 5, newer but no older, no views
  const last = (await call("notes page 21", "/journal?page=21", { token })).body as string;
  expect(rowsOf(last)).toEqual(["note 5 odd", "note 4 even", "note 3 odd", "note 2 even", "note 1 odd"]);
  expect(last).toContain('<a href="/journal">1</a><a href="/journal?page=2">2</a><a href="/journal?page=3">3</a><span class="gap">…</span><a href="/journal?page=20">20</a><span class="at" aria-current="page">21</span></nav>');
  const middle = (await call("notes page 10", "/journal?page=10", { token })).body as string;
  expect(middle).toContain('<a href="/journal?page=3">3</a><span class="gap">…</span><a href="/journal?page=9">9</a><span class="at" aria-current="page">10</span><a href="/journal?page=11">11</a><span class="gap">…</span><a href="/journal?page=21">21</a></nav>');
  expect(last).not.toContain('id="trends"');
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

test("predictions: the page has every bet for its timeline, whole; scoring one (by the agent) moves the agents' numbers, which wait for ten to say more", async () => {
  const token = await me(), agent = await dots();
  const get = async () => drawnOf((await call("predictions page", "/predictions", { token })).body), bet = async (what: string) => (await get()).bets.find((b: any) => b.what === what);
  const { bets, today } = await get();
  expect(bets.map((b: any) => b.what).sort()).toEqual(["Due soon bet", "Far away bet", "Overdue bet", "Scored bet"]);
  expect(today).toBe(day(0));
  expect(await bet("Due soon bet")).toEqual({ id: expect.any(Number), what: "Due soon bet", sure: 80, made: day(-200), due: day(5), must: "it happens", right: false, over: false });
  expect(await bet("Scored bet")).toMatchObject({ verdict: "right", right: true, tone: "good", over: true });
  // the agents' numbers
  const views = async () => (await call("predictions views", "/api/predictions/_views", { token: agent })).body.views;
  const before = await views();
  expect(before.find((v: any) => v.kind === "calibration")).toMatchObject({ "avg confidence": "80%", "came true": "1 of 1" });
  expect(before.find((v: any) => v.kind === "upcoming").rows[0]).toMatchObject({ title: "Overdue bet", overdue: true, confidence: 60 });

  const { id } = await bet("Overdue bet");
  expect((await call("an overdue bet's own page", `/predictions/${id}`, { token })).body).toContain('<span class="bad">review overdue by 10 days</span>');
  await send(agent, `/api/predictions/${id}`, { verdict: "wrong", status: "closed" }, "PATCH");
  expect(await bet("Overdue bet")).toMatchObject({ verdict: "wrong", right: false, tone: "bad", over: true });

  // eight more make ten: 1 right of 2, then 5 of 8. one called off without a verdict is over and isn't scored
  const ids: number[] = [];
  for (let i = 0; i < 8; i++) ids.push((await send(agent, "/api/predictions", { date: day(-30), decision: `Bet ${i}`, confidence: 90, review_date: day(-20 - i), status: "closed", verdict: i < 5 ? "right" : "wrong" })).body.row.id);
  ids.push((await send(agent, "/api/predictions", { decision: "Called off", confidence: 50, status: "closed" })).body.row.id);
  expect(await bet("Called off")).toMatchObject({ over: true, right: false });
  expect((await views()).find((v: any) => v.kind === "calibration")).toMatchObject({ "came true": "6 of 10", "said 90%": "5 of 8 came true" });
  for (const id of ids) await call("remove a bet", `/api/predictions/${id}`, { method: "DELETE", token: agent });

  // a bets view checks its definition like every view
  const bad = async (view: object) => (await send(token, "/api/_tabs/bets-bad", { label: "x", about: "x", title: "title", fields: [{ name: "title", type: "text" }, { name: "on", type: "date" }, { name: "went", type: "enum", options: ["yes", "no"] }], views: [{ kind: "bets", due: "on", verdict: "went", right: "yes", ...view }] }, "PUT")).body.error;
  expect(await bad({ due: "title" })).toContain('"due" must name a date field');
  expect(await bad({ right: "maybe" })).toContain('"right" value');
  expect(await bad({ size: "on" })).toContain('unknown key "size"');
  writeFileSync(join(artifacts, "page-predictions.html"), standalone((await call("predictions page", "/predictions", { token })).body as string));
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

  // what the agents read: each number's newest finished day, judged by garmin first
  const views = (await call("health views", "/api/health/_views", { token: agent })).body.views;
  const metric = (name: string) => views.flatMap((v: any) => v.metrics ?? []).find((m: any) => m.field === name);
  expect(metric("hrv_ms")).toMatchObject({ verdict: "balanced", tone: "good" }); // garmin's hrv status, as garmin says it
  expect(metric("sleep_score")).toMatchObject({ value: 84, shown: "84", verdict: "good", tone: "good" }); // garmin's sleep score label
  expect(metric("sleep_min").verdict).toMatch(/^(1h|2h)( \d+m)? short of goal$/); // 7 to 8 hours of the 9 garmin says he needs
  expect(metric("body_battery_at_wake")).toMatchObject({ value: 91, verdict: "high", tone: "good" }); // garmin's high reserve band (76 to 100)
  expect(metric("stress_avg")).toMatchObject({ verdict: "low" }); // 45: garmin's low stress band (26 to 50)
  expect(metric("steps")).toMatchObject({ value: numbers(iso(1)).steps, verdict: `${(10000 - numbers(iso(1)).steps).toLocaleString("en-US")} short of goal` }); // yesterday: today isn't finished
  expect(metric("intensity_min")).toMatchObject({ shown: "280 min", verdict: "280 of 150 min this week", tone: "good" }); // the week ending yesterday against garmin's weekly goal
  expect(metric("resting_hr")).toMatchObject({ value: 46, shown: "46 bpm" }); // garmin gives no verdict, so your own history
  expect(metric("resting_hr").verdict).toMatch(/^(usual|lower than usual)$/);
  expect(metric("vo2max")).toMatchObject({ value: 51.7 }); // one reading, 40 days ago: still the fitness he has

  // the score, worked out again here from the rows alone: the agents read it, the page doesn't show it
  const score = views.find((v: any) => v.kind === "overall"), line = scoreByHand(rows, iso(0));
  expect(line[0].date).toBe(iso(VO2_DAY)); // no score before his fitness was ever measured
  expect(score).toMatchObject({ score: Math.round(line.at(-1)!.score), out_of: 100, on: iso(0), change_in_a_month: Math.round(line.at(-1)!.score) - Math.round(line.find((l) => l.date === iso(30))!.score) });
  expect(score.parts.map((p: any) => p.name).sort()).toEqual(["exercise", "resting hr", "sleep", "sleep timing", "steps", "vo2max"]);
  expect(score.parts[0]).toMatchObject({ name: "vo2max", field: "vo2max", value: 51.7 }); // the most points missing first
  expect(score.parts[0].of).toBeCloseTo(46.4, 0);
  expect(score.parts[0].says).toContain("51.7 on ");
  const missing = score.parts.map((p: any) => Math.round((p.of - p.points) * 10) / 10);
  expect(missing).toEqual([...missing].sort((a: number, b: number) => b - a));
  expect(Math.abs(score.parts.reduce((sum: number, p: any) => sum + p.points, 0) - score.score)).toBeLessThan(1); // both are rounded

  // the page: every number of the views with all its days, the ones other tabs measure too, for the browser to draw (test/trends.ts uses it)
  const tabPage = (await call("health page", "/health", { token })).body as string;
  const drawn = drawnOf(tabPage);
  expect(drawn).toMatchObject({ slug: "health", today: iso(0), form: [{ name: "heart", fields: ["hrv_ms", "resting_hr"] }, { name: "sleep", fields: ["sleep_score"] }] });
  expect(drawn.tables.health.day).toEqual([...dates].sort());
  expect(drawn.tables.health.columns.resting_hr).toEqual([...rows].sort((a, b) => (a.date < b.date ? -1 : 1)).map((r) => r.resting_hr ?? null));
  const listed = drawn.groups.flatMap((g: any) => g.numbers.flatMap((n: any) => [n, ...(n.parts ?? [])]).map((n: any) => `${n.table}.${n.field}`));
  for (const name of ["health.hrv_ms", "health.sleep_score", "health.sleep_min", "health.resting_hr", "health.steps", "health.vo2max", "training.hr_recovery", "body.bodyweight_kg"]) expect(listed).toContain(name);
  expect(tabPage).not.toContain("out of 100");
  expect(tabPage).not.toContain('<div class="rows">'); // no list of days: the search and the graphs open them
  writeFileSync(join(artifacts, "page-health.html"), standalone(tabPage));

  // a watch left in a drawer for 12 days, and the best numbers there are: a score of 100 on the days it was worn, from what was worn
  const gauge = { label: "gauge", about: "a watch left in a drawer", title: "date", sort: "date", hidden: true, list: false, fields: [{ name: "date", type: "date", required: true },
    ...["intensity_min", "steps", "sleep_min", "resting_hr"].map((name) => ({ name, type: "int" })), { name: "vo2max", type: "number" }, { name: "bedtime", type: "datetime" }, { name: "wake_time", type: "datetime" }], views: [{ kind: "overall", page: false }] };
  expect((await send(agent, "/api/_tabs/gauge", { ...gauge, fields: gauge.fields.filter((f) => f.name !== "steps") }, "PUT")).body.error).toContain("this tab has no steps");
  expect((await send(agent, "/api/_tabs/gauge", gauge, "PUT")).status).toBe(201);
  const worn: any[] = [];
  for (let n = 0; n < 130; n++) if (n < 20 || n > 31) worn.push({ date: iso(n), intensity_min: 80, steps: 11000, sleep_min: 440 + (n % 9), resting_hr: 50, bedtime: `${iso(n)}T00:${10 + (n % 20)}`, wake_time: `${iso(n)}T07:40`, ...(n === 129 ? { vo2max: 72 } : {}) });
  for (const w of worn) await send(agent, "/api/gauge", w);
  expect((await call("gauge, the score", "/api/gauge/_views", { token: agent })).body.views[0]).toMatchObject({ score: 100, on: iso(0), change_in_a_month: null }); // a month ago it was in the drawer
  expect(scoreByHand(worn, iso(0)).at(-1)!.score).toBe(100);

  // what the page works out, checked against sums done by hand, in real browsers: two levels for 20 days each, 10 days off the wrist
  // after each, then the last 5 days
  const vitals = { label: "vitals", about: "numbers with sums short enough for paper", title: "date", sort: "date", hidden: true, list: false, search: "numbers, days", fields: [{ name: "date", type: "date", required: true },
    { name: "pulse", type: "int", unit: "bpm" }, { name: "calm", type: "int", unit: "ms" }, ...["rest", "deep", "light", "walks", "walk_goal"].map((name) => ({ name, type: "int" })), { name: "lungs", type: "number" }, { name: "height", type: "int", unit: "cm" }],
    views: [{ kind: "form", of: [{ name: "heart", fields: ["pulse", "calm"] }, { name: "sleep", fields: ["rest"] }] },
      { kind: "metrics", label: "days", metrics: [{ field: "pulse", better: "lower" }, { field: "calm", better: "higher" }, { field: "rest", better: "higher", parts: [{ field: "deep", better: "higher" }, { field: "light" }] }, { field: "walks", better: "higher", finished: true, goal: "walk_goal" }] },
      { kind: "metrics", label: "now and then", metrics: [{ field: "lungs", better: "higher", change: true }, { field: "height", change: true }] }] };
  expect((await send(agent, "/api/_tabs/vitals", { ...vitals, views: [{ kind: "form", of: [{ name: "heart", fields: ["nope"] }, { name: "sleep", fields: ["rest"] }] }] }, "PUT")).status).toBe(400);
  expect((await send(agent, "/api/_tabs/vitals", vitals, "PUT")).status).toBe(201);
  const level = (n: number) => (n >= 41 && n <= 60 ? { pulse: 50, calm: 40, rest: 70, deep: 60, light: 200, walks: 8000 } : n >= 11 && n <= 30 ? { pulse: 70, calm: 60, rest: 90, deep: 80, light: 240, walks: 12000 } : n <= 4 ? { pulse: 75, calm: 45, rest: 92, deep: 90, light: 250, walks: n ? 13000 : 100 } : null);
  for (let n = 60; n >= 0; n--) if (level(n)) await send(agent, "/api/vitals", { date: iso(n), ...level(n), walk_goal: 10000, ...(n === 50 ? { lungs: 40, height: 180 } : n === 2 ? { lungs: 44 } : {}) });

  // and what training works out. a lift done only twice, a pull up with weight added (he weighs 150), a chin up with only his own weight, one done once this month, one
  // not done this month, and one nobody has said the part of; two runs and two in one day
  const moves = { label: "moves", about: "parts", title: "move", aside: [], line: [], sort: "id", hidden: true, fields: [{ name: "move", type: "text", required: true }, { name: "part", type: "enum", options: ["chest", "back", "legs"] }] };
  const scale = { label: "scale", about: "weight", title: "date", aside: [], line: [], sort: "date", hidden: true, fields: [{ name: "date", type: "date", required: true }, { name: "weight", type: "number", unit: "lb" }] };
  const drills = { label: "drills", about: "sessions", title: "name", sort: "at", hidden: true, list: false, search: "lifts, sessions, days", snippet: "said", aside: [], line: [], fields: [{ name: "at", type: "datetime", required: true }, { name: "kind", type: "text" }, { name: "name", type: "text" }, { name: "lifts", type: "lifts", unit: "lb" },
    { name: "distance_km", type: "number", unit: "km" }, { name: "moving_min", type: "int", unit: "min" }, { name: "easy_min", type: "int", unit: "min" }, { name: "hard_min", type: "int", unit: "min" }, { name: "said", type: "text" }],
    views: [{ kind: "year", field: "at", by: "kind", amount: "moving_min", zones: ["easy_min", "hard_min"] },
      { kind: "sports", by: "kind", time: "moving_min", lifts: "lifts", names: { run: "running" }, parts: { tab: "moves", by: "part" }, weight: { tab: "scale", field: "weight" },
        numbers: [{ field: "distance_km", better: "higher" }, { field: "moving_min", over: "distance_km", label: "pace", better: "lower", only: ["run"] }] }] };
  for (const [slug, tab] of Object.entries({ moves, scale, drills })) expect((await send(agent, `/api/_tabs/${slug}`, tab, "PUT")).status).toBe(201);
  expect((await send(agent, "/api/_tabs/drills", { ...drills, views: [{ ...drills.views[1], weight: { field: "weight" } }] }, "PUT")).body.error).toContain('"weight" names another tab and its field');
  for (const [move, part] of [["press", "chest"], ["fly", "chest"], ["pull up", "back"], ["chin up", "back"], ["squat", "legs"], ["lunge", "legs"]]) await send(agent, "/api/moves", { move, part });
  await send(agent, "/api/scale", { date: iso(90), weight: 150 });
  const did: [number, string, Record<string, unknown>][] = [[60, "gym", { lifts: "squat: 200x5; lunge: 40x8" }], [20, "gym", { lifts: "press: 50x8; fly: 20x10; chin up: bwx12" }], [13, "gym", { lifts: "press: 55x6, 55x8" }], [10, "gym", { lifts: "pull up: bwx10, bwx8; chin up: bwx6, bwx10" }],
    [3, "gym", { name: "everything", lifts: "press: 40x12, 60x6; pull up: +25x6, bwx11; chin up: bwx6, bwx8, bwx8, bwx6; fly: 18x10; squat: 210x5; sled: 90x10", easy_min: 30, hard_min: 10, said: "felt strong" }],
    [8, "run", { distance_km: 5, moving_min: 30 }], [8, "run", { distance_km: 2, moving_min: 14 }], [2, "run", { distance_km: 4, moving_min: 20 }], [5, "yoga", { name: "stretching", moving_min: 50 }], [900, "stroll", { moving_min: 0 }]]; // the last: a watch started by accident
  for (const [n, kind, row] of did) expect((await send(agent, "/api/drills", { at: `${iso(n)}T08:00`, kind, ...row })).status).toBe(201);
  await inBrowser("trends.ts", artifacts, iso(0));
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
  expect(drawnOf(shown).tables.training.day.at(-1)).toBe(day(-1));
  expect(view("sports").sports.find((s: any) => s.sport === "run").numbers.map((n: any) => n.name)).toEqual(["distance", "pace", "fastest 5k", "time"]);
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

  // the page: the map, drawn by its own code from what an agent reads. what it does in a browser is the pages test
  const get = async () => (await call("people page", "/people", { token })).body as string;
  const page = await get();
  expect(page).not.toContain('<div class="rows">');
  expect(drawnOf(page).graph).toEqual({ tabs: g.tabs, group: g.group, nodes: g.nodes, edges: g.edges });
  const script = /<script src="(\/_people-[0-9a-f]{12}\.js)">/.exec(page)![1];
  expect((await call("the map's own code", script, { token })).status).toBe(200);
  // a group nobody defined anywhere: the agent just writes it, and the map gets it
  await send(await dots(), "/api/people", { name: "Eve New", group: "climate" });
  expect(drawnOf(await get()).graph.nodes.find((n: any) => n.label === "Eve New").data).toEqual({ group: "climate" });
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
  const order = ["daily", "brain", "training", "health", "library", "people", "predictions"];
  expect(bar(home)).toEqual(order.map((slug) => ({ text: slug, href: `/${slug}`, on: slug === "daily" })));
  for (const path of ["/brain", "/library", "/people", "/skills", "/agents", "/companies"]) expect(bar((await call(`bar on ${path}`, path, { token })).body as string)).toEqual(order.map((slug) => ({ text: slug, href: `/${slug}`, on: path === `/${slug}` })));
  // / is daily itself, not a list of links and not a redirect
  expect(home).toContain('<a href="/daily" class="on" aria-current="page"><svg aria-hidden="true"');
  expect(home).toContain('id="page-data"');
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

  const model = (html: string) => JSON.parse(html.split('<script type="application/json" id="page-data">')[1].split("</script>")[0]);

  // today: the switch, the bottleneck and the calendar, under the time left; the rest is the page's data,
  // drawn by its own code (what it does with them is the next test)
  const today = (await call("daily today", "/daily", { token })).body as string;
  expect(today).toContain('<a class="on" href="/daily" aria-current="page">daily</a><a class="" href="/daily/week">weekly</a><a class="" href="/daily/visions">visions</a>');
  expect(today).toContain(`</nav><a class="bottleneck" href="/daily/week#no-protected-deep-work-time"><span>bottleneck</span> no protected deep work time</a><p class="acts"><a href="/daily/${day(0)}?calendar=week&amp;from=${day(0)}">calendar</a></p></div>`);
  expect(today).toMatch(new RegExp(`<b data-felt='[^']+'>${feltLeft().replace(" of", "</b> of")} left</p>`));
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
  // the grid of weeks lines up with his birthdays, so the page has the day; the weeks left beside the switch already said it
  expect(model(visions)).toMatchObject({ page: "visions", born: 1990, last: 2066, birth: "1990-01-01" });
  expect(visions).toContain(`<p class="left">${weeksLeft()} left</p>`);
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
  const model = (html: string) => JSON.parse(html.split('<script type="application/json" id="page-data">')[1].split("</script>")[0]);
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
  await inBrowser("day.ts", await instinct(), day(0), artifacts);
}, 180_000);

test("the bar's tabs are yours to order: dragged with a mouse and held and slid with a finger, saved, and / opens the first", async () => {
  await inBrowser("bar.ts", artifacts);
}, 120_000);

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
    [{ ...thoughts, views: [{ kind: "weekly" }] }, "views[0]: kind must be one of year, sports, overall, upcoming, calibration, list"],
    [{ ...thoughts, views: [{ kind: "list", label: "now", where: { nope: "x" } }] }, 'views[0] (list): "where" must map fields to values'],
  ];
  for (const [d, message] of bad) expect((await send(token, "/api/_tabs/scratch", d, "PUT")).body.error).toStartWith(message);
  // order is data too: "after" puts a tab right after another in the bar
  const health = (await Bun.file(join(import.meta.dir, "fixtures", "tabs.json")).json()).health;
  expect((await send(token, "/api/_tabs/health", { ...health, after: "people" }, "PUT")).status).toBe(200);
  expect(bar((await call("bar after reorder", "/", { token: await me() })).body as string).map((l) => l.text)).toEqual(["daily", "brain", "training", "library", "people", "health", "predictions", "thoughts"]); // and the new tab has its place
  expect((await send(token, "/api/_tabs/health", { ...health, after: "nope" }, "PUT")).body.error).toBe('"after" must be the slug of another tab');
  const log = (await call("schema log", "/api/_log", { token })).body.changes;
  expect(log.slice(0, 3).map((c: any) => [c.tab, c.before === null ? "created" : "changed", c.by])).toEqual([
    ["health", "changed", "service:dots-client-id"], ["thoughts", "created", "service:dots-client-id"], ["body", "changed", "service:dots-client-id"],
  ]);
});

test("a row's page shows its lifts per exercise, and a hidden tab's page renders though no link leads to it", async () => {
  const token = await me();
  const body = await call("page body", "/body", { token }); // hidden, so the crawl never finds it
  expect(body.status).toBe(200);
  writeFileSync(join(artifacts, "page-body.html"), standalone(body.body));
  const chest = (await call("chest", "/api/training?q=tricep", { token })).body.rows[0];
  const row = (await call("row page", `/training/${chest.id}`, { token })).body as string;
  expect(row).toContain('<span class="ex">tricep pushdown</span><span class="sets"><span>50 × 8</span><span>50 × 8</span><span>50 × 8</span></span>');
  expect(row).toContain('<a class="schema" href="/api/_tabs/training">schema</a>');
  expect(row).toContain('<a class="back" href="/training" aria-label="back to training">←</a>'); // a row goes back to its tab
  expect(bar(row).filter((l) => l.on)).toEqual([{ text: "training", href: "/training", on: true }]);
  writeFileSync(join(artifacts, "page-training-row.html"), row);
});

test("people, recommendations and predictions in a browser, on a desktop and an iphone: the map's groups, lines, search, zoom and details, the cards' search, and the bets on their timeline", async () => {
  await inBrowser("pages.ts", artifacts);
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
    expect((await call("training page, where you are", "/training", { token: await me() })).body).toContain(`"today":"${local}"`);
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
  const crawl = Bun.spawn(["node", join(import.meta.dir, "crawl.ts"), `http://localhost:${port}`, await me(), artifacts], { env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(crawl.stdout).text(), new Response(crawl.stderr).text(), crawl.exited]);
  if (code !== 0) throw new Error(`the crawl crashed:\n${err}`);
  expect(JSON.parse(out)).toEqual([]);
}, 300_000);

test("brain links survive a rename, stale saves fail and archives leave search", async () => {
  const token = await dots(), api = "/api/_brain";
  const read = async (path: string) => (await call("read brain",api+path,{token})).body;
  const source = { title:"navigation",topic:"space",body:"[[orbit|path]] and `[[example]]` with [paper](https://example.org/paper.pdf) #science `#ignore`" };
  expect((await send(token,api,{...source,topic:"satellites"})).status).toBe(400);
  const first = await send(token,api,source);
  expect((await send(token,api+"/"+first.body.id,{...source,topic:"satellites",revision:1},"PUT")).status).toBe(400);
  expect(first.status).toBe(201);
  const details = await read("/graph?details");
  expect(details.tags).toEqual([{a:first.body.id,name:"science"}]);
  expect(details.missing).toEqual([{a:first.body.id,name:"orbit"}]);
  expect(details.attachments).toEqual([{a:first.body.id,href:"https://example.org/paper.pdf",title:"paper"}]);
  const note = {title:"orbit",topic:"work",body:"motion"};
  const second = await send(token,api,note);
  const path = "/"+second.body.id;
  expect((await read("?q=orbit")).notes[0].title).toBe("orbit");
  expect((await read(path)).backlinks[0].id).toBe(first.body.id);
  const change = {...note,title:"trajectory",revision:1};
  expect((await send(token,api+path,change,"PUT")).status).toBe(200);
  expect((await send(token,api+path,change,"PUT")).status).toBe(409);
  expect((await read("?q=ORBIT")).notes[0].title).toBe("trajectory");
  expect((await read("?q=orbit&topic=space")).notes).toHaveLength(1);
  expect((await read("/"+first.body.id)).links[0].title).toBe("trajectory");
  expect((await read("/graph")).edges).toContainEqual({a:first.body.id,b:second.body.id});
  expect((await send(token,api+path,{...change,revision:2,archived:1},"PUT")).status).toBe(200);
  expect((await read("?q=orbit&topic=work")).notes).toHaveLength(0);
  expect((await read("?q=motion")).notes).toHaveLength(0);
  expect((await read("?archive=1&q=motion")).notes).toHaveLength(1);
  for (const [topic,title,body] of [
    ["thoughts","Retrieval practice","Recall the route from memory before checking [[navigation]]."],
    ["thoughts","Spacing","Repeat [[Retrieval practice]] after a delay."],
    ["software","Feedback loops","Use [[measurements]] to revise a model."],
    ["software","measurements","Check the scale before using it for [[navigation]]."],
    ["ai","Forecast calibration","Compare predictions with [[measurements]]."],
  ]) expect((await send(token,api,{title,topic,body})).status).toBe(201);
});
test("brain reader, editor, PDF panel and graph on desktop and mobile", async () => { await inBrowser("brain.ts",artifacts); }, 45000);

test("brain agent discovers brain-yeet, saves a learning note and checks links, scope and revisions", async () => {
  const token = await dots(), api = "/api/_brain";
  const get = async (path:string) => (await call("agent reads "+path,path,{token})).body;
  expect(await get("/api/_docs")).toContain("GET /api/_skills/brain-yeet");
  expect(await get("/api/_skills/brain-yeet")).toContain("GET /api/_docs/brain");
  expect(await get("/api/_docs/brain")).toContain("GET /api/_brain/topics");
  const read = (path:string)=>get(api+path);
  const create = async (title:string,topic:string,body:string)=>{
    const result=await send(token,api,{title,topic,body});
    expect(result.status).toBe(201);
    return result.body.id;
  };
  const target=await create("time constants","thoughts","measure the response to a step");
  const bridge=await create("thermal lag","work","compare [[time constants]]");
  expect((await read("?q=thermometer")).notes).toEqual([]);
  expect((await read("?q=thermal&topic=work")).notes[0].id).toBe(bridge);
  expect((await read("/"+bridge)).links[0].id).toBe(target);
  const body="A thermometer takes time to settle because of [[thermal lag]].";
  const id=await create("thermometer","work",body);
  const note=await read("/"+id);
  expect(note.body).toBe(body);
  expect(note.links[0].id).toBe(bridge);
  expect((await read("/"+bridge)).backlinks[0].id).toBe(id);
  expect((await read("/topics")).topics).toContainEqual({topic:"work",related:["thoughts"]});
  expect((await read("/graph?topic=work")).edges).toEqual([{a:id,b:bridge}]);
  expect((await read("/graph?local="+id)).nodes).toHaveLength(2);
  expect((await read("/graph?local="+target+"&depth=2")).nodes).toHaveLength(3);
  expect((await read("/graph?local="+id+"&depth=2&topic=work")).nodes).toHaveLength(2);
  expect((await call("outside topic",api+"/graph?topic=work&local="+target,{token})).status).toBe(404);
  expect((await call("invalid depth",api+"/graph?local="+id+"&depth=6",{token})).status).toBe(400);
  const update={title:note.title,topic:note.topic,body:body+" Wait before reading.",revision:note.revision};
  expect((await send(token,api+"/"+id,update,"PUT")).status).toBe(200);
  expect((await send(token,api+"/"+id,{...update,body},"PUT")).status).toBe(409);
  expect((await read("/"+id)).body).toBe(update.body);
  expect((await read("?q=thermometer")).notes).toHaveLength(1);
  for(let i=0;i<41;i++) await create("sample "+i,"ai","independent observation");
  expect((await read("/topics")).topics).toContainEqual({topic:"ai",related:["software"]});
  expect((await read("/graph?topic=ai")).nodes).toHaveLength(42);
  const page=await read("?topic=ai&q=observation");
  expect(page.notes).toHaveLength(40);
  expect((await read("?topic=ai&q=observation&offset="+page.next_offset)).notes).toHaveLength(1);
},15000);

let stamp=1, beats=0, refreshes=0, brokenWispr=false;
const wispr=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(request){
  const path=new URL(request.url).pathname;
  if(path==="/heartbeat" && request.headers.get("authorization")==="Bearer test-heartbeat"){
    beats++;return new Response("ok");
  }
  if(path==="/token"){
    refreshes++;
    return Response.json({access_token:"fresh",refresh_token:"rotated",expires_in:3600});
  }
  if(request.headers.get("authorization")!=="Bearer fresh")return new Response("",{status:401});
  const {id,method,params}=await request.json() as any;
  if(method==="notifications/initialized")return new Response(null,{status:202});
  if(method==="initialize")return Response.json({id,result:{protocolVersion:"2025-06-18"}});
  const meeting={id:"sample",title:"sample planning",start:"2026-01-03T18:00:00Z",modified_at:"change"+stamp,finalized:true,has_transcript:true};
  if(brokenWispr && params.name==="get_meeting")return new Response("",{status:503});
  const result=params.name==="search_meetings"
    ? {meetings:[{...meeting,id:"locked",history_locked:true},{...meeting,id:"draft",finalized:false},meeting],has_more:false}
    : {...meeting,summary:"summary",transcript:params.arguments.view_transcript.start_char?"second "+stamp:"first \n\n(...truncated, 8 chars remaining; continue with view_transcript.start_char=6...)"};
  return Response.json({id,result:{content:[{type:"text",text:JSON.stringify(result)}]}});
}});

test("scheduled Wispr sync rotates access, joins pages, verifies edits and skips a failed heartbeat",async()=>{
  const key=await crypto.subtle.importKey("raw",new Uint8Array(32),"AES-GCM",false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const sealed=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify({client_id:"test",expires_at:1,refresh_token:"test"})));
  const token=Buffer.from(iv).toString("base64")+"."+Buffer.from(sealed).toString("base64");
  let db: Database|undefined;
  for(const f of new Bun.Glob("**/*.sqlite").scanSync(state)){
    const d=new Database(join(state,f));
    if(d.query("SELECT 1 FROM sqlite_master WHERE name='wispr_sync'").get()){db=d;break}
    d.close();
  }
  if(!db)throw Error("missing test database");
  const d=db;
  d.exec("PRAGMA busy_timeout=3000");
  d.run("INSERT INTO wispr_sync(singleton,session) VALUES(1,?)",token);
  const run=async()=>{
    d.run("UPDATE wispr_sync SET due=0");
    const params=new URLSearchParams({cron:"*/5 * * * *",time:String(Date.now()),format:"json"});
    const r=await fetch("http://localhost:"+port+"/cdn-cgi/local/scheduled?"+params);
    expect(r.status).toBe(brokenWispr ? 500 : 200);
    await r.text();
  };
  const rows=()=>d.query("SELECT b.id,b.body FROM brain b JOIN wispr_notes w ON b.id=w.note").all() as {id:number;body:string}[];
  await run();
  expect(rows()).toHaveLength(1);
  expect(rows()[0].body).toContain("first second 1");
  const old=rows()[0].id;
  await run();
  expect(rows()[0].id).toBe(old);
  expect(refreshes).toBe(1);
  stamp++;
  await run();
  expect(rows()[0].body).toContain("first second 2");
  expect(rows()[0].id).toBe(old);
  d.run("UPDATE brain SET body='manual edit', revision=revision+1 WHERE id=?",old);
  stamp++;
  brokenWispr=true;
  await run();
  expect(beats).toBe(3);
  brokenWispr=false;
  await run();
  expect(beats).toBe(4);
  expect(rows()[0].body).toContain("first second 3");
  expect(d.query("SELECT body FROM brain WHERE id=?").get(old)).toEqual({body:"manual edit"});
  d.close();
},30000);

test("library opens local books and lecture notes, keeps ink aligned and resumes offline", async () => {
  const token = await dots();
  for (const title of ["Astronomy primer","Lunar primer"])
    await send(token, "/api/recommendations", { title, kind: "book", status: "next" });
  await send(token, "/api/recommendations", { title: "Looking up", kind: "movie", status: "on it" });
  await send(token, "/api/recommendations", { title: "Night skies", kind: "book", status: "next" });
  for (const title of ["Southern stars", "Solar storms"])
    await send(token, "/api/recommendations", { title, kind: "movie", status: "next" });
  await inBrowser("library.ts", artifacts);
}, 150_000);

test("library sync protects originals, revisions and deletion", async () => {
  await checkLibrarySync(`http://localhost:${port}`, await me(), await dots(), artifacts);
}, 60_000);

test("adding a book saves its PDF before opening Library", async () => {
  await checkLibraryPdfs(`http://localhost:${port}`, await me(), await dots(), pdfSource);
}, 60_000);
