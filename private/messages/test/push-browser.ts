import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdirSync} from "node:fs";
import {test} from "node:test";
import {chromium,devices,type Worker} from "playwright";
import * as webpush from "web-push";
import {assets,csp} from "../page.ts";

const token="1234567890abcdef".repeat(2);
const second="b".repeat(32);
const endpoint="https://push.invalid/synthetic";
const publicKey=webpush.generateVAPIDKeys().publicKey;

// A synthetic event has no OS user activation. Capture only the two activation-
// gated operations. The real worker chooses the path and exchanges the
// acknowledgement with the real client through a MessageChannel.
async function simulateClick(worker:Worker) {
  return worker.evaluate(async()=>{
    const scope=self as unknown as {
      registration:ServiceWorkerRegistration;
      clients: {openWindow:(url:string)=>Promise<void>};
      WindowClient:{prototype:{focus:()=>Promise<void>}};
    };
    const [notification]=await scope.registration.getNotifications();
    const result={path:"",focused:false};
    const windows=scope.WindowClient.prototype;
    const focus=windows.focus, open=scope.clients.openWindow;
    try {
      windows.focus=async()=>{result.focused=true;};
      scope.clients.openWindow=async path=>{result.path=path;};
      const pending:Promise<unknown>[]=[];
      self.dispatchEvent(Object.assign(new Event("notificationclick"),{
        notification,waitUntil:(task:Promise<unknown>)=>pending.push(task)
      }));
      await Promise.all(pending);
      return result;
    } finally {
      windows.focus=focus;
      scope.clients.openWindow=open;
    }
  });
}

