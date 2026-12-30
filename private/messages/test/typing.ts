import {fixture} from "./socket.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { inbox } from "../server.ts";

test("only WhatsApp peers in verified rooms trigger typing without refreshing history", async t => {
  async function listen(server:Server) {
    await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
    t.after(()=>{ server.close(); server.closeAllConnections(); });
    const address=server.address();
    if (!address || typeof address==="string") throw Error();
    return "http://127.0.0.1:"+address.port;
  }
  const {privateKey, publicKey}=await generateKeyPair("RS256");
  const jwk=await exportJWK(publicKey);
  const issuer="https://example.invalid", audience="inbox";
  const token=await new SignJWT({email:"owner"}).setProtectedHeader({alg:"RS256",kid:"1"})
    .setIssuer(issuer).setAudience(audience).setExpirationTime("5m").sign(privateKey);
  const chat="!chat:messages.invalid", bot="@whatsappbot:messages.invalid";
  const me="@whatsapp_lid-42:messages.invalid", peer="@whatsapp_lid-123:messages.invalid";
  const typing=(...user_ids:string[])=>({ephemeral:{events:[{type:"m.typing",content:{user_ids}}]}});
  const upstream=await fixture(t,jwk,async(req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    res.setHeader("content-type","application/json");
    assert.equal(url.pathname,"/sync");
    assert.equal(url.searchParams.get("timeout"),url.searchParams.has("since")?"20000":"0");
    const n=Number(url.searchParams.get("since"));
    if (n>5) return;
    const tag={type:"m.room.message",content:{msgtype:"m.text",body:"private preview"},
      event_id:"$hello",origin_server_ts:1000,sender:peer};
    if (n===3) await delay(350);
    const room=[
      {state:{events:[{type:"m.bridge",sender:bot,content:{bridgebot:bot,protocol:{id:"whatsapp"}}}]}},
      typing(me,peer),
      typing(me,bot,"@owner:messages.invalid","@other:messages.invalid","@whatsapp_123:elsewhere"),
      typing("@whatsapp_456:messages.invalid"),
      {timeline:{events:[tag]},unread_notifications:{notification_count:1,tagged_message:tag}},
      {timeline:{events:[{...tag,event_id:"$other",origin_server_ts:2000}]},
        unread_notifications:{notification_count:2,tagged_message:tag}}
    ][n];
    res.end(JSON.stringify({next_batch:String(n+1),rooms:{join:{[chat]:room,"!other:messages.invalid":typing(peer)}}}));
  });
  const origin=await listen(inbox({issuer,audience,origin:issuer,owner:"owner",whatsappSelf:[me],
    ...upstream}));
  const response=await fetch(origin+"/events",{headers:{"cf-access-jwt-assertion":token},signal:AbortSignal.timeout(5000)});
  assert.equal(response.status,200);
  let stream="";
  for await (const chunk of response.body!) {
    stream+=Buffer.from(chunk).toString();
    if (stream.split("\n\n").slice(0,-1).filter(frame=>frame.startsWith("event: incoming")).length===2) break;
  }
  const frames=stream.split("\n\n").filter(frame=>frame.includes("data:") && !frame.startsWith("event: ready"));
  assert.equal(frames.splice(frames.findIndex(f=>f.startsWith("data: ")),1)[0],"data: "+JSON.stringify([chat]));
  assert.equal(frames.pop(),"event: incoming\ndata: "+JSON.stringify({chat,priority:false,title:"WhatsApp",body:"private preview"}));
  assert.equal(frames.pop(),"event: incoming\ndata: "+JSON.stringify({chat,priority:true,title:"WhatsApp",body:"private preview"}));
  assert.deepEqual(frames,[true,false,true].map(typing=>"event: typing\ndata: "+JSON.stringify({chat,typing})));
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/typing.txt",stream);
});
