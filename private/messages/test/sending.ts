import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";

for(const mobile of [false,true]) test("reply drafts, ordered retries and partial forwarding on "+(mobile?"iPhone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1100,height:750}});
  page.setDefaultTimeout(5000);
  const suffix=mobile?"-phone":"";
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const chats=["Field notes","North","South"].map((title,i)=>({id:String(i),title,direct:true,network:"WhatsApp",accountID:"whatsapp"}));
  // On desktop both recipients can share a media reference. On the
  // phone the second destination belongs to a different local store.
  if(mobile) Object.assign(chats[2],{network:"Telegram",accountID:"telegram"});
  const items=[
    {id:"$1",text:"Meet here",isSender:true,canEdit:true,canDelete:true},
    {id:"$2",attachments:[{type:"file",fileName:"map.txt",mimeType:"text/plain",size:3}],canDelete:true,isSender:true}
  ].map((m,i)=>({...m,chatID:"0",timestamp:new Date(Date.now()-10000+i).toISOString()}));
  const release=Promise.withResolvers<void>();
  const textEcho=Promise.withResolvers<void>();
  const accepted:{id:string;text:string;chatID:string;timestamp:string;isSender:boolean}[]=[];
  let draft:{text:string;reply?:string}|null={text:"First",reply:"$1"};
  const destinations:string[]=[];
  const operations:{message:string;key?:string;confirm?:boolean}[]=[];
  const sends:{chat:string;transactionID:string;text:string;message?:string;attachment?:{fileName:string;uploadID:string}}[]=[];
  await page.route("**/*",async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") {
      const data=req.postDataJSON();
      if(data.field==="draft") draft=data.value;
      return route.fulfill({json:{drafts:draft?{"0":draft}:{},saved:[],pins:{}}});
    }
    if(path==="/chats") return route.fulfill({json:{items:chats,activeChat:chats[0]}});
    if(path==="/messages" || path==="/context") {
      if(accepted.length) await textEcho.promise;
      return route.fulfill({json:{items:[...items,...accepted]}});
    }
    if(path==="/attachment") return route.fulfill({body:"map",contentType:"text/plain"});
    if(path==="/upload") {
      const target=decodeURIComponent(req.headers()["x-chat"]);
      destinations.push(target);
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/upload"+target}});
    }
    if(path==="/delete" || path==="/react") {
      operations.push(req.postDataJSON());
      if(path==="/delete" && operations.length===3) return route.fulfill({status:409,json:{errcode:"SEND_FAILED"}});
      return route.fulfill({json:{event_id:"$action"+operations.length}});
    }
    if(path==="/send") {
      sends.push(req.postDataJSON());
      if(sends.length===1) {await release.promise;return route.abort();}
      if(sends.length===5 || sends.length===10) return route.fulfill({status:409,json:{errcode:"SEND_FAILED"}});
      if(sends.length===7) return route.abort();
      const id="$sent"+sends.length;
      const sent=sends.at(-1)!;
      if(sent.chat==="0") accepted.push({id,text:sent.text,chatID:sent.chat,isSender:true,timestamp:new Date().toISOString()});
      return route.fulfill({json:{messageID:id}});
    }
    return route.abort();
  });
  mkdirSync("test/artifacts",{recursive:true});
  await page.goto("https://messages.invalid/");
  const action=(name:string)=>page.getByRole("button",{name,exact:true}).click();
  await page.locator("#list .row").filter({hasText:"Field notes"}).click();
  const input=page.locator("#compose textarea");
  const submit=()=>mobile?page.getByRole("button",{name:"Send",exact:true}).tap():input.press("Enter");
  await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>("#compose textarea")?.value==="First");
  await page.locator("#quote").getByText(/Meet here/).waitFor();
  const saved=page.waitForResponse(r=>r.url().endsWith("/personal") && r.request().postDataJSON().value?.text==="First edit");
  await input.fill("First edit");
  await saved;
  assert.deepEqual(draft,{text:"First edit",reply:"$1"});
  await page.reload();
  await page.locator("#list .row").filter({hasText:"Field notes"}).click();
  await page.locator("#quote").getByText(/Meet here/).waitFor();
  assert.equal(await input.inputValue(),"First edit");
  await submit();
  await input.fill("Second");
  await submit();
  await input.fill("Third");
  assert.equal(sends.length,1);
  release.resolve();
  await page.getByText(/Send unconfirmed/).waitFor();
  assert.equal(await input.inputValue(),"Third");
  await page.screenshot({path:"test/artifacts/ordered-retry"+suffix+".png"});
  await action("Retry");
  const outbox=page.locator("#outbox");
  await outbox.getByLabel("Waiting for message sync").nth(1).waitFor();
  assert.deepEqual(await outbox.locator(".pending-text").allTextContents(),["First edit","Second"]);
  assert.equal(await input.inputValue(),"Third");
  assert.equal(await outbox.getByRole("button",{name:"Retry"}).count(),0);
  await page.screenshot({path:"test/artifacts/text-handoff"+suffix+".png"});
  textEcho.resolve();
  await page.locator('article[data-id="$sent3"]').waitFor();
  await page.locator("#outbox article").first().waitFor({state:"detached"});
  const echoed=await page.locator('#history article[data-id^="$sent"]').evaluateAll(rows=>
    rows.map(row=>[row.dataset.id,row.querySelector(".captioned")?.firstChild?.textContent]));
  assert.deepEqual(echoed,[["$sent2","First edit"],["$sent3","Second"]]);
  assert.deepEqual(sends.map(s=>s.text),["First edit","First edit","Second"]);
  assert.equal(sends[0].message,"$1");
  assert.equal(sends[0].transactionID,sends[1].transactionID);
  await input.fill("");
  await input.press("ArrowUp");
  assert.equal(await page.getByLabel("Edit text").inputValue(),"Meet here");
  await page.keyboard.press("Escape");
  await page.locator('article[data-id="$1"]').press("Space");
  await page.locator('article[data-id="$2"]').press("Space");
  await action("Forward selected");
  for(const name of ["North","South"]) await page.locator("dialog button[data-chat]").filter({hasText:name}).click();
  await action("Review recipients");
  assert.equal(sends.length,3);
  await action("Send copies");
  await page.getByText(/Unconfirmed\. Check this chat/).waitFor();
  await page.screenshot({path:"test/artifacts/forward-retry"+suffix+".png"});
  await page.getByText(/bridge reported a failure/).waitFor();
  await action("Retry unconfirmed copies");
  await page.locator("dialog[open]").waitFor({state:"detached"});
  assert.deepEqual(sends.slice(3).map(s=>s.chat),["1","1","2","2","1","2"]);
  assert.notEqual(sends[4].transactionID,sends[7].transactionID);
  assert.equal(sends[6].transactionID,sends[8].transactionID);
  assert.equal(sends[7].attachment?.fileName,"map.txt");
  assert.deepEqual(destinations,mobile?["1","2"]:["1"]);
  assert.deepEqual(sends.slice(3).flatMap(s=>s.attachment?[s.attachment.uploadID]:[]),
    ["1",mobile?"2":"1","1",mobile?"2":"1"].map(target=>"mxc://messages.invalid/upload"+target));
  const reaction=page.waitForResponse("https://messages.invalid/react");
  await page.locator('article[data-id="$1"] .bubble p').dblclick();
  await reaction;
  assert.equal(operations[0].key,"❤️");
  await page.locator('article[data-id="$1"]').press("Space");
  await page.locator('article[data-id="$2"]').press("Space");
  await action("Delete selected");
  assert.equal(operations.length,1);
  await action("Delete for everyone");
  await page.locator("dialog blockquote.bad").waitFor();
  await action("Delete for everyone");
  await page.locator("dialog[open]").waitFor({state:"detached"});
  assert.deepEqual(operations.slice(1).map(o=>[o.message,o.confirm]),[["$1",true],["$2",true],["$2",true]]);
  await input.fill("Keep this draft");
  await submit();
  await page.getByText(/bridge reported a failure/).waitFor();
  assert.equal(await input.inputValue(),"Keep this draft");
  await submit();
  await page.locator("#outbox article").first().waitFor({state:"detached"});
  assert.notEqual(sends[9].transactionID,sends[10].transactionID);
  assert.deepEqual(errors,[]);
  writeFileSync("test/artifacts/sending"+suffix+".json",JSON.stringify(sends,null,2)+"\n");
});

