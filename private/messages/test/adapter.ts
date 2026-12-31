import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {matrix, Invalid} from "../matrix.ts";

const chat="!fixture:messages.invalid";
const backend=matrix({adapterSocket:process.argv[2],whatsappSelf:["@whatsapp_lid-123:messages.invalid"]});
try {
  await backend.ready();
  if(process.argv[3]==="speakers" || process.argv[3]==="removed") await checkSpeakers(process.argv[3]==="removed");
  else if(process.argv[3]==="receipts") {
    await assert.rejects(backend.handle("/presence",{chat}),Invalid);
    const history:any=await backend.handle("/messages",{chat});
    assert.equal(history.items.find((m:any)=>m.id==="$post").readCount,1);
    assert.deepEqual(await backend.handle("/readers",{chat,message:"$post"}),{
      items:[{name:"Taylor",timestamp:new Date(8400).toISOString()}]
    });
    console.log("group read counts, participant names and earliest timestamps");
  }
  else if(process.argv[3]==="browse") await checkBrowse();
  else if(process.argv[3]==="personal") await checkPersonal();
  else if(process.argv[3]==="priority") {
    const page=await backend.handle("/context",{chat,message:"$before"}) as any;
    assert.equal(page.items.find((m:any)=>m.id==="$before").reactions[0].count,3,"different group members remain distinct");
    const verify=async(view:string,expected:boolean)=>{
      for(let i=0;i<60;i++){
        const list=await backend.handle("/chats",{view}) as any;
        if(list.items.some((c:any)=>c.id===chat)===expected) return;
        await delay(50);
      }
      assert.fail(view+" membership should be "+expected);
    };
    assert.equal(backend.rooms.get(chat)?.direct,false);
    await verify("priority",true);
    const group=backend.rooms.get(chat)!;
    assert.equal(group.preview?.id,"$newer");
    assert.equal(group.directedMessage?.id,"$groupMention");
    assert.equal(group.taggedMessage?.id,"$groupMention");
    const context=await backend.handle("/context",{chat,message:group.directedMessage.id}) as any;
    assert.ok(context.items.some((m:any)=>m.id===group.directedMessage?.id));
    await verify("priority",true);
    await backend.handle("/state",{chat,field:"archive",value:true});
    await verify("archive",true);
    await verify("priority",false);
    await backend.handle("/state",{chat,field:"archive",value:false});
    await verify("priority",true);
    await backend.handle("/state",{chat,field:"unread",value:false,message:"$newer"});
    await verify("priority",false);
    await backend.handle("/personal",{chat,field:"pin",value:true});
    await verify("priority",false);
    await backend.handle("/personal",{chat,field:"pin",value:false});
    console.log("buried group mention survived archive and restore until marked read");
  } else await checkHistory();
} finally {backend.close();}

