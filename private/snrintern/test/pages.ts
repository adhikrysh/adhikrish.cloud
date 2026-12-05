// People, predictions and recommendations used the way a person uses them, in real browsers against the running worker: a desktop
// with a mouse (chromium) and an iphone with a finger (webkit). Run by the e2e test as
//   node test/pages.ts <origin> <your jwt> <artifacts dir>
// Writes a screenshot per stage to <artifacts>/pages/. Exits 1 with the first thing that was wrong.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, webkit, type Page } from "playwright";

const [origin, mine, artifacts] = process.argv.slice(2), out = join(artifacts, "pages");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });

/** The map as it is on the screen: every name on it, where it is, and whether it's lit. */
const map = (page: Page) => page.evaluate(() => {
  const box = document.querySelector(".map")!.getBoundingClientRect(), seen = (el: Element) => { const r = el.getBoundingClientRect(); return { x1: r.left, x2: r.right, y1: r.top, y2: r.bottom }; };
  return {
    box: { x: box.left, y: box.top, w: box.width, h: box.height }, zoom: document.querySelector(".content")!.getBoundingClientRect().width / (document.querySelector(".content") as HTMLElement).offsetWidth,
    names: [...document.querySelectorAll<HTMLElement>(".content button")].map((b) => ({ label: b.firstChild!.textContent!, under: b.querySelector("small")?.textContent ?? "", group: b.closest("section")?.querySelector("h2")?.textContent ?? "",
      lit: !b.classList.contains("dim"), size: parseFloat(getComputedStyle(b).fontSize), ...seen(b) })),
    lines: document.querySelectorAll(".content path").length, litLines: document.querySelectorAll(".content path.lit").length,
  };
});
const named = async (page: Page, label: string) => { const n = (await map(page)).names.find((x) => x.label === label); assert.ok(n, `${label} is on the map`); return n; };
const settle = (page: Page) => page.waitForTimeout(400); // moving takes a quarter of a second