for(const engine of [webkit, chromium]) test(engine.name()+" photo caption, queue, and slow media handoff",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({...devices["iPhone 13"],viewport:{width:390,height:740}});
  page.setDefaultTimeout(5000);
  const chat={id:"river",accountID:"wa",direct:true,title:"Mira",network:"WhatsApp"};
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const upload=Promise.withResolvers<void>(),echo=Promise.withResolvers<void>(),download=Promise.withResolvers<void>();
  let sent=false;
  await page.route(/^https:/,async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/chats") return route.fulfill({json:{items:[chat,{...chat,id:"other",title:"Sam"}]}});
    if(path==="/chat") return route.fulfill({json:{participants:{items:[]}}});
    if(path==="/messages"){
      if(sent) await echo.promise;
      const items=[{chatID:chat.id,id:"first",timestamp:new Date().toISOString(),text:"How was the lake?"}];
      const photo={chatID:chat.id,id:"second",timestamp:new Date().toISOString(),text:"Sunset",isSender:true,
        attachments:[{type:"image",mimeType:"image/jpeg",fileName:"lake.jpg"}]};
      return route.fulfill({json:{items:sent?[...items,photo]:items}});
    }
    if(path==="/upload") {
      await upload.promise;
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/upload"}});
    }
    if(path==="/send"){
      sent=true;
      return route.fulfill({json:{messageID:"second"}});
    }
    if(path==="/media"){
      await download.promise;
      return route.fulfill({path:"test/fixtures/lake.jpg",contentType:"image/jpeg"});
    }
    return route.abort();
  });
  const shot=(name:string)=>page.screenshot({path:"test/artifacts/"+engine.name()+"-photo-"+name+".png",scale:"css"});
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().tap();
  await page.getByText("How was the lake?").waitFor();
  const picker=page.locator("#file");
  for(const name of ["Camera","File"]) {
    await page.locator("#attach").dispatchEvent("contextmenu");
    const opened=page.waitForEvent("filechooser");
    await page.getByRole("button",{name,exact:true}).tap();
    const source=await opened;
    assert.equal(source.isMultiple(),name==="File");
    assert.equal(await picker.getAttribute("capture"),name==="Camera"?"environment":null);
    await source.setFiles([]);
  }
  await page.locator("#compose textarea").tap();
  const chooser=page.waitForEvent("filechooser");
  await page.locator("#attach").tap();
  assert(await page.locator("#attachment-choices").isHidden());
  const pending=await chooser;
  assert(await page.locator("#compose textarea").evaluate(el=>el===document.activeElement),"picker moved the keyboard");
  assert(pending.isMultiple());
  assert.equal(await picker.getAttribute("accept"),"image/*,video/*");
  await page.locator("#back").tap();
  await page.locator("#list .row").last().tap();
  await pending.setFiles("test/fixtures/lake.jpg");
  assert.equal(await page.locator("#attached img").count(),0,"photo leaked into another chat");
  await page.locator("#back").tap();
  await page.locator("#list .row").first().tap();
  const photo=page.locator("#attached img").first();
  await photo.evaluate(img=>(img as HTMLImageElement).decode());
  const src=await photo.getAttribute("src");
  await page.getByRole("button",{name:"Preview photo"}).tap();
  await page.getByRole("button",{name:"Close preview"}).tap();
  await picker.setInputFiles(["test/fixtures/contact2.png","test/fixtures/contact5.png"]);
  await page.getByRole("button",{name:"Move contact2.png earlier"}).tap();
  assert.equal(await page.locator("#attached img").nth(1).getAttribute("src"),src);
  assert.doesNotMatch(await page.locator("#attached").innerText(),/\.png|\.jpg/);
  await shot("strip");
  const tiles=page.locator("#attached .draft-open");
  for(const [width,height,visible] of [[390,740,386],[852,390,200]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(h=>{
      Object.defineProperty(visualViewport!,"height",{configurable:true,value:h});
      visualViewport!.dispatchEvent(new Event("resize"));
    },visible);
    await page.waitForFunction(h=>document.querySelector("main")!.clientHeight===h,visible);
    assert.ok(await tiles.nth(1).evaluate(n=>{
      const r=n.getBoundingClientRect();
      return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),"tile center must open the preview, never remove or move the attachment");
  }
  await page.evaluate(()=>{Reflect.deleteProperty(visualViewport!,"height");});
  await page.setViewportSize({width:390,height:740});
  await page.waitForFunction(()=>document.querySelector("main")!.clientHeight===740);
  await tiles.nth(1).tap();
  await page.keyboard.press("ArrowRight");
  await page.locator(".draft-inspection").getByText("3 / 3").waitFor();
  await page.getByRole("button",{name:"Previous photo"}).tap();
  assert.equal(await page.locator(".draft-inspection img").getAttribute("src"),src);
  await page.getByRole("button",{name:"Close preview"}).tap();
  await tiles.nth(1).press("Alt+ArrowLeft");
  assert.equal(await photo.getAttribute("src"),src);
  assert.ok(await tiles.first().evaluate(n=>document.activeElement===n));
  // Reordering can recreate images. Measure only after the new tiles have
  // decoded and WebKit has laid them out at their final widths.
  await page.locator("#attached img").evaluateAll(images=>Promise.all(images.map(image=>(image as HTMLImageElement).decode())));
  await tiles.first().waitFor({state:"visible"});
  const first=(await tiles.first().boundingBox())!,last=(await tiles.last().boundingBox())!;
  const x=first.x+first.width/2,y=first.y+first.height*.75;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(last.x+last.width/2,y,{steps:8});
  // Check the actual drop positions rather than a fixed phone width.
  await page.waitForFunction(({first,last})=>{
    const rows=document.querySelectorAll("#attached .draft-open");
    return Math.abs(rows[1].getBoundingClientRect().left-first)<2 &&
      Math.abs(rows[0].getBoundingClientRect().left-last)<2;
  },{first:first.x,last:last.x});
  await shot("drag");
  await page.mouse.up();
  assert.equal(await page.locator("#attached img").last().getAttribute("src"),src);
  assert.equal(await page.locator(".draft-inspection").count(),0);
  const touch=(name:string,clientX:number)=>tiles.last().dispatchEvent("pointer"+name,
    {pointerId:17,pointerType:"touch",isPrimary:true,clientX,clientY:y});
  await touch("down",last.x+last.width/2);
  await touch("move",x);
  await touch("cancel",x);
  assert.equal(await page.locator("#attached img").last().getAttribute("src"),src);
  await touch("down",last.x+last.width/2);
  await touch("move",x+(last.x-first.x)/2);
  await touch("up",x+(last.x-first.x)/2);
  assert.equal(await page.locator("#attached img").nth(1).getAttribute("src"),src);
  const remove=page.getByRole("button",{name:"Remove attachment"});
  await remove.last().tap();
  await remove.first().tap();
  const input=page.locator("#compose textarea");
  await input.fill("Sunset");
  assert.equal(await photo.getAttribute("src"),src);
  const frame=(await photo.boundingBox())!,tray=(await page.locator("#attached").boundingBox())!;
  assert.ok(frame.y>=tray.y && frame.y+frame.height<=tray.y+tray.height);
  assert.ok(Math.abs(frame.width/frame.height-16/9)<.02);
  await shot("caption");
  await page.locator("#send").tap();
  await page.locator("#outbox progress").waitFor();
  assert.equal(await page.locator("#outbox img").getAttribute("src"),src);
  await input.fill("Next draft");
  await shot("upload");
  upload.resolve();
  await page.locator("#outbox").getByLabel("Waiting for message sync").waitFor();
  echo.resolve();
  const local=page.locator("#history .local-echo");
  await local.waitFor();
  assert.equal(await local.getAttribute("src"),src);
  assert.equal(await page.locator("#outbox article").count(),0);
  await shot("echo");
  download.resolve();
  await local.waitFor({state:"detached"});
  await page.locator("#history .photo img").evaluate(img=>(img as HTMLImageElement).decode());
  assert.equal(await input.inputValue(),"Next draft");
  await picker.setInputFiles(Array.from({length:7},(_,i)=>"test/fixtures/contact"+(i%2?2:5)+".png"));
  const tail=await page.locator("#attached img").last().getAttribute("src");
  await tiles.last().scrollIntoViewIfNeeded();
  const end=(await tiles.last().boundingBox())!;
  await touch("down",end.x+end.width/2);
  await page.locator("#attached .lifted").waitFor();
  await touch("move",0);
  await page.waitForFunction(()=>document.getElementById("attached")!.scrollLeft<1);
  await touch("up",0);
  assert.equal(await photo.getAttribute("src"),tail);
  assert.equal(await input.inputValue(),"Next draft");
  assert.deepEqual(errors,[]);
});

