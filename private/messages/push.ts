import {randomBytes} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {generateRequestDetails,setVapidDetails,type PushSubscription,type RequestDetails} from "web-push";
import {Invalid,type Network} from "./operations.ts";
import {notificationPreview,priority,type Chat,type Message} from "./ui.ts";

export type PushConfig={
  path:string; publicKey:string; privateKey:string;
  transport?:(request:RequestDetails)=>Promise<number>;
};

const lifetime=24*60*60_000, freshness=5*60_000;
const ok={ok:true};

// A subscription is a capability. Never follow a redirect or accept an
// arbitrary URL as an outbound destination from the gateway.
function provider(value:unknown):string {
  if(typeof value!=="string" || value.length>2048 ||
    !/^https:\/\/(?:(?:[a-z0-9-]+\.)*push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)\/[A-Za-z0-9_:.~%/?=&+-]+$/.test(value))
    throw new Invalid();
  return value;
}

async function deliver(request:RequestDetails) {
  const res=await fetch(request.endpoint,{method:request.method,headers:request.headers,
    body:new Uint8Array(request.body!),redirect:"error",signal:AbortSignal.timeout(8000)});
  await res.body?.cancel();
  return res.status;
}

type Payload={token:string;title:string;body:string}|{test:true};
type Target={endpoint:string;chat:string;message:string;token:string;created:number;attempts:number};
type View={endpoint:string;chat:string;until:number};

