import assert from "node:assert/strict";
import {once} from "node:events";
import {createECDH,randomBytes} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {test} from "node:test";
import {DatabaseSync} from "node:sqlite";
import {generateVAPIDKeys,type RequestDetails} from "web-push";
import {generateKeyPair,exportJWK,SignJWT} from "jose";
import {inbox} from "../server.ts";
import {fixture} from "./socket.ts";

const ece=createRequire(import.meta.url)("http_ece");

test("priority push without an open page, encrypted provider handoff and durable tap targets",async t=>{
  const dir=mkdtempSync("/tmp/push-");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=dir+"/subscriptions.db";
  const origin="https://messages.invalid", audience="test";
  const pair=await generateKeyPair("RS256");
  const token=await new SignJWT({email:"owner"}).setProtectedHeader({alg:"RS256",kid:"1"})
    .setIssuer(origin).setAudience(audience).setExpirationTime("5m").sign(pair.privateKey);
  const peer="@whatsapp_42:messages.invalid",bot="@whatsappbot:messages.invalid";
  const dm="!one:messages.invalid",group="!two:messages.invalid";
  const msg=(id:string,ts=Date.now(),sender=peer)=>({type:"m.room.message",sender,event_id:"$"+id,
    origin_server_ts:ts,content:{msgtype:"m.text",body:"synthetic private message"}});
  const room=(direct:boolean,latest:ReturnType<typeof msg>,tag?:ReturnType<typeof msg>,account:unknown[]=[])=>({
    snapshot:true,state:{events:[{type:"m.room.name",content:{name:direct?"Sam":"Design"}},{type:"m.bridge",sender:bot,content:{
      "com.beeper.room_type.v2":direct?"dm":"group",bridgebot:bot,protocol:{id:"whatsapp"}}}]},
    timeline:{events:[latest]},account_data:{events:account},
    unread_notifications:{notification_count:1,tagged_message:tag}});
  let updates:Record<string,unknown>={[dm]:room(true,msg("past",Date.now()-3600000))};
  let rev=1,polls=0;
  const socket=await fixture(t,await exportJWK(pair.publicKey),(req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    assert.equal(url.pathname,"/sync");
    polls++;
    res.end(JSON.stringify({next_batch:String(rev),rooms:{join:url.searchParams.get("since")===String(rev)?{}:updates}}));
  });
  const vapid=generateVAPIDKeys();
  const device=createECDH("prime256v1"),auth=randomBytes(16);
  const endpoint="https://web.push.apple.com/synthetic";
  const subscription={endpoint,keys:{p256dh:device.generateKeys().toString("base64url"),auth:auth.toString("base64url")}};
  const sent:RequestDetails[]=[];
  let status=201;
  async function transport(request:RequestDetails) {
    sent.push(request);
    return status;
  }
  const start=async()=>{
    const s=inbox({...socket,issuer:origin,origin,owner:"owner",audience,push:{...vapid,path,transport}});
    s.listen(0,"127.0.0.1");
    await once(s,"listening");
    const addr=s.address();
    assert.ok(addr && typeof addr!=="string");
    return {s,base:"http://127.0.0.1:"+addr.port};
  };
  let instance=await start();
  t.after(()=>instance.s.close());
  const post=(route:string,input:object={},jwt=token,source=origin)=>fetch(instance.base+"/push/"+route,
    {method:"POST",headers:{"cf-access-jwt-assertion":jwt,origin:source,"Content-Type":"application/json"},body:JSON.stringify(input)});
  const wait=async(condition:()=>boolean)=>{
    for(let i=0;i<100;i++) {if(condition()) return;await delay(40);}
    assert.fail("sync or provider handoff timed out");
  };
  async function publish(chat:string,snapshot:unknown) {
    updates={[chat]:snapshot};
    const before=polls;
    rev++;
    await wait(()=>polls>=before+2);
  }
  await wait(()=>polls>1);
  assert.equal((await post("key",{},"")).status,403);
  assert.equal((await post("key",{},token,"https://other.invalid")).status,403);
  assert.deepEqual(await (await post("key")).json(),{publicKey:vapid.publicKey});
  for(const url of ["https://internal.invalid/push","https://web.push.apple.com.invalid/fake","http://web.push.apple.com/unsafe"]) {
    assert.equal((await post("subscribe",{subscription:{...subscription,endpoint:url}})).status,400);
  }
  for(let i=0;i<2;i++) assert.equal((await post("subscribe",{subscription})).status,200);
  await publish(dm,room(true,msg("mine",Date.now(),"@owner:messages.invalid")));
  await publish(dm,room(true,msg("silent"),undefined,[{type:"m.mute",content:{until:Date.now()+60000}}]));
  await publish(dm,room(true,msg("archived"),undefined,[{type:"m.tag",content:{tags:{"com.adhikrish.archive":{}}}}]));
  await publish(group,room(false,msg("ordinary")));
  const tab=crypto.randomUUID();
  assert.equal((await post("view",{tab,endpoint,chat:dm})).status,200);
  await publish(dm,room(true,msg("viewing")));
  assert.equal((await post("view",{tab,endpoint,chat:null})).status,200);
  assert.equal(sent.length,0);
  const tag=msg("tag");
  tag.content.body="Can you review this?";
  Object.assign(tag,{unsigned:{sender_name:"Sam (WA)"}});
  await publish(group,room(false,msg("chatter"),tag));
  await publish(group,room(false,msg("more"),tag));
  await publish(dm,room(true,msg("hello")));
  assert.equal(sent.length,2);
  function decrypt(req:RequestDetails) {
    assert.equal(req.endpoint,endpoint);
    assert.match(req.headers.Authorization,/^vapid /);
    assert.ok(req.body);
    return JSON.parse(ece.decrypt(req.body,{version:"aes128gcm",privateKey:device,authSecret:auth}).toString());
  }
  const target=decrypt(sent[0]);
  assert.deepEqual(target,{token:target.token,title:"Design",body:"Sam: Can you review this?"});
  assert.equal(decrypt(sent[1]).title,"Sam");
  assert.equal(decrypt(sent[1]).body,"synthetic private message");
  assert.match(target.token,/^[a-f0-9]{32}$/);
  assert.deepEqual(await (await post("resolve",target)).json(),{chat:group,message:"$tag"});
  assert.deepEqual(await (await post("resolve",decrypt(sent[1]))).json(),{chat:dm,message:"$hello"});
  const stopped=once(instance.s,"close");
  instance.s.close();
  await stopped;
  const before=polls;
  instance=await start();
  await wait(()=>polls>=before+2);
  assert.equal(sent.length,2);
  assert.deepEqual(await (await post("resolve",target)).json(),{chat:group,message:"$tag"});
  assert.equal((await post("test",{endpoint})).status,200);
  assert.equal((await post("test",{endpoint})).status,400);
  assert.equal(sent.length,2,"give the owner time to lock the phone");
  await delay(12100);
  await wait(()=>sent.length===3);
  assert.deepEqual(decrypt(sent[2]),{test:true});
  status=410;
  const voice=msg("expired");
  Object.assign(voice.content,{msgtype:"m.audio",url:"mxc://messages.invalid/audio",
    body:"voice.ogg","org.matrix.msc3245.voice":{}});
  await publish(dm,room(true,voice));
  assert.equal(decrypt(sent[3]).body,"Voice message");
  assert.equal(sent.length,4);
  await publish(dm,room(true,msg("retired")));
  assert.equal(sent.length,4);
  const db=new DatabaseSync(path,{readOnly:true});
  for(const table of ["devices","alerts"]) assert.equal(db.prepare("SELECT count(*) n FROM "+table).get()?.n,0);
  db.close();
  assert.equal((await post("subscribe",{subscription})).status,200);
  assert.equal((await post("unsubscribe",{endpoint})).status,200);
  await publish(dm,room(true,msg("disabled")));
  assert.equal(sent.length,4);
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/push.txt","No browser clients. Authenticated registrations, two encrypted alerts, exact tap targets, no replay, 410 cleanup, unsubscribe.\n");
});
