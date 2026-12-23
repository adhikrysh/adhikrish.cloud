// Run with test/synapse.sh against an empty disposable Synapse, without any bridge.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import {readFileSync} from "node:fs";
import { matrix, Invalid } from "../matrix.ts";

const upstream="http://127.0.0.1:8008";
const domain="messages.invalid";
const enc=encodeURIComponent;
const password=process.env.TEST_PASSWORD!;
async function api(path:string, token:string, data:unknown, method="POST") {
  const response=await fetch(upstream+"/_matrix/client/v3"+path,{
    method,body:JSON.stringify(data),headers:{"Content-Type":"application/json",Authorization:"Bearer "+token}
  });
  const result=await response.json();
  if (!response.ok) throw Error(method+" "+path.split("/")[1]+" "+result.errcode);
  return result;
}
async function login(user:string) {
  return (await api("/login","",{type:"m.login.password",identifier:{type:"m.id.user",user},password})).access_token;
}
const token=await login("owner"), bot=await login("whatsappbot");
const phone=await login("whatsapp_lid-123");
const backend=matrix({upstream,token,whatsappSelf:["@whatsapp_lid-123:"+domain]});
async function waitFor(ready:()=>boolean) {
  for(let i=0;i<100;i++) {
    if(ready()) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error("sync did not converge");
}
try {
  const {room_id:chat}=await api("/createRoom",bot,{
    name:"Test portal (WA)",invite:["@owner:"+domain,"@whatsapp_lid-123:"+domain],
    initial_state:[{type:"m.bridge",state_key:"test",content:{
      bridgebot:"@whatsappbot:"+domain,protocol:{id:"whatsapp"},"com.beeper.room_type.v2":"dm",channel:{id:"test",displayname:"Test portal"}
    }}]
  });
  await backend.ready();
  await waitFor(()=>backend.rooms.has(chat));
  assert.equal(backend.rooms.get(chat)?.title,"Test portal");
  console.log("accepted local bot invite and indexed portal");
  const {event_id}=await api("/rooms/"+enc(chat)+"/send/m.room.message/"+randomUUID(),bot,
    {msgtype:"m.text",body:"train tickets"},"PUT");
  await waitFor(()=>backend.rooms.get(chat)?.preview?.id===event_id);
  const draft={chat,transactionID:randomUUID(),message:event_id,text:"booked"};
  const send:any=await backend.handle("/send",draft);
  assert.deepEqual(await backend.handle("/send",draft),send);
  const history:any=await backend.handle("/messages",{chat});
  assert.deepEqual(history.items.map((m:any)=>m.text),["train tickets","booked"]);
  assert.equal(history.items[1].linkedMessageID,event_id);
  console.log("synced message, reply, duplicate retry and history");
  const matches:any=await backend.handle("/search",{query:"tickets"});
  assert.equal(matches.items[0]?.id,event_id);
  const context:any=await backend.handle("/context",{chat,message:event_id});
  assert.equal(context.items[1]?.text,"booked");
  console.log("keyword search and context");
  const getMessage=async(id:string)=>
    (await backend.handle("/messages",{chat}) as any).items.find((m:any)=>m.id===id);
  const change=(route:string,message:string)=>backend.handle(route,{
    chat,message,transactionID:randomUUID(),text:"booked today",key:"👍",confirm:true
  });
  await assert.rejects(change("/edit",event_id),Invalid);
  await assert.rejects(change("/delete",event_id),Invalid);
  await change("/edit",send.messageID);
  const edited=await getMessage(send.messageID);
  assert.equal(edited.text,"booked today");
  assert.ok(edited.editedTimestamp);
  const reaction:any=await change("/react",event_id);
  assert.deepEqual((await getMessage(event_id)).reactions,[{key:"👍",count:1,mine:reaction.event_id}]);
  await change("/unreact",reaction.event_id);
  assert.ok(!(await getMessage(event_id)).reactions?.length);
  await change("/delete",send.messageID);
  assert.equal(await getMessage(send.messageID),undefined);
  console.log("edited and deleted own reply, rejected other sender, added and removed reaction");
  const file=await backend.upload(Buffer.from("test"),"demo.txt","text/plain");
  const attachment={...file,fileName:"demo.txt",type:"file",mimeType:"text/plain",size:4};
  const sent:any=await backend.handle("/send",{chat,transactionID:randomUUID(),text:"",attachment});
  const download=await backend.handle("/attachment",{chat,message:sent.messageID,index:0});
  assert.ok(download instanceof Response);
  assert.equal(await download.text(),"test");
  console.log("authenticated media round trip");
  const photo=await backend.upload(readFileSync("test/fixtures/lake.jpg"),"lake.jpg","image/jpeg");
  await api("/rooms/"+enc(chat)+"/state/m.room.avatar",bot,{url:photo.uploadID},"PUT");
  const version=photo.uploadID.split("/").at(-1);
  await waitFor(()=>backend.rooms.get(chat)?.avatar===version);
  const thumbnail=await backend.handle("/avatar",{chat,version});
  assert.ok(thumbnail instanceof Response && thumbnail.ok);
  assert.ok(thumbnail.headers.get("content-type")?.startsWith("image/"));
  assert.ok((await thumbnail.arrayBuffer()).byteLength>0);
  console.log("authenticated room avatar thumbnail");
  const bytes=readFileSync("test/fixtures/note.ogg");
  const voice=await backend.upload(bytes,"note.ogg","audio/ogg");
  const note:any=await backend.handle("/send",{chat,transactionID:randomUUID(),text:"",
    attachment:{...voice,fileName:"note.ogg",type:"audio",mimeType:"audio/ogg",size:bytes.length,
      voice:true,duration:1000,waveform:[0,512,1024]}});
  const clip=(await getMessage(note.messageID)).attachments[0];
  assert.ok(clip.voice);
  assert.equal(clip.duration,1000);
  assert.deepEqual(clip.waveform,[0,512,1024]);
  const audio=await backend.handle("/attachment",{chat,message:note.messageID,index:0});
  assert.ok(audio instanceof Response);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()),bytes);
  console.log("sent voice message with waveform and verified audio bytes");
  await api("/rooms/"+enc(chat)+"/join",phone,{});
  const reply=await api("/rooms/"+enc(chat)+"/send/m.room.message/"+randomUUID(),phone,{
    msgtype:"m.audio",body:"> <@owner:messages.invalid> hello\n\ncaption",filename:"voice.ogg",
    url:file.uploadID,info:{mimetype:"audio/ogg",size:4,duration:400},
    "m.relates_to":{"m.in_reply_to":{event_id}},
    "org.matrix.msc3245.voice":{},"org.matrix.msc1767.audio":{waveform:[0,512,1024]}
  },"PUT");
  await waitFor(()=>backend.rooms.get(chat)?.preview?.id===reply.event_id);
  const room=backend.rooms.get(chat)!;
  assert.ok(room.preview?.isSender);
  assert.equal(room.unreadCount,0);
  assert.equal(room.preview.text,"caption");
  assert.equal(room.preview.linkedMessageID,event_id);
  const recording=room.preview.attachments?.[0];
  assert.ok(recording?.voice);
  assert.equal(recording.duration,400);
  assert.deepEqual(recording.waveform,[0,512,1024]);
  assert.equal((await backend.handle("/chats",{view:"priority"}) as any).items[0].id,chat);
  console.log("phone alias, read status, priority, voice metadata and captioned reply");
  for (const field of ["archive","unread"]) {
    const active=()=> {
      const room=backend.rooms.get(chat);
      return !!(field==="archive"?room?.isArchived:room?.isMarkedUnread);
    };
    for (const value of [true,false]) {
      await backend.handle("/state",{chat,field,value,message:reply.event_id});
      await waitFor(()=>active()===value);
    }
    console.log(field+" toggled and synced");
  }
} finally {
  backend.close();
}
