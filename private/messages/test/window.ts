import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync} from "node:fs";
import {webkit,chromium,devices} from "playwright";
import {assets,csp} from "../page.ts";

for(const [engine,network] of [[webkit,"WhatsApp"],[chromium,"Telegram"]] as const)
test(network+" long chats slide, reopen from memory and return to the latest",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(engine===webkit?devices["iPhone 13"]:{viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  const accountID=network.toLowerCase();
  const chats=["Lake","Hill"].map(title=>({network,accountID,title,id:title,direct:true}));
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.name));
  const items=Array.from({length:400},(_,i)=>({id:"m"+i,chatID:"Lake",text:"Notes "+i,
    timestamp:new Date(Date.UTC(2026,1,10,1,i)).toISOString()}));
  let blocked=false;
  const gate=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  await page.route("**/*",async r=>{
    const p=new URL(r.request().url()).pathname, a=assets.get(p);
    if(a) return r.fulfill({body:a[0],contentType:a[1],headers:{"Content-Security-Policy":csp}});
    if(p==="/events") return r.fulfill({status:204});
    if(p==="/accounts") return r.fulfill({json:[{accountID,status:"connected",bridge:{type:network}}]});
    if(p==="/chats") return r.fulfill({json:{items:chats}});
    if(p==="/messages"){
      const data=r.request().postDataJSON();
      if(data.chat!=="Lake") return r.fulfill({json:{items:[]}});
      if(blocked) await gate.promise;
      const end=Number(data.cursor??400);
      return r.fulfill({json:{items:items.slice(end-50,end),oldestCursor:String(end-50),hasMore:end>50}});
    }
    if(p==="/state")errors.push(p);
    return r.fulfill({json:{}});
  });
  await page.goto("https://messages.invalid");
  const open=async(title:string)=>page.locator("#list .row").filter({hasText:title}).click();
  const log=page.locator("#history");
  await open("Lake");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),page.viewportSize()!.width,
    "the opening pane must stay inside the window");
  await log.locator('[data-id="m399"]').waitFor();
  for(let end=350;end>0;end-=50) {
    await log.evaluate(n=>{ n.scrollTop=0; });
    await log.locator('[data-id="m'+(end-50)+'"]').waitFor({state:"attached"});
  }
  const count=await log.locator("article").count();
  assert.ok(count<=160 && count>50);
  await log.locator('[data-id="m20"]').evaluate(n=>n.scrollIntoView({block:"center"}));
  const offset=()=>log.locator('[data-id="m20"]').evaluate(n=>n.getBoundingClientRect().top);
  const y=await offset();
  if(engine===webkit)await page.locator("#back").click();
  await open("Hill");
  if(engine===webkit)await page.locator("#back").click();
  blocked=true;
  await open("Lake");
  assert.ok(Math.abs(await offset()-y)<2);
  gate.resolve();
  await page.locator("#latest").click();
  await log.locator('[data-id="m399"]').waitFor();
  assert.deepEqual(errors,[]);
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/window-"+accountID+".json",JSON.stringify({loaded:items.length,mounted:count,y}));
});
