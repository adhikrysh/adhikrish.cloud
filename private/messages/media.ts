import {openViewer,source} from "./viewer.ts";
import {audioPlayer,playbackIcon,duration} from "./audio.ts";
import {button, download, el, icon, type Message} from "./ui.ts";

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

// The bridge drops the video-note flag. Look for a black circular mask on
// a decoded square frame. A dark frame alone is insufficient evidence.
function hasRoundMask(video:HTMLVideoElement) {
  if(!video.videoWidth || video.videoWidth!==video.videoHeight) return false;
  const sample=el("canvas");
  sample.width=sample.height=64;
  const ctx=sample.getContext("2d");
  if(!ctx) return false;
  try {
    ctx.drawImage(video,0,0,64,64);
    const pixels=ctx.getImageData(0,0,64,64).data;
    let outside=0,lit=0;
    for(let i=0;i<4096;i++) {
      const radius=Math.hypot(i%64-31.5,Math.floor(i/64)-31.5);
      const level=Math.max(pixels[4*i],pixels[4*i+1],pixels[4*i+2]);
      if(radius>33 && level>20) outside++;
      if(radius>28 && radius<31 && level>32) lit++;
    }
    return outside<12 && lit>120;
  } catch { return false; }
}

export function attachment(m:Message,index:number,resizePhoto:(root:HTMLElement,ratio:number)=>void):HTMLElement {
  const file=m.attachments![index], name=file.fileName || file.type;
  const root=el("div","","attachment");
  const src=source(m);
  const mime=file.mimeType?.split(";")[0].trim().toLowerCase() || "";
  const sticker=file.type==="sticker";
  const kind=sticker?"image":mime.split("/")[0] || file.type;
  const failed=()=>{
    root.className="attachment";
    root.style.removeProperty("aspect-ratio");
    root.replaceChildren(el("small","Preview unavailable"),documentButton(m,index));
  };
  if(kind==="audio" || file.voice) audioPlayer(root,m,index,failed);
  else if(kind==="video" || (kind==="image" && mime!=="image/svg+xml")) {
    root.classList.add("visual");
    const ratio=file.width && file.height ? file.width/file.height : 4/3;
    const frame=String(Math.max(.75,Math.min(2,ratio)));
    if(sticker || kind==="video") root.style.aspectRatio=frame;
    if(kind==="image") {
      const img=el("img"), open=button("",()=>openViewer(m.chatID,m,index,root.closest<HTMLElement>(".album")));
      open.className="photo";
      if(sticker) root.classList.add("sticker");
      open.setAttribute("aria-label",sticker?"Open sticker":"Open photo");
      // The button already names the action. Never paint a filename or a
      // broken-image glyph into the reserved frame while the bytes arrive.
      img.alt="";
      img.loading="lazy";
      img.decoding="async";
      if(!sticker) {
        root.classList.add("still");
        root.style.setProperty("--frame-ratio",frame);
        root.style.setProperty("--photo-ratio",String(ratio));
      }
      const load=()=>{
        root.setAttribute("aria-busy","true");
        root.replaceChildren(open);
        img.src=src;
      };
      img.onload=()=>{
        if(!sticker && img.naturalHeight && img.naturalWidth/img.naturalHeight!==ratio)
          resizePhoto(root,img.naturalWidth/img.naturalHeight);
        root.removeAttribute("aria-busy");
      };
      img.onerror=()=>{
        root.removeAttribute("aria-busy");
        img.removeAttribute("src");
        const retry=button(sticker?"Retry sticker":"Retry photo",load,"refresh");
        const save=button("Download original",async()=>{
          if(!await download(m,index,save)) {
            save.replaceChildren(icon("refresh"));
            save.title="Retry download";
            save.setAttribute("aria-label",save.title);
          }
        },"download");
        const controls=el("div","","photo-recovery");
        controls.append(retry,save);
        root.replaceChildren(controls);
      };
      open.append(img);
      load();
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
        if(!video.paused) return video.pause();
        load();
        void video.play().catch(error=>{if(error.name==="NotSupportedError") failed();});
      });
      poster.className="poster";
      poster.setAttribute("aria-label","Play video");
      poster.append(playbackIcon(false),length);
      let round=false;
      const displayNote=()=>{
        video.controls=false;
        poster.hidden=false;
        poster.setAttribute("aria-label",video.paused?"Play video note":"Pause video note");
        root.classList.toggle("playing",!video.paused);
      };
      const inspect=()=>{
        if(round || !hasRoundMask(video)) return;
        round=true;
        root.classList.add("round-note");
        root.style.aspectRatio="1";
        displayNote();
      };
      // WebKit may deliver loadeddata before the decoded frame is paintable.
      video.onloadeddata=()=>{
        inspect();
        if(!round && video.videoWidth===video.videoHeight) {
          requestAnimationFrame(()=>requestAnimationFrame(inspect));
          video.requestVideoFrameCallback?.(inspect);
        }
      };
      video.onplay=()=>{
        if(round) return displayNote();
        video.controls=true;
        poster.hidden=true;
      };
      video.onpause=()=>{if(round) displayNote();};
      video.ontimeupdate=()=>{
        if(!round && video.currentTime>.1 && video.currentTime<1) inspect();
        if(!round || !Number.isFinite(video.duration) || !video.duration) return;
        root.style.setProperty("--elapsed",100*video.currentTime/video.duration+"%");
        length.textContent=duration(Math.ceil(video.duration-video.currentTime));
      };
      video.onended=()=>{
        if(round) {video.currentTime=0; displayNote();return;}
        video.controls=false;
        poster.hidden=false;
        poster.setAttribute("aria-label","Replay video");
      };
      const expand=button("Open video",()=>{
        video.pause();
        openViewer(m.chatID,m,index);
      },"expand");
      expand.className="expand";
      root.append(video,poster,expand);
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
    for(const other of document.querySelectorAll<HTMLMediaElement>("audio,video"))
      if(other!==player && !other.paused) other.pause();
  });
  return root;
}
