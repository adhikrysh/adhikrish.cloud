import {button, download, el, icon, type Message} from "./ui.ts";

type FileInfo = NonNullable<Message["attachments"]>[number];
const duration = (seconds:number) => Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0");

function documentButton(m:Message,index:number) {
  const file=m.attachments![index], name=file.fileName || "Download";
  const b=button(name,()=>download(m,index,b));
  b.className="document";
  b.setAttribute("aria-label",name);
  const label=el("span",name);
  if(file.size) {
    const kb=file.size/1024;
    label.append(el("small",kb<1024?Math.ceil(kb)+" KB":(kb/1024).toFixed(1)+" MB"));
  }
  b.replaceChildren(icon("file"),label);
  return b;
}

function lightbox(src:string,name:string) {
  const dialog=el("dialog","","lightbox"), bar=el("header"), stage=el("div","","stage");
  const image=el("img"), link=el("a","Download");
  image.alt=name;
  image.src=link.href=src;
  link.download=name;
  dialog.setAttribute("aria-label",name);
  const zoom=button("Zoom in",()=>{
    const enlarged=stage.classList.toggle("enlarged");
    zoom.textContent=enlarged?"Zoom out":"Zoom in";
    if(enlarged) {
      stage.scrollLeft=(stage.scrollWidth-stage.clientWidth)/2;
      stage.scrollTop=(stage.scrollHeight-stage.clientHeight)/2;
    }
  });
  image.onclick=()=>zoom.click();
  bar.append(link,zoom,button("Close",()=>dialog.close(),"close"));
  stage.append(image);
  stage.onclick=e=>{if(e.target===stage) dialog.close();};
  dialog.append(bar,stage);
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function playbackIcon(playing:boolean) {
  const svg=icon("file"), path=document.createElementNS(svg.namespaceURI,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  path.setAttribute("d",playing?"M6 4h4v16H6zM14 4h4v16h-4z":"M6 4l13 8-13 8z");
  svg.replaceChildren(path);
  return svg;
}

let voiceRate=1;
function audioPlayer(root:HTMLElement,file:FileInfo,src:string,failed:()=>void) {
  root.classList.add("voice");
  const audio=el("audio"), seek=el("input"), speed=button(voiceRate+"×",()=>{
    voiceRate=voiceRate===2 ? 1 : voiceRate+.5;
    for(const player of document.querySelectorAll<HTMLAudioElement>(".voice audio")) {
      player.defaultPlaybackRate=player.playbackRate=voiceRate;
      player.closest(".voice")!.querySelector('[aria-label="Playback speed"]')!.textContent=voiceRate+"×";
    }
  });
  speed.setAttribute("aria-label","Playback speed");
  const track=el("div","","track"), wave=el("div","","wave"), elapsed=el("small");
  const play=button("",()=>{
    if(!audio.paused) return audio.pause();
    if(audio.ended) audio.currentTime=0;
    void audio.play().catch(error=>{if(error.name==="NotSupportedError") failed();});
  });
  play.className="play";
  audio.preload="none";
  audio.defaultPlaybackRate=audio.playbackRate=voiceRate;
  audio.onerror=failed;
  audio.src=src;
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
  let pending:number|undefined;
  const update=()=>{
    const position=pending??audio.currentTime;
    const total=Number.isFinite(audio.duration)?audio.duration:(file.duration || 0)/1000;
    seek.disabled=!total;
    seek.max=String(total);
    seek.value=String(position);
    seek.setAttribute("aria-valuetext",duration(position)+" of "+duration(total));
    wave.style.setProperty("--played",(total?100*position/total:0)+"%");
    elapsed.textContent=position && position<total ? duration(position)+" / "+duration(total) : total?duration(total):"";
  };
  audio.onloadedmetadata=()=>{
    if(pending!==undefined) audio.currentTime=pending;
    pending=undefined;
    update();
  };
  seek.oninput=()=>{
    if(audio.readyState) audio.currentTime=seek.valueAsNumber;
    else {
      pending=seek.valueAsNumber;
      audio.preload="metadata";
    }
    update();
  };
  const state=()=>{
    play.setAttribute("aria-label",audio.paused?"Play audio":"Pause audio");
    play.replaceChildren(playbackIcon(!audio.paused));
    update();
  };
  audio.onplay=audio.onpause=audio.onended=state;
  audio.ontimeupdate=audio.ondurationchange=update;
  state();
  track.append(wave,seek,elapsed);
  root.append(play,track,speed,audio);
}

export function attachment(m:Message,index:number):HTMLElement {
  const file=m.attachments![index], name=file.fileName || file.type;
  const root=el("div","","attachment");
  const src="/media?"+new URLSearchParams({chat:m.chatID,message:m.id});
  const mime=file.mimeType?.split(";")[0].trim().toLowerCase() || "";
  const sticker=file.type==="sticker";
  const kind=sticker?"image":mime.split("/")[0] || file.type;
  const failed=()=>{
    root.className="attachment";
    root.style.removeProperty("aspect-ratio");
    root.replaceChildren(el("small","Preview unavailable"),documentButton(m,index));
  };
  if(kind==="audio" || file.voice) audioPlayer(root,file,src,failed);
  else if(kind==="video" || (kind==="image" && mime!=="image/svg+xml")) {
    root.classList.add("visual");
    const ratio=file.width && file.height ? file.width/file.height : 4/3;
    root.style.aspectRatio=String(Math.max(.75,Math.min(2,ratio)));
    if(kind==="image") {
      const img=el("img"), open=button("",()=>lightbox(src,name));
      open.className="photo";
      if(sticker) root.classList.add("sticker");
      open.setAttribute("aria-label",sticker?"Open sticker":"Open photo");
      img.alt=name;
      img.loading="lazy";
      img.decoding="async";
      img.onerror=failed;
      img.src=src;
      open.append(img);
      root.append(open);
    } else {
      const video=el("video");
      video.playsInline=true;
      video.setAttribute("aria-label",name);
      video.preload="metadata";
      video.onerror=failed;
      const length=el("small",file.duration?duration(file.duration/1000):"");
      video.ondurationchange=()=>{
        if(Number.isFinite(video.duration)) length.textContent=duration(video.duration);
      };
      const poster=button("",()=>{
        load();
        void video.play().catch(error=>{if(error.name==="NotSupportedError") failed();});
      });
      poster.className="poster";
      poster.setAttribute("aria-label","Play video");
      poster.append(playbackIcon(false),length);
      video.onplay=()=>{video.controls=true; poster.hidden=true;};
      video.onended=()=>{
        video.controls=false;
        poster.hidden=false;
        poster.setAttribute("aria-label","Replay video");
      };
      root.append(video,poster);
      // Ask for a frame just after zero so iOS shows the first frame before play.
      const load=()=>{
        observer.disconnect();
        if(!video.src) video.src=src+"#t=0.001";
      };
      const observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)) load();
      });
      observer.observe(video);
    }
  } else root.append(documentButton(m,index));
  const player=root.querySelector<HTMLMediaElement>("audio,video");
  player?.addEventListener("play",()=>{
    if(!player.isConnected) { player.pause(); return; }
    for(const other of document.querySelectorAll<HTMLMediaElement>(".attachment audio,.attachment video"))
      if(other!==player && !other.paused) other.pause();
  });
  return root;
}
