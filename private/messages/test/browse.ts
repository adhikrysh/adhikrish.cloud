import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";

for(const mobile of [false,true]) test("browse and resume reading on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({...mobile?devices["iPhone 13"]:{viewport:{width:1280,height:800}},timezoneId:"America/New_York"});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  const messages=Array.from({length:66},(_,i)=>({
    chatID:"trail",id:"$"+i,timestamp:new Date(Date.UTC(2026,2,8,10,i)).toISOString(),
    senderID:"sam",senderName:"Sam",text:i===65?"See https://example.org/map. Skip javascript:alert(1) and https://user@invalid.test":"Trail notes "+i
  }));
  const photo={...messages[0],text:"Summit",attachments:[{type:"image",width:64,height:64}]};
  const clip={...photo,id:"$clip",text:"Video",attachments:[{type:"video"}]};
  const group={id:"trail",title:"Hikers",network:"WhatsApp",accountID:"wa",isPinned:true,preview:messages.at(-1)};
  const other={...group,id:"trip",title:"Trip planning",direct:true};
  let saved=false;
  const searches:Record<string,unknown>[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/media") {
      if(new URL(req.url()).searchParams.get("message")===clip.id) return route.fulfill({status:404});
      return route.fulfill({path:"favicon.png",contentType:"image/png"});
    }
    const data=req.postDataJSON();
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") {
      if(data.field==="pin") group.isPinned=data.value;
      if(data.field==="saved") saved=data.value;
      return route.fulfill({json:{drafts:{trip:{text:"Saturday?"}},saved:[],pins:{}}});
    }
    if(path==="/chats") return route.fulfill({json:{items:[group,other]}});
    if(path==="/chat") return route.fulfill({json:{...group,participants:{items:[{id:"sam",fullName:"Sam"}]}}});
    if(path==="/messages") return route.fulfill({json:{items:messages.slice(10)}});
    if(path==="/context") return route.fulfill({json:{items:messages.slice(0,35)}});
    if(path==="/browse") {
      searches.push(data);
      const items=data.kind==="media"?[photo,clip]:data.kind==="saved"?(saved?[messages[65]]:[]):[messages[1]];
      return route.fulfill({json:{items,chats:{trail:group}}});
    }
    errors.push(path);
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  const action=(name:string)=>page.getByRole("button",{name,exact:true})[mobile?"tap":"click"]();
  await page.locator("#list").getByText("Draft: Saturday?").waitFor();
  await page.locator("#list .row").filter({hasText:"Sam: See"})[mobile?"tap":"click"]();
  const link=page.locator("#history a");
  await link.waitFor();
  assert.equal(await link.count(),1);
  assert.equal(await link.getAttribute("href"),"https://example.org/map");
  assert.equal(await link.getAttribute("rel"),"noopener noreferrer");
  await page.locator('[data-id="$65"]').press("Enter");
  await action("Save message");
  await page.getByRole("dialog").waitFor({state:"hidden"});
  assert.ok(saved);
  const row=page.locator('[data-id="$31"]');
  await row.evaluate(n=>n.scrollIntoView({block:"center"}));
  const y=()=>row.evaluate(n=>n.getBoundingClientRect().top);
  const position=await y();
  await action("Conversation details");
  await action("Shared media");
  const panel=page.locator("dialog.browse");
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".tiles img")?.naturalWidth);
  await panel.getByText("Preview unavailable").waitFor();
  await panel.getByRole("button",{name:"Filters",exact:true}).click();
  await panel.getByLabel("Message type").selectOption("all");
  await panel.getByLabel("Sender").selectOption("sam");
  await panel.getByLabel("From").fill("2026-03-08");
  await panel.getByLabel("Through").fill("2026-03-08");
  await panel.getByRole("button",{name:"Search",exact:true}).click();
  await panel.getByText("Trail notes 1",{exact:true}).waitFor();
  assert.equal(searches.at(-1)?.sender,"sam");
  assert.equal(searches.at(-1)?.after,Date.UTC(2026,2,8,5));
  assert.equal(searches.at(-1)?.before,Date.UTC(2026,2,9,4));
  assert.ok(await panel.evaluate(n=>n.scrollWidth<=n.clientWidth));
  mkdirSync("test/artifacts",{recursive:true});
  await page.screenshot({path:"test/artifacts/browse-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await action("Jump to date");
  await page.locator('[data-id="$1"].match').waitFor();
  assert.equal(searches.at(-1)?.direction,"forward");
  await action("Return to reading");
  assert.ok(Math.abs(await y()-position)<2);
  await action("Conversation details");
  await action("Saved in this chat");
  await panel.getByText(/See https/).waitFor();
  await action("Close");
  await action("Conversation details");
  await action("Unpin chat");
  await page.waitForFunction(()=>!document.querySelector('[data-chat="trail"] [aria-label=Pinned]'));
  assert.equal(group.isPinned,false);
  assert.deepEqual(errors,[]);
});
