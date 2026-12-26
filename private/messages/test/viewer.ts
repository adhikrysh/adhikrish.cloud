import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,readFileSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";

for(const mobile of [false,true]) test("album, gestures, older media and voice queue on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1415,height:885}});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const items=["image","image","image","image","video","audio","audio"].map((type,i)=>({
    id:"$"+i,chatID:"ridge",timestamp:new Date(Date.UTC(2026,6,4,11,0,i)).toISOString(),
    senderName:"Alex",senderID:"a",text:i?"":"Earlier photo",
    attachments:[{type,fileName:"frame"+i,width:800,height:450,voice:type==="audio",duration:9000}]
  }));
  let clips=false;
  const videos=["note","square"].map((shape,i)=>({...items[4],id:shape,isSender:true,
    attachments:[{type:"video",fileName:shape+".mp4",width:192,height:192,duration:5000}]}));
  const chat={id:"ridge",network:"WhatsApp",accountID:"wa",title:"Alex",direct:true,preview:items.at(-1)};
  await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/media") {
      const name=url.searchParams.get("message");
      const i=Number(url.searchParams.get("message")?.slice(1));
      const bytes=readFileSync("test/fixtures/"+(name==="square" || name==="note"?name+".mp4":i<4?"lake.jpg":i===4?"dusk.mp4":"note.ogg"));
      const range=req.headers().range?.match(/^bytes=(\d+)-(\d*)$/);
      const from=Number(range?.[1] || 0),to=Math.min(bytes.length,range?.[2]?Number(range[2])+1:bytes.length);
      const headers:Record<string,string>={"accept-ranges":"bytes","content-length":String(to-from)};
      if(range) headers["content-range"]="bytes "+from+"-"+(to-1)+"/"+bytes.length;
      return route.fulfill({status:range?206:200,body:bytes.subarray(from,to),headers,
        contentType:name==="square" || name==="note"?"video/mp4":i<4?"image/jpeg":i===4?"video/mp4":"audio/ogg"});
    }
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}]});
    if(path==="/personal") return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/chats") return route.fulfill({json:{items:[chat]}});
    if(path==="/chat") return route.fulfill({json:chat});
    if(path==="/messages") return route.fulfill({json:{items:clips?videos:items.slice(1,6)}});
    if(path==="/browse") {
      const {after,before,kind}=req.postDataJSON();
      const found=items.filter(m=>m.attachments[0].voice===(kind==="voice") &&
        Date.parse(m.timestamp)>=(after??0) && Date.parse(m.timestamp)<(before??Infinity));
      return route.fulfill({json:{items:before?found.reverse():found}});
    }
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  await page.locator("#list .row").first().click();
  const album=page.locator(".album");
  await album.waitFor();
  assert.equal(await album.locator("article").count(),3);
  const header=(await page.locator("#thread > header").boundingBox())!;
  assert.equal(await page.locator("#thread > header").evaluate(n=>getComputedStyle(n).borderBottomWidth),"1px");
  const history=(await page.locator("#history").boundingBox())!;
  assert.equal(history.y,header.y+header.height,"history starts at the header divider");
  assert.equal(await page.locator("#identity strong").evaluate(n=>getComputedStyle(n).fontSize),"20px");
  if(mobile) {
    assert.equal(header.height,56);
    assert.equal((await page.locator("#identity .avatar").boundingBox())!.width,40);
    await page.setViewportSize({width:320,height:700});
    const title=page.locator("#identity strong");
    await title.evaluate(n=>{n.textContent="A very long conversation title for a narrow phone";});
    const name=(await title.boundingBox())!, search=(await page.locator("#actions button").boundingBox())!;
    assert.ok(name.x+name.width<=search.x && search.x+search.width<=320);
    await title.evaluate((n,text)=>{n.textContent=text;},chat.title);
    await page.setViewportSize(devices["iPhone 13"].viewport);
  }
  if(!mobile) {
    assert.ok(Math.abs((await page.locator("#thread").boundingBox())!.width-976)<1);
    assert.ok(header.height>=64 && header.height<=76);
    assert.equal((await page.locator("#identity .avatar").boundingBox())!.width,44);
  }
  assert.ok((await page.locator("#actions button").first().boundingBox())!.height>=44);
  mkdirSync("test/artifacts",{recursive:true});
  const shot=(name:string)=>page.screenshot({path:"test/artifacts/"+name+(mobile?"-phone":"-desktop")+".png",scale:"css"});
  await page.evaluate(()=>document.fonts.ready);
  await shot("album");
  if(!mobile) await page.locator("#thread > header").screenshot({path:"test/artifacts/conversation-header.png"});
  await album.locator(".photo").first().click();
  const viewer=page.locator("dialog.lightbox"),stage=viewer.locator(".stage");
  const action=(name:string)=>viewer.getByRole("button",{name,exact:true}).click();
  await action("Previous media");
  await viewer.getByText("Earlier photo").waitFor();
  await page.keyboard.press("ArrowRight");
  await viewer.locator('img[alt="frame1"]').waitFor();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".stage img")?.naturalWidth);
  await shot("fullscreen");
  await stage.click();
  await page.locator(".lightbox.quiet").waitFor();
  await stage.click();
  await page.locator(".lightbox.quiet").waitFor({state:"detached"});
  const {width,height}=page.viewportSize()!;
  await stage.dblclick({position:{x:width*.6,y:height/2}});
  const img=stage.locator("img");
  const detail=(await img.boundingBox())!;
  assert.ok(detail.width>=width*2 && detail.x < -width);
  await page.mouse.move(width/2,height/2);
  await page.mouse.down();
  await page.mouse.move(width/2+90,height/2,{steps:6});
  await page.mouse.up();
  assert.ok((await img.boundingBox())!.x>detail.x+80);
  await action("Zoom out");
  const pointer=(type:string,id:number,x:number,y:number)=>stage.dispatchEvent("pointer"+type,{pointerType:"touch",pointerId:id,clientX:x,clientY:y,bubbles:true});
  await pointer("down",20,100,300);
  await pointer("down",21,180,300);
  await pointer("move",21,300,300);
  await pointer("up",21,300,300);
  await pointer("up",20,100,300);
  assert.ok((await img.boundingBox())!.width>width*2);
  await action("Zoom out");
  await pointer("down",22,260,300);
  await pointer("up",22,60,300);
  await viewer.locator('img[alt="frame2"]').waitFor();
  await action("Next media");
  await action("Next media");
  await stage.locator("video[controls]").waitFor();
  await page.keyboard.press("Escape");
  await viewer.waitFor({state:"detached"});
  await album.locator(".photo").last().click();
  await pointer("down",23,100,300);
  await pointer("up",23,100,550);
  await viewer.waitFor({state:"detached"});
  await page.getByRole("button",{name:"Play audio",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("audio")!.currentTime>0);
  await page.locator("audio").evaluate((a:HTMLAudioElement)=>{a.currentTime=a.duration-.15;});
  await page.waitForFunction(()=>{
    const a=document.querySelector("audio")!;
    return new URL(a.src).searchParams.get("message")==="$6" && a.currentTime>0 && !a.paused;
  });
  await page.getByRole("button",{name:"Stop playback"}).click();
  clips=true;
  await page.reload();
  await page.locator("#list .row").first().click();
  const note=page.locator('[data-id="note"]'), square=page.locator('[data-id="square"]');
  await note.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector<HTMLVideoElement>('[data-id="note"] video')!.readyState>=2);
  await note.locator(".round-note").waitFor();
  assert.equal(await note.locator(".visual").evaluate(n=>getComputedStyle(n).borderRadius),"50%");
  await note.getByRole("button",{name:"Play video note"}).click();
  await page.waitForFunction(()=>document.querySelector<HTMLVideoElement>('[data-id="note"] video')!.currentTime>.05);
  assert.equal(await note.locator("video[controls]").count(),0);
  await note.getByRole("button",{name:"Pause video note"}).click();
  await note.getByRole("button",{name:"Play video note"}).waitFor();
  await shot("video-messages");
  await square.getByRole("button",{name:"Play video"}).click();
  await square.locator("video[controls]").waitFor();
  assert.notEqual(await square.locator(".visual").evaluate(n=>getComputedStyle(n).borderRadius),"50%");
  assert.deepEqual(errors,[]);
});
