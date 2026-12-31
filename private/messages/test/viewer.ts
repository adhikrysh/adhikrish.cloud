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
  let clips=false, unavailable=true;
  const voiceLookups:number[]=[],requestedMedia=new Set<string>();
  let olderAlbum=false, photoLookups=0;
  const videos=["note","square"].map((shape,i)=>({...items[4],id:shape,isSender:true,
    attachments:[{type:"video",fileName:shape+".mp4",width:192,height:192,duration:5000}]}));
  const earlierVoice={...items[5],id:"$7",timestamp:"2026-07-04T10:45:00Z"};
  const chat={id:"ridge",network:"WhatsApp",accountID:"wa",title:"Alex",direct:true,preview:items.at(-1)};
  await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path.endsWith(".woff2")) return route.fulfill({path:"../../public/site/assets/inter-latin-c940764593d0.woff2",headers:{"access-control-allow-origin":"*"}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/media") {
      const name=url.searchParams.get("message");
      if(name) requestedMedia.add(name);
      if(name==="$0" && unavailable) return route.fulfill({status:503});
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
    if(path==="/messages") return route.fulfill({json:{items:clips?videos:[earlierVoice,...items.slice(1,6)]}});
    if(path==="/browse") {
      const {after,before,kind}=req.postDataJSON();
      if(kind==="voice") {
        voiceLookups.push(after);
        await new Promise(done=>setTimeout(done,450));
      }
      if(olderAlbum && kind==="media" && before) {
        photoLookups++;
        await new Promise(done=>setTimeout(done,350));
        const older=[0,1,2,3].map(i=>({...items[0],id:"$-"+(i+1),text:"Past photo "+i,
          timestamp:"2026-07-04T10:10:00Z"}));
        return route.fulfill({json:{items:[items[1],...older]}});
      }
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
  await page.locator("#thread").evaluate(n=>Promise.allSettled(n.getAnimations().map(a=>a.finished)).then(()=>{}));
  assert.equal(await album.locator("article").count(),3);
  const tiles=await album.locator(".visual").evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect()));
  assert.ok(Math.abs(tiles[1].y-tiles[2].y)<1,"adjacent photos share a row");
  for(const tile of tiles) assert.ok(Math.abs(tile.width/tile.height-800/450)<.04,"preserve landscape framing");
  const header=(await page.locator("#thread > header").boundingBox())!;
  assert.equal(await page.locator("#thread > header").evaluate(n=>getComputedStyle(n).borderBottomWidth),"1px");
  const history=(await page.locator("#history").boundingBox())!;
  assert.equal(history.y,header.y+header.height,"history starts at the header divider");
  assert.equal(await page.locator("#identity strong").evaluate(n=>getComputedStyle(n).fontSize),mobile?"18px":"20px");
  if(mobile) {
    assert.equal(header.height,50);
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
  const pointer=(type:string,id:number,x:number,y:number)=>stage.dispatchEvent("pointer"+type,{pointerType:"touch",pointerId:id,clientX:x,clientY:y,bubbles:true});
  const rail=viewer.getByRole("group",{name:"Photos in this album"});
  await rail.waitFor();
  const last=rail.getByRole("button",{name:"Photo 3 of 3"});
  await last.locator("canvas").waitFor();
  await last.click();
  assert.equal(await last.getAttribute("aria-current"),"true");
  await stage.locator('img[alt="frame3"]').waitFor();
  await shot("album-picker");
  await rail.getByRole("button",{name:"Photo 1 of 3"}).click();
  await action("Previous media");
  assert.ok(await rail.isHidden());
  await viewer.getByText("Earlier photo").waitFor();
  await viewer.getByText("Preview unavailable").waitFor();
  unavailable=false;
  await action("Next media");
  await action("Previous media");
  await stage.locator('img[alt="frame0"]').waitFor();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".stage img")?.naturalWidth);
  // At the beginning the strip resists the pull and never shows a false neighbor.
  await page.emulateMedia({reducedMotion:"reduce"});
  await pointer("down",19,50,300);
  await pointer("move",19,250,300);
  const edge=(await stage.locator(".viewer-strip").boundingBox())!;
  assert.ok(edge.x>0 && edge.x<50);
  assert.equal(await stage.locator(".viewer-peek").count(),0);
  await pointer("up",19,250,300);
  assert.equal((await stage.locator(".viewer-strip").boundingBox())!.x,0);
  assert.equal(await stage.evaluate(n=>n.getAnimations({subtree:true}).length),0);
  await page.emulateMedia({reducedMotion:"no-preference"});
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
  await pointer("down",20,100,300);
  await pointer("down",21,180,300);
  await pointer("move",21,300,300);
  await pointer("up",21,300,300);
  await pointer("up",20,100,300);
  assert.ok((await img.boundingBox())!.width>width*2);
  await action("Zoom out");
  // Arrow keys pan a zoomed photo and navigate only once reset.
  await page.keyboard.press("=");
  const anchor=(await img.boundingBox())!;
  await page.keyboard.press("ArrowRight");
  assert.ok((await img.boundingBox())!.x<anchor.x);
  await page.keyboard.press("0");
  const settled=()=>page.locator(".lightbox.dragging").waitFor({state:"detached"});
  const strip=stage.locator(".viewer-strip");
  const dx=()=>strip.evaluate(n=>n.getBoundingClientRect().left);
  // Peek at another frame without committing. Its edge must touch this one.
  await pointer("down",25,width*.8,300);
  await pointer("move",25,width*.4,300);
  const adjacent=viewer.locator(".viewer-peek img");
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".viewer-peek img")?.naturalWidth);
  assert.equal(new URL((await adjacent.getAttribute("src"))!,"https://messages.invalid").searchParams.get("message"),"$2");
  assert.ok(Math.abs(await dx()+width*.4)<1);
  assert.ok(Math.abs((await adjacent.boundingBox())!.x-width*.6)<1);
  await shot("gallery-drag");
  await pointer("cancel",25,width*.4,300);
  await settled();
  assert.equal(await dx(),0);
  assert.equal(await adjacent.count(),0);
  // A short pull held still settles back. Moving the same distance in one
  // event loop turn in the vertical direction dismisses, tested below.
  await pointer("down",26,140,300);
  await pointer("move",26,140,348);
  assert.ok(await viewer.evaluate(n=>Number(getComputedStyle(n).opacity)<1));
  await page.waitForTimeout(120);
  await pointer("up",26,140,348);
  await settled();
  assert.equal(await viewer.evaluate(n=>getComputedStyle(n).opacity),"1");
  await pointer("down",22,260,300);
  await pointer("move",22,80,300);
  await pointer("up",22,60,300);
  await viewer.locator('img[alt="frame2"]').waitFor();
  await viewer.locator(".viewer-peek").waitFor({state:"detached"});
  assert.equal(await dx(),0);
  await action("Next media");
  await action("Next media");
  const fullscreenVideo=stage.locator("video[controls]");
  await fullscreenVideo.waitFor();
  await fullscreenVideo.evaluate((video:HTMLVideoElement)=>video.pause());
  await page.keyboard.press("Space");
  await page.waitForFunction(()=>!document.querySelector<HTMLVideoElement>(".stage video")!.paused);
  await page.keyboard.press("Space");
  await page.waitForFunction(()=>document.querySelector<HTMLVideoElement>(".stage video")!.paused);
  await page.keyboard.press("Escape");
  await viewer.waitFor({state:"detached"});
  await album.locator(".photo").last().evaluate(n=>n.scrollIntoView({block:"center"}));
  await album.locator(".photo").last().click();
  const photo=viewer.locator(".viewer-strip > img");
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".viewer-strip:not([aria-busy]) > img")?.naturalWidth);
  const direction=()=>photo.evaluate(n=>n.getAnimations().map(a=>a.effect?.getTiming().direction));
  assert.deepEqual(await direction(),["normal"]);
  await photo.evaluate(n=>Promise.all(n.getAnimations().map(a=>a.finished)).then(()=>{}));
  await action("Close");
  assert.deepEqual(await direction(),["reverse"]);
  await viewer.waitFor({state:"detached"});
  await page.emulateMedia({reducedMotion:"reduce"});
  await album.locator(".photo").last().click();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>(".viewer-strip:not([aria-busy]) > img")?.naturalWidth);
  assert.deepEqual(await direction(),[]);
  await action("Close");
  await viewer.waitFor({state:"detached"});
  await page.emulateMedia({reducedMotion:"no-preference"});
  await album.locator(".photo").last().click();
  // A short flick exceeds the velocity threshold even though its travel
  // is much smaller than the normal dismissal distance on both screens.
  await stage.evaluate(n=>{
    for(const [type,y] of [["down",300],["move",348],["up",348]] as const) {
      n.dispatchEvent(new PointerEvent("pointer"+type,{pointerType:"touch",pointerId:23,clientX:100,clientY:y,bubbles:true}));
    }
  });
  await viewer.waitFor({state:"detached"});
  // Swiping beyond loaded history should use the already returned page,
  // including the server's order for photos with identical timestamps.
  olderAlbum=true;
  await album.locator(".photo").first().click();
  await action("Previous media");
  await viewer.getByText("Past photo 0").waitFor();
  assert(!requestedMedia.has("$-4"),"only the immediate neighbor should preload");
  await action("Previous media");
  await viewer.getByText("Past photo 1").waitFor();
  await action("Previous media");
  await viewer.getByText("Past photo 2").waitFor();
  assert.equal(photoLookups,1);
  await action("Close");
  await viewer.waitFor({state:"detached"});
  // A visible next note needs neither a browse call nor a speculative download.
  await page.locator('[data-id="$7"]').getByRole("button",{name:"Play audio",exact:true}).click();
  await page.waitForFunction(()=>document.querySelector("audio")!.currentTime>0);
  assert.equal(voiceLookups.length,0);
  assert(!requestedMedia.has("$5"));
  const lookup=page.waitForResponse(res=>new URL(res.url()).pathname==="/browse" && res.request().postDataJSON().kind==="voice");
  await page.locator("audio").evaluate((a:HTMLAudioElement)=>{a.currentTime=a.duration-.15;});
  await page.waitForFunction(()=>{
    const a=document.querySelector("audio")!;
    return new URL(a.src).searchParams.get("message")==="$5" && a.currentTime>0 && !a.paused;
  });
  // The next note is off-screen. Its slow metadata lookup overlaps playback.
  await (await lookup).finished();
  assert.deepEqual(voiceLookups,[Date.parse(items[5].timestamp)]);
  assert(!requestedMedia.has("$6"));
  const writes=await page.locator('[data-id="$7"] .voice').evaluate(node=>{
    const observer=new MutationObserver(()=>{});
    observer.observe(node,{subtree:true,attributes:true,childList:true,characterData:true});
    const audio=document.querySelector("audio")!;
    for(let i=0;i<20;i++) audio.dispatchEvent(new Event("timeupdate"));
    const count=observer.takeRecords().length;
    observer.disconnect();
    return count;
  });
  assert.equal(writes,0,"playback updated a different voice note");
  await page.locator("audio").evaluate((a:HTMLAudioElement)=>{a.currentTime=a.duration-.15;});
  await page.waitForFunction(()=>{
    const a=document.querySelector("audio")!;
    return new URL(a.src).searchParams.get("message")==="$6" && a.currentTime>0 && !a.paused;
  });
  assert.equal(voiceLookups.filter(t=>t===Date.parse(items[5].timestamp)).length,1);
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
