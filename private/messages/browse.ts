import {type Message,type Chat,type Page,button,el,date,clock,preview,highlighted,networkLabel} from "./ui.ts";
import {requestJSON as call} from "./connection.ts";
import {openViewer,source} from "./viewer.ts";

type Personal={drafts:Record<string,{text:string;reply?:string}>;saved:{chat:string;message:string}[]};
let saved=new Set<string>(), loaded=false;
const key=(chat:string,message:string)=>JSON.stringify([chat,message]);
export async function loadPersonal() {
  const state=await call<Personal>("personal");
  saved=new Set(state.saved.map(s=>key(s.chat,s.message)));
  loaded=true;
  return state.drafts;
}

document.addEventListener("sessionexpired",()=>{saved.clear();loaded=false;});

export function savedAction(m:Message) {
  const id=key(m.chatID,m.id);
  const control=button(saved.has(id)?"Remove from saved":"Save message",async()=>{
    control.disabled=true;
    try {
      if(!loaded) await loadPersonal();
      const value=!saved.has(id);
      await call("personal",{chat:m.chatID,message:m.id,field:"saved",value});
      if(value) saved.add(id);
      else saved.delete(id);
      control.closest("dialog")?.close();
    } catch {
      control.textContent="Couldn’t update saved messages. Retry";
      control.disabled=false;
    }
  });
  return control;
}

type Jump=(c:Chat,m:Message)=>void;
const types={all:"All messages",media:"Media",image:"Photos",video:"Videos",file:"Files",link:"Links",voice:"Voice",audio:"Audio",saved:"Saved"};
function midnight(day:string,next=false) {
  if(!day) return;
  const d=new Date(day+"T00:00:00");
  if(next) d.setDate(d.getDate()+1);
  return d.getTime();
}