for(const mobile of [false,true]) test("mixed inbox routes same-name chats, uploads and search to their account on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1150,height:780}});
  page.setDefaultTimeout(5000);
  const tap=mobile?"tap":"click";
  const telegram={network:"Telegram",accountID:"telegram"};
  const dm={...telegram,direct:true,title:"Alex",id:"!tg:messages.invalid",unreadCount:1};
  const wa={...dm,id:"!wa:messages.invalid",network:"WhatsApp",accountID:"whatsapp"};
  const tag={chatID:"team",id:"$tag",timestamp:new Date().toISOString(),text:"Are you in?",senderName:"Lee"};
  const team={...telegram,title:"Team",id:"team",direct:false,taggedMessage:tag,preview:tag};
  const channel={...team,id:"channel",title:"Channel",broadcast:true,isReadOnly:true};
  const group={...telegram,id:"group",title:"Updates",direct:false};
  const items=[wa,dm,team,channel,group];
  const errors:string[]=[], uploads:string[]=[], queries:string[]=[], opens:string[]=[];
  const sends:{chat:string;attachment:{uploadID:string}}[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/accounts") return route.fulfill({json:[
      {accountID:"whatsapp",bridge:{type:"WhatsApp"},status:"disconnected"},
      {accountID:"telegram",bridge:{type:"Telegram"},status:"connected"}
    ]});
    if(path==="/personal") return route.fulfill({json:{drafts:{},saved:[],pins:{}}});
    if(path==="/chats") return route.fulfill({json:{items}});
    if(path==="/privacy") return route.fulfill({json:{readReceipts:"all"}});
    if(path==="/upload") {
      uploads.push(decodeURIComponent(req.headers()["x-chat"]));
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/photo"}});
    }
    if(req.method()!=="POST") return route.abort();
    const data=req.postDataJSON();
    if(path==="/search" || path==="/browse") {
      queries.push(data.account);
      return route.fulfill({json:{items:[]}});
    }
    if(path==="/send") {
      sends.push(data);
      return route.fulfill({json:{messageID:"$sent"}});
    }
    if(path==="/messages" || path==="/context") {
      opens.push(data.chat);
      const items=[data.chat===team.id?tag:{...tag,id:"$1",chatID:data.chat,isSender:true,status:"accepted"}];
      if(sends.length) items.push({...tag,id:"$sent",chatID:data.chat,isSender:true,status:"sent"});
      return route.fulfill({json:{items}});
    }
    if(path==="/state" || path==="/presence" || path==="/readers") errors.push(path);
    return route.abort();
  });
  mkdirSync("test/artifacts",{recursive:true});
  await page.goto("https://messages.invalid/");
  const rows=page.locator("#list .row");
  await rows.nth(2).waitFor();
  const ids=()=>rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.chat));
  assert.deepEqual(await ids(),[wa.id,dm.id,team.id]);
  assert.equal(await rows.locator(".telegram").count(),2);
  await page.locator("aside .connection")[tap]();
  await page.locator("#networks > div").filter({hasText:"Telegram"}).getByText("Connected").waitFor();
  await page.locator("#networks > div").filter({hasText:"WhatsApp"}).getByText("Offline").waitFor();
  await page.getByRole("button",{name:"Close connection details"})[tap]();
  await page.locator("#profile")[tap]();
  const telegramAccount=page.locator("#accounts .account").filter({hasText:"Telegram"});
  await telegramAccount.getByText("connected",{exact:true}).waitFor();
  await page.screenshot({path:"test/artifacts/mixed-accounts-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await telegramAccount[tap]();
  await rows.nth(1).waitFor();
  assert.deepEqual(await ids(),[dm.id,team.id]);
  assert.equal(await page.locator("#list .offline").count(),0);
  await page.locator("aside input").fill("Alex");
  await page.waitForFunction(()=>!!document.querySelector("#list .row") && !document.querySelector(".searching"));
  await page.locator("#browse-all")[tap]();
  await page.locator("dialog.browse").getByText("No matches").waitFor();
  assert.deepEqual(queries,["telegram","telegram"]);
  await page.locator("dialog.browse").getByRole("button",{name:"Close"})[tap]();
  await page.locator("#clear-search")[tap]();
  await rows.first()[tap]();
  await page.locator('#identity .telegram').waitFor();
  await page.locator('#history .delivery[aria-label="Waiting for Telegram"]').waitFor();
  await page.locator("#file").setInputFiles("test/fixtures/contact2.png");
  await page.locator("#send")[tap]();
  await page.locator("#outbox article").first().waitFor({state:"detached"});
  assert.deepEqual(uploads,[dm.id]);
  assert.deepEqual(sends.map(s=>[s.chat,s.attachment.uploadID]),[[dm.id,"mxc://messages.invalid/photo"]]);
  assert.ok(opens.length && opens.every(id=>id===dm.id));
  assert.deepEqual(errors,[]);
});

