import {bridgeStatus} from "./operations.ts";
import type { ServerResponse } from "node:http";
import { identity } from "./identity.ts";
import type { Chat, Message } from "./ui.ts";

const bot = "@whatsappbot:messages.invalid";
const owner = "@owner:messages.invalid";
const bridgeTypes = ["m.bridge", "uk.half-shot.bridge"];
const state = [...bridgeTypes, "m.room.create", "m.room.name", "m.room.avatar", "m.room.power_levels", "m.room.encryption"];
const filter = JSON.stringify({
  presence: { types: [] }, account_data: { types: [] },
  room: {
    state: { types: state },
    timeline: { types: [...state, "m.room.message", "m.sticker", "m.room.redaction", "m.reaction", "com.beeper.message_send_status"], limit: 10 },
    account_data: { types: ["m.tag", "m.marked_unread", "m.fully_read"] },
    ephemeral: { types: ["m.typing"] }
  }
});

type Event = {
  type: string; content: Record<string, any>; sender?: string;
  state_key?: string; event_id?: string; redacts?: string;
};
type Room = {
  ephemeral?: {events: Event[]};
  state?: {events: Event[]}; timeline?: {events: Event[]}; account_data?: {events: Event[]};
  unread_notifications?: {notification_count?: number; directed?: boolean};
};
type Batch = {
  next_batch: string;
  rooms?: {
    join?: Record<string, Room>; leave?: Record<string, unknown>;
    invite?: Record<string, {invite_state: {events: Event[]}}>;
  };
};

function portal(events: Event[], previous?: Chat) {
  // The bridge also creates a personal filtering space. Only its chat rooms can be send targets.
  if (events.some(e => e.type === "m.room.encryption" ||
    (e.type === "m.room.create" && e.content.type === "m.space"))) return false;
  const info = events.findLast(e => bridgeTypes.includes(e.type));
  if (!info) return !!previous;
  return info.sender === bot && info.content.bridgebot === bot &&
    info.content.protocol?.id === "whatsapp" &&
    !["space", "personal_filtering_space"].includes(info.content["com.beeper.room_type.v2"]);
}

