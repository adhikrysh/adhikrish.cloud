// node test/library.ts <origin> <access jwt or -> <artifact path>
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, webkit, type Page } from "playwright";

const [origin, token, artifacts] = process.argv.slice(2);
const out = join(artifacts, "library");
mkdirSync(out, { recursive: true });
const headers = token === "-" ? {} : { "cf-access-jwt-assertion": token };
const printer = await chromium.launch();
const source = await printer.newPage();
await source.setContent(
  `<style>
@page { size: 6in 8in; margin:0 }
body{margin:0;font:16px/1.55 Georgia;color:#1c2b40}
section{break-after:page;padding:55px}
h1{font-size:38px;letter-spacing:-.025em;font-weight:normal;line-height:1.14;margin:25px 0}
small{font:12px system-ui;letter-spacing:.1em;color:#496080}
svg{width:100%;margin:26px 0}
</style>` +
    Array.from(
      { length: 64 },
      (_, i) => `<section><small>FIELD NOTES &nbsp; / &nbsp; ${String(i + 1).padStart(2, "0")}</small>
<h1>${i % 2 ? "The path of light" : "The night sky"}</h1>
<p>A telescope gathers light. Trace the rays from a single distant star through the lens to the point where they meet.</p>
<svg viewBox="0 0 450 180"><g fill="none" stroke="#577197" stroke-width="2"><path d="M5 90H445" stroke-dasharray="5 6"/>
<path d="M5 28H130L390 90 130 152H5M5 60H130L390 90 130 120H5"/>
<path d="M130 5Q180 90 130 175Q80 90 130 5" fill="#79abcd" fill-opacity=".4"/></g>
<circle cx="390" cy="90" r="6" fill="#142a48"/></svg>
<p>What changes when the diameter of the lens doubles?</p></section>`,
    ).join(""),
);
const buffer = await source.pdf({ preferCSSPageSize: true, outline: true });
await printer.close();
const fixture = { name: "Field notes.pdf", mimeType: "application/pdf", buffer };

const blue = (page: Page) =>
  page.locator(".marks").evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] && data[i - 1] > data[i - 3]) count++;
    return count;
  });
