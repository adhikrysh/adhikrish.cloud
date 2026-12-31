import {newChat} from "./newchat.ts";
import {pushActive,pushSettings,setupPush,viewing} from "./notifications.ts";
import * as connection from "./connection.ts";
import { type Message, type Chat, type Account, type Page,
  get, clock, date, today, unread, priority, automatedAlert, preview, el, icon, button, highlighted, networkLabel, avatar } from "./ui.ts";

import {call, bindMessage, clearSelection, gesture, chatActions, messageActions, appendReactions} from "./actions.ts";

import {delivery,readUpdates,mergeReads,watchPresence,showPrivacy} from "./receipts.ts";
import {attachment} from "./media.ts";

import {browse,loadPersonal} from "./browse.ts";
import {placeSpeakers,resetSpeakers,senderDetails,speakerLabels,tint} from "./speakers.ts";
import {source as mediaSource,setupViewer} from "./viewer.ts";
import {arrangeAlbums,unpackAlbums} from "./albums.ts";
import {formattedText} from "./symbols.ts";
import {phone,acknowledgeMessages,restoreDrafts,saveDraft,clearComposer,setupComposer, drafts, draft, compose, composer, clearPreview} from "./composer.ts";

const list = get("#list"), thread = get("#thread"), log = get("#history"), receipt = get("#receipt");
const search = get<HTMLInputElement>("aside input"), find = get<HTMLInputElement>("#find input");
const accounts = new Map<string,Account>();
let contactsAvailable:boolean|undefined;
function label(a:Account) {
  const name=(v:Account)=>[v.bridge.type,v.user?.username || v.user?.fullName].filter(Boolean).join(" / ");
  const title=name(a);
  return [...accounts.values()].some(v=>v.accountID!==a.accountID && name(v)===title) ? title+" / "+a.accountID : title;
}
let view = "priority", account = "", query = "", active:Chat|undefined, target:Pick<Message,"id">|undefined;
let listVersion = 0, threadVersion = 0;
get("#new-chat").onclick=()=>newChat(accounts,account,openChat);

function source(c:Chat) {
  const a=accounts.get(c.accountID);
  if(a && a.bridge.type===c.network) return label(a);
  if(!a && c.accountID.toLowerCase()===c.network.toLowerCase()) return c.network;
  const user = a?.user;
  return [c.network,user?.username || user?.fullName || c.accountID].filter(Boolean).join(" / ");
}
// Avoid a second banner when the service worker handles a priority alert.
let alerts="priority", alertTimer=0;
try { alerts=localStorage.getItem("message-alerts") || "priority"; } catch {}
const banner=button("",()=>{});
banner.id="inbox-alert";
banner.hidden=true;
banner.setAttribute("aria-live","polite");
document.body.append(banner);
function alertSetting() {
  const label=el("label","In-app alerts "), choice=el("select");
  for(const [id,text] of [["off","Off"],["priority","Priority"],["all","All"]]) choice.add(new Option(text,id));
  choice.value=alerts;
  choice.onchange=()=>{
    alerts=choice.value;
    banner.hidden=true;
    try { localStorage.setItem("message-alerts",alerts); } catch {}
  };
  label.append(choice);
  return label;
}
function notify(chat:string,important:boolean,title:string,body:string) {
  if(important && pushActive()) return;
  if(expired || document.hidden || active?.id===chat || !(alerts==="all" || (alerts==="priority" && important))) return;
  clearTimeout(alertTimer);
  banner.hidden=false;
  banner.textContent=title?[title,body].filter(Boolean).join(" · "):"Open new message";
  banner.onclick=async()=>{
    const version=threadVersion;
    try {
      const c=chats.get(chat) || await call<Chat>("chat",{chat});
      if(!expired && version===threadVersion) openChat(c);
    } catch { banner.textContent="Couldn’t open chat. Retry"; }
  };
  alertTimer=window.setTimeout(()=>banner.hidden=true,5000);
}
// The account filter applies to both streams and cross-network search.
const privacyLabel=el("small");
get("#accounts").addEventListener("toggle",()=>{
  if(get("#accounts").matches(":popover-open") && accounts.has("whatsapp")) void showPrivacy(privacyLabel);
});
function filters() {
  const menu=get("#accounts");
  const refresh=button("Refresh accounts",()=>checkAccounts(true),"refresh");
  refresh.disabled=checking;
  const heading=el("header");
  heading.append(el("strong","Accounts"),refresh);
  menu.replaceChildren(heading);
  function choose(id:string) {
    account=id;
    menu.hidePopover();
    filters();
    reset();
  }
  if(accounts.size>1) {
    const all=button("All accounts",()=>choose(""));
    all.setAttribute("aria-pressed",String(!account));
    menu.append(all);
  }
  for(const a of accounts.values()) {
    const item=accounts.size>1?button("",()=>choose(a.accountID)):el("div");
    item.className="account";
    if(accounts.size>1) item.setAttribute("aria-pressed",String(a.accountID===account));
    const badge=networkLabel({network:a.bridge.type},a.bridge.type);
    badge.setAttribute("aria-hidden","true");
    const online=a.status==="connected";
    item.append(badge,el("span",label(a)),el("small",online?"connected":"offline",online?"good":"bad"));
    menu.append(item);
    if(a.accountID==="whatsapp") {
      menu.append(privacyLabel);
      if(contactsAvailable!==undefined) menu.append(el("small",contactsAvailable?"Contacts available":"Contacts unavailable"));
    }
    if(!online && a.accountID==="telegram") menu.append(el("p","For first login, scan the private pairing code in Telegram under Settings → Devices → Link Desktop Device."));
    if(!online && a.accountID==="whatsapp") menu.append(el("p","To link WhatsApp, open the private pairing window on your Mac and scan the code in Linked Devices."));
  }
  if(!accounts.size) menu.append(el("p",checking?"Checking accounts…":"Couldn’t load accounts. Try refreshing."));
  menu.append(button("Saved messages",()=>{menu.hidePopover();browse(jump,undefined,"saved","",undefined,account);}),alertSetting(),pushSettings);
  const selected=accounts.get(account);
  get("#profile").classList.toggle("filtered",!!selected);
  search.placeholder=selected?"search "+label(selected):"search";
}

const priorityTag=(c:Chat)=>view==="priority" && !query && !c.direct ? c.taggedMessage : undefined;
function showPreview(node:HTMLElement,c:Chat,hit?:Message) {
  hit??=priorityTag(c);
  const d=!hit && !query ? drafts.get(c.id) : undefined;
  const m=hit || c.preview;
  node.hidden=false;
  node.classList.remove("withdrawn");
  if(d && (d.text.trim() || d.reply || d.files?.length)) {
    const type=d.files?.[0]?.file.type.split("/")[0];
    const label=type==="image"?"Photo":type==="video"?"Video":d.files?.length?"Attachment":"Reply";
    node.replaceChildren(el("em","Draft: "),d.text.trim() || label);
  } else if(m) {
    const sender=m.isSender ? "You" : !c.direct && m.senderName;
    node.classList.toggle("withdrawn",!!m.senderDeleted);
    highlighted(node,preview(m),query);
    if(sender && !m.callType) node.prepend(sender+": ");
  } else node.hidden=true;
}
document.addEventListener("draftchange",e=>{
  const chat=(e as CustomEvent<string>).detail;
  const selector=".row[data-hit='']"+(chat?'[data-chat="'+CSS.escape(chat)+'"]':"");
  for(const row of list.querySelectorAll<HTMLElement>(selector)) {
    const c=chats.get(row.dataset.chat!);
    if(c) showPreview(row.querySelector("p")!,c);
  }
});

