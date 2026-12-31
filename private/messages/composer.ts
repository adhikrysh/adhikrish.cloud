import {adjustMarks,droppedFiles,formattedText,symbolMenu} from "./symbols.ts";
import {Rejected, SendError} from "./connection.ts";
import { type Message, type Chat, clock, get, button, el, icon } from "./ui.ts";
import { call, edit, upload } from "./actions.ts";

type Item = {file:File;type?:"gif"|"sticker"; voice?:boolean; duration?:number; waveform?:number[]};
type Draft = {
  marks?:Message["marks"];
  files?:Item[]; text:string; reply?:Message; failed?:boolean; receipt?:string;
  queuedAt?:string;
  uploading?:AbortController;
  attempt?:{transactionID:string; attachment?:Awaited<ReturnType<typeof upload>>};
};
type Callbacks = {recent?:()=>Message[];jumpReply?:(m:Message)=>void;latestEditable?:()=>Message|undefined; active:()=>Chat|undefined; quote:(m:Message)=>HTMLElement; accepted:(chat:string)=>void};
export const drafts=new Map<string,Draft>();
export const compose=get<HTMLFormElement>("#compose"), draft=get<HTMLTextAreaElement>("#compose textarea");
let symbols:ReturnType<typeof symbolMenu>|undefined;
const formatPreview=el("div","","format-preview");
const log=get("#history"), receipt=get("#receipt"), attached=get("#attached"), outbox=el("div");
const send=get<HTMLButtonElement>("#send"), picker=get<HTMLInputElement>("#file");
export const phone=matchMedia("(max-width:720px), (pointer:coarse) and (max-height:500px)");
const limit=16*1024*1024;
let ui:Callbacks;
const current=()=>drafts.get(ui.active()?.id ?? "");
// WhatsApp's audio path rejects WebM and drops captions. Keep unsupported
// audio as an ordinary document instead of silently losing the attachment.
const asAudio=(file?:File)=>!!file && /^audio\/(aac|mp4|amr|mpeg|ogg)(;|$)/i.test(file.type);
const mic=button("Record voice message",()=>{},"mic");
const hint=el("span","","record-hint");
const pause=button("Pause",()=>recording?.togglePause());
pause.className="record-pause";
const stop=button("Stop recording",()=>recording?.finish(true),"stop");
const discard=button("Discard recording",()=>recording?.finish(false),"close");
let recording:{finish:(keep:boolean)=>void;togglePause:()=>void;paused:boolean;ready:boolean}|undefined;
let held:PointerEvent|undefined;

// A tap leaves the controls open. Holding records only until release,
// unless the pointer slides up to lock. Neither path sends automatically.
function recordingGestures() {
  mic.title="Tap to record or hold and release to preview";
  mic.oncontextmenu=e=>e.preventDefault();
  mic.onclick=e=>{if(!e.detail) void record();}; // Keyboard and assistive activation.
  mic.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0 || recording || mic.hidden) return;
    e.preventDefault();
    if(e.isTrusted) mic.setPointerCapture(e.pointerId);
    held=e;
    void record();
  };
  mic.onpointermove=e=>{
    if(!held || held.pointerId!==e.pointerId) return;
    const left=held.clientX-e.clientX, up=held.clientY-e.clientY;
    if(left>up && left>=72) recording?.finish(false);
    else if(up>=64) {
      held=undefined;
      composer();
    } else {
      hint.textContent=left>24?"← Slide to cancel":up>24?"↑ Slide to lock":"← Cancel    ↑ Lock";
    }
  };
  mic.onpointerup=e=>{
    if(!held || held.pointerId!==e.pointerId) return;
    const elapsed=e.timeStamp-held.timeStamp;
    held=undefined;
    if(elapsed>=300) recording?.finish(true);
    else composer();
  };
  mic.onpointercancel=mic.onlostpointercapture=e=>{
    if(held?.pointerId===e.pointerId) recording?.finish(false);
  };
}
let previews:Item[]|undefined;

const queues=new Map<string,Draft[]>();
type SavedDraft={text:string;reply?:string};
const writes=new Map<string,{timer?:number;busy?:boolean;dirty?:boolean;failed?:boolean}>();

export function restoreDrafts(saved:Record<string,SavedDraft>={}) {
  for(const [chat,value] of Object.entries(saved)) {
    if(writes.has(chat)) continue;
    const d=drafts.get(chat) ?? {text:""};
    if(d.text!==value.text) delete d.marks;
    d.text=value.text;
    if(value.reply) {
      d.reply={id:value.reply,chatID:chat,text:"Earlier message",timestamp:""};
    }
    drafts.set(chat,d);
    if(current()===d) {draft.value=d.text;composer();}
  }
  document.dispatchEvent(new Event("draftchange"));
}

// Look up a restored quote only when its chat is opened.
const loadingQuotes=new WeakSet<Message>();
function loadQuote(d:Draft,m:Message) {
  if(m.timestamp || loadingQuotes.has(m)) return;
  loadingQuotes.add(m);
  void call<{items:Message[]}>("context",{chat:m.chatID,message:m.id}).then(({items})=>{
    const match=items.find(item=>item.id===m.id);
    if(match && d.reply===m) {
      if(match.senderDeleted) {
        delete d.reply;
        delete d.attempt;
        saveDraft(m.chatID);
      } else d.reply=match;
      if(current()===d) composer();
    }
  }).catch(()=>{}); // The reply ID still works without a preview.
}

