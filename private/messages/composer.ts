import {Rejected, SendError} from "./connection.ts";
import { type Message, type Chat, get, button, el, icon } from "./ui.ts";
import { call, edit, upload } from "./actions.ts";

type Item = {file:File; voice?:boolean; duration?:number; waveform?:number[]};
type Draft = {
  files?:Item[]; text:string; reply?:Message; failed?:boolean; receipt?:string;
  uploading?:AbortController;
  attempt?:{transactionID:string; attachment?:Awaited<ReturnType<typeof upload>>};
};
type Callbacks = {jumpReply?:(m:Message)=>void;latestEditable?:()=>Message|undefined; active:()=>Chat|undefined; quote:(m:Message)=>HTMLElement; accepted:(chat:string)=>void};
export const drafts=new Map<string,Draft>();
export const compose=get<HTMLFormElement>("#compose"), draft=get<HTMLTextAreaElement>("#compose textarea");
const log=get("#history"), receipt=get("#receipt"), attached=get("#attached"), outbox=el("div");
const send=get<HTMLButtonElement>("#send"), picker=get<HTMLInputElement>("#file");
const phone=matchMedia("(max-width:720px)"), limit=16*1024*1024;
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
const urls:string[]=[];
const queues=new Map<string,Draft[]>();
type SavedDraft={text:string;reply?:string};
const writes=new Map<string,{timer?:number;busy?:boolean;dirty?:boolean;failed?:boolean}>();

export function restoreDrafts(saved:Record<string,SavedDraft>={}) {
  for(const [chat,value] of Object.entries(saved)) {
    if(writes.has(chat)) continue;
    const d=drafts.get(chat) ?? {text:""};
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
      d.reply=match;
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

function releasePreviews() {
  attached.replaceChildren();
  urls.splice(0).forEach(url=>URL.revokeObjectURL(url));
  previews=undefined;
}

export function clearPreview() {
  recording?.finish(false);
  releasePreviews();
  outbox.replaceChildren();
}

function showPreview(d:Draft) {
  const files=d.files;
  attached.hidden=!files?.length;
  draft.placeholder=files?.length ? files.length>1?"caption for first file":"add a caption" : "message";
  if(files===previews) return;
  releasePreviews();
  previews=files;
  files?.forEach((item,i)=>{
    const row=el("div","","draft-file"), file=item.file;
    const kind=file.type.split("/")[0];
    if(kind==="image" || kind==="video" || kind==="audio") {
      const media=kind==="image"?el("img"):kind==="video"?el("video"):el("audio");
      if(media instanceof HTMLMediaElement) media.controls=true;
      if(media instanceof HTMLVideoElement) media.playsInline=true;
      media.src=URL.createObjectURL(file);
      urls.push(media.src);
      row.append(media);
    } else row.append(icon("file"));
    row.append(el("small",item.duration ? item.voice?"Voice message":"Audio file" : file.name));
    row.title=file.name+" · "+Math.ceil(file.size/1024)+" KiB";
    row.append(el("span",Math.ceil(file.size/1024)+" KiB","file-size"));
    if(i>0) row.append(button("Move "+file.name+" earlier",()=>{
      const next=files.slice();
      next.splice(i,1);
      next.splice(i-1,0,item);
      d.files=next;
      if(i===1) delete d.attempt;
      composer();
    },"back"));
    row.append(button(item.duration?"Discard recording":"Remove attachment",()=>{
      d.files=files.filter(other=>other!==item);
      if(!i) delete d.attempt;
      delete d.receipt;
      composer();
    },"close"));
    attached.append(row);
  });
}

function pendingBubbles(chat:string) {
  outbox.replaceChildren();
  const queue=queues.get(chat);
  if(!queue) return;
  for(const d of queue) {
    const items=d.files?.length ? d.files : [undefined];
    items.forEach((item,i)=>{
      const row=el("article","","mine"), bubble=el("div","","bubble");
      if(item) bubble.append(el("p",item.file.name));
      if(!i && d.text) bubble.append(el("p",d.text));
      const head=!i && d===queue[0];
      bubble.append(el("small",head?d.receipt:"Queued"));
      if(head && d.uploading) bubble.append(button("Cancel upload",()=>d.uploading?.abort()));
      if(head && d.failed) {
        bubble.append(button("Retry",()=>void drain(chat,queue)),button("Dismiss",()=>{
          queue.shift();
          if(queue.length) void drain(chat,queue);
          else {queues.delete(chat);composer();}
        }));
      }
      row.append(bubble);
      outbox.append(row);
    });
  }
}

export function composer() {
  const d=current();
  if(!d) return;
  const atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<12;
  const busy=!!recording;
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
  const audio=asAudio(d.files?.[0]?.file);
  const captionBlocked=audio && !!d.text.trim();
  send.disabled=busy || empty || captionBlocked;
  get<HTMLButtonElement>("#attach").disabled=busy;
  showPreview(d);
  if(audio) draft.placeholder="audio without caption";
  pendingBubbles(ui.active()!.id);
  draftWarning(writes.get(ui.active()!.id)?.failed);
  receipt.textContent=busy && !held?"":captionBlocked?"WhatsApp drops audio captions. Remove the text or move another file first.":d.receipt || "";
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
  q.push(d);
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
  const repaint=()=>{if(active()) pendingBubbles(chat);};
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
        const uploaded=await upload(file,percent=>{
          d.receipt=percent===100?"Finishing upload…":"Uploading "+percent+"%";
          if(active() && outbox.querySelector("small")) outbox.querySelector("small")!.textContent=d.receipt;
        },d.uploading.signal);
        d.uploading.signal.throwIfAborted();
        if(uploaded.type==="audio" && !asAudio(file)) uploaded.type="file";
        attempt.attachment={...uploaded,...metadata};
        delete d.uploading;
      }
      d.receipt="Sending…";
      repaint();
      const result=await call<{messageID:string}>("send",{chat,text:d.text,message:d.reply?.id,...attempt});
      if(!result.messageID) throw Error("unexpected send response");
      accepted=true;
      delete d.attempt;
      d.files=d.files?.slice(1);
      d.text="";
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
      if(ui.active()?.id===chat) composer();
      if(accepted) ui.accepted(chat);
      if(q.length && !d.failed) void drain(chat,q);
    }
  }
}

