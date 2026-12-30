import {pushService,type PushConfig} from "./push.ts";
import { createServer, type IncomingMessage } from "node:http";
import { pipeline } from "node:stream/promises";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { assets, csp } from "./page.ts";
import { Invalid, matrix } from "./matrix.ts";
import { serveMedia, mediaRange } from "./stream.ts";

async function body(req:IncomingMessage, limit:number) {
  let size=0;
  const chunks:Buffer[]=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>limit) throw new RangeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function inbox(config: {
  origin:string; issuer:string; audience:string; owner:string; prober?:string;
  whatsappSelf?:string[]; identitySocket?:string;
  certs?:string; adapterSocket:string; telegramSocket?:string; push?:PushConfig;
}) {
  const keys=createRemoteJWKSet(new URL(config.certs ?? config.issuer+"/cdn-cgi/access/certs"));
  const push=config.push && pushService(config.push,config.origin);
  const backend=matrix(config,push);
  const server=createServer(async (req,res)=>{
    const start=performance.now();
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy",csp);
    function reply(status:number,data:string|Buffer="",type="application/json") {
      res.setHeader("Server-Timing","node;dur="+(performance.now()-start).toFixed(1));
      res.writeHead(status,{"Content-Type":typeof data==="string"?type+"; charset=utf-8":type});
      res.end(data);
    }
    const jwt=req.headers["cf-access-jwt-assertion"];
    if (typeof jwt!=="string") return reply(403);
    const claims=await jwtVerify(jwt,keys,{
      issuer:config.issuer,audience:config.audience,algorithms:["RS256"],requiredClaims:["exp"]
    }).catch(()=>null);
    if (!claims) return reply(403);
    const {email,common_name,exp}=claims.payload;
    const owner=email===config.owner && !common_name;
    const prober=!email && !!config.prober && common_name===config.prober;
    const route=req.url ?? "";
    try {
      if (route==="/health" && req.method==="GET" && (owner||prober)) {
        const ok=await backend.connected();
        return reply(ok?200:503,JSON.stringify({ok}));
      }
      if (!owner) return reply(403);
      // Stop the media stream even if the browser leaves before response headers arrive.
      function attachment(input:Record<string,unknown>) {
        const stop=new AbortController();
        res.once("close",()=>stop.abort());
        if (res.destroyed) stop.abort();
        return backend.handle("/attachment",input,stop.signal,req.method==="GET"?mediaRange(req):undefined);
      }
      if (req.method==="GET") {
        const asset=assets.get(/^\/\?notification=[0-9a-f]{32}$/.test(route)?"/":route);
        if (asset) return reply(200,...asset);
        if (route==="/events") { await backend.ready(); return backend.events(res,exp!); }
        if (route.startsWith("/avatar?")) {
          const params=new URLSearchParams(route.slice(8));
          const source=await backend.handle("/avatar",{chat:params.get("chat"),message:params.get("message")??undefined,version:params.get("version")});
          if (!(source instanceof Response) || !source.ok || !/^image\/(jpeg|png|webp)(;|$)/i.test(source.headers.get("content-type") || "")) {
            if(source instanceof Response) await source.body?.cancel();
            return reply(404);
          }
          await serveMedia(req,res,source);
          return;
        }
        if (route.startsWith("/media?")) {
          const params=new URLSearchParams(route.slice(7));
          const source=await attachment({
            chat:params.get("chat"),message:params.get("message"),index:0
          });
          if (!(source instanceof Response)) return reply(502);
          await serveMedia(req,res,source);
          return;
        }
        return reply(404);
      }
      if (req.headers.origin!==config.origin) return reply(403);
      if (route==="/avatar") return reply(405);
      if (req.method!=="POST") return reply(405);
      const type=req.headers["content-type"]?.split(";")[0];
      if (route==="/upload") {
        const limit=16*1024*1024;
        const length=Number(req.headers["content-length"]);
        if (!Number.isSafeInteger(length)||length<1||length>limit) return reply(413);
        const file=await body(req,limit);
        const name=decodeURIComponent(String(req.headers["x-filename"]??""));
        if (file.length!==length) return reply(400);
        const chat=decodeURIComponent(String(req.headers["x-chat"]??""));
        return reply(200,JSON.stringify(await backend.upload(file,name,type||"application/octet-stream",chat)));
      }
      if (type!=="application/json") return reply(415);
      const input=JSON.parse((await body(req,65536)).toString());
      if (!input || typeof input!=="object" || Array.isArray(input)) return reply(400);
      if(route.startsWith("/push/")) {
        if(!push) return reply(503);
        return reply(200,JSON.stringify(await push.handle(route,input)));
      }
      if (route==="/accounts") {
        return reply(200,JSON.stringify(await backend.accounts()));
      }
      const result=await (route==="/attachment" ? attachment(input) : backend.handle(route,input));
      if (result instanceof Response) {
        if (!result.ok || !result.body) return reply(502);
        res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Disposition":"attachment"});
        await pipeline(result.body,res);
        return;
      }
      reply(200,JSON.stringify(result));
    } catch(error) {
      if (res.headersSent || res.destroyed) return;
      if (error instanceof Error && "errcode" in error && error.errcode==="SEND_FAILED")
        return reply(409,JSON.stringify({errcode:"SEND_FAILED"}));
      if (error instanceof RangeError) return reply(413);
      if (error instanceof Invalid || error instanceof SyntaxError || error instanceof URIError) return reply(400);
      reply(503);
    }
  });
  // The first subscriber must not be responsible for starting the sync
  // loop. A gateway boot can race the adapter's socket becoming ready.
  let retry:NodeJS.Timeout|undefined;
  function start() {
    backend.ready().catch(()=>{
      if(server.listening) retry=setTimeout(start,3000).unref();
    });
  }
  if(push) server.once("listening",start);
  server.once("close",()=>{clearTimeout(retry);backend.close();push?.close();});
  return server;
}

if (import.meta.main) {
  function required(name:string) {
    const value=process.env[name]?.trim();
    if (!value) throw Error("missing "+name);
    return value;
  }
  const origin=new URL(required("INBOX_ORIGIN"));
  if (origin.protocol!=="https:") throw Error("https required");
  const server=inbox({
    origin:origin.origin,issuer:"https://"+required("ACCESS_TEAM")+".cloudflareaccess.com",
    owner:required("OWNER_EMAIL"),audience:required("ACCESS_AUD"),prober:process.env.PROBER_ID,
    identitySocket:process.env.IDENTITY_SOCKET,
    whatsappSelf:process.env.WHATSAPP_SELF?.split(","),
    push:{path:"/push/subscriptions.db",publicKey:required("VAPID_PUBLIC_KEY"),privateKey:required("VAPID_PRIVATE_KEY")},
    adapterSocket:required("ADAPTER_SOCKET"),telegramSocket:process.env.TELEGRAM_SOCKET
  });
  server.listen(8080,"0.0.0.0");
}
