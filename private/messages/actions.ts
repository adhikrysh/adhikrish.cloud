import { type Message, type Chat, type Page, preview, get, button, el, icon, emoji, networkLabel, download } from "./ui.ts";

import {requestJSON as call} from "./connection.ts";
export {call};

const panel=get<HTMLDialogElement>("dialog");
const close=()=>panel.close();
panel.onclick=e=>{ if(e.target===panel) close(); };
function show(title:string,...nodes:HTMLElement[]) {
  panel.classList.remove("context");
  panel.style.removeProperty("left");
  panel.style.removeProperty("top");
  const heading=el("header");
  heading.append(el("strong",title),button("Close",close,"close"));
  const content=el("div","","sheet");
  content.append(heading,...nodes);
  panel.replaceChildren(content);
  if(!panel.open) panel.showModal();
  panel.scrollTop=0;
}
export function sendFailure(m:Message) {
  show("Send failed",el("p",m.failure?.reason || "WhatsApp didn’t confirm this message."),
    el("p",m.failure?.retryable ? "Check WhatsApp before trying again to avoid sending twice." : "Check this chat in WhatsApp before sending again."));
}

function task(label:string, run:()=>Promise<void>) {
  const b=button(label,async()=>{
    const sheet=b.closest(".sheet")!;
    const controls=sheet.querySelectorAll("button");
    controls.forEach(x=>x.disabled=true);
    try {
      await run();
      if(sheet.isConnected) close();
    } catch {
      controls.forEach(x=>x.disabled=false);
      sheet.querySelector(".bad")?.remove();
      sheet.append(el("p","Action unconfirmed. Check the original app before retrying.","bad"));
    }
  });
  return b;
}
export async function chatActions(chat:Chat,readLabel:string,archiveLabel:string,read:()=>void,archive:()=>void) {
  const people=el("div","Loading…");
  show(chat.title,button(readLabel,()=>{close();read();}),button(archiveLabel,()=>{close();archive();}),people);
  try {
    const details=await call<Chat>("chat",{chat:chat.id});
    people.replaceChildren();
    for(const user of details.participants?.items || []) people.append(el("p",user.fullName||user.username||user.id));
    if(!people.childElementCount) people.textContent="No participants available";
  } catch { people.textContent="Couldn’t load participants"; }
}

function forward(text:string) {
  const input=el("input"), results=el("div");
  input.placeholder="Search destinations";
  let sequence=0;
  const search=async()=>{
    const version=++sequence;
    try {
      const p=await call<Page<Chat>>("chats",{query:input.value});
      if(sequence!==version) return;
      results.replaceChildren();
      for (const c of p.items) {
        if(c.isReadOnly) continue;
        const b=button(c.title,()=>{
          const transactionID=crypto.randomUUID();
          show("Forward text to "+c.title, networkLabel(c,c.network+" / "+c.accountID), el("p",text),
            task("Send text",async()=>{await call("send",{chat:c.id,text,transactionID});}));
        });
        b.append(networkLabel(c,c.network+" / "+c.accountID));
        results.append(b);
      }
      if (!p.items.length) results.append(el("p","No chats found"));
    } catch { if(sequence===version) results.textContent="Couldn’t load chats"; }
  };
  input.oninput=search;
  show("Forward text",input,results);
  void search();
}

function operation(m:Message,route:string,fields:Record<string,unknown>={}) {
  const transactionID=crypto.randomUUID();
  return async()=>{
    const result=await call<{event_id:string}>(route,{chat:m.chatID,message:m.id,transactionID,...fields});
    if(!result.event_id) throw Error();
    document.dispatchEvent(new CustomEvent("messagechange",{detail:{chat:m.chatID,message:m.id,route}}));
    if(route!=="delete") return;
    const status=get("#action-status");
    status.textContent="Removed here. WhatsApp deletion is unconfirmed.";
    clearTimeout(notice);
    notice=window.setTimeout(()=>{status.textContent="";},6000);
  };
}
let notice=0;
function react(m:Message,key:string) {
  const mine=m.reactions?.find(r=>r.key===key)?.mine;
  return operation(m,mine?"unreact":"react",mine?{message:mine}:{key});
}
export function appendReactions(m:Message,bubble:HTMLElement) {
  if(!m.reactions?.length) return;
  const strip=el("div","","reactions");
  for(const reaction of m.reactions) {
    const b=button(reaction.key+(reaction.count>1?" "+reaction.count:""),async()=>{
      b.disabled=true;
      try { await react(m,reaction.key)(); }
      catch { get("#receipt").textContent="Reaction unconfirmed"; }
      finally { b.disabled=false; }
    });
    b.setAttribute("aria-pressed",String(!!reaction.mine));
    strip.append(b);
  }
  bubble.append(strip);
}
function edit(m:Message) {
  const text=el("textarea");
  text.value=m.text || "";
  text.setAttribute("aria-label","Edit text");
  const save=task("Save edit",async()=>operation(m,"edit",{text:text.value})());
  text.oninput=()=>{save.disabled=!text.value.trim() || text.value===m.text;};
  save.disabled=true;
  show("Edit message",text,save);
  text.focus();
}
function confirmDelete(m:Message) {
  const quote=el("blockquote",preview(m));
  show("Delete this message?",quote,
    el("p","This removes your message here and asks WhatsApp to delete it for everyone. Other copies may remain."),
    button("Cancel",close),task("Delete for everyone",operation(m,"delete",{confirm:true})));
}
export function messageActions(m:Message, anchor:HTMLElement, reply:()=>void, noReply=false) {
  const options:HTMLElement[]=[];
  if(!noReply) options.push(button("Reply",()=>{close();reply();}));
  if(m.text && !m.callType) {
    const text=m.text;
    options.push(task("Copy text",()=>navigator.clipboard.writeText(text)),button("Forward text",()=>forward(text)));
  }
  m.attachments?.forEach((file,index)=>{
    const save=button("Download "+(file.fileName || file.type),()=>download(m,index,save));
    options.push(save);
  });
  const glyphs=[...(!noReply?["reply"]:[]),...(m.text && !m.callType?["copy","forward"]:[])];
  options.forEach((b,i)=>b.prepend(icon(glyphs[i] || "file")));
  if(!noReply) {
    const bar=el("div","","emoji");
    for(const key of emoji) {
      const choice=task(key,react(m,key));
      choice.setAttribute("aria-pressed",String(!!m.reactions?.some(r=>r.key===key && r.mine)));
      bar.append(choice);
    }
    options.unshift(bar);
    if(m.canEdit && !m.callType) {
      const b=button("Edit",()=>edit(m)); b.prepend(icon("edit")); options.push(b);
    }
    if(m.canDelete) {
      const b=button("Delete",()=>confirmDelete(m)); b.className="destructive"; b.prepend(icon("delete")); options.push(b);
    }
  }
  if(!options.length) return;
  show(preview(m),...options);
  placeMenu(anchor,!!m.isSender);
}

