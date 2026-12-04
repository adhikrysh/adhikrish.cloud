// Every page of the running worker, opened in real browsers the way a person opens them: an iphone (webkit, safari's
// engine, touch, 3x screen, 390px) and a desktop (chromium, 1280px). Runs in node (test/crawl.ts), not bun. It starts at / and follows every link, so a new page is
// checked without anyone listing it. On each page it checks what can break on one screen and not the other:
//   - the page answers 200, loads every script and image it asks for, and throws nothing
//   - nothing scrolls sideways, sits past the edge, or spills out of its box (a word wider than its column)
//   - every chart and the people graph actually drew: a canvas of real size with pixels on it, not an empty box
// Content inside a box that scrolls on purpose (the records row) may sit past the edge.
// Writes one screenshot per kind of page per screen to <artifacts>/layout/, and <artifacts>/layout-report.json.
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, webkit, type Browser, type Page } from "playwright";

const SCREENS = [
  { name: "phone", engine: webkit, context: devices["iPhone 13"] },
  { name: "desktop", engine: chromium, context: { viewport: { width: 1280, height: 900 } } },
];

/** A url's kind: ids become N and dates D, and the query keeps only its keys, so /journal/7 and /journal/8 are one kind,
 * and so are /daily/2026-11-30 and the day before it (each day links to the next, forever). */
const kind = (u: URL) => `${u.pathname.replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/g, "/D").replace(/\/\d+(?=\/|$)/g, "/N")}?${[...u.searchParams.keys()].sort().join("&")}`;
const PER_KIND = 2; // check two of each kind: a thousand rows' pages are one page, not a thousand
const MAX_PAGES = 300;

/** What is wrong on the page as it stands: layout, charts, graph. Runs in the browser. */
function inspect(): string[] {
  const edge = document.documentElement.clientWidth;
  const scrolls = (el: Element) => getComputedStyle(el).overflowX !== "visible";
  const inScroller = (el: Element) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) return true; return false; };
  const name = (el: Element) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const found: string[] = [];
  if (document.documentElement.scrollWidth > edge) found.push(`the page scrolls sideways: ${document.documentElement.scrollWidth}px wide on a ${edge}px screen`);
  const all = [...document.querySelectorAll("body *")];
  for (const el of all) {
    const box = el.getBoundingClientRect();
    if (!box.width || inScroller(el)) continue;
    const parent = el.parentElement!.getBoundingClientRect(); // name only the outermost: its children are past the edge because it is
    if ((box.right > edge + 1 || box.left < -1) && (el.parentElement === document.body || (parent.right <= edge + 1 && parent.left >= -1)))
      found.push(`past the edge (${Math.round(box.left)} to ${Math.round(box.right)}px): ${name(el)}`);
  }
  // a box that spills makes every box around it spill too: name only the innermost
  const spilt = all.filter((el) => el instanceof HTMLElement && !scrolls(el) && !inScroller(el) && getComputedStyle(el).display !== "inline" && el.scrollWidth > el.clientWidth + 1) as HTMLElement[];
  for (const el of spilt) if (!spilt.some((o) => o !== el && el.contains(o))) found.push(`spills out of its box (${el.scrollWidth}px of content in ${el.clientWidth}px): ${name(el)}`);
  // a drawing counts when a canvas inside it has real size and at least one pixel that isn't transparent
  const painted = (el: Element) => [...el.querySelectorAll("canvas")].some((c) => {
    if (c.width < 10 || c.height < 10 || !c.getBoundingClientRect().width) return false;
    const px = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
    if (!px) return false;
    for (let i = 3; i < px.length; i += 4) if (px[i]) return true;
    return false;
  });
  for (const el of document.querySelectorAll<HTMLElement>("[data-chart]")) {
    const c = JSON.parse(el.dataset.chart!);
    if (!c.points.length && !c.streams?.length) continue; // nothing to draw: the box stays empty on purpose
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) found.push(`a chart has no size (${Math.round(box.width)}×${Math.round(box.height)}px): ${name(el.closest("section") ?? el)}`);
    else if (!painted(el)) found.push(`a chart drew nothing: ${name(el.closest("section") ?? el)}`);
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-graph]")) if (!painted(el)) found.push("the graph drew nothing");
  if (document.querySelector("#trends") && !document.querySelector("#trends .graph, #trends .empty")) found.push("the numbers drew nothing");
  for (const el of document.querySelectorAll<HTMLElement>("#trends .graph")) if (!painted(el)) found.push(`a graph drew nothing: ${name(el.closest("section") ?? el)}`);
  return found;
}

