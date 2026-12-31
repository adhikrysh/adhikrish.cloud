import type {PushService} from "./push.ts";
import {bridgeStatus,networks,type Network} from "./operations.ts";
import type { ServerResponse } from "node:http";
import { identity } from "./identity.ts";
import {notificationPreview,priority, type Chat, type Message} from "./ui.ts";


const owner = "@owner:messages.invalid";
const bridgeTypes = ["m.bridge", "uk.half-shot.bridge"];
type Event = {
  type: string; content: Record<string, any>; sender?: string;
  state_key?: string; event_id?: string; redacts?: string;
};
type Room = {
  broadcast?: boolean;
  snapshot?: boolean;
  ephemeral?: {events: Event[]};
  state?: {events: Event[]}; timeline?: {events: Event[]}; account_data?: {events: Event[]};
  unread_notifications?: {notification_count?: number; directed?: boolean; directed_message?: Event; tagged_message?:Event};
};
type Batch = {
  self?: string;
  next_batch: string;
  read_updates?:{room:string;id:string;read_count:number}[];
  rooms?: {
    join?: Record<string, Room>; leave?: Record<string, unknown>;
  };
};

function portal(network:Network,events: Event[], previous?: Chat) {
  const bot="@"+network+"bot:messages.invalid";
  // The bridge also creates a personal filtering space. Only its chat rooms can be send targets.
  if (events.some(e => e.type === "m.room.encryption" ||
    (e.type === "m.room.create" && e.content.type === "m.space"))) return false;
  const info = events.findLast(e => bridgeTypes.includes(e.type));
  if (!info) return !!previous;
  return info.sender === bot && info.content.bridgebot === bot &&
    info.content.protocol?.id === network &&
    !["space", "personal_filtering_space"].includes(info.content["com.beeper.room_type.v2"]);
}