const chatMenu=get("#chat-menu");
function showChatMenu(c:Chat,x:number,y:number) {
  const option=(name:string,glyph:string,field:string,value:boolean)=>{
    const item=button(name,()=>{chatMenu.hidePopover();void change(c,field,value);});
    item.prepend(icon(glyph));
    return item;
  };
  chatMenu.replaceChildren(
    option(unread(c)?"Mark as read":"Mark as unread",unread(c)?"read":"mail","unread",!unread(c)),
    option(c.isPinned?"Unpin":"Pin to top","pin","pin",!c.isPinned),
    option(c.isArchived?"Restore":"Archive",c.isArchived?"restore":"archive","archive",!c.isArchived)
  );
  chatMenu.showPopover();
  const margin=8;
  chatMenu.style.left=Math.max(margin,Math.min(x,innerWidth-chatMenu.offsetWidth-margin))+"px";
  chatMenu.style.top=Math.max(margin,y+chatMenu.offsetHeight+margin>innerHeight?y-chatMenu.offsetHeight:y)+"px";
  chatMenu.querySelector("button")?.focus({preventScroll:true});
}
function row(c:Chat,hit?:Message) {
  const destination=hit ?? priorityTag(c);
  const b = button("",()=>destination?jump(c,destination):openChat(c));
  if(!hit) {
    b.addEventListener("click",e=>{
      if(e.detail===2 && !phone.matches) {
        e.stopImmediatePropagation();
        showChatMenu(chats.get(c.id) ?? c,e.clientX,e.clientY);
      }
    },true);
  }
  b.className = unread(c) ? "row unread" : "row";
  b.dataset.chat = c.id;
  b.dataset.hit = hit?.id || "";
  const caption = el("div","","caption"), line = el("div","","name"), title = el("strong");
  title.textContent=c.title;
  line.append(title);
  if(c.isPinned && !hit) {
    const pin=icon("pin");
    pin.removeAttribute("aria-hidden");
    pin.setAttribute("role","img");
    pin.setAttribute("aria-label","Pinned");
    pin.classList.add("muted");
    line.append(pin);
  }
  const m = destination || c.preview, t = m?.timestamp || c.lastActivity;
  if (t) line.append(el("time",date(t)===today()?clock(t):new Date(t).toLocaleDateString([],{month:"short",day:"numeric"})));
  caption.append(line);
  const snippet=el("p");
  showPreview(snippet,c,hit);
  caption.append(snippet);
  const sameNetwork = [...accounts.values()].filter(a=>a.bridge.type===accounts.get(c.accountID)?.bridge.type);
  if (sameNetwork.length>1) line.insertBefore(el("small",source(c).split(" / ").slice(1).join(" / ")),line.querySelector("time"));
  b.append(avatar(c),caption);
  b.title = source(c);
  if(!hit) gesture(b,right=>change(c,right?"archive":"pin",right?!c.isArchived:!c.isPinned,false,b),
    right=>right?(c.isArchived?"Restore":"Archive"):(c.isPinned?"Unpin":"Pin"));
  return b;
}
function selectRow() {
  for (const b of list.querySelectorAll<HTMLElement>(".row")) {
    if (b.dataset.chat===active?.id && b.dataset.hit===(target?.id || "")) b.setAttribute("aria-current","true");
    else b.removeAttribute("aria-current");
  }
}
function belongs(c:Chat) {
  if (account && account!==c.accountID) return false;
  if (query) return true;
  if (view==="archive") return c.isArchived;
  return !c.isArchived && (view==="all" || (view==="priority" ? priority(c) : unread(c)));
}
const next = <T>(p:Page<T>) => p.hasMore ? p.oldestCursor : undefined;
let chatCursor:string|undefined, hitCursor:string|undefined;
const chats = new Map<string,Chat>(), hits = new Map<string,{c:Chat;m:Message}>();
// Ignore late responses when the owner switches streams or changes the search.
let pendingRefresh:"background"|"fresh"|undefined;
let loadingList=0, accountsAsOf=0;
// The snapshot and stream race on first load. A matching revision means
// no updates were missed before the stream started.
let listRevision:string|undefined, openingRevision:string|undefined;
async function load(mode:"reset"|"refresh"|"more"="reset",background=false) {
  if(expired) return;
  if(mode==="refresh" && loadingList) {
    if(!background) pendingRefresh="fresh";
    else pendingRefresh??="background";
    return;
  }
  loadingList++;
  try { await loadList(mode,background); }
  finally {
    loadingList--;
    if(!loadingList && openingRevision!==undefined) {
      if(listRevision!==openingRevision) pendingRefresh="fresh";
      openingRevision=undefined;
    }
    if(!loadingList && pendingRefresh) {
      const queued=pendingRefresh;
      pendingRefresh=undefined;
      void load("refresh",queued==="background");
    }
  }
}
let checking=false;
function offlineNotice() {
  list.querySelectorAll(".offline").forEach(n=>n.remove());
  for(const a of accounts.values()) {
    if(accountsAsOf && (!account || a.accountID===account) && a.status!=="connected")
      list.prepend(el("p",a.bridge.type+" is offline","note offline"));
  }
}
async function checkAccounts(force=false) {
  if(checking || (!force && Date.now()-accountsAsOf<60000)) return;
  checking=true;
  if(force) { filters(); if(accounts.has("whatsapp")) void showPrivacy(privacyLabel); }
  try {
    const data=await call<Account[]>("accounts");
    accounts.clear();
    data.forEach(a=>accounts.set(a.accountID,a));
    accountsAsOf=Date.now();
    if(account && !accounts.has(account)) {
      account="";
      reset();
    }
    offlineNotice();
    if(force) void refreshContacts();
    if(active) header();
  } catch {
    accounts.clear();
    accountsAsOf=0;
  } finally {
    checking=false;
    if(!expired) {
      connection.networks([...accounts.values()]);
      filters();
    }
  }
}
const overview=get("#empty");
const stamp=(c:Chat)=>c.preview?.timestamp || c.lastActivity || "";
const recentWindow=7*24*60*60*1000;
function showOverview(items:Chat[]) {
  const box=el("div","","overview");
  const important=view==="priority";
  const chosen=(c:Chat)=>important?c.taggedMessage:c.directedMessage;
  const sorted=items.filter(c=>unread(c) && (!important || priority(c))).sort((a,b)=>(Date.parse(stamp(b))||0)-(Date.parse(stamp(a))||0));
  const directedTime=(c:Chat)=>Date.parse(chosen(c)?.timestamp ?? "") || 0;
  const directed=sorted.filter(c=>!c.direct && chosen(c)).sort((a,b)=>directedTime(b)-directedTime(a));
  const heading=el("h2",sorted.length ? sorted.length+" unread chat"+(sorted.length===1?"":"s") : "No unread chats");
  if(directed.length) heading.append(el("span",", "+directed.length+(important?" with mentions":" with mentions or replies")));
  box.append(heading);
  const now=Date.now();
  const recent=sorted.filter(c=>{
    if(!c.direct || !c.preview || c.preview.isSender) return false;
    if(important) return true;
    if(automatedAlert(c.preview)) return false;
    const age=now-Date.parse(c.preview.timestamp);
    return age>=0 && age<=recentWindow;
  });
  if(sorted.length && !directed.length && !recent.length) {
    box.append(el("p",important?"No new mentions or direct messages.":"No mentions, replies or recent direct messages.","note"));
  }
  for(const [title,items] of [[important?"Mentions":"Mentions & replies",directed],[important?"Direct messages":"Recent direct messages",recent]] as const) {
    const group=items.slice(0,3);
    if(!group.length) continue;
    box.append(el("h3",title,"pill"));
    for(const c of group) {
      const hit=c.direct ? undefined : chosen(c);
      const item=button("",()=>hit?jump(c,hit):openChat(c)), caption=el("span","","caption");
      const m=c.direct ? c.preview : hit, t=m?.timestamp;
      caption.append(el("strong",c.title));
      if(m) caption.append(el("p",(m.isSender?"You: ":!c.direct && m.senderName?m.senderName+": ":"")+preview(m)));
      else {
        item.disabled=true;
        caption.append(el("p","Message unavailable"));
      }
      if(accounts.size>1) item.append(networkLabel(c,c.network));
      item.append(caption);
      if(t) {
        const time=el("time",date(t)===today()?clock(t):date(t));
        time.dateTime=t;
        time.title=hit?"Mention or reply":"Last activity";
        item.append(time);
      }
      box.append(item);
    }
  }
  overview.replaceChildren(box);
}
// Priority can hide groups. Read the unread stream separately without loading any timelines.
async function overviewForInbox() {
  if(active || phone.matches || expired) return;
  if(query || view==="archive") {
    overview.replaceChildren(el("p","Select a conversation","note"));
    return;
  }
  const version=listVersion;
  if(view!=="priority" && !chatCursor) return showOverview([...chats.values()]);
  if(!overview.children.length) overview.replaceChildren(el("p","Checking unread chats…","note"));
  const items=new Map<string,Chat>(), seen=new Set<string>();
  let cursor:string|undefined;
  try {
    do {
      const page:Page<Chat>=await call("chats",{view:"unread",account,background:true,cursor});
      if(version!==listVersion || active || phone.matches || expired) return;
      for(const c of page.items) if(!c.isArchived && (!account || account===c.accountID)) items.set(c.id,c);
      cursor=next(page);
      if(cursor && seen.has(cursor)) throw Error("Repeated inbox cursor");
      if(cursor) seen.add(cursor);
    } while(cursor);
    showOverview([...items.values()]);
  } catch {
    if(version===listVersion && !active && !expired) {
      overview.replaceChildren(el("p","Couldn’t check unread chats","note"));
    }
  }
}
phone.addEventListener("change",overviewForInbox);
// Keep references to the last inbox page while search replaces the visible
// results. Filtering never waits on contact resolution or full-text search.
let inboxRows:Chat[]=[], inboxView="", inboxAccount="";
document.addEventListener("sessionexpired",()=>{inboxRows=[];});
function searchFocus() {
  const focused=document.activeElement;
  if(!(focused instanceof HTMLButtonElement) || !list.contains(focused) || !focused.dataset.chat) return;
  return ()=>{
    const next=[...list.querySelectorAll<HTMLButtonElement>(".row")].find(b=>
      b.dataset.chat===focused.dataset.chat && b.dataset.hit===focused.dataset.hit);
    (next ?? search).focus({preventScroll:true});
  };
}
function renderChats(chats:Map<string,Chat>) {
  // Keep unchanged buttons and decoded avatars mounted across live updates.
  const existing=new Map<string,HTMLElement>();
  for(const node of [...list.children] as HTMLElement[]) {
    if(!node.dataset.hit && node.dataset.chat && chats.has(node.dataset.chat)) existing.set(node.dataset.chat,node);
    else node.remove();
  }
  const context=JSON.stringify([view,query,today(),...accounts.values()]);
  let cursorRow=list.firstElementChild;
  chats.forEach(c=>{
    const old=existing.get(c.id);
    const key=context+JSON.stringify(c);
    if(old && rendered.get(old)===key) {
      if(old!==cursorRow) list.insertBefore(old,cursorRow);
      else cursorRow=old.nextElementSibling;
      return;
    }
    const node=row(c);
    rendered.set(node,key);
    list.insertBefore(node,cursorRow);
    if(old===cursorRow) cursorRow=old.nextElementSibling;
    old?.remove();
  });
  if(query && chats.size) list.prepend(el("p","Chats","note"));
}
function previewNames(items:Chat[]) {
  const restore=searchFocus();
  renderChats(new Map(items.filter(belongs).map(c=>[c.id,c])));
  list.append(el("p","Searching…","note searching"));
  selectRow();
  restore?.();
}
async function loadList(mode:"reset"|"refresh"|"more",background:boolean) {
  const recovery=catchup;
  const version = ++listVersion;
  if (mode==="reset" && !query) {
    const previous=inboxView===view && inboxAccount===account ? inboxRows.filter(belongs) : [];
    if(previous.length) {
      renderChats(new Map(previous.map(c=>[c.id,c])));
      selectRow();
      list.scrollTop=0;
    } else list.replaceChildren(el("p","Loading…","note"));
  }
  try {
    const more = mode==="more";
    void checkAccounts();
    const firstCursor=more?chatCursor:undefined;
    const params={view:query?"all":view,query,account,background,active:active?.id};
    const names=!more || firstCursor ? call<Page<Chat> & {revision:string}>("chats",{...params,cursor:firstCursor}) : undefined;
    const messages=query && (!more || hitCursor) ? call<Page<Message>>("search",{query,account,cursor:more?hitCursor:undefined}) : undefined;
    const [results,first]=await Promise.all([messages,names?.then(page=>{
      if(query && mode==="reset" && version===listVersion) previewNames(page.items);
      return page;
    })]);
    if (version!==listVersion) return;
    if(first && !more) listRevision=first.revision;
    if(first && contactsAvailable!==first.contactsAvailable) {
      contactsAvailable=first.contactsAvailable;
      filters();
    }
    const batch=first?.items.filter(belongs) || [];
    let cursor=first && next(first);
    // A refreshed first page alone would discard the rows we scrolled into.
    const retain=mode==="refresh" && list.scrollTop>0 ? chats.size : 1;
    while(cursor && batch.length<retain && !query) {
      const p=await call<Page<Chat>>("chats",{...params,cursor});
      if (version!==listVersion) return;
      batch.push(...p.items.filter(belongs));
      cursor=cursor===next(p)?undefined:next(p);
    }
    const restoreFocus=query ? searchFocus() : undefined;
    if (!more) { chats.clear(); hits.clear(); }
    chatCursor = cursor;
    hitCursor = next(results || {items:[],hasMore:false});
    batch.forEach(c=>chats.set(c.id,c));
    if(!query) {
      inboxRows=[...chats.values()];
      inboxView=view;
      inboxAccount=account;
    }
    for (const m of results?.items || []) {
      const c = results?.chats?.[m.chatID];
      if (c && belongs(c)) hits.set(JSON.stringify([c.id,m.id]),{c,m});
    }
    const offset = list.scrollTop;
    const top=list.getBoundingClientRect().top;
    const anchor=offset>0 && mode==="refresh" ? [...list.querySelectorAll<HTMLElement>(".row")].find(row=>row.getBoundingClientRect().bottom>top) : undefined;
    const y=anchor?.getBoundingClientRect().top;
    renderChats(chats);
    offlineNotice();
    if (hits.size) list.append(el("p","Messages","note"));
    hits.forEach(({c,m})=>list.append(row(c,m)));
    if (chatCursor || hitCursor) {
      const moreRows=button("Load more",async()=>{
        moreRows.disabled=true;
        try { await load("more"); }
        catch { moreRows.textContent="Retry loading more"; }
        finally { moreRows.disabled=false; }
      });
      list.append(moreRows);
    }
    if (!chats.size && !hits.size) list.append(el("p",query?"No matches":view==="priority"?"No priority conversations":"No conversations","note"));
    list.scrollTop = mode==="reset" && !restoreFocus?0:offset;
    restoreFocus?.();
    if(anchor && y!==undefined) {
      const row=[...list.querySelectorAll<HTMLElement>(".row")].find(n=>n.dataset.chat===anchor.dataset.chat);
      if(row) list.scrollTop+=row.getBoundingClientRect().top-y;
    }
    if (active && (first?.activeChat?.id===active.id || chats.has(active.id))) {
      active = first?.activeChat?.id===active.id ? first.activeChat : chats.get(active.id);
      header();
    }
    void overviewForInbox();
    selectRow();
    if(first) {
      connection.listShown();
      if(!more && !query && recovery===catchup && recovery) {
        recovery.inbox=true;
        finishRecovery();
      }
    }
  } catch (error) {
    if (version!==listVersion) return;
    // Keep the existing rows, reading position and both cursors on a failed page.
    if (mode==="more") throw error;
    if (mode==="refresh") return;
    if(query) {
      ++listVersion;
      list.querySelector(".searching")?.remove();
      list.append(el("p","Search unavailable","note"),button("Retry",()=>searchAll()));
    } else list.replaceChildren(el("p","Inbox unavailable","note"),button("Retry",()=>load()));
  }
}
function reset() {
  overview.replaceChildren();
  openChat();
  if(query) {clearTimeout(timer);previewNames([]);}
  for (const b of document.querySelectorAll<HTMLButtonElement>("nav button")) b.setAttribute("aria-pressed",String(!query && b.dataset.view===view));
  void load();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("nav button")) b.onclick = ()=>{
  clearTimeout(timer);
  view = b.dataset.view!;
  search.value = query = "";
  reset();
};
let typingTimer=0, typingChat="", openedAt=0;
function showTyping() {
  const text=get("#typing");
  if(text) text.hidden=!typingChat || typingChat!==active?.id;
}
// Adapted from Web A 5ccf8da8, PinnedMessageNavigation.tsx (GPL-3.0,
// modified 2026-12-30). Paint just the visible segments of its 36px rail.
function pinTrack(count:number,index:number) {
  const rail=el("span","","pin-track"), track=el("span");
  const barHeight=count===1?36:count===2?17:count===3?11:7.5;
  const trackHeight=count<=3?36:barHeight*count+2*(count-1);
  const reverse=count-index-1;
  const y=count<=4 || reverse<=1 ? 0 : reverse>=count-2 ? trackHeight-36 :
    (barHeight+4)/2+(reverse-2)*(barHeight+2);
  const start=Math.floor(y/(barHeight+2));
  track.style.transform="translateY("+((barHeight+2)*start-y)+"px)";
  for(let i=start;i<Math.min(count,start+5);i++) {
    const mark=el("i","",i===reverse?"current":"");
    mark.style.height=(count===3 && i===1?12:barHeight)+"px";
    track.append(mark);
  }
  rail.append(track);
  return rail;
}

