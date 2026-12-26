import {once} from "node:events";
import {mkdtempSync,rmSync} from "node:fs";
import {createServer,type RequestListener} from "node:http";
import type {TestContext} from "node:test";

// Access remains HTTP. The adapter only accepts local socket connections.
export async function fixture(t:TestContext,jwk:object,handler:RequestListener) {
  const dir=mkdtempSync("/tmp/messages-");
  const adapterSocket=dir+"/adapter.sock";
  const adapter=createServer(handler);
  const issuer=createServer((req,res)=>{
    if (req.url!=="/keys") return res.writeHead(404).end();
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({keys:[{...jwk,kid:"1"}]}));
  });
  t.after(()=>{
    for (const server of [adapter,issuer]) {
      server.close();
      server.closeAllConnections();
    }
    rmSync(dir,{recursive:true,force:true});
  });
  adapter.listen(adapterSocket);
  await once(adapter,"listening");
  issuer.listen(0,"127.0.0.1");
  await once(issuer,"listening");
  const a=issuer.address();
  if (!a || typeof a==="string") throw Error();
  return {adapterSocket,certs:"http://127.0.0.1:"+a.port+"/keys"};
}