// Serialize writes within each chat so a slow save can't undo a later clear.
async function flush(chat:string) {
  const w=writes.get(chat), d=drafts.get(chat);
  if(!w?.dirty || w.busy || !d) return;
  clearTimeout(w.timer);
  w.dirty=false;
  w.busy=true;
  const value=d.text || d.reply ? {text:d.text,reply:d.reply?.id} : null;
  try { await call("personal",{chat,field:"draft",value}); w.failed=false; }
  catch { w.failed=true; }
  finally {
    w.busy=false;
    if(writes.get(chat)===w) {
      if(w.dirty) void flush(chat);
      else if(current()===d) draftWarning(w.failed);
    }
  }
}
const warning=el("small","","draft-warning");
function draftWarning(failed=false) {
  warning.replaceChildren();
  if(failed) warning.append("Draft not synced. ",button("Retry save",()=>saveDraft(ui.active()!.id,true)));
}
export function saveDraft(chat:string,immediate=false) {
  if(!writes.has(chat)) writes.set(chat,{});
  const w=writes.get(chat)!;
  clearTimeout(w.timer);
  w.dirty=true;
  if(immediate) void flush(chat);
  else w.timer=window.setTimeout(()=>void flush(chat),350);
  document.dispatchEvent(new CustomEvent("draftchange",{detail:chat}));
}
export function clearComposer() {
  for(const w of writes.values()) clearTimeout(w.timer);
  writes.clear();
  for(const q of queues.values()) q[0]?.uploading?.abort();
  queues.clear();
  drafts.clear();
  draftWarning();
  clearPreview();
}

// Keep the same decoded image through rearranging, typing, upload and retry.
// Only the open conversation holds object URLs.
const mediaNodes=new Map<Item,HTMLImageElement|HTMLVideoElement|HTMLAudioElement>();
const delivered=new Map<string,{row:HTMLElement; timer:number}>();
let inspection:HTMLDialogElement|undefined;
let renderedQueue:Draft[]|undefined;
const visual=(item:Item)=>/^(image|video)\//i.test(item.file.type) && item.file.type!=="image/svg+xml";
function localMedia(item:Item) {
  const cached=mediaNodes.get(item);
  if(cached) return cached;
  const kind=item.file.type.split("/")[0];
  const node=kind==="image"?el("img"):kind==="video"?el("video"):el("audio");
  if(node instanceof HTMLImageElement) {
    node.alt="";
    node.onerror=()=>{
      const open=node.closest("button");
      if(open) unavailable(open);
    };
    node.decoding="async";
  } else {
    node.controls=true;
    node.preload="metadata";
    if(node instanceof HTMLVideoElement) node.playsInline=true;
  }
  node.src=URL.createObjectURL(item.file);
  mediaNodes.set(item,node);
  return node;
}
function releaseUnused() {
  for(const [item,node] of mediaNodes) {
    if(node.isConnected) continue;
    if(node instanceof HTMLMediaElement) node.pause();
    URL.revokeObjectURL(node.src);
    mediaNodes.delete(item);
  }
}

const clip=get("#attach"), choices=get("#attachment-choices");
let clipHold=0;
function cancelHold() {
  clearTimeout(clipHold);
  clipHold=0;
}
function showChoices(open:boolean) {
  cancelHold();
  choices.hidden=!open;
  clip.setAttribute("aria-expanded",String(open));
}
export function clearPreview() {
  symbols?.close();
  showChoices(false);
  recording?.finish(false);
  cancelDrag?.();
  inspection?.close();
  for(const entry of delivered.values()) clearTimeout(entry.timer);
  delivered.clear();
  log.querySelectorAll(".local-echo").forEach(node=>node.remove());
  renderedQueue=undefined;
  previews=undefined;
  attached.replaceChildren();
  outbox.replaceChildren();
  releaseUnused();
}

function unavailable(open:HTMLButtonElement) {
  open.disabled=true;
  open.classList.add("unavailable");
  open.append(el("span","Preview unavailable"));
}

function inspectPhoto(files:Item[],index:number) {
  const dialog=el("dialog","","lightbox draft-inspection"), img=el("img");
  const bar=el("div","","viewer-bar"), position=el("span");
  const previous=button("Previous photo",()=>show(index-1),"back");
  const next=button("Next photo",()=>show(index+1),"back");
  previous.className="viewer-prev";
  next.className="viewer-next";
  position.setAttribute("aria-live","polite");
  bar.append(position,button("Close preview",()=>dialog.close(),"close"));
  dialog.setAttribute("aria-label","Photo preview");
  dialog.append(img,bar,previous,next);
  function show(i:number) {
    if(!files[i]) return;
    index=i;
    img.alt="Photo "+(index+1);
    img.src=localMedia(files[index]).src;
    previous.hidden=index===0;
    next.hidden=index===files.length-1;
    position.textContent=files.length===1?"":(index+1)+" / "+files.length;
  }
  dialog.onkeydown=e=>{
    if(e.key==="ArrowLeft") show(index-1);
    if(e.key==="ArrowRight") show(index+1);
  };
  dialog.onclose=()=>{
    if(inspection===dialog) inspection=undefined;
    dialog.remove();
  };
  let start:Touch|undefined;
  img.ontouchstart=e=>{start=e.touches.length===1 ? e.touches[0] : undefined;};
  img.ontouchend=e=>{
    if(!start || (visualViewport?.scale ?? 1)>1) return;
    const dx=e.changedTouches[0].clientX-start.clientX;
    if(Math.abs(dx)>48 && Math.abs(dx)>Math.abs(e.changedTouches[0].clientY-start.clientY)) {
      e.preventDefault();
      show(index-Math.sign(dx));
    }
    start=undefined;
  };
  img.onclick=()=>dialog.close();
  document.body.append(dialog);
  inspection=dialog;
  show(index);
  dialog.showModal();
}