// One /sync cursor per owner. Keep a preview per portal, never a second history.
export function sync(
  request: (path:string, method?:string, body?:unknown, signal?:AbortSignal) => Promise<any>,
  convert: (event:any, roomID:string) => Message | undefined | null,
  names = identity(),
  self = new Set<string>()
) {
  const rooms = new Map<string, Chat>();
  const roomNames = new WeakMap<Chat,string>();
  const favourites = new WeakSet<Chat>();
  const avatarEvents = new WeakMap<Chat,string>();
  const previewSender = new WeakMap<Chat, string>();
  const invites = new Set<string>();
  let joining = false;
  const clients = new Set<ServerResponse>();
  const stop = new AbortController();
  let since: string | undefined;
  let timer: NodeJS.Timeout | undefined, wake: NodeJS.Timeout | undefined;
  let initial: Promise<void> | undefined;
  let revision=crypto.randomUUID();
  let healthy = false, delay = 1000;

  function applyNames(chat:Chat) {
    const title=roomNames.get(chat);
    chat.title = (chat.direct && names.title(chat.id,title)) || title || "WhatsApp";
    chat.isPinned = names.pinned(chat.id) ?? favourites.has(chat);
    const sender=previewSender.get(chat);
    if (sender && chat.preview) chat.preview.senderName=names.sender(sender);
  }

  let namesAsOf=-Infinity;
  async function refreshNames(background=false) {
    if(background && names.available && performance.now()-namesAsOf<30_000) return;
    await names.refresh();
    namesAsOf=performance.now();
    for (const chat of rooms.values()) applyNames(chat);
  }

  function update(id: string, room: Room) {
    const previous = rooms.get(id);
    const timeline = room.timeline?.events ?? [];
    const events = [...(room.state?.events ?? []), ...timeline];
    if (!portal(events, previous)) return rooms.delete(id);
    const users = room.ephemeral?.events.findLast(e => e.type === "m.typing")?.content.user_ids;
    if (Array.isArray(users)) {
      const typing = users.some(user => typeof user === "string" &&
        /^@whatsapp_(?:lid-)?\d+:messages\.invalid$/.test(user) && !self.has(user));
      const frame = "event: typing\ndata: " + JSON.stringify({chat:id, typing}) + "\n\n";
      for (const client of clients) if (!client.writableEnded) client.write(frame);
    }
    const chat: Chat = previous ?? {id, title:"WhatsApp", network:"WhatsApp", accountID:"whatsapp"};
    const unread = chat.unreadCount, directed = chat.directed;
    const info = events.findLast(e => bridgeTypes.includes(e.type))?.content;
    if (info) chat.direct = info["com.beeper.room_type.v2"] === "dm";
    const name = events.findLast(e => e.type === "m.room.name")?.content.name ||
      info?.channel?.displayname;
    if (typeof name === "string" && name) roomNames.set(chat,chat.direct ? name.replace(/ \(WA\)$/, "") : name);
    const powers = events.findLast(e=>e.type==="m.room.power_levels" && e.state_key==="")?.content;
    if (powers) {
      const level=powers.users?.[owner] ?? powers.users_default ?? 0;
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
      const update=bridgeStatus(e);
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
      if (message) {
        previewSender.set(chat, e.sender ?? "");
        chat.preview = message;
        chat.lastActivity = message.timestamp;
      }
    }
    for (const e of room.account_data?.events ?? []) {
      if (e.type === "m.tag") {
        if (e.content.tags?.["m.favourite"]) favourites.add(chat);
        else favourites.delete(chat);
        chat.isArchived = !!e.content.tags?.["com.adhikrish.archive"];
      }
      if (e.type === "m.fully_read") chat.lastReadID = e.content.event_id;
      if (e.type === "m.marked_unread") chat.isMarkedUnread = !!e.content.unread;
    }
    applyNames(chat);
    // Synapse counts a linked phone's WhatsApp alias as another sender.
    // Only suppress its badge for an actual phone reply. A local send
    // can still fail, so wait for the private marker for web replies.
    const phoneReply = chat.preview?.isSender && previewSender.get(chat)!==owner;
    chat.unreadCount = phoneReply ? 0 : room.unread_notifications?.notification_count ?? chat.unreadCount;
    if (room.unread_notifications) chat.directed = room.unread_notifications.directed === true;
    rooms.set(id, chat);
    return !!events.length || !!room.account_data?.events.length || unread !== chat.unreadCount || directed !== chat.directed;
  }

  // A first WhatsApp sync can invite the owner to hundreds of portals.
  // Serialize joins independently so the inbox works while history arrives.
  async function joinInvites() {
    if (joining) return;
    joining = true;
    for (const id of [...invites]) {
      if (stop.signal.aborted || !invites.has(id)) continue;
      try {
        await request("/rooms/" + encodeURIComponent(id) + "/join", "POST", {}, stop.signal);
        invites.delete(id);
      } catch (error: any) {
        if (["M_NOT_FOUND", "M_FORBIDDEN"].includes(error?.errcode)) invites.delete(id);
        else break; // Retry transient errors after the next successful sync.
      }
    }
    joining = false;
  }

  async function poll() {
    const params = new URLSearchParams({filter, timeout: since ? "20000" : "0", set_presence:"offline"});
    if (since) params.set("since", since);
    const batch: Batch = await request("/sync?" + params, "GET", undefined, stop.signal);
    if (!batch.next_batch || stop.signal.aborted) throw Error("invalid sync");
    let changed = !healthy;
    if (!since) { rooms.clear(); invites.clear(); }
    for (const id of Object.keys(batch.rooms?.leave ?? {})) {
      invites.delete(id);
      if (rooms.delete(id)) changed = true;
    }
    for (const [id, room] of Object.entries(batch.rooms?.join ?? {})) {
      invites.delete(id);
      if (update(id, room)) changed = true;
    }
    // Synapse strips bridge metadata from invites. Require the local bot's invitation
    // to this owner, then independently verify the joined room's bridge state.
    for (const [id, room] of Object.entries(batch.rooms?.invite ?? {})) {
      const invite = room.invite_state.events.find(e => e.type === "m.room.member" && e.state_key === owner);
      if (invite?.sender !== bot || invite.content.membership !== "invite") continue;
      if (room.invite_state.events.some(e => e.type === "m.room.create" && e.content.type === "m.space")) continue;
      invites.add(id);
    }
    if (invites.size) void joinInvites();
    since = batch.next_batch;
    healthy = true;
    delay = 1000;
    if (changed) refresh();
  }

  function schedule(wait: number) {
    if (stop.signal.aborted) return;
    timer = setTimeout(() => {
      poll().then(() => schedule(100), error => {
        if (error?.errcode === "M_UNKNOWN_POS") since = undefined;
        healthy = false;
        for (const client of clients) client.end();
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

  function refresh() {
    revision=crypto.randomUUID();
    if (wake || !clients.size) return;
    wake = setTimeout(() => {
      wake = undefined;
      for (const client of clients) if (!client.writableEnded) client.write("data: refresh\n\n");
    }, 250);
  }

  function events(res: ServerResponse, expires: number) {
    res.writeHead(200, {"Content-Type":"text/event-stream", "X-Accel-Buffering":"no"});
    res.write("retry: 30000\n\n");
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
    stop.abort();
    clearTimeout(timer);
    clearTimeout(wake);
    for (const client of clients) client.end();
    rooms.clear();
    invites.clear();
    healthy = false;
  }

  return {revision:()=>revision, rooms, ready, events, refresh, refreshNames, close};
}
