import {button,el} from "./ui.ts";
import {requestJSON as call} from "./connection.ts";

const preference="priority-push";
const ios=/iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform==="MacIntel" && navigator.maxTouchPoints>1);
const homeScreen=matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & {standalone?:boolean}).standalone;
const supported="serviceWorker" in navigator && "Notification" in window && "PushManager" in window;
function preferenceValue() {
  try {return localStorage.getItem(preference);} catch {return null;}
}
function optedIn() {return preferenceValue()==="on";}
export function pushActive() {return !!endpoint && Notification.permission==="granted";}
const promptRow=el("div");
promptRow.id="push-prompt";
const allow=button("Allow priority notifications",()=>void run("enable"));
promptRow.append(allow,button("Not now",()=>{
  localStorage.setItem(preference,"off");
  render();
}));

export const pushSettings=el("section");
pushSettings.id="push-settings";
const title=el("span","Priority notifications");
const status=el("small");
status.id="push-status";
status.setAttribute("role","status");
const toggle=button("",()=>void run(optedIn()?"disable":"enable"));
const test=button("Test notification",()=>void run("test"));
pushSettings.append(title,toggle,status,test);

let busy=false,expired=false,endpoint="",room:string|null=null,reported:string|null=null;
const tab=crypto.randomUUID();
let heartbeat=0;
export function viewing(chat:string|null) {
  room=chat;
  report();
}
function report(leaving=false) {
  clearTimeout(heartbeat);
  const chat=document.hidden || leaving?null:room;
  if(!endpoint || expired || (!chat && !reported)) return;
  reported=chat;
  void call("push/view",{endpoint,chat,tab}).catch(()=>{ /* View leases expire server-side. */ });
  if(chat) heartbeat=window.setTimeout(()=>report(),30000);
}

function render(note="") {
  const on=optedIn();
  const install=ios && !homeScreen;
  const denied=supported && Notification.permission==="denied";
  promptRow.hidden=install || !supported || Notification.permission!=="default" || preferenceValue()!==null;
  allow.disabled=busy;
  allow.textContent=busy?"Connecting…":"Allow priority notifications";
  toggle.textContent=on?"Disable":"Enable";
  toggle.setAttribute("aria-label",toggle.textContent+" notifications");
  toggle.hidden=install || !supported;
  toggle.disabled=busy || (!on && denied);
  test.hidden=!on || !supported || install || denied;
  test.disabled=busy;
  status.textContent=install?"Add Messages to your Home Screen, then open it there.":
    !supported?"Push notifications are unavailable in this browser.":
    denied?"Allow notifications in device or browser settings, then reopen Messages.":
    note || (on?"On for this device.":"Shows sender and message previews.");
}
render();

async function connect() {
  const {publicKey}=await call<{publicKey:string}>("push/key");
  const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
  await navigator.serviceWorker.register("/sw.js",{scope:"/",updateViaCache:"none"});
  const {pushManager}=await navigator.serviceWorker.ready;
  let subscription=await pushManager.getSubscription();
  const key=subscription?.options?.applicationServerKey;
  if(subscription && key && (key.byteLength!==bytes.length || new Uint8Array(key).some((b,i)=>b!==bytes[i]))) {
    await subscription.unsubscribe();
    subscription=null;
  }
  const current=subscription ?? await pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  try {
    await call("push/subscribe",{subscription:current.toJSON()});
    if(!optedIn()) localStorage.setItem(preference,"on");
  } catch(error) {
    if(!subscription) await current.unsubscribe();
    throw error;
  }
  if(expired) return;
  endpoint=current.endpoint;
  report();
}

async function disable() {
  report(true);
  endpoint="";
  const registration=await navigator.serviceWorker.getRegistration("/");
  const subscription=await registration?.pushManager.getSubscription();
  if(subscription) {
    await call("push/unsubscribe",{endpoint:subscription.endpoint});
    await subscription.unsubscribe();
  }
  localStorage.setItem(preference,"off");
}
type Action="enable"|"disable"|"refresh"|"test";
async function run(action:Action) {
  if(busy || expired || !supported || (ios && !homeScreen)) return;
  busy=true;
  render(action==="test"?"Queuing test…":action==="disable"?"Disabling…":"Connecting…");
  let note="";
  try {
    if(action==="disable") await disable();
    else {
      // Safari requires a user gesture. Background refresh never asks permission.
      if(action==="enable" && Notification.permission==="default") await Notification.requestPermission();
      if(Notification.permission!=="granted") {
        note="Notification permission wasn’t granted.";
        return;
      }
      await connect();
      if(action==="test") {
        const result=await call<{ok:boolean}>("push/test",{endpoint});
        if(!result.ok) throw Error();
        note="Test queued. Lock your screen now. Expect an alert in about 12 seconds.";
      }
    }
  } catch {
    note=action==="disable"?"Couldn’t disable. Reconnect and try again.":
      action==="test"?"Test failed. Try again to reconnect.":
      optedIn()?"Couldn’t reconnect. Try a test notification.":"Couldn’t enable. Try again.";
  } finally {
    busy=false;
    render(note);
  }
}

type Destination={chat?:string;message?:string};
export function setupPush(open:(target:Required<Destination>)=>Promise<void>,notice:(message:string)=>void) {
  document.getElementById("list")?.before(promptRow);
  let request=0;
  async function resolve(token:string) {
    if(expired) return;
    if(typeof token!=="string" || !/^[a-f0-9]{32}$/.test(token)) {
      const url=new URL(location.href);
      url.searchParams.delete("notification");
      history.replaceState(history.state,"",url);
      notice("Notification expired");
      return;
    }
    const version=++request;
    // Keep the opaque token through an Access login, never a room or message ID.
    const url=new URL(location.href);
    url.searchParams.set("notification",token);
    history.replaceState(history.state,"",url);
    try {
      const destination=await call<Destination>("push/resolve",{token});
      if(expired || version!==request) return;
      url.searchParams.delete("notification");
      history.replaceState(history.state,"",url);
      if(destination.chat && destination.message) await open({chat:destination.chat,message:destination.message});
      else notice("Notification expired");
    } catch {
      if(expired || version!==request) return;
      url.searchParams.set("notification",token);
      history.replaceState(history.state,"",url);
      notice("Couldn’t open notification. Reload to retry.");
    }
  }
  navigator.serviceWorker?.addEventListener("message",event=>{
    if(expired || event.origin!==location.origin || event.data?.type!=="notification") return;
    event.ports[0]?.postMessage({handled:true});
    void resolve(event.data.token);
  });
  const token=new URL(location.href).searchParams.get("notification");
  if(token) void resolve(token);
  function refresh() {
    if(!document.hidden && preferenceValue()!=="off" && supported && Notification.permission==="granted") void run("refresh");
  }
  document.addEventListener("sessionexpired",()=>{expired=true;endpoint="";clearTimeout(heartbeat);});
  document.addEventListener("visibilitychange",()=>{report();if(!endpoint) refresh();});
  window.addEventListener("online",refresh);
  window.addEventListener("pagehide",()=>report(true));
  window.addEventListener("pageshow",e=>{if(e.persisted) refresh();});
  window.addEventListener("storage",e=>{
    if(e.key!==preference) return;
    if(!optedIn()) {endpoint="";clearTimeout(heartbeat);}
    else refresh();
    render();
  });
  refresh();
}