function filesChanged() {
  composer();
  document.dispatchEvent(new CustomEvent("draftchange",{detail:ui.active()?.id}));
}

function moveFile(d:Draft,from:number,to:number,focus=false) {
  const files=d.files;
  if(!files || !files[to] || from===to) return;
  const next=files.slice();
  next.splice(to,0,...next.splice(from,1));
  d.files=next;
  if(!from || !to) delete d.attempt;
  filesChanged();
  const row=attached.children[to];
  if(focus) row.querySelector<HTMLButtonElement>(".draft-open")?.focus({preventScroll:true});
  row.scrollIntoView({inline:"nearest",block:"nearest"});
}

let cancelDrag:(()=>void)|undefined;
function sortablePhoto(open:HTMLButtonElement,d:Draft,from:number) {
  open.title="Drag to reorder, or use Alt and the left or right arrow";
  open.setAttribute("aria-keyshortcuts","Alt+ArrowLeft Alt+ArrowRight");
  open.onkeydown=e=>{
    if(e.key!=="ArrowLeft" && e.key!=="ArrowRight") return;
    e.preventDefault();
    const to=from+(e.key==="ArrowLeft"?-1:1);
    if(e.altKey) moveFile(d,from,to,true);
    else attached.children[to]?.querySelector<HTMLButtonElement>(".draft-open")?.focus();
  };
  open.oncontextmenu=e=>e.preventDefault();
  let suppress=false;
  open.addEventListener("click",e=>{
    if(suppress && e.detail) {e.preventDefault();e.stopImmediatePropagation();}
  },true);
  open.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0) return;
    cancelDrag?.();
    suppress=false;
    if(e.isTrusted) open.setPointerCapture(e.pointerId);
    const rows=Array.from(attached.children) as HTMLElement[],row=rows[from];
    const bounds=attached.getBoundingClientRect(),scroll=attached.scrollLeft;
    const step=rows[1].getBoundingClientRect().left-rows[0].getBoundingClientRect().left;
    let x=e.clientX,to=from,frame=0,dragging=false;
    // A quick swipe scrolls a long strip. Hold to pick up a tile, then
    // slide to either edge to move beyond the visible photos.
    const scrollable=e.pointerType==="touch" && attached.scrollWidth>attached.clientWidth;
    const start=()=>{
      dragging=true;
      suppress=true;
      row.classList.add("lifted");
    };
    const timer=scrollable ? window.setTimeout(start,240) : undefined;
    const paint=()=>{
      frame=0;
      const edge=x>bounds.right-24 ? 1 : x<bounds.left+24 ? -1 : 0;
      const old=attached.scrollLeft;
      if(edge) attached.scrollLeft+=edge*7;
      const dx=Math.max(-from*step,Math.min((rows.length-1-from)*step,x-e.clientX+attached.scrollLeft-scroll));
      row.style.transform="translateX("+dx+"px)";
      const index=from+Math.round(dx/step);
      if(index!==to) {
        to=index;
        rows.forEach((other,i)=>{
          if(i===from) return;
          const shift=from<i && i<=to ? -step : to<=i && i<from ? step : 0;
          other.style.transform=shift?"translateX("+shift+"px)":"";
        });
      }
      if(old!==attached.scrollLeft) frame=requestAnimationFrame(paint);
    };
    open.onpointermove=move=>{
      if(move.pointerId!==e.pointerId) return;
      x=move.clientX;
      if(!dragging) {
        if(!suppress && Math.abs(x-e.clientX)<5) return;
        clearTimeout(timer);
        if(scrollable) {
          suppress=true;
          attached.scrollLeft=scroll+e.clientX-x;
          return;
        }
        start();
      }
      if(!frame) frame=requestAnimationFrame(paint);
    };
    const escape=(key:KeyboardEvent)=>{
      if(key.key==="Escape") {key.stopPropagation();cancelDrag?.();}
    };
    document.addEventListener("keydown",escape,true);
    cancelDrag=()=>{
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown",escape,true);
      open.onpointermove=open.onpointerup=open.onpointercancel=open.onlostpointercapture=null;
      row.classList.remove("lifted");
      if(dragging) rows.forEach(other=>other.style.removeProperty("transform"));
      cancelDrag=undefined;
    };
    open.onpointercancel=open.onlostpointercapture=()=>cancelDrag?.();
    open.onpointerup=up=>{
      if(up.pointerId!==e.pointerId) return;
      if(dragging && frame) {cancelAnimationFrame(frame);paint();}
      cancelDrag?.();
      if(dragging) moveFile(d,from,to);
    };
  };
}

