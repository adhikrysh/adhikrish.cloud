// The bar's tabs dragged into a new order, the way a person does it, in real browsers against the running worker: a desktop with a mouse
// (chromium) and an iphone with a finger (webkit). After every drag it reads the order back through the api, reloads, and checks the
// bar and `/` follow it. Puts the order back at the end, so the rest of the suite sees the bar it set up. Run by the e2e test as
//   node test/bar.ts <origin> <your jwt> <artifacts dir>
// Writes a screenshot per stage and what it did to <artifacts>/bar/. Exits 1 with the first thing that was wrong.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, webkit, type Browser, type Page } from "playwright";

const [origin, mine, artifacts] = process.argv.slice(2), out = join(artifacts, "bar");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const did: string[] = [];

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { "cf-access-jwt-assertion": mine, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
/** The visible tabs in the order the api keeps them. */
const stored = async () => (await api("GET", "")).body.tabs.filter((t: any) => !t.hidden).map((t: any) => t.slug === "recommendations" ? "library" : t.slug) as string[];
/** Waits for the order to be saved: the page saves when the drag ends. */
async function saved(what: string, want: string[]) {
  let last: string[] = [];
  for (let i = 0; i < 40; i++) {
    last = await stored();
    if (last.join() === want.join()) { did.push(`${what}: ${want.join(" ")}`); return; }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${what}: wanted ${want.join(" ")}, stored ${last.join(" ")}`);
}
const bar = (page: Page) => page.locator('nav .tabs a:not(.back):not([href="/brain"])').evaluateAll((as) => as.map((a) => a.getAttribute("href")!.slice(1)));
const middle = async (page: Page, slug: string) => { const b = (await page.locator(`nav .tabs a[href="/${slug}"]`).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
async function open(browser: Browser, device: object, path: string) {
  const ctx = await browser.newContext({ ...device, extraHTTPHeaders: { "cf-access-jwt-assertion": mine } }), page = await ctx.newPage(), errors: string[] = [];
  await ctx.route("**/*", r => r.request().url().startsWith(origin) ? r.fallback() : r.abort());
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}${path}`);
  return { page, errors };
}
/** After a save: a fresh load draws the bar in the new order, and `/` opens the first tab. */
async function follows(page: Page, want: string[]) {
  await page.reload(); assert.deepEqual(await bar(page), want, "the bar after a reload");
  await page.goto(`${origin}/`); assert.equal(await page.locator("nav .tabs a.on").getAttribute("href"), `/${want[0]}`, "/ opens the first tab");
}

const original = await stored();
assert.ok(original.length >= 4, `needs at least 4 tabs, has ${original.join(" ")}`);

// the endpoint refuses an order that isn't one: a tab twice, a tab that doesn't exist, nothing at all
for (const tabs of [[original[0], original[0]], ["nope"], [], "daily"]) assert.equal((await api("PUT", "/_order", { tabs })).status, 400, `PUT /_order ${JSON.stringify(tabs)}`);
did.push("refused: a tab twice, an unknown tab, an empty list, not a list");

{ // a desktop: a click opens the tab, a drag moves it
  const browser = await chromium.launch(), { page, errors } = await open(browser, { viewport: { width: 1280, height: 800 } }, `/${original[1]}`);
  assert.deepEqual(await bar(page), original);
  await page.locator(`nav .tabs a[href="/${original[2]}"]`).click(); await page.waitForURL(`${origin}/${original[2]}`);
  assert.deepEqual(await stored(), original, "a click moved nothing"); did.push(`a click opened /${original[2]} and moved nothing`);
  // Library uses the saved recommendations position and stays draggable.
  const library = page.locator('nav .tabs a[href="/library"]');
  await library.hover();
  assert.equal(await library.evaluate(a => getComputedStyle(a).textDecorationLine), "none");
  const from = await middle(page, "library"), to = await middle(page, original[0]);
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + (to.x - 30 - from.x) * (i / 12), from.y);
  await page.screenshot({ path: join(out, "desktop-held.png") });
  await page.mouse.up();
  assert.equal(page.url(), `${origin}/${original[2]}`, "letting go of a drag opened the tab");
  const first = ["library", ...original.filter(t => t !== "library")];
  await saved("dragged with a mouse to the front", first);
  await follows(page, first); await page.screenshot({ path: join(out, "desktop-after.png") });
  assert.deepEqual(errors, []); await browser.close();
}

{ // an iphone: a swipe scrolls, a hold lifts, then the finger slides it
  const browser = await webkit.launch(), { page, errors } = await open(browser, devices["iPhone 13"], `/${original[0]}`);
  const now = await bar(page);
  // playwright has no finger drag, so the same touch events a finger makes are sent: press, hold, move, let go
  const touch = (type: string, at: { x: number; y: number }) => page.evaluate(([kind, x, y]) => {
    const w = window as any, target: Element = kind === "touchstart" ? (w.finger = document.elementFromPoint(Number(x), Number(y))!) : w.finger;
    const point = { identifier: 1, target, clientX: x, clientY: y, pageX: Number(x) + scrollX, pageY: Number(y) + scrollY }, e = new TouchEvent(String(kind), { bubbles: true, cancelable: true });
    Object.defineProperties(e, { touches: { value: kind === "touchend" ? [] : [point] }, targetTouches: { value: kind === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
    target.dispatchEvent(e);
  }, [type, at.x, at.y] as const);
  await page.locator(`nav[aria-label="site"]`).evaluate((n) => { n.scrollLeft = 0; });
  const a = await middle(page, now[0]), b = await middle(page, now[1]);
  // a quick sideways move is a scroll: nothing lifts
  await touch("touchstart", a); await touch("touchmove", { x: a.x + 40, y: a.y }); await page.waitForTimeout(600);
  assert.equal(await page.locator("nav .tabs a.held").count(), 0, "a swipe lifted a tab"); await touch("touchend", a);
  assert.deepEqual(await stored(), now, "a swipe moved a tab"); did.push("a swipe lifted nothing");
  // held, it lifts; slid past the next tab, it swaps with it
  await touch("touchstart", a); await page.waitForTimeout(600);
  await page.locator("nav .tabs a.held").waitFor();
  for (const part of [0.5, 1]) await touch("touchmove", { x: a.x + (b.x + 20 - a.x) * part, y: a.y });
  await page.screenshot({ path: join(out, "phone-held.png") });
  await touch("touchend", { x: b.x + 20, y: b.y });
  const swapped = [now[1], now[0], ...now.slice(2)];
  await saved("held and slid with a finger", swapped);
  await follows(page, swapped); await page.screenshot({ path: join(out, "phone-after.png") });
  assert.deepEqual(errors, []); await browser.close();
}

// put the bar back the way the suite set it up
assert.equal((await api("PUT", "/_order", { tabs: original.map(t => t === "library" ? "recommendations" : t) })).status, 200); await saved("put back", original);
writeFileSync(join(out, "did.json"), JSON.stringify(did, null, 2));
