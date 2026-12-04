// The daily page used the way a person uses it, in real browsers against the running worker: a desktop with a mouse (chromium)
// and an iphone with a finger (webkit). After every change it reads the row back through the api as the planner would, so what
// passes is stored, not only drawn. Run by the e2e test as
//   node test/day.ts <origin> <your jwt> <the planner's jwt> <today> <artifacts dir>
// Writes a screenshot per stage and what it did to <artifacts>/day/. Exits 1 with the first thing that was wrong.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, webkit, type Locator, type Page } from "playwright";

const [origin, mine, planner, today, artifacts] = process.argv.slice(2), out = join(artifacts, "day");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const did: string[] = [], shift = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type Row = Record<string, any>;
async function api(method: string, path: string, body?: Row): Promise<any> {
  const r = await fetch(`${origin}/api/daily${path}`, { method, headers: { "cf-access-jwt-assertion": planner, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const answer = await r.json() as any;
  assert.ok(r.ok, `${method} ${path}: ${JSON.stringify(answer)}`);
  return answer;
}
const plan = async (row: Row): Promise<number> => (await api("POST", "", { level: "day", status: "open", ...row })).row.id;
const row = async (id: number): Promise<Row> => (await api("GET", `/${id}`)).row;
const named = async (title: string): Promise<Row[]> => (await api("GET", `?limit=1000&q=${encodeURIComponent(title)}`)).rows.filter((r: Row) => r.title === title);
/** Waits for what was stored to match: the page saves after it draws. */
async function stored(what: string, read: () => Promise<Row>, want: Row) {
  let last: Row = {};
  for (let i = 0; i < 40; i++) {
    last = await read();
    if (Object.entries(want).every(([k, v]) => last?.[k] === v)) { did.push(`${what}: ${JSON.stringify(want)}`); return last; }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${what}: wanted ${JSON.stringify(want)}, stored ${JSON.stringify(last)}`);
}
const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const card = (page: Page, title: string) => page.locator(".card", { hasText: title }).first();
const block = (page: Page, title: string) => page.locator(".ev", { hasText: title }).first();
/** The middle of something, scrolled into view first. */
async function middle(of: Locator) { await of.scrollIntoViewIfNeeded(); const b = (await of.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b }; }
/** Where on the screen a time is, on a day's hours. The page is never scrolled for it: that would move what is already held. */
const hourAt = (page: Page, date: string, minutes: number) => page.evaluate(([d, m]) => {
  const day = document.querySelector(`[data-date="${d}"]`)!, r = day.getBoundingClientRect(), from = 1440 - (r.height / 54) * 60;
  return { x: r.left + r.width / 2, y: r.top + ((Number(m) - from) / 60) * 54 };
}, [date, minutes] as const);

/** Opens the page as someone would, signed in, with only this site reachable. Anything it throws fails the test. */
async function open(browser: import("playwright").Browser, context: object) {
  const ctx = await browser.newContext({ ...context, timezoneId: "Etc/GMT+8", extraHTTPHeaders: { "cf-access-jwt-assertion": mine } }); // -08:00, the place every seeded time is in
  await ctx.route("**/*", (r) => (r.request().url().startsWith(origin) ? r.fallback() : r.abort()));
  const page = await ctx.newPage(), errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/daily`);
  await page.locator(".calbody").waitFor({ timeout: 10_000 }).catch(() => assert.fail(`the page drew nothing: ${errors.join("; ") || "and threw nothing"}`));
  return { page, errors };
}

/* ---------- a desktop and a mouse ---------- */
{
  const browser = await chromium.launch(), { page, errors } = await open(browser, { viewport: { width: 1280, height: 1600 } });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + 8, from.y + 8); await page.mouse.move(to.x, to.y, { steps: 12 }); await page.waitForTimeout(80); await page.mouse.up(); };

  // today's plan is there: each status in its column, what was carried saying from when, a meeting on the hours but not the board
  assert.doesNotMatch(await column(page, "to do").innerText(), /renew passport/); // carried, so it's folded under today's
  assert.equal(await card(page, "renew passport").isVisible(), false);
  assert.match(await column(page, "done").innerText(), /zone 2 run/);
  assert.equal(await page.locator(".card", { hasText: "standup" }).count(), 0);
  assert.match(await block(page, "standup").innerText(), /09:30 to 10:00/);
  await page.getByText("partly and dropped").click();
  await card(page, "prototype: auth flow").waitFor();
  await page.screenshot({ path: join(out, "desktop-day.png"), fullPage: true });

  // add one, then drag it from the board onto two in the afternoon, then stretch it by an hour
  await page.getByPlaceholder("add a task").fill("call the bank");
  await page.keyboard.press("Enter");
  await stored("added from the box", async () => (await named("call the bank"))[0], { start: today, status: "open", level: "day" });
  const bank = (await named("call the bank"))[0].id;
  const held = await middle(card(page, "call the bank")), two = await hourAt(page, today, 14 * 60);
  await drag({ x: held.x, y: held.box.y + 4 }, { x: two.x, y: two.y + 6 });
  await stored("dragged onto 14:00", () => row(bank), { start: `${today}T14:00-08:00`, end: `${today}T14:30-08:00`, block: "afternoon" });
  const b = await middle(block(page, "call the bank"));
  await drag({ x: b.x, y: b.box.y + b.box.height - 3 }, { x: b.x, y: b.box.y + b.box.height - 3 + 54 });
  await stored("its edge dragged an hour down", () => row(bank), { start: `${today}T14:00-08:00`, end: `${today}T15:30-08:00` });
  await page.screenshot({ path: join(out, "desktop-placed.png"), fullPage: true });

  // a task still open from a day that's over: working on it plans it again today, and that day keeps its record
  await page.getByRole("searchbox").fill("renew pass"); // a search opens the fold that has it, and shuts it after
  await card(page, "renew passport").waitFor();
  await page.getByRole("searchbox").fill("");
  await card(page, "renew passport").waitFor({ state: "hidden" });
  await page.getByText("from earlier days").click();
  assert.match(await card(page, "renew passport").innerText(), /from /);
  await page.screenshot({ path: join(out, "desktop-earlier.png"), fullPage: true });
  const [passport] = await named("renew passport"), was = passport.start;
  await drag(await middle(card(page, "renew passport")), await middle(column(page, "in progress")));
  await stored("the old day's record", () => row(passport.id), { status: "dropped", start: was });
  assert.match((await row(passport.id)).result, /^moved to \d+ \w{3}$/);
  await stored("planned again today", async () => (await named("renew passport")).find((r) => r.id !== passport.id)!, { status: "in progress", start: today, why: "expires in march" });

  // an old one let go on to do is planned for today as it is
  const lamp = await plan({ title: "fix the lamp", start: shift(-3) });
  await page.reload();
  await page.getByText("from earlier days").click();
  await drag(await middle(card(page, "fix the lamp")), await middle(column(page, "to do")));
  await stored("the lamp's old day", () => row(lamp), { status: "dropped", start: shift(-3) });
  await stored("the lamp planned for today", async () => (await named("fix the lamp")).find((r) => r.id !== lamp)!, { status: "open", start: today });
  await column(page, "to do").locator(".card", { hasText: "fix the lamp" }).waitFor();

  // opened: tick a line, change the words and what it feeds, push it to tomorrow
  const ticket = await plan({ title: "plan the launch", start: today, description: "two parts.\n[ ] write it\n[ ] send it", serves: "finish chapter 3" });
  await page.reload();
  await page.getByRole("button", { name: "plan the launch", exact: true }).first().click();
  const sheet = page.locator("dialog");
  await sheet.getByLabel("write it").click();
  await stored("ticked", () => row(ticket), { description: "two parts.\n[x] write it\n[ ] send it" });
  await page.screenshot({ path: join(out, "desktop-sheet.png") });
  await sheet.getByRole("button", { name: "edit" }).click();
  await sheet.getByLabel("title").fill("plan the launch post");
  await sheet.getByLabel("feeds").selectOption("4 zone 2 runs");
  await sheet.getByLabel("done when").fill("it's scheduled </script><b>");
  await sheet.getByRole("button", { name: "save" }).click();
  await stored("reworded", () => row(ticket), { title: "plan the launch post", serves: "4 zone 2 runs", done_when: "it's scheduled </script><b>", description: "two parts.\n[x] write it\n[ ] send it" });
  await sheet.getByLabel("day").fill(shift(1));
  await stored("pushed to tomorrow", () => row(ticket), { start: shift(1), status: "open" });
  await sheet.getByRole("button", { name: "close" }).click();
  assert.equal(await card(page, "plan the launch post").count(), 0);
  await page.goto(`${origin}/daily/${shift(1)}`); // what was written into it can't break the page it's stored in
  await card(page, "plan the launch post").waitFor();
  await page.goto(`${origin}/daily`);

  // you and the planner change the same task at the same moment: both changes are kept
  await page.route("**/api/daily/*", async (r) => { if (r.request().method() === "PATCH") await api("PATCH", `/${bank}`, { why: "the planner's own words" }); await r.fallback(); });
  await card(page, "call the bank").getByRole("button", { name: /make it in progress/ }).click();
  await stored("both writers' changes", () => row(bank), { status: "in progress", why: "the planner's own words", start: `${today}T14:00-08:00` });
  await page.unroute("**/api/daily/*");

  // a save that fails: the task goes back and the page says so
  await page.route("**/api/daily/*", (r) => r.abort());
  await card(page, "call the bank").getByRole("button", { name: /make it done/ }).click();
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").innerText(), /not saved: no connection/);
  assert.equal(await column(page, "in progress").locator(".card", { hasText: "call the bank" }).count(), 1);
  assert.equal((await row(bank)).status, "in progress");
  did.push("a failed save put the task back and said so");
  await page.screenshot({ path: join(out, "desktop-failed-save.png"), fullPage: true });
  await page.unroute("**/api/daily/*");

  // the planner changes the day while it's open: coming back to the page shows it
  await api("PATCH", `/${bank}`, { title: "call the bank about the card" });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await card(page, "call the bank about the card").waitFor();

  // search dims what doesn't match and finds other days
  await page.getByRole("searchbox").fill("flip turns");
  await page.locator(".others", { hasText: "pool, flip turns" }).waitFor();
  assert.ok(await card(page, "groceries").evaluate((n) => n.classList.contains("nomatch")));
  await page.getByRole("searchbox").fill("");

  // the calendar on its own: move a block to another day of the week, then the month, then back to where it was opened
  await page.getByRole("link", { name: "calendar", exact: true }).click();
  await page.locator(".full1").waitFor();
  const days: string[] = await page.locator("[data-date]").evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.date!));
  assert.equal(days.length, 7); assert.ok(days.includes(today));
  const other = days.find((d) => d > today) ?? shift(7);
  if (!days.includes(other)) { // today is sunday: the next day is on the next page, so move it there first
    await api("PATCH", `/${bank}`, { start: `${other}T14:00-08:00`, end: `${other}T15:30-08:00` });
    await page.getByRole("link", { name: "later" }).click(); await page.locator(`[data-date="${other}"]`).waitFor();
  }
  const to = days.includes(other) ? other : shift(6), grab = await middle(block(page, "call the bank")), ten = await hourAt(page, to, 10 * 60);
  await drag({ x: grab.x, y: grab.box.y + 20 }, { x: ten.x, y: ten.y + 20 });
  await stored("dragged to another day of the week", () => row(bank), { start: `${to}T10:00-08:00`, end: `${to}T11:30-08:00`, block: "morning" });
  await page.screenshot({ path: join(out, "desktop-week.png") });
  await page.getByRole("link", { name: "month" }).click();
  await page.locator(".fm").waitFor();
  await page.locator(`[data-cell="${to}"]`, { hasText: "10:00 call the bank" }).waitFor();
  await page.screenshot({ path: join(out, "desktop-month.png") });
  await page.keyboard.press("Escape");
  await page.locator(".day2").waitFor();
  assert.equal(new URL(page.url()).pathname, "/daily");
  assert.deepEqual(errors, []);
  await browser.close();
}

