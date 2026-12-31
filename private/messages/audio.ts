import {button,el,icon,type Message} from "./ui.ts";
import {queueVoice,showOriginal,source,displayAuthor} from "./viewer.ts";

export const duration=(seconds:number)=>Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0");
export function playbackIcon(playing:boolean) {
  const svg=icon("file"), path=document.createElementNS(svg.namespaceURI,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  path.setAttribute("d",playing?"M6 4h4v16H6zM14 4h4v16h-4z":"M6 4l13 8-13 8z");
  svg.replaceChildren(path);
  return svg;
}

// Keep the decoder outside the timeline so pagination and navigation cannot interrupt it.
const audio=el("audio"), mini=el("div","","mini-player");
const controls=new WeakMap<Element,()=>void>();
let activeRow:HTMLElement|undefined;
let queued:ReturnType<typeof queueVoice>|undefined;
let active:Message|undefined, rate=1, revision=0, speaker="";
const playMini=button("",toggle), title=button("",()=>{if(active)showOriginal(active);});
const elapsedMini=el("small"), timelineMini=el("div","","mini-track"), seekMini=el("input");
seekMini.type="range";
seekMini.min="0";
seekMini.step="any";
seekMini.setAttribute("aria-label","Seek current recording");
seekMini.oninput=()=>{
  if(active && Number.isFinite(audio.duration)) audio.currentTime=seekMini.valueAsNumber;
};
timelineMini.append(seekMini);
const speedMini=button("1×",changeRate);
speedMini.setAttribute("aria-label","Player speed");
playMini.className="play";
mini.hidden=true;
mini.append(playMini,title,timelineMini,elapsedMini,speedMini,button("Stop playback",stop,"close"));
document.body.append(audio);
const history=document.querySelector("#history")!;
const inbox=document.querySelector("#list")!;
function placePlayer() {
  if(!active) {mini.remove();return;}
  const before=history.closest("section")!.hidden?inbox:history;
  if(mini.nextElementSibling!==before) before.before(mini);
}
placePlayer();
new MutationObserver(placePlayer).observe(history.closest("section")!,{attributes:true,attributeFilter:["hidden"]});
document.addEventListener("sessionexpired",stop);
document.addEventListener("messagechange",e=>{
  const {route,chat,message}=(e as CustomEvent).detail;
  if(route==="delete" && active?.chatID===chat) {
    queued=undefined;
    if(active?.id===message) stop();
  }
});
function stop() {
  revision++;
  queued=undefined;
  active=undefined;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  refreshAll();
}
function changeRate() {
  rate=rate===2?1:rate+.5;
  audio.defaultPlaybackRate=audio.playbackRate=rate;
  refreshAll();
}
function toggle() {
  if(!audio.paused) return audio.pause();
  if(audio.ended) audio.currentTime=0;
  void audio.play().catch(refresh);
}
function load(m:Message) {
  revision++;
  queued=undefined;
  active=m;
  speaker=displayAuthor(m);
  audio.src=source(m);
  audio.playbackRate=rate;
  refreshAll();
}
// Switching recordings and changing the rate affect other rows. A time
// update only affects the playing waveform and the persistent player.
function refreshAll() {
  activeRow=undefined;
  mini.hidden=!active;
  placePlayer();
  title.textContent=active?speaker:"";
  speedMini.textContent=rate+"×";
  for(const node of document.querySelectorAll(".voice")) controls.get(node)?.();
  refreshPlayer();
}
function refreshPlayer() {
  if(!active) return;
  const current=audio.currentTime || 0;
  const total=Number.isFinite(audio.duration)?audio.duration:0;
  const elapsed=duration(current);
  if(elapsedMini.textContent!==elapsed) elapsedMini.textContent=elapsed;
  seekMini.disabled=!total;
  seekMini.max=String(total);
  seekMini.value=String(current);
  seekMini.setAttribute("aria-valuetext",elapsed+" of "+duration(total));
  timelineMini.style.setProperty("--played",(total?100*current/total:0)+"%");
  if(playMini.dataset.state!==String(audio.paused)) {
    playMini.setAttribute("aria-label",audio.paused?"Resume playback":"Pause playback");
    playMini.dataset.state=String(audio.paused);
    playMini.replaceChildren(playbackIcon(!audio.paused));
  }
}
function refresh() {
  refreshPlayer();
  if(activeRow?.isConnected) controls.get(activeRow)?.();
  else activeRow=undefined;
}
audio.onplay=()=>{
  document.querySelectorAll("video").forEach(v=>v.pause());
  refresh();
};
audio.onpause=audio.ontimeupdate=audio.ondurationchange=refresh;
audio.onplaying=()=>{
  if(active?.attachments?.[0].voice) queued??=queueVoice(active);
};
audio.onended=async()=>{
  const token=revision;
  if(!active?.attachments?.[0].voice) return stop();
  const next=await (queued ?? queueVoice(active))().catch(()=>undefined);
  if(revision!==token || !audio.ended) return;
  if(!next) return stop();
  load(next);
  toggle();
};
// Adapted from Telegram Web A (Ajaxy/telegram-tt, GPL-3.0), modified 2026-12-30.
// https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8/src/util/waveform.ts
// Our gateway already decodes both networks. Pool dense samples before
// smoothing so a short peak between two display positions isn't skipped.
function interpolateArray(samples:number[],fitCount:number) {
  const stride=samples.length/fitCount;
  const data=stride<=1?samples:Array.from({length:fitCount},(_,i)=>{
    let high=0;
    const end=Math.floor((i+1)*stride);
    for(let j=Math.floor(i*stride);j<end;j++) high=Math.max(high,samples[j]);
    return high;
  });
  const count=data.length;
  const newData=new Array<number>(count);
  let peak=1;
  for(let i=0;i<count;i++) {
    const value=((data[i-1] ?? data[0])+data[i]+(data[i+1] ?? data[count-1]))/3;
    newData[i]=value;
    if(peak<value) peak=value;
  }
  return {data:newData,peak};
}

export function audioPlayer(root:HTMLElement,m:Message,index:number,failed:()=>void) {
  const file=m.attachments![index];
  root.classList.add("voice");
  const seek=el("input"),speed=button("",changeRate);
  speed.setAttribute("aria-label","Playback speed");
  const track=el("div","","track"),wave=el("div","","wave"),elapsed=el("small");
  const current=()=>active?.chatID===m.chatID && active.id===m.id;
  const play=button("",()=>{
    if(!current()) load(m);
    toggle();
  });
  play.className="play";
  seek.type="range";
  seek.min="0";
  seek.step="any";
  seek.setAttribute("aria-label","Seek audio");
  const {data,peak}=interpolateArray(file.waveform || [],48);
  for(const level of data) {
    const bar=el("i");
    bar.style.height=Math.max(10,100*level/peak)+"%";
    wave.append(bar);
  }
  seek.oninput=()=>{
    const position=seek.valueAsNumber;
    if(!current()) load(m);
    audio.currentTime=position;
    refresh();
  };
  const update=()=>{
    if(current()) {
      activeRow=root;
      if(audio.error) {failed();return;}
    }
    const playing=current() && !audio.paused;
    const position=current()?audio.currentTime:0;
    const total=current() && Number.isFinite(audio.duration)?audio.duration:(file.duration||0)/1000;
    seek.disabled=!total;
    seek.max=String(total);
    seek.value=String(position);
    seek.setAttribute("aria-valuetext",duration(position)+" of "+duration(total));
    wave.style.setProperty("--played",(total?100*position/total:0)+"%");
    elapsed.textContent=position && position<total?duration(position)+" / "+duration(total):total?duration(total):"";
    speed.textContent=rate+"×";
    if(play.getAttribute("aria-label")!==(playing?"Pause audio":"Play audio")) {
      play.setAttribute("aria-label",playing?"Pause audio":"Play audio");
      play.replaceChildren(playbackIcon(playing));
    }
  };
  controls.set(root,update);
  update();
  track.append(wave,seek,elapsed);
  root.append(play,track,speed);
}
audio.onerror=()=>{if(active){refresh();stop();}};
