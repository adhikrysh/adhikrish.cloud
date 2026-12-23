import { chromium, webkit, devices } from "playwright";
import assert from "node:assert/strict";

type Dot = {x:number;y:number};
declare global {
  interface Window { drawing: {dots:Dot[]; titles:string[]} }
}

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
    const errors:string[]=[];
    page.on("pageerror",e=>errors.push(e.message));
    const title = "observations " + engine.name();
    assert.equal((await page.goto(origin + "/brain/new"))?.status(),404);
    const created = await page.request.post(origin + "/api/_brain", {
      headers:{"cf-access-jwt-assertion":jwt},
      data:{title,topic:"space",body:"[[navigation]] and [paper](https://example.org/paper.pdf)\n\n<script>window.bad=true</script>"}
    });
    assert.equal(created.status(),201);
    await page.goto(origin + "/brain/" + (await created.json()).id);
    await page.getByRole("heading",{name:title}).waitFor();
    assert.equal(await page.locator(".prose script").count(),0);
    await page.getByText("paper",{exact:true}).click();
    await page.getByText("full screen").click();
    assert.equal(await page.locator("aside.expanded").count(),1);
    await page.getByText("close",{exact:true}).click();
    await page.getByText("edit",{exact:true}).click();
    assert.deepEqual(await page.locator("select[aria-label=topic] option").allTextContents(),["ai","software","space","thoughts","work"]);
    await page.getByLabel("Markdown").fill("[[navigation]] and **measurements**");
    await page.getByText("save",{exact:true}).click();
    await page.locator(".prose strong").waitFor();
    await page.locator(".prose a").click();
    await page.getByRole("link",{name:title}).waitFor();
    await page.getByRole("link",{name:"graph",exact:true}).click();
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    const graph = page.locator("canvas.network");
    await graph.waitFor();
    assert.equal(await page.locator("nav .tabs a.on").innerText(),"brain");
    assert.equal(await page.getByRole("link",{name:"new note"}).count(),0);
    for (const name of ["all notes","archived notes"]) {
      const link = page.getByRole("link",{name,exact:true});
      await link.locator("svg").waitFor();
      assert.equal(await link.getAttribute("title"),name);
      const hit = (await link.boundingBox())!;
      assert(hit.width >= 44 && hit.height >= 44);
    }
    await page.keyboard.press("/");
    const search=page.getByRole("search").getByRole("searchbox");
    assert(await search.evaluate(el=>el===document.activeElement));
    await search.fill("delay");
    await page.locator(".entry a",{hasText:"Spacing"}).waitFor();
    assert(await graph.isVisible());
    await search.press("Escape");
    await page.getByRole("link",{name:"all notes",exact:true}).click();
    await page.locator(".entry a",{hasText:"Spacing"}).waitFor();
    const cards = page.locator(".topics .card");
    assert.equal(await cards.count(),0);
    await page.getByRole("link",{name:"graph",exact:true}).click();
    await cards.first().waitFor();
    assert.deepEqual(await cards.allTextContents(),["ai","software","space","thoughts"]);
    await page.screenshot({path:out+"/topics-"+engine.name()+".png",fullPage:true});
    await cards.filter({hasText:"software"}).click();
    await page.locator(".entry a",{hasText:"Feedback loops"}).waitFor();
    assert.equal(await page.locator(".entry").count(),2);
    assert(await graph.isVisible());
    assert.deepEqual(await page.locator(".topic-index .entry a").allTextContents(),["Feedback loops","measurements"]);
    assert.deepEqual(await page.locator(".topic-index .actions a").allTextContents(),["ai","space"]);
    await page.screenshot({path:out+"/topic-"+engine.name()+".png",fullPage:true});
    // Inspect only what the browser paints. No hooks into the force simulation.
    await page.addInitScript(() => {
      const frame: Window["drawing"] = window.drawing = {dots:[],titles:[]};
      const ctx = CanvasRenderingContext2D.prototype;
      const {clearRect,arc,fillText} = ctx;
      ctx.clearRect = function(...args) {
        frame.dots.length = frame.titles.length = 0;
        return clearRect.apply(this,args);
      };
      ctx.arc = function(...args) {
        frame.dots.push({x:args[0],y:args[1]});
        return arc.apply(this,args);
      };
      ctx.fillText = function(...args) {
        frame.titles.push(args[0]);
        return fillText.apply(this,args);
      };
    });
    await page.getByRole("link",{name:"graph",exact:true}).click();

    await graph.waitFor();
    await page.waitForFunction(() => window.drawing.titles.includes("navigation"));
    await page.screenshot({path:out+"/brain-"+engine.name()+".png"});
    const dot = () => graph.evaluate(canvas => {
      const box = canvas.getBoundingClientRect();
      const distance = (p:Dot) => Math.hypot(p.x-box.width/2,p.y-box.height/2);
      const p = window.drawing.dots.reduce((a,b)=>distance(a)<distance(b)?a:b);
      return {x:p.x+box.x,y:p.y+box.y};
    });
    if (engine === chromium) {
      const p = await dot();
      await page.mouse.move(p.x,p.y);
      await page.mouse.down();
      await page.mouse.move(p.x+80,p.y+40,{steps:8});
      await page.waitForFunction(({x,y})=>{
        const box = document.querySelector("canvas.network")!.getBoundingClientRect();
        return window.drawing.dots.some(p=>Math.hypot(p.x+box.x-x-80,p.y+box.y-y-40)<3);
      },p);
      await page.mouse.up();
      assert.equal(page.url(),origin+"/brain");
      assert.equal(await page.locator(".selected a").count(),0);
      const target = await dot();
      await page.mouse.click(target.x,target.y,{button:"right"});
      await page.locator(".selected a").first().waitFor();
      await button("local graph").click();
      await page.waitForURL(/local=/);
      await button("graph settings").click();
      await page.getByLabel("depth",{exact:true}).waitFor();
      await page.goto(origin+"/brain");
      await graph.waitFor();
    }
    await button("graph settings").click();
    await page.getByLabel("filter notes",{exact:true}).fill("Spacing");
    await page.waitForFunction(()=> {
      const {dots,titles}=window.drawing;
      return dots.length===1 && titles.includes("Spacing");
    });
    await button("graph settings").click();
    const point = await dot();
    if (engine === webkit) {
      await page.touchscreen.tap(point.x,point.y);
      await page.locator(".selected a").first().waitFor();
      const next = await dot();
      await page.touchscreen.tap(next.x,next.y);
    }
    else await page.mouse.click(point.x,point.y);
    await page.getByRole("heading",{name:"Spacing",exact:true}).waitFor();

    // A full-size collection without putting personal data in the repository.
    // Field notes link to their expedition log, to nearby observations and occasionally across expeditions.
    const nodes = Array.from({length:482},(_,i)=>({
      id:i+1,title:i%30?"Field observation "+(i+1):"Expedition log "+(i+1),topic:"Expedition "+Math.floor(i/30)
    }));
    const edges = nodes.flatMap(({id},i)=>{
      const hub = i-i%30+1;
      const targets = [(id===hub ? (i+7)%482+1 : hub), i===481 ? 2 : id+1, (i+3)%482+1];
      if (i<168) targets.push(id+73);
      return targets.map(b=>({a:id,b}));
    });
    await page.route("**/api/_brain/graph*",route=>route.fulfill({json:{nodes,edges,missing:[],attachments:[]}}));
    await page.goto(origin+"/brain");
    await button("graph settings").click();
    await page.getByText("groups",{exact:true}).click();
    await button("new group").click();
    const group = page.getByLabel("group filter");
    await group.fill("title:Expedition");
    await page.screenshot({path:out+"/brain-settings-"+engine.name()+".png"});
    await button("restore defaults").click();
    await group.waitFor({state:"detached"});
    await button("graph settings").click();
    await page.waitForFunction(()=>window.drawing.dots.length>=482);
    await page.screenshot({path:out+"/brain-overview-"+engine.name()+".png"});
    if (engine === chromium) {
      await graph.hover();
      await page.mouse.wheel(0,-1200);
    } else {
      for(let i=0;i<5;i++) await button("zoom in").tap();
    }
    await page.waitForFunction(()=> {
      const {dots,titles} = window.drawing;
      const {width,height} = document.querySelector("canvas.network")!.getBoundingClientRect();
      return dots.some(p=>p.x<0 || p.x>width || p.y<0 || p.y>height)
        && titles.some(t=>t.startsWith("Field observation"));
    });
    await page.screenshot({path:out+"/brain-zoom-"+engine.name()+".png"});
    await button("fit graph").click();
    await page.waitForFunction(()=> {
      const {width,height} = document.querySelector("canvas.network")!.getBoundingClientRect();
      return window.drawing.dots.every(p=>p.x>=0 && p.x<=width && p.y>=0 && p.y<=height);
    });
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
  } finally {await browser.close()}
}