const pinBar=button("",()=>{
  const ids=active?.messagePins;
  if(!active || !ids?.length) return;
  const id=ids[pinIndex];
  pinIndex=(pinIndex+1)%ids.length;
  jump(active,{id});
  showPins();
});
pinBar.id="message-pins";
pinBar.hidden=true;
get("#thread > header").after(pinBar);
let pinIndex=0, pinChat="", newestPin="";
function showPins() {
  const ids=active?.messagePins;
  if(!active || !ids?.length) {
    pinBar.hidden=true;
    pinBar.replaceChildren();
    pinChat=newestPin="";
    return;
  }
  if(active.id!==pinChat || newestPin!==ids[0] || pinIndex>=ids.length) pinIndex=0;
  newestPin=ids[0];
  pinChat=active.id;
  const item=messages.find(m=>m.id===ids[pinIndex]);
  const title=ids.length===1?"Pinned message":"Pinned message "+(pinIndex+1)+" of "+ids.length;
  const caption=el("span","","caption");
  caption.append(el("strong",title),el("small",item?preview(item).slice(0,160):"Jump to message"));
  pinBar.replaceChildren(pinTrack(ids.length,pinIndex),caption,icon("pin"));
  pinBar.hidden=false;
}

function header() {
  showPins();
  const c = active;
  if (!c) return;
  // The adapter advances the read marker on network confirmation,
  // including replies acknowledged after this tab closes.
  if (unreadAfter && c.lastReadID!==unreadAfter) clearUnreadDivider();
  // A permissions update can arrive independently of new history.
  if(compose.hidden!==!!c.isReadOnly) {
    compose.hidden=!!c.isReadOnly;
    composer();
    if(messages.length) {
      const top=log.scrollTop, position=remaining()>24 ? anchor() : undefined;
      renderHistory(position?.id);
      restore(position,position?top:log.scrollHeight);
    }
  }
  // Keep the avatar and action targets mounted across preview and read updates.
  const identity=get("#identity"), key=JSON.stringify([c.id,c.title,c.avatar,c.network,c.direct]);
  if(rendered.get(identity)===key) {showTyping();return;}
  rendered.set(identity,key);
  const caption = el("div","","caption");
  const labels=el("span","","chat-labels"), typing=el("small","typing…");
  typing.id="typing";
  const presence=el("small");
  presence.id="presence";
  presence.hidden=true;
  labels.append(el("strong",c.title),typing,presence,el("small",c.network,"network-name"));
  caption.append(avatar(c),labels);
  const details=button("Conversation details",()=>{
    const c=active!;
    chatActions(c,
      unread(c)?"Mark read":"Mark unread",c.isArchived?"Restore":"Archive chat",
      ()=>change(c,"unread",!unread(c)),()=>change(c,"archive",!c.isArchived),
      button(c.isPinned?"Unpin chat":"Pin chat",()=>{get<HTMLDialogElement>("dialog").close();void change(c,"pin",!c.isPinned);}),
      button("Shared media",()=>{get<HTMLDialogElement>("dialog").close();browse(jump,c,"media");}),
      button("Saved in this chat",()=>{get<HTMLDialogElement>("dialog").close();browse(jump,c,"saved");}));
  });
  details.setAttribute("aria-label","Conversation details");
  details.title="Conversation details";
  details.replaceChildren(caption);
  identity.replaceChildren(details);
  watchPresence(c);
  showTyping();
  get("#actions").replaceChildren(button("Search conversation",()=>toggleFind(),"search"));
}
let undoTimer=0;
function clearUndo() {
  clearTimeout(undoTimer);
  document.querySelector(".archive-undo")?.remove();
}
document.addEventListener("sessionexpired",clearUndo);
async function change(c:Chat,field:string,value:boolean,undo=false,swiped?:HTMLElement) {
  for (const b of get("#actions").querySelectorAll("button")) b.disabled=true;
  let leave:Animation|undefined;
  try {
    if(field==="archive" && swiped?.isConnected && !query && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      leave=swiped.animate([{translate:swiped.style.translate,opacity:1},{translate:"100% 0",opacity:0}],
        {duration:150,easing:"ease-out",fill:"forwards"});
    }
    if(field==="pin") await call("personal",{chat:c.id,field,value});
    else await call("state",{chat:c.id,field,value,message:c.preview?.id});
    if(expired) return;
    if(field==="archive") {
      await leave?.finished.catch(()=>{});
      if(expired) return;
      clearUndo();
      if(!undo) {
        const notice=el("div","","archive-undo");
        notice.setAttribute("role","status");
        notice.setAttribute("aria-label",value?"Chat archived":"Chat restored");
        notice.append(button("Undo",()=>{clearUndo();void change(c,field,!value,true);},"undo"));
        document.body.append(notice);
        undoTimer=window.setTimeout(clearUndo,6000);
      }
    }
    if (active?.id===c.id) {
      if (field==="pin") c.isPinned=value;
      if (field==="archive") c.isArchived=value;
      if (field==="unread") {
        if(!value) clearUnreadDivider();
        c.isMarkedUnread=value;
        c.unreadCount=0;
      }
      if (!belongs(c)) openChat();
      else { active=c; header(); }
    }
    await load("refresh");
  } catch {
    if (active?.id===c.id) { header(); receipt.textContent="Couldn’t update this chat. Check the account and try again."; }
    else { header(); list.prepend(el("p","Couldn’t update "+c.title,"bad")); }
  } finally {
    if(swiped) {
      leave?.cancel();
      swiped.style.removeProperty("translate");
      swiped.inert=false;
    }
    for(const b of get("#actions").querySelectorAll("button")) b.disabled=false;
  }
}

