import {execFileSync} from "node:child_process";
import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer,type ServerResponse} from "node:http";
import {mkdirSync,writeFileSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";
import {fixture} from "./socket.ts";
import {matrix} from "../matrix.ts";

for(const mobile of [false,true]) test("cold start, update and reconnect on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  let extra=0;
  const release=Promise.withResolvers<void>();
  let events:ServerResponse|undefined, title="Ridge", chats=0, connections=0;
  const catchUp=Promise.withResolvers<void>();
  const resume=Promise.withResolvers<void>();
  const openLate=Promise.withResolvers<void>();
  const requests:string[]=[];
  const server=createServer(async(req,res)=>{
    const path=req.url!;
    requests.push(path);
    const asset=assets.get(path);
    if(asset) return res.writeHead(200,{"Content-Type":asset[1],"Content-Security-Policy":csp}).end(asset[0]);
    if(path==="/events") {
      events=res;
      connections++;
      if(connections===2) await resume.promise;
      if(connections===3) await openLate.promise;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("retry: 100\nevent: ready\ndata: "+title+"\n\n");
      return;
    }
    const json=(data:unknown)=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(data));
    if(path==="/personal") return json({drafts:{},pins:{},saved:[]});
    if(path==="/accounts") return json([{accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"connected"}]);
    if(path==="/chats") {
      let body="";
      for await (const chunk of req) body+=chunk;
      const summary=JSON.parse(body).view==="unread";
      if(!summary) chats++;
      await release.promise;
      if(chats===3) await catchUp.promise;
      return json({revision:title,items:[...Array.from({length:extra},(_,i)=>({
        accountID:"whatsapp",network:"WhatsApp",id:"row"+(extra-i),title:"Row "+(extra-i),direct:true
      })),{accountID:"whatsapp",network:"WhatsApp",id:"ridge",title,direct:true,unreadCount:2,
          preview:{text:"Can you check the route?",timestamp:new Date().toISOString()}},
        {accountID:"whatsapp",network:"WhatsApp",id:"lake",title:"Lake",direct:true,isMarkedUnread:true,
          preview:{text:"Still free on Saturday?",timestamp:"2022-01-05T11:00:00Z"}}]});
    }
    if(path==="/messages") return json({items:[{id:"$1",chatID:"ridge",text:title,timestamp:new Date().toISOString()}]});
    res.writeHead(404).end();
  });
  t.after(async()=>{
    catchUp.resolve();
    release.resolve();
    resume.resolve();
    openLate.resolve();
    server.close();
    server.closeAllConnections();
    await browser.close();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const a=server.address();
  assert.ok(a && typeof a!=="string");
  await page.route("https://adhikrish.cloud/**",r=>r.abort());
  // Hold the first list until the real EventSource connection has opened.
  await page.addInitScript(()=>{
    window.EventSource=class extends EventSource {
      constructor(path:string|URL) {
        super(path);
        this.addEventListener("ready",()=>document.body.dataset.open="true");
      }
    };
  });
  await page.goto("http://127.0.0.1:"+a.port,{waitUntil:"domcontentloaded"});
  await page.locator("body[data-open]").waitFor({state:"attached"});
  release.resolve();
  const list=page.locator("#list .row");
  await list.filter({hasText:"Ridge"}).waitFor();
  assert.ok(await page.locator("#thread").isHidden());
  assert.equal(requests.filter(path=>path==="/messages").length,0);
  if(mobile) assert.ok(await page.locator("#empty").isHidden());
  else {
    await page.locator("#empty strong").first().waitFor();
    assert.deepEqual(await page.locator("#empty strong").allTextContents(),["Ridge","Lake"]);
    await page.screenshot({path:"test/artifacts/overview.png"});
    await page.locator("#empty").getByText("Ridge").click();
    await page.locator("article").waitFor();
  }
  await page.waitForLoadState("networkidle");
  assert.equal(chats,1,"opening the event stream duplicated the initial list");
  const scripts=requests.filter(k=>k.endsWith(".js"));
  const preloaded=await page.locator("link[rel=modulepreload]").evaluateAll(links=>links.map(l=>l.getAttribute("href")));
  for(const script of scripts) if(script!=="/client.js") assert.ok(preloaded.includes(script),script);
  assert.equal(new Set(scripts).size,scripts.length);
  assert.ok(!scripts.includes("/voice.js"));
  const lake=await list.filter({hasText:"Lake"}).elementHandle();
  const background=page.waitForRequest(r=>r.url().endsWith("/chats"));
  const incoming='event: incoming\ndata: {"chat":"lake","priority":true,"title":"Lake","body":"Still free on Saturday?"}\n\n';
  events!.write(incoming);
  title="Trail";
  events!.write("data: refresh\n\n");
  await list.filter({hasText:"Trail"}).waitFor();
  assert.equal((await background).postDataJSON().background,true);
  await page.locator("#inbox-alert").filter({hasText:"Still free on Saturday?"}).waitFor();
  assert.ok(await lake.evaluate(row=>row.isConnected),"refresh discarded an unchanged chat");
  const reconnect=page.waitForRequest(r=>r.url().endsWith("/chats"));
  title="Summit";
  events!.end();
  const status=page.locator("aside .connection").filter({hasText:"Reconnecting"});
  await status.waitFor();
  assert.equal(await status.evaluate(el=>el.classList.contains("fault")),false);
  resume.resolve();
  await reconnect;
  assert.equal(await page.locator("aside .connection").textContent(),"Syncing");
  catchUp.resolve();
  await list.filter({hasText:"Summit"}).waitFor();
  assert.equal(await page.locator("aside .connection").textContent(),"Connected");
  assert.equal((await reconnect).postDataJSON().background,false);
  assert.equal(connections,2);
  assert.equal(chats,3);
  // A later visit gets a snapshot first. A change in the gap before the
  // stream opens must cause a refresh even though no live event was sent.
  await page.reload({waitUntil:"domcontentloaded"});
  await list.filter({hasText:"Summit"}).waitFor();
  assert.equal(chats,4);
  title="Base camp";
  openLate.resolve();
  await list.filter({hasText:"Base camp"}).waitFor();
  assert.equal(chats,5);
  if(!mobile) {
    await list.filter({hasText:"Base camp"}).dblclick();
    const menu=page.locator("#chat-menu");
    await menu.waitFor();
    assert.deepEqual(await menu.locator("button").allTextContents(),["Mark as read","Pin to top","Archive"]);
    await page.screenshot({path:"test/artifacts/chat-menu.png"});
    await page.keyboard.press("Escape");
    await menu.waitFor({state:"hidden"});
    assert.ok(await page.locator("#thread").isVisible());
    await list.filter({hasText:"Base camp"}).dblclick();
    const pin=page.waitForRequest(r=>r.url().endsWith("/personal") && r.postDataJSON()?.field==="pin");
    await menu.getByText("Pin to top").click();
    assert.deepEqual((await pin).postDataJSON(),{chat:"ridge",field:"pin",value:true});
    await menu.waitFor({state:"hidden"});
  }
  const selected=page.locator("nav [aria-pressed=true]");
  assert.equal(await selected.getAttribute("data-view"),"priority");
  const all=page.waitForResponse(r=>r.url().endsWith("/chats") && r.request().postDataJSON().view==="all");
  await page.locator('[data-view="all"]').click();
  await all;
  title="Overlook";
  events!.write("data: refresh\n\n");
  await list.filter({hasText:"Overlook"}).waitFor();
  assert.equal(await selected.getAttribute("data-view"),"all");
  if(mobile) {
    title="Meadow";
    await page.locator("#list").evaluate(node=>{
      for(const [type,y] of [["touchstart",20],["touchmove",115],["touchend",115]] as const) {
        const event=new Event(type,{bubbles:true});
        Object.defineProperty(event,"touches",{value:type==="touchend"?[]:[{clientX:40,clientY:y}]});
        node.dispatchEvent(event);
      }
    });
    await list.filter({hasText:"Meadow"}).waitFor();
    title="Overlook";
  }
  const held=Promise.withResolvers<void>(), waiting=Promise.withResolvers<void>();
  await page.route("**/search",async r=>{
    waiting.resolve();
    await held.promise;
    await r.fulfill({json:{items:[]}});
  });
  const search=page.locator("aside input");
  await search.fill("old");
  await waiting.promise;
  await page.locator('[data-view="priority"]').click();
  await list.filter({hasText:"Overlook"}).waitFor();
  const finished=page.waitForResponse(r=>r.url().endsWith("/search"));
  held.resolve();
  await finished;
  assert.equal(await selected.getAttribute("data-view"),"priority");
  assert.equal(await search.inputValue(),"");
  const searched=page.waitForResponse("**/search");
  await search.fill("Lake");
  await list.filter({hasText:"Lake"}).waitFor();
  await searched;
  const refreshed=page.waitForResponse("**/chats");
  events!.end();
  await refreshed;
  await page.waitForFunction(()=>document.querySelector("aside .connection")?.textContent==="Connected");
  assert.equal(await search.inputValue(),"Lake");
  await page.locator("#clear-search").click();
  assert.equal(await search.inputValue(),"");
  assert.ok(await selected.evaluate(b=>b.getBoundingClientRect().height>=44));
  extra=30;
  events!.write("data: refresh\n\n");
  await list.filter({hasText:"Row 30"}).waitFor();
  const anchor=page.locator('[data-chat="row24"]').first();
  await anchor.evaluate(el=>el.scrollIntoView({block:"start"}));
  const y=await anchor.evaluate(el=>el.getBoundingClientRect().top);
  extra++;
  events!.write("data: refresh\n\n");
  await list.filter({hasText:"Row 31"}).waitFor();
  assert.ok(Math.abs(await anchor.evaluate(el=>el.getBoundingClientRect().top)-y)<2,"inbox jumped during refresh");
  await page.locator("#profile").click();
  assert.equal(await page.getByLabel("In-app alerts").inputValue(),"priority");
  await page.locator("#profile").click();
  events!.write(incoming);
  const banner=page.locator("#inbox-alert").filter({hasText:"Lake · Still free on Saturday?"});
  await banner.click();
  await page.locator("#identity").getByText("Lake").waitFor();
  assert.ok(await banner.isHidden());
  if(!mobile) {
    const now=Date.now(), day=86400000;
    const chat=(id:string,text:string,age:number,direct=true,isSender=false)=>({
      id,title:id,network:"WhatsApp",accountID:"whatsapp",direct,unreadCount:1,
      preview:{text,timestamp:new Date(now-age).toISOString(),isSender}
    });
    const hit={id:"mention",chatID:"Design team",senderName:"Alex",timestamp:new Date(now-2*day).toISOString(),text:"Can you review the final draft?"};
    await page.route("**/context",route=>{
      assert.deepEqual(route.request().postDataJSON(),{chat:hit.chatID,message:hit.id});
      return route.fulfill({json:{items:[hit]}});
    });
    await page.route("**/chats",route=>{
      const {view,cursor}=route.request().postDataJSON();
      const data=view==="unread" && cursor ? {items:[
        {...chat("Design team","Later chatter",3600000,false),directed:true,directedMessage:hit,taggedMessage:hit},
        chat("Nina","Still on for Saturday?",day),
        chat("Leo","I’ll send it over.",1000,true,true),
        chat("Old","Long ago",7*day+60000),
        chat("Bank","Your login code is 123456",5000)
      ]} : {
        items:[chat("Mira","How was the trip?",7*day-60000),
          {...chat("Studio","Unrelated photo",1000,false),directed:true,directedMessage:{...hit,id:"reply",chatID:"Studio",timestamp:new Date(now-3*day).toISOString(),text:"Which time works for you?"}},
          chat("Book club","Next meeting is Friday",4000,false),
          {...chat("Archived","Hidden",1000),isArchived:true}],
        hasMore:true,oldestCursor:"100"
      };
      return route.fulfill({json:data});
    });
    await page.locator('[data-view="all"]').click();
    const board=page.locator("#empty");
    await board.getByText("Design team").waitFor();
    assert.deepEqual(await board.locator("strong").allTextContents(),["Design team","Studio","Nina","Mira"]);
    assert.deepEqual(await board.locator("h3.pill").allTextContents(),["Mentions & replies","Recent direct messages"]);
    assert.equal(await board.locator("h2").textContent(),"8 unread chats, 2 with mentions or replies");
    await page.screenshot({path:"test/artifacts/overview-recent.png"});
    assert.equal(await page.locator("#empty").getByText("All unread").count(),0);
    assert.equal(await board.getByText("Later chatter").count(),0);
    assert.equal(await board.locator("time").first().getAttribute("datetime"),hit.timestamp);
    await page.locator('[data-view="priority"]').click();
    await board.getByRole("heading",{name:"Mentions",exact:true}).waitFor();
    assert.deepEqual(await board.locator("strong").allTextContents(),["Design team","Bank","Nina","Mira"]);
    await board.getByText("Alex: "+hit.text).click();
    await page.locator('article.match[data-id="mention"]').waitFor();
    await page.locator('[data-view="unread"]').click();
    assert.equal(await selected.getAttribute("data-view"),"unread");
  }
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/startup-"+(mobile?"phone":"desktop")+".json",JSON.stringify({chats,connections,requests},null,2));
});

for(const mobile of [false,true]) test("slow history and live delivery on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  const preview={id:"59",chatID:"lake",text:"Before edit",timestamp:"2026-01-01T00:59:00Z"};
  const chat={id:"lake",title:"Lake",accountID:"whatsapp",network:"WhatsApp",direct:true,isReadOnly:false,preview};
  const photo={id:"last",chatID:chat.id,timestamp:"2026-01-01T01:00:00Z",isSender:true,status:"accepted",
    attachments:[{type:"image",width:800,height:450,fileName:"lake.jpg"}]};
  const items=[...Array.from({length:60},(_,i)=>({
    id:String(i),chatID:chat.id,text:"Route "+i,timestamp:new Date(Date.UTC(2026,0,1,0,i)).toISOString()
  })),photo];
  const delayed=Promise.withResolvers<void>();
  let events:ServerResponse|undefined, histories=0;
  const server=createServer(async(req,res)=>{
    const path=req.url!;
    const asset=assets.get(path);
    if(asset) return res.writeHead(200,{"Content-Type":asset[1],"Content-Security-Policy":csp}).end(asset[0]);
    if(path==="/events") {
      events=res;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("retry: 100\nevent: ready\ndata: 1\n\n");
      return;
    }
    const json=(data:unknown)=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(data));
    if(path==="/personal") return json({drafts:{},pins:{},saved:[]});
    if(path==="/accounts") return json([{accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"connected"}]);
    if(path==="/chats") return json({revision:"1",items:[chat]});
    if(path==="/messages") {
      histories++;
      await delayed.promise;
      return json({items});
    }
    res.writeHead(404).end();
  });
  t.after(()=>{
    delayed.resolve();
    server.close();
    server.closeAllConnections();
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const a=server.address();
  assert.ok(a && typeof a!=="string");
  await page.route("https://adhikrish.cloud/**",r=>r.abort());
  await page.route("**/media?*",r=>r.fulfill({path:"test/fixtures/lake.jpg",contentType:"image/jpeg"}));
  await page.goto("http://127.0.0.1:"+a.port,{waitUntil:"domcontentloaded"});
  const pending=page.waitForRequest("**/messages");
  const started=Date.now();
  await page.locator("#list .row").click();
  await pending;
  const bubble=page.locator('#history article[data-id="59"]');
  const initial=page.locator("#history .history-preview article");
  await initial.getByText("Before edit").waitFor();
  assert.equal(await bubble.count(),0);
  t.diagnostic("first bubble visible within "+(Date.now()-started)+" ms including the click, while history is blocked");
  await page.locator("#history").getByText("Loading…").waitFor();
  assert.equal(histories,1);
  assert.equal(await page.locator("#history article").count(),1);
  assert.ok(await initial.evaluate(n=>!!n.closest("[inert]")));
  const draft=page.locator("#compose textarea");
  assert.ok(await draft.isVisible(),"composer must open before history loads");
  await draft.fill("Still here");
  // Confirmation can beat the first page. Use an ordered event as a
  // barrier so the fixture never relies on network or rendering speed.
  events!.write('event: sendstatus\ndata: {"chat":"lake","message":"last","status":"sent"}\n\n');
  events!.write('event: typing\ndata: {"chat":"lake","typing":true}\n\n');
  await page.locator("#typing").waitFor();
  delayed.resolve();
  const image=await page.locator(".photo img").elementHandle();
  await image.evaluate(n=>(n as HTMLImageElement).decode());
  assert.equal(await bubble.count(),1);
  assert.match(await bubble.innerText(),/Route 59/);
  assert.equal(await page.locator("#history [inert]").count(),0);
  const identity=await page.locator("#identity button").elementHandle();
  const day=await page.locator("#history .day").elementHandle();
  assert.equal(await page.locator('[data-id="last"] .delivery.sent').count(),1,"early confirmation lost");
  // Both reconnect and the following room update replay an older snapshot.
  photo.status="accepted";
  events!.write('event: sendstatus\ndata: {"chat":"lake","message":"last","status":"delivered"}\n\n');
  await page.getByLabel("Delivered",{exact:true}).waitFor();
  const refresh=page.waitForResponse("**/messages");
  events!.end();
  await refresh;
  await page.waitForFunction(()=>document.querySelector<HTMLElement>("#thread .connection")?.title.startsWith("Connected"));
  assert.equal(histories,2);
  assert.equal(await draft.inputValue(),"Still here");
  assert.ok(await image.evaluate(n=>n.isConnected),"delivery replaced a decoded photo");
  assert.ok(await identity.evaluate(n=>n.isConnected),"refresh replaced the chat header");
  assert.ok(await day.evaluate(n=>n.isConnected),"a receipt rebuilt the history");
  chat.isReadOnly=true;
  events!.write("data: refresh\n\n");
  await draft.waitFor({state:"hidden"});
  assert.equal(await page.locator("#history .quick").count(),0);
  assert.equal(await page.locator('[data-id="last"] .delivery.delivered').count(),1,"stale snapshot reset delivery");
});

test("a slow first page cannot leak its preview into a tag or unread jump",async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  const release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  const message=(chatID:string,id:string)=>({chatID,id,text:id,timestamp:new Date().toISOString()});
  const items=["plain","tagged","unread"].map(id=>({
    id,title:id,accountID:"whatsapp",network:"WhatsApp",direct:id!=="tagged",preview:message(id,"last-"+id),
    ...(id==="tagged"?{taggedMessage:message(id,"my-tag"),unreadCount:1}:{}),
    ...(id==="unread"?{lastReadID:"marker",unreadCount:4}:{})
  }));
  const reads:string[]=[],requests:string[]=[];
  await page.route("**/*",async r=>{
    const req=r.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return r.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return r.fulfill({status:204});
    if(path==="/chats") return r.fulfill({json:{items}});
    if(path==="/accounts") return r.fulfill({json:[{accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") return r.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/state") reads.push(req.postData()!);
    if(path==="/messages" || path==="/context") {
      const {chat,message:hit}=req.postDataJSON();
      requests.push(chat);
      await release.promise;
      return r.fulfill({json:{items:[message(chat,hit || "stale-page"),message(chat,chat+"-after")]}});
    }
    return r.fulfill({json:{}});
  });
  await page.goto("https://messages.invalid/");
  const open=(chat:string)=>page.locator('#list .row[data-chat="'+chat+'"]').click();
  await open("plain");
  await page.locator("#history .history-preview").getByText("last-plain").waitFor();
  for(const [chat,id] of [["tagged","my-tag"],["unread","marker"]]) {
    const request=page.waitForRequest("**/context");
    await open(chat);
    assert.equal((await request).postDataJSON().message,id);
    await page.locator("#history .note").waitFor();
    assert.equal(await page.locator("#history article").count(),0);
  }
  // Return to both requests before the first response has arrived.
  await open("plain");
  await page.locator("#history .history-preview").getByText("last-plain").waitFor();
  await open("unread");
  await page.locator("#history .note").waitFor();
  release.resolve();
  await page.locator("#history .unread-divider").waitFor();
  assert.deepEqual(await page.locator("#history article").evaluateAll(rows=>rows.map(r=>r.dataset.id)),["marker","unread-after"]);
  assert.deepEqual(reads,[]);
  assert.deepEqual(requests,["plain","tagged","unread"]);
});

for(const engine of [webkit,chromium]) for(const kind of ["sticker","image"]) test(engine.name()+" starts the latest "+kind+" before history and reuses the image",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices["iPhone 13"]);
  const history=Promise.withResolvers<void>();
  t.after(()=>history.resolve());
  const preview={id:"sticker",chatID:"stickers",timestamp:new Date().toISOString(),
    attachments:[{type:kind,size:15360,mimeType:"image/png",height:96,width:96}]};
  const chat={id:preview.chatID,network:"WhatsApp",title:"Stickers",accountID:"wa",direct:true,preview};
  let downloads=0;
  await page.route("**/*",async r=>{
    const url=new URL(r.request().url()), path=url.pathname;
    const asset=assets.get(path);
    if(asset) return r.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return r.fulfill({status:204});
    if(path==="/accounts") return r.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") return r.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/chats") return r.fulfill({json:{items:[chat]}});
    if(path==="/messages") {
      await history.promise;
      return r.fulfill({json:{items:[preview]}});
    }
    if(path==="/media" && url.searchParams.get("message")===preview.id){
      downloads++;
      return r.fulfill({path:"test/fixtures/contact0.png",contentType:"image/png",headers:{"Cache-Control":"private, no-store"}});
    }
    return r.abort();
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().tap();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".photo img")?.naturalWidth,null,{timeout:2000});
  assert.equal(downloads,1);
  history.resolve();
  const image=page.locator('#history article[data-id="sticker"] .photo img');
  await image.waitFor({timeout:5000});
  await image.evaluate(img=>(img as HTMLImageElement).decode());
  assert.equal(downloads,1);
  assert.equal(await page.locator(".photo").count(),1);
  await page.screenshot({path:"test/artifacts/"+engine.name()+"-"+kind+"-open.png",scale:"css"});
});

