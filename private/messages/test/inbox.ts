import {fixture} from "./socket.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { chromium, webkit, devices } from "playwright";
import { inbox } from "../server.ts";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  return "http://127.0.0.1:" + a.port;
}

for (const mobile of [false, true]) test("WhatsApp via Access and the adapter on " + (mobile ? "iPhone" : "desktop"), async t => {
  const {privateKey, publicKey} = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const issuer = "https://example.invalid", audience = "inbox";
  const sign = (claims: Record<string,string>, expiry = "5m") =>
    new SignJWT(claims).setProtectedHeader({alg:"RS256", kid:"1"})
      .setIssuer(issuer).setAudience(audience).setExpirationTime(expiry).sign(privateKey);
  const owner = await sign({email:"owner"}), monitor = await sign({common_name:"monitor"});
  const headers = (token: string) => ({"cf-access-jwt-assertion": token});
  const first = "!chat0:messages.invalid", group="!chat1:messages.invalid", unrelated = "!other:messages.invalid";
  const self = "@owner:messages.invalid", bot = "@whatsappbot:messages.invalid";
  const now = Date.now();
  function message(id: string, body: string, offset: number, mine = false, extra = {}) {
    return {event_id:"$"+id, type:"m.room.message", room_id:first,
      origin_server_ts:now + offset, sender:mine ? self : "@whatsapp_123:messages.invalid",
      content:{msgtype:"m.text", body, ...extra}};
  }
  const hit = message("match","train tickets",-86400000);
  const older = message("before","Packing list",-86401000);
  const later = message("after","Check the departure board",-86399000);
  const lines = ["Are we still on for Saturday?", "Definitely. What time should we leave?",
    "There’s a train at 8:40 or another one at 10.", "Let’s take the early one. More time to wander around before lunch.",
    "Perfect! Meet at the station around 8:15?", "Sounds good. I’ll bring the camera.", "Do you still have the tickets?"];
  const files=new Map([
    ["sticker",{name:"contact0.png",mime:"image/png"}],
    ["photo",{name:"lake.jpg",mime:"image/jpeg"}],["voice",{name:"note.ogg",mime:"audio/ogg; codecs=opus"}],
    ["clip",{name:"dusk.mp4",mime:"video/mp4"}]
  ]);
  const reads:string[]=[];
  const history: (Omit<ReturnType<typeof message>,"content"> & {content:Record<string,any>;unsigned?:Record<string,any>})[] = [
    ...Array.from({length:12},(_,i)=>message("earlier"+i,i===10?"I checked the forecast.":i===11?"Looks like clear skies.":"Earlier "+i,(i-30)*120000)),
    message("voiceCall","Incoming voice call. Use the WhatsApp app to answer.",-1470000,false,{"com.beeper.action_message":{type:"call",call_type:"voice"}}),
    message("plain","Can we switch to video?",-1390000,false,{format:"org.matrix.custom.html",formatted_body:"Can we switch to <em>video</em>?"}),
    message("videoCall","Incoming video call. Use the WhatsApp app to answer.",-1100000,false,{"com.beeper.action_message":{type:"call",call_type:"video"}}),
    ...lines.map((line,i)=>({...message(String(i),line,(i-6)*120000,i%2===1,
      i===3 ? {"m.relates_to":{"m.in_reply_to":{event_id:"$2"}}} : {}),unsigned:i===1?{transaction_id:"pending"}:i===4?{sender_deleted:true,"m.relations":{"m.replace":{content:{"m.new_content":{msgtype:"m.text",body:"Meet at platform five?"}}}}}:undefined})),
    {...message("sticker","Sticker",0,true),type:"m.sticker",content:{"m.relates_to":{"m.in_reply_to":{event_id:"$2"}},body:"Sticker",url:"mxc://messages.invalid/sticker",info:{w:96,h:96,mimetype:"image/png"}}},
    {...message("restored","Old sticker",0,false,{msgtype:"m.notice","fi.mau.whatsapp.failed_media":{type:"m.sticker"}}),
      unsigned:{"m.relations":{"m.replace":{origin_server_ts:now,content:{"m.new_content":{
        msgtype:"m.image",body:"sticker.png",url:"mxc://messages.invalid/sticker",info:{w:96,h:96,mimetype:"image/png"}
      }}}}}},
    {...message("changed","Before",0),unsigned:{"m.relations":{"m.replace":{origin_server_ts:now,
      content:{"m.new_content":{msgtype:"m.text",body:"After",format:"org.matrix.custom.html",formatted_body:"<strong>Something else</strong>"}}}}}},
    message("file","route.pdf",1,false,{msgtype:"m.file",url:"mxc://messages.invalid/route",info:{mimetype:"application/pdf",size:132000}}),
    message("photo","This is the view from the trail.",2,false,{msgtype:"m.image",filename:"lake.jpg",url:"mxc://messages.invalid/photo",info:{w:800,h:450,mimetype:"image/jpeg"}}),
    {...message("answer","Let’s get there before sunset.",3),sender:"@whatsapp_lid-42:messages.invalid"},
    message("voice","note.ogg",4,false,{msgtype:"m.audio",url:"mxc://messages.invalid/voice",info:{mimetype:"audio/ogg; codecs=opus",duration:9000},
      "org.matrix.msc3245.voice":{},"org.matrix.msc1767.audio":{waveform:Array.from({length:48},(_,i)=>Math.floor(960*Math.abs(Math.sin(i*.3)*Math.cos(i*.73))))}})
  ];
  const titles = ["Mira Shah","Sunday ride","Leo Chen","Studio","Old friends","Nina Ellis","Mason Park","Book club","Sofia Reyes"];
  const joined:Record<string,unknown> = Object.fromEntries(titles.map((name,i)=>{
    const id = "!chat"+i+":messages.invalid";
    const timeline = i ? {...message("preview"+i,["","Meet by the lake at seven?","I’ll bring the camera.","The new proofs are ready.","Back in town.","Your verification code is 123456","You free for lunch tomorrow?","What did you think of the ending?","Let’s go with the second one."][i],-i*1320000),room_id:id} : history.at(-1);
    return [id,{
      state:{events:[
        {type:"m.bridge",state_key:"fi.mau.whatsapp://whatsapp/"+i,sender:bot,
          content:{"com.beeper.room_type.v2":[0,2,5].includes(i)?"dm":"group",bridgebot:bot,protocol:{id:"whatsapp"},channel:{displayname:name,id:i+"@s.whatsapp.net"}}},
        {type:"m.room.name",state_key:"",sender:bot,content:{name:i===0?name+" (WA)":name}},
        ...([0,1,2,5,6,8].includes(i)?[{type:"m.room.avatar",state_key:"",sender:bot,content:{url:"mxc://messages.invalid/contact"+i}}]:[])
      ]},
      account_data:{events:[{type:"m.tag",content:{tags:i===0||i===3?{"m.favourite":{}}:{}}}]},
      unread_notifications:{notification_count:i===1?3:0,directed:i===1,tagged_message:i===1?timeline:undefined},
      timeline:{events:[timeline]}
    }];
  }));
  joined["!hidden:messages.invalid"]={
    ...joined["!chat3:messages.invalid"] as object,
    account_data:{events:[{type:"m.tag",content:{tags:{"m.favourite":{},"com.adhikrish.archive":{}}}}]},
    unread_notifications:{notification_count:1,directed:true}
  };
  joined[unrelated] = {state:{events:[{type:"m.room.name",content:{name:"Unrelated"}}]}};
  const fakeBridge={type:"m.bridge",state_key:"whatsapp",sender:self,content:{protocol:{id:"whatsapp"},bridgebot:bot,channel:{id:"123",displayname:"Fake"}}};
  joined["!spoof:messages.invalid"]={state:{events:[fakeBridge]}};
  joined["!space:messages.invalid"]={state:{events:[{...fakeBridge,sender:bot},{type:"m.room.create",state_key:"",sender:bot,content:{type:"m.space"}}]}};
  let online=false;
  let revision=0, gaps=0, olderRequests=0, uploaded="", contextRequests=0;
  let readBatch:object[]|undefined, readerRequests=0;
  let signalEvent:object|undefined, requestFailed=false;
  let otherChanged=false;
  let wake: (()=>void)|undefined;
  const sent: Array<{body:string;formatted_body?:string;info?:Record<string,unknown>;url?:string;"m.relates_to"?:{"m.in_reply_to"?:{event_id:string}}}> = [];
  const unexpected:string[]=[];
  const transactions:string[]=[];
  let redactions=0,editAttempts=0;
  const drafts:Record<string,unknown>={}, pins:Record<string,boolean>={};
  const saved=new Map<string,{chat:string;message:string}>();
  const upstream=await fixture(t,jwk,async(req,res)=>{
    const url = new URL(req.url!,"http://localhost");
    const path = decodeURIComponent(url.pathname);
    const json = (value: unknown) => res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(value));
    if(path==="/privacy") return json({read_receipts:"none"});
    if(path.match(/^\/rooms\/!chat(0|2|5):messages\.invalid\/presence$/)) return json({online:true,expires_at:Date.now()+60000});
    if(path==="/health") return json({connected:online});
    assert.equal(req.headers.authorization,undefined);
    let body="";
    for await(const part of req) body+=part;
    if(path==="/personal") {
      if(req.method==="GET") return json({drafts,pins,saved:[...saved.values()]});
      const {chat,field,value,message}=JSON.parse(body);
      if(field==="draft") {
        if(value===null) delete drafts[chat];
        else drafts[chat]=value;
      } else if(field==="pin") pins[chat]=value;
      else if(field==="saved") {
        if(value) saved.set(message,{chat,message});
        else saved.delete(message);
      } else assert.fail(field);
      return json({ok:true});
    }
    if(path.includes("/media/messages.invalid/contact")) {
      const num=path.slice(-1);
      const photo=readFileSync("test/fixtures/"+(num==="1"?"lake.jpg":"contact"+num+".png"));
      return res.writeHead(200,{"Content-Type":num==="1"?"image/jpeg":"image/png","Content-Length":photo.length}).end(photo);
    }
    if (path==="/sync") {
      const since=url.searchParams.get("since");
      if (!since) return json({next_batch:"s0", rooms:{join:joined}});
      if (since==="s"+revision) {
        await new Promise<void>(resolve=>{
          const timeout=setTimeout(resolve,3000);
          wake=()=>{clearTimeout(timeout);resolve();};
          res.once("close",wake);
        });
      }
      if(otherChanged) {
        otherChanged=false;
        return json({next_batch:"s"+revision,rooms:{join:{[group]:joined[group]}}});
      }
      if(readBatch) {
        const read_updates=readBatch;
        readBatch=undefined;
        return json({next_batch:"s"+revision,read_updates});
      }
      const changes = since==="s"+revision ? {} : {[first]:{timeline:{events:signalEvent?[signalEvent]:history.slice(-1)}}};
      return json({next_batch:"s"+revision, rooms:{join:changes}});
    }
    if (path==="/rooms/"+first+"/joined_members") return json({joined:{
      [self]:{},[bot]:{},["@whatsapp_123:messages.invalid"]:{display_name:"Mira Shah"}
    }});
    if (path==="/rooms/"+first+"/messages") {
      assert.equal(url.searchParams.get("dir"),"b");
      const cursor=url.searchParams.get("from");
      if(cursor==="gap") { gaps++; return json({chunk:[],end:"older"}); }
      if(cursor==="older") {
        if(!requestFailed) {requestFailed=true;return res.writeHead(503).end();}
        olderRequests++;
        return json({chunk:[later,hit,older]});
      }
      const before=cursor?Number(cursor):history.length;
      const start=Math.max(0,before-29);
      return json({chunk:history.slice(start,before).reverse(),end:start?String(start):"gap"});
    }
    if(path==="/rooms/"+group+"/messages") return json({chunk:[
      {...message("plan","Meet by the lake at seven?",-1320000,true),room_id:group,read_count:2}
    ]});
    if(path==="/rooms/"+group+"/event/$plan/readers") {
      readerRequests++;
      return json({readers:[
        {id:"@whatsapp_456:messages.invalid",name:"Taylor (WA)",ts:now-120000},
        {id:"@whatsapp_789:messages.invalid",name:"Nina Ellis",ts:now-180000}
      ]});
    }
    if(path==="/rooms/!hidden:messages.invalid/messages") return json({chunk:[]});
    if (path==="/search") {
      assert.equal(req.method,"POST");
      const search=JSON.parse(body).search_categories.room_events;
      if(!search.search_term) {
        const {kind,after,before,forward}=search.filter;
        const results=history.filter(e=>{
          const content=e.content as Record<string,any>;
          if(after!==undefined && e.origin_server_ts<after || before!==undefined && e.origin_server_ts>=before) return false;
          if(kind==="saved") return saved.has(e.event_id);
          if(kind==="voice") return !!content["org.matrix.msc3245.voice"];
          if(kind==="media") return ["m.image","m.video"].includes(content.msgtype);
          if(kind==="link") return /https?:/.test(content.body);
          return !kind || content.msgtype==="m."+kind;
        }).map(result=>({result}));
        return json({search_categories:{room_events:{results:forward?results:results.reverse()}}});
      }
      assert.equal(search.search_term,"tickets");
      assert.ok(search.filter.rooms.includes(first) && !search.filter.rooms.includes(unrelated));
      return json({search_categories:{room_events:{results:[{result:hit,rank:1}],count:1}}});
    }
    if(path==="/rooms/"+first+"/context/$match") {
      contextRequests++;
      return json({events_before:[older],event:hit,events_after:[later],state:[]});
    }
    if(path==="/rooms/"+first+"/event/$restored" && url.searchParams.get("playback")==="1") {
      const original=history.find(m=>m.event_id==="$restored")!;
      return json({...original,content:original.unsigned!["m.relations"]["m.replace"].content["m.new_content"]});
    }
    if(path==="/rooms/"+first+"/event/$remote") return json(message("remote","remote.pdf",2,false,
      {msgtype:"m.file",url:"mxc://other.invalid/route"}));
    if(path.endsWith("/read_markers")) {
      const read=JSON.parse(body);
      assert.equal(read["m.read"],undefined);
      assert.equal(read["m.read.private"],read["m.fully_read"]);
      reads.push(read["m.read.private"]);
      return json({});
    }
    if(path.endsWith("/account_data/m.marked_unread")) return json({});
    for(const [id,file] of files) {
      if(path==="/rooms/"+first+"/event/$"+id) return json(history.find(m=>m.event_id==="$"+id));
      if(path.endsWith("/media/messages.invalid/"+id)) {
        const bytes=readFileSync("test/fixtures/"+file.name);
        return res.writeHead(200,{"Content-Type":file.mime,"Content-Length":bytes.length}).end(bytes);
      }
    }
    if(path==="/rooms/"+first+"/event/$file") return json(history.find(m=>m.event_id==="$file"));
    if(path.endsWith("/media/messages.invalid/route")) return res.end("example pdf");
    if(path==="/upload") {
      uploaded=body;
      return json({content_uri:"mxc://messages.invalid/demo"});
    }
    if(path==="/rooms/"+first+"/event/$mine" || path==="/rooms/"+first+"/event/$burst60")
      return json(history.find(m=>path.endsWith("/"+m.event_id)));
    if(path.startsWith("/rooms/"+first+"/redact/$mine/")) {
      assert.equal(req.method,"PUT");
      if(++redactions===1) return res.writeHead(409).end(JSON.stringify({errcode:"SEND_FAILED"}));
      history.splice(history.findIndex(m=>m.event_id==="$mine"),1);
      return json({event_id:"$deleted"});
    }
    if(path==="/rooms/"+first+"/send/m.sticker/sticker") {
      assert.equal(JSON.parse(body).url,"mxc://messages.invalid/sticker");
      return json({event_id:"$sentSticker"});
    }
    if(path.startsWith("/rooms/"+first+"/send/m.room.message/")) {
      assert.equal(req.method,"PUT");
      const content=JSON.parse(body);
      if(content["m.relates_to"]?.rel_type==="m.replace") {
        assert.equal(content["m.relates_to"].event_id,"$mine");
        if(++editAttempts===1) return res.writeHead(409).end(JSON.stringify({errcode:"SEND_FAILED"}));
        const mine=history.find(item=>item.event_id==="$mine")!;
        mine.content.body=content["m.new_content"].body;
        return json({event_id:"$edited"});
      }
      transactions.push(path);
      if (transactions.length===1) return res.writeHead(502).end();
      sent.push(content);
      return json({event_id:"$sent"+sent.length});
    }
    unexpected.push(req.method+" "+path);
    res.writeHead(404).end();
  });
  const config={whatsappSelf:["@whatsapp_lid-42:messages.invalid"],origin:"",issuer,audience,owner:"owner",prober:"monitor",...upstream};
  const server=inbox(config);
  const origin=config.origin=await listen(server);
  t.after(()=>{
    server.close(); server.closeAllConnections();
  });
  const post=(path:string,token:string,data:unknown,site=origin)=>fetch(origin+path,{
    method:"POST",headers:{...headers(token),origin:site,"content-type":"application/json"},body:JSON.stringify(data)
  });
  assert.equal((await fetch(origin)).status,403);
  assert.equal((await fetch(origin,{headers:headers(await sign({email:"owner"},"-5s"))})).status,403);
  assert.equal((await fetch(origin+"/events",{headers:headers(monitor)})).status,403);
  const health=()=>fetch(origin+"/health",{headers:headers(monitor)});
  assert.equal((await health()).status,503);
  online=true;
  assert.equal((await health()).status,200);
  assert.equal((await post("/attachment",owner,{chat:first,message:"$remote",index:0})).status,400);
  assert.equal((await post("/search",monitor,{query:"tickets"})).status,403);
  assert.equal((await post("/send",owner,{chat:first,text:"x"},"https://evil.invalid")).status,403);
  assert.equal((await post("/send",owner,{chat:unrelated,text:"x",transactionID:crypto.randomUUID()})).status,400);
  assert.equal((await post("/messages",owner,{chat:unrelated})).status,400);
  assert.equal(sent.length,0);
  assert.deepEqual(unexpected,[]);

  mkdirSync("test/artifacts",{recursive:true});
  const browser=await (mobile ? webkit : chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile ? devices["iPhone 13"] : {viewport:{width:1280,height:840}});
  const shot=(name:string)=>page.screenshot({path:"test/artifacts/"+name+(mobile?"-phone":"-desktop")+".png",scale:"css"});
  // Force the live failure to arrive before the attachment response on mobile.
  await page.addInitScript(()=>{
    window.EventSource=class extends EventSource {
      constructor(url:string|URL,options?:EventSourceInit) {
        super(url,options);
        this.addEventListener("reads",()=>{
          performance.mark("receipt-start");
          requestAnimationFrame(()=>performance.measure("receipt-frame","receipt-start"));
        },true);
        this.addEventListener("sendstatus",event=>{
          if(JSON.parse(event.data).message==="$sent2") document.body.dataset.attachmentStatus="received";
        });
      }
    };
  });
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(7000);
  await page.route("**/*",route=>{
    if(route.request().url().startsWith("blob:")) return route.continue();
    if(route.request().url().startsWith(origin+"/")) return route.continue({headers:{...route.request().headers(),...headers(owner)}});
    if(route.request().url().endsWith("woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    return route.abort();
  });
  const action=(name:string)=>page.getByRole("button",{name,exact:true})[mobile?"tap":"click"]();
  const select=(name:string)=>page.locator(".row").filter({hasText:name}).first()[mobile?"tap":"click"]();
  const back=async()=>{ if(mobile) await action("Back to chats"); };
  const article=(id:string)=>page.locator('article[data-id="$'+id+'"]');
  const menu=async(id:string)=>{
    const row=article(id);
    const bubble=row.locator(".bubble");
    if(!mobile) await bubble.click({button:"right"});
    else {
      await bubble.scrollIntoViewIfNeeded();
      await bubble.evaluate(b=>b.dispatchEvent(new PointerEvent("pointerdown",{pointerType:"touch",isPrimary:true,bubbles:true})));
      await page.getByRole("dialog").waitFor();
      await bubble.dispatchEvent("pointerup",{pointerType:"touch",isPrimary:true});
    }
  };
  // Don't let an upstream login check delay the first useful paint.
  const status=Promise.withResolvers<void>();
  await page.route("**/accounts",async route=>{await status.promise;await route.fallback();});
  await page.goto(origin,{timeout:30000});
  await page.locator(".row").first().waitFor();
  status.resolve();
  assert.equal(await page.locator('[data-view="priority"]').getAttribute("aria-pressed"),"true");
  assert.deepEqual(await page.locator(".row strong").allTextContents(),["Mira Shah","Sunday ride","Leo Chen","Nina Ellis"]);
  await action("Archive");
  await page.locator(".row").filter({hasText:"Studio"}).waitFor();
  assert.equal(await page.locator(".row").count(),1);
  await action("All");
  await page.locator(".row").filter({hasText:"Sunday ride"}).waitFor();
  assert.deepEqual(await page.locator(".row strong").allTextContents(),[titles[0],titles[3],titles[1],titles[2],...titles.slice(4)]);
  assert.equal(await page.locator('.row [aria-label="Pinned"]').count(),2);
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".row .avatar img")?.naturalWidth);
  await page.locator("#accounts .good").waitFor({state:"attached"});
  if(mobile) await page.screenshot({path:"test/artifacts/list.png",scale:"css"});
  await action("Accounts");
  await page.locator("#accounts .good").waitFor();
  await page.getByText("Read receipts off",{exact:true}).waitFor();
  await page.screenshot({path:"test/artifacts/accounts-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await action("Accounts");
  assert.equal(reads.length,0,"previewing the first chat should not mark it read");
  await action("Priority");
  await page.locator(".row").filter({hasText:"Old friends"}).waitFor({state:"detached"});
  await page.locator(".row").filter({hasText:"Leo Chen"}).waitFor();
  assert.deepEqual(await page.locator(".row strong").allTextContents(),["Mira Shah","Sunday ride","Leo Chen","Nina Ellis"]);
  if(mobile) {
    await page.screenshot({path:"test/artifacts/priority.png",scale:"css"});
    await page.setViewportSize({width:320,height:568});
    assert.ok(await page.locator("nav button").evaluateAll(tabs=>tabs.every(b=>b.scrollWidth<=b.clientWidth && b.getBoundingClientRect().right<=innerWidth)));
    await page.setViewportSize(devices["iPhone 13"].viewport);
  }
  await action("Unread");
  await select("Sunday ride");
  await article("plan").waitFor();
  assert.equal(readerRequests,0);
  assert.equal(await page.locator("#presence").isVisible(),false);
  assert.equal(await page.locator("#identity .network-name").isVisible(),true);
  assert.ok(await page.evaluate(()=>{
    const center=(s:string)=>{ const r=document.querySelector(s)!.getBoundingClientRect();return r.top+r.height/2; };
    const title=center("#identity .chat-labels");
    return ["#identity .avatar","#actions button"].every(s=>Math.abs(center(s)-title)<2);
  }),"header controls must share one center line");
  await shot("group-reads");
  await action("Read by 2");
  await page.locator(".reader-list time").first().waitFor();
  assert.equal(readerRequests,1);
  assert.deepEqual(await page.locator(".reader-list span").allTextContents(),["Taylor","Nina Ellis"]);
  assert.equal(await page.locator(".reader-list time").first().getAttribute("datetime"),new Date(now-120000).toISOString());
  assert.ok(await page.locator(".reader-list p").evaluateAll(rows=>rows.every(row=>
    row.querySelector("span")!.getBoundingClientRect().right+8<row.querySelector("time")!.getBoundingClientRect().left)));
  await shot("readers");
  await action("Close");
  await back();
  await action("All");
  await select("Mira Shah");
  await article("file").waitFor();
  assert.equal(await article("plain").locator(".call").count(),0);
  for(const kind of ["voice","video"]) {
    const card=article(kind+"Call").locator(".call");
    assert.equal(await card.count(),1);
    assert.match(await card.innerText(),new RegExp("Incoming "+kind+" call","i"));
    assert.doesNotMatch(await card.innerText(),/answer|missed/i);
  }
  assert.equal(await article("restored").locator(".sticker").count(),1);
  assert.doesNotMatch(await article("restored").locator("time").innerText(),/edited/);
  assert.match(await article("changed").innerText(),/After/);
  assert.equal(await article("changed").locator(".style-Bold").count(),0);
  assert.equal(await article("plain").locator(".style-Italic").textContent(),"video");
  assert.match(await article("changed").locator("time").innerText(),/edited/);
  await page.locator("#presence").filter({hasText:"online"}).waitFor();
  assert.equal(await article("1").locator(".delivery.accepted").count(),1,"local send awaiting confirmation");
  for(const id of ["3","sticker","answer"]) {
    assert.equal(await article(id).locator(".delivery.sent").count(),1,"synced WhatsApp history is already sent: "+id);
  }
  const retained=article("4");
  assert.match(await retained.innerText(),/Meet at platform five\?.*deleted/s);
  assert.equal(await retained.locator("button").count(),0);
  assert.equal(await retained.getAttribute("aria-haspopup"),null);
  assert.ok(await retained.evaluate(n=>n.classList.contains("withdrawn")));
  const imageBefore=await article("photo").locator("img").elementHandle();
  const refreshes:string[]=[];
  const track=(request:{url():string})=>{
    const path=new URL(request.url()).pathname;
    if(["/messages","/chats"].includes(path)) refreshes.push(path);
  };
  page.on("request",track);
  readBatch=Array.from({length:500},(_,i)=>({room:first,id:i<4?["$3","$answer","$4","$5"][i]:"$old"+i,read_count:1}));
  revision++; wake?.();
  await article("answer").locator(".delivery.read").waitFor();
  assert.equal(await article("3").locator(".delivery.read").count(),1);
  assert.equal(await retained.locator(".delivery").count(),0);
  assert.equal(await article("sticker").locator(".delivery.sent").count(),1);
  assert.ok(await imageBefore.evaluate(img=>img.isConnected));
  await retained.evaluate(n=>n.scrollIntoView({block:"center"}));
  await page.waitForFunction(()=>performance.getEntriesByName("receipt-frame").length>0);
  await shot("receipts");
  page.off("request",track);
  assert.deepEqual(refreshes,[]);
  t.diagnostic("500 read updates, 3 visible outbound messages, 0 history/inbox requests, event to next animation frame ms: "+
    await page.evaluate(()=>performance.getEntriesByName("receipt-frame")[0].duration));
  const updated=page.waitForResponse("**/chats");
  page.on("request",track);
  otherChanged=true;
  revision++; wake?.();
  await updated;
  page.off("request",track);
  assert.deepEqual(refreshes,["/chats"],"background chat refreshed the open timeline");
  assert.equal(await article("sticker").count(),1);
  await article("sticker").scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".sticker img")?.naturalWidth);
  const sticker=article("sticker"), reply=sticker.locator("blockquote");
  const ink=()=>reply.evaluate(n=>getComputedStyle(n).color);
  const original=await ink();
  assert.equal(original,await page.locator("body").evaluate(n=>getComputedStyle(n).color));
  if(!mobile) {
    await reply.hover();
    assert.equal(await ink(),original);
    await page.mouse.move(0,0);
  }
  assert.ok(await sticker.evaluate(n=>{
    const img=n.querySelector("img")!.getBoundingClientRect();
    const time=n.querySelector("time")!.getBoundingClientRect();
    return time.left>=img.left && time.right<=img.right+1 && time.top>=img.bottom;
  }));
  await sticker.locator(".bubble").screenshot({path:"test/artifacts/sticker-reply-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await article("voice").scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".photo img")?.naturalWidth &&
    document.querySelector<HTMLImageElement>("#identity .avatar img")?.naturalWidth);
  assert.ok(await article("answer").evaluate(el=>el.classList.contains("mine")));
  await page.evaluate(()=>document.fonts.ready);
  await page.mouse.move(1,1);
  await page.screenshot({path:"test/artifacts/"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await action("Open photo");
  const image=page.locator(".stage img");
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".stage img")?.naturalWidth);
  // The opening transition starts at the source photo's bounds.
  await image.evaluate(n=>Promise.allSettled(n.getAnimations().map(a=>a.finished)).then(()=>{}));
  const imageBounds=(await image.boundingBox())!;
  assert.equal(imageBounds.height,page.viewportSize()!.height);
  await action("Zoom in");
  assert.ok((await image.boundingBox())!.width>=imageBounds.width*2);
  await action("Zoom out");
  assert.equal((await image.boundingBox())!.width,imageBounds.width);
  await shot("viewer");
  await action("Close");
  await action("Play audio");
  await page.waitForFunction(()=>document.querySelector("audio")!.currentTime>0);
  await action("Playback speed");
  assert.equal(await page.locator("audio").evaluate((a:HTMLAudioElement)=>a.playbackRate),1.5);
  await action("Pause audio");
  await page.locator(".track input").evaluate((input:HTMLInputElement)=>{
    input.value="4";
    input.dispatchEvent(new Event("input"));
  });
  await page.waitForFunction(()=>document.querySelector("audio")!.currentTime>=3.9);
  assert.deepEqual(reads,[],"opening a chat or playing media must not mark read");
  assert.ok(await page.evaluate(()=>{
    const center=(s:string)=>{ const r=document.querySelector(s)!.getBoundingClientRect();return r.top+r.height/2; };
    const title=center("#identity .chat-labels");
    return ["#identity .avatar","#actions button"].every(s=>Math.abs(center(s)-title)<2);
  }),"header controls must share one center line");
  await page.locator("#file").setInputFiles({name:"lake.jpg",mimeType:"image/jpeg",buffer:readFileSync("test/fixtures/lake.jpg")});
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>("#attached img")?.naturalWidth);
  await page.locator("textarea").fill("Here’s the original");
  await shot("preview");
  await action("Remove attachment");
  await page.locator("textarea").fill("");
  await article("3").getByRole("button",{name:"Go to original message"}).click();
  assert.ok(await article("2").evaluate(row=>row.classList.contains("match")));
  await shot("reply");
  await article("voice").scrollIntoViewIfNeeded();
  await action("Conversation details");
  await page.getByRole("dialog").getByText("Loading…").waitFor({state:"hidden"});
  await page.getByRole("dialog").getByText("Mira Shah",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Add to contacts"}).waitFor();
  await action("Close");
  const download=page.waitForEvent("download");
  await action("route.pdf");
  assert.equal((await download).suggestedFilename(),"route.pdf");
  const log=page.locator("#history");
  // A tall viewport may already have prefetched the page during the reply jump.
  await log.locator("button.history-edge").waitFor({state:"attached"});
  const y=await log.evaluate(node=>{
    const edge=node.querySelector<HTMLButtonElement>("button.history-edge")!;
    node.scrollTop=12;
    if(edge.textContent==="Load earlier messages") {
      for(let i=0;i<3;i++) node.dispatchEvent(new Event("scroll"));
    }
    return node.querySelector("article")!.getBoundingClientRect().top;
  });
  await page.getByRole("button",{name:"Retry loading earlier messages"}).waitFor();
  await shot("history-retry");
  await action("Retry loading earlier messages");
  await article("before").waitFor({state:"attached"});
  assert.equal(await log.locator(".history-edge").count(),0);
  const after=await article("earlier0").evaluate(node=>node.getBoundingClientRect().top);
  assert.ok(Math.abs(y-after)<=1,"reading position moved");
  assert.equal(olderRequests,1);
  assert.equal(gaps,1);
  await article("videoCall").evaluate(el=>el.scrollIntoView({block:"center"}));
  await page.screenshot({path:"test/artifacts/calls-"+(mobile?"phone":"desktop")+".png",scale:"css"});

  await article("voice").scrollIntoViewIfNeeded();
  await action("Play audio");
  const playing=await page.locator("audio").elementHandle();
  history.push(message("clip","dusk.mp4",5,true,{msgtype:"m.video",url:"mxc://messages.invalid/clip",info:{mimetype:"video/mp4",w:480,h:270,duration:6000}}));
  revision++; wake?.();
  await article("clip").scrollIntoViewIfNeeded();
  assert.ok(await playing!.evaluate(el=>el.isConnected && !(el as HTMLAudioElement).paused));
  await action("Pause audio");
  await page.waitForFunction(()=>(document.querySelector("video")?.readyState ?? 0)>=2 && !document.querySelector("video")?.seeking);
  await page.mouse.move(1,1);
  await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement) document.activeElement.blur();});
  await shot("video");
  await menu("photo");
  await shot("photo-actions");
  if(mobile) {
    await page.evaluate(()=>{
      Object.defineProperty(visualViewport!,"height",{configurable:true,value:386});
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(()=>document.querySelector("dialog[open]")!.getBoundingClientRect().bottom<=387);
    await page.screenshot({path:"test/artifacts/keyboard-photo.png",clip:{x:0,y:0,width:390,height:386},scale:"css"});
    await action("Close");
    await page.evaluate(()=>{
      Reflect.deleteProperty(visualViewport!,"height");
      visualViewport!.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(()=>!document.querySelector("main.keyboard"));
  }
  else await page.keyboard.press("Escape");
  await page.locator(".connection:visible").first()[mobile?"tap":"click"]();
  await page.locator("#latency-split dd").first().waitFor();
  const [total,node,outside]=await page.locator("#latency-value,#node-time,#outside-time").evaluateAll(nodes=>nodes.map(n=>parseInt(n.textContent!)));
  if(total>=1) assert.equal(node+outside,total);
  await shot("connection");
  await action("Close connection details");
  await action("Play audio");
  await page.waitForFunction(()=>!document.querySelector("audio")!.paused);
  await action("Play video");
  await page.waitForFunction(()=>document.querySelector("video")!.currentTime>0.05);
  assert.ok(await page.locator("audio").evaluate((a:HTMLAudioElement)=>a.paused));
  await page.locator("video").evaluate((v:HTMLVideoElement)=>{v.pause();v.currentTime=3;});
  await page.waitForFunction(()=>document.querySelector("video")!.currentTime>=3);
  for(let i=1;i<=60;i++) history.push(message("burst"+i,"New "+i,10*i));
  revision++;
  wake?.();
  await article("burst60").waitFor({state:"attached"});
  assert.deepEqual(await page.locator('article[data-id^="$burst"]').evaluateAll(rows=>rows.map(row=>row.dataset.id)),
    Array.from({length:60},(_,i)=>"$burst"+(i+1)));
  await article("burst60").scrollIntoViewIfNeeded();
  await menu("burst60");
  await shot("message-actions");
  await action("Reply");
  await page.locator("textarea").fill("hello");
  const leaving=await page.locator("audio").elementHandle();
  await action("Play audio");
  await page.waitForFunction(()=>!document.querySelector("audio")!.paused);
  await back(); await select("Sunday ride");
  assert.ok(await leaving.evaluate((a:HTMLAudioElement)=>!a.paused),"audio stopped after navigation");
  await action("Pause playback");
  const miniSeek=page.getByRole("slider",{name:"Seek current recording"});
  await miniSeek.evaluate((el:HTMLInputElement)=>{
    el.value="3.5";
    el.dispatchEvent(new Event("input"));
  });
  await page.waitForFunction(()=>Math.abs(document.querySelector("audio")!.currentTime-3.5)<.1);
  await shot("mini-player");
  await action("Resume playback");
  await action("Stop playback");
  assert.ok(await leaving.evaluate((a:HTMLAudioElement)=>a.paused));
  assert.equal(await page.locator("textarea").inputValue(),"");
  await back(); await select("Mira Shah");
  assert.equal(await page.locator("textarea").inputValue(),"hello");
  await action("Send");
  await page.getByText(/Send unconfirmed/).waitFor();
  assert.equal(await page.locator("textarea").inputValue(),"hello");
  const send=page.waitForResponse(origin+"/send");
  await action("Send");
  assert.ok((await send).ok());
  assert.equal(transactions[0],transactions[1]);
  await page.waitForFunction(()=>!(document.querySelector("#compose textarea") as HTMLTextAreaElement).disabled);
  assert.equal(await page.locator("#receipt").textContent(),"");
  assert.deepEqual(reads,[],"typing, an unsuccessful send and local acceptance must not mark read");
  signalEvent={type:"com.beeper.message_send_status",sender:bot,content:{status:"SUCCESS","m.relates_to":{event_id:"$sent1"}}};
  revision++;wake?.();
  await page.locator(".connection:visible").first()[mobile?"tap":"click"]();
  await page.locator("#diagnostics:popover-open dd").first().waitFor();
  await page.locator("#diagnostics summary")[mobile?"tap":"click"]();
  await page.waitForFunction(()=>/Send confirmation\s*<?\d/.test(document.querySelector<HTMLElement>("#diagnostics")!.innerText));
  signalEvent=undefined;
  assert.deepEqual(reads,[],"the adapter owns automatic read markers");
  // A tab opened before the adapter rollout can still send its old marker.
  const previous=await post("/state",owner,{chat:first,field:"unread",value:false,message:"$sent1"});
  assert.ok(previous.ok);
  assert.deepEqual(reads,["$sent1"]);
  const diagnostics=await page.locator("#diagnostics").innerText();
  assert.doesNotMatch(diagnostics,/ThinkPad/i);
  assert.ok(await page.locator("#diagnostics").evaluate(p=>p.scrollWidth<=p.clientWidth && p.getBoundingClientRect().right<=innerWidth));
  for(const name of ["Inbox latency","Internal node","First inbox load","Open conversation","Pending sends"]) assert.match(diagnostics,new RegExp(name+"\\s+<?\\d"));
  assert.match(diagnostics,/Before headers\s+<?\d/);
  assert.match(diagnostics,/Transfer & decode\s+<?\d/);
  const parts=await page.locator("#outside-time,#header-time,#body-time").evaluateAll(nodes=>nodes.map(n=>parseInt(n.textContent!)));
  assert.equal(parts[0],parts[1]+parts[2]);
  await shot("connection-details");
  await action("Close connection details");
  assert.ok(sent[0].body.endsWith("hello"));
  assert.equal(sent[0]["m.relates_to"]?.["m.in_reply_to"]?.event_id,"$burst60");
  await page.locator("textarea").fill("A caption");
  await page.locator("#file").setInputFiles({name:"demo.txt",mimeType:"text/plain",buffer:Buffer.from("example")});
  function failAttachment() {
    signalEvent={type:"com.beeper.message_send_status",sender:bot,content:{status:"FAIL_RETRIABLE",reason:"m.bridge_unavailable","m.relates_to":{event_id:"$sent2"}}};
    revision++;wake?.();
  }
  if(mobile) await page.route("**/send",async route=>{
    const response=await route.fetch({headers:{...route.request().headers(),...headers(owner)}});
    failAttachment();
    await page.locator("body[data-attachment-status]").waitFor({state:"attached"});
    await route.fulfill({response});
  },{times:1});
  const upload=page.waitForResponse(origin+"/send");
  await action("Send");
  assert.ok((await upload).ok());
  assert.notEqual(transactions[1],transactions[2]);
  assert.equal(uploaded,"example");
  assert.equal(sent[1].body,"A caption");
  assert.equal(sent[1].url,"mxc://messages.invalid/demo");
  if(!mobile) failAttachment();
  else {
    await page.getByText(/bridge reported a failure/).waitFor();
    assert.equal(await page.locator("textarea").inputValue(),"A caption");
  }
  await page.locator(".connection:visible").first()[mobile?"tap":"click"]();
  await page.locator("#diagnostics summary")[mobile?"tap":"click"]();
  await page.waitForFunction(()=>/Failed sends\s*1/.test(document.querySelector<HTMLElement>("#diagnostics")!.innerText));
  await action("Close connection details");
  signalEvent=undefined;
  assert.deepEqual(reads,["$sent1"],"failed attachment must not advance read state");
  await action("Search conversation");
  await page.locator("#find input").fill("tickets");
  await page.locator("#results mark").waitFor();
  await action("Close search");
  await back();
  await page.locator("aside input").fill("tickets");
  const alreadyHere=await article("match").count()>0;
  await select("train tickets");
  await page.locator(".match").waitFor();
  await article("before").waitFor();
  await article("after").waitFor();
  assert.equal(contextRequests,alreadyHere?0:1,"only reload context for messages outside the loaded conversation");
  await action("Jump to latest");
  await article("burst60").waitFor();
  history.push(message("mine","I’ll meet you at the station.",0,true));
  // Use a distinct recent timestamp so the new text sorts after the burst.
  history.at(-1)!.origin_server_ts=Date.now()-1;
  revision++; wake?.();
  await article("mine").waitFor();
  const attempt={chat:first,transactionID:crypto.randomUUID(),message:"$mine"};
  assert.equal((await post("/delete",owner,attempt)).status,400);
  assert.equal((await post("/delete",owner,{...attempt,confirm:true,message:"$burst60"})).status,400);
  assert.equal((await post("/delete",monitor,{...attempt,confirm:true})).status,403);
  await menu("mine");
  await action("Edit");
  await page.getByLabel("Edit text").fill("I’ll meet you at the station at eight.");
  await action("Save edit");
  await page.getByText(/bridge reported a failure/).waitFor();
  assert.equal(await page.getByLabel("Edit text").inputValue(),"I’ll meet you at the station at eight.");
  await action("Save edit");
  await article("mine").getByText(/station at eight/).waitFor();
  await menu("mine");
  await shot("own-actions");
  await action("Delete");
  await shot("confirm");
  await action("Cancel");
  assert.equal(redactions,0);
  await menu("mine");
  await action("Delete");
  await action("Delete for everyone");
  await page.getByText(/bridge reported a failure/).waitFor();
  assert.ok(await article("mine").isVisible());
  await shot("delete-failed");
  await action("Delete for everyone");
  await article("mine").waitFor({state:"detached"});
  assert.equal(redactions,2);
  await page.getByText(/Deletion confirmed/).waitFor();
  const failed=message("failed","I’ll bring the tickets.",0,true);
  failed.origin_server_ts=Date.now();
  history.push(failed);
  const failEvent={type:"com.beeper.message_send_status",sender:bot,content:{status:"FAIL_RETRIABLE",reason:"m.bridge_unavailable",internal_error:"never display this","m.relates_to":{event_id:failed.event_id}}};
  history.push({...failed,...failEvent,event_id:"$problem"});
  revision++;wake?.();
  await page.getByRole("button",{name:"Send failed. Show details"}).waitFor();
  await shot("failed-send");
  await action("Send failed. Show details");
  await page.getByText(/WhatsApp connection on the internal node/).waitFor();
  assert.equal(await page.getByText(/never display this/).count(),0);
  await shot("failure-details");
  const rich={chat:first,transactionID:"rich",text:"<tag>& ok",marks:[{style:"Bold",from:0,to:5}]};
  assert.equal((await post("/send",owner,rich)).status,200);
  assert.equal(sent.at(-1)?.body,rich.text);
  assert.equal(sent.at(-1)?.formatted_body,"<strong>&lt;tag&gt;</strong>&amp; ok");
  assert.equal((await post("/send",owner,{...rich,marks:[{style:"script",from:0,to:5}]})).status,400);
  const stickerFile={fileName:"s.png",mimeType:"image/png",type:"sticker",size:100,uploadID:"mxc://messages.invalid/sticker"};
  const stickerSend={chat:first,transactionID:"sticker",text:"",attachment:stickerFile};
  assert.equal((await post("/send",owner,{...stickerSend,text:"caption"})).status,400);
  assert.equal((await post("/send",owner,stickerSend)).status,200);
  assert.equal((await post("/send",owner,{...stickerSend,transactionID:"gif",attachment:{...stickerFile,type:"gif",mimeType:"video/mp4",fileName:"g.mp4"}})).status,200);
  assert.equal(sent.at(-1)?.info?.["fi.mau.gif"],true);
  assert.deepEqual(errors,[]);
  assert.deepEqual(unexpected,[]);
});
