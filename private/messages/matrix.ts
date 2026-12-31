import type {PushService} from "./push.ts";
import {request as httpRequest} from "node:http";
import {Readable} from "node:stream";
import { priority, type Message, type Chat } from "./ui.ts";
import { eventStream, sync } from "./sync.ts";

const owner = "@owner:messages.invalid";
const enc = encodeURIComponent;
const user = "/user/" + enc(owner);
const localMedia = /^mxc:\/\/messages\.invalid\/([A-Za-z0-9_-]+)$/;
const id = (value: unknown): value is string =>
  typeof value === "string" && !!value && value !== "." && value !== ".." && !/[\\/\x00-\x1f]/.test(value);

import {identity} from "./identity.ts";
import {Invalid, networks, type Network, permissions, operate, decorate, statusType} from "./operations.ts";
export {Invalid};

type Event = {
  event_id: string; room_id: string; sender: string; origin_server_ts: number;
  read_count?:number; type: string; content: Record<string, any>; unsigned?: Record<string, any>;
};

const styles={Bold:"strong",Italic:"em",Strike:"del",Code:"code"};
const escapeText=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll("\n","<br>");

// Assemble markup only from known tags and the fallback text. No HTML from clients.
function formattedBody(text:string,marks:NonNullable<Message["marks"]>) {
  if(!Array.isArray(marks)) throw new Invalid();
  let cursor=0,html="";
  for(const m of marks) {
    if(!m || typeof m.style!=="string" || !Object.hasOwn(styles,m.style) ||
      !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from<cursor || m.to<=m.from || m.to>text.length) throw new Invalid();
    const tag=styles[m.style];
    html+=escapeText(text.slice(cursor,m.from))+"<"+tag+">"+escapeText(text.slice(m.from,m.to))+"</"+tag+">";
    cursor=m.to;
  }
  return html+escapeText(text.slice(cursor));
}

// Accept only exact runs from the supported subset. Never render remote HTML.
function readMarks(text:string,html:unknown):Message["marks"] {
  if(typeof html!=="string" || !text) return;
  const tags=new Map<string,keyof typeof styles>([["b","Bold"],["strong","Bold"],["i","Italic"],["em","Italic"],
    ["del","Strike"],["s","Strike"],["code","Code"]]);
  const marks:NonNullable<Message["marks"]>=[];
  const decode=(s:string)=>s.replaceAll("&lt;","<").replaceAll("&gt;",">")
    .replaceAll("&#39;","'").replaceAll("&quot;",'"').replaceAll("&amp;","&");
  const body=html.replace(/<br\s*\/?>/g,"\n");
  let plain="",offset=0;
  for(const match of body.matchAll(/<(b|strong|i|em|del|s|code)>([^<]+)<\/\1>/g)) {
    const part=body.slice(offset,match.index);
    if(part.includes("<")) return;
    plain+=decode(part);
    const from=plain.length;
    plain+=decode(match[2]);
    marks.push({style:tags.get(match[1])!,from,to:plain.length});
    offset=match.index+match[0].length;
  }
  const tail=body.slice(offset);
  if(marks.length && !tail.includes("<") && plain+decode(tail)===text) return marks;
}

function sendBody(input: Record<string, any>) {
  const {text, attachment:file, message} = input;
  if (typeof text !== "string" || (!text.trim() && !file)) throw new Invalid();
  const content: Record<string, unknown> = {msgtype:"m.text", body:text};
  if (file) {
    if (!localMedia.test(file.uploadID) || !id(file.fileName) ||
        !["file","image","gif","audio","video","sticker"].includes(file.type) ||
        typeof file.mimeType !== "string" || !Number.isSafeInteger(file.size) ||
        file.size < 1 || file.size > 16*1024*1024) throw new Invalid();
    if(file.type==="sticker" && (text.trim() || !["image/png","image/jpeg","image/webp"].includes(file.mimeType))) throw new Invalid();
    if(file.type==="gif" && !["image/gif","video/mp4"].includes(file.mimeType)) throw new Invalid();
    Object.assign(content, {
      msgtype: file.type==="gif" ? (file.mimeType==="video/mp4"?"m.video":"m.image") : "m."+file.type,
      url:file.uploadID, filename:file.fileName, body:text || file.fileName,
      info:{mimetype:file.mimeType, size:file.size,"fi.mau.gif":file.type==="gif" || undefined}
    });
  }
  if (file?.voice) {
    if(file.type!=="audio" || !/^audio\/ogg(;|$)/i.test(file.mimeType) ||
      !Number.isSafeInteger(file.duration) || file.duration<1 ||
      !Array.isArray(file.waveform) || file.waveform.length>1024 ||
      !file.waveform.every((n:unknown)=>typeof n==="number" && Number.isInteger(n) && n>=0 && n<=1024)) throw new Invalid();
    Object.assign(content.info as object,{mimetype:"audio/ogg; codecs=opus"});
    content["org.matrix.msc3245.voice"]={};
    content["org.matrix.msc1767.audio"]={duration:file.duration,waveform:file.waveform};
    Object.assign(content.info as object,{duration:file.duration});
  }
  if(input.marks?.length) {
    content.format="org.matrix.custom.html";
    content.formatted_body=formattedBody(text,input.marks);
  }
  if (message !== undefined) {
    if (!id(message) || !message.startsWith("$")) throw new Invalid();
    content["m.relates_to"] = {"m.in_reply_to":{event_id:message}};
  }
  return content;
}

