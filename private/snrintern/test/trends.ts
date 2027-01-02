// A page of numbers (health) and one of sessions (training) used the way a person uses it, in real browsers against the running worker: a desktop with a mouse
// (chromium) and an iphone with a finger (webkit). Run by the e2e test as
//   node test/trends.ts <origin> <your jwt> <artifacts dir> <today, yyyy-mm-dd>
// The tabs "vitals" and "drills" hold made-up numbers (e2e.test.ts writes them) that only take values whose averages and swings can be worked out on
// paper, so what's expected here is the arithmetic, not the app's own. Writes screenshots to <artifacts>/trends/. Exits 1 with what was wrong.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, webkit, type Page } from "playwright";

const [origin, mine, artifacts, today] = process.argv.slice(2), out = join(artifacts, "trends");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const ago = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** The list as it reads: each number's name, what it is, how it moved, and the colour of that. */
const list = (page: Page) => page.$$eval(".trends .row", (rows) => rows.map((r) => { const c = r.querySelector("small span"); return [r.querySelector("span")!.textContent, r.querySelector("b")!.textContent, c?.textContent ?? "", c?.className.replace(/^pill /, "") ?? ""]; }));
/** A graph's line: for each share of its width, whether anything bright is drawn there. */
const drawnAt = (page: Page, graph: number, shares: number[]) => page.evaluate(([graph, shares]) => {
  const box = document.querySelectorAll(".graph")[graph as number], canvases = [...box.querySelectorAll("canvas")].filter((c) => c.getBoundingClientRect().width > box.getBoundingClientRect().width / 2 && c.getBoundingClientRect().height > 60);
  return (shares as number[]).map((share) => canvases.some((c) => {
    const px = c.getContext("2d")!.getImageData(Math.round(c.width * share), 0, 1, c.height).data;
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] > 200) return true;
    return false;
  }));
}, [graph, shares] as const);

