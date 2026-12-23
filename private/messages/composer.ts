import {SendError} from "./connection.ts";
import { type Message, type Chat, get, button, el, icon } from "./ui.ts";
import { call, upload } from "./actions.ts";

type Item = {file:File; voice?:boolean; duration?:number; waveform?:number[]};
type Draft = {
  files?:Item[]; text:string; reply?:Message; pending?:boolean; receipt?:string;
  uploading?:AbortController;
  attempt?:{transactionID:string; attachment?:Awaited<ReturnType<typeof upload>>};
};
type Callbacks = {active:()=>Chat|undefined; quote:(m:Message)=>HTMLElement; accepted:(chat:string)=>void};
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
const mic=button("Record voice message",()=>void record(),"mic");
const stop=button("Stop recording",()=>recording?.finish(true),"stop");
const discard=button("Discard recording",()=>recording?.finish(false),"close");
let recording:{finish:(keep:boolean)=>void}|undefined;
let previews:Item[]|undefined;
const urls:string[]=[];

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
  const files=d.pending ? undefined : d.files;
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

function pendingBubbles(d:Draft) {
  outbox.replaceChildren();
  if(!d.pending) return;
  const items=d.files?.length ? d.files : [undefined];
  items.forEach((item,i)=>{
    const row=el("article","","mine"), bubble=el("div","","bubble");
    if(item) bubble.append(el("p",item.file.name));
    if(!i && d.text) bubble.append(el("p",d.text));
    bubble.append(el("small",i?"Queued":d.receipt));
    if(!i && d.uploading) bubble.append(button("Cancel upload",()=>d.uploading?.abort()));
    row.append(bubble);
    outbox.append(row);
  });
}

export function composer() {
  const d=current();
  if(!d) return;
  const atEnd=log.scrollHeight-log.clientHeight-log.scrollTop<12;
  const busy=!!d.pending || !!recording;
  draft.disabled=busy;
  draft.required=!d.files?.length;
  const empty=!d.text.trim() && !d.files?.length;
  mic.hidden=busy || !empty || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode;
  stop.hidden=discard.hidden=!recording;
  send.hidden=!mic.hidden || !!recording;
  const audio=asAudio(d.files?.[0]?.file);
  const captionBlocked=audio && !!d.text.trim();
  send.disabled=busy || empty || captionBlocked;
  get<HTMLButtonElement>("#attach").disabled=busy;
  showPreview(d);
  if(audio) draft.placeholder="audio without caption";
  pendingBubbles(d);
  receipt.textContent=d.pending?"":captionBlocked?"WhatsApp drops audio captions. Remove the text or move another file first.":d.receipt || "";
  const box=get("#quote");
  box.hidden=!d.reply || !!d.pending;
  if(d.reply) box.replaceChildren(ui.quote(d.reply),button("Cancel reply",()=>{
    delete d.reply; delete d.attempt; composer();
  },"close"));
  draft.style.height="auto";
  draft.style.height=draft.scrollHeight+"px";
  if(atEnd) log.scrollTop=log.scrollHeight;
}

// Only the head of the queue can have an ambiguous result. Advance it
// after Matrix acknowledges its transaction, keeping that ID across retries.
async function submit(chat:string,d:Draft) {
  d.pending=true;
  let accepted=false;
  try {
    do {
      const item=d.files?.[0];
      const attempt=d.attempt??={transactionID:crypto.randomUUID()};
      if(item && !attempt.attachment) {
        d.uploading=new AbortController();
        d.receipt="Uploading…";
        if(current()===d) composer();
        const {file,...metadata}=item;
        const uploaded=await upload(file,percent=>{
          d.receipt=percent===100?"Finishing upload…":"Uploading "+percent+"%";
          if(current()===d && outbox.querySelector("small")) outbox.querySelector("small")!.textContent=d.receipt;
        },d.uploading.signal);
        d.uploading.signal.throwIfAborted();
        if(uploaded.type==="audio" && !asAudio(file)) uploaded.type="file";
        attempt.attachment={...uploaded,...metadata};
        delete d.uploading;
      }
      d.receipt="Sending…";
      if(current()===d) composer();
      const result=await call<{messageID:string}>("send",{chat,text:d.text,message:d.reply?.id,...attempt});
      if(!result.messageID) throw Error("unexpected send response");
      accepted=true;
      delete d.attempt;
      d.files=d.files?.slice(1);
      d.text="";
      delete d.reply;
      if(current()===d) draft.value="";
    } while(d.files?.length);
    delete d.receipt;
  } catch(error) {
    d.receipt=(accepted?"Earlier files were queued. ":"")+
      (d.uploading ? d.uploading.signal.aborted?"Upload cancelled. Remaining files kept.":"Upload failed. Remaining files kept."
        :"Send unconfirmed. "+(error instanceof SendError?error.message+" ":"")+"Check the conversation before retrying.");
  } finally {
    delete d.uploading;
    d.pending=false;
    if(current()===d) { composer(); if(!phone.matches) draft.focus(); }
    if(accepted) ui.accepted(chat);
  }
}

function attach(files:File[]) {
  const d=current();
  if(!d || d.pending || recording || ui.active()?.isReadOnly || compose.hidden || !files.length) return;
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
  receipt.before(outbox);
  send.before(mic,discard,stop);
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
    delete d.attempt;
    delete d.receipt;
    composer();
  };
  draft.onkeydown=e=>{
    if(e.key==="Enter" && !e.shiftKey && !e.isComposing && !phone.matches) {
      e.preventDefault();
      compose.requestSubmit();
    }
  };
  compose.onsubmit=e=>{
    e.preventDefault();
    const chat=ui.active(),d=current();
    if(!chat || !d || chat.isReadOnly || send.disabled || d.pending || recording || (!d.text.trim() && !d.files?.length)) return;
    void submit(chat.id,d);
  };
  window.addEventListener("pagehide",()=>recording?.finish(false));
}

// Permission, recording and finalisation all belong to the originating
// draft. Navigating away discards the recording, even during permission UI.
async function record() {
  const d=current();
  if(!d || d.pending || recording || ui.active()?.isReadOnly) return;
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
    d.receipt=status;
    if(current()===d) composer();
  };
  const session={finish(keep:boolean) {
    if(!keep || !node) return end("");
    if(stopping) return;
    stopping=true;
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
        const seconds=Math.floor(frames/context.sampleRate);
        const status="Recording "+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
        if(d.receipt!==status) d.receipt=receipt.textContent=status;
      } catch { end(bytes>limit?"Recording exceeds 16 MiB. Try a shorter message.":"Couldn’t encode audio. Try again."); }
    };
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
  } catch { end("Couldn’t start recording. Check microphone access."); }
}