function showPreview(d:Draft) {
  const files=d.files;
  attached.hidden=!files?.length;
  draft.placeholder=files?.length ? files.length>1?"caption for first file":"add a caption" : "message";
  if(files===previews) return;
  cancelDrag?.();
  const oldScroll=attached.scrollLeft;
  previews=files;
  const strip=!!files?.length && files.every(item=>visual(item) && item.file.type.startsWith("image/"));
  attached.classList.toggle("photos",strip);
  attached.replaceChildren();
  files?.forEach((item,i)=>{
    const row=el("div","","draft-file"), file=item.file;
    if(visual(item) || file.type.startsWith("audio/")) {
      const media=localMedia(item);
      if(media instanceof HTMLImageElement) {
        media.draggable=false;
        media.loading=strip && i>4 ? "lazy":"eager";
        const open=button("",()=>strip ? inspectPhoto(files,i) : inspectPhoto([item],0));
        if(strip && files.length>1) sortablePhoto(open,d,i);
        open.className="draft-open";
        if(media.complete && !media.naturalWidth) unavailable(open);
        open.setAttribute("aria-label",files.length===1?"Preview photo":"Preview photo "+(i+1));
        open.append(media);
        row.append(open);
      } else {media.controls=true; row.append(media);}
    } else row.append(icon("file"));
    if(!visual(item)) {
      row.append(el("small",item.duration ? item.voice?"Voice message":"Audio file" : file.name));
      row.title=file.name+" · "+Math.ceil(file.size/1024)+" KiB";
      row.append(el("span",Math.ceil(file.size/1024)+" KiB","file-size"));
    }
    if(i>0) row.append(button("Move "+file.name+" earlier",()=>moveFile(d,i,i-1,strip),"back"));
    row.append(button(item.duration?"Discard recording":"Remove attachment",()=>{
      d.files=files.filter(other=>other!==item);
      if(!i) delete d.attempt;
      delete d.receipt;
      filesChanged();
    },"close"));
    attached.append(row);
  });
  if(strip) attached.scrollLeft=oldScroll;
}

// Keep local messages visible until the gateway echoes the new row. A slow
// refresh must never turn into a second send, even if its response is lost.
function releaseDelivered(id:string) {
  const entry=delivered.get(id);
  if(!entry) return;
  clearTimeout(entry.timer);
  entry.row.remove();
  delivered.delete(id);
  releaseUnused();
}
function handoff(row:HTMLElement,local:HTMLImageElement) {
  const frame=row.querySelector<HTMLElement>(".visual.still[aria-busy]");
  const remote=frame?.querySelector<HTMLImageElement>(".photo img");
  if(!frame || !remote || !local.naturalWidth) return;
  frame.style.setProperty("--photo-ratio",String(local.naturalWidth/local.naturalHeight));
  local.className="local-echo";
  local.alt="";
  frame.append(local);
  const done=()=>{local.remove();releaseUnused();};
  remote.addEventListener("load",done,{once:true});
  remote.addEventListener("error",done,{once:true});
}
// The socket can expose our local transaction before /send returns.
// Transfer just its presentation. Only the request can advance the queue.
function echoFor(transaction?:string) {
  return transaction ? log.querySelector<HTMLElement>('article.mine[data-transaction="'+CSS.escape(transaction)+'"]') : null;
}
export function acknowledgeMessages(history:HTMLElement) {
  for(const pending of outbox.querySelectorAll<HTMLElement>("article[data-transaction]")) {
    const echo=echoFor(pending.dataset.transaction);
    if(!echo) continue;
    const photo=pending.querySelector("img");
    if(photo) handoff(echo,photo);
    pending.remove();
  }
  for(const [id,entry] of delivered) {
    const row=history.querySelector<HTMLElement>('article[data-id="'+CSS.escape(id)+'"]');
    if(!row) continue;
    const photo=entry.row.querySelector("img");
    if(photo) handoff(row,photo);
    releaseDelivered(id);
  }
  releaseUnused();
}
function waiting(status:HTMLElement,label:string) {
  status.textContent="";
  status.className="delivery accepted";
  status.setAttribute("role","img");
  status.setAttribute("aria-label",label);
  status.title=label;
}
function rememberSent(id:string) {
  // Only the queue head is sending. The draft text may match another row.
  const status=outbox.querySelector<HTMLElement>(".sending-status");
  const row=status?.closest("article");
  if(!status || !row) return;
  const echo=log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(id)+'"]');
  if(echo) {
    const photo=row.querySelector("img");
    if(photo) handoff(echo,photo);
    return;
  }
  waiting(status,"Waiting for message sync");
  delivered.set(id,{row,timer:window.setTimeout(()=>{
    status.className="";
    status.removeAttribute("role");
    status.removeAttribute("aria-label");
    status.removeAttribute("title");
    status.textContent="Waiting for sync";
    status.after(button("Dismiss",()=>releaseDelivered(id)));
  },10000)});
}