// The socket is mounted only into the authenticated gateway. Never forward
// browser headers or follow redirects from adapter responses.
type Config={adapterSocket:string;telegramSocket?:string;whatsappSelf?:string[];identitySocket?:string};
function adapter(config:Config,network:Network,stream:ReturnType<typeof eventStream>,push?:PushService) {
  function fetchAdapter(path:string, method="GET", body?:string|Uint8Array, signal?:AbortSignal, type="application/json", range?:string) {
    return new Promise<Response>((resolve,reject)=>{
      const req=httpRequest({socketPath:config.adapterSocket,path,method,signal,
        headers:{"Content-Type":type,"Accept-Encoding":"identity",...(range?{range}:{})}},stream=>{
        const headers=new Headers();
        for (const name of ["content-type","content-length","content-encoding","content-range"]) {
          const value=stream.headers[name];
          if (typeof value==="string") headers.set(name,value);
        }
        const status=stream.statusCode!;
        if ([204,205,304].includes(status)) {
          stream.resume();
          resolve(new Response(null,{status,headers}));
        } else {
          // Measure queued media in bytes so slow clients apply backpressure.
          const data=Readable.toWeb(stream,{strategy:new ByteLengthQueuingStrategy({highWaterMark:stream.readableHighWaterMark})});
          resolve(new Response(data as ReadableStream<Uint8Array>,{status,headers}));
        }
      });
      req.on("error",reject);
      req.end(body);
    });
  }

  async function request(path:string, method="GET", body?:unknown, signal?:AbortSignal, timeout=45000) {
    const limit=AbortSignal.timeout(timeout);
    const response=await fetchAdapter(path,method,JSON.stringify(body),signal ? AbortSignal.any([signal,limit]) : limit);
    if (!response.ok) {
      const result=await response.json().catch(()=>null);
      throw Object.assign(new Error("Adapter request failed"),{errcode:result?.errcode});
    }
    return response.status===204 ? {} : response.json();
  }

  const names=identity(config.identitySocket);
  const self = new Set([owner,...config.whatsappSelf ?? []]);
  function quote(event:Event, room:string, target:unknown):Message["replyPreview"] {
    const item=event.unsigned?.reply_preview;
    if (!item || !id(target) || item.id!==target || item.room!==room || !id(item.sender)) return;
    const type=typeof item.type==="string" && /^m\.(audio|file|image|sticker|video)$/.test(item.type)
      ? item.type.slice(2) : undefined;
    const fileName=typeof item.file==="string"?item.file:undefined;
    let text=typeof item.text==="string"?item.text:"";
    if (item.reply) text=text.replace(/^(?:> [^\n]*\n)+\n/, "");
    return {
      id:target,chatID:room,senderID:item.sender,isSender:self.has(item.sender),
      senderName:names.sender(item.sender,item.name),timestamp:new Date(item.ts).toISOString(),
      text:type && text===fileName?"":text,
      attachments:type?[{type,fileName,voice:!!item.voice}]:undefined
    };
  }

  function convert(event: Event, room: string): Message | undefined {
    const originalSticker=event.type==="m.sticker";
    const txn=event.sender===owner ? event.unsigned?.transaction_id : undefined;
    if(!event.event_id || !event.content) return;
    if(originalSticker ? !localMedia.test(event.content.url) :
      event.type!=="m.room.message" || typeof event.content.msgtype!=="string") return;
    const relation = event.content["m.relates_to"];
    if (relation?.rel_type === "m.replace") return;
    const edit = originalSticker ? undefined : event.unsigned?.["m.relations"]?.["m.replace"];
    const content = edit?.content?.["m.new_content"] ?? event.content;
    const linkedMessageID = relation?.["m.in_reply_to"]?.event_id;
    const attachment = localMedia.test(content.url);
    // mautrix replaces a failed download notice with the recovered media.
    // Its event type cannot change, so even a sticker comes back as m.image.
    const failure=event.content["fi.mau.whatsapp.failed_media"];
    const recovery=event.content.msgtype==="m.notice" && !!edit?.content?.["m.new_content"] &&
      (failure?.type==="m.sticker" || failure?.type==="m.room.message" ||
       (attachment && (edit.event_id?.startsWith("$restored_") || /unavailable offline\]$/.test(event.content.body))));
    const sticker=originalSticker || (recovery && failure?.type==="m.sticker" && content.msgtype==="m.image");
    let text = typeof content.body === "string" ? content.body : "";
    if (linkedMessageID) text = text.replace(/^(?:> [^\n]*\n)+\n/, "");
    const fileName = typeof content.filename === "string" && content.filename || text || "attachment";
    const info = content.info ?? {};
    const audio = content["org.matrix.msc1767.audio"];
    const waveform = audio?.waveform;
    const action = content["com.beeper.action_message"];
    const callType = !attachment && action?.type==="call" ? action.call_type || "unknown" : undefined;
    const number = (n:unknown) => typeof n==="number" && Number.isFinite(n) && n>=0 ? n : undefined;
    return {
      id: event.event_id, chatID: room, isSender: self.has(event.sender),
      senderID:event.sender, senderName:names.sender(event.sender,event.unsigned?.sender_name),
      senderAvatar:!self.has(event.sender) && index.rooms.get(room)?.direct===false
        ? localMedia.exec(event.unsigned?.sender_avatar)?.[1] : undefined,
      replyPreview:quote(event,room,linkedMessageID),
      senderDeleted:!self.has(event.sender) && content.msgtype==="m.text" && event.unsigned?.sender_deleted===true || undefined,
      readCount:self.has(event.sender) && Number.isSafeInteger(event.read_count) && event.read_count!>0 ? event.read_count : undefined,
      ...permissions(event,index?.rooms.get(room),self),
      // Only local sends wait for a bridge status. History can also use the owner ID.
      transactionID:typeof txn==="string" && txn ? txn : undefined,
      status:txn ? "accepted" : self.has(event.sender) ? "sent" : undefined,
      timestamp: new Date(event.origin_server_ts).toISOString(),
      editedTimestamp: !recovery && edit?.origin_server_ts ? new Date(edit.origin_server_ts).toISOString() : undefined,
      callType: callType==="voice" || callType==="video" || callType==="unknown" ? callType : undefined,
      text: attachment && text === fileName ? "" : text, linkedMessageID,
      marks:content.format==="org.matrix.custom.html"?readMarks(text,content.formatted_body):undefined,
      attachments: attachment ? [{gif:info["fi.mau.gif"]===true || undefined,type:sticker?"sticker":content.msgtype.slice(2), fileName, mimeType:info.mimetype,
        size:number(info.size),width:number(info.w),height:number(info.h),duration:number(audio?.duration ?? info.duration),
        voice:!!content["org.matrix.msc3245.voice"],
        waveform:Array.isArray(waveform) && waveform.every(n=>number(n)!==undefined) ? waveform : undefined}] : undefined
    };
  }

  function messages(events: Event[], room: string) {
    const related=events.flatMap(e=>Array.isArray(e.unsigned?.related)?e.unsigned.related:[]);
    return decorate(events.map(event => convert(event, room)).filter((m):m is Message => !!m),[...events,...related],self,index.rooms.get(room)?.direct===true,network);
  }

  const index = sync(request, convert, network, stream,names, self, push);

  async function upload(file:Buffer, name:string, type:string) {
    if (!id(name) || name.length>255) throw new Invalid();
    const response = await fetchAdapter("/upload?filename=" + enc(name), "POST", file, AbortSignal.timeout(45000), type);
    if (!response.ok) { await response.body?.cancel(); throw Error(); }
    const {content_uri} = await response.json();
    if (!localMedia.test(content_uri)) throw Error();
    return {uploadID:content_uri};
  }

  async function search(query:string, cursor:string, room?:Chat, filters:Record<string,unknown>={}) {
    const rooms = room ? [room.id] : [...index.rooms.keys()];
    if (!rooms.length) return {items:[],hasMore:false};
    const result = await request("/search" + (cursor ? "?next_batch="+enc(cursor) : ""), "POST", {
      search_categories:{room_events:{search_term:query, keys:["content.body"], order_by:"recent",
        filter:{types:["m.room.message"], rooms, limit:40,...filters}}}
    });
    const page = result.search_categories.room_events;
    const items:Message[] = [];
    const chats:Record<string,Chat> = {};
    for (const {result:event} of page.results) {
      const chat = index.rooms.get(event.room_id);
      if (!chat || (room && room.id !== chat.id)) continue;
      const [message] = messages([event],chat.id);
      if (message) {
        items.push(message);
        chats[chat.id]=chat;
      }
    }
    return {items,chats,hasMore:!!page.next_batch,oldestCursor:page.next_batch};
  }

  async function state(chat: Chat, field:string, value:boolean, last:unknown) {
    if (typeof value !== "boolean") throw new Invalid();
    const path = user + "/rooms/" + enc(chat.id);
    if (field === "unread") {
      if (!value && last != null && (!id(last) || !last.startsWith("$"))) throw new Invalid();
      if (!value && !last && chat.preview) throw new Invalid();
      if (!value && last) await request("/rooms/"+enc(chat.id)+"/read_markers","POST",
        {"m.fully_read":last,"m.read.private":last});
      else await request(path+"/account_data/m.marked_unread", "PUT", {unread:value});
    } else {
      if (field!=="archive") throw new Invalid();
      const tag = "com.adhikrish.archive";
      await request(path+"/tags/"+tag, value?"PUT":"DELETE", value?{}:undefined);
    }
    return {};
  }

  async function handle(route:string, input:Record<string,any>, signal?:AbortSignal,range?:string) {
    await index.ready();
    const chat = index.rooms.get(input.chat);
    const cursor = typeof input.cursor==="string" ? input.cursor : "";
    const query = typeof input.query==="string" ? input.query.trim() : "";
    if (input.account && input.account !== network) throw new Invalid();
    if (route==="/resolve" || route==="/start") {
      if (input.account!==network || input.chat!==undefined) throw new Invalid();
      if (route==="/resolve") {
        if(typeof input.identifier!=="string" || input.identifier.length>64) throw new Invalid();
        const identifier=input.identifier.trim();
        if(!/^\+[1-9]\d{5,14}$/.test(identifier) &&
           !(network==="telegram" && /^@[a-z][a-z0-9_]{3,30}[a-z0-9]$/i.test(identifier))) throw new Invalid();
        return request(route,"POST",{identifier},signal);
      }
      if(!id(input.token) || input.token.length>64) throw new Invalid();
      const {room,expired}=await request(route,"POST",{token:input.token},signal);
      if(expired) return {expired:true};
      if(!id(room)) throw new Invalid();
      // Room creation can finish just before the next /sync snapshot.
      for(let i=0;i<50 && !index.rooms.has(room);i++) await new Promise(done=>setTimeout(done,100));
      const created=index.rooms.get(room);
      if(!created?.direct) throw Error("DM unavailable");
      return {chat:created};
    }
    if (route==="/privacy") {
      const {read_receipts}=await request("/privacy","GET",undefined,signal,5000);
      return {readReceipts:read_receipts==="all" || read_receipts==="none" ? read_receipts : undefined};
    }
    if (route==="/personal") {
      const {field,message,value}=input;
      const messageField=field==="saved" || field==="messagePin";
      if (field===undefined) {
        const state=await request("/personal");
        const visible=(entries:Record<string,unknown>)=>Object.fromEntries(
          Object.entries(entries).filter(([room])=>index.rooms.has(room)));
        return {drafts:visible(state.drafts),pins:visible(state.pins),
          saved:state.saved.filter((item:{chat:string})=>index.rooms.has(item.chat))};
      }
      if (!chat || !id(chat.id)) throw new Invalid();
      let data=value;
      if (field==="draft") {
        if (value!==null) {
          if (typeof value?.text!=="string" || (value.reply!==undefined && !id(value.reply))) throw new Invalid();
          data={text:value.text,reply:value.reply};
        }
      } else if ((field!=="pin" && !messageField) || typeof value!=="boolean" ||
          (messageField && !id(message))) throw new Invalid();
      const result=await request("/personal","POST",{chat:chat.id,field,message:messageField?message:undefined,value:data});
      if (field==="pin") index.pin(chat,value);
      return result;
    }
    if (route==="/browse") {
      const {after,before,kind,sender,direction}=input;
      if ((input.chat!==undefined && !chat) ||
          (after!==undefined && !Number.isSafeInteger(after)) ||
          (before!==undefined && !Number.isSafeInteger(before)) ||
          (sender && !id(sender)) ||
          (kind && !["image","video","media","file","voice","audio","link","saved"].includes(kind)) ||
          (direction && direction!=="forward" && direction!=="backward")) throw new Invalid();
      const senders=sender==="me"?[...self]:sender?[sender]:undefined;
      return search(query,cursor,chat,{after,before,kind,senders,forward:direction==="forward"});
    }
    if (route==="/search" && !query) throw new Invalid();
    if (route==="/search" && !input.chat) return search(query,cursor);
    // No arbitrary Matrix room, bot management room or remote media access.
    if (!chat || !id(chat.id)) throw new Invalid();
    const room="/rooms/"+enc(chat.id);
    const event=input.message;
    switch (route) {
      case "/presence": {
        if (chat.direct!==true) throw new Invalid();
        const {online,last_seen,expires_at}=await request(room+"/presence","GET",undefined,signal,5000);
        if (!Number.isSafeInteger(expires_at) || expires_at<=Date.now()) return {};
        if (online===true) return {online:true,expiresAt:expires_at};
        if (!Number.isSafeInteger(last_seen) || last_seen<1 || last_seen>Date.now()) return {};
        return {lastSeen:new Date(last_seen).toISOString(),expiresAt:expires_at};
      }
      case "/readers": {
        if (chat.direct!==false || !id(event) || !event.startsWith("$")) throw new Invalid();
        const {readers}=await request(room+"/event/"+enc(event)+"/readers");
        const items=[];
        for(const entry of readers) {
          if(!id(entry.id) || self.has(entry.id) || !Number.isSafeInteger(entry.ts) || entry.ts<=0) continue;
          const name=names.sender(entry.id,entry.name);
          items.push({name:/^lid-/.test(name)?"Participant":name,timestamp:new Date(entry.ts).toISOString()});
        }
        return {items};
      }
      case "/edit": case "/delete": case "/react": case "/unreact":
        return operate(route,input,chat,self,request);
      case "/avatar": {
        if (event!==undefined) {
          if (chat.direct!==false || !id(event) || !id(input.version) || !/^[A-Za-z0-9_-]+$/.test(input.version)) throw new Invalid();
          const response=await fetchAdapter(room+"/event/"+enc(event)+"/avatar","GET",undefined,AbortSignal.timeout(5000));
          if (!response.ok) return response;
          const {avatar,sender}=await response.json();
          if (!id(sender) || self.has(sender) || localMedia.exec(avatar)?.[1]!==input.version) throw new Invalid();
          return fetchAdapter("/media/messages.invalid/"+input.version,"GET",undefined,AbortSignal.timeout(45000));
        }
        if(!chat.avatar || chat.avatar!==input.version || !/^[A-Za-z0-9_-]+$/.test(chat.avatar)) throw new Invalid();
        return fetchAdapter("/media/messages.invalid/"+chat.avatar+"?thumbnail=1","GET",undefined,AbortSignal.timeout(45000));
      }
      case "/chat": {
        const {joined} = await request(room+"/joined_members");
        const items = Object.keys(joined).filter(id => id.startsWith("@"+network+"_") && !self.has(id)).map(id => ({
          id, fullName:names.sender(id,joined[id].display_name)
        }));
        return {...chat,participants:{items}};
      }
      case "/search": return search(query,cursor,chat);
      case "/state": return state(chat,input.field,input.value,input.message);
      case "/messages": {
        const forward=input.direction==="forward" || input.direction==="f";
        if(forward && !cursor) throw new Invalid();
        const params = new URLSearchParams({dir:forward?"f":"b",limit:"50",filter:JSON.stringify({types:["m.room.message","m.sticker","m.reaction",statusType]})});
        if (cursor) params.set("from",cursor);
        const page = await request(room+"/messages?"+params);
        if(forward) return {items:messages(page.chunk,chat.id),newestCursor:page.end!==cursor?page.end:undefined,hasMore:!!page.end && page.end!==cursor};
        return {items:messages(page.chunk.reverse(),chat.id), hasMore:!!page.end && page.end!==cursor, oldestCursor:page.end};
      }
      case "/context": {
        if (!id(event)) throw new Invalid();
        const page = await request(room+"/context/"+enc(event)+"?limit=50");
        const events=[...page.events_before.reverse(),page.event,...page.events_after];
        return {items:messages(events,chat.id),hasMore:!!page.start,oldestCursor:page.start,newestCursor:page.end};
      }
      case "/send": {
        if (chat.isReadOnly || !id(input.transactionID) || input.transactionID.length>128) throw new Invalid();
        const kind=input.attachment?.type==="sticker"?"m.sticker":"m.room.message";
        const result = await request(room+"/send/"+kind+"/"+enc(input.transactionID),"PUT",sendBody(input));
        if (!result.event_id) throw Error();
        return {messageID:result.event_id};
      }
      case "/attachment": {
        if (!id(event) || input.index!==0) throw new Invalid();
        const source = await request(room+"/event/"+enc(event)+"?playback=1","GET",undefined,signal);
        if (source.event_id!==event || source.room_id!==chat.id ||
            (source.type!=="m.room.message" && source.type!=="m.sticker") ||
            typeof source.content?.url!=="string") throw new Invalid();
        const media=localMedia.exec(source.content.url);
        if (!media) throw new Invalid();
        // Bound time to first response, then let the browser cancel the stream.
        const headers = new AbortController();
        const timer = setTimeout(()=>headers.abort(),45000);
        try {
          return await fetchAdapter("/media/messages.invalid/"+media[1],"GET",undefined,
            signal ? AbortSignal.any([signal,headers.signal]) : headers.signal,undefined,range);
        } finally { clearTimeout(timer); }
      }
      default: throw new Invalid();
    }
  }
  async function connected() {
    await index.ready();
    const health=await request("/health","GET",undefined,undefined,5000);
    return health.connected===true;
  }
  return {network,handle,upload,connected,names,...index};
}