async function checkHistory(){
  const room=backend.rooms.get(chat);
  assert.equal(room?.title,"Test portal");
  assert.deepEqual(await backend.handle("/privacy",{}),{readReceipts:"none"});
  assert.equal((await backend.handle("/presence",{chat}) as any).lastSeen,new Date(3000).toISOString());
  await assert.rejects(backend.handle("/readers",{chat,message:"$reply"}),Invalid);
  assert.equal(room.preview?.id,"$reply");
  assert.ok(room.preview.isSender);
  assert.equal(room.unreadCount,0);
  assert.equal(room.preview.text,"caption");
  assert.equal(room.preview.linkedMessageID,"$before");
  const recording=room.preview.attachments?.[0];
  assert.ok(recording?.voice);
  assert.equal(recording.duration,400);
  assert.deepEqual(recording.waveform,[0,512,1024]);
  assert.equal((await backend.handle("/chats",{view:"priority"}) as any).items[0].id,chat);
  console.log("portal and linked phone preview after late history and restart");

  const history:any=await backend.handle("/messages",{chat});
  const older:any=await backend.handle("/messages",{chat,cursor:history.oldestCursor});
  const archive=Array.from({length:54},(_,i)=>"$archive"+i);
  assert.deepEqual([...older.items,...history.items].map((m:any)=>m.id),[...archive,"$before","$reply"]);
  assert.equal(history.items.at(-2).text,"evening tickets");
  assert.equal(history.items.at(-2).reactions[0].key,"👍");
  assert.equal(history.items.at(-2).reactions[0].count,2,"the same contact under two IDs counts once in a DM");
  const stale:any=await backend.handle("/search",{chat,query:"train"});
  assert.equal(stale.items.length,0);
  const deleted:any=await backend.handle("/search",{chat,query:"removed"});
  assert.equal(deleted.items.length,0);
  const matches:any=await backend.handle("/search",{chat,query:"tickets"});
  assert.deepEqual(matches.items.map((m:any)=>m.id),["$before"]);
  const context:any=await backend.handle("/context",{chat,message:"$before"});
  assert.deepEqual(context.items.slice(-2).map((m:any)=>m.id),["$before","$reply"]);
  const start:any=await backend.handle("/context",{chat,message:archive[0]});
  const forward:any=await backend.handle("/messages",{chat,cursor:start.newestCursor,direction:"f"});
  assert.deepEqual([...start.items,...forward.items].map((m:any)=>m.id),[...archive,"$before","$reply"]);
  await assert.rejects(backend.handle("/messages",{chat:"!unknown:messages.invalid"}),Invalid);
  console.log("deduplicated history, scoped keyword search and context");

  for (const message of ["$archive0","$deleted","$replacement","$malicious","$retracted"]) {
    await assert.rejects(backend.handle("/attachment",{chat,message,index:0}));
  }
  const bytes=readFileSync("test/fixtures/note.ogg");
  const audio=await backend.handle("/attachment",{chat,message:"$reply",index:0});
  assert.ok(audio instanceof Response);
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()),bytes);
  const seek=await backend.handle("/attachment",{chat,message:"$reply",index:0},undefined,"bytes=500-1499");
  assert.ok(seek instanceof Response);
  assert.equal(seek.status,206);
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()),bytes.subarray(500,1500));
  const file=await backend.upload(bytes,"note.ogg","audio/ogg");
  assert.match(file.uploadID,/^mxc:\/\/messages\.invalid\//);
  console.log("verified edited audio and byte range, rejected forged edits, removed files and redactions");

  for (const field of ["archive","unread"]) {
    const active=()=> {
      const room=backend.rooms.get(chat);
      return !!(field==="archive"?room?.isArchived:room?.isMarkedUnread);
    };
    for (const value of [true,false]) {
      await backend.handle("/state",{chat,field,value,message:"$reply"});
      for(let i=0;i<100 && active()!==value;i++) await delay(50);
      assert.equal(active(),value);
    }
    console.log(field+" toggled and synced");
  }
}

async function checkBrowse() {
  const browse=(input:Record<string,unknown>)=>backend.handle("/browse",input) as Promise<any>;
  const ids=async(input:Record<string,unknown>)=>(await browse(input)).items.map((m:any)=>m.id);
  assert.deepEqual(await ids({after:7600}),["$otherEvent"]);
  assert.deepEqual(await ids({chat,after:7600}),[]);
  assert.deepEqual(await ids({query:"another room"}),["$otherEvent"]);
  const media=await browse({chat,kind:"media",query:"lake"});
  assert.equal(media.chats[chat].title,"Test group");
  assert.equal(media.items[0].senderID,"@whatsapp_456:messages.invalid");
  assert.deepEqual(media.items.map((m:any)=>m.id),["$video","$photo"]);
  assert.deepEqual(await ids({kind:"media",after:7100,before:7200}),["$photo"]);
  assert.deepEqual(await ids({kind:"media",direction:"forward"}),["$photo","$video"]);
  assert.deepEqual(await ids({kind:"voice",sender:"me"}),["$reply"]);
  assert.deepEqual(await ids({kind:"audio"}),["$reply"]);
  assert.deepEqual(await ids({kind:"link"}),["$link"]);
  assert.deepEqual(await ids({kind:"file"}),["$file"]);
  for(const direction of ["forward","backward"]) {
    const input={chat,direction,after:1500,before:1501};
    const first=await browse(input);
    const all=[...first.items.map((m:any)=>m.id),...await ids({...input,cursor:first.oldestCursor})];
    const expected=Array.from({length:54},(_,i)=>"$archive"+i);
    assert.deepEqual(all,direction==="forward"?expected:expected.reverse());
  }
  const personal=(input:Record<string,unknown>)=>backend.handle("/personal",{chat,...input});
  await assert.rejects(browse({chat:"!unknown"}),Invalid);
  await assert.rejects(personal({account:"another",field:"pin",value:true}),Invalid);
  await assert.rejects(personal({field:"saved",message:"$otherEvent",value:true}));
  await assert.rejects(personal({field:"saved",message:"$deleted",value:true}));
  const pin=(message:string,value=true)=>personal({field:"messagePin",message,value});
  await assert.rejects(pin("$otherEvent"));
  await assert.rejects(pin("$deleted"));
  await assert.rejects(pin(""));
  assert.deepEqual(await pin("$link"),{messagePins:["$link"]});
  assert.deepEqual(await pin("$photo"),{messagePins:["$photo","$link"]});
  assert.deepEqual(await pin("$link"),{messagePins:["$photo","$link"]});
  assert.deepEqual(await pin("$link",false),{messagePins:["$photo"]});
  assert.deepEqual(await pin("$video"),{messagePins:["$video","$photo"]});
  await personal({field:"pin",value:true});
  await personal({field:"draft",value:{text:"unsent",reply:"$photo"}});
  for(const message of ["$video","$photo","$photo"]) await personal({field:"saved",message,value:true});
  assert.deepEqual(await ids({kind:"saved",query:"lake"}),["$video","$photo"]);
  assert.deepEqual((await personal({}) as any).drafts[chat],{text:"unsent",reply:"$photo"});
  console.log("checked gallery, linked phone, filters, tied timestamps and valid personal targets");
}

