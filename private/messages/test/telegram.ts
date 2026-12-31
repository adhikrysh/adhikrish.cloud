import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {generateKeyPair,exportJWK,SignJWT} from "jose";
import {inbox} from "../server.ts";
import {fixture} from "./socket.ts";

test("authenticated combined inbox routes by verified portal across separate sockets",async t=>{
  const origin="https://messages.invalid";
  const {privateKey,publicKey}=await generateKeyPair("RS256");
  const jwk=await exportJWK(publicKey);
  const token=await new SignJWT({email:"owner"}).setProtectedHeader({alg:"RS256",kid:"1"})
    .setIssuer(origin).setAudience("test").setExpirationTime("5m").sign(privateKey);
  const calls:string[]=[];
  async function socket(network:string) {
    const bot="@"+network+"bot:messages.invalid",chat="!"+network+":messages.invalid";
    const self="@"+network+"_123:messages.invalid";
    const event=(i:number)=>({event_id:"$"+network+i,room_id:chat,type:"m.room.message",
      sender:self,origin_server_ts:10000-2*i+Number(network==="telegram"),content:{msgtype:"m.text",body:"report"}});
    const room={state:{events:[{type:"m.bridge",sender:bot,content:{
      bridgebot:bot,protocol:{id:network},"com.beeper.room_type.v2":"dm"}}]},
      account_data:{events:[{type:"com.adhikrish.message_pins",content:{ids:[event(0).event_id]}}]},
      timeline:{events:[event(0)]},unread_notifications:{notification_count:1}};
    return fixture(t,jwk,async(req,res)=>{
      const u=new URL(req.url!,origin);
      const path=decodeURIComponent(u.pathname);
      const send=(data:unknown)=>res.end(JSON.stringify(data));
      if(path==="/sync") {
        if(u.searchParams.has("since")) return;
        return send({next_batch:"1",self,rooms:{join:{[chat]:room,["!spoof"+network]:{
          state:{events:[{...room.state.events[0],sender:"@untrusted:messages.invalid"}]}}}}});
      }
      if(path==="/health") return send({connected:true});
      if(path==="/personal") return send({drafts:{[chat]:{text:network}},pins:{},saved:[]});
      if(path==="/search") {
        const events=Array.from({length:35},(_,i)=>event(i));
        const cursor=u.searchParams.get("next_batch");
        const offset=cursor?events.findIndex(e=>e.event_id===cursor)+1:0;
        return send({search_categories:{room_events:{results:events.slice(offset).map(result=>({result}))}}});
      }
      calls.push(network+path);
      if(path==="/upload") return send({content_uri:"mxc://messages.invalid/abc"});
      if(path.endsWith("/messages")) return send({chunk:[event(0)]});
      if(path.includes("/send/")) return send({event_id:"$sent"});
      res.writeHead(400).end();
    });
  }
  const wa=await socket("whatsapp"),tg=await socket("telegram");
  const server=inbox({...wa,telegramSocket:tg.adapterSocket,whatsappSelf:["@whatsapp_123:messages.invalid"],
    origin,issuer:origin,audience:"test",owner:"owner"});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const address=server.address();
  assert.ok(address && typeof address==="object");
  const post=(path:string,data:object,chat?:string)=>fetch("http://127.0.0.1:"+address.port+path,{
    method:"POST",headers:{origin,"cf-access-jwt-assertion":token,"content-type":"application/json",
      ...(chat?{"x-chat":encodeURIComponent(chat),"x-filename":"test.txt"}:{})},body:JSON.stringify(data)});
  async function call(path:string,data:object) {
    const response=await post(path,data);
    assert.equal(response.status,200,path);
    return response.json();
  }
  const chat="!telegram:messages.invalid";
  assert.deepEqual((await call("/accounts",{})).map((a:any)=>a.accountID),["whatsapp","telegram"]);
  const list=await call("/chats",{view:"priority"});
  assert.equal(list.items.length,2);
  assert.equal(list.items[0].id,chat);
  assert.equal(list.items[0].preview.isSender,true);
  assert.deepEqual(list.items[0].messagePins,["$telegram0"]);
  assert.deepEqual(list.items[1].messagePins,["$whatsapp0"]);
  assert.equal((await post("/personal",{chat,field:"messagePin",account:"whatsapp",message:"$telegram0",value:false})).status,400);
  assert.equal((await call("/chats",{account:"whatsapp"})).items.length,1);
  assert.equal((await call("/personal",{})).drafts[chat].text,"telegram");
  const first=await call("/search",{query:"report"});
  const next=await call("/search",{query:"report",cursor:first.oldestCursor});
  const both=[...first.items,...next.items];
  assert.equal(new Set(both.map(m=>m.id)).size,70);
  assert.equal(both.length,70);
  assert.equal(next.hasMore,false);
  assert.ok(both.every((m,i)=>!i || m.timestamp<both[i-1].timestamp));
  assert.equal((await post("/send",{chat,account:"whatsapp",text:"wrong",transactionID:"wrong"})).status,400);
  assert.equal((await post("/send",{chat:"!spooftelegram",text:"spoof",transactionID:"x"})).status,400);
  assert.equal((await post("/upload",{},chat)).status,200);
  assert.ok((await call("/messages",{chat})).items[0].isSender);
  await call("/send",{chat,text:"synthetic",transactionID:"test"});
  assert.deepEqual(calls,["telegram/upload","telegram/rooms/"+chat+"/messages",
    "telegram/rooms/"+chat+"/send/m.room.message/test"]);
  t.diagnostic("2 independent sessions, 70 merged results, no cross-network sends or read writes");
});