// A search has its own results. The timeline remains live until a specific hit is opened.
let messages:Message[] = [], older:string|undefined, newer:string|undefined, unreadAfter:string|undefined;
let speakerLabel=speakerLabels([]);
function showSender(m:Message) {
  const chat=active;
  if(!chat || chat.id!==m.chatID || !m.senderID) return;
  const id=m.senderID,name=speakerLabel(m);
  senderDetails(m,name,()=>browse(jump,chat,"all","",{id,name}));
}
function author(m:Message) { return m.isSender?"You":(active?.direct ? active.title : speakerLabel(m)); }
function quote(m?:Message) {
  const block=el("blockquote");
  if(m) {
    if(m.senderID && !active?.direct && !m.isSender) tint(block,m.senderID);
    if(["image","sticker"].includes(m.attachments?.[0]?.type || "")){
      const thumb=el("img");
      thumb.alt="";
      thumb.loading="lazy";
      thumb.onerror=()=>thumb.remove();
      thumb.src=mediaSource(m);
      block.append(thumb);
    }
    block.append(el("b",author(m)),el("span",preview(m)));
  }
  else block.textContent="Earlier message";
  return block;
}
function article(m:Message, byID:Map<string,Message>) {
  const item=el("article","",m.isSender?"mine":""), bubble=el("div","","bubble");
  item.dataset.id=m.id;
  if(m.isSender && m.transactionID) item.dataset.transaction=m.transactionID;
  if (target?.id===m.id) item.classList.add("match");
  if(!active?.direct && !m.isSender && (m.senderID || m.senderName)) {
    const label=author(m), name=el("strong",label,"speaker-name");
    if(m.senderID) {
      tint(name,m.senderID);
      const link=button(label,()=>showSender(m));
      link.setAttribute("aria-haspopup","dialog");
      name.replaceChildren(link);
    }
    item.setAttribute("aria-label","From "+label);
    bubble.append(name);
  }
  if (m.linkedMessageID) {
    const parent=byID.get(m.linkedMessageID) ?? m.replyPreview;
    const quoted=quote(parent);
    const b=button("Go to original message",()=>jump(active!,parent ?? {id:m.linkedMessageID!,chatID:m.chatID,timestamp:m.timestamp}));
    b.setAttribute("aria-label","Go to original message");
    b.replaceChildren(quoted);
    bubble.append(b);
  }
  m.attachments?.forEach((_,index)=>bubble.append(attachment(m,index,resizePhoto)));
  const body=el("p");
  if (m.callType) {
    body.className="call";
    body.append(icon(m.callType==="video"?"videoCall":"voiceCall"),el("span",preview(m)));
  } else if (m.text) { body.className="captioned"; formattedText(body,m,target?.id===m.id ? query : ""); }
  const time=el("time",(m.senderDeleted?"deleted ":m.editedTimestamp?"edited ":"")+clock(m.timestamp));
  time.dateTime=m.timestamp;
  body.append(time);
  bubble.append(body);
  if(!m.senderDeleted) appendReactions(m,bubble);
  const c=active!;
  const reply=()=>{
    if (active?.id!==m.chatID || c.isReadOnly || m.senderDeleted) return;
    const d=drafts.get(c.id)!;
    if(d.reply?.id!==m.id) delete d.attempt;
    d.reply=m;
    saveDraft(c.id);
    composer();
    draft.focus();
  };
  item.append(bubble);
  if(m.senderDeleted) {
    item.classList.add("withdrawn");
    time.title="Deleted by sender";
    bindMessage(item,m,true);
    return item;
  }
  const menu=()=>messageActions(m,bubble,reply,active!,ids=>{
    if(active?.id!==m.chatID) return;
    active.messagePins=ids;
    showPins();
  });
  delivery(item,m,c);
  item.tabIndex=0;
  item.setAttribute("aria-haspopup","dialog");
  item.setAttribute("aria-keyshortcuts","Shift+F10 Enter");
  item.onkeydown=e=>{
    if(e.target===item && (e.key==="Enter" || e.key==="ContextMenu" || (e.key==="F10" && e.shiftKey))) {
      e.preventDefault(); menu();
    }
  };
  if(!c.isReadOnly) {
    const quick=button("Reply to "+author(m),reply,"reply");
    quick.className="quick";
    item.append(quick);
  }
  bindMessage(item,m,!!c.isReadOnly);
  gesture(bubble,reply,right=>right || c.isReadOnly?"":"Reply",menu);
  return item;
}
// Insert before retained nodes rather than detaching a playing <video> on every sync.
const rendered=new WeakMap<Element,string>();
// The status stream and history requests race. A confirmation can arrive
// before the row exists, and a stale page can arrive after delivery.
type Confirmation=Pick<Message,"status"|"failure">;
const confirmations=new Map<string,Confirmation>();
const rank={accepted:0,sent:1,failed:2,delivered:3};
document.addEventListener("sessionexpired",()=>confirmations.clear());
function confirmedStatus(chat:string,id:string,update:Confirmation) {
  const key=JSON.stringify([chat,id]);
  const prior=confirmations.get(key);
  if(prior?.status && (!update.status || rank[prior.status]>=rank[update.status])) return prior;
  if(update.status && update.status!=="accepted") {
    confirmations.set(key,{status:update.status,failure:update.failure});
    if(confirmations.size>2000) confirmations.delete(confirmations.keys().next().value!);
  }
  return update;
}
function mergeStatus(m:Message) {
  if(!m.isSender) return;
  const update=confirmedStatus(m.chatID,m.id,m);
  if(update!==m) Object.assign(m,update);
}

// Adapted from Telegram Web A 5ccf8da8, src/hooks/useInfiniteScroll.ts
// getViewportSlice (GPL-3.0, modified 2026-12-30). Keep the full list and
// its opaque server cursors together. Only the mounted range slides.
let localBefore=false, localAfter=false;
function getViewportSlice(source:Message[],offsetId?:string) {
  const radius=80;
  const index=offsetId ? source.findIndex(m=>m.id===offsetId) : -1;
  const center=index<0 ? source.length : index;
  let from=Math.max(0,Math.min(center-radius,source.length-2*radius));
  let to=Math.min(source.length,from+2*radius);
  // Include the neighboring tiles at an album boundary.
  const photo=(i:number)=>source[i]?.attachments?.[0]?.type==="image";
  for(let n=0;n<9 && from>0 && photo(from) && photo(from-1);n++) from--;
  for(let n=0;n<9 && to<source.length && photo(to-1) && photo(to);n++) to++;
  localBefore=from>0;
  localAfter=to<source.length;
  return source.slice(from,to);
}

function renderHistory(focus?:string) {
  const visible=getViewportSlice(messages,focus);
  unpackAlbums(log);
  speakerLabel=speakerLabels(messages);
  const byID=new Map(messages.map(m=>[m.id,m]));
  const mounted=new Set(visible.map(m=>m.id));
  const existing=new Map([...log.querySelectorAll("article")].map(item=>[item.dataset.id,item]));
  log.querySelectorAll(":scope > :not(article)").forEach(node=>node.remove());
  for(const [id,item] of existing) if(!mounted.has(id!)) item.remove();
  // A reaction or edit can replace the highlighted row during a live refresh.
  const currentHit=matchBar.hidden ? undefined : found[matchIndex]?.id;
  const dates=visible.map(m=>date(m.timestamp));
  let day="", cursor=log.firstElementChild;
  function together(i:number) {
    const a=visible[i], b=visible[i+1];
    return !!a && !!b && !a.callType && !b.callType && a.id!==unreadAfter && a.isSender===b.isSender && (a.isSender || active?.direct || !!a.senderID && a.senderID===b.senderID) &&
      Date.parse(b.timestamp)-Date.parse(a.timestamp)<600000 && dates[i]===dates[i+1];
  }
  for (const [i,m] of visible.entries()) {
    if (dates[i]!==day) {
      day=dates[i];
      log.insertBefore(el("p",day===today()?"today":day,"day pill"),cursor);
    }
    if(i && visible[i-1].id===unreadAfter) log.insertBefore(el("p","Unread messages","day pill unread-divider"),cursor);
    const old=existing.get(m.id);
    const parent=m.linkedMessageID && (byID.get(m.linkedMessageID) ?? m.replyPreview);
    const {status,failure,readCount,...content}=m;
    const key=JSON.stringify([content,author(m),parent,parent && author(parent),target?.id===m.id,!!active?.isReadOnly]);
    const reuse=old && rendered.get(old)===key && old===cursor;
    const item=reuse?old:article(m,byID);
    item.classList.toggle("continued",together(i-1));
    item.classList.toggle("continuing",together(i));
    if(reuse) { delivery(item,m,active); cursor=item.nextElementSibling; continue; }
    if(currentHit===m.id) markMatch(item,true);
    rendered.set(item,key);
    log.insertBefore(item,cursor);
    if(old===cursor) cursor=old.nextElementSibling;
    old?.remove();
  }
  if(older && !localBefore) {
    const more=button("Load earlier messages",()=>historyPage("older"));
    more.className="history-edge";
    log.prepend(more);
  } else if(!messages.length) log.append(el("p","No messages yet","note"));
  showPins();
  arrangeAlbums(log,visible);
  acknowledgeMessages(log);
  if(active && !active.direct) placeSpeakers(log,byID,speakerLabel,showSender);
}

