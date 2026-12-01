// Every rendered page, opened in a real browser at a phone's width and a desktop's, checked for the ways a layout breaks
// on one and not the other: the page scrolls sideways, something sits past the edge, or something spills out of its own box
// (a word wider than the column it was given, running into its neighbour). Content inside a box that scrolls on purpose
// (the records row) is allowed past the edge. Writes a screenshot of every page at both widths, and layout-report.json.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

export const WIDTHS = [{ name: "phone", width: 360, height: 740 }, { name: "desktop", width: 1280, height: 900 }];

export async function checkLayout(artifacts: string): Promise<string[]> {
  const out = join(artifacts, "layout");
  mkdirSync(out, { recursive: true });
  const pages = readdirSync(artifacts).filter((f) => f.startsWith("page-") && f.endsWith(".html")).sort();
  const browser = await chromium.launch();
  const problems: string[] = [];
  const report: Record<string, string[]> = {};
  try {
    for (const w of WIDTHS) {
      const context = await browser.newContext({ viewport: { width: w.width, height: w.height }, deviceScaleFactor: 1 });
      for (const file of pages) {
        const page = await context.newPage();
        await page.goto(`file://${join(artifacts, file)}`);
        await page.waitForLoadState("load");
        await page.waitForTimeout(300); // the charts draw after load
        const found: string[] = await page.evaluate(() => {
          const edge = document.documentElement.clientWidth;
          const scrolls = (el: Element) => getComputedStyle(el).overflowX !== "visible";
          const inScroller = (el: Element) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) return true; return false; };
          const name = (el: Element) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : ""} "${(el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
          const found: string[] = [];
          if (document.documentElement.scrollWidth > edge) found.push(`the page scrolls sideways: ${document.documentElement.scrollWidth}px wide on a ${edge}px screen`);
          for (const el of document.querySelectorAll("body *")) {
            const box = el.getBoundingClientRect();
            if (!box.width || inScroller(el)) continue;
            if (box.right > edge + 1 || box.left < -1) {
              // name only the outermost one: its children are past the edge because it is
              const parent = el.parentElement!.getBoundingClientRect();
              if (el.parentElement === document.body || (parent.right <= edge + 1 && parent.left >= -1)) found.push(`past the edge (${Math.round(box.left)} to ${Math.round(box.right)}px): ${name(el)}`);
            }
            if (el instanceof HTMLElement && !scrolls(el) && getComputedStyle(el).display !== "inline" && el.scrollWidth > el.clientWidth + 1 && !found.includes(`spills out of its box (${el.scrollWidth}px of content in ${el.clientWidth}px): ${name(el)}`))
              found.push(`spills out of its box (${el.scrollWidth}px of content in ${el.clientWidth}px): ${name(el)}`);
          }
          // a box that spills makes every box around it spill too: name only the innermost
          const spilt = [...document.querySelectorAll("body *")].filter((el) => el instanceof HTMLElement && !scrolls(el) && !inScroller(el) && getComputedStyle(el).display !== "inline" && el.scrollWidth > el.clientWidth + 1);
          const innermost = new Set(spilt.filter((el) => !spilt.some((other) => other !== el && el.contains(other))).map(name));
          return found.filter((f) => !f.startsWith("spills") || innermost.has(f.slice(f.indexOf("): ") + 3)));
        });
        report[`${w.name} ${file}`] = found;
        problems.push(...found.map((f) => `${w.name} (${w.width}px) ${file}: ${f}`));
        await page.screenshot({ path: join(out, `${w.name}-${file.replace(/\.html$/, "")}.png`), fullPage: true });
        await page.close();
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  writeFileSync(join(artifacts, "layout-report.json"), JSON.stringify(report, null, 1));
  return problems;
}
