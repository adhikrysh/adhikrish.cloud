import {type Message,el,button,linkedText} from "./ui.ts";
import {source} from "./viewer.ts";

// Adapted from Telegram Web A 5ccf8da8, src/util/gridCorners.ts (GPLv3, LICENSE-Web-A).
// Keep both bottom right edges rounded when the final row is incomplete.
function getGridCornerClassName(index:number,total:number) {
  const GRID_COLUMNS=3;
  const lastRowIndex=Math.floor((total-1)/GRID_COLUMNS);
  const lastRowCount=total-lastRowIndex*GRID_COLUMNS;
  const isLastRowFull=lastRowCount===GRID_COLUMNS;
  const isTopStart=index===0;
  const isTopEnd=index===Math.min(GRID_COLUMNS-1,total-1);
  const isBottomStart=index===lastRowIndex*GRID_COLUMNS;
  const isBottomEnd=index===total-1 ||
    (!isLastRowFull && lastRowIndex>0 && index===lastRowIndex*GRID_COLUMNS-1);
  return [isTopStart && "roundTopStart",isTopEnd && "roundTopEnd",
    isBottomStart && "roundBottomStart",isBottomEnd && "roundBottomEnd"].filter(Boolean).join(" ");
}

// Adapted from Web A 5ccf8da8, src/components/middle/composer/helpers/getFilesFromDataTransferItems.ts.
// Only explicit files. Preserve drop order and capture Safari's fallback before the event ends.
export async function droppedFiles(data:DataTransfer) {
  const files=Array.from(data.files);
  const entries=Array.from(data.items).filter(item=>item.kind==="file").map(item=>{
    const entry=item.webkitGetAsEntry?.(), fallback=item.getAsFile();
    return new Promise<File|null>(resolve=>{
      if(entry?.isFile) (entry as FileSystemFileEntry).file(resolve,()=>resolve(fallback));
      else resolve(entry?.isDirectory?null:fallback);
    });
  });
  return entries.length?(await Promise.all(entries)).filter((f):f is File=>!!f):files;
}

type Mark=NonNullable<Message["marks"]>[number];

export function formattedText(node:HTMLElement,m:Pick<Message,"text"|"marks">,query="") {
  const text=m.text ?? "";
  let cursor=0;
  for(const {from,to,style} of m.marks ?? []) {
    linkedText(node,text.slice(cursor,from),query);
    const span=el("span","","style-"+style);
    linkedText(span,text.slice(from,to),query);
    node.append(span);
    cursor=to;
  }
  linkedText(node,text.slice(cursor),query);
}

// A text edit invalidates only intersecting marks. Compare UTF-16 offsets
// because textarea selectionStart/End use those offsets even for emoji.
export function adjustMarks(marks:Mark[],before:string,after:string) {
  let start=0,end=before.length;
  const delta=after.length-before.length;
  while(start<Math.min(before.length,after.length) && before[start]===after[start]) start++;
  while(end>start && end+delta>start && before[end-1]===after[end+delta-1]) end--;
  return marks.filter(m=>m.to<=start || m.from>=end).map(m=>
    m.to<=start?m:{...m,from:m.from+delta,to:m.to+delta});
}

const emoji="😀 😃 😄 😁 😆 😅 😂 🤣 🥲 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😋 😜 🤪 🤔 🤨 😎 🥳 😏 😒 😔 🥺 😢 😭 😤 😡 🤯 😳 🫠 🤗 🤫 🫡 😴 🤦 🤷 👍 👎 👏 🙌 🤝 🙏 💪 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 🔥 💯 ✨ 🎉 🥹 🫶 🤞 👋 🐶 🐱 🍕 🍻 ☕ 🚀 🌎 ✅ ❌ ⚡ 🎵".split(" ");