/* ---------- an iphone and a finger ---------- */
{
  const browser = await webkit.launch(), id = await plan({ title: "stretch the hips", start: today, block: "evening" }), { page, errors } = await open(browser, devices["iPhone 13"]);
  await page.screenshot({ path: join(out, "phone-day.png"), fullPage: true });
  // playwright has no finger drag, so the same touch events a finger makes are sent: press, hold, move, let go
  const touch = (type: string, at: { x: number; y: number }) => page.evaluate(([kind, x, y]) => {
    const w = window as any, target: Element = kind === "touchstart" ? (w.finger = document.elementFromPoint(Number(x), Number(y))!) : w.finger;
    const point = { identifier: 1, target, clientX: x, clientY: y, pageX: Number(x) + scrollX, pageY: Number(y) + scrollY }, e = new TouchEvent(String(kind), { bubbles: true, cancelable: true });
    Object.defineProperties(e, { touches: { value: kind === "touchend" ? [] : [point] }, targetTouches: { value: kind === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
    target.dispatchEvent(e);
  }, [type, at.x, at.y] as const);
  const from = await middle(card(page, "stretch the hips")), start = { x: from.x, y: from.box.y + 6 };
  // a quick move is a scroll, never a pick up
  await touch("touchstart", start); await touch("touchmove", { x: start.x, y: start.y + 40 }); await page.waitForTimeout(300);
  assert.equal(await page.locator(".lifted").count(), 0); await touch("touchend", start);
  await touch("touchstart", start); await page.waitForTimeout(300); await touch("touchmove", { x: start.x, y: start.y + 10 });
  await page.locator(".lifted").waitFor();
  const goal = await middle(column(page, "in progress"));
  // scrolling to the column moved the page under the finger; the finger goes to where the column is now
  for (const part of [0.5, 1]) await touch("touchmove", { x: goal.x, y: start.y + (goal.y - start.y) * part });
  await page.locator(".col.over").waitFor(); await page.waitForTimeout(80);
  await touch("touchend", goal);
  await stored("held and dragged with a finger", () => row(id), { status: "in progress", start: today, block: "evening" });
  // the board is beside the day here too, so a finger can carry a card straight onto an hour
  const [side, day] = [(await page.locator(".side").boundingBox())!, (await page.locator(".cal2").boundingBox())!];
  assert.ok(side.x + side.width <= day.x && Math.abs(side.y - day.y) < 2, "the board isn't beside the day on a phone");
  const again = await middle(card(page, "stretch the hips")), hold = { x: again.x, y: again.box.y + 6 }, nine = await hourAt(page, today, 9 * 60);
  await touch("touchstart", hold); await page.waitForTimeout(300); await touch("touchmove", { x: hold.x, y: hold.y + 10 });
  await page.locator(".lifted").first().waitFor();
  for (const part of [0.5, 1]) await touch("touchmove", { x: hold.x + (nine.x - hold.x) * part, y: hold.y + (nine.y + 6 - hold.y) * part });
  await page.locator(".landing").waitFor(); await page.waitForTimeout(80);
  await page.screenshot({ path: join(out, "phone-dragging.png") });
  await touch("touchend", nine);
  await stored("carried onto 09:00 with a finger", () => row(id), { status: "in progress", start: `${today}T09:00-08:00`, end: `${today}T09:30-08:00`, block: "morning" });
  await page.screenshot({ path: join(out, "phone-placed.png"), fullPage: true });
  await card(page, "stretch the hips").getByRole("button", { name: /make it done/ }).tap();
  await stored("tapped done", () => row(id), { status: "done" });
  await card(page, "stretch the hips").getByRole("button", { name: "stretch the hips", exact: true }).tap();
  await page.locator("dialog").waitFor();
  await page.screenshot({ path: join(out, "phone-sheet.png") });
  await page.locator("dialog").getByRole("button", { name: "close" }).tap();
  await page.getByRole("link", { name: "calendar", exact: true }).tap();
  await page.locator(".full1").waitFor(); await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, "phone-week.png") });
  assert.deepEqual(errors, []);
  await browser.close();
}
writeFileSync(join(out, "report.json"), JSON.stringify({ ranAt: new Date().toISOString(), did }, null, 1));
