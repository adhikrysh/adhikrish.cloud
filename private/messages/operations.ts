import {emoji, type Chat, type Message} from "./ui.ts";

type Event = {unsigned?:{sender_deleted?:boolean};type:string; event_id:string; room_id:string; sender:string; origin_server_ts:number; content:Record<string,any>};
type Request = (path:string,method?:string,body?:unknown)=>Promise<any>;
const enc=encodeURIComponent;
const owner="@owner:messages.invalid";
export type Network="whatsapp"|"telegram";
export const networks={whatsapp:"WhatsApp",telegram:"Telegram"};
export const statusType="com.beeper.message_send_status";
export class Invalid extends Error {}

// A linked phone is our own WhatsApp user but a different Matrix sender.
// Matrix only accepts edits from the original author.
export function permissions(event:Event,chat:Chat|undefined,self:Set<string>) {
  const age=Date.now()-event.origin_server_ts;
  const ours=self.has(event.sender) && !chat?.isReadOnly && event.type==="m.room.message" &&
    !!event.content.msgtype && event.content["m.relates_to"]?.rel_type!=="m.replace" && age>=0;
  return {
    canEdit:ours && event.sender===owner && event.content.msgtype==="m.text" && age<15*60000,
    canDelete:ours && (event.sender===owner || !!chat?.canRedactOthers) && age<48*3600000
  };
}

export async function operate(route:string,input:Record<string,any>,chat:Chat,self:Set<string>,request:Request) {
  const {transactionID,message,key,text}=input;
  if(chat.isReadOnly || typeof transactionID!=="string" || !/^[\w-]{1,128}$/.test(transactionID) ||
    typeof message!=="string" || !/^\$[^/\\\s]+$/.test(message)) throw new Invalid();
  const room="/rooms/"+enc(chat.id);
  const event:Event=await request(room+"/event/"+enc(message));
  if(event.event_id!==message || event.room_id!==chat.id || event.unsigned?.sender_deleted) throw new Invalid();
  const access=permissions(event,chat,self);
  const send=(type:string,body:unknown)=>request(room+"/send/"+type+"/"+transactionID,"PUT",body);
  if(route==="/delete") {
    if(!access.canDelete || input.confirm!==true) throw new Invalid();
    return request(room+"/redact/"+enc(message)+"/"+transactionID,"PUT",{});
  }
  if(route==="/edit") {
    if(!access.canEdit || typeof text!=="string" || !text.trim()) throw new Invalid();
    return send("m.room.message",{msgtype:"m.text",body:"* "+text,
      "m.new_content":{msgtype:"m.text",body:text},
      "m.relates_to":{rel_type:"m.replace",event_id:message}});
  }
  if(route==="/unreact") {
    if(event.type!=="m.reaction" || event.sender!==owner || event.content["m.relates_to"]?.rel_type!=="m.annotation") throw new Invalid();
    return request(room+"/redact/"+enc(message)+"/"+transactionID,"PUT",{});
  }
  if(route!=="/react" || !emoji.includes(key) || event.type!=="m.room.message" || !event.content.msgtype ||
    event.content["m.relates_to"]?.rel_type==="m.replace") throw new Invalid();
  return send("m.reaction",{"m.relates_to":{rel_type:"m.annotation",event_id:message,key}});
}

// The bridge may include internal errors. Only expose known, user-facing explanations.
const reasons=new Map([
  ["m.bridge_unavailable","The WhatsApp connection on the internal node was unavailable."],
  ["m.foreign_network_error","The internal node reported a network error while sending to WhatsApp."],
  ["m.no_permission","You don’t have permission to send to this chat."],
  ["com.beeper.unsupported_event","This message format isn’t supported."],
  ["com.beeper.undecryptable_event","The internal node couldn’t decrypt this message."],
  ["m.event_too_old","This message was too old to send."]
]);

export function bridgeStatus(e:{type:string;sender?:string;content:Record<string,any>},network:Network):
  {status:"sent"|"delivered"|"failed";failure?:Message["failure"]}|undefined {
  if(e.type!==statusType || e.sender!=="@"+network+"bot:messages.invalid") return;
  const {status,delivered_to_users:to,reason}=e.content;
  if(status==="SUCCESS") return {status:Array.isArray(to)&&to.some(id=>typeof id==="string" && id)?"delivered":"sent"};
  if(status==="FAIL_PERMANENT" || status==="FAIL_RETRIABLE") {
    return {status:"failed",failure:{
      reason:(reasons.get(reason) ?? "The internal node saved your message but couldn’t send it through WhatsApp. The cause is unknown.").replace("WhatsApp",networks[network]),
      retryable:status==="FAIL_RETRIABLE"
    }};
  }
}

// Fold the surrounding events in timeline order. Do not issue a request per bubble.
export function decorate(items:Message[],events:Event[],self:Set<string>,direct:boolean,network:Network) {
  const byId=new Map(items.map(m=>[m.id,m]));
  const senders=new Map<string,Map<string,{key:string;mine?:string}>>();
  for(const e of events) {
    const relation=e.content?.["m.relates_to"];
    const target=byId.get(relation?.event_id);
    if(!target) continue;
    const update=target.isSender && bridgeStatus(e,network);
    if(update && target.status!=="delivered") {
      target.status=update.status;
      target.failure=update.failure;
    }
    if(e.type!=="m.reaction" || relation.rel_type!=="m.annotation" || typeof relation.key!=="string" || !relation.key) continue;
    const group=senders.get(target.id) ?? new Map();
    // A direct chat has one peer, even when imports and live events use different peer IDs.
    group.set(self.has(e.sender)?owner:direct?"peer":e.sender,{key:relation.key,mine:e.sender===owner?e.event_id:undefined});
    senders.set(target.id,group);
  }
  for(const [id,group] of senders) {
    const reactions:NonNullable<Message["reactions"]>=[];
    for(const {key,mine} of group.values()) {
      const match=reactions.find(entry=>entry.key===key);
      if(match) { match.count++; if(mine) match.mine=mine; }
      else reactions.push({key,count:1,mine});
    }
    byId.get(id)!.reactions=reactions;
  }
  return items;
}
