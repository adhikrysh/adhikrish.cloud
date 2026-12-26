import {fixture} from "./socket.ts";
import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer, type Server} from "node:http";
import {once} from "node:events";
import {generateKeyPair, exportJWK, SignJWT} from "jose";
import {mkdirSync, writeFileSync} from "node:fs";
import {inbox} from "../server.ts";

test("owner can seek in local attachments even when the adapter only serves whole files", {timeout:15000}, async t=>{
  async function listen(server:Server) {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    t.after(()=>{ server.close(); server.closeAllConnections(); });
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    return "http://127.0.0.1:"+addr.port;
  }
  const issuer="https://access.invalid", audience="messages";
  const {privateKey,publicKey}=await generateKeyPair("RS256");
  const jwk=await exportJWK(publicKey);
  const token=(claims:Record<string,string>)=>new SignJWT(claims)
    .setProtectedHeader({alg:"RS256",kid:"1"}).setIssuer(issuer)
    .setAudience(audience).setExpirationTime("5m").sign(privateKey);
  const owner=await token({email:"owner"}), monitor=await token({common_name:"monitor"});
  const chat="!room:messages.invalid", bot="@whatsappbot:messages.invalid";
  const data=Buffer.alloc(240000);
  for(let i=0;i<data.length;i++) data[i]=i%251;
  const probe=Promise.withResolvers<void>(), cancelled=Promise.withResolvers<void>();
  const upstream=await fixture(t,jwk,(req,res)=>{
    const url=new URL(req.url!,"http://localhost"), path=decodeURIComponent(url.pathname);
    const json=(value:unknown)=>res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(value));
    assert.equal(req.headers.authorization,undefined);
    if (path.endsWith("/sync")) {
      if (url.searchParams.has("since")) return;
      return json({next_batch:"1",rooms:{join:{[chat]:{state:{events:[
        {type:"m.bridge",sender:bot,state_key:"whatsapp",content:{bridgebot:bot,protocol:{id:"whatsapp"},channel:{id:"123@s.whatsapp.net"}}}
      ]}}}}});
    }
    const id=path.split("/").at(-1)!;
    if (path.includes("/rooms/"+chat+"/event/")) {
      const host=id==="$remote"?"elsewhere.invalid":"messages.invalid";
      return json({type:"m.room.message",event_id:id,room_id:chat,
        content:{msgtype:"m.audio",url:"mxc://"+host+"/"+id.slice(1),info:{mimetype:"audio/ogg"}}});
    }
    if (path.includes("/media/messages.invalid/")) {
      assert.ok(!req.headers.range || /^bytes=\d*-\d*$/.test(req.headers.range));
      if (id==="seek") {
        assert.equal(req.headers.range,"bytes=201000-");
        return res.writeHead(206,{"Content-Type":"audio/ogg","Content-Range":"bytes 201000-239999/240000",
          "Content-Length":"39000"}).end(data.subarray(201000));
      }
      res.setHeader("Content-Type",id==="unsafe"?"image/svg+xml":"audio/ogg; codecs=opus");
      if (id!=="unknown") res.setHeader("Content-Length",data.length);
      res.write(data.subarray(0,500));
      if (id==="probe" || id==="cancel") {
        res.on("close",()=> (id==="probe"?probe:cancelled).resolve());
        return;
      }
      return res.end(data.subarray(500));
    }
    res.writeHead(404).end();
  });
  const origin=await listen(inbox({origin:"https://messages.invalid",issuer,audience,
    owner:"owner",prober:"monitor",...upstream}));
  const get=(id:string,range="",jwt=owner,room=chat)=>fetch(origin+"/media?"+
    new URLSearchParams({chat:room,message:"$"+id}),{headers:{"cf-access-jwt-assertion":jwt,...(range?{range}:{})}});
  assert.equal((await get("clip","","")).status,403);
  assert.equal((await get("clip","",monitor)).status,403);
  assert.equal((await get("clip","",owner,"!other:messages.invalid")).status,400);
  assert.equal((await get("remote")).status,400);
  assert.equal((await get("unsafe")).status,415);
  const report=[];
  for(const [id,range,start,end] of [
    ["seek","bytes=201000-",201000,239999],["probe","bytes=0-1",0,1],["clip","bytes=400-130000",400,130000],
    ["clip","bytes=-1024",238976,239999],["clip","bytes=201000-",201000,239999],
    ["clip","bytes=230000-300000",230000,239999],["clip","bytes=-999999",0,239999],
    ["clip","",0,239999],["unknown","bytes=0-1",0,239999],["clip","bytes=0-1,4-5",0,239999]
  ] as const) {
    const r=await get(id,range);
    const partial=range && id!=="unknown" && !range.includes(",");
    assert.equal(r.status,partial?206:200);
    assert.equal(r.headers.get("content-range"),partial?`bytes ${start}-${end}/${data.length}`:null);
    if(id!=="unknown") assert.equal(r.headers.get("content-length"),String(end-start+1));
    assert.equal(r.headers.get("content-type"),"audio/ogg");
    assert.equal(r.headers.get("cache-control"),"private, no-store");
    assert.equal(r.headers.get("x-content-type-options"),"nosniff");
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),data.subarray(start,end+1));
    report.push({id,range,status:r.status,contentRange:r.headers.get("content-range")});
  }
  for(const range of ["bytes=240000-","bytes=-0","bytes=50-49"]) {
    const r=await get("clip",range);
    assert.equal(r.status,416);
    assert.equal(r.headers.get("content-range"),"bytes */240000");
    report.push({range,status:r.status,contentRange:r.headers.get("content-range")});
  }
  await probe.promise;
  const r=await get("cancel");
  await r.body!.cancel();
  await cancelled.promise;
  mkdirSync("test/artifacts",{recursive:true});
  writeFileSync("test/artifacts/stream.json",JSON.stringify(report,null,2)+"\n");
});