function attach(files:File[]) {
  const d=current();
  if(!d || recording || ui.active()?.isReadOnly || compose.hidden || !files.length) return;
  if(files.some(f=>!f.size || f.size>limit)) d.receipt="Choose nonempty files up to 16 MiB each";
  else {
    if(!d.files?.length) delete d.attempt;
    d.files=[...d.files ?? [],...files.map(file=>({file}))];
    delete d.receipt;
  }
  composer();
}

export function setupComposer(callbacks:Callbacks) {
  ui=callbacks;
  outbox.id="outbox";
  outbox.setAttribute("role","status");
  receipt.before(outbox,warning);
  send.before(hint,mic,discard,pause,stop);
  recordingGestures();
  picker.multiple=true;
  get("#attach").onclick=()=>picker.click();
  picker.onchange=()=>{attach(Array.from(picker.files ?? []));picker.value="";};
  draft.onpaste=e=>{
    if(e.clipboardData?.files.length) {e.preventDefault();attach(Array.from(e.clipboardData.files));}
  };
  const thread=get("#thread");
  thread.ondragover=e=>{if(e.dataTransfer?.types.includes("Files")) e.preventDefault();};
  thread.ondrop=e=>{
    if(e.dataTransfer?.files.length) {e.preventDefault();attach(Array.from(e.dataTransfer.files));}
  };
  draft.oninput=()=>{
    const d=current();
    if(!d) return;
    d.text=draft.value;
    saveDraft(ui.active()!.id);
    delete d.attempt;
    delete d.receipt;
    composer();
  };
  draft.onkeydown=e=>{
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