for(const engine of [webkit,chromium]) for(const network of ["WhatsApp","Telegram"]) for(const length of [1,40])
test(engine.name()+" "+network+" one stable bubble through send and sync after "+length+" rows",async t=>{
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(devices["iPhone 13"]);
  page.setDefaultTimeout(5000);
  const chat={id:"river",accountID:network.toLowerCase(),direct:true,title:"Mira",network,unreadCount:1};
  const stateWrites:unknown[]=[];
  await page.addInitScript(()=>{
    window.EventSource=class extends EventSource {
      constructor(url:string|URL,options?:EventSourceInit) {
        super(url,options);
        document.addEventListener("simulateReads",e=>{
          this.dispatchEvent(new MessageEvent("reads",{data:(e as CustomEvent).detail}));
        });
      }
    };
  });
  const text="Friday works";
  const earlier=Array.from({length},(_,i)=>({chatID:chat.id,id:"$before"+i,text:"Earlier "+i,timestamp:new Date(Date.now()-50000+i).toISOString()}));
  const echoes:{id:string;chatID:string;transactionID:string;text:string;isSender:boolean;status:string;timestamp:string}[]=[];
  const gates=[Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  await page.route("**/*",async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/accounts") return route.fulfill({json:[{accountID:chat.accountID,bridge:{type:network},status:"connected"}]});
    if(path==="/chats") return route.fulfill({json:{items:[chat],activeChat:chat}});
    if(path==="/personal") return route.fulfill({json:{drafts:{},saved:[],pins:{}}});
    if(path==="/state") stateWrites.push(req.postDataJSON());
    if(path==="/send") {
      const {transactionID,chat:chatID,text}=req.postDataJSON();
      const i=echoes.length, id="$sent"+i;
      echoes.push({id,chatID,transactionID,text,isSender:true,status:"accepted",timestamp:new Date().toISOString()});
      await gates[i].promise;
      echoes[i].status="sent";
      return route.fulfill({json:{messageID:id}});
    }
    if(path==="/messages") return route.fulfill({json:{items:[...earlier,...echoes]}});
    return route.fulfill({json:{}});
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().tap();
  await page.locator('[data-id="$before0"]').waitFor();
  const samples:number[][][][]=[];
  // Two genuine sends have identical text. The first response wins the
  // race with sync, then catch-up echoes the second before its response.
  for(const i of [0,1]) {
    await page.locator("#compose textarea").fill(text);
    await page.evaluate(({text,i})=>{
      const frames:number[][][]=[];
      let raf=0;
      function sample(){
        const bubbles=[...document.querySelectorAll("#thread article .bubble")].filter(n=>n.textContent?.includes(text));
        if(frames.length || bubbles.length>i) frames.push(bubbles.map(b=>{
          const r=b.getBoundingClientRect();
          return [r.x,r.y,r.width,r.height];
        }));
        raf=requestAnimationFrame(sample);
      }
      Object.assign(window,{framesSeen:frames,stopSampling:()=>{cancelAnimationFrame(raf);return frames;}});
      sample();
    },{text,i});
    const send=page.waitForRequest("**/send");
    await page.getByRole("button",{name:"Send",exact:true}).tap();
    await send;
    await page.waitForFunction(()=>(window as any).framesSeen.length>=3);
    const row=page.locator('#history [data-id="$sent'+i+'"]');
    if(i===1) {
      await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
      await row.waitFor();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }
    gates[i].resolve();
    await row.locator(".delivery.sent").waitFor();
    await page.locator("#outbox article").waitFor({state:"detached"});
    samples.push(await page.evaluate(()=>new Promise<number[][][]>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve((window as any).stopSampling()))))));
  }
  // A peer reading our first message must not clear our own unread state,
  // mark the second one read, or leak a same-ID receipt across rooms.
  const reads=[{chat:"other",message:"$sent1",count:1},{chat:chat.id,message:"$sent0",count:1}];
  await page.evaluate(updates=>document.dispatchEvent(new CustomEvent("simulateReads",{detail:JSON.stringify(updates)})),reads);
  await page.locator('#history [data-id="$sent0"] .delivery.read[aria-label="Read"]').waitFor();
  await page.locator('#history [data-id="$sent1"] .delivery.sent[aria-label="Sent"]').waitFor();
  assert.equal(await page.locator("#list .row.unread").count(),1);
  assert.deepEqual(stateWrites,[],"only the adapter can automatically advance the read marker");
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/frames-"+chat.accountID+"-"+engine.name()+"-"+length+".json",JSON.stringify(samples));
  t.diagnostic(JSON.stringify(samples.map(frames=>[...new Set(frames.map(frame=>JSON.stringify(frame)))])));
  assert.deepEqual(echoes.map(e=>e.text),[text,text]);
  assert.equal(new Set(echoes.map(e=>e.transactionID)).size,2);
  for(const [i,frames] of samples.entries()) {
    assert.ok(frames.every(f=>f.length===i+1),"missing or duplicate bubble during handoff");
    assert.ok(frames.every(f=>f[i].every((v,k)=>Math.abs(v-frames[0][i][k])<=2)),"sent bubble moved or resized");
  }
});
