import {button,el,icon,type Message} from "./ui.ts";
import {adjacent,showOriginal,source,displayAuthor} from "./viewer.ts";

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
let active:Message|undefined, rate=1, revision=0, speaker="";
const playMini=button("",toggle), title=button("",()=>{if(active)showOriginal(active);});
const elapsedMini=el("small");
const speedMini=button("1×",changeRate);
speedMini.setAttribute("aria-label","Player speed");
playMini.className="play";
mini.hidden=true;
mini.append(playMini,title,elapsedMini,speedMini,button("Stop playback",stop,"close"));
document.body.append(audio);
const history=document.querySelector("#history")!;
const inbox=document.querySelector("#list")!;
function placePlayer() {
  const before=history.closest("section")!.hidden?inbox:history;
  if(mini.nextElementSibling!==before) before.before(mini);
}
placePlayer();
new MutationObserver(placePlayer).observe(history.closest("section")!,{attributes:true,attributeFilter:["hidden"]});
document.addEventListener("sessionexpired",stop);
document.addEventListener("messagechange",e=>{
  const {route,chat,message}=(e as CustomEvent).detail;
  if(route==="delete" && active?.chatID===chat && active?.id===message) stop();
});
function stop() {
  revision++;
  active=undefined;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  refresh();
}
function changeRate() {
  rate=rate===2?1:rate+.5;
  audio.defaultPlaybackRate=audio.playbackRate=rate;
  refresh();
}
function toggle() {
  if(!audio.paused) return audio.pause();
  if(audio.ended) audio.currentTime=0;
  void audio.play().catch(refresh);
}
function load(m:Message) {
  revision++;
  active=m;
  speaker=displayAuthor(m);
  audio.src=source(m);
  audio.playbackRate=rate;
  refresh();
}
function refresh() {
  mini.hidden=!active;
  title.textContent=active?speaker:"";
  elapsedMini.textContent=duration(audio.currentTime||0);
  speedMini.textContent=rate+"×";
  playMini.setAttribute("aria-label",audio.paused?"Resume playback":"Pause playback");
  if(playMini.dataset.state!==String(audio.paused)) {
    playMini.dataset.state=String(audio.paused);
    playMini.replaceChildren(playbackIcon(!audio.paused));
  }
  for(const node of document.querySelectorAll(".voice")) controls.get(node)?.();
}
audio.onplay=()=>{
  document.querySelectorAll("video").forEach(v=>v.pause());
  refresh();
};
audio.onpause=audio.ontimeupdate=audio.ondurationchange=refresh;
audio.onended=async()=>{
  const token=revision;
  if(!active?.attachments?.[0].voice) return stop();
  const next=await adjacent(active,1,"voice").catch(()=>undefined);
  if(revision!==token || !audio.ended) return;
  if(!next) return stop();
  load(next);
  toggle();
};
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
  const samples=file.waveform || [];
  const peak=samples.reduce((high,s)=>Math.max(high,s),1);
  const count=Math.min(48,samples.length);
  for(let i=0;i<count;i++) {
    const bar=el("i");
    const level=samples.slice(Math.floor(i*samples.length/count),Math.floor((i+1)*samples.length/count))
      .reduce((high,s)=>Math.max(high,s),0);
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
    if(current() && audio.error) {failed();return;}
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