type Anchor={id:string; offset:number};
function anchor():Anchor|undefined {
  const top=log.getBoundingClientRect().top;
  for(const row of log.querySelectorAll<HTMLElement>("article[data-id]")) {
    const rect=row.getBoundingClientRect();
    if(rect.bottom>top) return {id:row.dataset.id!,offset:rect.top-top};
  }
}
function restore(position:Anchor|undefined,fallback:number) {
  const row=position && log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(position.id)+'"]');
  log.scrollTop=row ? log.scrollTop+row.getBoundingClientRect().top-log.getBoundingClientRect().top-position!.offset : fallback;
  lastTop=log.scrollTop;
  updateLatest();
}
// Some bridges omit dimensions or report the pre-rotation aspect ratio.
function resizePhoto(root:HTMLElement,ratio:number) {
  const visible=phone.matches && log.contains(root) && !root.closest(".album");
  const follow=visible && remaining()<24;
  const position=visible && !follow ? anchor() : undefined, top=log.scrollTop;
  root.style.setProperty("--photo-ratio",String(ratio));
  if(follow) log.scrollTop=log.scrollHeight;
  else if(position) restore(position,top);
}
function remaining() {return localAfter ? Infinity : log.scrollHeight-log.clientHeight-log.scrollTop;}
const latest=button("Jump to latest",jumpLatest,"down");
latest.id="latest";
latest.hidden=true;
get("footer").prepend(latest);
function updateLatest() {
  const hide=!active || (!target && !newer && remaining()<log.clientHeight/2);
  if(latest.hidden!==hide) latest.hidden=hide;
}
function scrollToEnd() {
  if(localAfter) renderHistory();
  log.scrollTop=log.scrollHeight;
}
function jumpLatest() {
  if(target || newer) openChat(active,undefined,true,true);
  else scrollToEnd();
}
// Keep the event order and the matching pagination cursors together. Never
// persist message bodies or resurrect a truncated page with the wrong cursor.
type Snapshot={items:Message[]; older?:string; newer?:string; position?:Anchor};
const recent=new Map<string,Snapshot>();
const origins:{chat:Chat;snapshot:Snapshot}[]=[];
const returnButton=button("Back to previous position",()=>{
  const origin=origins.pop();
  returnButton.hidden=!origins.length;
  if(origin) openChat(origin.chat,undefined,true,false,false,origin.snapshot);
},"back");
returnButton.id="return-position";
returnButton.hidden=true;
get("footer").prepend(returnButton);
function clearReturn() {
  origins.length=0;
  returnButton.hidden=true;
}
function jump(c:Chat,hit:Pick<Message,"id">) {
  closeFind();
  const position=anchor();
  if(active && position) {
    if(origins.length>=10) origins.shift();
    origins.push({chat:active,snapshot:{items:messages,older,newer,position}});
    returnButton.hidden=false;
  }
  if(active?.id===c.id && (localBefore||localAfter) && messages.some(m=>m.id===hit.id)) renderHistory(hit.id);
  const row=active?.id===c.id && log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(hit.id)+'"]');
  if(!row) return openChat(c,hit);
  row.scrollIntoView({block:"center"});
  row.classList.add("match");
  setTimeout(()=>{if(target?.id!==hit.id) row.classList.remove("match");},1500);
}
setupViewer(async m=>{
  document.querySelector<HTMLDialogElement>("dialog.browse[open]")?.close();
  const version=threadVersion;
  try {
    const c=active?.id===m.chatID ? active : chats.get(m.chatID) || await call<Chat>("chat",{chat:m.chatID});
    if(!expired && version===threadVersion) jump(c,m);
  } catch { receipt.textContent="Couldn’t open the original chat."; }
},()=>messages,m=>active?.id===m.chatID?author(m):m.senderName || "View message");
function remember() {
  if(!active || target || !messages.length) return;
  recent.delete(active.id);
  recent.set(active.id,{items:messages,older,newer,position:remaining()>12||newer ? anchor():undefined});
  if(recent.size>8) recent.delete(recent.keys().next().value!);
}

function clearUnreadDivider() {
  unreadAfter=undefined;
  log.querySelector(".unread-divider")?.remove();
}

// Only one page may be in flight for a thread. Preserve the reading position
// against an actual bubble, including when dates or quoted messages change height.
let paging=false, lastTop=0, queuedScroll=false, queuedForward=false, queuedRefresh=false;
const loadedCursors=new Set<string>();
// Start fetching a screen ahead on phones so a flick can keep moving.
function historyLead() { return phone.matches ? log.clientHeight : log.clientHeight/3; }
function fillHistory() {
  updateLatest();
  if(paging || !log.clientHeight) return;
  if(log.scrollHeight<=log.clientHeight && (older || newer)) void historyPage(older?"older":"forward");
  else if(older && log.scrollTop<=0) void historyPage("older");
}
// Rotation and layout-viewport resizes can reflow the history before
// visualViewport fires. Remember which chat was following its last row.
let following=false;
function followResize() {
  if(phone.matches && active && following && !target && !newer)
    log.scrollTop=log.scrollHeight;
}
new ResizeObserver(()=>{
  followResize();
  // WebKit can recalculate viewport-relative photo widths one frame later.
  if(phone.matches && following) requestAnimationFrame(followResize);
  fillHistory();
}).observe(log);
log.addEventListener("scroll",()=>{
  const top=log.scrollTop;
  following=remaining()<24;
  // Shift onto an overlapping page before asking the gateway for more.
  if((localBefore && top<lastTop && top<=historyLead()) ||
     (localAfter && top>lastTop && log.scrollHeight-log.clientHeight-top<=historyLead())) {
    const position=anchor();
    if(position) {
      renderHistory(position.id);
      restore(position,top);
      return;
    }
  }
  if (!localBefore && older && top<lastTop && top<=historyLead() && !log.querySelector(".history-edge.history-retry")) {
    if (paging) queuedScroll=true;
    else void historyPage("older");
  }
  if(newer && top>lastTop && remaining()<=historyLead()) {
    if(paging) queuedForward=true;
    else void historyPage("forward");
  }
  lastTop=top;
  updateLatest();
},{passive:true});

// Switching back before the first page returns should join the pending read.
// A new inbox object, sync or jump target must start a fresh request. Settled
// pages still belong exclusively to the normal history/scrollback path.
const openingPages=new WeakMap<Chat,{focus?:string;sync:number;request:Promise<Page<Message>>}>();
async function firstPage(chat:Chat,focus?:string) {
  const pending=openingPages.get(chat);
  if(pending && pending.focus===focus && pending.sync===lastSync) return pending.request;
  const request=focus ? call<Page<Message>>("context",{chat:chat.id,message:focus})
    : call<Page<Message>>("messages",{chat:chat.id});
  openingPages.set(chat,{focus,sync:lastSync,request});
  try { return await request; }
  finally { if(openingPages.get(chat)?.request===request) openingPages.delete(chat); }
}