async function waitInk(p: Page, expected = true) {
  for (let i = 0; i < 40; i++) {
    if ((await blue(p)) > 15 === expected) return;
    await p.waitForTimeout(50);
  }
  throw Error("expected ink visible: " + expected);
}
// Exercise native pointer capture and coalescing alongside a second contact.
// WebKit has no equivalent to Chromium's pen injection protocol.
async function penWithTouch(p: Page) {
  const session = await p.context().newCDPSession(p);
  const pen = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number) =>
    session.send("Input.dispatchMouseEvent", {
      type, x, y: 320, pointerType: "pen", button: "left", buttons: type === "mouseReleased" ? 0 : 1,
    });
  try {
    await pen("mousePressed", 120);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 560, y: 320 }] });
    for (let i = 1; i <= 12; i++) {
      await pen("mouseMoved", 120 + 10 * i);
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 560, y: 320 + 6 * i }] });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await pen("mouseReleased", 260);
    await waitInk(p);
    await p.locator(".reader [data-action=undo]").click();
    await waitInk(p, false);
  } finally {
    await session.detach();
  }
}
async function gesture(p: Page, kind: string) {
  await p.locator(".stage").evaluate((stage, kind) => {
    const rect = stage.getBoundingClientRect();
    function send(name: string, x: number, y: number, id = 1, type = "touch") {
      const e = new PointerEvent("pointer" + name, {
        bubbles: true,
        pointerId: id,
        pointerType: type,
        clientX: rect.left + x * rect.width,
        clientY: rect.top + y * rect.height,
        button: 0,
      });
      stage.dispatchEvent(e);
    }
    if (kind === "ink") {
      send("down", 0.18, 0.72, 5, "pen");
      send("down", 0.85, 0.32);
      send("move", 0.1, 0.32);
      send("up", 0.1, 0.32);
      for (let i = 1; i <= 80; i++) send("move", 0.18 + i / 300, 0.72 + 0.008 * Math.sin(i / 18), 5, "pen");
      send("up", 0.45, 0.71, 5, "pen");
    } else if (kind === "pinch") {
      send("down", 0.3, 0.5);
      send("down", 0.7, 0.5, 2);
      send("move", 0.25, 0.5);
      send("move", 0.75, 0.5, 2);
      send("up", 0.25, 0.5);
      send("up", 0.75, 0.5, 2);
    } else {
      send("down", 0.75, 0.5);
      send("move", 0.44, 0.5);
      send("up", 0.18, 0.5);
    }
  }, kind);
}
for (const [engine, viewport] of [
  [chromium, { width: 1280, height: 840 }],
  [webkit, { width: 820, height: 1080 }],
] as const) {
  const name = engine.name(),
    profile = mkdtempSync(join(tmpdir(), "reader-"));
  const context = await engine.launchPersistentContext(profile, { viewport, hasTouch: true, extraHTTPHeaders: headers });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.continue();
  });
  const p = context.pages()[0];
  const errors: string[] = [],
    requests: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => requests.push(r.url()));
  p.on("console", (m) => {
    if (m.type() === "error") console.error(name, m.text().slice(0, 200));
  });
  p.setDefaultTimeout(12_000);
  const snap = async (id: string) => p.screenshot({ path: join(out, name + "-" + id + ".png") });
  const action = (id: string) => p.locator(".reader [data-action=" + id + "]");
  async function upload(lecture = false) {
    await p.locator(".lib-top button").click();
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      p.locator("dialog [data-action=" + (lecture ? "page" : "book") + "]").click(),
    ]);
    await chooser.setFiles(fixture);
    await p.waitForSelector(".sheet canvas");
  }
  try {
    await p.goto(origin + "/library");
    await p.waitForSelector(".lib-empty");
    await snap("home");
    if (token !== "-") {
      const catalog = () => requests.filter((u) => u.includes("/api/recommendations")).length;
      assert.equal(catalog(), 0);
      const search = p.getByRole("searchbox", { name: "search library" });
      await p.locator(".kinds [data-action=book]").click();
      await p.locator("a.lib-row").filter({ hasText: "Astronomy primer" }).waitFor();
      await search.fill("astronomy");
      await p.locator("a.lib-row").filter({ hasText: "Astronomy primer" }).waitFor();
      assert.equal(await p.locator(".results .quiet").count(), 0);
      await search.fill("");
      await p.locator(".kinds [data-action=movie]").click();
      await p.locator("a.lib-row").filter({ hasText: "Looking up" }).waitFor();
      assert.equal(catalog(), 1);
      await p.locator(".kinds [data-action=movie]").click();
    }
    await p.locator(".lib-empty [data-action=edit]").click();
    await p.waitForSelector(".reader.editing", { state: "attached" });
    if (engine === chromium) await penWithTouch(p);
    await p.locator(".doc-title").fill("Optics");
    await p.locator(".doc-title").press("Enter");
    await gesture(p, "ink");
    await waitInk(p);
    await action("undo").click();
    await waitInk(p, false);
    await action("redo").click();
    await waitInk(p);
    await action("erase").click();
    await gesture(p, "ink");
    await waitInk(p, false);
    await action("undo").click();
    await waitInk(p);
    await action("type").click();
    await p.locator(".stage").click({ position: { x: 108, y: 95 } });
    await p.locator(".writing").fill("Light and lenses\nWhy does area matter?");
    await p.locator(".writing").press("Escape");
    await p.locator(".stage").click({ position: { x: 125, y: 95 } });
    assert.equal(await p.locator(".writing").inputValue(), "Light and lenses\nWhy does area matter?");
    await p.locator(".writing").press("Escape");
    await p.waitForTimeout(50);
    await snap("writing");
    await action("edit").click();
    await action("back").click();
    await p.locator(".lib-row").filter({ hasText: "Optics" }).click();
    await waitInk(p);
    assert.equal(await p.locator(".editing").count(), 0);
    assert.equal(requests.filter((u) => u.includes("/_pdf-")).length, 0);
    await action("back").click();
    const start = performance.now();
    await upload();
    const openMs = Math.round(performance.now() - start);
    assert.equal(await action("page").innerText(), "1 / 64");
    await gesture(p, "ink");
    await waitInk(p, false);
    await p.waitForTimeout(800);
    const beforeTurn = performance.now();
    await gesture(p, "turn");
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    const turnMs = Math.round(performance.now() - beforeTurn);
    await p.waitForSelector(".textLayer span");
    assert.match(await p.locator(".textLayer").innerText(), /path of light/);
    await action("edit").click();
    await gesture(p, "ink");
    await waitInk(p);
    await action("bookmark").click();
    assert.equal(await action("page").innerText(), "2 / 64");
    await action("edit").click();
    await p.waitForTimeout(150);
    const initialWidth = await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width);
    await gesture(p, "pinch");
    await p.waitForTimeout(420);
    const zoomed = await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width);
    assert.ok(zoomed > initialWidth * 1.15);
    await snap("zoom");
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await waitInk(p);
    assert.equal(await action("bookmark").getAttribute("aria-pressed"), "true");
    assert.equal(await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width), zoomed);
    await p.keyboard.press("0");
    await action("page").click();
    await p.waitForSelector(".bookmark-grid canvas");
    await snap("bookmarks");
    await p.locator("dialog input").fill("61");
    await p.locator("dialog .jump").click();
    await p.waitForSelector('.sheet[data-page="61"] canvas');
    await waitInk(p, false);
    await action("page").click();
    await p.locator(".bookmark-grid button").click();
    await waitInk(p);
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await snap("book");
    await p.setViewportSize({ width: 390, height: 844 });
    await action("edit").click();
    await waitInk(p);
    await snap("phone");
    assert.ok(await p.locator(".reader-bar").evaluate((n) => n.scrollWidth <= n.clientWidth));
    await p.setViewportSize(viewport);
    await action("back").click();
    await p.waitForSelector(".lib-row");
    await snap("recent");
    await upload(true);
    await p.mouse.move(320, 220);
    await p.mouse.wheel(0, Math.ceil(Math.min(viewport.width, 972) * 1.45));
    await p.waitForFunction(() => document.querySelector(".paging [data-action=page]")?.textContent === "2 / 64");
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await snap("lecture");
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.unrouteAll();
    await context.setOffline(true);
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await snap("offline");
    assert.deepEqual(errors, []);
    assert.equal(await p.locator("#library-error").count(), 0);
    const measurements = { openMs, turnMs };
    writeFileSync(
      join(out, name + ".json"),
      JSON.stringify({ pages: 64, measurements, requests: requests.map((u) => new URL(u).pathname), errors }, null, 2),
    );
  } catch (e) {
    await snap("failure").catch(() => {});
    console.error(
      name,
      errors,
      await p
        .locator("body")
        .innerText()
        .then((t) => t.slice(-380)),
    );
    throw e;
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