function pendingBubbles(chat:string) {
  const queue=queues.get(chat);
  renderedQueue=queue;
  outbox.replaceChildren(...Array.from(delivered.values(),entry=>entry.row));
  if(!queue) {releaseUnused();return;}
  for(const d of queue) {
    const items=d.files?.length ? d.files : [undefined];
    items.forEach((item,i)=>{
      const row=el("article","","mine"), bubble=el("div","","bubble");
      const head=!i && d===queue[0];
      if(head && !d.failed && d.attempt) {
        row.dataset.transaction=d.attempt.transactionID;
        if(echoFor(d.attempt.transactionID)) return;
      }
      const info=el("div","","pending-info");
      if(item && visual(item)) {
        const media=localMedia(item);
        if(media instanceof HTMLVideoElement) media.controls=false;
        bubble.append(media);
      } else if(item) info.append(el("p",item.file.name));

      const status=el("small",head?d.receipt || "Sending…":"Queued");
      if(head && !d.failed && !d.uploading) waiting(status,"Sending");
      if(head) status.classList.add("sending-status");
      if(!item && !d.failed && d.queuedAt) {
        const body=el("p","","captioned"),time=el("time",clock(d.queuedAt));
        time.dateTime=d.queuedAt;
        time.append(status);
        body.append(el("span",d.text,"pending-text"),time);
        bubble.append(body);
        row.append(bubble);
        outbox.append(row);
        return;
      }
      if(!i && d.text) info.append(el("p",d.text,"pending-text"));
      info.append(status);
      if(head && d.uploading) {
        const progress=el("progress");
        progress.max=100;
        progress.setAttribute("aria-label","Upload progress");
        info.append(progress);
        row.append(button("Cancel upload",()=>d.uploading?.abort(),"close"));
      }
      if(head && d.failed) {
        info.append(button("Retry",()=>void drain(chat,queue)),button("Dismiss",()=>{
          queue.shift();
          if(queue.length) void drain(chat,queue);
          else {queues.delete(chat);composer();}
        }));
      }
      bubble.append(info);
      row.append(bubble);
      outbox.append(row);
    });
  }
  releaseUnused();
  // Keep the current upload and its cancel/retry actions in reach during a batch.
  if(delivered.size) {
    const head=outbox.querySelector<HTMLElement>(".sending-status")?.closest("article");
    if(head) outbox.scrollTop+=head.getBoundingClientRect().top-outbox.getBoundingClientRect().top;
  }
}

export function composer() {
  const d=current();
  if(!d) return;
  const atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<12;
  const busy=!!recording;
  if(symbols) {
    symbols.toggle.hidden=busy;
    if(busy) symbols.close();
  }
  formatPreview.hidden=busy || !d.marks?.length;
  formatPreview.replaceChildren();
  if(!formatPreview.hidden) formattedText(formatPreview,d);
  draft.disabled=draft.hidden=get("#attach").hidden=busy;
  draft.required=!d.files?.length;
  const empty=!d.text.trim() && !d.files?.length;
  mic.hidden=busy ? !held : !empty || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode;
  hint.hidden=!busy;
  hint.textContent=!busy?"":held?"← Cancel    ↑ Lock":d.receipt || "";
  pause.hidden=stop.hidden=discard.hidden=!busy || !!held;
  pause.disabled=stop.disabled=!recording?.ready;
  pause.textContent=recording?.paused?"Resume":"Pause";
  pause.setAttribute("aria-label",pause.textContent+" recording");
  send.hidden=!mic.hidden || !!recording;
  const audio=ui.active()?.network!=="Telegram" && asAudio(d.files?.[0]?.file);
  const sticker=d.files?.[0]?.type==="sticker";
  const captionBlocked=(audio || sticker) && !!d.text.trim();
  send.disabled=busy || empty || captionBlocked;
  get<HTMLButtonElement>("#attach").disabled=busy;
  const changedFiles=previews!==d.files;
  showPreview(d);
  if(audio) draft.placeholder="audio without caption";
  if(renderedQueue!==queues.get(ui.active()!.id)) pendingBubbles(ui.active()!.id);
  else if(changedFiles) releaseUnused();
  draftWarning(writes.get(ui.active()!.id)?.failed);
  const noCaption=sticker?"Stickers cannot include a caption.":"WhatsApp drops audio captions.";
  receipt.textContent=busy && !held?"":captionBlocked?noCaption+" Remove the text or move another file first.":d.receipt || "";
  const box=get("#quote");
  box.hidden=!d.reply;
  if(d.reply) {
    const reply=d.reply;
    loadQuote(d,reply);
    const quote=ui.quote(reply);
    const jump=button("Go to original message",()=>ui.jumpReply?.(reply));
    jump.className="reply-preview";
    jump.setAttribute("aria-label","Go to original message");
    jump.replaceChildren(quote);
    jump.disabled=busy;
    box.replaceChildren(ui.jumpReply?jump:quote,button("Cancel reply",()=>{
      delete d.reply; delete d.attempt; saveDraft(ui.active()!.id); composer();
    },"close"));
  } else box.replaceChildren();
  draft.style.height="auto";
  draft.style.height=draft.scrollHeight+"px";
  if(atEnd) log.scrollTop=log.scrollHeight;
}