for(const driver of [webkit,chromium]) test(driver.name()+" waits for a blurred draft before updating",async t=>{
  execFileSync(process.execPath,["build.ts"],{env:{...process.env,GITHUB_RUN_ID:"101"}});
  const browser=await driver.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices["iPhone 13"]);
  page.setDefaultTimeout(8000);
  let loads=0;
  await page.route("**/*",r=>{
    const {origin,pathname:path}=new URL(r.request().url());
    if(origin!=="https://messages.invalid") return r.abort();
    if(path==="/") loads++;
    if(path==="/" || path.endsWith(".js")) return r.fulfill({path:"site"+(path==="/"?"/index.html":path),headers:{"Content-Security-Policy":csp}});
    if(path==="/version.txt") return r.fulfill({body:"102"});
    if(path==="/events") return r.fulfill({status:204});
    if(path==="/accounts") return r.fulfill({json:[{accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/chats") return r.fulfill({json:{items:[{accountID:"whatsapp",network:"WhatsApp",id:"ridge",title:"Ridge",direct:true,unreadCount:1}]}});
    if(path==="/personal") return r.fulfill({json:{drafts:{},pins:{},saved:[]}});
    return r.fulfill({json:{items:[]}});
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().click();
  const field=page.locator("#compose textarea");
  await field.fill("unfinished");
  await field.blur();
  const checked=page.waitForResponse("**/version.txt");
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await checked;
  await page.waitForTimeout(2100);
  assert.equal(loads,1);
  assert.equal(await field.inputValue(),"unfinished");
  const updated=page.waitForEvent("load");
  await field.fill("");
  await field.blur();
  await updated;
  assert.equal(loads,2);
});

test("history exposes local transaction IDs only for the owner",async t=>{
  const chat="!test:messages.invalid",bot="@whatsappbot:messages.invalid";
  const {adapterSocket}=await fixture(t,{},(req,res)=>{
    const reply=(body:object)=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(body));
    if(req.url?.startsWith("/sync?")) {
      if(req.url.includes("since=")) return;
      const bridge={type:"m.bridge",sender:bot,content:{bridgebot:bot,protocol:{id:"whatsapp"}}};
      return reply({next_batch:"1",rooms:{join:{[chat]:{state:{events:[bridge]}}}}});
    }
    if(req.url?.includes("/messages?")) return reply({chunk:["whatsapp_42","whatsapp_12","owner"].map((sender,i)=>({
      type:"m.room.message",room_id:chat,event_id:"$"+i,sender:"@"+sender+":messages.invalid",
      origin_server_ts:3000-i,content:{msgtype:"m.text",body:"same text"},unsigned:{transaction_id:"local-attempt"}
    }))});
    res.writeHead(404).end();
  });
  const backend=matrix({adapterSocket,whatsappSelf:["@whatsapp_12:messages.invalid"]});
  t.after(()=>backend.close());
  const page=await backend.handle("/messages",{chat}) as {items:{transactionID?:string}[]};
  assert.deepEqual(page.items.map(m=>m.transactionID),["local-attempt",undefined,undefined]);
});
