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

// Start only one metadata page while a voice note is playing. Defer cursor
// pagination and all audio bytes until playback advances.
export function queueVoice(m:Message) {
  const loaded=()=>{
    const items=timeline();
    const i=items.findIndex(item=>item.chatID===m.chatID && item.id===m.id);
    if(i>=0) for(let j=i+1;j<items.length;j++) {
      const item=items[j];
      if(item.chatID===m.chatID && item.attachments?.[0].voice) return item;
    }
  };
  const page=loaded()?undefined:nearby(m,1,"voice").catch(()=>undefined);
  return async()=>loaded() ?? (await adjacent(m,1,"voice",await page))?.item;
}

function nearby(m:Message,step:number,kind:"media"|"voice",cursor?:string) {
  const stamp=Date.parse(m.timestamp);
  const bounds=step>0?{after:stamp,direction:"forward"}:{before:stamp+1};
  return call<Page<Message>>("browse",{chat:m.chatID,kind,...bounds,cursor});
}

// Seek from this event, including other events in the same millisecond.
// Only the adjacent page in either direction is needed, even deep in history.
async function adjacent(m:Message,step:number,kind:"media"|"voice",first?:Page<Message>) {
  const stamp=Date.parse(m.timestamp);
  let cursor:string|undefined, found=false;
  do {
    const page=first ?? await nearby(m,step,kind,cursor);
    first=undefined;
    for(const item of page.items) {
      if(item.chatID!==m.chatID) continue;
      if(item.id===m.id) {found=true;continue;}
      if(found || (Date.parse(item.timestamp)-stamp)*step>0) return {item,page};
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

// Telegram Web A, GPL-3.0, adapted from mediaViewer/helpers/ghostAnimation.ts.
// Fit both ends from the same decoded image so album crops never stretch.
function getFittedRect({ width, height }: {width:number;height:number}, rect: DOMRect, objectFit: string) {
  if (objectFit !== 'cover' && objectFit !== 'contain') return rect;

  const scale = objectFit === 'cover'
    ? Math.max(rect.width / width, rect.height / height)
    : Math.min(rect.width / width, rect.height / height);
  const fittedWidth = width * scale;
  const fittedHeight = height * scale;

  return {
    left: rect.left + (rect.width - fittedWidth) / 2,
    top: rect.top + (rect.height - fittedHeight) / 2,
    width: fittedWidth,
    height: fittedHeight,
  };
}

function thumbnailFrame(image:HTMLImageElement) {
  const scope=document.querySelector("dialog.browse[open] .tiles") || document.querySelector("#history");
  const tile=scope?.querySelector<HTMLImageElement>('img[src="'+CSS.escape(image.getAttribute("src")!)+'"]');
  if(!tile?.naturalWidth) return;
  const box=tile.getBoundingClientRect();
  const bounds=tile.closest(".matches,#history")?.getBoundingClientRect();
  if(!bounds || !box.width || !box.height || box.top<bounds.top || box.bottom>bounds.bottom) return;
  const size={width:image.naturalWidth,height:image.naturalHeight};
  const from=getFittedRect(size,box,getComputedStyle(tile).objectFit);
  const rect=image.getBoundingClientRect();
  const to=getFittedRect(size,rect,"contain");
  const dx=from.left+from.width/2-(to.left+to.width/2);
  const dy=from.top+from.height/2-(to.top+to.height/2);
  const scale=from.width/to.width;
  const insetY=Math.max(0,(rect.height-box.height/scale)/2);
  const insetX=Math.max(0,(rect.width-box.width/scale)/2);
  return {transform:`translate3d(${dx}px,${dy}px,0) scale(${scale})`,clipPath:`inset(${insetY}px ${insetX}px)`};
}

export function openViewer(chat:string,initial:Message,index=0,album?:HTMLElement|null) {
  if(initial.chatID!==chat || !initial.attachments?.[index]) return;
  const dialog=el("dialog","","lightbox"),stage=el("div","","stage");
  const strip=el("div","","viewer-strip");
  stage.append(strip);
  const bar=el("div","","viewer-bar"), caption=el("p","","viewer-caption"),note=el("div","","viewer-note");
  note.setAttribute("role","status");
  let current=initial, media:HTMLImageElement|HTMLVideoElement, revision=0;
  const close=()=>dialog.close();
  const origin=button("",()=>{close();jump(current);});
  origin.className="viewer-origin";
  origin.title="Go to original message";
  const save=button("Download",async()=>{
    const token=revision;
    const ok=await download(current,index,save);
    save.replaceChildren(downloadGlyph);
    if(!ok && token===revision) note.replaceChildren(button("Retry download",()=>save.click()));
    else if(ok && token===revision) note.replaceChildren();
  },"download");
  const downloadGlyph=save.firstElementChild!;
  const send=button("Forward",()=>{close();forward([current]);},"forward");
  const zoom=control("Zoom in",()=>toggleZoom({x:0,y:0}),"M16 16l5 5M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0M6 10h8M10 6v8");
  const prev=control("Previous media",()=>move(-1),"M15 5l-7 7 7 7");
  const next=control("Next media",()=>move(1),"M9 5l7 7-7 7");
  prev.className="viewer-prev"; next.className="viewer-next";
  // Albums are inferred by the timeline. Snapshot that exact grouping before
  // a history refresh can move its rows. Draw tiny crops from decoded images
  // instead of fetching every original again for the filmstrip.
  const rail=el("div","","viewer-album");
  rail.setAttribute("role","group");
  rail.setAttribute("aria-label","Photos in this album");
  const thumbs=new Map<string,HTMLButtonElement>();
  const albumEvents=new AbortController();
  if(album) {
    const items=new Map(timeline().filter(item=>item.chatID===chat).map(item=>[item.id,item]));
    const rows=album.querySelectorAll<HTMLElement>("article");
    rows.forEach((row,i)=>{
      const item=items.get(row.dataset.id!);
      if(!item) return;
      const thumb=button(String(i+1),()=>{
        if(current.id===item.id || settling || axis) return;
        index=0;
        const step=neighbors.get(1)?.id===item.id?1:neighbors.get(-1)?.id===item.id?-1:0;
        render(item,-step);
      });
      thumb.setAttribute("aria-label","Photo "+(i+1)+" of "+rows.length);
      thumbs.set(item.id,thumb);
      rail.append(thumb);
      const img=row.querySelector<HTMLImageElement>("img.local-echo") || row.querySelector<HTMLImageElement>(".photo img");
      if(!img) return;
      const draw=()=>{
        if(!img.naturalWidth) return;
        const canvas=el("canvas");
        canvas.width=canvas.height=96;
        const ctx=canvas.getContext("2d");
        if(!ctx) return;
        const w=img.naturalWidth,h=img.naturalHeight,size=Math.min(w,h);
        ctx.drawImage(img,(w-size)/2,(h-size)/2,size,size,0,0,96,96);
        thumb.replaceChildren(canvas);
      };
      if(img.complete) draw();
      else img.addEventListener("load",draw,{once:true,signal:albumEvents.signal});
    });
  }
  const neighbors=new Map<number,Message>();
  // Retain only the last browse page in each direction while this viewer is
  // open. Page order breaks timestamp ties. Only immediate photos get bytes.
  const nearbyPages=new Map<number,Message[]>();
  let scale=1,x=0,y=0,tapTimer=0,idleTimer=0;
  const points=new Map<number,Point>();
  const previews=new Map<number,HTMLImageElement>();
  const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");
  let axis:"x"|"y"|undefined, offset=0, velocity=0, lastTime=0;
  let settling:Animation|undefined, previewStep=0;
  let flight:Animation|undefined, fade:Animation|undefined;
  function interrupt() {
    flight?.cancel();
    fade?.cancel();
    flight=fade=undefined;
  }
  function transition(closing:boolean) {
    if(reducedMotion.matches || !(media instanceof HTMLImageElement) || !media.naturalWidth ||
      scale!==1 || axis || points.size || !dialog.open) return false;
    const frame=thumbnailFrame(media);
    const options:KeyframeAnimationOptions={duration:200,easing:"ease-out",direction:closing?"reverse":"normal"};
    if(frame) flight=media.animate([frame,{transform:"translate3d(0,0,0) scale(1)",clipPath:"inset(0px 0px)"}],options);
    fade=dialog.animate([{opacity:0},{opacity:1}],options);
    if(closing) {
      dialog.inert=true;
      fade.onfinish=fade.oncancel=close;
    }
    return true;
  }
  function dismiss() {
    if(dialog.inert) return;
    interrupt();
    if(!transition(true)) close();
  }
  dialog.oncancel=e=>{e.preventDefault();dismiss();};
  dialog.addEventListener("pointerdown",()=>{if(!dialog.inert) interrupt();},true);
  const peek=el("div","","viewer-peek");
  peek.setAttribute("aria-hidden","true");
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
    rail.hidden=scale>1 || !thumbs.has(current.id);
    zoom.title=scale>1?"Zoom out":"Zoom in";
    zoom.setAttribute("aria-label",zoom.title);
    zoom.querySelector("path")!.setAttribute("d","M16 16l5 5M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0M6 10h8"+(scale===1?"M10 6v8":""));
    prev.hidden=scale>1 || !neighbors.has(-1);
    next.hidden=scale>1 || !neighbors.has(1);
  }
  function resize(value:number,from:Point,to=from) {
    interrupt();
    const size=Math.min(6,Math.max(1,value));
    x=to.x-(from.x-x)*size/scale;
    y=to.y-(from.y-y)*size/scale;
    scale=size;
    transform();
  }
  function toggleZoom(at:Point) { resize(scale===1?3:1,at); }
  // The stage never moves. Its coordinates remain stable while the strip
  // follows the pointer, including when a second finger begins a pinch.
  function resetDrag() {
    settling?.cancel();
    settling=undefined;
    dialog.classList.remove("dragging");
    dialog.style.removeProperty("opacity");
    strip.style.removeProperty("transform");
    peek.remove();
    peek.replaceChildren();
    previewStep=offset=velocity=0;
    axis=undefined;
  }
  function drag(delta:number) {
    if(!axis) return;
    const horizontal=axis==="x";
    const step=delta<0?1:-1;
    const item=horizontal && neighbors.get(step);
    const width=stage.clientWidth, height=stage.clientHeight;
    if(item && step!==previewStep) {
      const img=previews.get(step);
      peek.replaceChildren(img || el("span","▶ Video"));
      peek.style.left=step*100+"%";
      strip.append(peek);
      previewStep=step;
    } else if(!item) {
      peek.remove();
      previewStep=0;
    }
    dialog.classList.add("dragging");
    offset=horizontal ? clamp(item?delta:delta*.18,width) : clamp(delta,height);
    const progress=horizontal ? 0 : Math.abs(offset)/height;
    strip.style.transform=horizontal ? "translateX("+offset+"px)" : "translateY("+offset+"px) scale("+(1-.22*progress)+")";
    dialog.style.opacity=String(1-progress*.85);
  }
  function settle(commit=false) {
    if(!axis || settling) return;
    const horizontal=axis==="x";
    const step=commit && horizontal?previewStep:0;
    const dismiss=commit && !horizontal;
    const size=horizontal?stage.clientWidth:stage.clientHeight;
    const target=dismiss?Math.sign(offset)*size:-step*size;
    const finish=()=>{
      resetDrag();
      if(dismiss) close();
      else if(step) move(step);
    };
    if(reducedMotion.matches || offset===target) return finish();
    const duration=Math.max(110,Math.min(240,Math.abs(target-offset)/Math.max(1.4,Math.abs(velocity))));
    const options={duration,easing:"cubic-bezier(.2,.75,.25,1)"};
    const end=horizontal?"translateX("+target+"px)":"translateY("+target+"px) scale("+(dismiss ? .78 : 1)+")";
    if(!horizontal) dialog.animate([{opacity:dialog.style.opacity},{opacity:dismiss?0:1}],options);
    settling=strip.animate([{transform:strip.style.transform},{transform:end}],options);
    settling.onfinish=finish;
  }
  function move(step:number) {
    const m=neighbors.get(step);
    if(m && scale===1 && !axis) {index=0;render(m,-step);dialog.focus({preventScroll:true});}
  }
  function release() {
    interrupt();
    if(media) media.onerror=media.onload=null;
    if(media instanceof HTMLVideoElement) {
      media.onpause=media.onplay=null;
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
    resetDrag();
    start=undefined;
    points.clear();
    clearTimeout(tapTimer);
    previousTap=undefined;
  }
  function render(m:Message,back=0) {
    const previous=current;
    const prefetched=previews.get(-back);
    const oldImage=media instanceof HTMLImageElement && !media.hidden ? media : undefined;
    previews.clear();
    release();
    const token=++revision;
    current=m;
    const selected=thumbs.get(m.id);
    rail.hidden=!selected;
    for(const thumb of thumbs.values()) thumb.setAttribute("aria-current",String(thumb===selected));
    if(selected) rail.scrollLeft=selected.offsetLeft+(selected.offsetWidth-rail.clientWidth)/2;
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
      const img=prefetched || el("img");
      img.hidden=false;
      img.alt=name;
      img.draggable=false;
      img.fetchPriority="high";
      const openedAt=performance.now();
      img.onload=()=>{
        if(token!==revision) return;
        strip.removeAttribute("aria-busy");
        transform();
        if(token===1 && performance.now()-openedAt<200) transition(false);
      };
      media=img;
    }
    const ready=prefetched?.complete && prefetched.naturalWidth;
    if(!video && !ready) strip.setAttribute("aria-busy","true");
    else strip.removeAttribute("aria-busy");
    strip.replaceChildren(media);
    media.onerror=()=>{
      if(token!==revision) return;
      strip.removeAttribute("aria-busy");
      media.hidden=true;
      note.replaceChildren(el("span","Preview unavailable"),button("Retry",()=>render(m)));
    };
    // Keep a neighboring request in flight when a swipe finishes early.
    if(!prefetched || (prefetched.complete && !ready)) media.src=source(m);
    else if(ready) transform();
    if(media instanceof HTMLVideoElement) void media.play().catch(()=>{});
    controls(true);
    if(file.type==="sticker") return;
    for(const step of [-1,1]) {
      const arrow=step<0?prev:next;
      const update=(item:Message)=>{
        neighbors.set(step,item);
        const f=item.attachments?.[0];
        if(f?.type==="image" && !f.mimeType?.startsWith("video/")) {
          const img=step===back && oldImage ? oldImage : el("img");
          img.draggable=false;
          img.style.removeProperty("transform");
          img.onload=img.onerror=null;
          img.fetchPriority="low";
          if(!img.src) img.src=source(item);
          previews.set(step,img);
        }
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
      if(neighbors.has(step)) continue;
      const page=nearbyPages.get(step);
      const at=page?.findIndex(item=>item.id===m.id) ?? -1;
      if(page && at>=0 && page[at+1]) {update(page[at+1]);continue;}
      void adjacent(m,step,"media").then(result=>{
        if(token!==revision || !result) return;
        nearbyPages.set(step,result.page.items.filter(item=>item.chatID===chat));
        update(result.item);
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
    if(e.button!==0 || points.size>=2 || settling) return;
    if(media instanceof HTMLVideoElement && e.clientY>media.getBoundingClientRect().bottom-60) return;
    const p=point(e);
    if(!points.size) {start=p;moved=false;lastTime=e.timeStamp;}
    else {resetDrag();moved=true;clearTimeout(tapTimer);previousTap=undefined;}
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
    } else if(!second && (axis || distance(start,p)>8)) {
      axis??=Math.abs(p.x-start.x)>Math.abs(p.y-start.y)?"x":"y";
      const elapsed=Math.max(8,e.timeStamp-lastTime);
      velocity=(p[axis]-old[axis])/elapsed;
      drag(p[axis]-start[axis]);
    }
    lastTime=e.timeStamp;
    if(distance(start,p)>8) {
      moved=true;
      clearTimeout(tapTimer);
      previousTap=undefined;
    }
  };
  stage.onpointercancel=()=>{points.clear();start=undefined;settle();};
  stage.onlostpointercapture=e=>{if(points.has(e.pointerId)) stage.onpointercancel?.(e);};
  stage.onpointerup=e=>{
    const old=points.get(e.pointerId);
    if(!old || !start) return;
    points.delete(e.pointerId);
    if(points.size) {start=undefined;points.clear();return;}
    const p=point(e),dx=p.x-start.x,dy=p.y-start.y;
    start=undefined;
    if(scale===1 && (axis || Math.hypot(dx,dy)>8)) {
      axis??=Math.abs(dx)>Math.abs(dy)?"x":"y";
      const delta=axis==="x"?dx:dy;
      const elapsed=e.timeStamp-lastTime;
      if(p[axis]!==old[axis]) velocity=(p[axis]-old[axis])/Math.max(8,elapsed);
      else if(elapsed>90) velocity=0;
      drag(delta);
      // A short, fast flick can commit. A slow pull must cross a visible
      // fraction of the viewport. Reversing before release cancels a flick.
      const threshold=axis==="x"?Math.min(180,stage.clientWidth*.26):Math.min(190,stage.clientHeight*.22);
      const flick=Math.abs(delta)>24 && Math.sign(delta)*velocity>.55;
      return settle(flick || Math.abs(delta)>=threshold);
    }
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
    if(!(media instanceof HTMLImageElement) || axis || points.size) return;
    e.preventDefault();
    resize(scale*Math.exp(-e.deltaY*(e.deltaMode===0 ? .003 : .06)),point(e));
  };
  dialog.onkeydown=e=>{
    if(e.key==="Tab") controls(true);
    if(e.target instanceof HTMLVideoElement || e.ctrlKey || e.metaKey || e.altKey || axis || points.size) return;
    if(scale>1 && ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) {
      e.preventDefault();
      x+=(Number(e.key==="ArrowLeft")-Number(e.key==="ArrowRight"))*stage.clientWidth*.12;
      y+=(Number(e.key==="ArrowUp")-Number(e.key==="ArrowDown"))*stage.clientHeight*.12;
      transform();
    } else if(e.code==="Space" && media instanceof HTMLVideoElement && e.target===dialog) {
      e.preventDefault();
      if(media.paused) void media.play().catch(()=>controls(true));
      else media.pause();
    } else if(e.key==="ArrowLeft" || e.key==="ArrowRight") {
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
    albumEvents.abort();
    observer.disconnect();
    release();
    clearTimeout(idleTimer);
    dialog.remove();
  };
  bar.append(origin,zoom,send,save,button("Close",dismiss,"close"));
  dialog.append(stage,bar,prev,next,caption,note,rail);
  document.body.append(dialog);
  dialog.showModal();
  dialog.focus({preventScroll:true});
  render(initial);
  observer.observe(stage);
}
