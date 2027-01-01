// The daily, weekly and visions pages used the way a person uses it, in real browsers against the running worker: a desktop with a mouse (chromium)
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
/** The middle of something, scrolled into view first. A card just added is drawn again when its real id arrives, so one that went away is looked for once more. */
async function middle(of: Locator) { await of.scrollIntoViewIfNeeded().catch(() => of.scrollIntoViewIfNeeded()); const b = (await of.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b }; }
/** Where on the screen a time is, on a day's hours. The page is never scrolled for it: that would move what is already held. */
const hourAt = (page: Page, date: string, minutes: number) => page.evaluate(([d, m]) => {
  const day = document.querySelector(`[data-date="${d}"]`)!, r = day.getBoundingClientRect(), from = 1440 - r.height; // a minute is a pixel
  return { x: r.left + r.width / 2, y: r.top + Number(m) - from };
}, [date, minutes] as const);

/** Opens the page as someone would, signed in, with only this site reachable. Anything it throws fails the test. */
async function open(browser: import("playwright").Browser, context: object) {
  const ctx = await browser.newContext({ ...context, timezoneId: process.env.TZ, extraHTTPHeaders: { "cf-access-jwt-assertion": mine } }); // the zone the e2e test pins: -08:00, the place every seeded time is in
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

  // how much time is left, falling
  const left = page.locator(".life b"), first = await left.innerText();
  assert.match(first, /^\d\d\.\d{8}%$/);
  await page.waitForFunction((was) => parseFloat(document.querySelector(".life b")!.textContent!) < parseFloat(was), first);
  // today's plan is there: each status in its column, what's left from earlier in the backlog, a meeting on the hours but not the board
  assert.match(await column(page, "backlog").innerText(), /renew passport/);
  assert.doesNotMatch(await column(page, "to do").innerText(), /renew passport/);
  assert.match(await column(page, "done").innerText(), /zone 2 run/);
  assert.equal(await page.locator(".card", { hasText: "standup" }).count(), 0);
  assert.match(await page.locator("#page-data").textContent() ?? "", /T09:30-08:00","end":"[^"]*T10:00-08:00"/); // what the page came with
  await page.locator(".ev.theirs", { hasText: "09:15 to 10:00" }).waitFor(); // and what his calendar says now, with no reload
  assert.equal(await page.locator(".ev", { hasText: "standup" }).count(), 1);
  assert.deepEqual(await page.locator(`[data-cell="${today}"]`).allInnerTexts(), ["trip"]); // what lasts all day is above the hours
  assert.equal(await column(page, "done").locator("details, .card:not(.done)").count(), 0);
  assert.equal(await card(page, "prototype: auth flow").count(), 0);
  await page.screenshot({ path: join(out, "desktop-day.png"), fullPage: true });

  // three days, and the arrows move them without moving the board
  const shown = () => page.locator(".calday").evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.date));
  assert.deepEqual(await shown(), [0, 1, 2].map(shift));
  await page.getByRole("button", { name: "a day later" }).click();
  assert.deepEqual(await shown(), [1, 2, 3].map(shift));
  assert.match(await column(page, "done").innerText(), /zone 2 run/);
  await page.getByRole("button", { name: "a day earlier" }).click();
  // a meeting opens beside itself, and a press anywhere else shuts it
  const sheet = page.locator(".pop");
  await page.locator(".ev.theirs", { hasText: "standup" }).click();
  assert.match(await sheet.innerText(), /^standup\s+\w{3} \d+ \w{3}, 09:15 to 10:00\s+the long table by the window/);
  await page.mouse.click(4, 4);
  await sheet.waitFor({ state: "detached" });

  // add one, then drag it from the board onto two in the afternoon, then stretch it by an hour
  await column(page, "to do").locator("button.pill").filter({ hasText: "to do" }).click();
  await page.getByLabel("a new task").fill("call the bank");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await stored("added from the box", async () => (await named("call the bank"))[0], { start: today, status: "open", level: "day" });
  const bank = (await named("call the bank"))[0].id;
  const held = await middle(card(page, "call the bank")), two = await hourAt(page, today, 14 * 60);
  await drag(held, { x: two.x, y: two.y + 15 });
  await stored("dragged onto 14:00", () => row(bank), { start: `${today}T14:00-08:00`, end: `${today}T14:30-08:00`, block: "afternoon" });
  const b = await middle(block(page, "call the bank"));
  await drag({ x: b.x, y: b.box.y + b.box.height - 3 }, { x: b.x, y: b.box.y + b.box.height - 3 + 60 });
  await stored("its edge dragged an hour down", () => row(bank), { start: `${today}T14:00-08:00`, end: `${today}T15:30-08:00` });
  await page.screenshot({ path: join(out, "desktop-placed.png"), fullPage: true });

  // one with no day yet: written into the backlog, put on tomorrow's hours, put back
  await page.getByRole("button", { name: "add to backlog" }).click();
  await page.getByLabel("a new task").fill("learn to weld");
  await page.mouse.click(4, 4); // leaving keeps what was typed
  const weld = await stored("added to the backlog", async () => (await named("learn to weld"))[0], { status: "open", level: "day", start: undefined });
  const eleven = await hourAt(page, shift(1), 11 * 60);
  await drag(await middle(card(page, "learn to weld")), { x: eleven.x, y: eleven.y + 15 });
  await stored("from the backlog onto tomorrow", () => row(weld.id), { status: "open", start: `${shift(1)}T11:00-08:00`, end: `${shift(1)}T11:30-08:00`, block: "morning" });
  assert.equal((await named("learn to weld")).length, 1, "it had no day to leave a record in");
  await drag(await middle(block(page, "learn to weld")), await middle(column(page, "backlog").locator("header")));
  await stored("and back", () => row(weld.id), { status: "open", start: undefined, end: undefined, block: undefined });
  // Cancelling a deletion preserves the task. A failed deletion restores it.
  const disposable = await plan({ title: "check the print proof", start: today, serves: "finish chapter 3" });
  await page.reload();
  await card(page, "check the print proof").click();
  const trash = sheet.getByRole("button", { name: "delete task" });
  assert.deepEqual(await sheet.locator(".pick button").allTextContents(), ["backlog", "to do", "in progress", "done"]);
  await sheet.screenshot({ path: join(out, "task-actions.png") });
  page.once("dialog", d => d.dismiss());
  await trash.click();
  assert.equal((await row(disposable)).title, "check the print proof");
  await page.route(`**/api/daily/${disposable}`, r => r.abort());
  page.once("dialog", d => d.accept());
  await trash.click();
  await page.getByRole("alert").waitFor();
  await page.unroute(`**/api/daily/${disposable}`);
  await card(page, "check the print proof").click();
  page.once("dialog", d => d.accept());
  await trash.click();
  await stored("deleted only the task", async () => ({ count: (await named("check the print proof")).length }), { count: 0 });
  assert.ok((await named("finish chapter 3")).length > 0);
  // one missed on two days waits once, as the later one
  await plan({ title: "water the plants", start: shift(-5) }); await plan({ title: "water the plants", start: shift(-2) });
  await page.reload();
  assert.equal(await column(page, "backlog").locator(".card", { hasText: "water the plants" }).count(), 1);

  // a task still open from a day that's over: working on it plans it again today, and that day keeps its record
  await card(page, "renew passport").click();
  assert.match(await sheet.innerText(), /^renew passport\s+from \w{3} \d/);
  await page.keyboard.press("Escape");
  const [passport] = await named("renew passport"), was = passport.start;
  await drag(await middle(card(page, "renew passport")), await middle(column(page, "in progress")));
  await stored("the old day's record", () => row(passport.id), { status: "dropped", start: was });
  assert.match((await row(passport.id)).result, /^moved to \d+ \w{3}$/);
  await stored("planned again today", async () => (await named("renew passport")).find((r) => r.id !== passport.id)!, { status: "in progress", start: today, why: "expires in march" });

  // an old one let go on to do is planned for today as it is
  const lamp = await plan({ title: "fix the lamp", start: shift(-3) });
  await page.reload();
  await drag(await middle(card(page, "fix the lamp")), await middle(column(page, "to do")));
  await stored("the lamp's old day", () => row(lamp), { status: "dropped", start: shift(-3) });
  await stored("the lamp planned for today", async () => (await named("fix the lamp")).find((r) => r.id !== lamp)!, { status: "open", start: today });
  await column(page, "to do").locator(".card", { hasText: "fix the lamp" }).waitFor();

  // opened: tick a line, change the words and keep the goal, push it to tomorrow
  const ticket = await plan({ title: "plan the launch", start: today, description: "two parts.\n[ ] write it\n[ ] send it", serves: "finish chapter 3", done_when: "it's scheduled </script><b>" });
  await page.reload();
  await card(page, "plan the launch").click();
  await sheet.getByLabel("write it").click();
  await stored("ticked", () => row(ticket), { description: "two parts.\n[x] write it\n[ ] send it" });
  await page.screenshot({ path: join(out, "desktop-sheet.png") });
  assert.equal(await sheet.getByRole("button", { name: "edit", exact: true }).count(), 0);
  await sheet.getByRole("button", { name: "send it" }).click({ position: { x: 1, y: 8 } });
  assert.ok(await sheet.getByLabel("notes").evaluate(el => el === document.activeElement));
  assert.equal(await sheet.getByLabel("notes").evaluate(el => (el as HTMLTextAreaElement).selectionStart), "two parts.\n[x] write it\n[ ] ".length);
  await sheet.getByRole("button", { name: "cancel" }).click();
  await sheet.getByRole("button", { name: "plan the launch", exact: true }).click();
  assert.ok(await sheet.getByLabel("title").evaluate(el => el === document.activeElement));
  assert.equal(await sheet.locator("details, summary, select").count(), 0);
  assert.equal(await sheet.getByRole("textbox").count(), 2);
  assert.ok((await sheet.getByLabel("notes").boundingBox())!.height > 150);
  assert.equal(await sheet.getByRole("button", { name: "save" }).evaluate(b => getComputedStyle(b).textDecorationLine), "none");
  await sheet.screenshot({ path: join(out, "desktop-editor.png") });
  await sheet.getByLabel("title").fill("plan the launch post");
  await page.mouse.click(4, 4); // clicking away keeps the words, like save
  await stored("reworded", () => row(ticket), { title: "plan the launch post", serves: "finish chapter 3", done_when: "it's scheduled </script><b>", description: "two parts.\n[x] write it\n[ ] send it" });
  await card(page, "plan the launch post").click();
  await sheet.getByLabel("day").fill(shift(1));
  await stored("pushed to tomorrow", () => row(ticket), { start: shift(1), status: "open" });
  await page.keyboard.press("Escape");
  assert.equal(await card(page, "plan the launch post").count(), 0);
  await page.goto(`${origin}/daily/${shift(1)}`); // what was written into it can't break the page it's stored in
  await card(page, "plan the launch post").waitFor();
  await page.goto(`${origin}/daily`);

  // you and the planner change the same task at the same moment: both changes are kept
  await page.route("**/api/daily/*", async (r) => { if (r.request().method() === "PATCH") await api("PATCH", `/${bank}`, { why: "the planner's own words" }); await r.fallback(); });
  await card(page, "call the bank").click();
  await sheet.getByRole("button", { name: "in progress" }).click();
  await stored("both writers' changes", () => row(bank), { status: "in progress", why: "the planner's own words", start: `${today}T14:00-08:00` });
  await page.unroute("**/api/daily/*");

  // a save that fails: the task goes back and the page says so
  await page.route("**/api/daily/*", (r) => r.abort());
  await sheet.getByRole("button", { name: "done", exact: true }).click();
  await page.getByRole("alert").waitFor();
  assert.match(await page.getByRole("alert").innerText(), /not saved: no connection/);
  assert.equal(await column(page, "in progress").locator(".card", { hasText: "call the bank" }).count(), 1);
  assert.equal((await row(bank)).status, "in progress");
  did.push("a failed save put the task back and said so");
  await page.screenshot({ path: join(out, "desktop-failed-save.png"), fullPage: true });
  await page.unroute("**/api/daily/*");
  await page.keyboard.press("Escape");

  // the planner changes the day while it's open: coming back to the page shows it
  await api("PATCH", `/${bank}`, { title: "call the bank about the card" });
  // his calendars are asked at the same time. their answer starts first and ends last, the new tasks come in between: the meetings must not bring back the old ones
  await page.evaluate(() => {
    const json = Response.prototype.json;
    Response.prototype.json = async function () {
      const said = await json.call(this);
      if (this.url.includes("/api/_meetings")) { await new Promise((r) => setTimeout(r, 1500)); setTimeout(() => { document.body.dataset.met = "yes"; }, 100); }
      return said;
    };
  });
  await page.route(`${origin}/daily`, async (r) => { await new Promise((go) => setTimeout(go, 700)); await r.fallback(); });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await card(page, "call the bank about the card").waitFor();
  await page.locator("body[data-met]").waitFor();
  assert.equal(await card(page, "call the bank about the card").count(), 1, "the planner's words are still there after the meetings came");
  await page.unroute(`${origin}/daily`);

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

  /* the weekly page: each week a list of goals, newest first, each with the vision it feeds and the tasks that feed it */
  const goal = await plan({ title: "ship the billing page", level: "week", start: shift(-4), end: shift(2), serves: "founding a decacorn" });
  const stub = await plan({ title: "billing stub", start: today, serves: "ship the billing page" }), other2 = await plan({ title: "long run", start: today, serves: "4 zone 2 runs" });
  await plan({ title: "billing sketch", start: shift(-2), serves: "ship the billing page" });
  await plan({ title: "post the parcel", start: today });
  const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const line = (name: string) => page.locator(".wk.now").locator(`.goal[data-goal="${slug(name)}"]`), tasksOf = async (name: string) => line(name).locator(".gt li").allInnerTexts();
  await page.goto(`${origin}/daily/week`);
  // A home screen update must wait even after the keyboard is dismissed.
  const addDraft = page.locator("form.add input").first();
  const version = Number(await page.locator("script[data-version]").getAttribute("data-version"));
  await page.route("**/version.txt", route => route.fulfill({ body: String(version + 1) }));
  await addDraft.fill("unfinished");
  await addDraft.blur();
  const checked = page.waitForResponse("**/version.txt", { timeout: 5000 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await checked;
  await page.waitForTimeout(2000);
  assert.equal(await addDraft.inputValue(), "unfinished");
  const updated = page.waitForEvent("load", { timeout: 8000 });
  await addDraft.fill("");
  await addDraft.blur();
  await updated;
  await page.unroute("**/version.txt");
  await addDraft.waitFor();

  await line("ship the billing page").waitFor();
  assert.equal(await page.locator(".wk").count(), 4);
  assert.ok(await page.locator(".wk").first().evaluate((n) => n.classList.contains("now")), "this week isn't first");
  const order = await page.locator(".wk.now .goal").evaluateAll((ns) => ns.map((n) => n.getAttribute("data-goal")));
  assert.deepEqual(order.slice(0, 2), ["no-protected-deep-work-time", "two-3-hour-mornings-on-the-prototype"]); // the bottleneck, then what attacks it
  assert.ok(order.indexOf("learn-flip-turns") > order.indexOf("ship-the-billing-page")); // carried, so after this week's own
  assert.match(await line("no protected deep work time").locator(".gv").innerText(), /bottleneck, founding a decacorn/);
  assert.match(await line("two 3-hour mornings on the prototype").locator(".gv").innerText(), /no protected deep work time, founding a decacorn/); // through the bottleneck
  assert.equal(await line("finish chapter 3").locator(".gv.none").innerText(), "feeds no vision");
  assert.deepEqual((await tasksOf("ship the billing page")).sort(), ["billing sketch", "billing stub"]);
  assert.match(await page.locator(".wk.now .loose").innerText(), /tasks that feed no goal[\s\S]*post the parcel/);
  await page.screenshot({ path: join(out, "desktop-weeks.png"), fullPage: true });
  // writing notes keeps the task linked to its goal
  await page.locator(".wk.now .gt li", { hasText: "long run" }).getByRole("button", { name: "long run", exact: true }).click();
  await sheet.getByRole("button", { name: "write notes here…", exact: true }).click();
  await sheet.getByLabel("notes").fill("easy pace");
  await sheet.getByRole("button", { name: "save" }).click();
  await stored("task kept its goal", () => row(other2), { start: today, serves: "4 zone 2 runs", description: "easy pace" });
  await page.keyboard.press("Escape");
  // a goal opened: a new title takes its tasks along, and the bottleneck moves
  await line("ship the billing page").getByRole("button", { name: "ship the billing page", exact: true }).click();
  await sheet.getByRole("button", { name: "ship the billing page", exact: true }).click();
  await sheet.getByLabel("title").fill("ship billing");
  await sheet.getByRole("button", { name: "save" }).click();
  await stored("the goal reworded", () => row(goal), { title: "ship billing", serves: "founding a decacorn" });
  await stored("its task followed", () => row(stub), { serves: "ship billing" });
  await sheet.getByRole("button", { name: "make it the bottleneck" }).click();
  await stored("the new bottleneck", () => row(goal), { bottleneck: "yes" });
  const [limit] = await named("no protected deep work time");
  await stored("the old one isn't any more", () => row(limit.id), { bottleneck: undefined });
  await page.screenshot({ path: join(out, "desktop-goal.png") });
  await page.keyboard.press("Escape");
  assert.deepEqual((await tasksOf("ship billing")).sort(), ["billing sketch", "billing stub"]); // nothing was left behind
  // add a goal; finish one from its circle; take a carried one along
  await page.getByPlaceholder("add a goal").first().fill("sleep by eleven");
  await page.keyboard.press("Enter");
  const added = await stored("a goal added", async () => (await named("sleep by eleven"))[0], { level: "week", start: shift(-4), end: shift(2), status: "open" });
  await line("sleep by eleven").getByRole("button", { name: /make it in progress/ }).click();
  await stored("its circle tapped", () => row(added.id), { status: "in progress", start: shift(-4) });
  const [flips] = await named("learn flip turns");
  await line("learn flip turns").getByRole("button", { name: "learn flip turns", exact: true }).click();
  await sheet.getByRole("button", { name: "take it into this week" }).click();
  await stored("the carried goal's own week", () => row(flips.id), { status: "dropped", start: flips.start });
  await stored("taken into this week", async () => (await named("learn flip turns")).find((r) => r.id !== flips.id)!, { status: "open", start: shift(-4), end: shift(2), serves: "triathlons" });
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox").fill("billing");
  assert.ok(await page.locator(".wk.now .gt li", { hasText: "post the parcel" }).evaluate((n) => n.classList.contains("nomatch")));
  await page.getByRole("searchbox").fill("");
  await api("PATCH", `/${goal}`, { bottleneck: null }); await api("PATCH", `/${limit.id}`, { bottleneck: "yes" });

  /* the visions page: his life in weeks, a vision given ages, its weeks lit, the sheet, a new one */
  const [tri] = await named("triathlons"), pills = (state: string) => page.locator(`.life-weeks rect.${state}`).count();
  await page.goto(`${origin}/daily/visions`);
  await page.locator(".life-weeks").waitFor();
  const years = await page.evaluate(() => JSON.parse(document.getElementById("page-data")!.textContent!)).then((m: any) => m.last - m.born + 1);
  assert.equal(await page.locator(".life-weeks rect").count(), years * 52);
  const lived = Math.floor((Date.parse(today) - Date.parse("1990-01-01")) / (7 * 86_400_000));
  // a line is a year from a birthday, 52 pills, and a year is a little over 52 weeks: each year lived loses under a pill
  const white = await pills("lived"), age = Math.floor(lived / 52);
  assert.ok(white <= lived && white >= lived - age - 1, `${white} white pills for ${lived} weeks lived`);
  assert.equal(await pills("now"), 1);
  assert.equal(await pills("plan"), 0); // no vision has years yet
  await page.locator(".vchip", { hasText: "triathlons" }).click();
  await sheet.getByLabel("from age").fill("41"); await sheet.getByLabel("from age").blur();
  await stored("a vision given an age gets five whole years", () => row(tri.id), { start: "2031-01-01", end: "2035-12-31" });
  assert.match(await sheet.innerText(), /lately[\s\S]*4 zone 2 runs/);
  await sheet.getByLabel("to age").fill("52"); await sheet.getByLabel("to age").blur();
  await stored("its last age, kept as a year", () => row(tri.id), { start: "2031-01-01", end: "2042-12-31" });
  await page.screenshot({ path: join(out, "desktop-vision.png") });
  await sheet.getByRole("button", { name: "triathlons", exact: true }).click();
  await sheet.getByLabel("title").fill("long triathlons"); await sheet.getByLabel("notes").fill("the long ones");
  await sheet.getByRole("button", { name: "save" }).click();
  await stored("reworded", () => row(tri.id), { title: "long triathlons", description: "the long ones" });
  await stored("its goals followed", async () => (await named("4 zone 2 runs"))[0], { serves: "long triathlons" });
  await page.keyboard.press("Escape");
  // its years are green, and in the list; a second vision, then pointing at one leaves only its weeks green
  const span = await pills("plan");
  assert.ok(span >= 12 * 51 && span <= 12 * 53, `twelve years of green, not ${span}`);
  assert.match(await page.locator(".vrow", { hasText: "long triathlons" }).innerText(), /2031 to 2042/);
  const [deca] = await named("founding a decacorn");
  await api("PATCH", `/${deca.id}`, { start: "2045-01-01", end: "2047-12-31" });
  await page.reload(); await page.locator(".life-weeks").waitFor();
  const both = await pills("plan");
  await page.locator(".vrow", { hasText: "founding a decacorn" }).hover();
  const one = await pills("plan");
  assert.ok(one < both && one >= 3 * 51 && one <= 3 * 53, `pointing lights only its three years: ${one} of ${both}`);
  await page.mouse.move(0, 0);
  await page.getByPlaceholder("add a vision").fill("live by the sea");
  await page.keyboard.press("Enter");
  const sea = await stored("a vision added", async () => (await named("live by the sea"))[0], { level: "life", status: "open" });
  await page.locator(".vchip", { hasText: "live by the sea" }).click();
  await sheet.getByRole("button", { name: "dropped" }).click();
  await stored("and dropped", () => row(sea.id), { status: "dropped" });
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: "dropped", exact: true }).getByText("live by the sea").waitFor();
  await page.screenshot({ path: join(out, "desktop-visions.png"), fullPage: true });
  assert.deepEqual(errors, []);
  await browser.close();
}