// One /sync cursor per account. Keep a preview per portal, never a second history.
export function sync(
  request: (path:string, method?:string, body?:unknown, signal?:AbortSignal) => Promise<any>,
  convert: (event:any, roomID:string) => Message | undefined | null,
  network:Network,
  stream:ReturnType<typeof eventStream>,
  names = identity(),
  self = new Set<string>(),
  push?:PushService
) {
  const rooms = new Map<string, Chat>();
  const roomNames = new WeakMap<Chat,string>();
  const pins = new WeakMap<Chat,boolean>();
  const favourites = new WeakSet<Chat>();
  const avatarEvents = new WeakMap<Chat,string>();
  const previewSender = new WeakMap<Chat, string>();
  const {clients,refresh}=stream;
  const stop = new AbortController();
  const started=Date.now();
  let since: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let initial: Promise<void> | undefined;

  let healthy = false, delay = 1000;

  function applyNames(chat:Chat) {
    const title=roomNames.get(chat);
    chat.title = (chat.direct && names.title(chat.id,title)) || title || networks[network];
    chat.isPinned = pins.get(chat) ?? names.pinned(chat.id) ?? favourites.has(chat);
    if(chat.taggedMessage?.senderID) chat.taggedMessage.senderName=names.sender(chat.taggedMessage.senderID,chat.taggedMessage.senderName);
    if(chat.directedMessage?.senderID) chat.directedMessage.senderName=names.sender(chat.directedMessage.senderID);
    const sender=previewSender.get(chat);
    if (sender && chat.preview) chat.preview.senderName=names.sender(sender,chat.preview.senderName);
  }

  let namesAsOf=-Infinity;
  async function refreshNames(background=false) {
    if(background && names.available && performance.now()-namesAsOf<30_000) return;
    await names.refresh();
    namesAsOf=performance.now();
    for (const chat of rooms.values()) applyNames(chat);
  }

  function update(id: string, room: Room) {
    const previous = rooms.get(id), prior=previous?.preview;
    const timeline = room.timeline?.events ?? [];
    const events = [...(room.state?.events ?? []), ...timeline];
    if (!portal(network,events, previous)) return rooms.delete(id);
    const users = room.ephemeral?.events?.findLast(e => e.type === "m.typing")?.content.user_ids;
    if (Array.isArray(users)) {
      const typing = users.some(user => typeof user === "string" &&
        (network==="telegram"?/^@telegram_\d+:messages\.invalid$/:/^@whatsapp_(?:lid-)?\d+:messages\.invalid$/).test(user) && !self.has(user));
      const frame = "event: typing\ndata: " + JSON.stringify({chat:id, typing}) + "\n\n";
      for (const client of clients) if (!client.writableEnded) client.write(frame);
    }
    const chat: Chat = previous ?? {id, title:networks[network],network:networks[network],accountID:network};
    if(network==="telegram" && room.broadcast!==undefined) chat.broadcast=room.broadcast;
    const unread = chat.unreadCount, directed = chat.directed, previousTag=chat.taggedMessage?.id;
    if (room.snapshot) {
      delete chat.preview;
      delete chat.mutedUntil;
      delete chat.messagePins;
      delete chat.isArchived;
      delete chat.lastActivity;
      delete chat.avatar;
      avatarEvents.delete(chat);
      previewSender.delete(chat);
    }
    const info = events.findLast(e => bridgeTypes.includes(e.type))?.content;
    if (info) chat.direct = info["com.beeper.room_type.v2"] === "dm";
    const name = events.findLast(e => e.type === "m.room.name")?.content.name ||
      info?.channel?.displayname;
    if (typeof name === "string" && name) roomNames.set(chat,chat.direct && network==="whatsapp" ? name.replace(/ \(WA\)$/, "") : name);
    const powers = events.findLast(e=>e.type==="m.room.power_levels" && e.state_key==="")?.content;
    if (powers) {
      const level=powers.users?.[owner] ?? powers.users_default ?? 0;
      if(network==="telegram") chat.isReadOnly=level<(powers.events?.["m.room.message"] ?? powers.events_default ?? 0);
      const redact=powers.redact ?? 50;
      chat.canRedactOthers=Number.isFinite(level) && Number.isFinite(redact) && level>=redact;
    } else if (!previous) chat.canRedactOthers=false;
    const avatar = events.findLast(e=>e.type==="m.room.avatar" && e.state_key==="");
    if (avatar) {
      if (avatar.event_id) avatarEvents.set(chat,avatar.event_id);
      else avatarEvents.delete(chat);
      chat.avatar = /^mxc:\/\/messages\.invalid\/([A-Za-z0-9_-]+)$/.exec(avatar.content.url)?.[1];
    }
    for (const e of timeline) {
      const update=bridgeStatus(e,network);
      const targetID=e.content["m.relates_to"]?.event_id;
      if(update && typeof targetID==="string" && clients.size) {
        const frame="event: sendstatus\ndata: "+JSON.stringify({chat:id,message:targetID,...update})+"\n\n";
        for(const client of clients) if(!client.writableEnded) client.write(frame);
      }
      if (e.type === "m.room.redaction") {
        const target=e.redacts ?? e.content.redacts;
        if (target && target===chat.preview?.id) delete chat.preview;
        if (target && target===avatarEvents.get(chat)) delete chat.avatar;
      }
      if (e.type !== "m.room.message" && e.type !== "m.sticker") continue;
      if (e.content["m.relates_to"]?.rel_type === "m.replace") {
        if (chat.preview && e.sender && e.sender === previewSender.get(chat) &&
          e.content["m.relates_to"].event_id === chat.preview.id &&
          typeof e.content["m.new_content"]?.body === "string") chat.preview.text = e.content["m.new_content"].body;
        continue;
      }
      const message = convert(e, id);
      // Older batches may arrive after the live timeline.
      if (message && (!chat.preview || message.timestamp>=chat.preview.timestamp)) {
        previewSender.set(chat, e.sender ?? "");
        chat.preview = message;
        chat.lastActivity = message.timestamp;
      }
    }
    for (const e of room.account_data?.events ?? []) {
      if (e.type === "com.adhikrish.message_pins") chat.messagePins=e.content.ids;
      if (e.type === "com.adhikrish.pin") pins.set(chat,e.content.pinned);
      if (e.type === "m.tag") {
        if (e.content.tags?.["m.favourite"]) favourites.add(chat);
        else favourites.delete(chat);
        chat.isArchived = !!e.content.tags?.["com.adhikrish.archive"];
      }
      if (e.type === "m.mute") chat.mutedUntil=Number(e.content.until);
      if (e.type === "m.fully_read") chat.lastReadID = e.content.event_id;
      if (e.type === "m.marked_unread") chat.isMarkedUnread = !!e.content.unread;
    }
    if (room.unread_notifications) {
      const hit=room.unread_notifications.directed_message;
      const tag=room.unread_notifications.tagged_message;
      chat.taggedMessage=tag ? convert(tag,id) ?? undefined : undefined;
      chat.directed = room.unread_notifications.directed === true;
      chat.directedMessage = chat.directed && hit ? convert(hit,id) ?? undefined : undefined;
    }
    applyNames(chat);
    // Only suppress its badge for an actual phone reply. A local send
    // can still fail, so wait for the private marker for web replies.
    const phoneReply = chat.preview?.isSender && previewSender.get(chat)!==owner;
    chat.unreadCount = phoneReply ? 0 : room.unread_notifications?.notification_count ?? chat.unreadCount;
    rooms.set(id, chat);
    // A snapshot also arrives for changes to typing, pins and read markers.
    // Only announce a new incoming preview, never the initial sync or a removal.
    const latest=chat.preview;
    if(latest && !latest.isSender && !latest.senderDeleted && !chat.isArchived && chat.unreadCount &&
        (chat.mutedUntil??0)<=Date.now() && (!prior || (latest.id!==prior.id && latest.timestamp>=prior.timestamp))) {
      // One sync may include a tag and later chatter. Only notify once,
      // with the tag as the destination, even with no connected browsers.
      const tag=chat.taggedMessage;
      const target=chat.direct ? latest : tag && tag.id!==previousTag && (!prior || tag.timestamp>=prior.timestamp) ? tag : undefined;
      // Telegram creates conversations progressively after pairing. Old
      // snapshots are history even when they arrive on an incremental poll.
      const history=network==="telegram" && !previous && !!since && Date.parse((target ?? latest).timestamp)<started;
      const important=!!target && priority(chat);
      if(important && push && !history) {
        try {push.observe(chat,target,!since);} catch { /* keep chat sync independent of push storage */ }
      }
      if(since && clients.size && !history) {
        const frame="event: incoming\ndata: "+JSON.stringify({chat:id,priority:important,...notificationPreview(chat,target ?? latest)})+"\n\n";
        for(const client of clients) if(!client.writableEnded) client.write(frame);
      }
    }
    return !!events.length || !!room.account_data?.events?.length || unread !== chat.unreadCount || directed !== chat.directed;
  }

  async function poll() {
    const params = new URLSearchParams({timeout: since ? "20000" : "0"});
    if (since) params.set("since", since);
    const batch: Batch = await request("/sync?" + params, "GET", undefined, stop.signal);
    if (!batch.next_batch || stop.signal.aborted) throw Error("invalid sync");
    if(network==="telegram" && batch.self && /^@telegram_\d+:messages\.invalid$/.test(batch.self)) self.add(batch.self);
    const changed:string[]=[];
    if (!since) rooms.clear();
    for (const id of Object.keys(batch.rooms?.leave ?? {})) {
      if (rooms.delete(id)) changed.push(id);
    }
    for (const [id, room] of Object.entries(batch.rooms?.join ?? {})) {
      if (update(id, room)) changed.push(id);
    }
    // Read receipts update status only. Avoid reloading inbox and history.
    if(clients.size && batch.read_updates?.length) {
      const updates=batch.read_updates.flatMap(({room,id,read_count})=>
        rooms.has(room) && typeof id==="string" && Number.isSafeInteger(read_count) && read_count>0
          ? [{chat:room,message:id,count:read_count}] : []);
      if(updates.length) {
        const frame="event: reads\ndata: "+JSON.stringify(updates)+"\n\n";
        for(const client of clients) if(!client.writableEnded) client.write(frame);
      }
    }
    try {push?.synced(rooms,network);} catch { /* delivery is independent of inbox availability */ }
    if(!healthy || !since) refresh();
    else if(changed.length) refresh(changed);
    since = batch.next_batch;
    healthy = true;
    delay = 1000;
  }

  function schedule(wait: number) {
    if (stop.signal.aborted) return;
    timer = setTimeout(() => {
      poll().then(() => schedule(100), error => {
        if (error?.errcode === "M_UNKNOWN_POS") since = undefined;
        push?.disconnect(network);
        healthy = false;
        stream.offline();
        schedule(delay);
        delay = Math.min(delay * 2, 30000);
      });
    }, wait);
    timer.unref();
  }

  async function ready() {
    if (stop.signal.aborted) throw Error("closed");
    initial ??= poll().then(() => schedule(100)).catch(error => {
      initial = undefined;
      throw error;
    });
    await initial;
    if (!healthy) throw Error("sync unavailable");
  }

  function close() {
    stop.abort();
    clearTimeout(timer);
    rooms.clear();
    healthy=false;
  }

  function pin(chat:Chat,value:boolean) {
    pins.set(chat,value);
    applyNames(chat);
    refresh([chat.id]);
  }

  return {pin, rooms, ready, refreshNames, close};
}