async function checkPersonal() {
  const state=await backend.handle("/personal",{}) as any;
  assert.deepEqual(state.drafts[chat],{text:"unsent"});
  assert.deepEqual(state.saved,[{chat,message:"$video"}]);
  assert.equal(state.pins[chat],true);
  assert.equal(backend.rooms.get(chat)?.isPinned,true);
  assert.deepEqual(backend.rooms.get(chat)?.messagePins,["$video"]);
  await backend.handle("/personal",{chat,field:"messagePin",message:"$video",value:false});
  await backend.handle("/personal",{chat,field:"draft",value:null});
  await backend.handle("/personal",{chat,field:"saved",message:"$video",value:false});
  await backend.handle("/personal",{chat,field:"pin",value:false});
  assert.deepEqual(await backend.handle("/personal",{}),{drafts:{},pins:{[chat]:false},saved:[]});
  console.log("draft and pin persisted across gateway restart, redaction removed saved and reply targets");
}

async function checkSpeakers(removed:boolean) {
  const page=await backend.handle("/messages",{chat}) as any;
  const find=(id:string)=>page.items.find((m:any)=>m.id===id);
  const avatar=(message:string,version="speaker")=>backend.handle("/avatar",{chat,message,version}) as Promise<Response>;
  const quote=find("$quote");
  assert.equal(find("$before"),undefined);
  assert.equal(quote.senderName,"Taylor");
  if(removed) {
    assert.equal(quote.senderAvatar,undefined);
    assert.equal(quote.replyPreview,undefined);
    assert.equal((await avatar("$quote")).status,404);
    console.log("removed avatar overrides stale membership and deleted original loses its preview");
    return;
  }
  assert.equal(quote.senderAvatar,"speaker");
  const response=await avatar("$quote");
  assert.equal(response.headers.get("Content-Type"),"image/png");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),readFileSync("test/fixtures/contact0.png"));
  await assert.rejects(avatar("$quote","note"),Invalid);
  for(const id of ["$photo","$reply","$otherEvent","$change"]) assert.equal((await avatar(id)).status,404);
  assert.equal(quote.replyPreview.id,"$before");
  assert.equal(quote.replyPreview.senderName,"Taylor");
  assert.equal(quote.replyPreview.text,"evening tickets");
  assert.equal(find("$quoteHidden").replyPreview,undefined);
  assert.equal(find("$quoteDeleted").replyPreview,undefined);
  assert.equal(find("$quoteLong").replyPreview.text,"🌳".repeat(240));
  const voice=find("$quoteVoice").replyPreview;
  assert.equal(voice.isSender,true);
  assert.deepEqual(voice.attachments,[{type:"audio",voice:true,fileName:"voice.ogg"}]);
  assert.equal(voice.replyPreview,undefined);
  const context=await backend.handle("/context",{chat,message:"$quote"}) as any;
  assert.deepEqual(context.items.find((m:any)=>m.id==="$quote").replyPreview,quote.replyPreview);
  console.log("validated current sender photo and bounded edited same-room reply previews");
}
