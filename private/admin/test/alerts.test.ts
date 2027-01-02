// End to end: the built worker in workerd (cloudflare's runtime) on a local d1, with the timer fired by hand. The internet is
// faked, so each service can be broken on purpose, and so is the mail server, so a send can fail. Every email that went out
// is written to test/artifacts/alerts.json.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";

const root = new URL("..", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const MIN = 60_000, HOUR = 60 * MIN;
type Email = { from: { email: string }; to: string; subject: string; text: string };

const broken = new Set<string>(); // hostnames that answer 530, the way cloudflare does when it can't reach the tunnel
let mailDown = false, messagesStatus = 200;
const inbox: Email[] = [];
const log: { run: string; email: Email | null }[] = [];

const mf = new Miniflare(convertV4MiniflareOptions({
  workers: [
    {
      name: "admin",
      modules: [{ type: "ESModule", path: "index.js", contents: read(".cloudflare/output/v1/workers/default/bundle/index.js") }],
      compatibilityDate: "2026-11-01",
      d1Databases: ["DB"],
      serviceBindings: { SELF: "admin", EMAIL: { name: "mail", entrypoint: "Mail" } },
      bindings: { ACCESS_CLIENT_ID: "id", ACCESS_CLIENT_SECRET: "secret", HEARTBEAT_KEY: "key" },
      outboundService: (request: { url: string; headers: Headers }) => {
        const url = new URL(request.url);
        if (url.hostname === "messages.adhikrish.cloud") {
          const authorized = request.headers.get("CF-Access-Client-Id") === "id" && request.headers.get("CF-Access-Client-Secret") === "secret";
          return new Response("{}", { status: url.pathname === "/health" && authorized ? messagesStatus : 503 });
        }
        return new Response("{}", { status: broken.has(url.hostname) ? 530 : 200 });
      },
    },
    {
      name: "mail",
      modules: true,
      compatibilityDate: "2026-11-01",
      script: `import { WorkerEntrypoint } from "cloudflare:workers";
        export class Mail extends WorkerEntrypoint {
          async send(message) {
            const r = await fetch("http://mail/", { method: "POST", body: JSON.stringify(message) });
            if (!r.ok) throw new Error("E_INTERNAL_SERVER_ERROR");
            return { messageId: "1" };
          }
        }
        export default {}`,
      outboundService: async (request: { json(): Promise<unknown> }) => {
        if (mailDown) return new Response("no", { status: 500 });
        inbox.push((await request.json()) as Email);
        return new Response("ok");
      },
    },
  ],
}));

// The real clock decides when a heartbeat was sent, so the timer's clock starts there too.
let now = Date.now();
/** One run of the 5-minute timer. Returns the emails it sent. */
async function run(what: string): Promise<Email[]> {
  now += 5 * MIN;
  const had = inbox.length;
  await (await mf.getWorker("admin")).scheduled({ scheduledTime: new Date(now), cron: "*/5 * * * *" });
  const sent = inbox.slice(had);
  log.push(...(sent.length ? sent : [null]).map((email) => ({ run: what, email })));
  return sent;
}
const report = () => mf.dispatchFetch("https://uptime.adhikrish.cloud/_heartbeat/meeting%20backup", { method: "POST", headers: { authorization: "Bearer key" } });

before(async () => {
  const db = await mf.getD1Database("DB", "admin");
  for (const file of readdirSync(new URL("migrations/", root)).sort()) {
    const statements = read(`migrations/${file}`).replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
    for (const statement of statements) await db.prepare(statement).run();
  }
  assert.equal((await report()).status, 200);
});
after(async () => {
  mkdirSync(new URL("test/artifacts/", root), { recursive: true });
  writeFileSync(new URL("test/artifacts/alerts.json", root), JSON.stringify(log, null, 2));
  await mf.dispose();
});

test("an email when a service goes down, one when it's back, and nothing else", async () => {
  assert.deepEqual(await run("all up"), []);
  const page = await (await mf.dispatchFetch("https://uptime.adhikrish.cloud/")).text();
  assert.doesNotMatch(page, /dns[.]adhikrish[.]cloud|adguard/i);
  assert.match(page, /system stats/);
  assert.ok(page.includes('<a href="https://messages.adhikrish.cloud/"><span><i class="dot up"></i>messages</span>'));
  assert.match(page, /senior intern connector/);
  assert.doesNotMatch(page, /meeting backup|wispr/i);

  broken.add("immich.adhikrish.cloud");
  assert.deepEqual(await run("immich fails once"), []);
  broken.clear();
  assert.deepEqual(await run("immich answers again: a blip"), []);

  // The box dies. Every self-hosted app goes red in the same run, and that's one email.
  const box = ["npm", "dns", "immich", "backrest", "files", "stats"].map((h) => `${h}.adhikrish.cloud`);
  box.forEach((h) => broken.add(h));
  assert.deepEqual(await run("the box is off, first run"), []);
  const [down, ...more] = await run("the box is off, second run");
  assert.equal(more.length, 0);
  assert.equal(down.subject, "down: npm, adguard, immich, backrest, files, system stats");
  assert.match(down.text, /^immich is down: tunnel unreachable$/m);
  assert.deepEqual([down.from.email, down.to], ["alerts@uptime.adhikrish.cloud", "contact@adhikrish.cloud"]);
  for (let i = 3; i <= 14; i++) assert.deepEqual(await run(`the box is off, run ${i}`), []);

  // One app comes back while another service goes down: both changes, one email.
  broken.add("seniorintern.adhikrish.cloud");
  assert.deepEqual(await run("senior intern fails once"), []);
  broken.delete("immich.adhikrish.cloud");
  const both = await run("immich is back, senior intern fails twice");
  assert.deepEqual(both.map((e) => e.subject), ["down: senior intern; recovered: immich"]);
  assert.match(both[0].text, /^immich is back, after 75 min$/m);

  // The mail server is down when everything recovers: the run fails, and the next one sends it.
  broken.clear();
  mailDown = true;
  assert.deepEqual(await run("all back, the email won't send"), []);
  mailDown = false;
  const retried = await run("all up, the email is tried again");
  assert.equal(retried.length, 1);
  assert.match(retried[0].subject, /^recovered: senior intern, npm, adguard, backrest, files, system stats$/);
  assert.deepEqual(await run("all up"), []);
});

test("a job that stops reporting, then reports", async () => {
  now += 36 * HOUR;
  assert.deepEqual(await run("36 hours without a report"), []);
  const late = await run("still none");
  assert.deepEqual(late.map((e) => e.subject), ["down: meeting backup"]);
  assert.match(late[0].text, /^meeting backup is down: no report in 37h$/m);
  assert.deepEqual(await run("still none"), []);

  assert.equal((await report()).status, 200);
  now = Date.now();
  const db = await mf.getD1Database("DB", "admin");
  await db.prepare("DELETE FROM probes WHERE at > ?").bind(now).run(); // the timer's clock went back to the report's
  assert.deepEqual((await run("it reported")).map((e) => e.subject), ["recovered: meeting backup"]);
});

test("messages needs an authenticated, connected health response", async () => {
  messagesStatus = 403;
  assert.deepEqual(await run("messages access refused"), []);
  assert.deepEqual((await run("messages still refused")).map(e => e.subject), ["down: messages"]);
  messagesStatus = 503;
  assert.deepEqual(await run("WhatsApp disconnected"), []);
  messagesStatus = 200;
  assert.deepEqual((await run("WhatsApp connected")).map(e => e.subject), ["recovered: messages"]);
});

test("the Singapore probe skips Messages and still checks the ThinkPad", async () => {
  const at = now + MIN;
  const response = await mf.dispatchFetch(`https://uptime.adhikrish.cloud/_probe?at=${at}`, { headers: { "x-probe-key": "secret" } });
  assert.equal(response.status, 200);
  const db = await mf.getD1Database("DB", "admin");
  const { results } = await db.prepare("SELECT service FROM probes WHERE at = ?").bind(at).all();
  assert.ok(results.some(row => row.service === "immich"));
  assert.ok(!results.some(row => row.service === "messages"));
});