// the desktop and the phone at once: neither writes anything the other reads. both in the zone the e2e test pins (TZ)
await Promise.all(([["desktop", chromium, { viewport: { width: 1280, height: 900 } }], ["phone", webkit, devices["iPhone 13"]]] as const).map(async ([name, engine, context]) => {
  const browser = await engine.launch(), ctx = await browser.newContext({ ...context, timezoneId: process.env.TZ, extraHTTPHeaders: { "cf-access-jwt-assertion": mine } });
  await ctx.route("**/*", (r) => (r.request().url().startsWith(origin) ? r.fallback() : r.abort()));
  const page = await ctx.newPage(), errors: string[] = [], search = page.locator(".search input");
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = (what: string) => page.screenshot({ path: join(out, `${name}-${what}.png`), fullPage: true });

  // the map: everyone stands under their group's name, whoever has none is on it too, and what two or more share stands between them
  await page.goto(`${origin}/people`); await page.waitForSelector(".content path", { state: "attached" }); await settle(page);
  const first = await map(page), of = (group: string) => first.names.filter((n) => n.group === group).map((n) => n.label);
  assert.deepEqual([...new Set(first.names.map((n) => n.group))].filter(Boolean).sort(), ["climate", "investors & mentors", "space & deep tech"]);
  assert.deepEqual(of("climate"), ["Eve New"]);
  assert.ok(of("").includes("Cy Placeholder") && of("").includes("Example Orbital") && of("").includes("space week"));
  assert.ok(!first.names.some((n) => n.label === "Sample VC"), "a company only one person has isn't a point");
  assert.equal(first.names.find((n) => n.label === "Ben Sample")!.under, "Sample VC", "it's under their name");
  // gil and ada are each linked to the company, the event and each other; gil also to hal and ben
  assert.equal(first.lines, 7);
  // every name reads, and no two touch
  for (const [i, n] of first.names.entries()) {
    assert.ok(n.size * first.zoom >= 11, `${name}: "${n.label}" is ${n.size * first.zoom}px`);
    for (const m of first.names.slice(0, i)) assert.ok(n.x1 >= m.x2 - 1 || m.x1 >= n.x2 - 1 || n.y1 >= m.y2 - 1 || m.y1 >= n.y2 - 1, `${name}: "${n.label}" and "${m.label}" touch`);
  }
  await shot("people");

  // press someone: they and who they're linked to stay lit, and what their row holds is beside the map
  const card = page.locator(".side article.open");
  await page.locator(".content button", { hasText: "Gil Graph" }).click(); await card.waitFor(); await settle(page);
  const circle = ["Ada Lovelace", "Ben Sample", "Example Orbital", "Gil Graph", "Hal New", "space week"];
  const litNow = async () => (await map(page)).names.filter((n) => n.lit).map((n) => n.label).sort();
  assert.deepEqual(await litNow(), circle);
  assert.equal((await map(page)).litLines, 7);
  assert.match(await card.innerText(), /^Gil Graph\s[^]*company\s+Example Orbital[^]*referred by\s+Ben Sample[^]*knows\s+Ada Lovelace\s+Hal New/);
  assert.match(await card.locator(".whole a").getAttribute("href") ?? "", /^\/people\/\d+$/);
  await shot("picked");
  // in a window of another width they stay picked
  const size = page.viewportSize()!;
  for (const width of [size.width === 390 ? 664 : 500, size.width]) {
    const was = (await map(page)).box.w;
    await page.setViewportSize({ width, height: size.height }); await settle(page);
    assert.notEqual((await map(page)).box.w, was, `${name}: the map is another width`);
    assert.equal(await card.locator(".name").innerText(), "Gil Graph");
    assert.deepEqual(await litNow(), circle);
  }
  // a linked name goes to them, and the one before stays under it, folded. a company says who is in it
  await card.locator(".about button", { hasText: "Example Orbital" }).click(); await settle(page);
  assert.deepEqual(await page.locator(".side .name").allInnerTexts(), ["Example Orbital", "Gil Graph"]);
  assert.match(await card.innerText(), /small satellites[^]*people\s+Ada Lovelace\s+Gil Graph/);
  assert.deepEqual(await litNow(), ["Ada Lovelace", "Example Orbital", "Gil Graph"]);
  await page.reload(); await page.waitForSelector(".content path", { state: "attached" });
  assert.deepEqual(await page.locator(".side .name").allInnerTexts(), ["Example Orbital", "Gil Graph"], "a reload keeps who he looked at");
  await page.locator(".side .remove").first().click();
  assert.deepEqual(await page.locator(".side .name").allInnerTexts(), ["Gil Graph"]);
  // a link from another page opens them
  await page.goto(`${origin}/people?q=Ada%20Lovelace`); await card.waitFor();
  assert.equal(await card.locator(".name").innerText(), "Ada Lovelace");
  await card.locator(".name").click(); assert.ok((await map(page)).names.every((n) => n.lit));

  if (name === "desktop") { // the wheel zooms where the pointer is, and a double click is back where it opened
    await settle(page);
    const before = await named(page, "Gil Graph"), open = (await map(page)).zoom, at = { x: (before.x1 + before.x2) / 2, y: (before.y1 + before.y2) / 2 };
    await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, -300); await settle(page);
    const closer = await named(page, "Gil Graph");
    assert.ok((await map(page)).zoom > open && Math.abs((closer.x1 + closer.x2) / 2 - at.x) < 3, "closer, and still under the pointer");
    // who the search opens comes into sight
    await search.fill("climate"); await page.locator(".side .name", { hasText: "Eve New" }).click(); await settle(page);
    const eve = await named(page, "Eve New"), box = (await map(page)).box;
    assert.ok(eve.x1 >= box.x && eve.x2 <= box.x + box.w && eve.y1 >= box.y && eve.y2 <= box.y + box.h, "eve is in sight");
    await card.locator(".name").click();
    await page.mouse.dblclick(box.x + box.w / 2, box.y + box.h - 8); await settle(page);
    assert.equal(Math.round((await map(page)).zoom * 100), Math.round(open * 100));
  }

  // the search lights whoever matches, by anything in their row: a group, a company, a name
  for (const [q, want] of [["climate", ["Eve New"]], ["orbital", ["Ada Lovelace", "Example Orbital", "Gil Graph"]], ["sample partner", ["Ben Sample"]]] as const) {
    await search.fill(q);
    assert.deepEqual(await litNow(), want, `${name}: "${q}"`);
    assert.deepEqual((await page.locator(".side .name").allInnerTexts()).sort(), want);
  }
  await shot("searched");
  await search.fill("nobody at all");
  assert.equal(await page.locator(".side .empty").innerText(), 'nothing matches "nobody at all".');
  await page.keyboard.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.ok((await map(page)).names.every((n) => n.lit));

  // cards: the search keeps the ones that match and drops the headings left empty; a reload keeps the search
  const cards = () => page.locator(".card:visible h3").allInnerTexts(), headings = () => page.locator(".view:visible h2").allInnerTexts();
  await page.goto(`${origin}/recommendations`);
  const all = await cards();
  assert.ok(all.length >= 6);
  await page.keyboard.press("/"); await page.keyboard.type("priya");
  assert.deepEqual((await cards()).sort(), ["The Making of the Atomic Bomb", "Thinking in Systems"]);
  assert.deepEqual(await headings(), ["finished"]);
  await page.waitForURL("**/recommendations?q=priya");
  await page.reload();
  assert.equal((await cards()).length, 2);
  await shot("recommendations-searched");
  await search.fill("dropped book");
  assert.deepEqual(await cards(), ["Antifragile"]);
  await search.fill("zzz");
  assert.equal((await page.locator(".results").innerText()).trim(), 'nothing matches "zzz".');
  await search.fill("");
  assert.deepEqual(await cards(), all);
  // a card opens its page, and the arrow comes back
  await page.locator(".card", { hasText: "Severance" }).click();
  await page.waitForURL(/\/recommendations\/\d+$/);
  await page.locator("nav a.back").click();
  await page.waitForURL(/\/recommendations$/);
  // the bar goes anywhere from anywhere
  await page.locator("nav a", { hasText: "predictions" }).click();
  await page.waitForURL(/\/predictions$/);
  // predictions: two are settled, one of them right, at 60% and 80% sure; two are open, the first due in 5 days
  await page.waitForSelector(".timeline .bet");
  const bet = (what: string) => page.locator(".timeline .bet", { hasText: what }), told = async (what: string) => (await bet(what).innerText()).split("\n").filter(Boolean);
  assert.deepEqual((await page.locator("#lead > div").allInnerTexts()).map((t) => t.split("\n").filter(Boolean)), [["1 of 2", "came true"], ["70%", "how sure you were"], ["2", "open, next in 5 days"]]);
  if (name === "desktop") assert.ok((await page.evaluate(() => document.documentElement.scrollHeight)) <= page.viewportSize()!.height, "the timeline fits the window");
  await shot("predictions");
  // later is further right, and scrolling zooms in on where the pointer is
  const line = (await page.locator(".timeline").boundingBox())!, dots = () => page.$$eval(".timeline .dot", (ds) => ds.map((d) => d.getBoundingClientRect().x).sort((a, b) => a - b));
  const now = page.locator(".timeline .today"), before = await dots();
  if (name === "desktop") {
    assert.deepEqual(await told("Due soon bet"), ["80%", "Due soon bet", "in 5 days"]);
    assert.ok((await bet("Scored bet").boundingBox())!.x < (await now.boundingBox())!.x && (await now.boundingBox())!.x < (await bet("Far away bet").boundingBox())!.x, "settled, today, far away");
    const at = (await now.boundingBox())!.x;
    await page.mouse.move(at, line.y + 20); await page.mouse.wheel(0, -400); await settle(page);
    const after = await dots();
    assert.ok(after.length < before.length || after.at(-1)! - after[0] > before.at(-1)! - before[0], "the wheel spreads them out");
    assert.ok(Math.abs((await now.boundingBox())!.x - at) < 3, "and what's under the pointer stays there");
    await page.mouse.dblclick(line.x + 60, line.y + line.height - 20); await page.waitForTimeout(600);
    assert.deepEqual((await dots()).map(Math.round), before.map(Math.round), "a double click is back where it opened");
  }
  // the search finds a bet by anything in it, and it opens whole
  await search.fill("wrong");
  assert.deepEqual(await page.locator(".found button span").allInnerTexts(), ["Overdue bet"]);
  await search.fill("it happens"); await page.keyboard.press("Enter");
  assert.match(await page.locator(".slip").innerText(), /^80%\s+Due soon bet\s[^]*in 5 days[^]*right if\s+it happens$/);
  const slip = (await page.locator(".pop").boundingBox())!, wide = page.viewportSize()!;
  assert.ok(slip.x >= 0 && slip.y >= 0 && slip.x + slip.width <= wide.width && slip.y + slip.height <= wide.height, `${name}: the card is on the screen`);
  await shot("a-bet");
  await page.keyboard.press("Escape"); assert.equal(await page.locator(".pop").count(), 0);
  assert.deepEqual(errors, [], name);
  await browser.close();
}));
