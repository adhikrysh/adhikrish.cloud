import {savedAction} from "./browse.ts";
import { type Message, type Chat, type Page, date, clock, today, preview, get, button, el, icon, emoji, networkLabel, download } from "./ui.ts";

import {Rejected, requestJSON as call} from "./connection.ts";
export {call};

const panel=get<HTMLDialogElement>("dialog");
const close=()=>panel.close();
const panelTargets=new Set<string>();
panel.onclick=e=>{ if(e.target===panel) close(); };
function show(title:string,...nodes:HTMLElement[]) {
  panelTargets.clear();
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
export async function showReaders(message:Message) {
  const list=el("div","","reader-list");
  list.setAttribute("role","status");
  list.append(el("p","Loading…"));
  show("Read by",list);
  try {
    const {items}=await call<{items:{name:string;timestamp:string}[]}>("readers",{chat:message.chatID,message:message.id});
    if(!list.isConnected || !panel.open) return;
    list.replaceChildren();
    if(!items.length) list.append(el("p","No confirmed reads yet."));
    for(const {name,timestamp} of items) {
      const row=el("p"), day=date(timestamp);
      const time=el("time",(day===today()?"":day+" ")+clock(timestamp));
      time.dateTime=timestamp;
      time.title=new Date(timestamp).toLocaleString();
      row.append(el("span",name),time);
      list.append(row);
    }
  } catch {
    list.replaceChildren(el("p","Couldn’t load read receipts."),button("Try again",()=>showReaders(message)));
  }
}

export function sendFailure(m:Message,network:string) {
  show("Send failed",el("p",m.failure?.reason || network+" didn’t confirm this message."),
    el("p",m.failure?.retryable ? "Check "+network+" before trying again to avoid sending twice." : "Check this chat in "+network+" before sending again."));
}

function task(label:string, run:()=>Promise<void>) {
  const b=button(label,async()=>{
    const sheet=b.closest(".sheet")!;
    const controls=sheet.querySelectorAll("button");
    controls.forEach(x=>x.disabled=true);
    try {
      await run();
      if(sheet.isConnected) close();
    } catch(error) {
      controls.forEach(x=>x.disabled=false);
      sheet.querySelector("p.bad")?.remove();
      const message=error instanceof Rejected?error.message:"Action unconfirmed. Check the original app before retrying.";
      if(panel.open && sheet.isConnected) sheet.append(el("p",message,"bad"));
      else notifyAction(message);
    }
  });
  return b;
}
// Only a phone-number WhatsApp JID identifies a number. Linked IDs, room
// names and user-supplied display names must never become telephone numbers.
function contactNumber(id:string) {
  const number=/^@whatsapp_([1-9]\d{6,14}):messages\.invalid$/.exec(id);
  return number ? "+"+number[1] : "";
}

function addContact(title:string,number:string) {
  const form=el("form","","contact"), name=el("input"), phone=el("input");
  const status=el("small"), downloadCard=el("button","Download contact");
  const share=el("button","Share contact");
  const field=(label:string,input:HTMLInputElement)=>{
    const row=el("label",label);
    input.autocomplete="off";
    row.append(input);
    return row;
  };
  name.value=/^(?:\+?[\d ()-]+|lid-\d+|unknown user|@whatsapp_.*)$/i.test(title.trim())?"":title;
  name.maxLength=100;
  name.enterKeyHint="next";
  name.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing){e.preventDefault();phone.focus();}};
  phone.type="tel";
  phone.value=number;
  phone.placeholder="Include country code";
  phone.maxLength=30;
  phone.enterKeyHint="done";
  status.setAttribute("role","status");
  function card() {
    const label=name.value.trim().replace(/[\\;,]/g,"\\$&");
    const tel=phone.value.replace(/[ ()-]/g,"");
    const data=["BEGIN:VCARD","VERSION:3.0","N:;"+label+";;;","FN:"+label,"TEL;TYPE=CELL:"+tel,"END:VCARD",""].join("\r\n");
    return new File([data],"contact.vcf",{type:"text/vcard"});
  }
  function update() {
    const valid=/^\+?[1-9]\d{6,14}$/.test(phone.value.replace(/[ ()-]/g,""));
    share.disabled=downloadCard.disabled=!valid || !name.value.trim();
    status.textContent=!valid && phone.value ? "Enter a valid phone number with country code." :
      "Open the contact card in Contacts to save it.";
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(downloadCard.disabled) return;
    const file=card();
    if(!share.hidden && e.submitter!==downloadCard) {
      try {
        await navigator.share({files:[file]});
        if(form.isConnected) close();
      } catch(error) {
        if(!(error instanceof DOMException && error.name==="AbortError"))
          status.textContent="Sharing unavailable. Download the contact card instead.";
      }
      return;
    }
    const link=el("a");
    link.href=URL.createObjectURL(file);
    link.download=file.name;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    close();
  };
  share.hidden=!navigator.canShare?.({files:[card()]});
  form.append(field("Name",name),field("Phone",phone),status);
  if(!share.hidden) form.append(share);
  form.append(downloadCard);
  form.oninput=update;
  update();
  show("Add to contacts",form);
  if(!name.value) name.focus();
  else if(!phone.value) phone.focus();
  // The member lookup can finish after the sheet opens. Never overwrite edits.
  let edited=false;
  phone.oninput=()=>{edited=true;};
  return (value:string)=>{
    if(edited || !form.isConnected) return;
    phone.value=value;
    update();
  };
}