export function symbolMenu(input:HTMLTextAreaElement, recent:()=>Message[], add:(file:File,type:"gif"|"sticker")=>void,
    mark:(style:Mark["style"]|"Clear")=>void) {
  const menu=el("div","","symbol-menu"),tabs=el("div"),items=el("div");
  menu.hidden=true;
  menu.id="symbols";
  const toggle=button("Emoji, stickers and formatting",()=>{
    if(!menu.hidden) return close();
    menu.hidden=false;
    toggle.setAttribute("aria-expanded","true");
    show(input.selectionStart!==input.selectionEnd?"Format":"Emoji");
  },"smile");
  toggle.setAttribute("aria-controls",menu.id);
  toggle.setAttribute("aria-expanded","false");
  toggle.onmousedown=menu.onmousedown=e=>e.preventDefault();
  input.before(toggle,menu);
  menu.append(tabs,items);
  let request:AbortController|undefined;
  function close() {
    request?.abort();
    menu.hidden=true;
    items.replaceChildren();
    toggle.setAttribute("aria-expanded","false");
  }
  function show(tab:string) {
    request?.abort();
    for(const child of tabs.children) child.setAttribute("aria-pressed",String(child.textContent===tab));
    items.replaceChildren();
    items.scrollTop=0;
    items.className="symbols-"+tab;
    if(tab==="Emoji") {
      for(const char of emoji) items.append(button(char,()=>{
        input.setRangeText(char,input.selectionStart,input.selectionEnd,"end");
        input.dispatchEvent(new Event("input",{bubbles:true}));
      }));
    } else if(tab==="Format") {
      for(const style of ["Bold","Italic","Strike","Code","Clear"] as const) {
        const choice=button(style,()=>{
          if(input.selectionStart===input.selectionEnd) {
            items.replaceChildren(el("small","Select text first"));
            return;
          }
          mark(style);
          close();
          input.focus();
        });
        choice.className="style-"+style;
        items.append(choice);
      }
    } else {
      const sticker=tab==="Stickers";
      const list=recent().filter(m=>{
        const a=m.attachments?.[0];
        return a && (!a.size || a.size<=16*1024*1024) && !m.senderDeleted && (sticker?a.type==="sticker" && /^image\/(png|jpeg|webp)$/.test(a.mimeType ?? "")
          : a.mimeType==="image/gif" || (a.gif && a.mimeType==="video/mp4"));
      }).slice(-18).reverse();
      if(!list.length) items.append(el("small","No recent "+tab+" in this chat"));
      list.forEach((m,i)=>{
        const file=m.attachments![0], mime=file.mimeType!;
        const media=mime==="video/mp4"?el("video"):el("img");
        if(media instanceof HTMLVideoElement) {media.muted=true;media.playsInline=true;media.loop=true;media.autoplay=true;}
        else media.loading="lazy";
        media.src=source(m);
        const label="Attach "+(sticker?"sticker":"GIF")+" "+(i+1);
        const choice=button(label,()=>void select());
        choice.className=getGridCornerClassName(i,list.length);
        choice.setAttribute("aria-label",label);
        choice.replaceChildren(media);
        items.append(choice);
        async function select() {
          request?.abort();
          const {signal}=request=new AbortController();
          choice.disabled=true;
          try {
            const r=await fetch(source(m),{signal,redirect:"error"});
            if(!r.ok || Number(r.headers.get("content-length"))>16*1024*1024) {
              await r.body?.cancel();
              throw Error();
            }
            const blob=await r.blob();
            if(signal.aborted) return;
            if(!blob.size || blob.size>16*1024*1024) throw Error();
            const name=(sticker?"sticker":"animation")+"."+mime.split("/")[1];
            add(new File([blob],name,{type:mime}),sticker?"sticker":"gif");
            close();
          } catch {
            if(!signal.aborted) choice.textContent="Retry";
          } finally {choice.disabled=false;}
        }
      });
    }
  }
  for(const name of ["Emoji","Stickers","GIFs","Format"]) tabs.append(button(name,()=>show(name)));
  document.addEventListener("pointerdown",e=>{
    if(!menu.hidden && !menu.contains(e.target as Node) && !toggle.contains(e.target as Node)) close();
  },true);
  document.addEventListener("keydown",e=>{
    if(e.key==="Escape" && !menu.hidden) { e.stopPropagation();e.preventDefault();close();toggle.focus(); }
  },true);
  return {close,toggle};
}
