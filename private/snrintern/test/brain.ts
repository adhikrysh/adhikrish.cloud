import { chromium, webkit, devices } from "playwright";
import assert from "node:assert/strict";

const [origin, jwt, out] = process.argv.slice(2);
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage(engine === webkit ? devices["iPhone 13"] : {});
    await page.route("**/*", route => {
      const r = route.request();
      if (new URL(r.url()).origin !== origin) return route.fulfill({body:"preview"});
      return route.continue({headers:{...r.headers(),"cf-access-jwt-assertion":jwt}});
    });
    page.setDefaultTimeout(5000);
    const title = "observations " + engine.name();
    const file = {name:"notes.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify([
      {title:"flight "+engine.name(),source:"flight_source_"+engine.name(),archived:0,topic:"space",body:"[[navigation]]"}
    ]))};
    for (const added of [1,0]) {
      await page.goto(origin + "/brain?import=1");
      await page.getByLabel("notes file").setInputFiles(file);
      await page.getByText("import and verify").click();
      await page.getByText("1 of 1 verified, "+added+" added").waitFor();
    }
    await page.goto(origin + "/brain/new");
    await page.getByLabel("title").fill(title);
    await page.getByLabel("topic").fill("space");
    await page.getByLabel("Markdown").fill("[[navigation]] and [paper](https://example.org/paper.pdf)\n\n<script>window.bad=true</script>");
    await page.getByText("save",{exact:true}).click();
    await page.getByRole("heading",{name:title}).waitFor();
    assert.equal(await page.locator(".prose script").count(),0);
    await page.getByText("paper",{exact:true}).click();
    await page.getByText("full screen").click();
    assert.equal(await page.locator("aside.expanded").count(),1);
    await page.getByText("close",{exact:true}).click();
    await page.getByText("edit",{exact:true}).click();
    await page.getByLabel("Markdown").fill("[[navigation]] and **measurements**");
    await page.getByText("save",{exact:true}).click();
    await page.locator(".prose strong").waitFor();
    await page.locator(".prose a").click();
    await page.getByRole("link",{name:title}).waitFor();
    await page.getByText("graph",{exact:true}).click();
    await page.locator(".network circle").first().click();
    await page.getByText("linked notes").waitFor();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:out+"/brain-"+engine.name()+".png"});
  } finally {await browser.close()}
}