async function historyPage(mode:"first"|"older"|"forward"|"refresh") {
  if (!active) return;
  if(mode!=="first" && paging) {
    if(mode==="refresh") queuedRefresh=true;
    if(mode==="older") queuedScroll=true;
    return;
  }
  if (mode==="first") {
    older=newer=undefined;
    loadedCursors.clear();
    queuedRefresh=queuedScroll=queuedForward=false;
  }
  const cursor=mode==="older"?older:mode==="forward"?newer:undefined;
  if((mode==="older" || mode==="forward") && !cursor) return;
  paging=true;
  const recovery=catchup;
  const version=++threadVersion;
  const edge=log.querySelector<HTMLButtonElement>("button.history-edge");
  if(edge && mode==="older") {edge.disabled=true;edge.textContent="Loading earlier messages…";}
  // Fast responses should paint only the conversation, without a loading flash.
  let loading=0;
  if(mode==="first") {
    log.replaceChildren();
    // Show text or one small image already identified by the inbox. Keep it outside messages and
    // recent so the first history page can replace or withdraw it completely.
    let placeholder:HTMLElement=log;
    const m=active.preview;
    const file=m?.attachments?.length===1 ? m.attachments[0] : undefined;
    const visual=file && (file.type==="sticker" || (file.type==="image" && file.size && file.size<=256*1024 &&
      /^image\/(jpeg|png|webp)$/.test(file.mimeType || "")));
    if(!target && !unreadAfter && m?.id && m.chatID===active.id &&
        (visual || (m.text && !m.attachments?.length)) && !m.replyPreview?.attachments?.length && !m.senderDeleted &&
        Number.isFinite(Date.parse(m.timestamp))) {
      speakerLabel=speakerLabels([m]);
      placeholder=el("div","","history-preview");
      placeholder.inert=true;
      const item=article(m,new Map());
      const image=item.querySelector<HTMLImageElement>(".photo img");
      if(image) {image.fetchPriority="high";image.loading="eager";}
      delete item.dataset.id; // Only authoritative history rows can receive actions.
      placeholder.append(item);
      log.append(placeholder);
    }
    loading=window.setTimeout(()=>{
      if(version===threadVersion) placeholder.prepend(el("p","Loading…","note"));
    },180);
  }
  try {
    const focus=target?.id || (mode==="first"?unreadAfter:undefined);
    let p:Page<Message>;
    if(mode==="first") {
      try { p=await firstPage(active,focus); }
      catch(error) {
        if(!focus || target || version!==threadVersion) throw error;
        p=await call<Page<Message>>("messages",{chat:active.id});
      }
    } else if(mode==="refresh" && focus) p=await call<Page<Message>>("context",{chat:active.id,message:focus});
    else p=await call<Page<Message>>("messages",{chat:active.id,cursor,direction:mode==="forward"?"forward":undefined});
    if (version!==threadVersion) return;
    // Catch up across page boundaries. Only keep old history when the two
    // ranges share an ID. A longer gap restarts pagination at the new range.
    let overlap=-1;
    if(mode==="refresh" && !target && !newer && messages.length) {
      const known=new Map(messages.map((m,i)=>[m.id,i]));
      const fetched=new Set<string>();
      const items:Message[]=[];
      for(;;) {
        for(const m of p.items) {
          if(m.chatID!==active.id) continue;
          items.push(m);
          const i=known.get(m.id);
          if(i!==undefined && (overlap<0 || i<overlap)) overlap=i;
        }
        const before=next(p);
        if(overlap>=0 || !before || fetched.size>=9) break;
        if(fetched.has(before)) throw Error("repeated history cursor");
        fetched.add(before);
        p=await call<Page<Message>>("messages",{chat:active.id,cursor:before});
        if(version!==threadVersion) return;
      }
      p={...p,items};
    }
    const top=log.scrollTop,height=log.scrollHeight,bottom=!localAfter && height-top-log.clientHeight<48;
    const position=mode==="older" || mode==="forward" || !bottom ? anchor():undefined;
    if(cursor) loadedCursors.add(mode+cursor);
    const replace=mode==="refresh" && (overlap<0 || !p.hasMore);
    if (replace) loadedCursors.clear();
    if(mode==="first" || mode==="forward" || replace) {
      newer=p.newestCursor;
      if(newer && loadedCursors.has("forward"+newer)) newer=undefined;
    }
    if(mode==="first" || mode==="older" || replace) {
      older=next(p);
      if (older && loadedCursors.has("older"+older)) older=undefined;
    }
    const keep=mode==="refresh" ? (replace ? [] : messages.slice(0,overlap)) : messages;
    const byID=new Map(keep.map(m=>[m.id,m]));
    for (const m of p.items) if (m.chatID===active.id) {
      mergeReads(m);
      mergeStatus(m);
      byID.set(m.id,m);
    }
    // A Matrix page can contain only edits, redactions or events we already
    // rendered. Continue immediately because the user may already be at the top.
    if (mode==="older" && older && byID.size===messages.length) {
      queuedScroll=true;
      return;
    }
    if(mode==="forward" && newer && byID.size===messages.length) {
      queuedForward=true;
      return;
    }
    if (target && !byID.has(target.id)) throw Error("Message no longer available");
    const updated=[...byID.values()].sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp));
    // Identical snapshots also confirm a successful reconnect.
    if(recovery && recovery===catchup && (mode==="first" || mode==="refresh")) {
      recovery.chat=active.id;
      finishRecovery();
    }
    if(mode==="refresh" && compose.hidden===!!active.isReadOnly && !receipt.querySelector("button") &&
        !log.querySelector(".history-retry") && messages.length===updated.length &&
        updated.every((m,i)=>m===messages[i] || JSON.stringify(m)===JSON.stringify(messages[i]))) {
      acknowledgeMessages(log);
      return;
    }
    messages=updated;
    const d=drafts.get(active.id);
    if(d?.reply && byID.get(d.reply.id)?.senderDeleted) {
      delete d.reply;
      delete d.attempt;
      saveDraft(active.id);
    }
    compose.hidden=!!active.isReadOnly;
    composer();
    renderHistory(mode==="first" ? target?.id || unreadAfter : position?.id);
    if(mode==="first") connection.chatShown(openedAt);
    const start=mode==="first" && log.querySelector(target?".match":".unread-divider");
    if(start) start.scrollIntoView({block:target?"center":"start"});
    else if(mode==="first" || (mode==="refresh" && bottom && !target)) log.scrollTop=log.scrollHeight;
    else restore(position,mode==="older"?top+log.scrollHeight-height:top);
    lastTop=log.scrollTop;
    // A pending WebKit resize can run before the restored scroll event.
    // The bottom of a partial page is not the end of the conversation.
    following=!newer && remaining()<24;
    updateLatest();
    requestAnimationFrame(fillHistory);
  } catch {
    if(version===threadVersion) {
      if(mode==="first") {
        const retry=button("Retry",()=>historyPage("first"));
        retry.className="history-retry";
        log.replaceChildren(el("p",target?"Message unavailable":"Messages unavailable","note"),retry);
      } else if(mode==="older" && edge?.isConnected) {
        edge.disabled=false;
        edge.classList.add("history-retry");
        edge.textContent="Retry loading earlier messages";
      } else receipt.replaceChildren("Messages unavailable ",button("Retry",()=>historyPage(mode)));
    }
  } finally {
    clearTimeout(loading);
    if (version===threadVersion) {
      paging=false;
      const resume=!localBefore && queuedScroll && older && log.scrollTop<=historyLead();
      const forward=queuedForward && newer && remaining()<=historyLead();
      queuedScroll=queuedForward=false;
      if(forward) void historyPage("forward");
      else if (resume) void historyPage("older");
      else if(queuedRefresh) {
        queuedRefresh=false;
        void historyPage("refresh");
      }
    }
  }
}
// Keep private room identifiers out of the URL and the browser's history database.
let route:Chat|undefined;
const session=crypto.randomUUID();
function back() {
  if(history.state?.messages===session) history.back();
  else openChat();
}
window.addEventListener("popstate",()=>{
  if(expired) return;
  if(history.state?.messages===session && route) openChat(route,undefined,true,false,true);
  else openChat(undefined,undefined,false,false,true);
});
function openChat(c?:Chat,hit?:Pick<Message,"id">,explicit=true,latestOnly=false,fromHistory=false,returning?:Snapshot) {
  clearSelection();
  banner.hidden=true;
  if(!hit && !returning) clearReturn();
  if(!fromHistory && c && explicit) {
    route=c;
    if(history.state?.messages!==session) history.pushState({messages:session},"");
  }
  openedAt=performance.now();
  closeFind();
  remember();
  latest.hidden=true;
  loadedCursors.clear();
  queuedRefresh=queuedScroll=queuedForward=false;
  log.querySelectorAll("video").forEach(node=>(node as HTMLMediaElement).pause());
  resetSpeakers();
  log.replaceChildren();
  localBefore=localAfter=false;
  clearPreview();
  clearTimeout(localTimer);
  ++threadVersion;
  paging=false;
  older=newer=undefined;
  active=c;
  connection.scope(account,c?.accountID);
  viewing(c?.id ?? null);
  following=false;
  target=hit;
  unreadAfter=!hit && !latestOnly && c?.unreadCount ? c.lastReadID : undefined;
  const entering=thread.hidden && !!c;
  thread.hidden=!c;
  document.body.classList.toggle("open",!!c);
  // Web A Main.scss layer motion, composited without delaying a chat request.
  if((entering || !c) && explicit && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const pane=c?thread:get("aside");
    if(phone.matches || c) pane.animate([
      {transform:"translate3d("+(phone.matches?(c?"100%":"-25%"):"12px")+",0,0)",opacity:phone.matches?1:.65},
      {transform:"translate3d(0,0,0)",opacity:1}
    ],{duration:phone.matches?280:150,easing:"cubic-bezier(.22,1,.36,1)"});
  }
  selectRow();
  if (!c) {
    watchPresence();
    rendered.delete(get("#identity"));
    finishRecovery();
    if(fromHistory) void overviewForInbox();
    return;
  }
  if(explicit && list.contains(document.activeElement)) log.focus({preventScroll:true});
  if (!drafts.has(c.id)) drafts.set(c.id,{text:""});
  messages=[];
  draft.value=drafts.get(c.id)!.text;
  // Drafts and file selection are local. They don't depend on a history request.
  compose.hidden=!!c.isReadOnly;
  receipt.textContent="";
  header();
  composer();
  const cached=returning || (!hit && !latestOnly && recent.get(c.id));
  // A cached page ending at the read marker has no unread row to anchor.
  // Fetch the boundary directly, since newer messages can span many pages.
  if(cached && (!unreadAfter || cached.position ||
      cached.items.some((m,i)=>m.id===unreadAfter && i+1<cached.items.length))) {
    messages=cached.items;
    messages.forEach(mergeStatus);
    older=cached.older;
    newer=cached.newer;
    renderHistory(cached.position?.id || unreadAfter);
    connection.chatShown(openedAt);
    restore(cached.position,log.scrollHeight);
    if(!cached.position) log.querySelector(".unread-divider")?.scrollIntoView({block:"start"});
    if(!newer) void historyPage("refresh");
    else fillHistory();
  } else void historyPage("first");
}
get("#back").onclick=back;
setupComposer({active:()=>active,recent:()=>messages,quote,jumpReply:m=>{
  if(active?.id===m.chatID) jump(active,m);
},latestEditable:()=>messages.findLast(m=>m.isSender && m.canEdit && !!m.text),accepted:chat=>{
  recent.delete(chat);
  if(active?.id===chat) {
    closeFind();
    if(target || newer) jumpLatest();
    else {
      scrollToEnd();
      void historyPage("refresh");
    }
  }
  void load("refresh");
}});
let timer=0, localTimer=0, resultVersion=0;
const results=el("div");
results.id="results";
results.hidden=true;
get("#find").after(results);
let beforeSearch:Anchor|undefined;
function searchAll(debounce=false) {
  clearTimeout(timer);
  query=search.value.trim();
  for (const b of document.querySelectorAll<HTMLButtonElement>("nav button")) b.setAttribute("aria-pressed",String(!query && b.dataset.view===view));
  ++listVersion;
  if(query) {
    const term=query.toLowerCase();
    previewNames(inboxRows.filter(c=>belongs(c) && c.title.toLowerCase().includes(term)).slice(0,100));
    list.scrollTop=0;
    if(debounce) {
      timer=window.setTimeout(()=>void load(),250);
      return;
    }
  }
  void load();
}
// The search list and the selected message share one query. Only go back
// to the gateway if the next result isn't already in a loaded timeline.
const findForm=get("#find"), matchBar=el("div"), showMatches=button("",listMatches);
const olderMatch=button("Next match",()=>stepMatch(1),"down");
const newerMatch=button("Previous match",()=>stepMatch(-1),"down");
matchBar.id="match-nav";
matchBar.hidden=true;
showMatches.setAttribute("aria-label","Show search results");
showMatches.setAttribute("aria-live","polite");
matchBar.append(showMatches,olderMatch,newerMatch);
find.after(matchBar);
const found:Message[]=[];
let matchIndex=-1, pageCursor:string|undefined, searching=false, chooseAfterLoad=false, contextVersion=0;
type SearchPage=Snapshot & {target?:Pick<Message,"id">};
let original:SearchPage|undefined, refreshOriginal=false;
const contexts:SearchPage[]=[];
function matchControls() {
  showMatches.textContent=(matchIndex+1)+" / "+found.length+(pageCursor?"+":"");
  olderMatch.disabled=matchIndex+1>=found.length && !pageCursor;
  newerMatch.disabled=matchIndex<=0;
}
function markMatch(row:HTMLElement,selected:boolean) {
  row.classList.toggle("search-hit",selected);
  const body=row.querySelector<HTMLElement>(".bubble > p.captioned");
  const m=messages.find(m=>m.id===row.dataset.id);
  if(!body || !m?.text) return;
  const time=body.querySelector("time")!;
  body.replaceChildren();
  formattedText(body,m,selected?find.value.trim():target?.id===m.id?query:"");
  body.append(time);
}
function unmarkMatch() {
  const row=log.querySelector<HTMLElement>(".search-hit");
  if(row) markMatch(row,false);
}
function listMatches() {
  ++contextVersion;
  chooseAfterLoad=false;
  matchBar.hidden=true;
  results.hidden=false;
  const selected=results.querySelectorAll<HTMLElement>(".row")[matchIndex];
  if(selected) {
    selected.scrollIntoView({block:"nearest"});
    selected.focus({preventScroll:true});
  }
}
function swapContext(snapshot:SearchPage,focus?:string) {
  // Invalidate pagination for the previous range, including late responses.
  ++threadVersion;
  paging=queuedScroll=queuedRefresh=queuedForward=false;
  loadedCursors.clear();
  messages=snapshot.items;
  messages.forEach(mergeStatus);
  older=snapshot.older;
  newer=snapshot.newer;
  target=snapshot.target;
  renderHistory(focus);
}
async function revealMatch(index:number) {
  const hit=found[index];
  if(!hit || !active) return;
  const version=++contextVersion, chat=active.id;
  chooseAfterLoad=false;
  matchIndex=index;
  results.hidden=true;
  matchBar.hidden=false;
  matchControls();
  unmarkMatch();
  if(phone.matches) find.blur();
  else find.focus({preventScroll:true});
  let row=log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(hit.id)+'"]');
  if(!row) {
    let range=[original,...contexts].find(p=>p?.items.some(m=>m.id===hit.id));
    if(!range) {
      showMatches.textContent="…";
      try {
        const page=await call<Page<Message>>("context",{chat,message:hit.id});
        if(version!==contextVersion || expired) return;
        const items=page.items.filter(m=>m.chatID===chat);
        if(!items.some(m=>m.id===hit.id)) throw Error("Missing result");
        range={items,older:next(page),newer:page.newestCursor,target:hit};
        contexts.unshift(range);
        if(contexts.length>3) contexts.pop();
      } catch {
        if(version!==contextVersion || expired) return;
        listMatches();
        results.prepend(el("p","Couldn’t open that message. Select it to retry.","note"));
        return;
      }
    }
    if(range===original) original=undefined;
    else original??={items:messages,older,newer,target};
    swapContext(range,hit.id);
    row=log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(hit.id)+'"]');
    matchControls();
  }
  if(row) {
    if(!row.classList.contains("search-hit")) markMatch(row,true);
    row.scrollIntoView({block:"center"});
    lastTop=log.scrollTop;
    updateLatest();
  }
}
function stepMatch(step:number) {
  const index=matchIndex<0 ? 0 : matchIndex+step;
  if(found[index]) {void revealMatch(index);return;}
  if(index!==found.length || (found.length && !pageCursor)) return;
  chooseAfterLoad=true;
  if(!searching) void searchThread(pageCursor);
}
function resetMatches() {
  clearTimeout(localTimer);
  ++resultVersion;
  ++contextVersion;
  unmarkMatch();
  matchBar.hidden=results.hidden=true;
  results.replaceChildren();
  found.length=0;
  matchIndex=-1;
  searching=chooseAfterLoad=false;
  pageCursor=undefined;
  contexts.length=0;
  if(original) {
    swapContext(original,beforeSearch?.id);
    original=undefined;
    restore(beforeSearch,log.scrollHeight);
    if(!messages.length) void historyPage("first");
  }
  if(refreshOriginal && !target && !newer && messages.length) void historyPage("refresh");
  refreshOriginal=false;
}
async function searchThread(cursor?:string) {
  clearTimeout(localTimer);
  const phrase=find.value.trim();
  if(!active || !phrase || searching) return;
  const version=++resultVersion;
  searching=true;
  results.querySelector(".search-more")?.remove();
  if(matchBar.hidden) results.hidden=false;
  const loading=el("p","Searching…","note");
  loading.classList.add("search-more");
  results.append(loading);
  const start=found.length;
  try {
    const page=await call<Page<Message>>("search",{chat:active.id,query:phrase,cursor});
    if(version!==resultVersion) return;
    loading.remove();
    const seen=new Set(found.map(hit=>hit.id));
    for (const hit of page.items) {
      if(hit.chatID!==active?.id || seen.has(hit.id)) continue;
      seen.add(hit.id);
      const index=found.push(hit)-1;
      const item=button("",()=>revealMatch(index));
      item.className="row";
      const caption=el("div","","caption"), line=el("div","","name"), text=el("p");
      line.append(el("strong",author(hit)),el("time",date(hit.timestamp)+" "+clock(hit.timestamp)));
      highlighted(text,preview(hit),phrase);
      caption.append(line,text);
      item.append(caption);
      results.append(item);
    }
    const more=next(page);
    pageCursor=more!==cursor?more:undefined;
    if(pageCursor) {
      const loadMore=button("Load more results",()=>searchThread(pageCursor));
      loadMore.className="search-more";
      results.append(loadMore);
    }
    if(!results.childElementCount) results.append(el("p","No matches","note"));
    matchControls();
    if(chooseAfterLoad && found[start]) void revealMatch(start);
  } catch {
    if(version===resultVersion) {
      listMatches();
      loading.replaceChildren("Search unavailable ",button("Retry",()=>searchThread(cursor)));
    }
  } finally {
    if(version===resultVersion) searching=chooseAfterLoad=false;
  }
}
function closeFind() {
  if(findForm.hidden) return;
  resetMatches();
  find.value="";
  findForm.hidden=true;
  restore(beforeSearch,log.scrollHeight);
  beforeSearch=undefined;
}
function toggleFind() {
  if(!findForm.hidden) return closeFind();
  beforeSearch=remaining()>12?anchor():undefined;
  findForm.hidden=false;
  find.focus();
}
get('#find [aria-label="Close search"]').onclick=closeFind;
get("#browse-all").onclick=()=>browse(jump,undefined,"all",search.value,undefined,account);
get("#browse-chat").onclick=()=>browse(jump,active,"all",find.value);
find.oninput=()=>{resetMatches();localTimer=window.setTimeout(searchThread,200);};
findForm.onsubmit=e=>{e.preventDefault();stepMatch(1);};
function clearSearch() {
  search.value="";
  search.blur();
  searchAll();
}
get("#clear-search").onclick=clearSearch;
search.oninput=()=>searchAll(true);
get("aside form").onsubmit=e=>{e.preventDefault();searchAll();};
document.onkeydown=e=>{
  if(expired || e.isComposing || document.querySelector("dialog[open]") || get("#accounts").matches(":popover-open")) return;
  const field=e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  if(!findForm.hidden && ((e.key==="Enter" && e.target===find) ||
      ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==="g"))) {
    e.preventDefault();
    stepMatch(e.shiftKey?-1:1);
    return;
  }
  if(e.key==="Escape") {
    if(chatMenu.matches(":popover-open")) return;
    if(!get("#find").hidden) closeFind();
    else if(search.value && (!phone.matches || !active)) clearSearch();
    else if(active) back();
    return;
  }
  if((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==="f" && active) {
    e.preventDefault();
    if(get("#find").hidden) toggleFind();
    else find.select();
  } else if(e.key==="/" && !field) {
    e.preventDefault();
    if(phone.matches && active) toggleFind();
    else search.focus();
  } else if(e.key==="ArrowDown" || e.key==="ArrowUp") {
    if(find===e.target && !matchBar.hidden) {
      e.preventDefault();
      stepMatch(e.key==="ArrowUp"?1:-1);
      return;
    }
    const scope=find===e.target || results.contains(e.target as Node) ? results : list;
    if(e.target!==search && e.target!==find && !scope.contains(e.target as Node)) return;
    const rows=[...scope.querySelectorAll<HTMLButtonElement>(".row")];
    if(!rows.length) return;
    e.preventDefault();
    const index=rows.indexOf(document.activeElement as HTMLButtonElement);
    const next=index+(e.key==="ArrowDown"?1:-1);
    if(next<0) (scope===results?find:search).focus();
    else rows[Math.min(next,rows.length-1)].focus();
  } else if(!field && active && e.key==="End" && !(e.target as Element).closest("video,audio")) {
    e.preventDefault();
    jumpLatest();
  }
};
document.addEventListener("messagechange",e=>{
  recent.clear();
  contexts.length=0;
  if(original) refreshOriginal=true;
  const {route,chat,message}=(e as CustomEvent).detail;
  if(route==="delete" && active && active.id===chat) {
    active.messagePins=active.messagePins?.filter(id=>id!==message);
    // A deleted message may also be in the saved timeline or a pending
    // results page. Restore the timeline first, then rerun the active query.
    if(!findForm.hidden) {
      refreshOriginal=false;
      resetMatches();
      void searchThread();
    }
    const position=anchor(), top=log.scrollTop;
    messages=messages.filter(m=>m.id!==message);
    if(target?.id===message) target=undefined;
    renderHistory(position?.id);
    restore(position,top);
  }
  if(active) void historyPage("refresh");
  void load("refresh");
});
let expired=false;
let catchup:{inbox:boolean;chat?:string}|undefined;
reset();
setupPush(async({chat,message})=>{
  const version=threadVersion;
  const c=chats.get(chat) || await call<Chat>("chat",{chat});
  if(expired || version!==threadVersion) return;
  get("#accounts").hidePopover();
  jump(c,{id:message});
},message=>{
  clearTimeout(alertTimer);
  banner.hidden=false;
  banner.textContent=message;
  banner.onclick=()=>banner.hidden=true;
  alertTimer=window.setTimeout(()=>banner.hidden=true,6000);
});
void loadPersonal().then(saved=>{if(!expired) restoreDrafts(saved);}).catch(()=>{
  if(!expired) list.prepend(el("p","Couldn’t load drafts","note"));
});
// Update names in place while the user is searching.
let contactsVersion=0;
async function refreshContacts() {
  const version=++contactsVersion, snapshot=listVersion, recovery=catchup;
  try {
    const page=await call<Page<Chat>>("chats",{active:active?.id,view:query?"all":view,account});
    if(version!==contactsVersion || snapshot!==listVersion) return;
    // Search keeps its result list in place. This fresh inbox snapshot also
    // completes the inbox half of reconnect without replacing those results.
    if(recovery && recovery===catchup) {
      recovery.inbox=true;
      finishRecovery();
    }
    if(contactsAvailable!==page.contactsAvailable) {
      contactsAvailable=page.contactsAvailable;
      filters();
    }
    const updated=new Map(page.items.map(c=>[c.id,c]));
    if(page.activeChat) updated.set(page.activeChat.id,page.activeChat);
    for(const node of list.querySelectorAll<HTMLElement>(".row")) {
      const id=node.dataset.chat!, c=updated.get(id);
      if(!c) continue;
      const old=node.dataset.hit ? hits.get(JSON.stringify([id,node.dataset.hit]))?.c : chats.get(id);
      if(!old || JSON.stringify(old)===JSON.stringify(c)) continue;
      Object.assign(old,c);
      rendered.delete(node);
      node.querySelector("strong")!.textContent=c.title;
      node.querySelector(".avatar")?.replaceWith(avatar(c));
    }
    if(active && updated.has(active.id)) {
      active=updated.get(active.id);
      header();
    }
  } catch { /* Keep the names already visible while offline. */ }
}
// Only responses started after this stream became ready count as catch-up.
function finishRecovery() {
  if(!catchup?.inbox || (active && !target && !newer && catchup.chat!==active.id)) return;
  catchup=undefined;
  connection.live(true);
}
let scrolling=0, deferred=false;
list.addEventListener("scroll",()=>{
  clearTimeout(scrolling);
  scrolling=window.setTimeout(()=>{
    scrolling=0;
    if(deferred || (list.scrollTop<=0 && catchup)) refreshInbox(true);
  },list.scrollTop<=0?0:160);
},{passive:true});
function refreshInbox(fresh:boolean) {
  if(expired || document.hidden || query || search.value.trim()) return;
  if(scrolling) {deferred=true;return;}
  deferred=false;
  void load("refresh",!fresh && !catchup);
}
const pull=get("#pull");
let start:{x:number;y:number}|undefined;
list.addEventListener("touchstart",e=>{
  const point=e.touches[0];
  start=e.touches.length===1 && list.scrollTop<=0 && !loadingList && !query && !search.value.trim()
    ? {x:point.clientX,y:point.clientY} : undefined;
},{passive:true});
list.addEventListener("touchmove",e=>{
  if(!start) return;
  if(e.touches.length!==1) {start=undefined;pull.hidden=true;return;}
  const point=e.touches[0], dy=point.clientY-start.y;
  if(list.scrollTop>0 || dy<0 || Math.abs(point.clientX-start.x)>dy) start=undefined;
  pull.hidden=!start || dy<64;
},{passive:true});
list.addEventListener("touchcancel",()=>{start=undefined;pull.hidden=true;});
list.addEventListener("touchend",async()=>{
  const refresh=start && !pull.hidden;
  start=undefined;
  if(!refresh) return;
  pull.textContent="Refreshing…";
  try {await load("refresh");}
  finally {pull.hidden=true;pull.textContent="Release to refresh";}
});
function sync(foreground=false,changed?:string[]) {
  if (expired || document.hidden) return;
  lastSync=Date.now();
  const modal=document.querySelector("dialog[open]");
  if(!query && !search.value.trim()) refreshInbox(foreground);
  else if(foreground || catchup) void refreshContacts();
  if(!catchup && (modal || (changed && active && !changed.includes(active.id)))) return;
  if(original) refreshOriginal=true;
  contexts.length=0;
  if (active && !target && !newer) void historyPage("refresh");
}
let lastSync=0;
setInterval(()=>{
  if(catchup || events.readyState!==EventSource.OPEN || Date.now()-lastSync>=60000) sync();
},8000);
// iOS sends resize and scroll together during keyboard animations. Read the
// final visible area once per frame, without interfering with native scrolling.
const viewport=window.visualViewport, main=get("main");
let viewportFrame=0;
function fitKeyboard() {
  viewportFrame=0;
  if(expired) return;
  if(!phone.matches || !viewport || viewport.scale!==1) {
    main.style.removeProperty("transform");
    main.classList.remove("keyboard");
    document.body.style.removeProperty("--visible-height");
    document.body.style.removeProperty("--keyboard-inset");
    return;
  }
  if(viewport.height<=0) return;
  const height=viewport.height+"px";
  const offset=viewport.offsetTop ? "translateY("+viewport.offsetTop+"px)" : "";
  const keyboard=window.innerHeight-viewport.height>100;
  // Native dialogs are in the top layer, outside the resized main grid.
  const inset=Math.max(0,innerHeight-viewport.height-viewport.offsetTop)+"px";
  const style=document.body.style;
  const resized=style.getPropertyValue("--visible-height")!==height;
  const follow=resized && active && remaining()<24;
  if(style.getPropertyValue("--keyboard-inset")!==inset) style.setProperty("--keyboard-inset",inset);
  if(resized) style.setProperty("--visible-height",height);
  if(main.style.transform!==offset) main.style.transform=offset;
  main.classList.toggle("keyboard",keyboard);
  if(follow) log.scrollTop=log.scrollHeight;
}
function scheduleViewport() {
  if(!viewportFrame) viewportFrame=requestAnimationFrame(fitKeyboard);
}
// Recheck once after the iOS keyboard and its accessory bar finish moving.
// A late viewport measurement may have no corresponding resize event.
const report=get("#keyboard-report"), sample=get("#layout-sample"), copy=get("#copy-layout");
copy.onclick=async()=>{
  try {
    await navigator.clipboard.writeText(sample.textContent || "");
    copy.textContent="Copied";
  } catch {copy.textContent="Select the numbers below to copy";}
};
// Keep only the settled keyboard-open geometry. Opening diagnostics blurs
// the composer, so measuring when the copy button is tapped is too late.
function measureKeyboard() {
  if(expired || document.activeElement!==draft || !main.classList.contains("keyboard") || !viewport) return;
  const bottom=compose.getBoundingClientRect().bottom;
  const values={
    screen:screen.height, inner:innerHeight, visible:viewport.height, top:viewport.offsetTop,
    scroll:scrollY, main:main.getBoundingClientRect().bottom, composer:bottom,
    padding:parseFloat(getComputedStyle(get("footer")).paddingBottom),
    gap:viewport.height+viewport.offsetTop-bottom
  };
  sample.textContent=(matchMedia("(display-mode: standalone)").matches?"app ":"browser ")+
    Object.entries(values).map(([k,v])=>k+"="+Math.round(v)).join(" ");
  copy.textContent="Copy keyboard measurements";
  report.hidden=false;
}
let settleTimer=0, lateTimer=0;
function settleKeyboard() {
  scheduleViewport();
  requestAnimationFrame(measureKeyboard);
}
function keyboardChanged() {
  scheduleViewport();
  clearTimeout(settleTimer);
  clearTimeout(lateTimer);
  if(phone.matches) {
    settleTimer=window.setTimeout(settleKeyboard,400);
    if(document.activeElement===draft) lateTimer=window.setTimeout(settleKeyboard,1100);
  }
}
draft.addEventListener("input",keyboardChanged);
viewport?.addEventListener("resize",keyboardChanged);
viewport?.addEventListener("scroll",keyboardChanged);
document.addEventListener("focusin",keyboardChanged);
document.addEventListener("focusout",keyboardChanged);
window.addEventListener("pageshow",keyboardChanged);
window.addEventListener("resize",keyboardChanged);
phone.addEventListener("change",scheduleViewport);
scheduleViewport();
document.addEventListener("beforeappupdate",event=>{
  if(expired || search.value || find.value ||
    [...document.querySelectorAll<HTMLMediaElement>("audio,video")].some(player=>!player.paused)) event.preventDefault();
});
const events=new EventSource("/events");
events.addEventListener("incoming",e=>{
  const data=JSON.parse(e.data);
  notify(data.chat,data.priority,data.title,data.body);
});