/** Crawl the site at `origin` from / in each screen. `headers` go with every request (the access jwt). Returns every problem. */
export async function checkSite(origin: string, headers: Record<string, string>, artifacts: string): Promise<string[]> {
  const out = join(artifacts, "layout");
  rmSync(out, { recursive: true, force: true });
  rmSync(join(artifacts, "layout-progress.txt"), { force: true });
  mkdirSync(out, { recursive: true });
  const problems: string[] = [];
  const report: Record<string, string[]> = {};
  for (const screen of SCREENS) {
    const browser: Browser = await screen.engine.launch();
    try {
      // one page in a fresh context: what it found, and its links (or undefined if it never finished)
      const visit = async (url: URL, screenshot: string | undefined, stage: { now: string }) => {
        const context = await browser.newContext({ ...screen.context, extraHTTPHeaders: headers });
        try {
          // only this site: the font and icon come from the public site, which a test must not depend on (the system font stands in)
          await context.route("**/*", (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
          const page: Page = await context.newPage();
          const errors: string[] = [];
          const ours = (u: string) => !u || u.startsWith(origin);
          page.on("pageerror", (e) => errors.push(`threw: ${e.message}`));
          page.on("console", (m) => { if (m.type() === "error" && ours(m.location().url)) errors.push(`console error: ${m.text()}`); });
          page.on("requestfailed", (r) => { if (ours(r.url())) errors.push(`could not load ${r.url().replace(origin, "")}: ${r.failure()?.errorText}`); });
          page.on("response", (r) => { if (r.url() !== url.href && r.url().startsWith(origin) && r.status() >= 400) errors.push(`${r.status()} for ${r.url().replace(origin, "")}`); });
          stage.now = "loading";
          const response = await page.goto(url.href, { waitUntil: "load", timeout: 20_000 });
          await page.waitForTimeout(400); // the charts and the graph draw after load
          const status = response?.status() ?? 0;
          if (status !== 200) return { found: [`answered ${status}`, ...errors], links: [] as string[] };
          stage.now = "checking";
          const found = [...errors, ...(await page.evaluate(inspect))];
          stage.now = "taking its screenshot";
          if (screenshot) await page.screenshot({ path: screenshot, fullPage: true });
          // the year of training: pick a sport, then its newest day. only that sport's numbers stay, and that day's sessions open
          if (await page.$(".year")) {
            stage.now = "picking a sport and a day";
            const sport = await page.$eval(".chips button:nth-child(2)", (b) => { (b as HTMLElement).click(); return (b as HTMLElement).dataset.kind!; });
            await page.$$eval(".squares button:not(:disabled)", (days) => (days.at(-1) as HTMLElement).click());
            const shown = await page.evaluate(() => ({
              sports: [...document.querySelectorAll<HTMLElement>("[data-sport]")].filter((s) => s.getBoundingClientRect().height).map((s) => s.dataset.sport),
              sessions: [...document.querySelectorAll<HTMLElement>(".picked li")].filter((l) => l.getBoundingClientRect().height).map((l) => l.dataset.kind),
            }));
            if (shown.sports.some((s) => s !== sport) || !shown.sessions.length || shown.sessions.some((k) => k !== sport)) found.push(`picking ${sport} and a day showed ${JSON.stringify(shown)}`);
            found.push(...(await page.evaluate(inspect)).map((f) => `with a day open: ${f}`));
            if (screenshot) await page.screenshot({ path: screenshot.replace(".png", "-picked.png"), fullPage: true });
          }
          // a page of numbers: its days open in a card where the graph was pressed, and the card links to the day's page
          const graph = page.locator("#trends .graph").first();
          if (await graph.count()) {
            stage.now = "opening a day";
            const box = (await graph.boundingBox())!;
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForSelector(".pop", { timeout: 3_000 }).catch(() => found.push("pressing a graph opened no day"));
            found.push(...(await page.evaluate(inspect)).map((f) => `with a day open: ${f}`));
            if (screenshot) await page.screenshot({ path: screenshot.replace(".png", "-day.png") });
          }
          stage.now = "reading its links";
          const links: string[] = await page.$$eval("a[href]", (as) => as.map((a) => (a as HTMLAnchorElement).href));
          return { found, links };
        } finally {
          await Promise.race([context.close().catch(() => {}), new Promise((done) => setTimeout(done, 5_000))]); // never wait long on a stuck page
        }
      };
      const seen = new Set<string>(), shot = new Set<string>(), kinds = new Map<string, number>([[kind(new URL("/", origin)), 1]]), queue = [new URL("/", origin)];
      while (queue.length && seen.size < MAX_PAGES) {
        const url = queue.shift()!;
        seen.add(url.href);
        const where = `${url.pathname}${url.search}`;
        const screenshot = shot.has(kind(url)) ? undefined : join(out, `${screen.name}${where.replace(/[^\w]+/g, "-").replace(/-$/, "") || "-home"}.png`);
        shot.add(kind(url)); // the first of its kind gets a picture
        // a page that never finishes is opened once more in a fresh context: a browser can stall on its own deep into a long
        // run, but a page stuck in a loop hangs both times, and then it is a problem
        const started = Date.now();
        let result: { found: string[]; links: string[] } | undefined, stage = { now: "opening" };
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
          stage = { now: "opening" };
          result = await Promise.race([visit(url, screenshot, stage), new Promise<undefined>((done) => setTimeout(done, 20_000))]);
        }
        let found = result?.found;
        if (!found) { // stuck: ask the worker itself, so the report says whether the server or the browser is the one stuck
          const t = Date.now();
          const health = await fetch(`${origin}/_health`, { signal: AbortSignal.timeout(5_000) }).then((r) => `${r.status}`, (e) => `no answer (${e.name})`);
          found = [`hung while ${stage.now}, twice; the worker's /_health said ${health} in ${Date.now() - t}ms`];
        }
        report[`${screen.name} ${where}`] = found;
        problems.push(...found.map((f) => `${screen.name} ${where}: ${f}`));
        appendFileSync(join(artifacts, "layout-progress.txt"), `${new Date().toISOString().slice(11, 19)} ${screen.name} ${where} ${Date.now() - started}ms ${found.join(" | ") || "ok"}\n`);
        // every link to a page of this site, two of each kind
        for (const href of result?.links ?? []) {
          const next = new URL(href);
          next.hash = "";
          if (next.origin !== url.origin || next.pathname.startsWith("/api") || seen.has(next.href) || queue.some((q) => q.href === next.href)) continue;
          const k = kind(next);
          if ((kinds.get(k) ?? 0) >= PER_KIND) continue;
          kinds.set(k, (kinds.get(k) ?? 0) + 1);
          queue.push(next);
        }
      }
      report[`${screen.name}: pages checked`] = [String(seen.size)];
    } finally {
      await browser.close();
    }
  }
  writeFileSync(join(artifacts, "layout-report.json"), JSON.stringify(report, null, 1));
  return problems;
}
