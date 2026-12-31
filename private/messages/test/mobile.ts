import {test} from "node:test";
import assert from "node:assert/strict";
import {chromium,devices,webkit} from "playwright";
import {assets,csp} from "../page.ts";

for(const engine of [webkit,chromium]) test(engine.name()+" phone keeps the reading position through keyboard changes, photo loading and pagination",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({...devices["iPhone 13"],viewport:{width:393,height:852}});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const message=(i:number,text:string,isSender=false)=>({
    id:"m"+i,chatID:"family",timestamp:new Date(Date.UTC(2026,6,4,14,i)).toISOString(),text,isSender,
    status:isSender?"delivered":undefined
  });
  const items=[
    ...Array.from({length:40},(_,i)=>message(i,"Trail notes "+i)),
    message(40,"Are we still hiking tomorrow?",true),
    message(41,"Looks like the rain clears by noon"),
    message(42,"Perfect. Let’s go after lunch",true),
    {...message(43,""),attachments:[{type:"image",mimeType:"image/jpeg",width:1179,height:2556,fileName:"trail.jpg"}]}
  ];
  const chat={accountID:"wa",network:"WhatsApp",direct:true,id:"family",title:"Mom",preview:items.at(-1)};
  const earlier=Promise.withResolvers<void>(), photo=Promise.withResolvers<void>();
  let pages=0, photoRequests=0;
  const archives:boolean[]=[], pins:boolean[]=[];
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/personal") {
      const input=req.postDataJSON();
      if(input?.field==="pin") pins.push(input.value);
      return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    }
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/state"){
      const {field,value}=req.postDataJSON();
      if(field==="archive") archives.push(value);
      return route.fulfill({json:{}});
    }
    if(path==="/chats") return route.fulfill({json:{items:[chat]}});
    if(path==="/chat") return route.fulfill({json:{participants:{items:[]}}});
    if(path==="/messages"){
      if(!req.postDataJSON().cursor) return route.fulfill({json:{items:items.slice(20),hasMore:true,oldestCursor:"before"}});
      pages++;
      await earlier.promise;
      return route.fulfill({json:{items:items.slice(0,20)}});
    }
    if(path==="/media"){
      await photo.promise;
      if(!photoRequests++) return route.fulfill({status:503});
      return route.fulfill({contentType:"image/jpeg",path:"test/fixtures/lake.jpg"});
    }
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().tap();
  const log=page.locator("#history"),draft=page.locator("#compose textarea");
  const bottom=()=>log.evaluate(n=>n.scrollHeight-n.scrollTop-n.clientHeight);
  const resize=(height:number)=>page.evaluate(async h=>{
    const vv=window.visualViewport!,main=document.querySelector("main")!;
    const start=vv.height;
    let writes=0;
    const observer=new MutationObserver(records=>writes+=records.length);
    observer.observe(document.body,{attributes:true,attributeFilter:["style"]});
    observer.observe(main,{attributes:true,attributeFilter:["style"]});
    for(let i=1;i<=12;i++){
      Object.defineProperty(vv,"height",{configurable:true,value:start+(h-start)*i/12});
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    }
    await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    observer.disconnect();
    return writes;
  },height);
  const preview=page.locator(".photo img");
  await preview.waitFor();
  await page.evaluate(()=>document.fonts.ready);
  // Reserve the tall frame before decoding, then correct the stale metadata.
  const reserved=(await preview.boundingBox())!;
  assert.ok(Math.abs(reserved.width/reserved.height-1179/2556)<.01);
  await draft.tap();
  const writes=await resize(386);
  let picked=false;
  page.once("filechooser",()=>picked=true);
  const clip=page.locator("#attach");
  await clip.dispatchEvent("pointerdown",{pointerType:"touch",isPrimary:true});
  await page.locator("#attachment-choices").waitFor();
  await clip.dispatchEvent("pointerup",{pointerType:"touch",isPrimary:true});
  await clip.dispatchEvent("click",{detail:1});
  const choices=page.locator("#attachment-choices");
  assert.equal(picked,false,"picker opened before the composer settled");
  assert(await draft.evaluate(el=>el===document.activeElement),"paperclip stole keyboard focus");
  await choices.waitFor();
  const separation=()=>choices.evaluate(el=>document.querySelector("#compose")!.getBoundingClientRect().top-el.getBoundingClientRect().bottom);
  const spacing=await separation();
  assert(spacing>=0 && spacing<20);
  for(const h of [470,620,852,386]){
    await resize(h);
    assert(Math.abs(await separation()-spacing)<1,"attachment choices detached during keyboard resize");
  }
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-attachment-menu.png",clip:{x:0,y:0,width:393,height:386},scale:"css"});
  await draft.evaluate(el=>el.blur());
  await page.keyboard.press("Escape");
  assert(await choices.isHidden(),"Escape should dismiss the attachment menu");
  assert(await clip.isVisible(),"Escape should not close the conversation");
  await clip.dispatchEvent("pointerdown",{pointerType:"touch",isPrimary:true,clientX:20});
  await clip.dispatchEvent("pointermove",{pointerType:"touch",isPrimary:true,clientX:80});
  await page.waitForTimeout(540);
  assert(await choices.isHidden(),"dragging should cancel the attachment menu");
  await clip.dispatchEvent("pointercancel",{pointerType:"touch",isPrimary:true});
  await clip.press("Enter");
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),"Camera");
  await page.keyboard.press("Escape");
  assert(await clip.evaluate(el=>document.activeElement===el));
  await draft.tap();
  // The keyboard toolbar can settle after the last resize event.
  const gap=()=>page.locator("#compose").evaluate(el=>visualViewport!.height+visualViewport!.offsetTop-el.getBoundingClientRect().bottom);
  assert.ok(Math.abs(await gap()-4)<=1);
  await page.evaluate(()=>{Object.defineProperty(visualViewport!,"height",{configurable:true,value:430});});
  await page.waitForFunction(()=>Math.abs(visualViewport!.height-document.querySelector("#compose")!.getBoundingClientRect().bottom-4)<=1,null,{timeout:1200});
  assert.ok(Math.abs(await bottom())<=1);
  await page.waitForFunction(()=>document.querySelector("#layout-sample")?.textContent?.includes("visible=430"));
  assert.ok(!(await page.locator("#layout-sample").textContent())!.includes("Mom"));
  // No viewport event, even after the first settle timer has fired.
  await page.evaluate(()=>Object.defineProperty(visualViewport!,"height",{configurable:true,value:444}) && true);
  await page.waitForFunction(()=>document.querySelector("#layout-sample")?.textContent?.includes("visible=444"),null,{timeout:1800});
  assert.ok(Math.abs(await gap()-4)<=1);
  await resize(386);

  assert.equal(await preview.getAttribute("alt"),"");
  const visual=page.locator(".visual.still");
  const reservedHeight=(await visual.boundingBox())!.height;
  assert.equal(await visual.getAttribute("aria-busy"),"true");
  const stateShot=(name:string)=>page.screenshot({path:"test/artifacts/"+engine.name()+"-"+name+".png",clip:{x:0,y:0,width:393,height:386},scale:"css"});
  await stateShot("loading-photo");
  photo.resolve();
  const retry=page.getByRole("button",{name:"Retry photo"});
  await retry.waitFor();
  assert.equal((await visual.boundingBox())!.height,reservedHeight);
  assert.ok(Math.abs(await bottom())<=1);
  await stateShot("failed-photo");
  await retry.tap();
  // WebKit may still be replacing the failed request when tap() resolves.
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".photo img")?.naturalWidth);
  await preview.evaluate(n=>(n as HTMLImageElement).decode());
  await page.waitForFunction(()=>{
    const image=document.querySelector<HTMLImageElement>(".photo img")!;
    const rect=image.getBoundingClientRect();
    return Math.abs(rect.height-rect.width*image.naturalHeight/image.naturalWidth)<1;
  });
  const frame=await preview.boundingBox();
  assert.equal(frame?.width,(await page.locator("article").last().locator(".bubble").boundingBox())?.width);
  assert.ok(writes<=2,"viewport events batched per frame");

  assert.ok(await log.evaluate(n=>n.clientHeight)>=270);
  assert.ok(Math.abs(await bottom())<=1);
  // Safari can pan the layout viewport while focusing the textarea.
  const pan=(top:number)=>page.evaluate(y=>{
    Object.defineProperty(visualViewport!,"offsetTop",{configurable:true,value:y});
    visualViewport!.dispatchEvent(new Event("scroll"));
  },top);
  const headerY=(await page.locator("#thread header").boundingBox())!.y;
  await pan(67);
  await resize(395);
  assert.ok(Math.abs(await gap()-4)<=1);
  assert.ok(Math.abs((await page.locator("#thread header").boundingBox())!.y-headerY-67)<=1);
  assert.ok(Math.abs(await bottom())<=1);
  await pan(0);
  await resize(852);
  assert.ok(Math.abs(await bottom())<=1);
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-thread.png",scale:"css"});
  await resize(386);
  await draft.fill("One\nTwo\nThree\nFour\nFive\nSix");
  assert.ok((await draft.boundingBox())!.height<=97);
  assert.ok(Math.abs(await bottom())<=1);
  await draft.fill("I’ll bring water");
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-mobile-viewport.png",clip:{x:0,y:0,width:393,height:386},scale:"css"});
  const bubble=page.locator("article").last().locator(".bubble");
  const text=page.locator('article[data-id="m42"] .bubble');
  await text.dispatchEvent("pointerdown",{pointerType:"touch",isPrimary:true});
  await text.evaluate(el=>window.getSelection()?.selectAllChildren(el));
  await page.locator("dialog[open]").waitFor();
  await text.dispatchEvent("pointerup",{pointerType:"touch",isPrimary:true});
  assert.equal(await page.evaluate(()=>getSelection()?.toString()),"","word remained selected during long press");
  assert.equal(await text.evaluate(el=>getComputedStyle(el).userSelect || getComputedStyle(el).getPropertyValue("-webkit-user-select")),"none");
  await page.locator("dialog[open]").getByRole("button",{name:"Close",exact:true}).tap();
  await bubble.dispatchEvent("contextmenu");
  const menu=page.locator("dialog[open]");
  await menu.waitFor();
  assert.ok(await menu.evaluate(n=>n.getBoundingClientRect().bottom<=window.visualViewport!.height+1),"menu below keyboard");
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-keyboard-menu.png",clip:{x:0,y:0,width:393,height:386},scale:"css"});
  await menu.getByRole("button",{name:"Close",exact:true}).tap();
  await preview.tap();
  await resize(852);
  const full=page.locator(".stage img");
  await full.waitFor();
  assert.equal(await full.evaluate(n=>getComputedStyle(n).objectFit),"contain");
  assert.equal(await full.getAttribute("src"),await preview.getAttribute("src"));
  await page.getByRole("button",{name:"Close",exact:true}).tap();
  // Rotate with a real layout viewport resize as well as the simulated keyboard.
  await page.evaluate(()=>{Reflect.deleteProperty(visualViewport!,"height");});
  for(const [width,height] of [[852,393],[393,852]]) {
    await page.setViewportSize({width,height});
    await page.waitForFunction(h=>document.querySelector("main")!.clientHeight===h,height);
    assert.ok(Math.abs(await bottom())<=1,"rotation lost the latest message");
    assert.ok(await page.locator("#back").isVisible());
  }
  await log.evaluate(n=>n.scrollTop=90);
  await page.getByText("Loading earlier messages…").waitFor();
  const y=()=>page.locator('article[data-id="m23"]').evaluate(n=>n.getBoundingClientRect().top);
  const before=await y();
  await draft.tap();
  await resize(386);
  assert.ok(Math.abs(before-await y())<=1,"keyboard shifted the visible message");
  earlier.resolve();
  await page.locator('article[data-id="m0"]').waitFor({state:"attached"});
  assert.ok(Math.abs(before-await y())<=1,"older messages shifted the visible message");
  await resize(852);
  assert.ok(Math.abs(before-await y())<=1);
  assert.equal(pages,1);
  const drag=async (node:typeof bubble,type:string,x:number,y=150)=>
    node.dispatchEvent("pointer"+type,{pointerType:"touch",isPrimary:true,clientX:x,clientY:y,pointerId:7});
  const messageRow=page.locator('article[data-id="m23"] .bubble');
  await drag(messageRow,"down",265);
  await drag(messageRow,"move",190);
  assert.equal(await page.locator(".swipe-hint.ready").innerText(),"Reply");
  await drag(messageRow,"move",244);
  await drag(messageRow,"up",244);
  assert.equal(await page.locator(".swipe-hint").count(),0);
  const cancel=page.getByRole("button",{name:"Cancel reply"});
  assert.equal(await cancel.count(),0);
  await drag(messageRow,"down",265);
  await drag(messageRow,"move",174);
  await drag(messageRow,"up",174);
  await page.locator("#compose").getByRole("button",{name:"Go to original message"}).tap();
  await page.locator('article.match[data-id="m23"]').waitFor();
  await cancel.tap();
  await bubble.dispatchEvent("pointerdown",{pointerType:"touch",isPrimary:true});
  await page.locator("#back").tap();
  await page.locator("#list .row").first().waitFor();
  await page.waitForTimeout(550);
  assert.equal(await menu.count(),0,"detached chat opened a menu");
  const row=page.locator("#list .row").first();
  await drag(row,"down",265);
  await drag(row,"move",164,220);
  await drag(row,"up",164,220);
  assert.deepEqual(archives,[]);
  await drag(row,"down",265);
  await drag(row,"move",164);
  const hint=page.locator(".swipe-hint.ready");
  assert.equal(await hint.innerText(),"");
  assert.equal(await hint.locator("use").getAttribute("href"),"#i-pin");
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-pin.png",scale:"css"});
  await drag(row,"up",164);
  await page.waitForTimeout(220);
  assert.deepEqual(pins,[true]);
  assert.deepEqual(archives,[]);
  await drag(row,"down",100);
  await drag(row,"move",195);
  await drag(row,"cancel",195);
  assert.equal(await hint.count(),0);
  assert.deepEqual(archives,[]);
  await drag(row,"down",100);
  await drag(row,"move",195);
  assert.equal(await hint.innerText(),"");
  assert.equal(await hint.locator("use").getAttribute("href"),"#i-archive");
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-archive.png",scale:"css"});
  await drag(row,"up",195);
  const restored=page.waitForResponse(r=>r.url().endsWith("/state") && !r.request().postDataJSON().value);
  await page.getByRole("button",{name:"Undo",exact:true}).tap();
  await restored;
  assert.deepEqual(archives,[true,false]);
  await page.locator("aside .connection").tap();
  await page.locator("#diagnostics summary").tap();
  await page.locator("#copy-layout").waitFor();
  assert.match(await page.locator("#layout-sample").innerText(),/^browser screen=\d+ inner=\d+ visible=\d+ top=\d+ scroll=\d+ main=\d+ composer=\d+ padding=4 gap=4$/);
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-keyboard-measurements.png",scale:"css"});
  assert.deepEqual(errors,[]);
});