events.addEventListener("error",()=>{catchup=undefined;connection.live(false);typingChat="";showTyping();watchPresence();});
events.addEventListener("typing",e=>{
  const {chat,typing}=JSON.parse(e.data);
  if(chat!==active?.id) return;
  clearTimeout(typingTimer);
  typingChat=typing?chat:"";
  showTyping();
  if(typing) typingTimer=window.setTimeout(()=>{typingChat="";showTyping();},15000);
});
events.addEventListener("reads",e=>readUpdates(JSON.parse(e.data),active,messages,log));
events.addEventListener("sendstatus",e=>{
  const {chat,message,status,failure}=JSON.parse(e.data);
  const update=confirmedStatus(chat,message,{status,failure});
  connection.observe(chat,message,update.status);
  recent.delete(chat);
  if(active?.id!==chat) return;
  const item=messages.find(m=>m.id===message && m.isSender);
  if(!item || item.status==="delivered") return;
  Object.assign(item,update);
  const row=log.querySelector<HTMLElement>('article[data-id="'+CSS.escape(message)+'"]');
  if(row) delivery(row,item,active);
});
let connectedOnce=false;
events.addEventListener("ready",e=>{
  if(connectedOnce) {
    watchPresence(active);
    catchup={inbox:false};
    connection.syncing();
    return sync(true);
  }
  connection.live(true);
  connectedOnce=true;
  lastSync=Date.now();
  if(loadingList) openingRevision=e.data;
  else if(listRevision!==e.data) sync(true);
});
events.onerror=()=>recent.clear();
events.onmessage=e=>sync(false,e.data==="refresh"?undefined:JSON.parse(e.data));
document.addEventListener("visibilitychange",()=>{
  recent.clear();
  watchPresence(active);
  if(!document.hidden) sync(true);
});
document.addEventListener("authexpired",()=>{
  expired=true;
  watchPresence();
  events.close();
  ++listVersion;
  ++threadVersion;
  ++resultVersion;
  ++contextVersion;
  found.length=contexts.length=0;
  original=undefined;
  clearTimeout(timer);
  clearTimeout(localTimer);
  document.dispatchEvent(new Event("sessionexpired"));
  resetSpeakers();
  clearReturn();
  clearSelection();
  banner.hidden=true;
  clearComposer();
  for(const player of document.querySelectorAll<HTMLMediaElement>("audio,video")) player.pause();
  for(const dialog of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) dialog.close();
  drafts.clear();
  recent.clear();
  hits.clear();
  chats.clear();
  accounts.clear();
  active=route=target=undefined;
  showPins();
  messages=[];
  draft.value=search.value=find.value="";
  for(const node of document.querySelectorAll("#identity,#accounts,#quote,#list,#history,#results,dialog")) node.replaceChildren();
  document.body.replaceChildren(el("p","Session expired","note"),button("Sign in",()=>location.reload()));
},{once:true});