export function pushService(config:PushConfig,origin:string) {
  const {publicKey,privateKey}=config;
  const vapidDetails={subject:origin,publicKey,privateKey};
  setVapidDetails(origin,publicKey,privateKey);
  const db=new DatabaseSync(config.path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS devices(
      endpoint TEXT PRIMARY KEY, subscription TEXT NOT NULL, registered INTEGER NOT NULL, tested INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS alerts(
      token TEXT PRIMARY KEY, endpoint TEXT NOT NULL REFERENCES devices(endpoint) ON DELETE CASCADE,
      chat TEXT NOT NULL, message TEXT NOT NULL, created INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, UNIQUE(endpoint,chat,message));
    CREATE INDEX IF NOT EXISTS due_alerts ON alerts(due) WHERE due IS NOT NULL;
    CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY, synced INTEGER NOT NULL);
  `);
  const views=new Map<string,View>();
  const tests=new Map<string,NodeJS.Timeout>();
  // The two adapters can be offline independently. A healthy poll on one
  // must not advance the other account's recovery checkpoint.
  const checkpoint={whatsapp:1,telegram:2};
  const read=db.prepare("SELECT synced FROM checkpoint WHERE id=?");
  const lastSync=new Map<number,number>([1,2].map(key=>[key,Number(read.get(key)?.synced ?? 0)]));
  let closed=false,running=false;
  const indexes=new Map<Network,Map<string,Chat>>();
  const remove=db.prepare("DELETE FROM devices WHERE endpoint=?");
  const getDevice=db.prepare("SELECT subscription FROM devices WHERE endpoint=?");

  function details(device:PushSubscription,data:Payload) {
    return generateRequestDetails(device,JSON.stringify(data),{
      TTL:300,urgency:"high",vapidDetails,...("token" in data ? {topic:data.token} : {})
    });
  }
  async function send(endpoint:string,payload:Payload) {
    const raw=getDevice.get(endpoint)?.subscription;
    if(typeof raw!=="string") return 410;
    const status=await (config.transport ?? deliver)(details(JSON.parse(raw),payload));
    if(!closed && (status===404 || status===410)) remove.run(endpoint);
    return status;
  }

  async function handle(path:string,input:Record<string,unknown>) {
    if(path==="/push/key") return {publicKey};
    if(path==="/push/resolve") {
      if(typeof input.token!=="string" || !/^[0-9a-f]{32}$/.test(input.token)) throw new Invalid();
      return db.prepare("SELECT chat,message FROM alerts WHERE token=? AND created>?").get(input.token,Date.now()-lifetime) ?? {};
    }
    if(path==="/push/subscribe") {
      const sub=input.subscription as PushSubscription|undefined;
      const endpoint=provider(sub?.endpoint);
      const {auth,p256dh}=sub?.keys ?? {};
      if(typeof auth!=="string" || typeof p256dh!=="string" ||
        !/^[\w-]{22}$/.test(auth) || !/^[\w-]{87}$/.test(p256dh)) throw new Invalid();
      const device={endpoint,keys:{auth,p256dh}};
      // Validate the public key before saving it. Nothing is sent here.
      try {details(device,{test:true});} catch {throw new Invalid();}
      db.prepare(`INSERT INTO devices(endpoint,subscription,registered) VALUES(?,?,?)
        ON CONFLICT(endpoint) DO UPDATE SET subscription=excluded.subscription`).run(endpoint,JSON.stringify(device),Date.now());
      return ok;
    }
    const endpoint=provider(input.endpoint);
    if(path==="/push/unsubscribe") {
      clearTimeout(tests.get(endpoint));
      tests.delete(endpoint);
      remove.run(endpoint);
      for(const [tab,v] of views) if(v.endpoint===endpoint) views.delete(tab);
      return ok;
    }
    if(!getDevice.get(endpoint)) throw new Invalid();
    if(path==="/push/view") {
      const {tab,chat}=input;
      if(typeof tab!=="string" || !/^[0-9a-f-]{36}$/.test(tab)) throw new Invalid();
      if(chat===null) views.delete(tab);
      else if(typeof chat==="string" && chat.length<=512) views.set(tab,{endpoint,chat,until:Date.now()+65000});
      else throw new Invalid();
      return ok;
    }
    if(path==="/push/test") {
      const now=Date.now();
      if(!db.prepare("UPDATE devices SET tested=? WHERE endpoint=? AND tested<?").run(now,endpoint,now-15000).changes) throw new Invalid();
      // Let the owner return to the Home Screen before the probe arrives.
      tests.set(endpoint,setTimeout(()=>{
        tests.delete(endpoint);
        void send(endpoint,{test:true}).catch(()=>{});
      },12000).unref());
      return ok;
    }
    throw new Invalid();
  }

  // The same event can appear on reconnect and in multiple snapshots.
  // Store only the routing reference, never a preview, name or message body.
  function observe(chat:Chat,m:Message,initial:boolean) {
    const since=lastSync.get(checkpoint[chat.accountID as Network]) ?? 0;
    const ts=Date.parse(m.timestamp), now=Date.now();
    if(!Number.isFinite(ts) || ts<now-freshness || ts>now+60_000 ||
      initial && (!since || ts<=since) || m.isSender || m.senderDeleted) return;
    const queue=db.prepare(`INSERT OR IGNORE INTO alerts(token,endpoint,chat,message,created,due)
      VALUES(?,?,?,?,?,?)`);
    for(const {endpoint} of db.prepare("SELECT endpoint FROM devices WHERE registered<=?").all(ts+999)) {
      queue.run(randomBytes(16).toString("hex"),endpoint,chat.id,m.id,now,now);
    }
  }
  async function flush() {
    if(closed || running || !indexes.size) return;
    running=true;
    try {
      const due=db.prepare("SELECT * FROM alerts WHERE due<=? ORDER BY due LIMIT 32").all(Date.now()) as Target[];
      for(const a of due) {
        if(closed || !indexes.size) break;
        const chat=indexes.get("whatsapp")?.get(a.chat) ?? indexes.get("telegram")?.get(a.chat), now=Date.now();
        if(!chat && now-a.created<freshness) continue;
        const active=[...views.values()].some(v=>v.endpoint===a.endpoint && v.chat===a.chat && v.until>now);
        const current=chat?.direct?chat.preview:chat?.taggedMessage;
        if(!chat || active || !priority(chat) || !chat.unreadCount || (chat.mutedUntil??0)>now ||
          current?.id!==a.message || current.senderDeleted || now-a.created>=freshness) {
          db.prepare("UPDATE alerts SET due=NULL WHERE token=?").run(a.token);
          continue;
        }
        // A retry uses the same token and Web Push topic. Bound provider
        // outages independently from the inbox poll and never retry chat sends.
        const status=await send(a.endpoint,{token:a.token,...notificationPreview(chat,current)}).catch(()=>0);
        if(closed) break;
        const retry=!status || status===429 || status>=500;
        const delay=[5000,30000,90000][a.attempts];
        db.prepare("UPDATE alerts SET attempts=attempts+1,due=? WHERE token=?")
          .run(retry && delay ? Date.now()+delay : null,a.token);
      }
    } finally {running=false;}
  }
  function tick() {
    const now=Date.now();
    for(const [tab,v] of views) if(v.until<=now) views.delete(tab);
    void flush().catch(()=>{}); // SQLite issues must not stop the chat sync loop.
  }
  const timer=setInterval(tick,5000);
  timer.unref();
  function synced(current:Map<string,Chat>,network:Network) {
    indexes.set(network,current);
    const key=checkpoint[network];
    const now=Date.now();
    if(now-(lastSync.get(key) ?? 0)>=15000) {
      db.prepare("DELETE FROM alerts WHERE created<=?").run(now-lifetime);
      db.prepare("INSERT OR REPLACE INTO checkpoint VALUES(?,?)").run(key,now);
      lastSync.set(key,now);
    }
    tick();
  }
  function close() {
    closed=true;
    clearInterval(timer);
    for(const t of tests.values()) clearTimeout(t);
    db.close();
  }
  return {handle,observe,synced,disconnect(network:Network){indexes.delete(network);},close};
}
export type PushService=ReturnType<typeof pushService>;
