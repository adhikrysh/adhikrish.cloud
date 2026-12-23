import {createServer} from "node:http";
import {once} from "node:events";
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync} from "node:fs";
import {chromium,webkit} from "playwright";
import {assets,csp} from "../page.ts";

for(const driver of [chromium,webkit]) test(driver.name()+" ordered drafts, cancelled upload, ambiguous send and voice preview",{timeout:25000},async t=>{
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
      import {drafts,setupComposer,compose,composer} from "./composer.js";
      const chat={id:"test"};
      document.querySelector("#thread").hidden=compose.hidden=false;
      document.body.classList.add("open");
      drafts.set(chat.id,{text:""});
      setupComposer({active:()=>chat,accepted:()=>{}});
      composer();
    `});
    if(req.url().startsWith(origin+"/") && assets.has(path)) return route.continue();
    if(path==="/upload") {
      uploads.push(req.headers()["x-filename"]);
      if(uploads.length===1) {
        blocked.resolve();
        await release.promise;
        return route.abort();
      }
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/"+uploads.length}});
    }
    if(path==="/send") {
      sends.push(req.postDataJSON());
      if(sends.length===2) return route.abort();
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
  await page.locator("#file").setInputFiles(["one","two"].map(name=>({name,mimeType:"text/plain",buffer:Buffer.from(name)})));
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
  await record();
  await page.screenshot({path:artifact+"-audio.png"});
  assert.equal(uploads.length,5);
  await send();
  await accepted();
  const file=sends.at(-1)!.attachment;
  assert.ok(file.size>0 && file.duration!>=1000 && file.mimeType.startsWith("audio/"));
  assert.equal(file.voice,true);
  assert.equal(file.mimeType,"audio/ogg");
  assert.ok(Number.isInteger(file.duration));
  assert.ok(file.waveform?.length && file.waveform.length<=1024);
  assert.ok(file.waveform.every(sample=>Number.isInteger(sample) && sample>=0 && sample<=1024));
  assert.ok(file.waveform.some(sample=>sample>0));
  assert.deepEqual(errors,[]);
  writeFileSync(artifact+".json",JSON.stringify({uploads,sends},null,2)+"\n");
});