// Both connectors publish into one browser stream. Only their cursors are independent.
export function eventStream(shared:boolean) {
  const clients=new Set<ServerResponse>();
  let revision=crypto.randomUUID();
  let wake:NodeJS.Timeout|undefined;
  // The first change after idle goes straight through. Coalesce bursts,
  // carrying every changed chat so unrelated timelines can stay untouched.
  const dirty=new Set<string>();
  let full=false,lastNotice=-Infinity;
  function refresh(ids?:string[]) {
    revision=crypto.randomUUID();
    if(!clients.size) return;
    if(!ids) full=true;
    else for(const id of ids) dirty.add(id);
    if(wake) return;
    wake=setTimeout(()=>{
      wake=undefined;
      lastNotice=performance.now();
      const frame="data: "+(full?"refresh":JSON.stringify([...dirty]))+"\n\n";
      dirty.clear();
      full=false;
      for(const client of clients) if(!client.writableEnded) client.write(frame);
    },Math.max(0,250-(performance.now()-lastNotice)));
  }

  function events(res: ServerResponse, expires: number) {
    res.writeHead(200, {"Content-Type":"text/event-stream", "X-Accel-Buffering":"no"});
    res.write("retry: 3000\n\n");
    res.write("event: ready\ndata: "+revision+"\n\n");
    clients.add(res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 20000);
    const expiry = setTimeout(() => res.end(), Math.min(900000, Math.max(0, expires * 1000 - Date.now())));
    res.once("close", () => {
      clearInterval(heartbeat);
      clearTimeout(expiry);
      clients.delete(res);
    });
  }

  function close() {
    clearTimeout(wake);
    for(const client of clients) client.end();
  }
  function offline() {
    if(shared) refresh();
    else for(const client of clients) client.end();
  }
  return {clients,refresh,revision:()=>revision,events,offline,close};
}