for(const engine of [webkit,chromium]) test(engine.name()+" opens at the first unread after a cached tail",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices["iPhone 13"]);
  page.setDefaultTimeout(5000);
  const items=Array.from({length:110},(_,i)=>({
    id:"m"+i,chatID:"family",timestamp:new Date(Date.UTC(2026,6,4,14,i)).toISOString(),text:"Trail notes "+i
  }));
  const chat={accountID:"wa",network:"WhatsApp",direct:true,id:"family",title:"Family"};
  const calls:string[]=[];
  let arrived=false;
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/personal") return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/chats") return route.fulfill({json:{items:[arrived?
      {...chat,preview:items[109],lastReadID:"m29",unreadCount:80}:{...chat,preview:items[29]}]}});
    if(["/context","/messages","/state"].includes(path)) calls.push(path);
    if(path==="/messages") return route.fulfill({json:{items:arrived?items.slice(-40):items.slice(0,30)}});
    if(path==="/context" && req.postDataJSON().message==="m29")
      return route.fulfill({json:{items:items.slice(12,58),newestCursor:"forward"}});
    return route.fulfill({json:{}});
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").tap();
  await page.locator('article[data-id="m29"]').waitFor();
  await page.locator("#back").tap();
  arrived=true;
  await page.locator('[data-view="all"]').tap();
  await page.locator("#list .row").filter({hasText:"Trail notes 109"}).tap();
  await page.locator("#history article[data-id]").first().waitFor();
  await page.waitForFunction(()=>document.querySelector('article[data-id="m109"],article[data-id="m30"]'));
  assert.deepEqual(calls,["/messages","/context"]);
  const divider=page.locator("#history .unread-divider");
  assert.equal(await divider.evaluate(n=>n.nextElementSibling?.getAttribute("data-id")),"m30");
  const offset=(await divider.boundingBox())!.y-(await page.locator("#history").boundingBox())!.y;
  const margin=await divider.evaluate(n=>parseFloat(getComputedStyle(n).scrollMarginTop));
  assert.ok(Math.abs(offset-margin)<2,"the first unread should sit at the top of the viewport");
});

test("installed portrait iPhone keeps the inbox controls below the status bar blur",async t=>{
  const browser=await webkit.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({...devices["iPhone 13"],viewport:{width:393,height:852}});
  await page.route("**/*",route=>route.abort());
  // Desktop WebKit lacks the iOS shell. Simulate its inset and feature queries.
  const html=String(assets.get("/")![0]).replaceAll("env(safe-area-inset-top)","59px")
    .replaceAll("(-webkit-touch-callout: none)","(display: grid)");
  for(const installed of [false,true]){
    await page.setContent(installed?html.replaceAll("(display-mode: standalone)","(min-width: 1px)"):html);
    const top=await page.locator("aside form[role=search]").evaluate(el=>el.getBoundingClientRect().top);
    assert.ok(installed?top>=97:top<75,`search top ${top} in ${installed?"app":"browser"}`);
  }
});