function placeMenu(anchor:HTMLElement,right:boolean) {
  panel.classList.add("context");
  if(matchMedia("(min-width:721px) and (pointer:fine)").matches) {
    const box=anchor.getBoundingClientRect();
    const left=right?box.right-panel.offsetWidth:box.left;
    const top=box.bottom+6+panel.offsetHeight<innerHeight?box.bottom+6:box.top-panel.offsetHeight-6;
    panel.style.left=Math.max(8,Math.min(left,innerWidth-panel.offsetWidth-8))+"px";
    panel.style.top=Math.max(8,Math.min(top,innerHeight-panel.offsetHeight-8))+"px";
  }
}

// A horizontal swipe never intercepts the start of a vertical scroll.
export function gesture(node:HTMLElement, swipe:(right:boolean)=>void, hold?:()=>void) {
  let start:PointerEvent|undefined, timer=0, suppress=false;
  const stop=()=>{clearTimeout(timer);start=undefined;};
  node.addEventListener("pointerdown",e=>{
    suppress=false;
    stop();
    const target=e.target as Element;
    if(e.pointerType==="mouse" || !e.isPrimary || target.closest("input,video[controls],audio,a")) return;
    start=e;
    if(hold) timer=window.setTimeout(()=>{
      stop();
      if(!node.isConnected || panel.open) return;
      suppress=true;
      hold();
    },500);
  });
  node.addEventListener("pointermove",e=>{
    if(!start || e.pointerId!==start.pointerId || e.pointerType!==start.pointerType) return;
    if(Math.abs(e.clientY-start.clientY)>24) stop();
    else if(Math.abs(e.clientX-start.clientX)>9) clearTimeout(timer);
  });
  node.addEventListener("pointercancel",e=>{if(e.pointerId===start?.pointerId) stop();});
  node.addEventListener("pointerup",e=>{
    if(!start || e.pointerId!==start.pointerId || e.pointerType!==start.pointerType) return;
    const dx=e.clientX-start.clientX;
    stop();
    if(Math.abs(dx)>64) {suppress=true;swipe(dx>0);}
  });
  node.addEventListener("click",e=>{
    if(suppress) {suppress=false;e.preventDefault();e.stopPropagation();}
  },true);
  if(hold) node.oncontextmenu=e=>{e.preventDefault();stop();if(!panel.open) hold();};
}

export async function upload(file:File, progress:(percent:number)=>void, signal:AbortSignal) {
  const mimeType=file.type || "application/octet-stream";
  const uploadID=await new Promise<string>((resolve,reject)=>{
    // Fetch has no upload progress events. The upload endpoint is same-origin.
    const xhr=new XMLHttpRequest();
    xhr.open("POST","/upload");
    xhr.responseType="json";
    xhr.setRequestHeader("x-filename",encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type",mimeType);
    xhr.upload.onprogress=e=>{ if (e.lengthComputable) progress(Math.round(100*e.loaded/e.total)); };
    xhr.onload=()=>{
      if (xhr.status===200 && typeof xhr.response?.uploadID==="string") resolve(xhr.response.uploadID);
      else reject(Error("Upload failed"));
    };
    xhr.onerror=xhr.onabort=()=>reject(Error("Upload interrupted"));
    const abort=()=>xhr.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort",abort,{once:true});
    xhr.onloadend=()=>signal.removeEventListener("abort",abort);
    xhr.send(file);
  });
  const type=mimeType.split("/")[0];
  return {uploadID,fileName:file.name,mimeType,size:file.size,type:["image","video","audio"].includes(type)?type:"file"};
}
