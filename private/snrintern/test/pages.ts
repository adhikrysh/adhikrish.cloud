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

type Seen = { under: string[]; id: string; label: string; group: boolean; home?: string; lit: boolean; faded: boolean; named: boolean; x: number; y: number };
/** The map as it is on the screen: cytoscape keeps itself on the element it draws in. Places are the page's, names only the ones shown. */
const map = (page: Page) => page.evaluate(() => {
  const box = document.querySelector("[data-graph]") as any, at = box.getBoundingClientRect(), cy = box._cyreg.cy;
  const tags = [...box.querySelectorAll(".names > div")].filter((t: any) => !t.hidden) as HTMLElement[], text = (e: Element) => [...e.querySelectorAll("span")].map((s) => s.textContent).join(" ");
  const tagOf = (label: string) => tags.find((t) => [...t.children].filter((c) => c.tagName === "SPAN").map((c) => c.textContent).join(" ") === label);
  return { zoom: cy.zoom() as number, tags: tags.map((t) => { const r = t.getBoundingClientRect(); return { text: text(t), size: parseFloat(getComputedStyle(t).fontSize), x1: r.left, x2: r.right, y1: r.top, y2: r.bottom }; }), box: { x: at.x, y: at.y, w: at.width, h: at.height }, nodes: cy.nodes().map((n: any) => ({
    id: n.id(), label: n.data("label"), group: n.data("kind") === -1, home: n.data("home"), lit: n.hasClass("near"), faded: n.hasClass("faded"), named: !!tagOf(n.data("label")), under: [...(tagOf(n.data("label"))?.querySelectorAll("small:not([hidden]) span") ?? [])].map((s) => s.textContent!),
    x: at.x + n.renderedPosition().x, y: at.y + n.renderedPosition().y })) as Seen[] };
});
const find = async (page: Page, label: string) => { const n = (await map(page)).nodes.find((x) => x.label === label); assert.ok(n, `${label} is on the map`); return n; };
const settle = (page: Page) => page.waitForTimeout(400); // the map flies for a quarter of a second