// Each socket owns its own session, cursor and database. Room IDs include
// the connector bot in their hash. Never fall back to another socket on error.
export function matrix(config:Config,push?:PushService) {
  const stream=eventStream(!!config.telegramSocket);
  const wa=adapter(config,"whatsapp",stream,push);
  const all=[wa];
  if(config.telegramSocket) all.push(adapter({adapterSocket:config.telegramSocket},"telegram",stream,push));
  const retries=new Map<Network,NodeJS.Timeout>();
  let closed=false;
  async function online(a:typeof wa) {
    try {
      await a.ready();
      clearTimeout(retries.get(a.network));
      retries.delete(a.network);
      return true;
    } catch {
      if(!closed && !retries.has(a.network)) retries.set(a.network,setTimeout(()=>{
        retries.delete(a.network);
        void online(a);
      },3000).unref());
      return false;
    }
  }
  async function available(account?:unknown) {
    const selected=all.filter(a=>!account || a.network===account);
    if(!selected.length) throw new Invalid();
    const live=await Promise.all(selected.map(online));
    const result=selected.filter((_,i)=>live[i]);
    if(!result.length) throw Error("sync unavailable");
    return result;
  }
  async function ready() { await available(); }
  async function accounts() {
    return Promise.all(all.map(async a=>({
      accountID:a.network,bridge:{type:networks[a.network]},
      status:await a.connected().catch(()=>false)?"connected":"disconnected"
    })));
  }
  async function connected() {return (await accounts()).every(a=>a.status==="connected");}
  async function ownerOf(chat:unknown,account?:unknown) {
    if(!id(chat)) throw new Invalid();
    await ready();
    const matches=all.filter(a=>a.rooms.has(chat));
    if(matches.length!==1 || (account && account!==matches[0].network)) throw new Invalid();
    return matches[0];
  }
  async function upload(file:Buffer,name:string,type:string,chat?:string) {
    const a=chat ? await ownerOf(chat) : wa;
    return a.upload(file,name,type);
  }
  async function handle(route:string,input:Record<string,any>,signal?:AbortSignal,range?:string) {
    if(route==="/privacy") return wa.handle(route,input,signal);
    if(input.chat!==undefined) return (await ownerOf(input.chat,input.account)).handle(route,input,signal,range);
    const selected=await available(input.account);
    if(route==="/resolve" || route==="/start") return selected[0].handle(route,input,signal);
    if(route==="/personal" && input.field===undefined) {
      const states=await Promise.all(selected.map(a=>a.handle(route,input) as Promise<{
        drafts:Record<string,unknown>;pins:Record<string,unknown>;saved:unknown[];
      }>));
      return {drafts:Object.assign({},...states.map(s=>s.drafts)),pins:Object.assign({},...states.map(s=>s.pins)),
        saved:states.flatMap(s=>s.saved)};
    }
    const cursor=typeof input.cursor==="string"?input.cursor:"";
    const query=typeof input.query==="string"?input.query.trim():"";
    if (route==="/chats") {
      if(!cursor) await Promise.all(selected.map(a=>a.refreshNames(input.background===true && !query)));
      const offset=Number(cursor);
      if (!Number.isSafeInteger(offset) || offset<0) throw new Invalid();
      const activity=(c:Chat)=>!query && input.view==="priority" && !c.direct ?
        c.taggedMessage?.timestamp || "" : c.lastActivity || "";
      const rooms = selected.flatMap(a=>[...a.rooms.values()]).filter(c=>{
        if (query) return c.title.toLowerCase().includes(query.toLowerCase());
        if (input.view==="archive") return c.isArchived;
        if (c.isArchived) return false;
        if (input.view==="priority") return priority(c);
        if (input.view==="unread") return c.isMarkedUnread || c.unreadCount;
        return true;
      }).sort((a,b)=>Number(!!b.isPinned)-Number(!!a.isPinned) ||
        activity(b).localeCompare(activity(a)) || a.id.localeCompare(b.id));
      return {serverReadMarkers:true,revision:stream.revision(),activeChat:input.active ? selected.find(a=>a.rooms.has(input.active))?.rooms.get(input.active) : undefined,contactsAvailable:wa.names.available,items:rooms.slice(offset,offset+100),hasMore:rooms.length>offset+100,oldestCursor:String(offset+100)};
    }
    if(route!=="/search" && route!=="/browse") throw new Invalid();
    if(all.length===1 || input.account) return selected[0].handle(route,input,signal);
    // Merge two chronologically ordered pages. Each store resumes after
    // its own last emitted event, including when timestamps are tied.
    const positions:unknown=cursor?JSON.parse(cursor):["",""];
    if(!Array.isArray(positions) || positions.length!==2 ||
       positions.some(p=>p!==null && (typeof p!=="string" || p.length>512))) throw new Invalid();
    const pages=await Promise.all(all.map(async(a,i)=>{
      if(positions[i]===null || !selected.includes(a)) return;
      return a.handle(route,{...input,cursor:positions[i]},signal) as Promise<{
        items:Message[];chats?:Record<string,Chat>;hasMore:boolean;oldestCursor?:string
      }>;
    }));
    const merged=pages.flatMap((p,i)=>p?.items.map(m=>({m,i})) ?? []);
    merged.sort((a,b)=>(input.direction==="forward"?1:-1)*a.m.timestamp.localeCompare(b.m.timestamp));
    const items:Message[]=[],chats:Record<string,Chat>={};
    const counts=[0,0];
    for(const {m,i} of merged.slice(0,40)) {
      items.push(m);
      chats[m.chatID]=pages[i]!.chats![m.chatID];
      positions[i]=m.id;
      counts[i]++;
    }
    pages.forEach((page,i)=>{
      if(!page || page.items.length===counts[i]) positions[i]=page?.oldestCursor || null;
    });
    const hasMore=positions.some(p=>p!==null);
    return {items,chats,hasMore,oldestCursor:hasMore?JSON.stringify(positions):undefined};
  }
  function close() {
    closed=true;
    for(const retry of retries.values()) clearTimeout(retry);
    for(const a of all) a.close();
    stream.close();
  }
  return {ready,accounts,connected,upload,handle,events:stream.events,close,
    get rooms(){return new Map(all.flatMap(a=>[...a.rooms]));}};
}