// the desktop and the phone at once: neither writes anything the other reads. both in the zone the e2e test pins (TZ)
await Promise.all(([["desktop", chromium, { viewport: { width: 1280, height: 900 } }], ["phone", webkit, devices["iPhone 13"]]] as const).map(async ([name, engine, context]) => {
  const browser = await engine.launch(), ctx = await browser.newContext({ ...context, timezoneId: process.env.TZ, extraHTTPHeaders: { "cf-access-jwt-assertion": mine } });
  await ctx.route("**/*", (r) => (r.request().url().startsWith(origin) ? r.fallback() : r.abort()));
  const page = await ctx.newPage(), errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = (what: string) => page.screenshot({ path: join(out, `${name}-${what}.png`), fullPage: true });

  await page.goto(`${origin}/vitals`);
  await page.waitForSelector(".graph canvas"); await page.waitForTimeout(400);
  await shot("page");

  // every number was at one level for 20 days, then at another for 20, so its usual is halfway between them and its swing is half the
  // distance. now is the last days' average, and is no part of its usual.
  assert.deepEqual(await list(page), [
    ["pulse", "75 bpm", "up 25%", "bad"], //     50 and 70, so usually 60 ± 10. 15 above it, and lower is better
    ["calm", "45 ms", "down 10%", "outline"], //    40 and 60, so usually 50 ± 10. 5 under it is no more than it normally moves
    ["rest", "92", "up 15%", "good"], //         70 and 90, so usually 80 ± 10
    ["walks", "13,000", "up 30%", "good"], //    8,000 and 12,000, so usually 10,000 ± 2,000. today's 100 so far isn't a day yet
    ["lungs", "44", "up 10%", "outline"], //        40 once and 44 now: too few readings to say what's normal
    ["height", "180 cm", "", ""], //             one reading has nothing to be compared with
  ], `${name}: the list`);

  // form: pulse 50 - 15 = 35 and calm 50 - 5 = 45, so the heart is 40. rest 50 + 12 = 62. halfway is 51
  assert.match(await page.locator(".chart h2").first().innerText(), /^form\s*1?\s*51 up 1\s*usually 50$/, `${name}: form`);
  const sums = await page.$$eval(".notes table", (ts) => [...ts[0].querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((d) => d.textContent)));
  assert.deepEqual(sums, [["pulse", "75 bpm", "60 bpm", "35"], ["calm", "45 ms", "50 ms", "45"], ["heart, average", "", "", "40"], ["rest", "92", "80", "62"], ["form, average of heart and sleep", "", "", "51"]], `${name}: how form is made`);

  // the graph runs from the 4th day of the first 20 (57 days ago) to today. both times the watch was off for 10 days it has a gap
  const share = (n: number) => { const from = 57; return (from - n) / from; };
  const plot = await page.evaluate(() => { const g = document.querySelector(".graph")!.getBoundingClientRect(), c = [...document.querySelectorAll(".graph")[0].querySelectorAll("canvas")].map((x) => x.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return c.width / g.width; });
  assert.ok(plot > 0.5);
  const on = await drawnAt(page, 0, [50, 45, 36, 33, 22, 16, 8].map(share));
  assert.deepEqual(on, [true, true, false, false, true, true, false], `${name}: form's line, and its two gaps`);

  // a health graph has nothing written under it: no goal, no best week, no usual hours
  for (const row of await page.locator(".trends .row > span").allInnerTexts()) {
    await page.locator(".trends .row", { hasText: row }).click(); await page.waitForTimeout(100);
    assert.equal(await page.locator(".shown .facts").count(), 0, `${name}: lines under ${row}`);
  }
  // a phone keeps the picked graph on top while the page scrolls. the graphs of its parts go under it, never over it
  if (name === "phone") {
    await page.locator(".trends .row", { hasText: "rest" }).click();
    await page.waitForSelector(".parts .graph canvas"); await page.waitForTimeout(300);
    const hidden = await page.evaluate(() => {
      const graph = document.querySelector(".shown > .chart .graph")!, parts = document.querySelector(".parts")!;
      scrollBy(0, parts.getBoundingClientRect().top - (graph.getBoundingClientRect().top + graph.getBoundingClientRect().height / 2));
      const g = graph.getBoundingClientRect(), top = parts.getBoundingClientRect().top, over: string[] = [];
      for (let x = g.left + 4; x < g.right; x += 8) for (let y = Math.max(top, g.top) + 2; y < g.bottom; y += 8) {
        const at = document.elementFromPoint(x, y);
        if (at && parts.contains(at)) over.push(`${Math.round(x)},${Math.round(y)}`);
      }
      return { under: over.length === 0, parts: top < g.bottom, over: over.slice(0, 5).join(" ") };
    });
    assert.ok(hidden.parts, "the parts' graphs never reached the picked one");
    assert.ok(hidden.under, `a part's graph is drawn over the picked graph, at ${hidden.over}`);
    await shot("parts-under");
    await page.evaluate(() => scrollTo(0, 0));
  }
  // picking a number draws it, and the address remembers it
  await page.locator(".trends .row", { hasText: "walks" }).click();
  await page.waitForTimeout(300);
  assert.match(page.url(), /#walks$/);
  assert.match(await page.locator(".shown .chart h2").first().innerText(), /^walks\s*13,000 up 30%\s*usually 10,000$/);
  await page.reload(); await page.waitForSelector(".graph canvas"); await page.waitForTimeout(400);
  assert.equal(await page.locator('.trends .row[aria-pressed="true"] > span').innerText(), "walks", `${name}: still picked after coming back`);

  // the search finds a day, and its card has that day's own numbers, not the week's average, and the way to its page
  const day = ago(2);
  await page.locator(".search input").fill(day);
  await page.locator(".search input").press("Enter");
  await page.waitForSelector(".pop");
  const card = await page.$$eval(".pop dl > div", (ds) => ds.map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
  assert.deepEqual(card, [["pulse", "75 bpm"], ["calm", "45 ms"], ["rest", "92"], ["deep", "90"], ["light", "250"], ["walks", "13,000"], ["lungs", "44"]], `${name}: the day's card, with the parts of rest`);
  await shot("card");
  await page.locator(".pop a", { hasText: "the whole day" }).click();
  await page.waitForURL(/\/vitals\/\d+$/);
  assert.match(await page.locator("h1").innerText(), /\w/);
  await page.goBack(); await page.waitForSelector(".graph canvas"); await page.waitForTimeout(400);

  // a press on a graph opens the day under it; escape closes it
  const graph = (await page.locator(".graph").first().boundingBox())!, at = { x: graph.x + 60, y: graph.y + graph.height / 2 };
  await (name === "phone" ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
  await page.waitForSelector(".pop");
  assert.ok(await page.locator(".pop dl > div").count() >= 4);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".pop").count(), 0);

  // sessions: now is the last time, usual is the average of the other times in the last month
  await page.goto(`${origin}/drills`);
  await page.waitForSelector(".graph canvas"); await page.waitForTimeout(400);
  await shot("sessions");
  assert.deepEqual(await list(page), [
    ["press", "60 × 6", "up 14%", "good"], //              50 and 55, so usually 52.5. the heaviest set of a day counts, not 40 × 12
    ["fly", "18 × 10", "down 10%", "bad"], //              done only twice: 20, now 18
    ["chin up", "bodyweight × 8", "down 27%", "bad"], //  12 and 10, so usually 11. now 8: 8 / 11 = 0.727, down 27.3%
    ["pull up", "25 added × 6", "up 20%", "good"], //      10 reps, now 25 added to 150 for 6: 30 × (175/150 × (1 + 6/30) - 1) = 12. that beats 11 without
    ["squat", "210 × 5", "", ""], //                       the time before was 2 months ago, so nothing to compare it with
    ["lunge", "40 × 8", "", ""], //                        not done in the last month at all
    ["sled", "90 × 10", "", ""],
    ["distance", "4 km", "down 20%", "bad"], //            5 km, and the 2 km of the same day doesn't count
    ["pace", "5:00 /km", "down 17%", "good"], //           6:00 a km, and lower is better
    ["time", "50 min", "", ""], //                         yoga has nothing else to measure
  ], `${name}: the sessions' list`);
  const groups = await page.$$eval(".trends .list header", (hs) => hs.map((h) => [h.querySelector(".pill")!.textContent, h.querySelector("small span")?.textContent ?? ""]));
  assert.deepEqual(groups, [["chest", "up 2%"], ["back", "down 4%"], ["legs", ""], ["other lifts", ""], ["running", ""], ["yoga", ""]], `${name}: chest is the average of up 14.3% and down 10%, back of up 20% and down 27.3%`);
  await page.locator(".trends .row", { hasText: "pull up" }).click();
  await page.waitForTimeout(300);
  assert.match(await page.locator(".shown .chart h2").innerText(), /^pull up\s*12 reps up 20%\s*usually 10 reps$/);
  const lifted = async () => (await page.locator(".facts span").allInnerTexts()).join("; ");
  const dated = (n: number) => { const d = ago(n); return `${["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"][+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}${d.slice(0,4) === today.slice(0,4) ? "" : " " + d.slice(0,4)}`; };
  // each fact in reps, the number it's judged by, with the sets as they were beside it
  assert.equal(await lifted(), `${dated(3)}, 12 reps: 25 added × 6, bodyweight × 11; usually 10 reps: 10 on ${dated(10)}; best 12 reps: 25 added × 6, ${dated(3)}`, name);
  // only his own weight: the heaviest set is the most reps. 8 against the 12 and 10 before it
  await page.locator(".trends .row", { hasText: "chin up" }).click();
  await page.waitForTimeout(300);
  assert.match(await page.locator(".shown .chart h2").innerText(), /^chin up\s*8 reps down 27%\s*usually 11 reps$/);
  assert.equal(await lifted(), `${dated(3)}, 8 reps: bodyweight × 6, 8, 8, 6; usually 11 reps: 12 on ${dated(20)}, 10 on ${dated(10)}; best 12 reps: bodyweight × 12, ${dated(20)}`, name);
  assert.equal(await page.locator(".shown .chart h2 .pill.bad").innerText(), "down 27%", `${name}: the change is a red outlined pill`);

  // a button for each sport, and none for a watch started by accident
  assert.deepEqual(await page.locator(".sports button").allInnerTexts(), ["all", "gym", "running", "yoga"]);

  // the days: a pill for each, lit when he trained, and pressing one says what he did
  const days = page.locator(".pills .did"), lit = await days.count();
  assert.equal(lit, name === "phone" ? lit : 8); // 9 sessions, two in one day; a phone has room for fewer days
  await page.evaluate(() => scrollTo(0, 0));
  const pill = (await days.nth(lit - 2).boundingBox())!, on3 = { x: pill.x + pill.width / 2, y: pill.y + pill.height / 2 }; // 3 days ago
  await (name === "phone" ? page.touchscreen.tap(on3.x, on3.y) : page.mouse.click(on3.x, on3.y));
  await page.waitForSelector(".pop");
  const said = await page.locator(".pop").innerText();
  for (const words of ["everything", "40 × 12, 60 × 6", "25 added × 6, bodyweight × 11", "minutes by heart rate zone", "felt strong", "the whole session"]) assert.ok(said.includes(words), `${name}: the card says ${words}: ${said}`);
  await shot("session");
  if (name === "phone") { // a tap away from a card only closes it, even on a link
    const tab = (await page.locator("nav .tabs a:not(.on)").first().boundingBox())!, card = (await page.locator(".pop").boundingBox())!, from = page.url(), there = { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 };
    assert.ok(there.x > 0 && there.x < page.viewportSize()!.width, "the link is visible");
    assert.ok(card.height <= page.viewportSize()!.height * 0.85 && there.y < card.y, `the card leaves page to tap: ${JSON.stringify(card)}`);
    await page.touchscreen.tap(there.x, there.y); await page.waitForTimeout(700);
    assert.equal(page.url(), from, "the tap that closed the card followed the link under it"); assert.equal(await page.locator(".pop").count(), 0);
  }
  await page.keyboard.press("Escape");

  // a sport's button leaves only that sport's days and numbers
  await page.locator(".sports button", { hasText: "running" }).click();
  await page.waitForTimeout(300);
  assert.deepEqual((await list(page)).map((r) => r[0]), ["distance", "pace"]);
  assert.equal(await page.locator(".pills .did").count(), 2);
  await shot("running");
  await page.locator(".sports button", { hasText: "all" }).click();

  // the search finds a session by what was said about it, and its card leads to its page
  await page.locator(".search input").fill("strong");
  await page.locator(".search input").press("Enter");
  await page.locator(".pop a", { hasText: "the whole session" }).click();
  await page.waitForURL(/\/drills\/\d+$/);
  assert.equal(await page.locator("h1").innerText(), "everything");

  assert.deepEqual(errors, [], name);
  await browser.close();
}));