// Only the head of the queue can have an ambiguous result. Advance it
// after the bridge confirms its transaction, keeping that ID across retries.
function enqueue(chat:string,d:Draft) {
  const q=queues.get(chat) ?? [];
  queues.set(chat,q);
  d.queuedAt=new Date().toISOString();
  symbols?.close();
  q.push(d);
  renderedQueue=undefined;
  drafts.set(chat,{text:""});
  draft.value="";
  saveDraft(chat,true);
  composer();
  if(!phone.matches) draft.focus();
  if(q.length===1) void drain(chat,q);
}

async function drain(chat:string,q:Draft[]) {
  const d=q[0];
  delete d.failed;
  const active=()=>ui.active()?.id===chat && queues.get(chat)===q;
  const repaint=()=>{
    if(!active()) return;
    const follow=log.scrollHeight-log.clientHeight-log.scrollTop<12;
    pendingBubbles(chat);
    if(follow) log.scrollTop=log.scrollHeight;
  };
  let accepted=false;
  try {
    do {
      const item=d.files?.[0];
      const attempt=d.attempt??={transactionID:crypto.randomUUID()};
      if(item && !attempt.attachment) {
        d.uploading=new AbortController();
        d.receipt="Uploading…";
        repaint();
        const {file,...metadata}=item;
        const uploaded=await upload(chat,file,percent=>{
          d.receipt=percent===100?"Finishing upload…":"Uploading "+percent+"%";
          if(active()) {
            const status=outbox.querySelector(".sending-status");
            const bar=outbox.querySelector("progress");
            if(status && status.textContent!==d.receipt) status.textContent=d.receipt;
            if(bar) bar.value=percent;
          }
        },d.uploading.signal);
        d.uploading.signal.throwIfAborted();
        if(uploaded.type==="audio" && !asAudio(file)) uploaded.type="file";
        attempt.attachment={...uploaded,...metadata};
        delete d.uploading;
      }
      d.receipt="Sending…";
      repaint();
      const result=await call<{messageID:string}>("send",{chat,text:d.text,marks:d.marks,message:d.reply?.id,...attempt});
      if(!result.messageID) throw Error("unexpected send response");
      if(active()) rememberSent(result.messageID);
      accepted=true;
      delete d.attempt;
      d.files=d.files?.slice(1);
      d.text="";
      delete d.marks;
      delete d.reply;
      if(queues.get(chat)!==q) return;
    } while(d.files?.length);
    q.shift();
  } catch(error) {
    d.failed=true;
    if(error instanceof Rejected && d.attempt) d.attempt.transactionID=crypto.randomUUID();
    d.receipt=(accepted?"Earlier files were sent. ":"")+
      (error instanceof Rejected ? error.message+" Check the conversation before retrying." : d.uploading ? d.uploading.signal.aborted?"Upload cancelled. Remaining files kept.":"Upload failed. Remaining files kept."
        :"Send unconfirmed. "+(error instanceof SendError?error.message+" ":"")+"Check the conversation before retrying.");
  } finally {
    delete d.uploading;
    if(queues.get(chat)===q) {
      const next=drafts.get(chat)!;
      // Never overwrite text entered while the failed request was in flight.
      if(d.failed && q.length===1 && !next.text && !next.reply && !next.files?.length && !(active() && recording)) {
        q.shift();
        drafts.set(chat,d);
        if(active()) draft.value=d.text;
        saveDraft(chat);
      }
      if(!q.length) queues.delete(chat);
      if(ui.active()?.id===chat) {
        if(q.length) renderedQueue=undefined;
        composer();
      }
      if(accepted) ui.accepted(chat);
      if(q.length && !d.failed) void drain(chat,q);
    }
  }
}

function attach(files:File[],chat=ui.active()?.id,d=current(),type?:Item["type"]) {
  if(!chat || !d || drafts.get(chat)!==d || !files.length) return;
  const visible=chat===ui.active()?.id;
  if(visible && (recording || ui.active()?.isReadOnly || compose.hidden)) return;
  if(files.some(f=>!f.size || f.size>limit)) d.receipt="Choose nonempty files up to 16 MiB each";
  else {
    if(!d.files?.length) delete d.attempt;
    const added=files.map((file):Item=>{
      const kind=type ?? (file.type==="image/gif"?"gif":undefined);
      return kind?{file,type:kind}:{file};
    });
    d.files=[...d.files ?? [],...added];
    delete d.receipt;
  }
  if(!visible) {
    document.dispatchEvent(new CustomEvent("draftchange",{detail:chat}));
    return;
  }
  filesChanged();
  if(!d.receipt && attached.classList.contains("photos") && d.files && d.files.length>files.length)
    attached.scrollLeft=attached.scrollWidth;
}

