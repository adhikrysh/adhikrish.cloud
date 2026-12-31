type Message = {
  callType?:"voice"|"video"|"unknown";
  id:string; chatID:string; timestamp:string; senderID?:string; senderName?:string; isSender?:boolean;
  senderAvatar?:string;
  replyPreview?:Pick<Message,"id"|"senderID"|"senderName"|"isSender"|"text"|"timestamp"|"attachments"|"chatID">;
  editedTimestamp?:string; canEdit?:boolean; canDelete?:boolean;
  reactions?:{key:string; count:number; mine?:string}[];
  senderDeleted?:boolean; readCount?:number;
  transactionID?:string;
  status?:"accepted"|"sent"|"failed"|"delivered";
  failure?:{reason:string;retryable:boolean};
  marks?:{from:number;to:number;style:'Bold'|'Italic'|'Strike'|'Code'}[];
  text?:string; linkedMessageID?:string; attachments?:{gif?:boolean;fileName?:string; type:string;mimeType?:string; size?:number; width?:number; height?:number; duration?:number; waveform?:number[]; voice?:boolean}[];
};
type Chat = {
  messagePins?:string[];
  broadcast?:boolean; mutedUntil?:number; isPinned?:boolean; directed?:boolean; directedMessage?:Message; taggedMessage?:Message;
  avatar?:string; lastReadID?:string; canRedactOthers?:boolean; direct?:boolean; isReadOnly?:boolean; id:string; title:string; network:string; accountID:string; preview?:Message;
  lastActivity?:string; unreadCount?:number; isMarkedUnread?:boolean; isArchived?:boolean; participants?:{items:{fullName?:string;username?:string;id:string}[]};
};
type Account = {accountID:string; bridge:{type:string}; status:string; user?:{id?:string;fullName?:string; username?:string}};
type Page<T> = {items:T[]; hasMore:boolean; oldestCursor?:string; newestCursor?:string; contactsAvailable?:boolean; activeChat?:Chat; chats?:Record<string,Chat>};
const get = <T extends HTMLElement = HTMLElement>(selector:string) => document.querySelector<T>(selector)!;
const timeFormat = new Intl.DateTimeFormat([], {hour:"numeric", minute:"2-digit"});
const dayFormat = new Intl.DateTimeFormat([], {month:"short", day:"numeric", year:"numeric"});
const clock = (s:string) => timeFormat.format(new Date(s));
const date = (s:string) => dayFormat.format(new Date(s));
const today = () => date(new Date().toISOString());
const unread = (c:Chat) => !!(c.unreadCount || c.isMarkedUnread);
// Pinning affects order only. An ordinary reply isn't a personal tag.
export function priority(chat:Chat) {
  return !chat.isArchived && !chat.broadcast && (chat.direct===true || !!chat.taggedMessage);
}
export function automatedAlert(message:Message) {
  const text=message.text?.trim() ?? "";
  return /^(?:your .{0,40}(?:verification|login|security) code (?:is|:)|(?:this is a )?security alert from |we (?:locked|suspended) your .{1,40} account|you(?:'ve| have) won .{0,40}(?:prize|gift card))|\b(?:reply stop to (?:unsubscribe|opt out)|do not share (?:this|your) code)\b/i.test(text);
}
function preview(m:Message) {
  if(m.callType) return (m.isSender?"Outgoing ":"Incoming ")+(m.callType==="unknown"?"call":m.callType+" call");
  if(m.text) return m.text;
  const file=m.attachments?.[0];
  if(file?.type==="sticker") return "Sticker";
  if(file?.voice) return "Voice message";
  if(file?.type==="image") return "Photo";
  if(file?.type==="video") return "Video";
  return file?.fileName || "Attachment";
}
// Bound JSON even with four-byte characters or escaped punctuation.
export function notificationPreview(chat:Chat,message:Message) {
  const compact=(value:string,max:number)=>{
    const chars=Array.from(value.slice(0,2*max+1).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069\s]+/gu," ").trim());
    return chars.length>max?chars.slice(0,max-1).join("")+"…":chars.join("");
  };
  const name=/^lid-/.test(message.senderName || "")?"":message.senderName;
  const title=compact(chat.direct && chat.title===chat.network && name ? name : chat.title,80);
  const sender=chat.direct?"":compact(name || "",60);
  const text=compact(preview(message),240);
  return {title:title || "Messages",body:sender?sender+": "+text:text};
}
function el<K extends keyof HTMLElementTagNameMap>(tag:K, text="", cls="") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}
function icon(name:string) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns,"svg"), use = document.createElementNS(ns,"use");
  svg.setAttribute("aria-hidden","true");
  use.setAttribute("href","#i-"+name);
  svg.append(use);
  return svg;
}
function button(label:string, run:()=>void, glyph?:string) {
  const b = el("button");
  b.type = "button";
  if (glyph) {
    b.title = label;
    b.setAttribute("aria-label",label);
    b.append(icon(glyph));
  } else b.textContent = label;
  b.onclick = run;
  return b;
}
function highlighted(node:HTMLElement, text:string, q:string) {
  node.textContent = "";
  const words = q.trim().split(/\s+/).filter(Boolean);
  if (!words.length) { node.textContent = text; return; }
  const pattern = new RegExp("("+words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|")+")","gi");
  text.split(pattern).forEach((s,i)=>node.append(i%2 ? el("mark",s) : s));
}
function networkLabel(c:Pick<Chat,"network">, label:string) {
  const node = el("small",label,"network");
  const network = c.network?.toLowerCase();
  if (["signal","telegram","whatsapp","instagram","slack"].includes(network)) {
    const glyph=icon(network);
    glyph.classList.add(network);
    glyph.removeAttribute("aria-hidden");
    glyph.setAttribute("role","img");
    glyph.setAttribute("aria-label",c.network);
    node.title=label;
    node.replaceChildren(glyph);
    const details=label.split(" / ").slice(1).join(" / ");
    if(details) node.append(el("span",details));
  }
  return node;
}
async function download(m:Message,index:number,b:HTMLButtonElement) {
  b.disabled=true;
  try {
    const r=await fetch("/attachment",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({chat:m.chatID,message:m.id,index}),redirect:"error"});
    if (!r.ok) throw Error();
    const link=el("a");
    link.download=m.attachments?.[index].fileName || "attachment";
    link.href=URL.createObjectURL(await r.blob());
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    return true;
  } catch { b.textContent="Retry download"; return false; }
  finally { b.disabled=false; }
}

