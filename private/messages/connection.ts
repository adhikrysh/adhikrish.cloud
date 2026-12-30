import {get,type Message} from "./ui.ts";

// This tab only. No message bodies, chat names or stored measurements.
const panel=get("#diagnostics"), buttons=document.querySelectorAll<HTMLButtonElement>(".connection");
let first:number|undefined, opened:number|undefined, request:number|undefined, processing:number|undefined;
let headers:number|undefined;
let confirmed:number|undefined, lastSync:number|undefined, failed=0, unknown=0;
let whatsapp="Checking", stream="Connecting", problem="", problemRoute="";
const recentSends=new Set<string>();
// The event stream can beat the HTTP response that identifies our send.
const earlyFailures=new Set<string>();
let sending=0, inboxVersion=0;
const ms=(n?:number)=>n===undefined?"—":n<1 && n>0?"<1 ms":Math.round(n)+" ms";

function render() {
  // A single send or history error belongs to that operation, not the connection.
  const state=!navigator.onLine?"Offline":whatsapp==="Disconnected"?"WhatsApp offline":
    problemRoute==="chats"?"Inbox unavailable":stream!=="Live"?stream:whatsapp;
  for(const b of buttons) {
    b.classList.toggle("fault",["Offline","WhatsApp offline","Inbox unavailable","Reconnecting"].includes(state));
    b.textContent=state;
    b.title=state+" · Inbox latency "+ms(request);
  }
  if(!panel.matches(":popover-open")) return;
  get("#network-state").textContent=whatsapp;
  get("#network-state").className=whatsapp==="Connected"?"good":whatsapp==="Disconnected"?"bad":"";
  get("#connection-note").textContent=!navigator.onLine?"Device offline":problem || (stream==="Reconnecting"?"Reconnecting to live updates…":"");
  get("#latency-value").textContent=ms(request);
  const age=lastSync===undefined?undefined:Math.floor((performance.now()-lastSync)/1000);
  get("#sync-age").textContent=age===undefined?"Awaiting inbox":age<2?"Inbox refreshed just now":
    "Inbox refreshed "+(age<60?age+"s":age<3600?Math.floor(age/60)+"m":Math.floor(age/3600)+"h")+" ago";
  const split=get("#latency-split");
  split.hidden=processing===undefined || request===undefined || processing>request;
  if(!split.hidden) {
    get("#node-time").textContent=ms(Math.round(processing!));
    const outside=Math.round(request!)-Math.round(processing!);
    get("#outside-time").textContent=ms(outside);
  }
  // Split only the time outside the node. Fetch resolves at response headers.
  const known=!split.hidden && headers!==undefined && headers>=processing!;
  get("#header-time").textContent=known?ms(Math.round(headers!)-Math.round(processing!)):"—";
  get("#body-time").textContent=known?ms(Math.round(request!)-Math.round(headers!)):"—";
  get("#stream-state").textContent=stream;
  get("#first-load").textContent=ms(first);
  get("#chat-time").textContent=ms(opened);
  get("#send-time").textContent=ms(confirmed);
  get("#pending-count").textContent=String(sending);
  get("#unknown-count").textContent=String(unknown);
  get("#failed-count").textContent=String(failed);
  get("#failed-count").classList.toggle("bad",failed>0);
}
let timer=0;
panel.addEventListener("toggle",()=>{
  clearInterval(timer);
  if(!panel.matches(":popover-open")) get<HTMLDetailsElement>("#diagnostics details").open=false;
  if(panel.matches(":popover-open")) {render();timer=window.setInterval(render,1000);}
});
window.addEventListener("online",render);
window.addEventListener("offline",render);
export function listShown() { first??=performance.now();render(); }
export function chatShown(start:number) {opened=performance.now()-start;render();}
export function syncing() {stream="Syncing";render();}
export function live(open:boolean) {stream=open?"Live":"Reconnecting";render();}
export function observe(id:string,status:Message["status"]) {
  if(status!=="failed") return;
  if(recentSends.delete(id)) {failed++;render();}
  else if(sending && earlyFailures.size<100) earlyFailures.add(id);
}

export class Rejected extends Error {
  constructor(){ super("The WhatsApp bridge reported a failure."); }
}
export class SendError extends Error {}

export async function requestJSON<T>(route:string,data:object={}):Promise<T> {
  const start=performance.now(), send=route==="send";
  const version=route==="chats"?++inboxVersion:undefined;
  if(send){sending++;render();}
  let response:Response|undefined;
  try {
    response=await fetch("/"+route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),redirect:"error",keepalive:(route==="personal" && "field" in data && data.field==="draft") || (route==="push/view" && "chat" in data && data.chat===null)});
    const received=performance.now();
    if(response.status===401 || response.status===403) document.dispatchEvent(new Event("authexpired"));
    if(response.status===409 && (await response.json()).errcode==="SEND_FAILED") throw new Rejected();
    if(!response.ok) throw Error("unavailable");
    const result=await response.json();
    if(version!==undefined && version!==inboxVersion) return result;
    if(route==="chats") {
      const duration=response.headers.get("Server-Timing")?.match(/node;dur=([\d.]+)/);
      processing=duration?Number(duration[1]):undefined;
      lastSync=performance.now();
      request=lastSync-start;
      headers=received-start;
    }
    if(route===problemRoute) problem=problemRoute="";
    if(route==="accounts") whatsapp=result[0]?.status==="connected"?"Connected":result[0]?.status==="disconnected"?"Disconnected":"Unknown";
    if(send && !result.messageID) throw Error("No acknowledgement");
    if(send) {
      if(earlyFailures.delete(result.messageID)) throw new Rejected();
      confirmed=performance.now()-start;
      if(recentSends.size>=100) recentSends.delete(recentSends.values().next().value!);
      recentSends.add(result.messageID);
    }
    if(route==="messages"||route==="context") for(const m of result.items) if(m.isSender) observe(m.id,m.status);
    return result;
  } catch(error) {
    if(version!==undefined && version!==inboxVersion) throw error;
    if(error instanceof Rejected) {if(send) failed++;throw error;}
    if(send) unknown++;
    if(route==="accounts") whatsapp="Unknown";
    if(route==="chats" || route==="accounts" || route==="messages" || send) {
      problemRoute=route;
      problem=!navigator.onLine?"Device offline.":response?.headers.get("Server-Timing")?.includes("node;")?
        "The internal node received the request but couldn’t complete it.":"No confirmed response from the internal node. Check your connection and sign-in.";
    }
    if(send) throw new SendError(problem);
    throw error;
  } finally {
    if(send && --sending===0) earlyFailures.clear();
    render();
  }
}