export function setupComposer(callbacks:Callbacks) {
  ui=callbacks;
  outbox.id="outbox";
  outbox.setAttribute("role","status");
  receipt.before(outbox,warning);
  send.before(hint,mic,discard,pause,stop);
  recordingGestures();
  function mark(style:NonNullable<Message["marks"]>[number]["style"]|"Clear") {
    const d=current(),from=draft.selectionStart,to=draft.selectionEnd;
    if(!d || from===to || recording) return;
    const marks=(d.marks ?? []).filter(m=>m.to<=from || m.from>=to);
    if(style!=="Clear") marks.push({from,to,style});
    d.marks=marks.sort((a,b)=>a.from-b.from);
    delete d.attempt;
    composer();
  }
  clip.before(formatPreview);
  symbols=symbolMenu(draft,()=>ui.recent?.() ?? [],(file,type)=>attach([file],ui.active()?.id,current(),type),mark);

  picker.multiple=true;
  // A native picker can finish after navigation. Preserve the originating
  // draft, and never add files to a different chat or an already-sent draft.
  let owner:{chat:string;draft:Draft}|undefined;
  document.addEventListener("beforeappupdate",event=>{
    if(owner || recording || queues.size || draft.value ||
      [...drafts.values()].some(d=>d.files?.length || d.failed || d.attempt) ||
      [...writes].some(([id,w])=>w.busy || w.dirty || w.failed || drafts.get(id)?.text || drafts.get(id)?.reply))
      event.preventDefault();
  });
  // Keep the keyboard and selection in place until a source is chosen.
  clip.onmousedown=e=>e.preventDefault();
  let start:PointerEvent|undefined, heldClip=false;
  function more() {
    heldClip=true;
    showChoices(true);
  }
  clip.onpointerdown=e=>{
    cancelHold();
    heldClip=false;
    if(e.isPrimary && e.pointerType==="touch" && choices.hidden) {
      start=e;
      clipHold=window.setTimeout(more,500);
    }
  };
  clip.onpointermove=e=>{
    if(clipHold && start && Math.hypot(e.clientX-start.clientX,e.clientY-start.clientY)>9) {
      cancelHold();
      heldClip=true;
    }
  };
  clip.onpointerup=clip.onpointercancel=clip.onpointerleave=clip.onlostpointercapture=cancelHold;
  window.addEventListener("blur",cancelHold);
  clip.oncontextmenu=e=>{e.preventDefault();more();};
  clip.onclick=e=>{
    if(heldClip && e.detail){heldClip=false;return;}
    if(!choices.hidden || !phone.matches || !e.detail) showChoices(choices.hidden);
    else pick("media");
    if(!e.detail && !choices.hidden) choices.querySelector("button")?.focus();
  };
  document.addEventListener("pointerdown",e=>{
    if(!choices.hidden && !clip.contains(e.target as Node) && !choices.contains(e.target as Node)) showChoices(false);
  },true);
  document.addEventListener("keydown",e=>{
    if(choices.hidden) return;
    if(e.key==="Escape"){
      e.preventDefault();
      e.stopPropagation();
      if(choices.contains(document.activeElement)) clip.focus();
      showChoices(false);
    } else if(choices.contains(document.activeElement) && (e.key==="ArrowDown" || e.key==="ArrowUp")) {
      e.preventDefault();
      const options=Array.from(choices.querySelectorAll("button"));
      const i=options.findIndex(node=>node===document.activeElement);
      options[(i+(e.key==="ArrowDown"?1:-1)+options.length)%options.length].focus();
    } else if(e.target===draft) showChoices(false);
  },true);
  choices.addEventListener("focusout",e=>{
    if(!choices.contains(e.relatedTarget as Node) && e.relatedTarget!==clip) showChoices(false);
  });
  choices.onclick=e=>{
    const source=(e.target as Element).closest("button")?.dataset.source;
    if(source) pick(source);
  };
  function pick(source:string) {
    showChoices(false);
    const chat=ui.active(), d=current();
    if(!chat || chat.isReadOnly || !d) return;
    owner={chat:chat.id,draft:d};
    picker.accept=source==="file"?"":"image/*,video/*";
    picker.multiple=source!=="camera";
    if(source==="camera") picker.setAttribute("capture","environment");
    else picker.removeAttribute("capture");
    picker.click();
  }
  picker.oncancel=()=>{owner=undefined;};
  picker.onchange=()=>{
    attach(Array.from(picker.files ?? []),owner?.chat,owner?.draft);
    picker.value="";
    owner=undefined;
  };
  function receive(data:DataTransfer) {
    const chat=ui.active()?.id,d=current();
    if(!chat || !d) return;
    void droppedFiles(data).then(files=>attach(files,chat,d));
  }
  draft.onpaste=e=>{
    if(e.clipboardData?.files.length) {e.preventDefault();receive(e.clipboardData);}
  };
  const thread=get("#thread");
  thread.ondragover=e=>{if(e.dataTransfer?.types.includes("Files")) e.preventDefault();};
  thread.ondrop=e=>{
    if(e.dataTransfer?.files.length) {e.preventDefault();receive(e.dataTransfer);}
  };
  draft.oninput=()=>{
    const d=current();
    if(!d) return;
    if(d.marks) d.marks=adjustMarks(d.marks,d.text,draft.value);
    d.text=draft.value;
    saveDraft(ui.active()!.id);
    delete d.attempt;
    delete d.receipt;
    composer();
  };
  draft.onkeydown=e=>{
    if(!e.isComposing && (e.metaKey || e.ctrlKey) && !e.altKey && draft.selectionStart!==draft.selectionEnd) {
      const key=e.key.toLowerCase();
      const style=key==="b"?"Bold":key==="i"?"Italic":undefined;
      if(style) { e.preventDefault();mark(style);return; }
    }
    if(e.key==="ArrowUp" && !e.isComposing && !e.shiftKey && !draft.value && !current()?.files?.length && !current()?.reply) {
      const last=ui.latestEditable?.();
      if(last?.canEdit) { e.preventDefault(); edit(last); }
    }
    if(e.key==="Enter" && !e.shiftKey && !e.isComposing && !phone.matches) {
      e.preventDefault();
      compose.requestSubmit();
    }
  };
  compose.onsubmit=e=>{
    e.preventDefault();
    const chat=ui.active(),d=current();
    if(!chat || !d || chat.isReadOnly || send.disabled || recording || (!d.text.trim() && !d.files?.length)) return;
    enqueue(chat.id,d);
  };
  const flushDrafts=()=>{
    for(const chat of writes.keys()) void flush(chat);
  };
  document.addEventListener("visibilitychange",()=>{
    if(!document.hidden) return;
    flushDrafts();
    if(held || !recording?.ready) recording?.finish(false);
    else if(recording && !recording.paused) recording.togglePause();
  });
  window.addEventListener("pagehide",()=>{flushDrafts();recording?.finish(false);});
}