export async function chatActions(chat:Chat,readLabel:string,archiveLabel:string,read:()=>void,archive:()=>void,...extras:HTMLElement[]) {
  const people=el("div","Loading…");
  let number="", prefill:ReturnType<typeof addContact>|undefined;
  const contact=button("Add to contacts",()=>{prefill=addContact(chat.title,number);});
  contact.setAttribute("aria-label","Add to contacts");
  if(chat.direct && chat.network==="WhatsApp") extras.unshift(contact);
  show(chat.title,...extras,button(readLabel,()=>{close();read();}),button(archiveLabel,()=>{close();archive();}),people);
  try {
    const details=await call<Chat>("chat",{chat:chat.id});
    const participants=details.participants?.items || [];
    people.replaceChildren();
    for(const user of participants) {
      const name=user.fullName || user.username || user.id;
      const tel=chat.network==="WhatsApp"?contactNumber(user.id):"";
      if(chat.direct && participants.length===1) {
        if(tel) {
          number=tel;
          prefill?.(tel);
          contact.append(el("small",tel));
        }
        if(name!==chat.title && name!==tel) people.append(el("p",name));
      } else {
        if(chat.network!=="WhatsApp") {people.append(el("p",name));continue;}
        const row=button(name,()=>addContact(name,tel));
        row.append(el("small","Add to contacts"));
        people.append(row);
      }
    }
    if(!participants.length && !chat.direct) people.textContent="No participants available";
  } catch { people.textContent="Couldn’t load participants"; }
}

