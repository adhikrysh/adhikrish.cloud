// node test/library.ts <origin> <access jwt or -> <artifact path>
import { sentence } from "./pencil.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
// Record an original, silent test clip using Playwright's bundled video encoder.
const temp = mkdtempSync(join(tmpdir(), "library-film-"));
const film = await printer.newPage({ viewport: { width: 320, height: 180 }, recordVideo: { dir: temp } });
await film.setContent(
  `<style>
  body{margin:0;background:linear-gradient(120deg,#162230,#296486);color:white;display:grid;place-items:center;font:25px Georgia}
  span{animation:rise 3s linear infinite}@keyframes rise{from{transform:translateY(60px)}to{transform:translateY(-60px)}}
  </style><span>Looking up</span>`,
);
await film.waitForTimeout(3000);
await film.close();
const clip = { name: "night.webm", mimeType: "video/webm", buffer: readFileSync(await film.video()!.path()) };
await printer.close();
rmSync(temp, { recursive: true, force: true });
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
      type,
      x,
      y: 320,
      pointerType: "pen",
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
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
    await p.locator(".reader [data-action=undo]").tap();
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
  const context = await engine.launchPersistentContext(profile, {
    viewport,
    hasTouch: true,
    extraHTTPHeaders: headers,
  });
  await context.route("https://adhikrish.cloud/**", (route) => route.abort());
  const primer = engine === chromium ? "Astronomy primer" : "Lunar primer";
  const crossDevice = engine === chromium ? "test 1" : "test 2";
  if (token !== "-" && engine === chromium) {
    assert.equal(new URL(origin).hostname, "localhost");
    const recommendations = await (await fetch(origin + "/api/recommendations", { headers })).json();
    const sky = recommendations.rows.find((r: { title: string }) => r.title === "Night skies");
    const upload = await fetch(origin + "/api/_library/saved-" + sky.id + "/pdf", {
      method: "PUT",
      headers: { ...headers, "content-type": "application/pdf" },
      body: buffer,
    });
    assert.ok(upload.ok, "seed private R2 PDF: " + (await upload.text()));
  }
  const initial = context.pages()[0];
  const p = await context.newPage();
  if (initial) await initial.close();
  await p.bringToFront();
  // WebKit reports failed access checks when navigation interrupts an API response.
  async function quiet() {
    let last;
    do {
      last = requests.length;
      await p.waitForTimeout(240);
    } while (last !== requests.length);
  }
  const errors: string[] = [],
    requests: string[] = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("pageerror", e.message, requests.slice(-2));
  });
  p.on("request", (r) => requests.push(r.url()));
  p.on("console", (m) => {
    if (m.type() === "error") console.error(name, m.text().slice(0, 200));
  });
  p.setDefaultTimeout(12_000);
  const snap = async (id: string) => p.screenshot({ path: join(out, name + "-" + id + ".png") });
  const action = (id: string) => p.locator(".reader [data-action=" + id + "]");
  async function upload(lecture = false) {
    await p.locator(".lib-top button").tap();
    const [chooser] = await Promise.all([
      p.waitForEvent("filechooser"),
      p.locator("dialog [data-action=" + (lecture ? "page" : "book") + "]").tap(),
    ]);
    await chooser.setFiles(fixture);
    await p.waitForSelector(".sheet canvas");
  }
  try {
    if (token !== "-" && engine === chromium) {
      // Simulate the previous release: an existing document with no server record.
      await p.goto(origin + "/api/_library");
      await p.evaluate(
        () =>
          new Promise<void>((resolve, reject) => {
            const open = indexedDB.open("senior-intern-library", 1);
            open.onupgradeneeded = () => {
              const db = open.result;
              const id = "a".repeat(32);
              db.createObjectStore("files");
              db.createObjectStore("items", { keyPath: "id" }).add({
                id,
                kind: "note",
                title: "Earlier lecture",
                pages: 1,
                pdf: false,
                bookmarks: [],
                modified: 42,
                view: { page: 1, zoom: 1, x: 0, y: 0 },
              });
              const marks = db.createObjectStore("marks", { keyPath: ["item", "mark.id"] });
              marks.createIndex("page", ["item", "mark.page"]);
              marks.add({
                item: id,
                mark: { id: "first", page: 1, kind: "text", x: 32, y: 80, text: "written on the original device" },
              });
              marks.add({ item: id, mark: { id: "second", page: 1, kind: "ink", points: [32, 113, 300, 113] } });
            };
            open.onsuccess = () => {
              open.result.close();
              resolve();
            };
            open.onerror = () => reject(open.error);
          }),
      );
    }

    await p.goto(origin + "/library");
    await p.waitForSelector(".lib-top");
    await snap("home");

    if (token !== "-") {
      const catalog = () => requests.filter((u) => u.includes("/api/recommendations")).length;
      assert.equal(catalog(), 0);
      const search = p.getByRole("searchbox", { name: "search library" });
      await p.locator(".kinds [data-action=book]").tap();
      await p.locator(".lib-row").filter({ hasText: primer }).waitFor();
      assert.equal(
        await p.locator(".results a[href^='/recommendations/']").count(),
        0,
        "library must open media, not metadata",
      );
      await search.fill(primer);
      await p.locator(".lib-row").filter({ hasText: primer }).waitFor();
      assert.equal(await p.locator(".results .quiet").count(), 0);
      await search.fill("");
      await p.locator(".kinds [data-action=movie]").tap();
      await p.locator(".lib-row").filter({ hasText: "Looking up" }).waitFor();
      assert.equal(catalog(), 1);
      await p.locator(".kinds [data-action=movie]").tap();
    }
    await p.locator(".lib-top button").tap();
    await p.locator("dialog [data-action=edit]").tap();
    await p.waitForSelector(".reader.editing", { state: "attached" });
    if (engine === chromium) await penWithTouch(p);
    await p.locator(".doc-title").fill("Optics");
    await p.locator(".doc-title").press("Enter");
    await gesture(p, "ink");
    await waitInk(p);
    await action("undo").tap();
    await waitInk(p, false);
    await action("redo").tap();
    await waitInk(p);
    await action("erase").tap();
    await gesture(p, "ink");
    await waitInk(p, false);
    await action("undo").tap();
    await waitInk(p);
    await action("type").tap();
    await p.locator(".stage").tap({ position: { x: 108, y: 95 } });
    await p.locator(".writing").fill("Light and lenses\nWhy does area matter?");
    await p.locator(".writing").press("Escape");
    await p.locator(".stage").tap({ position: { x: 125, y: 95 } });
    assert.equal(await p.locator(".writing").inputValue(), "Light and lenses\nWhy does area matter?");
    await p.locator(".writing").press("Escape");
    await p.waitForTimeout(50);
    await snap("writing");
    await action("edit").tap();
    await action("back").tap();
    await p.locator(".lib-row").filter({ hasText: "Optics" }).tap();
    await waitInk(p);
    assert.equal(await p.locator(".editing").count(), 0);
    assert.equal(requests.filter((u) => u.includes("/_pdf-")).length, 0);
    await action("back").tap();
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
    await action("edit").tap();
    await gesture(p, "ink");
    await waitInk(p);
    await action("bookmark").tap();
    assert.equal(await action("page").innerText(), "2 / 64");
    await action("edit").tap();
    await p.waitForTimeout(150);
    const initialWidth = await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width);
    await gesture(p, "pinch");
    await p.waitForTimeout(420);
    const zoomed = await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width);
    assert.ok(zoomed > initialWidth * 1.15);
    await snap("zoom");
    await quiet();
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await waitInk(p);
    assert.equal(await action("bookmark").getAttribute("aria-pressed"), "true");
    assert.equal(await p.locator(".sheet").evaluate((n) => n.getBoundingClientRect().width), zoomed);
    await p.keyboard.press("0");
    await action("page").tap();
    await p.waitForSelector(".bookmark-grid canvas");
    await snap("bookmarks");
    await p.locator("dialog input").fill("61");
    await p.locator("dialog .jump").tap();
    await p.waitForSelector('.sheet[data-page="61"] canvas');
    await waitInk(p, false);
    await action("page").tap();
    await p.locator(".bookmark-grid button").tap();
    await waitInk(p);
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await snap("book");
    await p.setViewportSize({ width: 390, height: 844 });
    await action("edit").tap();
    await waitInk(p);
    await snap("phone");
    assert.ok(await p.locator(".reader-bar").evaluate((n) => n.scrollWidth <= n.clientWidth));
    await p.setViewportSize(viewport);
    await action("back").tap();
    await p.waitForSelector(".lib-row");
    await snap("recent");
    if (token !== "-") {
      const books = p.locator(".kinds [data-action=book]");
      const movies = p.locator(".kinds [data-action=movie]");
      const row = (title: string) => p.locator(".lib-row").filter({ hasText: title });
      const trash = (title: string) => p.locator(".lib-item").filter({ hasText: title }).locator(".lib-trash");
      const attach = async (title: string, file: typeof fixture) => {
        const [chooser] = await Promise.all([p.waitForEvent("filechooser"), row(title).tap()]);
        await chooser.setFiles(file);
      };
      await books.tap();
      await row(primer).waitFor();
      await snap("books");
      await p.setViewportSize({ width: 375, height: 812 });
      await snap("books-phone");
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await p.setViewportSize(viewport);
      await attach(primer, fixture);
      await p.waitForSelector(".sheet canvas");
      await gesture(p, "turn");
      await p.waitForSelector('.sheet[data-page="2"] canvas');
      await action("edit").tap();
      await sentence(p, "touch", 185);
      await sentence(p, "pen", 250);
      assert.equal(await action("page").innerText(), "2 / 64");
      await snap("book-sentences");
      await action("back").tap();
      await row(primer).tap();
      await p.waitForSelector('.sheet[data-page="2"] canvas');
      assert.equal(new URL(p.url()).pathname, "/library");
      await action("back").tap();
      await books.tap();
      await quiet();
      await row(primer).tap();
      await p.waitForSelector('.sheet[data-page="2"] canvas');
      await action("back").tap();
      {
        await books.tap();
        await quiet();
        await row("Night skies").tap();
        await p.waitForSelector(".sheet canvas");
        await action("back").tap();
      }
      await quiet();
      await context.unrouteAll();
      await p.reload({ waitUntil: "domcontentloaded" });
      await movies.tap();
      await row("Looking up").waitFor();
      await quiet();
      await attach("Looking up", clip);
      await p.waitForSelector(".movie video");
      {
        await p.waitForFunction(() => document.querySelector("video")!.currentTime > 0.12);
        await p.locator("video").evaluate((v) => {
          v.pause();
          v.currentTime = 0.6;
        });
        await p.waitForFunction(() => !document.querySelector("video")!.seeking);
        await snap("playing");
      }
      await p.locator(".movie [data-action=back]").tap();
      await movies.tap();
      await quiet();
      // Assert where playback starts. Simply waiting for the timestamp also passes from zero.
      await p.evaluate(() => {
        document.addEventListener(
          "playing",
          (e) => {
            const video = e.target as HTMLVideoElement;
            video.dataset.start = String(video.currentTime);
          },
          { once: true, capture: true },
        );
      });
      await row("Looking up").tap();
      const resumed = await p.waitForSelector(".movie video[data-start]");
      assert.ok(Number(await resumed.getAttribute("data-start")) >= 0.55, "movie lost its place");
      await p.locator(".movie [data-action=back]").tap();
      await snap("recent-media");
      await row("Optics").waitFor();
      await trash("Optics").tap();
      await p.locator(".discard").getByText("cancel").tap();
      await row("Optics").waitFor();
      await trash("Optics").tap();
      await p.locator(".discard").getByText("delete everywhere", { exact: true }).tap();
      await row("Optics").waitFor({ state: "detached" });
      await quiet();
      await p.reload({ waitUntil: "domcontentloaded" });
      await row("Looking up").waitFor();
      assert.equal(await row("Optics").count(), 0);
      await movies.tap();
      const savedTitle = engine === chromium ? "Southern stars" : "Solar storms";
      await row(savedTitle).waitFor();
      p.once("dialog", (d) => d.accept());
      await trash(savedTitle).tap();
      await row(savedTitle).waitFor({ state: "detached" });
      await quiet();
      await p.reload({ waitUntil: "domcontentloaded" });
      await movies.tap();
      await p.waitForSelector(".results:not([aria-busy]) .lib-row");
      await quiet();
      assert.equal(await row(savedTitle).count(), 0);
      await row("Looking up").waitFor();
      await movies.tap();
      assert.equal(requests.filter((u) => new URL(u).pathname.startsWith("/recommendations/")).length, 0);
    }
    await p.locator(".lib-top button").tap();
    await p.locator("dialog [data-action=edit]").tap();
    if (token !== "-") {
      await quiet();
      await context.setOffline(true);
    }
    await p.locator(".doc-title").fill(crossDevice);
    await p.locator(".doc-title").press("Enter");
    await sentence(p, "touch", 120);
    await sentence(p, "pen", 205);
    await sentence(p, "pen", 290);
    await snap("sentences");
    const firstID = new URL(p.url()).hash.slice(1);
    await action("back").tap();
    await p.locator(".lib-row").filter({ hasText: crossDevice }).waitFor();
    if (token !== "-") {
      await context.setOffline(false);
      await p.waitForFunction(
        async (id) => {
          const r = await fetch("/api/_library/" + id);
          const data = await r.json();
          return r.ok && data.marks.length === 45;
        },
        firstID,
        { polling: 250 },
      );
    }
    await quiet();
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.locator(".lib-row").filter({ hasText: crossDevice }).tap();
    await waitInk(p);
    await snap("sentences-reopened");
    if (token !== "-") {
      const second = mkdtempSync(join(tmpdir(), "reader-peer-"));
      const other = await engine.launchPersistentContext(second, {
        hasTouch: true,
        extraHTTPHeaders: headers,
        viewport: { width: 390, height: 844 },
      });
      const device = other.pages()[0];
      try {
        await device.route("https://adhikrish.cloud/**", (route) => route.abort());
        await device.goto(origin + "/library");
        device.setDefaultTimeout(10000);
        await device.locator(".lib-row").filter({ hasText: "Earlier lecture" }).tap();
        await waitInk(device);
        await device.locator(".reader [data-action=edit]").tap();
        await device.locator(".reader [data-action=type]").tap();
        await device.locator(".stage").tap({ position: { x: 25, y: 50 } });
        assert.equal(await device.locator(".writing").inputValue(), "written on the original device");
        await device.locator(".writing").press("Escape");
        await device.locator(".reader [data-action=back]").tap();
        await device.getByRole("searchbox").fill(crossDevice);
        await device.locator(".lib-row").filter({ hasText: crossDevice }).waitFor({ timeout: 10000 });
        const found = await device.locator(".lib-row").filter({ hasText: crossDevice }).count();
        assert.equal(found, 1);
        await device.locator(".lib-row").filter({ hasText: crossDevice }).tap();
        await waitInk(device);
        assert.equal(new URL(device.url()).hash, "#" + firstID);
        await device.screenshot({ path: join(out, name + "-second-device.png") });
        await device.locator(".reader [data-action=back]").tap();
        await device.getByRole("searchbox").fill(primer);
        await device.locator(".lib-row").filter({ hasText: primer }).tap();
        await device.waitForSelector('.sheet[data-page="2"] canvas', { timeout: 8000 });
        await waitInk(device);
        await device.screenshot({ path: join(out, name + "-second-device-book.png") });
        writeFileSync(
          join(out, name + "-profiles.json"),
          JSON.stringify({
            created: crossDevice,
            original: await p.locator(".doc-title").inputValue(),
            otherProfileMatches: found,
          }),
        );
      } catch (error) {
        console.error("second device", await device.locator("body").innerText());
        throw error;
      } finally {
        await other.close();
        rmSync(second, { recursive: true, force: true });
      }
    }
    await action("back").tap();
    await upload(true);
    await p.mouse.move(320, 220);
    await p.mouse.wheel(0, Math.ceil(Math.min(viewport.width, 972) * 1.45));
    await p.waitForFunction(() => document.querySelector(".paging [data-action=page]")?.textContent === "2 / 64");
    await p.waitForSelector('.sheet[data-page="2"] canvas');
    await snap("lecture");
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await quiet();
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
    if (await p.locator("video").count())
      console.error(
        clip.buffer.length,
        await p
          .locator("video")
          .evaluate((v) => [v.error?.code, v.error?.message, v.networkState, v.duration, v.currentTime]),
      );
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