for (const [name, engine, context] of [["desktop", chromium, { viewport: { width: 1280, height: 900 } }], ["phone", webkit, devices["iPhone 13"]]] as const) {
  const browser = await engine.launch(), ctx = await browser.newContext({ ...context, extraHTTPHeaders: { "cf-access-jwt-assertion": mine } });
  await ctx.route("**/*", (r) => (r.request().url().startsWith(origin) ? r.fallback() : r.abort()));
  const page = await ctx.newPage(), errors: string[] = [], search = page.locator(".search input");
  page.on("pageerror", (e) => errors.push(e.message));
  const press = async (p: { x: number; y: number }) => { // whoever is below the fold is scrolled to first, and the map has to hear about it
    const past = p.y + 40 - page.viewportSize()!.height;
    if (past > 0) { await page.evaluate((by) => scrollBy(0, by), past); await settle(page); p = { x: p.x, y: p.y - past }; }
    await (name === "phone" ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y));
  };
  const shot = (what: string) => page.screenshot({ path: join(out, `${name}-${what}.png`), fullPage: true });

  // the map: each group's people stand nearer to its own name than to any other's, and whoever has no group stands under them all
  await page.goto(`${origin}/people`);
  await page.waitForSelector("[data-graph] canvas"); await settle(page);
  const first = await map(page), groups = first.nodes.filter((n) => n.group), people = first.nodes.filter((n) => n.id.startsWith("people/"));
  assert.deepEqual(groups.map((g) => g.label).sort(), ["climate", "investors & mentors", "space & deep tech"]);
  for (const p of people.filter((x) => x.home)) {
    const far = (g: Seen) => Math.hypot(g.x - p.x, g.y - p.y), nearest = [...groups].sort((a, b) => far(a) - far(b))[0];
    assert.equal(nearest.label, p.home, `${name}: ${p.label} stands with ${p.home}`);
  }
  const loose = people.filter((p) => !p.home);
  assert.ok(loose.some((p) => p.label === "Cy Placeholder"));
  for (const l of loose) for (const p of people.filter((x) => x.home)) assert.ok(l.y > p.y, `${name}: ${l.label} has no group, so stands under ${p.label}`);
  for (const n of first.nodes) assert.ok(n.x >= first.box.x && n.x <= first.box.x + first.box.w && n.y >= first.box.y && n.y <= first.box.y + first.box.h, `${name}: ${n.label} is in the box`);
  await shot("people");

  // every name reads: nobody is nameless, no two names touch, and a company or an event is either a point with its name or written
  // under the one person who has it
  const reads = (m: Awaited<ReturnType<typeof map>>, when: string) => {
    for (const n of m.nodes) assert.ok(n.named, `${name}, ${when}: ${n.label} has its name`);
    for (const [i, a] of m.tags.entries()) {
      assert.ok(a.size >= 11, `${name}, ${when}: "${a.text}" is ${a.size}px`);
      for (const b of m.tags.slice(0, i)) assert.ok(a.x1 >= b.x2 - 2 || b.x1 >= a.x2 - 2 || a.y1 >= b.y2 - 2 || b.y1 >= a.y2 - 2, `${name}, ${when}: "${a.text}" and "${b.text}" touch`);
    }
  };
  reads(first, "opened");
  await press(first.nodes.find((n) => n.label === "investors & mentors")!); await settle(page);
  const flown = await map(page), ben = flown.nodes.find((n) => n.label === "Ben Sample")!;
  reads(flown, "in a group");
  assert.deepEqual(ben.under, ["Sample VC"]);
  assert.ok(!flown.nodes.some((n) => n.label === "Sample VC"), "a company only one person has is under their name, not a point");
  assert.deepEqual(flown.nodes.filter((n) => !n.group && !n.id.startsWith("people/")).map((n) => n.label).sort(), ["Example Orbital", "space week"]);
  // a name is as good as its dot
  await press({ x: ben.x, y: ben.y + 16 }); await page.waitForSelector(".map-info h2");
  assert.equal(await page.locator(".map-info h2").innerText(), "Ben Sample");
  await page.locator(".linked button", { hasText: "Sample VC" }).click(); await settle(page);
  assert.equal(await page.locator(".map-info h2").innerText(), "Sample VC");
  assert.deepEqual((await map(page)).nodes.filter((n) => n.lit).map((n) => n.label).sort(), ["Ben Sample", "Gil Graph"]);

  // the same people stand in the same places every time
  await page.reload(); await page.waitForSelector("[data-graph] canvas"); await page.evaluate(() => scrollTo(0, 0)); await settle(page);
  assert.deepEqual((await map(page)).nodes.map((n) => [n.label, Math.round(n.x), Math.round(n.y)]), first.nodes.map((n) => [n.label, Math.round(n.x), Math.round(n.y)]));

  // tap a person: they and who they're linked to light up, the rest fade, and what their row holds is under the map
  await press(await find(page, "Gil Graph"));
  await page.waitForSelector(".map-info h2");
  const picked = (await map(page)).nodes;
  assert.deepEqual(picked.filter((n) => n.lit).map((n) => n.label).sort(), ["Ada Lovelace", "Ben Sample", "Example Orbital", "Gil Graph", "Hal New", "space week"]);
  assert.ok(picked.filter((n) => !n.lit).every((n) => n.faded));
  assert.match(await page.locator(".map-info h2 a").getAttribute("href") ?? "", /^\/people\/\d+$/);
  assert.match(await page.locator(".map-info dl").innerText(), /company\s+Example Orbital/);
  await shot("picked");
  // a window of another width draws the map again, and they stay picked
  const size = page.viewportSize()!;
  for (const width of [size.width === 390 ? 664 : 500, size.width]) {
    const was = (await map(page)).box.w;
    await page.setViewportSize({ width, height: size.height }); await settle(page);
    const again = await map(page);
    assert.notEqual(again.box.w, was, `${name}: the map is another width`);
    assert.equal(await page.locator(".map-info h2").innerText(), "Gil Graph");
    assert.deepEqual(again.nodes.filter((n) => n.lit).map((n) => n.label).sort(), picked.filter((n) => n.lit).map((n) => n.label).sort());
  }
  // a linked name goes to them
  await page.locator(".linked button", { hasText: "Ada Lovelace" }).click(); await settle(page);
  assert.equal(await page.locator(".map-info h2").innerText(), "Ada Lovelace");

  // a group's name flies to it, "all" comes back, and + and − zoom
  await page.locator("[data-zoom='0']").click(); await settle(page);
  await page.evaluate(() => scrollTo(0, 0)); await settle(page); // the details are under the map, and a phone scrolled down to them
  await press(await find(page, "investors & mentors")); await settle(page);
  assert.ok((await map(page)).zoom > first.zoom, `${name}: flew in`);
  await page.locator("[data-zoom='0']").click(); await settle(page);
  assert.equal((await map(page)).zoom, first.zoom);
  await page.locator("[data-zoom='1.5']").click(); await settle(page);
  const closer = await map(page);
  assert.ok(Math.abs(closer.zoom - first.zoom * 1.5) < 0.01);
  if (name === "desktop") { // the wheel zooms where the pointer is
    await page.evaluate(() => scrollTo(0, 0)); await settle(page); // the buttons are under the map, and reaching them scrolled the page
    await page.mouse.move(first.box.x + 200, first.box.y + 200); await page.mouse.wheel(0, -300); await settle(page);
    assert.ok((await map(page)).zoom > closer.zoom, "the wheel zooms in");
  }
  await page.locator("[data-zoom='0']").click(); await settle(page);

  // the search lights whoever matches, by anything in their row: a group, a company, a name
  for (const [q, want] of [["climate", ["Eve New", "climate"]], ["orbital", ["Ada Lovelace", "Example Orbital", "Gil Graph"]], ["sample partner", ["Ben Sample"]]] as const) {
    await search.fill(q);
    assert.deepEqual((await map(page)).nodes.filter((n) => n.lit).map((n) => n.label).sort(), want, `${name}: "${q}"`);
  }
  await shot("searched");
  await search.fill("nobody at all");
  assert.equal((await page.locator(".results").innerText()).trim(), 'nothing matches "nobody at all".');
  await page.keyboard.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.ok((await map(page)).nodes.every((n) => !n.faded));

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
  assert.ok((await page.evaluate(() => document.documentElement.scrollHeight)) <= page.viewportSize()!.height, `${name}: the timeline fits the window`);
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
  const card = (await page.locator(".pop").boundingBox())!, wide = page.viewportSize()!;
  assert.ok(card.x >= 0 && card.y >= 0 && card.x + card.width <= wide.width && card.y + card.height <= wide.height, `${name}: the card is on the screen`);
  await shot("a-bet");
  await page.keyboard.press("Escape"); assert.equal(await page.locator(".pop").count(), 0);
  assert.deepEqual(errors, [], name);
  await browser.close();
}
