import {createServer} from "node:http";
import {once} from "node:events";
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {chromium,webkit} from "playwright";
import {assets,csp} from "../page.ts";

for(const driver of [chromium,webkit]) test(driver.name()+" ordered drafts, cancelled upload, ambiguous send and voice recording gestures",{timeout:35000},async t=>{
  mkdirSync("test/artifacts",{recursive:true});
  const browser=await driver.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const artifact="test/artifacts/composer-"+driver.name();
  await page.addInitScript(()=>{
    MediaDevices.prototype.getUserMedia=async()=>{
      const context=new AudioContext();
      const oscillator=context.createOscillator(),dest=context.createMediaStreamDestination();
      oscillator.connect(dest);
      oscillator.start();
      return dest.stream;
    };
  });
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const uploads:string[]=[];
  const sends:{transactionID:string;text:string;attachment:{fileName:string;mimeType:string;size:number;duration?:number;voice?:boolean;waveform?:number[]}}[]=[];
  const echoes:string[]=[];
  const blocked=Promise.withResolvers<void>();
  const release=Promise.withResolvers<void>();
  const requested=new Set<string>();
  // Worklet module fetches bypass browser route interception.
  const server=createServer((req,res)=>{
    requested.add(req.url!);
    const asset=assets.get(req.url!);
    if(!asset) return res.writeHead(404).end();
    res.writeHead(200,{"Content-Type":asset[1],"Content-Security-Policy":csp}).end(asset[0]);
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const origin="http://127.0.0.1:"+address.port;
  await page.route(/^https?:/,async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==="/client.js") return route.fulfill({contentType:"text/javascript",body:`
      import {drafts,setupComposer,compose,composer,acknowledgeMessages} from "./composer.js";
      const chat={id:"test"};
      document.querySelector("#thread").hidden=compose.hidden=false;
      document.body.classList.add("open");
      drafts.set(chat.id,{text:"",reply:{id:"$quoted",chatID:chat.id,text:"Trip notes",timestamp:"2026-01-01"}});
      setupComposer({active:()=>chat,recent:()=>[
        {id:"$sticker",chatID:chat.id,attachments:[{type:"sticker",mimeType:"image/png"}]},
        {id:"$gif",chatID:chat.id,attachments:[{type:"image",mimeType:"image/gif"}]}
      ],accepted:async()=>{
        const log=document.querySelector("#history");
        const ids=await (await fetch("/messages")).json();
        for(const id of ids) {
          const row=document.createElement("article");
          row.dataset.id=id;
          log.append(row);
        }
        acknowledgeMessages(log);
      },
        quote:m=>Object.assign(document.createElement("blockquote"),{textContent:m.text}),
        jumpReply:m=>{document.body.dataset.jumped=m.id;}
      });
      composer();
    `});
    if(req.url().startsWith(origin+"/") && assets.has(path)) return route.continue();
    if(path==="/media") return route.fulfill({contentType:"image/png",body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")});
    if(path==="/personal") return route.fulfill({json:{}});
    if(path==="/upload") {
      uploads.push(req.headers()["x-filename"]);
      if(uploads.length===1) {
        blocked.resolve();
        await release.promise;
        return route.abort();
      }
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/"+uploads.length}});
    }
    if(path==="/messages") return route.fulfill({json:echoes.splice(0)});
    if(path==="/send") {
      sends.push(req.postDataJSON());
      if(sends.length===2) return route.abort();
      echoes.push("$"+sends.length);
      return route.fulfill({json:{messageID:"$"+sends.length}});
    }
    return route.abort();
  });
  await page.goto(origin);
  const action=(name:string)=>{
    const b=page.getByRole("button",{name,exact:true});
    return driver===webkit?b.press("Enter"):b.click();
  };
  const send=()=>action("Send");
  const accepted=async()=>{
    await page.waitForFunction(()=>!document.querySelector("textarea")!.disabled && !document.querySelector("#outbox article"));
    assert.equal(await page.locator("#receipt").textContent(),"");
  };
  await action("Go to original message");
  assert.equal(await page.locator("body").getAttribute("data-jumped"),"$quoted");
  await action("Cancel reply");
  await page.locator("#file").setInputFiles(["one","two"].map(name=>({name,mimeType:"text/plain",buffer:Buffer.from(name)})));
  const blocksUpdate=()=>page.evaluate(()=>!document.dispatchEvent(new Event("beforeappupdate",{cancelable:true})));
  assert.ok(await blocksUpdate(),"unsent files");
  await page.locator("textarea").fill("first caption");
  await page.evaluate(()=>{
    const data=(name:string)=>{const dt=new DataTransfer();dt.items.add(new File([name],name,{type:"text/plain"}));return dt;};
    document.querySelector("textarea")!.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data("three")}));
    document.querySelector("#thread")!.dispatchEvent(new DragEvent("drop",{dataTransfer:data("four")}));
  });
  await action("Move two earlier");
  assert.deepEqual(await page.locator("#attached small").allTextContents(),["two","one","three","four"]);
  await page.screenshot({path:artifact+"-queue.png"});
  await send();
  await blocked.promise;
  assert.equal(await page.locator("#outbox article").count(),4);
  assert.ok(await blocksUpdate(),"upload in progress");
  await action("Cancel upload");
  release.resolve();
  await page.getByText(/Upload cancelled/).waitFor();
  assert.equal(sends.length,0);
  await send();
  await page.getByText(/Send unconfirmed/).waitFor();
  assert.deepEqual(await page.locator("#attached small").allTextContents(),["one","three","four"]);
  await send();
  await accepted();
  assert.deepEqual(uploads,["two","two","one","three","four"]);
  assert.deepEqual(sends.map(s=>s.attachment.fileName),["two","one","one","three","four"]);
  assert.equal(sends[1].transactionID,sends[2].transactionID);
  assert.equal(new Set(sends.map(s=>s.transactionID)).size,4);
  assert.deepEqual(sends.map(s=>s.text),["first caption","","","",""]);
  async function record() {
    await action("Record voice message");
    await page.getByText("Recording 0:01").waitFor();
    await action("Stop recording");
    await page.locator("#attached audio").waitFor();
    await page.locator("#attached audio").evaluate(el=>(el as HTMLAudioElement).play());
    await page.waitForFunction(()=>document.querySelector<HTMLAudioElement>("#attached audio")!.currentTime>0);
  }
  assert.ok(!requested.has("/opus-wasm.js"));
  await record();
  assert.ok(requested.has("/opus-wasm.js"));
  await action("Discard recording");
  const microphone=page.getByRole("button",{name:"Record voice message"});
  const hold=async()=>{
    const box=await microphone.boundingBox();
    assert.ok(box);
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.getByText("Recording 0:00",{exact:true}).waitFor();
    return {x,y};
  };
  const cancel=await hold();
  await page.mouse.move(cancel.x-95,cancel.y,{steps:5});
  await page.mouse.up();
  await page.locator("#compose textarea").waitFor();
  assert.equal(await page.locator("#attached audio").count(),0);
  await hold();
  await page.getByText("Recording 0:01",{exact:true}).waitFor();
  await page.mouse.up();
  await page.locator("#attached audio").waitFor();
  await action("Discard recording");
  await page.setViewportSize({width:390,height:740});
  const lock=await hold();
  await page.mouse.move(lock.x,lock.y-90,{steps:5});
  await page.mouse.up();
  await page.getByText("Recording 0:01",{exact:true}).waitFor();
  assert.ok(await blocksUpdate(),"voice recording");
  await action("Pause recording");
  await page.getByText("Paused 0:01",{exact:true}).waitFor();
  await page.screenshot({path:artifact+"-paused.png"});
  // Wait longer than a clock tick. Neither metadata nor the encoded
  // recording should count the interval the microphone was paused.
  await page.waitForTimeout(1300);
  assert.equal(await page.locator(".record-hint").textContent(),"Paused 0:01");
  await action("Resume recording");
  await page.getByText("Recording 0:02",{exact:true}).waitFor();
  await action("Stop recording");
  await page.locator("#attached audio").waitFor();
  assert.equal(sends.length,5);
  await page.screenshot({path:artifact+"-audio.png"});
  assert.equal(uploads.length,5);
  await send();
  await accepted();
  const file=sends.at(-1)!.attachment;
  assert.ok(file.size>0 && file.duration!>=2000 && file.duration!<3000 && file.mimeType.startsWith("audio/"));
  assert.equal(file.voice,true);
  assert.equal(file.mimeType,"audio/ogg");
  assert.ok(Number.isInteger(file.duration));
  assert.ok(file.waveform?.length && file.waveform.length<=1024);
  assert.ok(file.waveform.every(sample=>Number.isInteger(sample) && sample>=0 && sample<=1024));
  assert.ok(file.waveform.some(sample=>sample>0));
  // A permission dialog can outlive the recording. A late stream must be
  // stopped immediately, with no preview or network send.
  await page.evaluate(()=>{
    const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async()=>{
      const stream=await original({audio:true});
      const [track]=stream.getAudioTracks();
      document.body.dataset.permission="waiting";
      await new Promise<void>(resolve=>document.addEventListener("grant",()=>resolve(),{once:true}));
      const report=()=>{
        if(track.readyState==="ended") document.body.dataset.permission="stopped";
        else requestAnimationFrame(report);
      };
      report();
      return stream;
    };
  });
  await action("Record voice message");
  await page.locator('body[data-permission="waiting"]').waitFor({state:"attached"});
  await action("Discard recording");
  await page.evaluate(()=>document.dispatchEvent(new Event("grant")));
  await page.locator('body[data-permission="stopped"]').waitFor({state:"attached"});
  assert.equal(await page.locator("#attached audio").count(),0);
  assert.equal(sends.length,6);
  await page.setViewportSize({width:320,height:640});
  const openSymbols=()=>action("Emoji, stickers and formatting");
  const input=page.locator("#compose textarea");
  await input.fill("Hi");
  await input.evaluate(n=>(n as HTMLTextAreaElement).setSelectionRange(0,2));
  await openSymbols();
  await action("Bold");
  assert.equal(await page.locator(".format-preview .style-Bold").textContent(),"Hi");
  await input.evaluate(n=>(n as HTMLTextAreaElement).setSelectionRange(2,2));
  await openSymbols();
  await page.screenshot({path:artifact+"-symbols.png"});
  assert.ok(await page.locator("#symbols").evaluate(n=>n.scrollWidth<=n.clientWidth && n.getBoundingClientRect().right<=320));
  await action("😀");
  await send();
  await accepted();
  assert.equal(sends.at(-1)?.text,"Hi😀");
  assert.deepEqual((sends.at(-1) as any).marks,[{from:0,to:2,style:"Bold"}]);
  for(const [tab,name,type] of [["Stickers","sticker","sticker"],["GIFs","GIF","gif"]]) {
    await openSymbols();
    await action(tab);
    await action("Attach "+name+" 1");
    await page.locator("#attached img").waitFor();
    await send();
    await accepted();
    assert.equal((sends.at(-1) as any).attachment.type,type);
  }
  assert.deepEqual(errors,[]);
  writeFileSync(artifact+".json",JSON.stringify({uploads,sends},null,2)+"\n");
});
