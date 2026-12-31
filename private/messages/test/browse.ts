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
  Object.assign(messages[14],{isSender:true,canDelete:true});
  let deleted=false;
  const visible=(items:typeof messages)=>items.filter(m=>!deleted || m.id!=="$14");
  const photo={...messages[0],text:"Summit",attachments:[{type:"image",width:64,height:64}]};
  const clip={...photo,id:"$clip",text:"Video",attachments:[{type:"video"}]};
  const group={id:"trail",title:"Hikers",network:"WhatsApp",accountID:"wa",isPinned:true,preview:messages.at(-1)};
  const other={...group,id:"trip",title:"Trip planning",direct:true};
  let messagePins:string[]=[];
  let saved=false, contexts=0, requests=0;
  const stale=Promise.withResolvers<void>();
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
      if(data.field==="messagePin") {
        assert.equal(data.chat,"trail");
        messagePins=messagePins.filter(id=>id!==data.message);
        if(data.value) messagePins.unshift(data.message);
        return route.fulfill({json:{messagePins}});
      }
      return route.fulfill({json:{drafts:{trip:{text:"Saturday?"}},saved:[],pins:{}}});
    }
    if(path==="/chats") return route.fulfill({json:{items:[group,other]}});
    if(path==="/chat") return route.fulfill({json:{...group,participants:{items:[{id:"sam",fullName:"Sam"}]}}});
    if(path==="/react") {
      assert.equal(data.message,"$55");
      Object.assign(messages[55],{reactions:[{key:data.key,count:1,mine:"$heart"}]});
      return route.fulfill({json:{event_id:"$heart"}});
    }
    if(path==="/delete") {
      assert.equal(data.message,"$14");
      deleted=true;
      return route.fulfill({json:{event_id:"$deleted"}});
    }
    if(path==="/messages") return route.fulfill({json:{items:visible(messages.slice(10))}});
    if(path==="/context") {
      contexts++;
      return route.fulfill({json:{items:visible(messages.slice(0,35))}});
    }
    if(path==="/search") {
      requests++;
      assert.equal(data.chat,"trail");
      if(data.query==="notes") return route.fulfill({json:{items:visible([messages[14],messages[2]])}});
      if(data.query==="late") {
        await stale.promise;
        return route.fulfill({json:{items:[messages[19]]}});
      }
      return route.fulfill({json:data.cursor?{items:[messages[44],messages[2]]}:
        {items:[messages[55],messages[44]],oldestCursor:"older",hasMore:true}});
    }
    if(path==="/browse") {
      searches.push(data);
      const items=data.kind==="media"?[photo,clip]:data.kind==="saved"?(saved?[messages[65]]:[]):[messages[1]];
      return route.fulfill({json:{items,chats:{trail:group}}});
    }
    errors.push(path);
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  await page.locator('[data-view="all"]').click();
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
  const bar=page.locator("#message-pins");
  async function pin(i:number,add:boolean) {
    await page.locator('[data-id="$'+i+'"]').press("Enter");
    await action(add?"Pin for me":"Unpin for me");
    await page.getByRole("dialog").waitFor({state:"hidden"});
  }
  await pin(65,true);
  await pin(31,true);
  assert.deepEqual(messagePins,["$31","$65"]);
  assert.ok(await bar.getByText("Trail notes 31").isVisible());
  mkdirSync("test/artifacts",{recursive:true});
  await page.screenshot({path:"test/artifacts/pins-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await bar.click();
  await page.locator('[data-id="$31"].match').waitFor();
  await bar.click();
  await page.locator('[data-id="$65"].match').waitFor();
  await pin(31,false);
  await pin(65,false);
  assert.ok(await bar.isHidden());
  assert.ok(saved && group.isPinned);
  assert.deepEqual(messagePins,[]);
  const row=page.locator('[data-id="$31"]');
  await row.evaluate(n=>n.scrollIntoView({block:"center"}));
  const y=()=>row.evaluate(n=>n.getBoundingClientRect().top);
  const position=await y();
  await action("Search conversation");
  const field=page.getByLabel("Search this chat");
  const delayed=page.waitForRequest("**/search");
  await field.fill("late");
  await delayed;
  await field.fill("Trail");
  const results=page.locator("#results .row");
  await results.nth(1).waitFor();
  const oldResponse=page.waitForResponse("**/search");
  stale.resolve();
  await oldResponse;
  if(mobile) await results.first().tap();
  else await field.press("Enter");
  const selected=(id:number)=>page.locator('#history .search-hit[data-id="$'+id+'"] mark').waitFor();
  await selected(55);
  await page.locator('[data-id="$55"]').press("Enter");
  await action("❤️");
  await page.locator('[data-id="$55"] .reactions').waitFor();
  await selected(55);
  assert.ok(await page.locator("#find").evaluate(n=>n.scrollWidth<=n.clientWidth));
  if(mobile) await action("Next match");
  else await field.press("Enter");
  await selected(44);
  assert.equal(contexts,0,"loaded matches shouldn't refetch history");
  await action("Next match");
  await selected(2);
  assert.equal(await field.inputValue(),"Trail");
  assert.equal(await page.locator("#match-nav button").first().innerText(),"3 / 3");
  if(mobile) await action("Previous match");
  else await field.press("Shift+Enter");
  await selected(44);
  await page.screenshot({path:"test/artifacts/within-chat-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await action("Show search results");
  assert.equal(await results.count(),3);
  await results.last().click();
  await selected(2);
  assert.equal(contexts,1,"returning to a match should reuse its loaded page");
  assert.equal(requests,3);
  await action("Close search");
  assert.ok(Math.abs(await y()-position)<2,"search moved the original reading position");
  assert.equal(await page.locator("#history .search-hit").count(),0);
  // $14 is in both the original range and the older context opened for $2.
  await action("Search conversation");
  await field.fill("notes");
  await results.nth(1).click();
  await selected(2);
  await page.locator('[data-id="$14"]').press("Enter");
  await action("Delete");
  await action("Delete for everyone");
  await results.first().waitFor();
  assert.equal(await results.count(),1);
  assert.equal(await page.locator('[data-id="$14"]').count(),0);
  await action("Close search");
  assert.equal(await page.locator('[data-id="$14"]').count(),0);
  assert.ok(Math.abs(await y()-position)<2);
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
  await action("Back to previous position");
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
