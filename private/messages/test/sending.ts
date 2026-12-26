import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,writeFileSync} from "node:fs";
import {chromium} from "playwright";
import {assets,csp} from "../page.ts";

test("reply drafts, concurrent composition, ordered retries and partial forwarding",async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1100,height:750}});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const chats=["Field notes","North","South"].map((title,i)=>({id:String(i),title,direct:true,network:"WhatsApp",accountID:"whatsapp"}));
  const items=[
    {id:"$1",text:"Meet here",isSender:true,canEdit:true,canDelete:true},
    {id:"$2",attachments:[{type:"file",fileName:"map.txt",mimeType:"text/plain",size:3}],canDelete:true,isSender:true}
  ].map((m,i)=>({...m,chatID:"0",timestamp:new Date(Date.now()-10000+i).toISOString()}));
  const release=Promise.withResolvers<void>();
  let draft:{text:string;reply?:string}|null={text:"First",reply:"$1"};
  let uploads=0;
  const operations:{message:string;key?:string;confirm?:boolean}[]=[];
  const sends:{chat:string;transactionID:string;text:string;message?:string;attachment?:{fileName:string}}[]=[];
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
    if(path==="/messages" || path==="/context") return route.fulfill({json:{items}});
    if(path==="/attachment") return route.fulfill({body:"map",contentType:"text/plain"});
    if(path==="/upload") {
      uploads++;
      return route.fulfill({json:{uploadID:"mxc://messages.invalid/upload"}});
    }
    if(path==="/delete" || path==="/react") {
      operations.push(req.postDataJSON());
      return route.fulfill({json:{event_id:"$action"+operations.length}});
    }
    if(path==="/send") {
      sends.push(req.postDataJSON());
      if(sends.length===1) {await release.promise;return route.abort();}
      if(sends.length===7) return route.abort();
      return route.fulfill({json:{messageID:"$sent"+sends.length}});
    }
    return route.abort();
  });
  mkdirSync("test/artifacts",{recursive:true});
  await page.goto("https://messages.invalid/");
  const action=(name:string)=>page.getByRole("button",{name,exact:true}).click();
  await page.locator("#list .row").filter({hasText:"Field notes"}).click();
  const input=page.locator("#compose textarea");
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
  await input.press("Enter");
  await input.fill("Second");
  await input.press("Enter");
  await input.fill("Third");
  assert.equal(sends.length,1);
  release.resolve();
  await page.getByText(/Send unconfirmed/).waitFor();
  assert.equal(await input.inputValue(),"Third");
  await page.screenshot({path:"test/artifacts/ordered-retry.png"});
  await action("Retry");
  await page.locator("#outbox article").first().waitFor({state:"detached"});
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
  await page.screenshot({path:"test/artifacts/forward-retry.png"});
  await action("Retry unconfirmed copies");
  await page.locator("dialog[open]").waitFor({state:"detached"});
  assert.deepEqual(sends.slice(3).map(s=>s.chat),["1","1","2","2","2"]);
  assert.equal(sends[6].transactionID,sends[7].transactionID);
  assert.equal(sends[7].attachment?.fileName,"map.txt");
  assert.equal(uploads,1);
  const reaction=page.waitForResponse("https://messages.invalid/react");
  await page.locator('article[data-id="$1"] .bubble p').dblclick();
  await reaction;
  assert.equal(operations[0].key,"❤️");
  await page.locator('article[data-id="$1"]').press("Space");
  await page.locator('article[data-id="$2"]').press("Space");
  await action("Delete selected");
  assert.equal(operations.length,1);
  await action("Delete for everyone");
  await page.locator("dialog[open]").waitFor({state:"detached"});
  assert.deepEqual(operations.slice(1).map(o=>[o.message,o.confirm]),[["$1",true],["$2",true]]);
  assert.deepEqual(errors,[]);
  writeFileSync("test/artifacts/sending.json",JSON.stringify(sends,null,2)+"\n");
});
