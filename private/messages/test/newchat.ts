import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {generateKeyPair,exportJWK,SignJWT} from "jose";
import {chromium,devices,webkit} from "playwright";
import {inbox} from "../server.ts";
import {fixture} from "./socket.ts";

for(const engine of [webkit,chromium]) test(engine.name()+" previews a recipient before opening a new private room on the selected network",async t=>{
  const {privateKey,publicKey}=await generateKeyPair("RS256");
  const jwk=await exportJWK(publicKey);
  const calls:string[]=[];
  async function socket(network:string) {
    const bot="@"+network+"bot:messages.invalid",chat="!"+network+":messages.invalid";
    const started=Promise.withResolvers<void>();
    return fixture(t,jwk,async(req,res)=>{
      const url=new URL(req.url!,"http://local");
      const path=decodeURIComponent(url.pathname);
      const send=(data:unknown)=>res.end(JSON.stringify(data));
      if(path==="/sync") {
        if(!url.searchParams.has("since")) return send({next_batch:"1"});
        if(url.searchParams.get("since")==="2") return;
        await started.promise;
        return send({next_batch:"2",rooms:{join:{[chat]:{state:{events:[
          {type:"m.bridge",sender:bot,content:{bridgebot:bot,protocol:{id:network},"com.beeper.room_type.v2":"dm"}},
          {type:"m.room.name",content:{name:"Recipient "+network}}
        ]},timeline:{events:[]}}}}});
      }
      if(path==="/health") return send({connected:true});
      if(path==="/personal") return send({drafts:{},pins:{},saved:[]});
      if(path.endsWith("/messages")) return send({chunk:[]});
      if(path==="/resolve" || path==="/start") {
        let raw="";
        for await (const chunk of req) raw+=chunk;
        const {identifier,token}=JSON.parse(raw);
        calls.push(network+path+" "+(identifier || token));
        if(path==="/resolve") return send({name:"Recipient "+network,token:network+"-token"});
        if(token!==network+"-token") return send({expired:true});
        started.resolve();
        return send({room:chat});
      }
      if(path.includes("/send/") || path.includes("read_markers")) calls.push(path);
      send({});
    });
  }
  const wa=await socket("whatsapp"),tg=await socket("telegram");
  const origin="http://127.0.0.1";
  const config={...wa,telegramSocket:tg.adapterSocket,origin,issuer:origin,audience:"test",owner:"owner"};
  const server=inbox(config);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const address=server.address();
  assert.ok(address && typeof address==="object");
  config.origin+=":"+address.port;
  const token=await new SignJWT({email:"owner"}).setProtectedHeader({alg:"RS256",kid:"1"})
    .setIssuer(origin).setAudience("test").setExpirationTime("5m").sign(privateKey);
  const browser=await engine.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(engine===webkit?devices["iPhone 13"]:{});
  page.setDefaultTimeout(6000);
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>new URL(route.request().url()).origin===config.origin
    ?route.continue({headers:{...route.request().headers(),"cf-access-jwt-assertion":token}}):route.abort());
  await page.goto(config.origin);
  await page.waitForFunction(()=>document.querySelector("#accounts")?.textContent?.includes("Telegram"));
  await page.locator("#new-chat").click();
  const form=page.locator("#recipient"), input=form.locator("input"), action=form.locator("button");
  await input.fill("+1 (555) 555-0111");
  await action.click();
  await form.getByText("Recipient whatsapp").waitFor();
  assert.deepEqual(calls,["whatsapp/resolve +15555550111"]);
  await form.locator("select").selectOption("telegram");
  assert.equal(await action.textContent(),"Find recipient");
  await input.fill("123456789");
  await action.click();
  assert.equal(calls.length,1);
  const network=engine===webkit?"telegram":"whatsapp";
  await form.locator("select").selectOption(network);
  const identifier=network==="telegram"?"@tester":"+15555550112";
  await input.fill(identifier);
  await action.click();
  await form.getByText("Recipient "+network).waitFor();
  await form.getByText("Open chat").click();
  await page.locator("#identity").getByText("Recipient "+network).waitFor();
  assert.deepEqual(calls,["whatsapp/resolve +15555550111",network+"/resolve "+identifier,network+"/start "+network+"-token"]);
  assert.deepEqual(errors,[]);
});