export function forward(messages:Message[]) {
  const input=el("input"), results=el("div"), chosen=el("div","","destinations");
  const selected=new Map<string,Chat>();
  const review=button("Review recipients",()=>confirmForward(messages,[...selected.values()]));
  review.disabled=true;
  input.placeholder="Search destinations";
  input.setAttribute("aria-label",input.placeholder);
  let sequence=0;
  const refresh=()=>{
    chosen.replaceChildren();
    for(const c of selected.values()) {
      chosen.append(button("Remove "+c.title,()=>{selected.delete(c.id);refresh();}));
    }
    for(const b of results.querySelectorAll<HTMLButtonElement>("button[data-chat]")) b.setAttribute("aria-pressed",String(selected.has(b.dataset.chat!)));
    review.disabled=!selected.size;
  };
  const search=async(cursor?:string)=>{
    const version=++sequence;
    if(!cursor) results.replaceChildren();
    try {
      const p=await call<Page<Chat>>("chats",{query:input.value,cursor});
      if(sequence!==version) return;
      for (const c of p.items) {
        if(c.isReadOnly) continue;
        const b=button(c.title,()=>{
          if(selected.has(c.id)) selected.delete(c.id);
          else selected.set(c.id,c);
          refresh();
        });
        b.dataset.chat=c.id;
        b.append(networkLabel(c,c.network+" / "+c.accountID));
        results.append(b);
      }
      if(p.hasMore && p.oldestCursor) {
        const more=button("More chats",()=>{more.remove();void search(p.oldestCursor);});
        results.append(more);
      }
      if (!results.childElementCount) results.append(el("p","No writable chats found"));
      refresh();
    } catch { if(sequence===version) results.append(button("Retry search",()=>void search())); }
  };
  input.oninput=()=>void search();
  show("Forward copies",chosen,review,input,results);
  for(const m of messages) panelTargets.add(m.id);
  input.focus();
  void search();
}

// /send accepts a local upload reference, never a source message or a remote URL.
async function copyAttachment(m:Message,target:Chat) {
  const file=m.attachments![0];
  if(file.size && file.size>16*1024*1024) throw Error();
  const r=await fetch("/attachment",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({chat:m.chatID,message:m.id,index:0}),redirect:"error"});
  if(!r.ok) throw Error();
  const blob=await r.blob();
  if(!blob.size || blob.size>16*1024*1024) throw Error();
  const copy=new File([blob],file.fileName || file.type,{type:file.mimeType || blob.type});
  const result=await upload(target.id,copy,()=>{},new AbortController().signal);
  if(file.type==="file" || (target.network==="WhatsApp" && result.type==="audio" && m.text)) result.type="file";
  return file.voice && !m.text && file.duration && /^audio\/ogg/.test(copy.type)
    ? {...result,voice:true,duration:file.duration,waveform:file.waveform ?? []} : result;
}

function confirmForward(messages:Message[],targets:Chat[]) {
  const rows=el("div","","forward-results");
  // A local upload reference is only valid on its destination account.
  const uploaded=new Map<string,Awaited<ReturnType<typeof copyAttachment>>>();
  const jobs=targets.flatMap(chat=>messages.map(m=>{
    const row=el("p"), status=el("small");
    row.append(el("strong",chat.title),networkLabel(chat,chat.network+" / "+chat.accountID),el("span",preview(m)),status);
    rows.append(row);
    return {chat,m,status,transactionID:crypto.randomUUID(),done:false};
  }));
  const send=button("Send copies",async()=>{
    // Closing the sheet must not submit any further copies.
    send.textContent="Sending… Close to stop remaining copies";
    send.disabled=true;
    let failed=false;
    for(const job of jobs) {
      if(!panel.open || !send.isConnected) return;
      if(job.done) continue;
      const {m,status,chat,transactionID}=job;
      status.textContent="Sending…";
      const key=JSON.stringify([chat.accountID,m.chatID,m.id]);
      try {
        if(m.attachments?.length && !uploaded.has(key)) uploaded.set(key,await copyAttachment(m,chat));
        if(!panel.open || !send.isConnected) return;
        const result=await call<{messageID:string}>("send",{chat:chat.id,text:m.text ?? "",attachment:uploaded.get(key),transactionID});
        if(!result.messageID) throw Error("Missing confirmation");
        job.done=true;
        status.textContent="Sent";
      } catch(error) {
        if(!panel.open || !send.isConnected) {
          notifyAction("Forwarding unconfirmed. Check the destination before retrying.");
          return;
        }
        if(error instanceof Rejected) {
          failed=true;
          job.transactionID=crypto.randomUUID();
          status.textContent=error.message+" Check this chat before retrying.";
          continue;
        }
        failed=true;
        status.textContent=m.attachments?.length && !uploaded.has(key) ? "Media could not be copied. Maximum file size is 16 MiB." : "Unconfirmed. Check this chat before retrying.";
      }
    }
    if(!panel.open || !send.isConnected) return;
    if(!failed) {
      clearSelection();
      close();
    } else {
      send.textContent="Retry unconfirmed copies";
      send.disabled=false;
    }
  });
  send.className="forward-send";
  show("Confirm recipients",el("p","Each recipient gets a new copy without the original sender’s name."),rows,send);
  for(const m of messages) panelTargets.add(m.id);
}

