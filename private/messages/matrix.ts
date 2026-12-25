import { priority, type Message, type Chat } from "./ui.ts";
import { sync } from "./sync.ts";

const owner = "@owner:messages.invalid";
const enc = encodeURIComponent;
const user = "/user/" + enc(owner);
const localMedia = /^mxc:\/\/messages\.invalid\/([A-Za-z0-9_-]+)$/;
const id = (value: unknown): value is string =>
  typeof value === "string" && !!value && value !== "." && value !== ".." && !/[\\/\x00-\x1f]/.test(value);

import {identity} from "./identity.ts";
import {Invalid, permissions, operate, decorate, statusType} from "./operations.ts";
export {Invalid};

type Event = {
  event_id: string; room_id: string; sender: string; origin_server_ts: number;
  type: string; content: Record<string, any>; unsigned?: Record<string, any>;
};

function sendBody(input: Record<string, any>) {
  const {text, attachment:file, message} = input;
  if (typeof text !== "string" || (!text.trim() && !file)) throw new Invalid();
  const content: Record<string, unknown> = {msgtype:"m.text", body:text};
  if (file) {
    if (!localMedia.test(file.uploadID) || !id(file.fileName) ||
        !["file","image","gif","audio","video"].includes(file.type) ||
        typeof file.mimeType !== "string" || !Number.isSafeInteger(file.size) ||
        file.size < 1 || file.size > 16*1024*1024) throw new Invalid();
    Object.assign(content, {
      msgtype: file.type === "gif" ? "m.image" : "m." + file.type,
      url:file.uploadID, filename:file.fileName, body:text || file.fileName,
      info:{mimetype:file.mimeType, size:file.size}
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
  if (message !== undefined) {
    if (!id(message) || !message.startsWith("$")) throw new Invalid();
    content["m.relates_to"] = {"m.in_reply_to":{event_id:message}};
  }
  return content;
}

export function matrix(config: {upstream:string;token:string;whatsappSelf?:string[];identitySocket?:string}) {
  const client = "/_matrix/client/v3";
  function fetchMatrix(path:string, method="GET", body?:BodyInit, signal?:AbortSignal, type="application/json") {
    const timeout = AbortSignal.timeout(45000);
    return fetch(config.upstream + path, {
      method, body, redirect:"error",
      signal: signal ? AbortSignal.any([signal,timeout]) : timeout,
      headers: {Authorization:"Bearer " + config.token, "Content-Type":type}
    });
  }

  async function request(path:string, method="GET", body?:unknown, signal?:AbortSignal) {
    const response = await fetchMatrix(client + path, method, JSON.stringify(body), signal);
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error("Matrix request failed"), {errcode:result.errcode});
    return result;
  }

  const names=identity(config.identitySocket);
  const self = new Set([owner,...config.whatsappSelf ?? []]);
  function convert(event: Event, room: string): Message | undefined {
    const sticker=event.type==="m.sticker";
    if(!event.event_id || !event.content) return;
    if(sticker ? !localMedia.test(event.content.url) :
      event.type!=="m.room.message" || typeof event.content.msgtype!=="string") return;
    const relation = event.content["m.relates_to"];
    if (relation?.rel_type === "m.replace") return;
    const edit = sticker ? undefined : event.unsigned?.["m.relations"]?.["m.replace"];
    const content = edit?.content?.["m.new_content"] ?? event.content;
    const linkedMessageID = relation?.["m.in_reply_to"]?.event_id;
    const attachment = localMedia.test(content.url);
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
      senderName:names.sender(event.sender),
      ...permissions(event,index?.rooms.get(room),self),
      status:event.sender===owner?"accepted":undefined,
      timestamp: new Date(event.origin_server_ts).toISOString(),
      editedTimestamp: edit?.origin_server_ts ? new Date(edit.origin_server_ts).toISOString() : undefined,
      callType: callType==="voice" || callType==="video" || callType==="unknown" ? callType : undefined,
      text: attachment && text === fileName ? "" : text, linkedMessageID,
      attachments: attachment ? [{type:sticker?"sticker":content.msgtype.slice(2), fileName, mimeType:info.mimetype,
        size:number(info.size),width:number(info.w),height:number(info.h),duration:number(audio?.duration ?? info.duration),
        voice:!!content["org.matrix.msc3245.voice"],
        waveform:Array.isArray(waveform) && waveform.every(n=>number(n)!==undefined) ? waveform : undefined}] : undefined
    };
  }

  function messages(events: Event[], room: string) {
    return decorate(events.map(event => convert(event, room)).filter((m):m is Message => !!m),events,self);
  }

  const index = sync(request, convert, names, self);

  async function upload(file:Buffer, name:string, type:string) {
    if (!id(name) || name.length>255) throw new Invalid();
    const response = await fetchMatrix("/_matrix/media/v3/upload?filename=" + enc(name), "POST",
      new Uint8Array(file), undefined, type);
    if (!response.ok) throw Error();
    const {content_uri} = await response.json();
    if (!localMedia.test(content_uri)) throw Error();
    return {uploadID:content_uri};
  }

  async function search(query:string, cursor:string, room?:Chat) {
    if (!query) throw new Invalid();
    const rooms = room ? [room.id] : [...index.rooms.keys()];
    if (!rooms.length) return {items:[],hasMore:false};
    const result = await request("/search" + (cursor ? "?next_batch="+enc(cursor) : ""), "POST", {
      search_categories:{room_events:{search_term:query, keys:["content.body"], order_by:"recent",
        filter:{types:["m.room.message"], rooms, limit:40}}}
    });
    const page = result.search_categories.room_events;
    const items:Message[] = [];
    const chats:Record<string,Chat> = {};
    for (const {result:event} of page.results) {
      const chat = index.rooms.get(event.room_id);
      if (!chat || (room && room.id !== chat.id)) continue;
      const message = convert(event,chat.id);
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
      await request(path+"/account_data/m.marked_unread", "PUT", {unread:value});
    } else {
      if (field!=="archive") throw new Invalid();
      const tag = "com.adhikrish.archive";
      await request(path+"/tags/"+tag, value?"PUT":"DELETE", value?{}:undefined);
    }
    return {};
  }

  async function handle(route:string, input:Record<string,any>, signal?:AbortSignal) {
    await index.ready();
    const chat = index.rooms.get(input.chat);
    const cursor = typeof input.cursor==="string" ? input.cursor : "";
    const query = typeof input.query==="string" ? input.query.trim() : "";
    if (input.account && input.account !== "whatsapp") throw new Invalid();
    if (route==="/chats") {
      if(!cursor) await index.refreshNames(input.background===true && !query);
      const offset=Number(cursor);
      if (!Number.isSafeInteger(offset) || offset<0) throw new Invalid();
      const rooms = [...index.rooms.values()].filter(c=>{
        if (query) return c.title.toLowerCase().includes(query.toLowerCase());
        if (input.view==="archive") return c.isArchived;
        if (c.isArchived) return false;
        if (input.view==="priority") return priority(c);
        if (input.view==="unread") return c.isMarkedUnread || c.unreadCount;
        return true;
      }).sort((a,b)=>Number(!!b.isPinned)-Number(!!a.isPinned) ||
        (b.lastActivity||"").localeCompare(a.lastActivity||"") || a.id.localeCompare(b.id));
      return {revision:index.revision(),activeChat:input.active ? index.rooms.get(input.active) : undefined,contactsAvailable:names.available,items:rooms.slice(offset,offset+100),hasMore:rooms.length>offset+100,oldestCursor:String(offset+100)};
    }
    if (route==="/search" && !input.chat) return search(query,cursor);
    // No arbitrary Matrix room, bot management room or remote media access.
    if (!chat || !id(chat.id)) throw new Invalid();
    const room="/rooms/"+enc(chat.id);
    const event=input.message;
    switch (route) {
      case "/edit": case "/delete": case "/react": case "/unreact":
        return operate(route,input,chat,self,request);
      case "/avatar": {
        if(!chat.avatar || chat.avatar!==input.version || !/^[A-Za-z0-9_-]+$/.test(chat.avatar)) throw new Invalid();
        return fetchMatrix("/_matrix/client/v1/media/thumbnail/messages.invalid/"+chat.avatar+"?width=96&height=96&method=crop","GET",undefined,signal);
      }
      case "/chat": {
        const {joined} = await request(room+"/joined_members");
        const items = Object.keys(joined).filter(id => id.startsWith("@whatsapp_") && !self.has(id)).map(id => ({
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
        const result = await request(room+"/send/m.room.message/"+enc(input.transactionID),"PUT",sendBody(input));
        if (!result.event_id) throw Error();
        return {messageID:result.event_id};
      }
      case "/attachment": {
        if (!id(event) || input.index!==0) throw new Invalid();
        const source = await request(room+"/event/"+enc(event),"GET",undefined,signal);
        const media = localMedia.exec(source.content?.url);
        if (!media || (source.type!=="m.room.message" && source.type!=="m.sticker")) throw new Invalid();
        // Bound time to first response, then let the browser cancel the stream.
        const headers = new AbortController();
        const timer = setTimeout(()=>headers.abort(),45000);
        try {
          return await fetch(config.upstream+"/_matrix/client/v1/media/download/messages.invalid/"+media[1],{
            redirect:"error", headers:{Authorization:"Bearer "+config.token,"Accept-Encoding":"identity"},
            signal:signal ? AbortSignal.any([signal,headers.signal]) : headers.signal
          });
        } finally { clearTimeout(timer); }
      }
      default: throw new Invalid();
    }
  }
  return {handle,upload,...index};
}
