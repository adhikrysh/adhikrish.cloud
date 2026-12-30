import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync} from "node:fs";
import {chromium,webkit,devices} from "playwright";
import {assets,csp} from "../page.ts";
import type {Message} from "../ui.ts";

for(const mobile of [false,true]) test("group speakers and reply context on "+(mobile?"phone":"desktop"),async t=>{
  const browser=await (mobile?webkit:chromium).launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(mobile?devices["iPhone 13"]:{viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  const group={id:"club",title:"Sunday rides",network:"WhatsApp",accountID:"wa",direct:false,isPinned:true};
  const m=(i:number,id:string,name:string,text:string):Message=>({id:"$"+i,chatID:group.id,
    timestamp:new Date(Date.UTC(2026,5,2,10,0,i*10)).toISOString(),senderID:id,senderName:name,text});
  const parent=m(-1,"a","Mina Patel","Meet at the fountain?");
  const items:Message[]=[
    ...Array.from({length:36},(_,i)=>m(i,"e","Leo Park","Route note "+i)),
    {...m(36,"a","Mina Patel","I can bring the pump."),senderAvatar:"photo"},
    {...m(37,"a","Mina Patel","And a spare tube."),senderAvatar:"photo"},
    {...m(38,"b","Alex","I’ll bring water."),senderAvatar:"missing"},
    m(39,"c","Alex","Great, see you there!"),
    {...m(40,"d","Jo Nguyen","Yes, at nine."),linkedMessageID:parent.id,replyPreview:parent},
    {...m(41,"me","You","See you at nine"),isSender:true,status:"sent"},
    {...m(42,"a","Mina Patel","Here’s the route."),senderAvatar:"photo",linkedMessageID:"$40"},
  ];
  let sender="";
  await page.route("**/*",async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    const asset=assets.get(path);
    if(asset) return route.fulfill({body:asset[0],contentType:asset[1],headers:{"Content-Security-Policy":csp}});
    if(path==="/events") return route.fulfill({status:204});
    if(path==="/avatar") return url.searchParams.get("version")==="photo"?route.fulfill({path:"test/fixtures/contact0.png"}):route.fulfill({status:404});
    if(path==="/accounts") return route.fulfill({json:[{accountID:"wa",status:"connected",bridge:{type:"WhatsApp"}}]});
    if(path==="/personal") return route.fulfill({json:{drafts:{},pins:{},saved:[]}});
    if(path==="/chats") return route.fulfill({json:{items:[group]}});
    if(path==="/chat") return route.fulfill({json:group});
    if(path==="/messages") return route.fulfill({json:{items}});
    if(path==="/context") return route.fulfill({json:{items:[parent,...items.slice(0,8)]}});
    if(path==="/browse") {
      sender=req.postDataJSON().sender;
      return route.fulfill({json:{items:items.filter(m=>m.senderID===sender)}});
    }
    return route.abort();
  });
  await page.goto("https://messages.invalid/");
  await page.locator('[data-view="all"]').click();
  const click=mobile?"tap":"click";
  await page.locator("#list .row").first()[click]();
  const row=(i:number)=>page.locator('article[data-id="$'+i+'"]');
  await row(42).waitFor();
  await page.waitForFunction(()=>document.querySelector<HTMLImageElement>('[data-id="$42"] .portrait img')?.naturalWidth);
  assert.equal(await row(37).locator(".speaker-name:visible").count(),0);
  assert.equal(await row(41).locator(".speaker-rail").count(),0);
  assert.equal(await row(38).locator(".portrait").innerText(),"A");
  assert.notEqual(await row(38).locator(".speaker-name").innerText(),await row(39).locator(".speaker-name").innerText());
  assert.equal(await row(40).locator("blockquote b").innerText(),parent.senderName);
  assert.equal(await row(40).locator("blockquote span").innerText(),parent.text);
  const history=page.locator("#history");
  assert.ok(await history.evaluate(n=>n.scrollWidth<=n.clientWidth));
  mkdirSync("test/artifacts",{recursive:true});
  await page.screenshot({path:"test/artifacts/speakers-"+(mobile?"phone":"desktop")+".png",scale:"css"});
  await row(38).locator(".speaker-rail button")[click]();
  await page.getByRole("button",{name:"Messages from this sender"})[click]();
  await page.locator("dialog.browse .matches .row").first().waitFor();
  assert.equal(sender,"b");
  await page.locator("dialog.browse").getByRole("button",{name:"Close",exact:true})[click]();
  await row(42).locator("blockquote")[click]();
  await row(40).locator("blockquote")[click]();
  await row(-1).waitFor();
  const back=page.getByRole("button",{name:"Back to previous position"});
  await back[click]();
  await row(40).waitFor();
  await back[click]();
  await back.waitFor({state:"hidden"});
  await row(15).evaluate(n=>n.scrollIntoView({block:"center"}));
  const face=(await row(0).locator(".portrait").boundingBox())!,box=(await history.boundingBox())!;
  assert.ok(face.y>=box.y && face.y+face.height<=box.y+box.height+1);
  assert.deepEqual(errors,[]);
});
