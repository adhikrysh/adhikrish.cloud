import {fixture} from "./socket.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { inbox } from "../server.ts";

test("linked phone names, group senders and owner-only avatar changes", {timeout:15000}, async t=>{
  const dir=mkdtempSync(tmpdir()+"/names-");
  const database=dir+"/bridge.db", identitySocket=dir+"/contacts.sock";
  const db=new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode=wal;
    CREATE TABLE user_login (id TEXT, bridge_id TEXT, user_mxid TEXT);
    CREATE TABLE whatsmeow_device (jid TEXT);
    CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, full_name TEXT, first_name TEXT);
    CREATE TABLE whatsmeow_lid_map (lid TEXT PRIMARY KEY, pn TEXT UNIQUE);
    CREATE TABLE whatsmeow_chat_settings (our_jid TEXT, chat_jid TEXT, pinned BOOLEAN);
    CREATE TABLE ghost (bridge_id TEXT, id TEXT, name TEXT);
    CREATE TABLE portal (bridge_id TEXT,receiver TEXT,mxid TEXT,other_user_id TEXT,id TEXT);
    INSERT INTO user_login VALUES ('111','','@owner:messages.invalid');
    INSERT INTO whatsmeow_device VALUES ('111:1@s.whatsapp.net');
    INSERT INTO whatsmeow_contacts VALUES ('111:1@s.whatsapp.net','222@s.whatsapp.net','Ali Home','Ali'),
      ('333:1@s.whatsapp.net','222@s.whatsapp.net','Different owner','Other');
    INSERT INTO whatsmeow_lid_map VALUES ('98765432101234567','222'),('789','444');
    INSERT INTO ghost VALUES ('','lid-98765432101234567','Bridge Name (WA)'),
      ('','lid-123','+123 (WA)');
    INSERT INTO portal VALUES ('','111','!dm:messages.invalid','lid-98765432101234567','98765432101234567@lid'),
      ('','111','!phone:messages.invalid','lid-789','789@lid'),
      ('','111','!unknown:messages.invalid','lid-123','123@lid'),
      ('','','!group:messages.invalid',NULL,'12@g.us');
    INSERT INTO whatsmeow_chat_settings VALUES ('111:1@s.whatsapp.net','444@s.whatsapp.net',true),
      ('111:1@s.whatsapp.net','12@g.us',true),('111:1@s.whatsapp.net','98765432101234567@lid',false),
      ('333:1@s.whatsapp.net','123@lid',true);
  `);
  const helper=spawn(process.execPath,["../infra/scripts/messages-contacts.ts",database,identitySocket]);
  t.after(()=>{
    helper.kill();
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<100 && !existsSync(identitySocket);i++) await delay(10);
  assert.ok(existsSync(identitySocket));

  async function listen(server:Server) {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(()=>{server.close();server.closeAllConnections();});
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    return "http://127.0.0.1:"+addr.port;
  }
  const issuer="https://access.invalid", audience="messages", origin="https://messages.invalid";
  const {privateKey,publicKey}=await generateKeyPair("RS256");
  const jwk=await exportJWK(publicKey);
  const token=(email:string)=>new SignJWT({email}).setProtectedHeader({alg:"RS256",kid:"1"})
    .setIssuer(issuer).setAudience(audience).setExpirationTime("5m").sign(privateKey);
  const owner=await token("owner"), stranger=await token("other");
  const dm="!dm:messages.invalid", group="!group:messages.invalid", bot="@whatsappbot:messages.invalid";
  const message={event_id:"$1",type:"m.room.message",sender:"@whatsapp_lid-98765432101234567:messages.invalid",
    origin_server_ts:100,content:{msgtype:"m.text",body:"hello"}};
  function room(kind:string,name:string,url:string) {
    return {state:{events:[
      {type:"m.bridge",sender:bot,state_key:"whatsapp",content:{bridgebot:bot,protocol:{id:"whatsapp"},"com.beeper.room_type.v2":kind}},
      {type:"m.room.name",state_key:"",content:{name}},
      {type:"m.room.avatar",state_key:"",content:{url}},
      {type:"m.room.power_levels",state_key:"",content:{users:{"@owner:messages.invalid":50}}}
    ]},timeline:{events:[{...message,origin_server_ts:kind==="group" ? 200 : 100}]},
      account_data:{events:[{type:"m.fully_read",content:{event_id:"$1"}},
        {type:"m.tag",content:{tags:url ? {"m.favourite":{}} : {}}}]}};
  }
  const remove=Promise.withResolvers<void>();
  let thumbnails=0;
  const upstream=await fixture(t,jwk,async(req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    const json=(data:unknown)=>res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(data));
    assert.equal(req.headers.authorization,undefined);
    if (url.pathname.endsWith("/sync")) {
      const since=url.searchParams.get("since");
      if (!since) return json({next_batch:"1",rooms:{join:{
        [dm]:room("dm","Unknown user (WA)","mxc://messages.invalid/pic"),
        [group]:room("group","Family",""),
        "!phone:messages.invalid":room("dm","Unknown user (WA)",""),
        "!unknown:messages.invalid":room("dm","Unknown user (WA)",""),
        "!tag:messages.invalid":room("group","Tagged","mxc://other.invalid/pic")
      }}});
      if (since==="1") {
        await remove.promise;
        return json({next_batch:"2",rooms:{join:{[dm]:{timeline:{events:[
          {...message,event_id:"$older",origin_server_ts:50},
          {type:"m.room.avatar",state_key:"",content:{}},
          {type:"m.room.power_levels",state_key:"",content:{users:{"@owner:messages.invalid":49}}}
        ]}}}}});
      }
      return;
    }
    if (url.pathname.endsWith("/messages")) return json({chunk:[message]});
    if (url.pathname.endsWith("/media/messages.invalid/pic")) {
      thumbnails++;
      return res.writeHead(200,{"Content-Type":"image/png","Content-Length":3}).end("png");
    }
    res.writeHead(404).end();
  });
  const url=await listen(inbox({origin,issuer,audience,owner:"owner",identitySocket,
    ...upstream}));
  const post=async(path:string,data={})=>{
    const response=await fetch(url+path,{method:"POST",headers:{origin,"cf-access-jwt-assertion":owner,
      "content-type":"application/json"},body:JSON.stringify(data)});
    assert.equal(response.status,200);
    return response.json();
  };
  const avatar=(chat:string,version:string,jwt=owner)=>fetch(url+"/avatar?"+new URLSearchParams({chat,version}),
    {headers:{"cf-access-jwt-assertion":jwt}});
  const chats=await post("/chats");
  const direct=chats.items.find((c:any)=>c.id===dm), family=chats.items.find((c:any)=>c.id===group);
  assert.equal(chats.contactsAvailable,true);
  const pinned=chats.items.filter((c:any)=>c.isPinned).map((c:any)=>c.title);
  assert.deepEqual(pinned,["Family","Tagged","+444"]);
  assert.equal(chats.items[0].id,group);
  assert.equal(chats.items.find((c:any)=>c.id==="!unknown:messages.invalid").title,"Unknown user");
  assert.equal(direct.isPinned,false);
  assert.deepEqual((await post("/chats",{view:"priority"})).items.map((c:any)=>c.title),["+444","Ali Home","Unknown user"],"a pin without a personal mention cannot put a group in priority");
  db.exec("INSERT INTO whatsmeow_contacts VALUES ('111:1@s.whatsapp.net','123@lid','Saved by ID','Saved')");
  assert.equal((await post("/chats",{query:"Saved by ID"})).items[0].id,"!unknown:messages.invalid");
  assert.equal(direct.title,"Ali Home");
  assert.equal(direct.lastReadID,"$1");
  assert.equal(direct.avatar,"pic");
  assert.equal(direct.canRedactOthers,true);
  assert.equal(family.avatar,undefined);
  assert.equal(family.title,"Family");
  assert.equal(family.preview.senderName,"Ali Home");
  assert.equal((await post("/messages",{chat:group})).items[0].senderName,"Ali Home");
  assert.equal((await avatar(dm,"pic",stranger)).status,403);
  for (const [chat,version] of [[dm,"different"],[group,"pic"],["!other:messages.invalid","pic"]]) {
    assert.equal((await avatar(chat,version)).ok,false);
  }
  assert.equal(await (await avatar(dm,"pic")).text(),"png");
  db.exec("UPDATE whatsmeow_contacts SET full_name='Ali Work'");
  const background=await post("/chats",{background:true});
  assert.equal(background.items.find((c:any)=>c.id===dm).title,"Ali Home");
  assert.equal((await post("/chats",{query:"Ali Work",background:true})).items[0].id,dm);
  assert.equal((await post("/chats",{background:true})).items.find((c:any)=>c.id===dm).title,"Ali Work");
  db.exec("DELETE FROM whatsmeow_contacts");
  assert.equal((await post("/chats",{query:"Bridge Name"})).items[0].id,dm);
  remove.resolve();
  let updated;
  for(let i=0;i<60;i++) {
    await delay(25);
    updated=(await post("/chats",{query:"Bridge Name"})).items[0];
    if (!updated.avatar) break;
  }
  assert.equal(updated.avatar,undefined);
  assert.equal(updated.preview.id,"$1","late history must not replace the current preview");
  assert.equal(updated.canRedactOthers,false);
  assert.equal((await avatar(dm,"pic")).ok,false);
  assert.equal(thumbnails,1);
  const exit=once(helper,"exit");
  helper.kill();
  await exit;
  const disconnected=await post("/chats");
  assert.equal(disconnected.contactsAvailable,false);
  assert.equal(disconnected.items.find((c:any)=>c.id===dm).title,"Unknown user");
  assert.equal(disconnected.items.find((c:any)=>c.id===dm).isPinned,true);
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/identity.json",JSON.stringify({pinned,owner:direct.title,group:family.title,
    groupAuthor:family.preview.senderName,thumbnails,afterRemoval:updated.title,contactsAvailable:disconnected.contactsAvailable},null,2));
});
