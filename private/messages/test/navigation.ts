import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,readFileSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";

for(const mobile of [false,true]) test("reading and returning on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  const errors:string[]=[], reads:string[]=[], reactions:string[]=[];
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,"clipboard",{value:{
      writeText:async(text:string)=>{
        if(document.body.hasAttribute("data-denied")) throw new Error("Denied");
        document.body.dataset.clipboard=text;
      }
    }});
  });
  let peer="@whatsapp_12025550123:messages.invalid";
  const lookup=Promise.withResolvers<void>();
  const release=Promise.withResolvers<void>();
  const history=Array.from({length:76},(_,i)=>({
    id:"$"+i,chatID:"notes",text:"Field report "+i+(i===29?" from the ridge":""),
    timestamp:new Date(Date.UTC(2026,1,12,10,i)).toISOString()
  }));
  const names=Promise.withResolvers<void>(), messages=Promise.withResolvers<void>(), stale=Promise.withResolvers<void>();
  let title="Expedition", current=false, paused=false, forward=0, expired=false;
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/presence") return route.fulfill({json:req.postDataJSON().chat==="notes"?
      {lastSeen:new Date(Date.now()-120000).toISOString(),expiresAt:Date.now()+60000}:{}});
    if(path==="/personal") return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/chats") {
      if(expired) return route.fulfill({status:403});
      const contact={accountID:"wa",network:"WhatsApp",direct:true};
      const activeChat={...contact,id:"notes",title,unreadCount:current?0:55,lastReadID:current?"$75":"$20",preview:history.at(-1)};
      if(req.postDataJSON().query==="oth") {
        await stale.promise;
        return route.fulfill({json:{items:[{...contact,id:"other",title:"Other"}]}});
      }
      if(req.postDataJSON().query==="EXP") {
        await names.promise;
        return route.fulfill({json:{items:[activeChat,{...contact,id:"extra",title:"Expedition guide"}]}});
      }
      if(req.postDataJSON().query) return route.fulfill({json:{items:Array.from({length:30},(_,i)=>({...contact,id:String(i),title:"Report "+i}))}});
      return route.fulfill({json:{items:[
        {...contact,id:"other",title:"Other"},
        activeChat
      ],activeChat}});
    }
    if(req.method()!=="POST") return route.abort();
    const data=req.postDataJSON();
    if(path==="/chat" && data.chat==="notes") {
      await lookup.promise;
      return route.fulfill({json:{participants:{items:[{id:peer,fullName:title}]}}});
    }
    if(path==="/react") {
      reactions.push(data.message+" "+data.key);
      return route.fulfill({json:{event_id:"$heart"}});
    }
    if(path==="/state") {
      reads.push(data.message);
      current=true;
      return route.fulfill({json:{}});
    }
    if(path==="/context" && data.message==="$20") {
      return route.fulfill({json:{items:history.slice(0,49),newestCursor:"later"}});
    }
    if(path==="/messages") {
      if(data.chat==="other") return route.fulfill({json:{items:[]}});
      if(data.direction==="forward" && data.cursor==="later") {
        forward++;
        return route.fulfill({json:{items:history.slice(48)}});
      }
      if(paused) await release.promise;
      return route.fulfill({json:{items:history}});
    }
    if(path==="/search" && data.query==="oth") return route.fulfill({json:{items:[]}});
    if(path==="/search" && data.query==="EXP") {
      await messages.promise;
      return route.fulfill({json:{items:[history[4]],chats:{notes:{id:"notes",accountID:"wa",title:"Expedition"}}}});
    }
    if(path==="/search" && data.query==="ridge") return route.fulfill({json:{items:[history[29]]}});
    if(path==="/search" && data.query==="report") return route.fulfill({json:{items:[]}});
    errors.push(path);
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  const log=page.locator("#history");
  const open=()=>page.locator("#list .row").filter({hasText:"Expedition"})[mobile?"tap":"click"]();
  const position=()=>page.locator('article[data-id="$32"]').evaluate(node=>node.getBoundingClientRect().top);
  // Both endpoints are held. Local names render in the input event itself.
  const input=page.locator("aside input");
  const titles=page.locator("#list .row strong");
  await page.locator('#list [data-chat="notes"] strong').waitFor();
  const late=page.waitForResponse(r=>r.url().endsWith("/chats") && r.request().postDataJSON().query==="oth");
  const sent=page.waitForRequest(r=>r.url().endsWith("/chats") && r.postDataJSON().query==="oth");
  await input.fill("oth");
  await sent;
  const timing=await input.evaluate(async(el:HTMLInputElement)=>{
    const start=performance.now();
    el.value="EXP";
    el.dispatchEvent(new Event("input",{bubbles:true}));
    const names=Array.from(document.querySelectorAll("#list .row strong"),n=>n.textContent);
    const sync=performance.now()-start;
    await new Promise(requestAnimationFrame);
    return {names,sync,frame:performance.now()-start};
  });
  assert.deepEqual(timing.names,["Expedition"]);
  t.diagnostic("Loaded name filter, network held: "+timing.sync.toFixed(1)+" ms synchronous, "+timing.frame.toFixed(1)+" ms to next frame");
  await input.press("ArrowDown");
  const focus=()=>page.evaluate(()=>(document.activeElement as HTMLElement).dataset.chat);
  assert.equal(await focus(),"notes");
  names.resolve();
  await page.getByText("Expedition guide",{exact:true}).waitFor();
  assert.equal(await focus(),"notes");
  stale.resolve();
  await late;
  messages.resolve();
  await page.locator('#list .row[data-hit="$4"]').waitFor();
  assert.deepEqual(await titles.allTextContents(),["Expedition","Expedition guide","Expedition"]);
  assert.equal(await focus(),"notes");
  await page.keyboard.press("ArrowUp");
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  const inboxTitles=await input.evaluate((el:HTMLInputElement)=>{
    el.value="";
    el.dispatchEvent(new Event("input",{bubbles:true}));
    return Array.from(document.querySelectorAll("#list .row strong"),n=>n.textContent);
  });
  assert.deepEqual(inboxTitles,["Other","Expedition"],"clearing search blanked the inbox");
  assert.deepEqual(reads,[]);
  await open();
  await page.locator(".unread-divider").waitFor();
  await page.locator("#presence").filter({hasText:/last seen/}).waitFor();
  assert.ok(await page.locator(".unread-divider").evaluate(n=>Math.abs(n.getBoundingClientRect().top-n.parentElement!.getBoundingClientRect().top-parseFloat(getComputedStyle(n).scrollMarginTop))<2));
  assert.deepEqual(reads,[]);
  await log.evaluate(n=>{n.scrollTop=n.scrollHeight;});
  await page.locator('article[data-id="$75"]').waitFor({state:"attached"});
  assert.equal(forward,1);
  assert.deepEqual(reads,[]);
  await page.getByRole("button",{name:"Jump to latest"})[mobile?"tap":"click"]();
  assert.equal(await log.evaluate(node=>getComputedStyle(node).maskImage),"none");
  assert.equal(await page.locator("#actions button").count(),1);
  assert.equal(await page.locator("#actions").getByRole("button",{name:"Search conversation"}).count(),1);
  assert.deepEqual(reads,[]);
  await page.getByRole("button",{name:"Conversation details"})[mobile?"tap":"click"]();
  await page.getByRole("button",{name:"Archive chat"}).waitFor();
  const action=(name:string)=>page.getByRole("button",{name,exact:true})[mobile?"tap":"click"]();
  await action("Add to contacts");
  const number=page.getByLabel("Phone",{exact:true});
  assert.equal(await number.inputValue(),"");
  lookup.resolve();
  await page.waitForFunction(()=>document.querySelector<HTMLInputElement>("input[type=tel]")?.value==="+12025550123");
  const name=page.getByLabel("Name",{exact:true});
  assert.equal(await name.inputValue(),title);
  await name.fill("Smith, René; Jr");
  await page.screenshot({path:"test/artifacts/contact-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  const download=page.waitForEvent("download");
  await action("Download contact");
  const file=await download;
  assert.equal(file.suggestedFilename(),"contact.vcf");
  const card=readFileSync(await file.path(),"utf8");
  assert.ok(card.includes("FN:Smith\\, René\\; Jr\r\nTEL;TYPE=CELL:+12025550123\r\n"));
  assert.ok(!card.includes("messages.invalid"));
  peer="@whatsapp_lid-12025550123:messages.invalid";
  await action("Conversation details");
  await page.locator("dialog").getByText("Loading…").waitFor({state:"hidden"});
  await action("Add to contacts");
  assert.equal(await number.inputValue(),"","linked IDs are not phone numbers");
  assert.ok(await page.getByRole("button",{name:"Download contact"}).isDisabled());
  await action("Close");
  await action("Conversation details");
  await page.getByRole("dialog").getByText("Loading…").waitFor({state:"hidden"});
  await page.screenshot({path:"test/artifacts/chat-menu-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  const state=page.waitForResponse("https://messages.invalid/state");
  await page.getByRole("button",{name:"Mark read"})[mobile?"tap":"click"]();
  await state;
  await page.locator(".unread-divider").waitFor({state:"detached"});
  assert.deepEqual(reads,["$75"]);
  await page.locator('article[data-id="$32"]').evaluate(n=>n.scrollIntoView({block:"center"}));
  const y=await position();
  await page.keyboard.press("Control+f");
  await page.locator("#find input").fill("ridge");
  await page.locator("#results mark").waitFor();
  assert.equal(await log.locator("article").count(),76);
  mkdirSync("test/artifacts",{recursive:true});
  await page.screenshot({path:"test/artifacts/navigation-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await page.keyboard.press("Escape");
  assert.ok(Math.abs(await position()-y)<=1);
  await page.goBack();
  await page.locator("#thread").waitFor({state:"hidden"});
  paused=true;
  await open();
  const restored=await position();
  assert.ok(Math.abs(restored-y)<=1,"restore before network");
  history[10].text="A longer update ".repeat(50);
  release.resolve();
  await page.locator('article[data-id="$10"]').filter({hasText:"longer update"}).waitFor({state:"attached"});
  assert.ok(Math.abs(await position()-restored)<=1,"anchor through reflow");
  title="Expedition group";
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await page.locator("#identity").getByText(title).waitFor();
  if(!mobile) {
    await page.locator("aside input").fill("report");
    await page.locator("#list .row").nth(29).waitFor();
    assert.equal(await page.locator("#list .row strong mark").count(),0,"search highlighted contact names");
    const offset=await page.locator("#list").evaluate(n=>n.scrollTop=300);
    title="Updated while searching";
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await page.locator("#identity").getByText(title).waitFor();
    assert.equal(await page.locator("#list").evaluate(n=>n.scrollTop),offset);
    assert.equal(await page.locator("aside input").inputValue(),"report");
    await page.getByRole("button",{name:"Clear search"}).click();
    assert.equal(await page.locator("aside input").inputValue(),"");
    assert(await page.locator("#clear-search").isHidden());
  }
  // Native touch taps must work without dblclick and never count it twice.
  const row=(i:number)=>page.locator('article[data-id="$'+i+'"] .bubble');
  await row(32).scrollIntoViewIfNeeded();
  const reacted=page.waitForResponse("https://messages.invalid/react");
  if(mobile) {
    await row(32).tap();
    await row(32).tap();
    await row(32).dispatchEvent("dblclick");
  } else await row(32).dblclick();
  await reacted;
  await page.evaluate(()=>getSelection()?.removeAllRanges());
  await row(32).dispatchEvent("contextmenu");
  await action("Select");
  await row(31)[mobile?"tap":"click"]();
  await page.getByText("2 selected").waitFor();
  await page.screenshot({path:"test/artifacts/selection-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  // A live edit can replace a selected row while the toolbar stays open.
  history[31].text="Updated field report";
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent("messagechange",{
    detail:{route:"edit",chat:"notes",message:"$31"}
  })));
  await row(31).filter({hasText:"Updated field report"}).waitFor();
  if(mobile) await action("Copy selected text");
  else await page.keyboard.press("Control+c");
  await page.getByText("Text copied",{exact:true}).waitFor();
  assert.equal(await page.locator("body").getAttribute("data-clipboard"),"Updated field report\nField report 32");
  assert.equal(await page.locator("article.selected").count(),0);
  assert.deepEqual(reactions,["$32 ❤️"]);
  // A sender can revoke a message while its destination picker is open.
  await row(31).dispatchEvent("contextmenu");
  await action("Forward text");
  await page.getByLabel("Search destinations").waitFor();
  Object.assign(history[31],{senderDeleted:true});
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent("messagechange",{
    detail:{route:"edit",chat:"notes",message:"$31"}
  })));
  await page.locator('article.withdrawn[data-id="$31"]').waitFor();
  assert.equal(await page.locator("dialog").isVisible(),false);
  await page.evaluate(()=>document.body.setAttribute("data-denied",""));
  await row(32).dispatchEvent("contextmenu");
  await action("Copy text");
  const fallback=page.getByLabel("Selected text");
  assert.equal(await fallback.inputValue(),"Field report 32");
  await action("Close");
  expired=true;
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await page.getByText("Session expired").waitFor();
  assert.equal(await page.locator("article,.row").count(),0);
  assert.deepEqual(errors,[]);
});