function operation(m:Message,route:string,fields:Record<string,unknown>={}) {
  let transactionID=crypto.randomUUID();
  return async()=>{
    const result=await call<{event_id:string}>(route,{chat:m.chatID,message:m.id,transactionID,...fields}).catch(error=>{
      if(error instanceof Rejected) transactionID=crypto.randomUUID();
      throw error;
    });
    if(!result.event_id) throw Error();
    document.dispatchEvent(new CustomEvent("messagechange",{detail:{chat:m.chatID,message:m.id,route}}));
    if(route==="delete") notifyAction("Deletion confirmed. Other copies may remain.");
  };
}
let notice=0;
function notifyAction(message:string,duration=6000) {
  const status=get("#action-status");
  status.textContent=message;
  clearTimeout(notice);
  notice=window.setTimeout(()=>{status.textContent="";},duration);
}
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
export function edit(m:Message) {
  const text=el("textarea");
  text.value=m.text || "";
  text.setAttribute("aria-label","Edit text");
  let submit:ReturnType<typeof operation>|undefined;
  const save=task("Save edit",async()=>{
    text.readOnly=true;
    try {await (submit??=operation(m,"edit",{text:text.value}))();}
    finally {text.readOnly=false;}
  });
  text.oninput=()=>{submit=undefined;save.disabled=!text.value.trim() || text.value===m.text;};
  save.disabled=true;
  show("Edit message",text,save);
  text.onkeydown=e=>{
    if(e.key==="Enter" && !e.shiftKey && !e.isComposing) {e.preventDefault();save.click();}
  };
  text.focus();
}
function confirmDelete(m:Message,network:string) {
  const quote=el("blockquote",preview(m));
  show("Delete this message?",quote,
    el("p","This asks "+network+" to delete your message for everyone. Other copies may remain."),
    button("Cancel",close),task("Delete for everyone",operation(m,"delete",{confirm:true})));
}
export function messageActions(m:Message, anchor:HTMLElement, reply:()=>void, chat:Chat, updatePins:(ids:string[])=>void) {
  const noReply=!!chat.isReadOnly;
  const options:HTMLElement[]=[];
  if(!noReply) options.push(button("Reply",()=>{close();reply();}));
  if(m.text && !m.callType) options.push(copyButton(m.text,false));
  m.attachments?.forEach((file,index)=>{
    const save=button("Download "+(file.fileName || file.type),()=>download(m,index,save));
    options.push(save);
  });
  const glyphs=[...(!noReply?["reply"]:[]),...(m.text && !m.callType?["copy"]:[])];
  options.forEach((b,i)=>b.prepend(icon(glyphs[i] || "file")));
  if(chat.network==="WhatsApp" && chat.direct===false && m.isSender && !m.callType) {
    const readers=button("Read by",()=>showReaders(m));
    readers.prepend(icon("read"));
    options.push(readers);
  }
  if((m.attachments?.length || m.text) && !m.callType) {
    const b=button(m.attachments?.length?"Forward media":"Forward text",()=>forward([m]));
    b.prepend(icon("forward"));
    options.push(b);
  }
  if(!m.callType) {
    const save=savedAction(m), select=button("Select",()=>{close();selectMessage(m);});
    save.prepend(icon("archive"));
    select.prepend(icon("read"));
    const pinned=chat.messagePins?.includes(m.id);
    const pin=button(pinned?"Unpin for me":"Pin for me",async()=>{
      pin.disabled=true;
      try {
        const result=await call<{messagePins:string[]}>("personal",{chat:m.chatID,message:m.id,field:"messagePin",value:!pinned});
        updatePins(result.messagePins);
        if(pin.isConnected) close();
      } catch {
        pin.textContent="Couldn’t update pin. Retry";
        pin.disabled=false;
      }
    });
    pin.prepend(icon(pinned?"unpin":"pin"));
    options.push(pin,save,select);
  }
  if(!noReply && !m.callType) {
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
      const b=button("Delete",()=>confirmDelete(m,chat.network)); b.className="destructive"; b.prepend(icon("delete")); options.push(b);
    }
  }
  if(!options.length) return;
  show(preview(m),...options);
  panelTargets.add(m.id);
  placeMenu(anchor,!!m.isSender);
}