/* ---------- an iphone and a finger ---------- */
{
  const browser = await webkit.launch(), id = await plan({ title: "stretch the hips", start: today, block: "evening" }), { page, errors } = await open(browser, devices["iPhone 13"]);
  await page.screenshot({ path: join(out, "phone-day.png"), fullPage: true });
  // it opens on now, beside the board, and stays there however far down the board you are
  const hours = page.locator(".hoursbox"), seen = async () => { const b = (await hours.boundingBox())!; return b.y >= 0 && b.y < page.viewportSize()!.height / 2; };
  for (const clock of ["09:30", "18:00", "23:30"]) {
    const late = await page.context().newPage(); await late.clock.setFixedTime(new Date(`${today}T${clock}:00-08:00`)); await late.goto(`${origin}/daily`); await late.locator(".nowline").waitFor();
    const line = (await late.locator(".nowline").boundingBox())!, box = (await late.locator(".hoursbox").boundingBox())!;
    assert.ok(line.y >= box.y && line.y < late.viewportSize()!.height, `at ${clock} now is at ${line.y}, off the screen`); await late.close();
  }
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(200);
  assert.ok(await seen(), "the day scrolled away from the board"); await page.screenshot({ path: join(out, "phone-bottom.png") });
  await page.evaluate(() => scrollTo(0, 0)); await hours.evaluate((b) => { b.scrollTop = 0; });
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
  const again = await middle(card(page, "stretch the hips")), hold = { x: again.x, y: again.box.y + 6 }, seven = await hourAt(page, today, 7 * 60);
  assert.ok(seven.y > 140 && seven.y < 520, `seven is where holding something scrolls the page: ${seven.y}`);
  await touch("touchstart", hold); await page.waitForTimeout(300); await touch("touchmove", { x: hold.x, y: hold.y + 10 });
  await page.locator(".lifted").first().waitFor();
  for (const part of [0.5, 1]) await touch("touchmove", { x: hold.x + (seven.x - hold.x) * part, y: hold.y + (seven.y + 6 - hold.y) * part });
  await page.locator(".landing").waitFor(); await page.waitForTimeout(80);
  await page.screenshot({ path: join(out, "phone-dragging.png") });
  await touch("touchend", seven);
  await stored("carried onto 07:00 with a finger", () => row(id), { status: "in progress", start: `${today}T07:00-08:00`, end: `${today}T07:30-08:00`, block: "morning" });
  await page.screenshot({ path: join(out, "phone-placed.png"), fullPage: true });
  await card(page, "stretch the hips").tap();
  await page.locator(".pop").getByRole("button", { name: "done", exact: true }).tap();
  await stored("tapped done", () => row(id), { status: "done" });
  await page.screenshot({ path: join(out, "phone-sheet.png") });
  await page.locator(".away").tap({ position: { x: 5, y: 5 } }); // anywhere beside the card
  await page.locator(".pop").waitFor({ state: "detached" });
  await page.getByRole("link", { name: "calendar", exact: true }).tap();
  await page.locator(".full1").waitFor(); await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, "phone-week.png") });
  // the weeks fit the phone: a goal, its vision and its tasks, and a finger opens a task
  const ankleId = await plan({ title: "flex the ankles", why: "mobility", start: today, serves: "4 zone 2 runs" });
  await page.goto(`${origin}/daily/week`);
  const ankles = page.locator(".wk.now .gt li", { hasText: "flex the ankles" });
  await ankles.waitFor();
  for (const n of await page.locator(".wk.now .goal").all()) { const box = (await n.boundingBox())!; assert.ok(box.x >= 0 && box.x + box.width <= 391, `a goal runs off the phone: ${JSON.stringify(box)}`); }
  await ankles.getByRole("button", { name: "flex the ankles", exact: true }).tap(); await page.locator(".pop").waitFor();
  await page.locator(".away").tap({ position: { x: 5, y: 5 } });
  await page.screenshot({ path: join(out, "phone-weeks.png"), fullPage: true });
  await ankles.getByRole("button", { name: "flex the ankles", exact: true }).tap();
  const editor = page.getByRole("dialog");
  await editor.getByRole("button", { name: "write notes here…" }).tap();
  assert.ok(await editor.getByLabel("notes").evaluate(el => el === document.activeElement));
  await editor.getByLabel("notes").fill("Before the run\n[ ] warm up");
  await editor.screenshot({ path: join(out, "phone-editor.png") });
  await editor.getByRole("button", { name: "save" }).tap();
  await stored("notes preserve agent fields", () => row(ankleId), { description: "Before the run\n[ ] warm up", why: "mobility", serves: "4 zone 2 runs" });
  // the life fits the phone, and a vision opens with a finger
  await page.goto(`${origin}/daily/visions`);
  const grid = (await page.locator(".life-weeks").boundingBox())!;
  assert.ok(grid.x >= 0 && grid.x + grid.width <= 391, `the weeks run off the phone: ${JSON.stringify(grid)}`);
  await page.locator(".vrow").first().tap(); await page.locator(".pop").waitFor();
  await page.screenshot({ path: join(out, "phone-vision.png") });
  await page.locator(".away").tap({ position: { x: 5, y: 5 } });
  await page.screenshot({ path: join(out, "phone-visions.png"), fullPage: true });
  assert.deepEqual(errors, []);
  await browser.close();
}
writeFileSync(join(out, "report.json"), JSON.stringify({ ranAt: new Date().toISOString(), did }, null, 1));