export function browse(jump:Jump,chat?:Chat,initial:keyof typeof types="all",phrase="",person?:{id:string;name:string},account?:string) {
  const panel=el("dialog","","browse"), head=el("header"), form=el("form"), body=el("div","","matches");
  const title=chat?.title || (initial==="saved"?"Saved messages":"Search messages");
  panel.setAttribute("aria-label",title);
  head.append(el("strong",title),button("Close",()=>panel.close(),"close"));
  const query=el("input"), kind=el("select"), sender=el("select"), start=el("input"), end=el("input");
  query.type="search";
  query.placeholder="Search messages";
  query.value=phrase;
  query.setAttribute("aria-label","Search messages");
  for(const [value,label] of Object.entries(types)) kind.add(new Option(label,value));
  kind.value=initial;
  kind.setAttribute("aria-label","Message type");
  sender.setAttribute("aria-label","Sender");
  sender.add(new Option("Any sender",""));
  sender.add(new Option("You","me"));
  const addPerson=(id:string,name:string)=>{
    if(![...sender.options].some(o=>o.value===id)) sender.add(new Option(name,id));
  };
  if(person) {addPerson(person.id,person.name);sender.value=person.id;}
  if(chat) void call<Chat>("chat",{chat:chat.id}).then(details=>{
    for(const p of details.participants?.items || []) addPerson(p.id,p.fullName || p.username || p.id);
  }).catch(()=>{ /* Results also supply recent senders. */ });
  const label=(name:string,input:HTMLInputElement)=>{
    const l=el("label",name);
    input.type="date";
    l.append(input);
    return l;
  };
  const go=button("Jump to date",()=>{if(start.value) void search(undefined,true);else start.focus();});
  const submit=el("button","Search");
  submit.type="submit";
  const fields=el("div","","browse-filters");
  fields.append(sender,label("From",start),label("Through",end),go,submit);
  const filters=button("Filters",()=>{
    fields.hidden=!fields.hidden;
    filters.setAttribute("aria-expanded",String(!fields.hidden));
  });
  fields.hidden=initial!=="all";
  filters.setAttribute("aria-expanded",String(!fields.hidden));
  form.append(query,kind,filters,fields);
  let version=0;
  const videos=new IntersectionObserver(entries=>{
    for(const entry of entries) if(entry.isIntersecting) {
      const clip=entry.target as HTMLVideoElement;
      videos.unobserve(clip);
      clip.src=clip.dataset.src!;
    }
  });
  const visit=(c:Chat,m:Message)=>{panel.close();jump(c,m);};
  async function search(cursor?:string,jumpToDate=false) {
    const id=++version;
    const type=kind.value;
    const after=midnight(start.value),before=midnight(end.value,true);
    if(!cursor) {
      videos.disconnect();
      body.replaceChildren();
      body.classList.toggle("tiles",["image","video","media"].includes(type));
    }
    if(after!==undefined && before!==undefined && after>=before) {
      body.append(el("p","Choose an end date on or after the start date.","note"));
      return;
    }
    const loading=el("p","Searching…","note");
    body.append(loading);
    try {
      const page=await call<Page<Message>>("browse",{chat:chat?.id,account:account || undefined,sender:sender.value || undefined,
        after,before,kind:type==="all"?undefined:type,query:query.value.trim() || undefined,cursor,
        direction:jumpToDate?"forward":undefined});
      if(id!==version) return;
      loading.remove();
      for(const m of page.items) {
        const c=chat || page.chats?.[m.chatID];
        if(!c || c.id!==m.chatID || (account && c.accountID!==account)) continue;
        if(jumpToDate) return visit(c,m);
        if(m.senderID && !m.isSender) addPerson(m.senderID,m.senderName || m.senderID);
        const line=el("div","","name");
        const who=m.isSender?"You":m.senderName || c.title;
        if(!chat) line.append(networkLabel(c,c.network));
        line.append(el("strong",chat?who:c.title),el("time",date(m.timestamp)+" "+clock(m.timestamp)));
        const tile=body.classList.contains("tiles");
        const b=button("",()=>tile?openViewer(c.id,m):visit(c,m));
        if(tile) {
          const video=m.attachments?.[0]?.type==="video";
          const unavailable=()=>{
            b.replaceChildren(el("small","Preview unavailable"));
            b.title="Open original message";
            b.onclick=()=>visit(c,m);
          };
          if(video) {
            const clip=el("video");
            clip.preload="metadata";
            clip.muted=clip.playsInline=true;
            clip.onerror=unavailable;
            clip.dataset.src=source(m)+"#t=0.001";
            videos.observe(clip);
            b.append(clip,el("span","▶ "+clock(m.timestamp)));
          } else {
            const img=el("img");
            img.loading="lazy";
            img.alt="";
            img.onerror=unavailable;
            img.src=source(m);
            b.append(img);
          }
          b.setAttribute("aria-label",preview(m)+" "+date(m.timestamp)+" "+clock(m.timestamp));
        } else {
          const snippet=el("p");
          highlighted(snippet,preview(m),query.value);
          const caption=el("div","","caption");
          caption.append(line,snippet);
          b.className="row";
          b.append(caption);
        }
        body.append(b);
      }
      const more=page.oldestCursor;
      if(more && page.hasMore && more!==cursor) {
        const next=button("Load more",()=>{next.remove();void search(more);});
        next.className="more";
        body.append(next);
      }
      if(!body.childElementCount) body.append(el("p","No matches","note"));
    } catch {
      if(id===version) loading.replaceChildren("Search unavailable ",button("Retry",()=>{loading.remove();void search(cursor,jumpToDate);}));
    }
  }
  form.onsubmit=e=>{e.preventDefault();void search();};
  kind.onchange=sender.onchange=()=>void search();
  panel.onclose=()=>{version++;videos.disconnect();panel.remove();};
  panel.onclick=e=>{if(e.target===panel) panel.close();};
  panel.append(head,form,body);
  document.body.append(panel);
  panel.showModal();
  void search();
}