// Web A 5ccf8da8 hooks/useMenuPosition.ts and ui/Menu.scss, GPL-3.0.
// Anchor the native dialog inside the visible area above the keyboard.
function placeMenu(anchor:HTMLElement,right:boolean) {
  panel.classList.add("context");
  const viewport=window.visualViewport;
  const reposition=()=>{
    if(!panel.open || !panel.classList.contains("context")) return;
    const box=anchor.getBoundingClientRect();
    const x=viewport?.offsetLeft ?? 0, y=viewport?.offsetTop ?? 0;
    const width=viewport?.width ?? innerWidth, height=viewport?.height ?? innerHeight;
    const left=right?box.right-panel.offsetWidth:box.left;
    const below=box.bottom+6+panel.offsetHeight<=y+height-12;
    const top=below?box.bottom+6:box.top-panel.offsetHeight-6;
    panel.style.left=Math.max(x+8,Math.min(left,x+width-panel.offsetWidth-8))+"px";
    panel.style.top=Math.max(y+12,Math.min(top,y+height-panel.offsetHeight-12))+"px";
    panel.style.transformOrigin=(right?"right":"left")+(below?" top":" bottom");
  };
  reposition();
  viewport?.addEventListener("resize",reposition);
  panel.addEventListener("close",()=>viewport?.removeEventListener("resize",reposition),{once:true});
  if(!matchMedia("(prefers-reduced-motion: reduce)").matches)
    panel.animate([{opacity:0,transform:"scale(.85)"},{opacity:1,transform:"scale(1)"}],
      {duration:150,easing:"cubic-bezier(.2,0,.2,1)"});
}

