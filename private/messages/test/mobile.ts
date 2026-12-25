import {test} from "node:test";
import assert from "node:assert/strict";
import {devices,webkit} from "playwright";
import {assets,csp} from "../page.ts";

test("phone keeps the reading position through keyboard changes, photo loading and pagination",async t=>{
  const browser=await webkit.launch();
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
    {...message(43,""),attachments:[{type:"image",mimeType:"image/png",width:1179,height:2556,fileName:"forecast.png"}]}
  ];
  const chat={accountID:"wa",network:"WhatsApp",direct:true,id:"family",title:"Mom",preview:items.at(-1)};
  const earlier=Promise.withResolvers<void>(), photo=Promise.withResolvers<void>();
  let pages=0;
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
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
      return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="1179" height="2556"><rect width="100%" height="100%" fill="white"/></svg>'});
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
  await draft.tap();
  const writes=await resize(386);
  const initial=await log.evaluate(n=>n.scrollHeight);
  photo.resolve();
  await preview.evaluate(n=>(n as HTMLImageElement).decode());
  assert.equal(await log.evaluate(n=>n.scrollHeight),initial);
  assert.ok(writes<=2,"viewport events batched per frame");
  assert.equal(await preview.evaluate(n=>getComputedStyle(n).objectFit),"cover");
  assert.ok(await log.evaluate(n=>n.clientHeight)>=270);
  assert.ok(Math.abs(await bottom())<=1);
  await draft.fill("I’ll bring water");
  await page.screenshot({path:"test/artifacts/mobile-viewport.png",clip:{x:0,y:0,width:393,height:386},scale:"css"});
  await preview.tap();
  await resize(852);
  const full=page.locator(".stage img");
  await full.waitFor();
  assert.equal(await full.evaluate(n=>getComputedStyle(n).objectFit),"contain");
  assert.equal(await full.getAttribute("src"),await preview.getAttribute("src"));
  await page.getByRole("button",{name:"Close",exact:true}).tap();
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
  assert.deepEqual(errors,[]);
});
