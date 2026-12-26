import {button,el,type Message} from "./ui.ts";

// Keep assignments stable as history pages arrive. Never use a name as an identity.
function code(id:string) {
  let value=0;
  for(const c of id) value=(Math.imul(value,31)+c.charCodeAt(0))>>>0;
  return value;
}
export function tint(node:HTMLElement,id:string) {
  node.style.setProperty("--speaker","var(--speaker-"+(code(id)%7)+")");
}

export function speakerLabels(items:Message[]) {
  const people=new Map<string,Set<string>>();
  for(const m of items) {
    if(m.isSender || !m.senderID || !m.senderName) continue;
    const ids=people.get(m.senderName) ?? new Set<string>();
    ids.add(m.senderID);
    people.set(m.senderName,ids);
  }
  return (m:Message)=>{
    const name=m.senderName || "Unknown sender";
    const ids=people.get(name);
    if(!m.senderID || !ids || ids.size<2) return name;
    const sorted=[...ids].sort();
    const index=sorted.indexOf(m.senderID);
    return index<0?name:name+" ("+(index+1)+")";
  };
}

function portrait(m:Message,label:string) {
  const node=el("span","","portrait");
  const name=m.senderName || label;
  const words=name.trim().split(/\s+/);
  node.textContent=/^\+?[\d ()-]+$/.test(name) ? name.slice(-2) :
    [words[0],...(words.length>1?[words.at(-1)!]:[])].map(w=>Array.from(w)[0]).join("").toUpperCase();
  node.setAttribute("aria-hidden","true");
  if(m.senderAvatar) {
    const img=el("img");
    img.alt="";
    img.loading="lazy";
    img.decoding="async";
    img.onerror=()=>img.remove();
    img.src="/avatar?"+new URLSearchParams({chat:m.chatID,message:m.id,version:m.senderAvatar});
    node.append(img);
  }
  return node;
}

export function senderDetails(m:Message,name:string,search:()=>void) {
  const panel=el("dialog","","speaker-card");
  panel.setAttribute("aria-label","Sender details");
  tint(panel,m.senderID!);
  panel.append(button("Close",()=>panel.close(),"close"),portrait(m,name),el("strong",name),
    button("Messages from this sender",()=>{panel.close();search();},"search"));
  panel.lastElementChild!.append("Messages from this sender");
  panel.onclose=()=>panel.remove();
  panel.onclick=e=>{if(e.target===panel) panel.close();};
  document.body.append(panel);
  panel.showModal();
}

// Span a sender's visible rows without reparenting mounted video/audio elements.
let runs:{start:HTMLElement;end:HTMLElement;rail:HTMLElement}[]=[];
function measure() {
  const heights=runs.map(({start,end})=>end.getBoundingClientRect().bottom-start.getBoundingClientRect().top);
  runs.forEach(({rail},i)=>rail.style.height=heights[i]+"px");
}
const size=new ResizeObserver(measure);
export function resetSpeakers() {
  size.disconnect();
  runs=[];
}
export function placeSpeakers(log:HTMLElement,byID:Map<string,Message>,label:(m:Message)=>string,open:(m:Message)=>void) {
  resetSpeakers();
  for(const row of log.querySelectorAll<HTMLElement>(":scope > article,:scope > .album-row")) {
    const first=row.matches("article")?row:row.querySelector("article")!;
    const m=byID.get(first.dataset.id!);
    if(row!==first) row.querySelectorAll("article > .speaker-rail").forEach(n=>n.remove());
    row.classList.toggle("with-speaker",!!m?.senderID && !m.isSender);
    if(!m?.senderID || m.isSender) continue;
    size.observe(row);
    let rail=row.querySelector<HTMLElement>(":scope > .speaker-rail");
    if(first.classList.contains("continued") && runs.length) {
      rail?.remove();
      runs.at(-1)!.end=row;
      continue;
    }
    if(!rail) {
      rail=el("div","","speaker-rail");
      const face=button("",()=>open(m));
      face.setAttribute("aria-label","View "+label(m));
      face.setAttribute("aria-haspopup","dialog");
      face.append(portrait(m,label(m)));
      tint(face,m.senderID);
      rail.append(face);
      row.prepend(rail);
    }
    runs.push({start:row,end:row,rail});
  }
  measure();
}