test("closed-app push, exact jump, focused tab and notification settings",{timeout:40000},async t=>{
  // A real origin is needed for service worker script fetches.
  const calls:{path:string;data:any}[]=[];
  const messages=Array.from({length:64},(_,i)=>({
    id:"$"+i,chatID:"notes",text:"Private fixture "+i,timestamp:new Date(Date.now()-(64-i)*60000).toISOString()
  }));
  const chat={id:"notes",title:"Private conversation",accountID:"wa",direct:true,network:"WhatsApp",unreadCount:56,preview:messages.at(-1)};
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url!,"http://localhost").pathname;
    const asset=assets.get(path);
    if(asset) {
      res.writeHead(200,{"Content-Type":asset[1],"Content-Security-Policy":csp}).end(asset[0]);
      return;
    }
    if(path==="/events") {
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write(": live\n\n");
      return;
    }
    let raw="";
    for await(const chunk of req) raw+=chunk;
    const data=raw?JSON.parse(raw):{};
    calls.push({path,data});
    const replies:Record<string,unknown>={
      "/push/key":{publicKey},"/push/resolve":data.token===token?{chat:"notes",message:"$8"}:data.token===second?{chat:"notes",message:"$17"}:{},
      "/accounts":[{accountID:"wa",bridge:{type:"WhatsApp"},status:"connected"}],
      "/personal":{drafts:{},pins:{},saved:[]},"/chats":{items:[chat],activeChat:chat},
      "/chat":{...chat,participants:{items:[]}},"/messages":{items:messages.slice(55)},
      "/context":{items:messages.slice(0,34),newestCursor:"later"}
    };
    res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(replies[path]??{ok:true}));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const address=server.address();
  assert(address && typeof address!=="string");
  const origin="http://127.0.0.1:"+address.port;
  // Playwright's headless shell denies notifications even after grantPermissions.
  const browser=await chromium.launch({channel:"chromium"});
  t.after(()=>browser.close());
  const context=await browser.newContext({permissions:["notifications"]});
  context.setDefaultTimeout(6000);
  const errors:string[]=[];
  context.on("page",page=>page.on("pageerror",error=>errors.push(error.message)));
  await context.route("https://**/*",route=>route.abort());
  // Replace the vendor subscription transport only, avoiding any push provider.
  await context.addInitScript(({endpoint,publicKey})=>{
    const subscription={
      endpoint,options:{applicationServerKey:Uint8Array.from(atob(publicKey.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0)).buffer},
      toJSON:()=>({endpoint,expirationTime:null,keys:{p256dh:publicKey,auth:"AAECAwQFBgcICQoLDA0ODw"}}),
      unsubscribe:async()=>{localStorage.removeItem("fixture-subscribed");return true;}
    };
    Object.assign(PushManager.prototype,{
      getSubscription:async()=>localStorage.getItem("fixture-subscribed")?subscription:null,
      subscribe:async(options:PushSubscriptionOptionsInit)=>{
        if(!options.userVisibleOnly || !options.applicationServerKey) throw Error("missing push options");
        localStorage.setItem("fixture-subscribed","yes");
        return subscription;
      }
    });
  },{endpoint,publicKey});
  // Keep DevTools attached to an unrelated about:blank page when the app closes.
  const control=await context.newPage(), cdp=await context.newCDPSession(control);
  const registration=Promise.withResolvers<string>();
  cdp.on("ServiceWorker.workerRegistrationUpdated",({registrations})=>{
    for(const reg of registrations) if(!reg.isDeleted && reg.scopeURL===origin+"/") registration.resolve(reg.registrationId);
  });
  await cdp.send("ServiceWorker.enable");
  const page=await context.newPage();
  await page.goto(origin);
  await page.locator("#profile").click();
  const action=(name:string)=>page.getByRole("button",{name,exact:true});
  // Already permitted devices enroll without a second switch.
  await action("Disable notifications").waitFor();
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  const registrationId=await registration.promise;
  const worker=context.serviceWorkers()[0];
  assert.equal(worker.url(),origin+"/sw.js");
  const requests=(name:string)=>calls.filter(c=>c.path==="/push/"+name).map(c=>c.data);
  assert.equal(requests("subscribe")[0]?.subscription.endpoint,endpoint);
  mkdirSync("test/artifacts",{recursive:true});
  await page.screenshot({path:"test/artifacts/push-enabled.png"});
  await action("Test notification").click();
  await page.getByText(/Test queued\./).waitFor();
  await page.screenshot({path:"test/artifacts/push-test.png"});
  assert.deepEqual(requests("test"),[{endpoint}]);
  const subscriptionsBeforeClose=requests("subscribe").length;
  await page.close();
  assert.deepEqual(context.pages().map(p=>p.url()),["about:blank"]);
  async function deliver(data:object) {
    // Wait for Chromium to finish displaying before querying its notification
    // store. Polling during display can race the browser's cleanup of old rows.
    await worker.evaluate(()=>{
      const scope=self as unknown as {registration:ServiceWorkerRegistration;displayed:Promise<void>};
      const reg=scope.registration;
      const show=reg.showNotification.bind(reg);
      scope.displayed=new Promise<void>((resolve,reject)=>{
        reg.showNotification=(title,options)=>{
          reg.showNotification=show;
          const result=show(title,options);
          result.then(resolve,reject);
          return result;
        };
      });
    });
    await cdp.send("ServiceWorker.deliverPushMessage",{origin,registrationId,data:JSON.stringify(data)});
    return worker.evaluate(async()=>{
      const {registration}=self as unknown as {registration:ServiceWorkerRegistration};
      await (self as unknown as {displayed:Promise<void>}).displayed;
      for(let attempt=0;attempt<100;attempt++){
        const notices=await registration.getNotifications();
        if(notices.length) return notices.map(({title,body,tag,data})=>({title,body,tag,data}));
        await new Promise(resolve=>setTimeout(resolve,30));
      }
      throw Error("notification missing");
    });
  }
  assert.deepEqual(await deliver({token,title:"Alex",body:"Free for lunch?"}),[{title:"Alex",body:"Free for lunch?",tag:token,data:{token}}]);
  assert.equal(requests("resolve").length,0);
  const click=await simulateClick(worker);
  assert.deepEqual(click,{path:"/?notification="+token,focused:false});
  const reopened=await context.newPage();
  const refresh=reopened.waitForResponse(r=>r.url()===origin+"/push/subscribe");
  await reopened.goto(origin+click.path);
  const target=reopened.locator('article[data-id="$8"].match');
  await target.waitFor();
  assert.deepEqual(requests("resolve"),[{token}]);
  assert.equal(new URL(reopened.url()).search,"");
  await reopened.screenshot({path:"test/artifacts/push-target.png"});
  await refresh;
  assert.equal(requests("subscribe").length,subscriptionsBeforeClose+1);
  assert.deepEqual(await deliver({token:second,title:"Design",body:"Alex: Photo"}),[{title:"Design",body:"Alex: Photo",tag:second,data:{token:second}}]);
  assert.deepEqual(await simulateClick(worker),{path:"",focused:true});
  await reopened.locator('article[data-id="$17"].match').waitFor();
  assert.deepEqual(requests("resolve"),[{token},{token:second}]);
  await deliver({token:"e".repeat(32)});
  assert.deepEqual(await simulateClick(worker),{path:"",focused:true});
  await reopened.getByText(/notification expired/i).waitFor();
  assert.deepEqual(await deliver({test:true}),[{title:"Messages",body:"Priority notifications are on.",tag:"",data:{}}]);
  assert.deepEqual(await simulateClick(worker),{path:"",focused:true});
  assert.equal(requests("resolve").length,3);
  assert.equal(calls.filter(c=>c.path==="/state").length,0);
  assert(requests("view").some(v=>v.endpoint===endpoint && v.chat==="notes" && v.tab));
  await reopened.locator("#profile").click();
  await reopened.getByRole("button",{name:"Disable notifications"}).click();
  await reopened.getByRole("button",{name:"Enable notifications"}).waitFor();
  assert.deepEqual(requests("unsubscribe"),[{endpoint}]);
  assert(requests("view").some(v=>v.chat===null));
  assert.equal(await reopened.evaluate(()=>localStorage.getItem("fixture-subscribed")),null);
  assert.deepEqual(errors,[]);

  await reopened.reload();
  await reopened.locator("#profile").click();
  await reopened.getByRole("button",{name:"Enable notifications"}).waitFor();
  const first=await browser.newPage();
  await first.route("https://**/*",route=>route.abort());
  await first.addInitScript(()=>Object.defineProperty(Notification,"permission",{value:"default"}));
  await first.goto(origin);
  await first.getByText("Allow priority notifications").waitFor();
  await first.getByText("Not now").click();
  await first.reload();
  await first.locator("#list .row").first().waitFor();
  assert(await first.locator("#push-prompt").isHidden());
  const denied=await context.newPage();
  await denied.addInitScript(()=>Object.defineProperty(Notification,"permission",{value:"denied"}));
  await denied.goto(origin);
  await denied.locator("#profile").click();
  await denied.getByText(/Allow notifications in device or browser settings/).waitFor();
  assert(await denied.getByRole("button",{name:"Enable notifications"}).isDisabled());
  const phone=await browser.newPage(devices["iPhone 13"]);
  await phone.route("https://**/*",route=>route.abort());
  await phone.goto(origin);
  await phone.locator("#profile").click();
  await phone.getByText(/Add Messages to your Home Screen/).waitFor({timeout:5000});
  await phone.screenshot({path:"test/artifacts/push-iphone-guidance.png",scale:"css"});
  assert.equal(requests("subscribe").length,subscriptionsBeforeClose+1);
});