// A horizontal swipe never intercepts the start of a vertical scroll.
export function gesture(node:HTMLElement, swipe:(right:boolean)=>void, label:(right:boolean)=>string, hold?:()=>void) {
  let start:PointerEvent|undefined, timer=0, suppress=false;
  let hint:HTMLElement|undefined, settle:Animation|undefined;
  const row=node.classList.contains("row");
  // As in Web A useOuterHandlers, move one reply icon width and act on release.
  const threshold=row?64:40;
  const stop=()=>{
    if(hint && node.isConnected && !node.inert && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      settle=node.animate([{translate:node.style.translate},{translate:"0px"}],{duration:160,easing:"ease-out"});
    clearTimeout(timer);
    start=undefined;
    hint?.remove();
    hint=undefined;
    if(!node.inert) node.style.removeProperty("translate");
    document.removeEventListener("sessionexpired",stop);
    window.removeEventListener("blur",stop);
  };
  node.addEventListener("pointerdown",e=>{
    if(node.inert) return;
    suppress=false;
    stop();
    settle?.cancel();
    const target=e.target as Element;
    if(firstTap && (!e.isPrimary || !canReact(target))) firstTap=undefined;
    if(e.pointerType==="mouse" || !e.isPrimary || target.closest("input,video[controls],audio,a,.speaker-name")) return;
    start=e;
    document.addEventListener("sessionexpired",stop);
    window.addEventListener("blur",stop);
    if(hold) timer=window.setTimeout(()=>{
      stop();
      if(!node.isConnected || panel.open) return;
      suppress=true;
      hold();
    },400);
  });
  node.addEventListener("pointermove",e=>{
    if(!start || e.pointerId!==start.pointerId || e.pointerType!==start.pointerType) return;
    const dx=e.clientX-start.clientX,dy=Math.abs(e.clientY-start.clientY);
    if(!node.isConnected || dy>24 || (dy>9 && dy>Math.abs(dx))) return stop();
    if(!hint && Math.abs(dx)<=9) return;
    clearTimeout(timer);
    const action=label(dx>0);
    if(!action || start.clientX<16 || start.clientX>innerWidth-16 || (hold && selected.size)) return stop();
    if(!hint) {
      hint=el("span","","swipe-hint");
      (row?node:document.body).append(hint);
      suppress=true;
    }
    const distance=Math.abs(dx);
    const offset=row ? (distance<=64 ? distance : 64+24*(1-Math.exp((64-distance)/50))) : Math.min(distance,threshold);
    if(row) {
      if(hint.getAttribute("aria-label")!==action) {
        hint.setAttribute("aria-label",action);
        hint.setAttribute("role","img");
        hint.replaceChildren(icon(action.toLowerCase()));
      }
      hint.classList.toggle("leading",dx>0);
      hint.style.width=offset+"px";
      hint.style.opacity=String(Math.min(1,distance/64));
    } else {
      const rect=node.getBoundingClientRect();
      hint.textContent=action;
      hint.style.top=(rect.top+rect.height/2)+"px";
      hint.style.left=dx>0?"var(--speaker-gap)":"auto";
      hint.style.right=dx>0?"auto":"var(--speaker-gap)";
    }
    hint.classList.toggle("ready",distance>=threshold);
    node.style.translate=Math.sign(dx)*offset+"px";
  });
  node.addEventListener("pointercancel",e=>{if(e.pointerId===start?.pointerId) {firstTap=undefined;stop();}});
  node.addEventListener("pointerup",e=>{
    if(!start || e.pointerId!==start.pointerId || e.pointerType!==start.pointerType) return;
    const dx=e.clientX-start.clientX;
    if(!hint && e.pointerType==="touch") tapReaction(node,start,e);
    else firstTap=undefined;
    const commit=hint && node.isConnected && Math.abs(dx)>=threshold && Math.abs(e.clientY-start.clientY)<=24 && label(dx>0);
    if(commit && row && dx>0) node.inert=true;
    stop();
    if(commit) swipe(dx>0);
  });
  node.addEventListener("click",e=>{
    if(suppress) {suppress=false;e.preventDefault();e.stopPropagation();}
  },true);
  if(hold) node.oncontextmenu=e=>{e.preventDefault();stop();if(!panel.open) hold();};
}

export async function upload(chat:string,file:File, progress:(percent:number)=>void, signal:AbortSignal) {
  const mimeType=file.type || "application/octet-stream";
  const uploadID=await new Promise<string>((resolve,reject)=>{
    // Fetch has no upload progress events. The upload endpoint is same-origin.
    const xhr=new XMLHttpRequest();
    xhr.open("POST","/upload");
    xhr.responseType="json";
    xhr.setRequestHeader("x-chat",encodeURIComponent(chat));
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

const selected=new Map<string,Message>();
const toolbar=el("div","","selection");
toolbar.hidden=true;
toolbar.setAttribute("role","group");
toolbar.setAttribute("aria-label","Selected messages");
get("#compose").before(toolbar);

export function clearSelection() {
  selected.clear();
  toolbar.replaceChildren();
  toolbar.hidden=true;
  get("#history").querySelectorAll(".selected").forEach(el=>el.classList.remove("selected"));
}

function deleteSelection(messages:Message[]) {
  const jobs=messages.map(m=>({run:operation(m,"delete",{confirm:true}),row:el("blockquote",preview(m)),done:false}));
  const confirm=task("Delete for everyone",async()=>{
    for(const job of jobs) {
      if(!panel.open || !confirm.isConnected) return;
      if(job.done) continue;
      try {
        await job.run();
        job.done=true;
        job.row.classList.remove("bad");
        job.row.textContent="Deletion confirmed";
      } catch(error) {
        if(!panel.open || !confirm.isConnected) throw error;
        job.row.classList.add("bad");
      }
    }
    if(jobs.some(job=>!job.done)) throw Error();
    clearSelection();
  });
  show("Delete selected messages?",el("p","This requests deletion for everyone. Other copies may remain."),
    ...jobs.map(job=>job.row),button("Cancel",close),confirm);
}

function copyButton(text:string,multiple:boolean) {
  const copy=button(multiple?"Copy selected text":"Copy text",async()=>{
    copy.disabled=true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if(!copy.isConnected || (!multiple && !panel.open) || (multiple && panel.open)) return;
      const source=el("textarea");
      source.readOnly=true;
      source.value=text;
      source.setAttribute("aria-label","Selected text");
      show("Copy text",el("p","Clipboard access is blocked. Copy the selected text manually."),source);
      source.focus();
      source.select();
      return;
    } finally { copy.disabled=false; }
    if(!copy.isConnected || (!multiple && !panel.open)) return;
    if(multiple) clearSelection();
    else close();
    notifyAction("Text copied",1600);
  },multiple?"copy":undefined);
  return copy;
}
export function selectMessage(m:Message) {
  if(m.callType) return;
  firstTap=undefined;
  document.querySelector(".reaction-hint")?.remove();
  if(selected.has(m.id)) selected.delete(m.id);
  else selected.set(m.id,m);
  if(!selected.size) return clearSelection();
  get("#history").querySelectorAll<HTMLElement>("article").forEach(item=>item.classList.toggle("selected",selected.has(item.dataset.id!)));
  selectionActions();
}

function selectionActions() {
  const messages=[...selected.values()].sort((a,b)=>a.timestamp.localeCompare(b.timestamp));
  toolbar.hidden=false;
  toolbar.replaceChildren(button("Cancel selection",clearSelection,"close"),el("span",messages.length+" selected"));
  const text=messages.flatMap(m=>m.text?[m.text]:[]).join("\n");
  if(text) toolbar.append(copyButton(text,true));
  if(messages.some(m=>m.attachments?.length)) {
    const save=button("Download selected files",async()=>{
      const files=messages.flatMap(m=>m.attachments?.map((_,index)=>({m,index})) ?? []);
      for(const {m,index} of files) {
        if(!await download(m,index,save)) return;
      }
      clearSelection();
    },"file");
    toolbar.append(save);
  }
  toolbar.append(button("Forward selected",()=>forward(messages),"forward"));
  if(messages.every(m=>m.canDelete)) toolbar.append(button("Delete selected",()=>deleteSelection(messages),"delete"));
}

// Safari may omit dblclick on touch, or send one after the two taps.
const quickMessages=new WeakMap<HTMLElement,Message>();
const reacting=new WeakSet<Message>();
let firstTap:{at:number;x:number;y:number;message:Message}|undefined;
document.addEventListener("sessionexpired",()=>{firstTap=undefined;});
function canReact(target:Element) {
  return !selected.size && !panel.open && !!target.closest(".bubble") &&
    !target.closest("button,a,video,audio,input,.attachment,.speaker-name,.reactions");
}
function tapReaction(node:HTMLElement,start:PointerEvent,end:PointerEvent) {
  const m=quickMessages.get(node);
  const previous=firstTap;
  firstTap=undefined;
  if(!m || !node.isConnected || !canReact(start.target as Element) ||
    end.timeStamp-start.timeStamp>250 || Math.hypot(start.clientX-end.clientX,start.clientY-end.clientY)>9) return;
  if(previous?.message===m && end.timeStamp-previous.at<330 &&
     Math.hypot(previous.x-end.clientX,previous.y-end.clientY)<28) void quickReact(m,node);
  else firstTap={message:m,at:end.timeStamp,x:end.clientX,y:end.clientY};
}
async function quickReact(m:Message,node:HTMLElement) {
  if(reacting.has(m)) return;
  reacting.add(m);
  const removing=m.reactions?.some(r=>r.key==="❤️" && r.mine);
  const hint=el("span",removing?"− ❤️":"❤️","reaction-hint");
  hint.setAttribute("aria-hidden","true");
  const rect=node.getBoundingClientRect();
  hint.style.left=(rect.left+rect.width/2)+"px";
  hint.style.top=(rect.top+rect.height/2)+"px";
  document.body.append(hint);
  const history=get("#history");
  const remove=()=>{
    hint.remove();
    history.removeEventListener("scroll",remove);
  };
  history.addEventListener("scroll",remove,{once:true});
  const timer=setTimeout(remove,550);
  try { await react(m,"❤️")(); }
  catch {
    clearTimeout(timer);
    remove();
    if(node.isConnected) notifyAction("Reaction unconfirmed");
  } finally { reacting.delete(m); }
}

// Live edits can replace several selected rows in one render. Refresh the
// actions once so copying and forwarding use the same versions as the rows.
let selectionPending=false;
function refreshSelection() {
  if(selectionPending) return;
  selectionPending=true;
  queueMicrotask(()=>{
    selectionPending=false;
    if(selected.size) selectionActions();
    else clearSelection();
  });
}
document.addEventListener("messagechange",e=>{
  const {route,chat,message}=(e as CustomEvent).detail;
  if(route==="delete" && selected.get(message)?.chatID===chat && selected.delete(message)) refreshSelection();
});

export function bindMessage(item:HTMLElement,m:Message,readOnly:boolean) {
  if(m.senderDeleted) {
    if(panel.open && panelTargets.has(m.id)) close();
    if(selected.delete(m.id)) refreshSelection();
    return;
  }
  if(m.callType) return;
  const prior=selected.get(m.id);
  if(prior) {
    selected.set(m.id,m);
    item.classList.add("selected");
    if(prior!==m) refreshSelection();
  }
  item.addEventListener("click",e=>{
    if(!selected.size) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    selectMessage(m);
  },true);
  item.addEventListener("keydown",e=>{
    if(e.target===item && (e.key===" " || (e.key==="Enter" && selected.size))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      selectMessage(m);
    }
  },true);
  if(!readOnly && !m.attachments?.some(file=>file.type==="sticker")) {
    const bubble=item.querySelector<HTMLElement>(".bubble")!;
    quickMessages.set(bubble,m);
    let mouse=false;
    item.addEventListener("pointerdown",e=>{mouse=e.pointerType==="mouse" && !selected.size;});
    item.addEventListener("dblclick",e=>{
      if(mouse && canReact(e.target as Element)) void quickReact(m,bubble);
    });
  }
}
document.addEventListener("keydown",e=>{
  if(selected.size && !panel.open && (e.metaKey || e.ctrlKey) && e.key.toLowerCase()==="c" &&
    !e.shiftKey && !e.altKey && !(e.target as Element).closest("input,textarea,[contenteditable]") &&
    !getSelection()?.toString()) {
    const copy=toolbar.querySelector<HTMLButtonElement>('[aria-label="Copy selected text"]');
    if(copy) {e.preventDefault();copy.click();}
  }
  if(e.key==="Escape" && selected.size && !panel.open) {
    e.stopImmediatePropagation();
    clearSelection();
  }
},true);