// Permission, recording and finalisation all belong to the originating
// draft. Navigating away discards the recording, even during permission UI.
async function record() {
  const d=current();
  if(!d || recording || ui.active()?.isReadOnly || compose.hidden || d.files?.length || d.text.trim()) return;
  let stream:MediaStream|undefined, node:AudioWorkletNode|undefined;
  let encoder:import("@audio/encode-opus").StreamEncoder|undefined;
  const context=new AudioContext(), parts:BlobPart[]=[], waveform:number[]=[];
  let frames=0, bytes=0, stopping=false;
  const end=(status:string)=>{
    stream?.getTracks().forEach(track=>track.stop());
    node?.port.close();
    node?.disconnect();
    encoder?.free();
    if(context.state!=="closed") void context.close();
    if(recording!==session) return;
    recording=undefined;
    held=undefined;
    d.receipt=status;
    if(current()===d) composer();
  };
  const updateTime=()=>{
    const seconds=Math.floor(frames/context.sampleRate);
    const status=(session.paused?"Paused ":"Recording ")+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
    if(d.receipt!==status) d.receipt=(held?receipt:hint).textContent=status;
  };
  const session={ready:false,paused:false,togglePause() {
    if(!node || !stream || stopping) return;
    session.paused=!session.paused;
    stream.getAudioTracks().forEach(track=>track.enabled=!session.paused);
    node.port.postMessage(session.paused?"pause":"resume");
    updateTime();
    composer();
  },finish(keep:boolean) {
    if(!keep || !node) return end("");
    if(stopping) return;
    stopping=true;
    session.ready=false;
    composer();
    stream?.getTracks().forEach(track=>track.stop());
    node.port.postMessage("stop");
  }};
  const append=(chunk:Uint8Array)=>{
    if(!chunk.length) return;
    parts.push(chunk as Uint8Array<ArrayBuffer>);
    bytes+=chunk.length;
    if(bytes>limit) throw Error("Recording exceeds 16 MiB");
  };
  recording=session;
  d.receipt="Waiting for microphone…";
  composer();
  try {
    await context.resume();
    if(recording!==session) return;
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});
    if(recording!==session) return end("");
    const url="/opus-encode.js";
    const {default:opus}:typeof import("@audio/encode-opus")=await import(url);
    if(recording!==session) return;
    await context.audioWorklet.addModule("/voice.js");
    if(recording!==session) return;
    encoder=await opus({sampleRate:context.sampleRate,channels:1,application:"voip",bitrate:32});
    if(recording!==session) return end("");
    node=new AudioWorkletNode(context,"microphone",{channelCount:1,channelCountMode:"explicit"});
    node.onprocessorerror=()=>end("Recording interrupted. Try again.");
    stream.getAudioTracks()[0].onended=()=>end("Microphone disconnected. Try again.");
    node.port.onmessage=({data}:MessageEvent<Float32Array|null>)=>{
      if(recording!==session || !encoder) return;
      try {
        if(!data) {
          if(!frames) return end("Recording was empty. Try again.");
          append(encoder.flush());
          const duration=Math.max(1,Math.round(frames*1000/context.sampleRate));
          const count=Math.min(64,waveform.length);
          const peaks=Array.from({length:count},(_,i)=>waveform
            .slice(Math.floor(i*waveform.length/count),Math.floor((i+1)*waveform.length/count))
            .reduce((a,b)=>Math.max(a,b),0));
          const file=new File(parts,"recording.ogg",{type:"audio/ogg"});
          d.files=[{file,duration,waveform:peaks,voice:true}];
          delete d.attempt;
          return end("");
        }
        append(encoder.encode([data]));
        frames+=data.length;
        const peak=data.reduce((high,value)=>Math.max(high,Math.abs(value)),0);
        waveform.push(Math.min(1024,Math.round(peak*1024)));
        updateTime();
      } catch { end(bytes>limit?"Recording exceeds 16 MiB. Try a shorter message.":"Couldn’t encode audio. Try again."); }
    };
    session.ready=true;
    updateTime();
    composer();
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
  } catch { end("Couldn’t start recording. Check microphone access."); }
}
