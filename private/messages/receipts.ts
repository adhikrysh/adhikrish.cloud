import {button,clock,date,el,today,type Chat,type Message} from "./ui.ts";
import {call,sendFailure,showReaders} from "./actions.ts";

// Read updates can beat an in-flight page. Keep a bounded set of counts,
// never names or bodies, and merge them when that page arrives.
const counts=new Map<string,number>();
const key=(room:string,id:string)=>JSON.stringify([room,id]);
document.addEventListener("sessionexpired",()=>counts.clear());

export function mergeReads(m:Message) {
  if(!m.isSender) return;
  const previous=counts.get(key(m.chatID,m.id));
  if(previous && previous>(m.readCount ?? 0)) m.readCount=previous;
}
type Update={chat:string;message:string;count:number};
export function readUpdates(updates:Update[],chat:Chat|undefined,messages:Message[],log:HTMLElement) {
  const changed=new Set<string>();
  for(const {chat:room,message,count} of updates) {
    if(!Number.isSafeInteger(count) || count<=0) continue;
    const k=key(room,message);
    if((counts.get(k) ?? 0)>=count) continue;
    counts.set(k,count);
    if(counts.size>2000) counts.delete(counts.keys().next().value!);
    if(room===chat?.id) changed.add(message);
  }
  if(!changed.size) return;
  const visible=new Map(messages.filter(m=>m.isSender && changed.has(m.id)).map(m=>[m.id,m]));
  if(!visible.size) return;
  for(const row of log.querySelectorAll<HTMLElement>("article[data-id]")) {
    const m=visible.get(row.dataset.id!);
    if(m) delivery(row,m,chat);
  }
}

// Only the status inside the timestamp changes. Keep media elements attached.
export function delivery(item:HTMLElement,m:Message,chat?:Chat) {
  const direct=chat?.direct, network=chat?.network || "the messaging app";
  if(!m.isSender) return;
  mergeReads(m);
  const readCount=m.readCount || 0;
  const status=readCount && direct?"read":m.status;
  const state=[status,readCount,direct].join("/");
  if(item.dataset.delivery===state && status!=="failed") return;
  item.dataset.delivery=state;
  item.querySelector(".send-failed")?.remove();
  const time=item.querySelector(".bubble > p > time")!;
  time.querySelector(".delivery,.readers")?.remove();
  if(m.callType) return;
  if(readCount && direct===false && network==="WhatsApp") {
    const readers=button("Read by "+readCount,()=>showReaders(m));
    readers.className="readers";
    readers.setAttribute("aria-haspopup","dialog");
    time.append(readers);
  } else if(status==="failed") {
    const warning=button("!",()=>sendFailure(m,network));
    warning.className="send-failed";
    warning.title="Send failed. Show details";
    warning.setAttribute("aria-label",warning.title);
    warning.setAttribute("aria-haspopup","dialog");
    item.querySelector(".bubble")!.after(warning);
  } else if(status) {
    const labels={accepted:"Waiting for "+network,sent:"Sent",delivered:"Delivered",read:"Read"};
    const ticks=el("span","","delivery "+status);
    ticks.title=labels[status];
    ticks.setAttribute("aria-label",ticks.title);
    ticks.setAttribute("role","img");
    time.append(ticks);
  }
}

type Presence={online?:boolean;lastSeen?:string;expiresAt?:number};
let poll=0,expiry=0,generation=0;
export function watchPresence(chat?:Chat) {
  const current=++generation;
  clearTimeout(poll);
  clearTimeout(expiry);
  const label=document.getElementById("presence");
  if(!label) return;
  label.hidden=true;
  label.textContent="";
  if(document.hidden || !chat?.direct || chat.network!=="WhatsApp") return;
  const room=chat.id;
  async function check() {
    const presence=await call<Presence>("presence",{chat:room}).catch(():Presence=>({}));
    if(current!==generation || !label?.isConnected || document.hidden) return;
    const {online,lastSeen,expiresAt}=presence;
    const valid=(expiresAt ?? 0)-Date.now();
    clearTimeout(expiry);
    label.textContent=valid<=0 ? "" : online ? "online" : lastSeen ?
      "last seen "+(date(lastSeen)===today()?"today":date(lastSeen))+" at "+clock(lastSeen) : "";
    label.hidden=!label.textContent;
    if(!label.hidden) expiry=window.setTimeout(()=>{label.hidden=true;label.textContent="";},valid);
    poll=window.setTimeout(check,30000);
  }
  void check();
}

export async function showPrivacy(label:HTMLElement) {
  label.textContent="Checking read receipts…";
  const result=await call<{readReceipts?:string}>("privacy").catch(()=>undefined);
  if(!label.isConnected) return;
  const setting=result?.readReceipts;
  label.textContent="Read receipts "+(setting==="all"?"on":setting==="none"?"off":"unavailable");
}