export { type Message, type Chat, type Account, type Page,
  get, clock, date, today, unread, preview, el, icon, button, highlighted, networkLabel, download };


// The gateway resolves the current room thumbnail. Never load a third-party URL.
export function avatar(c:Chat) {
  const node=el("span","","avatar");
  const words=c.title.trim().split(/\s+/);
  const initials=/^\+?[\d ()-]+$/.test(c.title) ? c.title.slice(-2) :
    [words[0],...(words.length>1?[words.at(-1)!]:[])].map(w=>Array.from(w)[0]).join("").toUpperCase();
  const letters=el("span",initials);
  letters.setAttribute("aria-hidden","true");
  node.append(letters);
  if(c.avatar) {
    const photo=el("img");
    photo.alt="";
    photo.loading="lazy";
    photo.decoding="async";
    photo.onerror=()=>photo.remove();
    photo.src="/avatar?"+new URLSearchParams({chat:c.id,version:c.avatar});
    node.append(photo);
  }
  node.append(networkLabel(c,c.network));
  return node;
}

export const emoji=["👍","❤️","😂","😮","😢","🙏"];

// Link only explicit web URLs. Keep the visible text and destination together.
export function linkedText(node:HTMLElement,text:string,query="") {
  const part=(s:string)=>{
    if(!query) return node.append(s);
    const span=el("span");
    highlighted(span,s,query);
    node.append(...span.childNodes);
  };
  let offset=0;
  for(const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    let raw=match[0].replace(/[.,;:!?]+$/,"");
    if(raw.endsWith(")") && !raw.includes("(")) raw=raw.slice(0,-1);
    if(/[\\\u202a-\u202e\u2066-\u2069]/u.test(raw) || !URL.canParse(raw)) continue;
    const url=new URL(raw);
    if(url.username || url.password) continue;
    part(text.slice(offset,match.index));
    const link=el("a");
    highlighted(link,raw,query);
    link.href=url.href;
    link.target="_blank";
    link.rel="noopener noreferrer";
    node.append(link);
    offset=match.index+raw.length;
  }
  part(text.slice(offset));
}
