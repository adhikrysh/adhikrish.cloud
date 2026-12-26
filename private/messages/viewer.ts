import {type Message,type Page,button,clock,date,download,el} from "./ui.ts";
import {call,forward} from "./actions.ts";

let author:(m:Message)=>string;
let jump:(m:Message)=>void, timeline:()=>Message[];
export function setupViewer(go:(m:Message)=>void, loaded:()=>Message[],name:(m:Message)=>string) {
  author=name;
  jump=go;
  timeline=loaded;
}
export function displayAuthor(m:Message) {return m.isSender?"You":author(m);}
export function showOriginal(m:Message) { jump(m); }
export function source(m:Message) {
  return "/media?"+new URLSearchParams({chat:m.chatID,message:m.id});
}

// Seek from this event, including other events in the same millisecond.
// Only the adjacent page in either direction is needed, even deep in history.
export async function adjacent(m:Message,step:number,kind:"media"|"voice") {
  const stamp=Date.parse(m.timestamp);
  const bounds=step>0?{after:stamp,direction:"forward"}:{before:stamp+1};
  let cursor:string|undefined, found=false;
  do {
    const page:Page<Message>=await call("browse",{chat:m.chatID,kind,...bounds,cursor});
    for(const item of page.items) {
      if(item.chatID!==m.chatID) continue;
      if(item.id===m.id) {found=true;continue;}
      if(found || (Date.parse(item.timestamp)-stamp)*step>0) return item;
    }
    if(!page.hasMore || cursor===page.oldestCursor) break;
    cursor=page.oldestCursor;
  } while(cursor);
}

function control(label:string,run:()=>void,path:string) {
  const b=button(label,run,"file"), svg=b.querySelector("svg")!;
  const p=document.createElementNS(svg.namespaceURI,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  p.setAttribute("d",path);
  svg.replaceChildren(p);
  return b;
}
type Point={x:number;y:number};
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const center=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const clamp=(n:number,max:number)=>Math.max(-max,Math.min(max,n));

export function openViewer(chat:string,initial:Message,index=0) {
  if(initial.chatID!==chat || !initial.attachments?.[index]) return;
  const dialog=el("dialog","","lightbox"),stage=el("div","","stage");
  const bar=el("div","","viewer-bar"), caption=el("p","","viewer-caption"),note=el("div","","viewer-note");
  note.setAttribute("role","status");
  let current=initial, media:HTMLImageElement|HTMLVideoElement, revision=0;
  const close=()=>dialog.close();
  const origin=button("",()=>{close();jump(current);});
  origin.className="viewer-origin";
  origin.title="Go to original message";
  const save=control("Download",async()=>{
    const token=revision;
    const ok=await download(current,index,save);
    save.replaceChildren(downloadGlyph);
    if(!ok && token===revision) note.replaceChildren(button("Retry download",()=>save.click()));
    else if(ok && token===revision) note.replaceChildren();
  },"M12 3v12m-6-6 6 6 6-6M4 15v5h16v-5");
  const downloadGlyph=save.firstElementChild!;
  const send=button("Forward",()=>{close();forward([current]);},"forward");
  const zoom=control("Zoom in",()=>toggleZoom({x:0,y:0}),"M16 16l5 5M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0M6 10h8M10 6v8");
  const prev=control("Previous media",()=>move(-1),"M15 5l-7 7 7 7");
  const next=control("Next media",()=>move(1),"M9 5l7 7-7 7");
  prev.className="viewer-prev"; next.className="viewer-next";
  const neighbors=new Map<number,Message>();
  let scale=1,x=0,y=0,tapTimer=0,idleTimer=0;
  const points=new Map<number,Point>();
  let start:Point|undefined, previousTap:Point|undefined, moved=false;
  function controls(visible:boolean) {
    clearTimeout(idleTimer);
    dialog.classList.toggle("quiet",!visible);
    if(visible && media instanceof HTMLVideoElement && !media.paused)
      idleTimer=window.setTimeout(()=>controls(false),2800);
  }
  function transform() {
    if(!(media instanceof HTMLImageElement)) return;
    const w=stage.clientWidth,h=stage.clientHeight;
    const fit=Math.min(w/(media.naturalWidth||w),h/(media.naturalHeight||h));
    x=clamp(x,Math.max(0,(media.naturalWidth*fit*scale-w)/2));
    y=clamp(y,Math.max(0,(media.naturalHeight*fit*scale-h)/2));
    media.style.transform="translate("+x+"px,"+y+"px) scale("+scale+")";
    stage.classList.toggle("enlarged",scale>1);
    zoom.title=scale>1?"Zoom out":"Zoom in";
    zoom.setAttribute("aria-label",zoom.title);
    zoom.querySelector("path")!.setAttribute("d","M16 16l5 5M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0M6 10h8"+(scale===1?"M10 6v8":""));
    prev.hidden=scale>1 || !neighbors.has(-1);
    next.hidden=scale>1 || !neighbors.has(1);
  }
  function resize(value:number,from:Point,to=from) {
    const size=Math.min(6,Math.max(1,value));
    x=to.x-(from.x-x)*size/scale;
    y=to.y-(from.y-y)*size/scale;
    scale=size;
    transform();
  }
  function toggleZoom(at:Point) { resize(scale===1?3:1,at); }
  function move(step:number) {
    const m=neighbors.get(step);
    if(m && scale===1) {index=0;render(m,-step);dialog.focus({preventScroll:true});}
  }
  function release() {
    if(media instanceof HTMLVideoElement) {
      media.onpause=media.onplay=null;
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
    points.clear();
    clearTimeout(tapTimer);
    previousTap=undefined;
  }
  function render(m:Message,back=0) {
    const previous=current;
    release();
    const token=++revision;
    current=m;
    const file=m.attachments![index];
    const video=file.type==="video" || file.mimeType?.startsWith("video/");
    const name=file.fileName || (video?"Video":"Photo");
    dialog.setAttribute("aria-label",name);
    origin.replaceChildren(el("strong",displayAuthor(m)),el("small",date(m.timestamp)+" "+clock(m.timestamp)));
    caption.textContent=m.text && m.text!==file.fileName?m.text:"";
    note.replaceChildren();
    neighbors.clear();
    prev.hidden=next.hidden=true;
    scale=1;x=y=0;
    stage.classList.remove("enlarged");
    zoom.hidden=!!video;
    dialog.classList.toggle("watching",!!video);
    if(video) {
      const player=el("video");
      player.controls=player.playsInline=true;
      player.onplay=()=>{
        document.querySelectorAll<HTMLMediaElement>("audio,video").forEach(other=>{if(other!==player) other.pause();});
        controls(true);
      };
      player.onpause=()=>controls(true);
      media=player;
    } else {
      const img=el("img");
      img.alt=name;
      img.draggable=false;
      img.onload=transform;
      media=img;
    }
    stage.replaceChildren(media);
    media.onerror=()=>{
      if(token===revision) note.replaceChildren(el("span","Preview unavailable"),button("Retry",()=>render(m)));
    };
    media.src=source(m);
    if(media instanceof HTMLVideoElement) void media.play().catch(()=>{});
    controls(true);
    if(file.type==="sticker") return;
    for(const step of [-1,1]) {
      const arrow=step<0?prev:next;
      const update=(item:Message)=>{
        neighbors.set(step,item);
        arrow.hidden=scale>1;
      };
      if(step===back) {update(previous);continue;}
      const items=timeline().filter(item=>item.chatID===chat);
      const position=items.findIndex(item=>item.id===m.id);
      if(position>=0) {
        for(let i=position+step;items[i];i+=step) {
          const f=items[i].attachments?.[0];
          if(f && ["image","video"].includes(f.type) && f.mimeType!=="image/svg+xml") {update(items[i]);break;}
        }
      }
      if(!neighbors.has(step)) void adjacent(m,step,"media").then(item=>{
        if(token===revision && item) update(item);
      }).catch(()=>{
        if(token===revision && !note.childNodes.length)
          note.append(button("Retry loading nearby media",()=>render(m)));
      });
    }
  }
  function point(e:MouseEvent):Point {
    const rect=stage.getBoundingClientRect();
    return {x:e.clientX-rect.left-rect.width/2,y:e.clientY-rect.top-rect.height/2};
  }
  stage.onpointerdown=e=>{
    if(e.button!==0 || points.size>=2) return;
    if(media instanceof HTMLVideoElement && e.clientY>media.getBoundingClientRect().bottom-60) return;
    const p=point(e);
    if(!points.size) {start=p;moved=false;}
    else {moved=true;clearTimeout(tapTimer);previousTap=undefined;}
    points.set(e.pointerId,p);
    if(e.isTrusted && media instanceof HTMLImageElement) stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove=e=>{
    const old=points.get(e.pointerId);
    if(!old || !start) return;
    const p=point(e);
    points.set(e.pointerId,p);
    const second=[...points.values()].find(v=>v!==p);
    if(second && media instanceof HTMLImageElement) {
      resize(scale*distance(p,second)/Math.max(1,distance(old,second)),center(old,second),center(p,second));
    } else if(scale>1) {
      x+=p.x-old.x;y+=p.y-old.y;transform();
    }
    if(distance(start,p)>8) moved=true;
  };
  stage.onpointercancel=()=>{points.clear();start=undefined;};
  stage.onpointerup=e=>{
    if(!points.delete(e.pointerId) || !start) return;
    if(points.size) {start=undefined;points.clear();return;}
    const p=point(e),dx=p.x-start.x,dy=p.y-start.y;
    if(scale===1 && Math.abs(dy)>64 && Math.abs(dy)>Math.abs(dx)*1.2) return close();
    if(scale===1 && Math.abs(dx)>48 && Math.abs(dx)>Math.abs(dy)*1.2) return move(dx<0?1:-1);
    if(moved || media instanceof HTMLVideoElement) return;
    clearTimeout(tapTimer);
    if(previousTap && distance(previousTap,p)<35) {
      previousTap=undefined;
      toggleZoom(p);
    } else {
      previousTap=p;
      tapTimer=window.setTimeout(()=>{previousTap=undefined;controls(dialog.classList.contains("quiet"));},275);
    }
  };
  stage.onwheel=e=>{
    if(!(media instanceof HTMLImageElement)) return;
    e.preventDefault();
    resize(scale*Math.exp(-e.deltaY*(e.deltaMode===0 ? .003 : .06)),point(e));
  };
  dialog.onkeydown=e=>{
    if(e.key==="Tab") controls(true);
    if(e.target instanceof HTMLVideoElement) return;
    if(e.key==="ArrowLeft" || e.key==="ArrowRight") {
      e.preventDefault();move(e.key==="ArrowLeft"?-1:1);
    } else if(!zoom.hidden && ["+","=","-","0"].includes(e.key)) {
      e.preventDefault();
      resize(e.key==="0"?1:scale*(e.key==="-"?1/1.5:1.5),{x:0,y:0});
    }
  };
  dialog.onmousemove=()=>{if(media instanceof HTMLVideoElement) controls(true);};
  const observer=new ResizeObserver(transform);
  dialog.onclose=()=>{
    revision++;
    observer.disconnect();
    release();
    clearTimeout(idleTimer);
    dialog.remove();
  };
  bar.append(origin,zoom,send,save,button("Close",close,"close"));
  dialog.append(stage,bar,prev,next,caption,note);
  document.body.append(dialog);
  dialog.showModal();
  render(initial);
  observer.observe(stage);
}
